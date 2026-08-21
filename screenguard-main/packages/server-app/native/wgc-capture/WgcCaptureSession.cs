using System;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;
using System.Drawing;
using System.Drawing.Imaging;
using Vortice.Direct3D11;
using Vortice.DXGI;

namespace WgcCapture;

/// <summary>
/// 通过原生 COM 接口实现 WGC 窗口捕获。
/// 输入：HWND 句柄 + 帧率/尺寸参数。
/// 输出：stdout 二进制流。
///   bmp 模式: [4 字节 LE 长度][BMP 数据] ...  (兼容 FFmpeg image2pipe)
///   raw 模式: [4 字节 LE 帧长度][4 字节 LE 宽度][4 字节 LE 高度][4 字节 LE RowPitch][BGRA 原始数据] ...
///     适配 FFmpeg rawvideo: -f rawvideo -pixel_format bgra -video_size WxH -i pipe:0
/// 适配 ScreenGuard 推流管道的输入接口。
/// </summary>
public sealed class WgcCaptureSession : IDisposable
{
    private ID3D11Device? _device;
    private IntPtr _winrtDevicePtr = IntPtr.Zero;
    private IntPtr _itemPtr = IntPtr.Zero;
    private IntPtr _framePoolPtr = IntPtr.Zero;
    private IntPtr _sessionPtr = IntPtr.Zero;
    private ID3D11Texture2D? _stagingTexture;
    private int _stagingWidth;
    private int _stagingHeight;

    private Stream? _stdout;
    private int _width;
    private int _height;
    private int _fps;
    private long _frameIntervalTicks;
    private long _lastFrameTicks;
    private long _lastFrameActivityTicks;
    private int _frameCount;
    private int _droppedCount;
    private volatile bool _stopped;
    private readonly object _writeLock = new();
    private bool _outputRaw;

    private const long StallTimeoutTicks = 30L * 10_000_000L;
    private static readonly long StallTimeoutTicksLong = 10L * 60L * 10_000_000L;
    private const int PollSleepMs = 1;
    private const int PixelFormatB8G8R8A8 = 87;

    // P/Invoke for window dimensions
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct WINDOWPLACEMENT
    {
        public uint length;
        public uint flags;
        public uint showCmd;
        public POINT ptMinPosition;
        public POINT ptMaxPosition;
        public RECT rcNormalPosition;
    }

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT placement);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);

    public void Start(IntPtr hwnd, int width, int height, int fps, string format = "bmp")
    {
        _width = width;
        _height = height;
        _fps = fps;
        _outputRaw = format == "raw";
        _frameIntervalTicks = (long)(10_000_000.0 / fps);
        _lastFrameTicks = 0;
        _lastFrameActivityTicks = DateTime.UtcNow.Ticks;
        _stdout = Console.OpenStandardOutput();

        Console.Error.WriteLine($"[wgc] target fps={fps} size_hint={width}x{height}");

        int initHr = WinRt.Initialize();
        if (initHr < 0 && initHr != unchecked((int)0x80010106))
        {
            throw new InvalidOperationException($"RoInitialize 失败 hr=0x{initHr:X8}");
        }

        try
        {
            ID3D11Device? dev = null;
            ID3D11DeviceContext? ctx = null;
            D3D11.D3D11CreateDevice(
                null,
                Vortice.Direct3D.DriverType.Hardware,
                DeviceCreationFlags.BgraSupport,
                new[] { Vortice.Direct3D.FeatureLevel.Level_11_0 },
                out dev,
                out ctx);
            _device = dev;
            if (_device is null)
            {
                throw new InvalidOperationException("D3D11CreateDevice 返回 null");
            }

            var dxgiDevice = _device.QueryInterface<IDXGIDevice>();
            int hr = NativeMethods.CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.NativePointer, out IntPtr pDev);
            if (hr < 0 || pDev == IntPtr.Zero)
            {
                throw new InvalidOperationException($"CreateDirect3D11DeviceFromDXGIDevice 失败 hr=0x{hr:X8}");
            }
            _winrtDevicePtr = pDev;
            Console.Error.WriteLine("[wgc] 已创建 D3D11 + IDirect3DDevice");

            // Create capture item
            _itemPtr = WinRt.CreateCaptureItemFromWindow(hwnd);
            Console.Error.WriteLine("[wgc] 已创建 GraphicsCaptureItem");

            // Use GetWindowPlacement to get REAL dimensions even when minimized.
            // GetWindowRect returns the small taskbar-thumbnail size for
            // minimized windows, which makes the WGC frame pool too small.
            uint itemW = 0, itemH = 0;
            bool isMinimized = IsIconic(hwnd);
            bool gotPlacement = false;

            if (isMinimized)
            {
                var placement = new WINDOWPLACEMENT();
                placement.length = (uint)Marshal.SizeOf<WINDOWPLACEMENT>();
                if (GetWindowPlacement(hwnd, ref placement))
                {
                    var nr = placement.rcNormalPosition;
                    int nw = nr.Right - nr.Left;
                    int nh = nr.Bottom - nr.Top;
                    if (nw > 0 && nh > 0)
                    {
                        itemW = (uint)nw;
                        itemH = (uint)nh;
                        gotPlacement = true;
                        Console.Error.WriteLine($"[wgc] 窗口最小化，使用 rcNormalPosition: {itemW}x{itemH}");
                    }
                }
            }

            if (!gotPlacement && GetWindowRect(hwnd, out RECT wr))
            {
                itemW = (uint)Math.Max(1, wr.Right - wr.Left);
                itemH = (uint)Math.Max(1, wr.Bottom - wr.Top);
            }
            else if (!gotPlacement)
            {
                itemW = (uint)Math.Max(1, width);
                itemH = (uint)Math.Max(1, height);
            }
            Console.Error.WriteLine($"[wgc] 帧池尺寸: {itemW}x{itemH}{(isMinimized ? " (最小化)" : "")}");

            _framePoolPtr = WinRt.CreateFramePool(
                _winrtDevicePtr,
                PixelFormatB8G8R8A8,
                bufferCount: 2,
                width: itemW,
                height: itemH);

            var pool = (IDirect3D11CaptureFramePool)Marshal.GetObjectForIUnknown(_framePoolPtr);
            pool.CreateCaptureSession(_itemPtr, out _sessionPtr);
            if (_sessionPtr == IntPtr.Zero)
            {
                throw new InvalidOperationException("IDirect3D11CaptureFramePool::CreateCaptureSession 返回 null");
            }
            var session = (IGraphicsCaptureSession)Marshal.GetObjectForIUnknown(_sessionPtr);
            session.StartCapture();
            Console.Error.WriteLine("[wgc] 已启动 WGC 捕获会话");

            while (!_stopped)
            {
                IntPtr framePtr = IntPtr.Zero;
                try
                {
                    pool.TryGetNextFrame(out framePtr);
                    if (framePtr != IntPtr.Zero)
                    {
                        _lastFrameActivityTicks = DateTime.UtcNow.Ticks;
                        ProcessFrame(framePtr);
                    }
                    else
                    {
                        Thread.Sleep(PollSleepMs);
                    }
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine($"[wgc] 轮询错误: {ex.GetType().Name}: {ex.Message}");
                }
                finally
                {
                    if (framePtr != IntPtr.Zero)
                    {
                        try { Marshal.Release(framePtr); } catch { }
                    }
                }

                long now = DateTime.UtcNow.Ticks;
                if (_frameCount > 0 && now - _lastFrameActivityTicks > StallTimeoutTicksLong)
                {
                    Console.Error.WriteLine($"[wgc] {StallTimeoutTicksLong / 10_000_000L}s 无新帧，退出");
                    break;
                }
            }

            Console.Error.WriteLine($"[wgc] 停止 frames={_frameCount} dropped={_droppedCount}");
        }
        finally
        {
            Dispose();
            WinRt.Uninitialize();
        }
    }

    private void ProcessFrame(IntPtr framePtr)
    {
        long now = DateTime.UtcNow.Ticks;
        if (_lastFrameTicks != 0 && now - _lastFrameTicks < _frameIntervalTicks)
        {
            Interlocked.Increment(ref _droppedCount);
            return;
        }
        _lastFrameTicks = now;

        // 1) frame.Surface -> IDirect3DSurface
        IntPtr surfacePtr = WinRt.GetDirect3D11CaptureFrameSurface(framePtr);
        if (surfacePtr == IntPtr.Zero)
        {
            try { WinRt.Close(framePtr); } catch { }
            return;
        }
        try
        {
            // 2) IDirect3DSurface -> IDXGISurface (via IDirect3DDxgiInterfaceAccess)
            IntPtr dxgiSurfaceUnknown = WinRt.CreateDxgiSurfaceFromDirect3DSurface(surfacePtr);
            if (dxgiSurfaceUnknown == IntPtr.Zero) return;
            try
            {
                using var sourceTexture = new ID3D11Texture2D(dxgiSurfaceUnknown);
                var srcDesc = sourceTexture.Description;

                // 3) 重建 staging 纹理匹配源尺寸
                if (_stagingTexture is null ||
                    _stagingWidth != (int)srcDesc.Width ||
                    _stagingHeight != (int)srcDesc.Height)
                {
                    _stagingTexture?.Dispose();
                    var desc = new Texture2DDescription
                    {
                        Width = srcDesc.Width,
                        Height = srcDesc.Height,
                        MipLevels = 1,
                        ArraySize = 1,
                        Format = Format.B8G8R8A8_UNorm,
                        SampleDescription = new SampleDescription(1, 0),
                        Usage = ResourceUsage.Staging,
                        BindFlags = BindFlags.None,
                        CPUAccessFlags = CpuAccessFlags.Read,
                        MiscFlags = ResourceOptionFlags.None
                    };
                    _stagingTexture = _device!.CreateTexture2D(desc);
                    _stagingWidth = (int)srcDesc.Width;
                    _stagingHeight = (int)srcDesc.Height;
                }

                // 4) GPU -> CPU 拷贝
                _device!.ImmediateContext.CopyResource(sourceTexture, _stagingTexture);

                // 5) 映射并编码为 BMP
                MappedSubresource mapped;
                try
                {
                    mapped = _device.ImmediateContext.Map(_stagingTexture, 0, MapMode.Read, Vortice.Direct3D11.MapFlags.None);
                }
                catch (Exception ex)
                {
                    Console.Error.WriteLine($"[wgc] Map 失败: {ex.Message}");
                    return;
                }

                try
                {
                    if (_outputRaw)
                    {
                        // Raw BGRA mode: write frame header + raw pixels (no BMP encoding)
                        // Header: [4B frameLen][4B width][4B height][4B rowPitch][BGRA data]
                        int dataLen = _stagingWidth * _stagingHeight * 4; // BGRA = 4 bytes/px
                        int headerLen = 4 + 4 + 4 + 4; // frameLen + width + height + rowPitch
                        int totalLen = headerLen + dataLen;

                        byte[] frameHeader = new byte[headerLen];
                        BitConverter.GetBytes(totalLen).CopyTo(frameHeader, 0);
                        BitConverter.GetBytes(_stagingWidth).CopyTo(frameHeader, 4);
                        BitConverter.GetBytes(_stagingHeight).CopyTo(frameHeader, 8);
                        BitConverter.GetBytes((int)mapped.RowPitch).CopyTo(frameHeader, 12);

                        lock (_writeLock)
                        {
                            if (_stdout is null) return;
                            _stdout.Write(frameHeader, 0, headerLen);

                            // Write row-by-row respecting pitch
                            if (mapped.RowPitch == _stagingWidth * 4)
                            {
                                // No padding — direct write
                                unsafe
                                {
                                    using var unmanagedStream = new UnmanagedMemoryStream(
                                        (byte*)mapped.DataPointer.ToPointer(), dataLen);
                                    unmanagedStream.CopyTo(_stdout);
                                }
                            }
                            else
                            {
                                // RowPitch > width*4 — write each row separately
                                for (int y = 0; y < _stagingHeight; y++)
                                {
                                    unsafe
                                    {
                                        using var rowStream = new UnmanagedMemoryStream(
                                            (byte*)mapped.DataPointer.ToPointer() + y * (int)mapped.RowPitch,
                                            _stagingWidth * 4);
                                        rowStream.CopyTo(_stdout);
                                    }
                                }
                            }
                            _stdout.Flush();
                        }
                    }
                    else
                    {
                        // Format32bppArgb 在 little-endian 上对应内存中的 BGRA，与 source 匹配
                        using var bitmap = new Bitmap(_stagingWidth, _stagingHeight, (int)mapped.RowPitch, PixelFormat.Format32bppArgb, mapped.DataPointer);
                        byte[] bmpBytes;
                        using (var ms = new MemoryStream())
                        {
                            bitmap.Save(ms, ImageFormat.Bmp);
                            bmpBytes = ms.ToArray();
                        }

                        lock (_writeLock)
                        {
                            if (_stdout is null) return;
                            byte[] lenBytes = BitConverter.GetBytes(bmpBytes.Length);
                            _stdout.Write(lenBytes, 0, 4);
                            _stdout.Write(bmpBytes, 0, bmpBytes.Length);
                            _stdout.Flush();
                        }
                    }
                    Interlocked.Increment(ref _frameCount);
                }
                finally
                {
                    try { _device.ImmediateContext.Unmap(_stagingTexture, 0); } catch { }
                }
            }
            finally
            {
                Marshal.Release(dxgiSurfaceUnknown);
            }
        }
        finally
        {
            Marshal.Release(surfacePtr);
            try { WinRt.Close(framePtr); } catch { }
        }
    }

    public void Stop()
    {
        _stopped = true;
    }

    public void Dispose()
    {
        Stop();
        if (_sessionPtr != IntPtr.Zero)
        {
            try { WinRt.Close(_sessionPtr); } catch { }
            try { Marshal.Release(_sessionPtr); } catch { }
            _sessionPtr = IntPtr.Zero;
        }
        if (_framePoolPtr != IntPtr.Zero)
        {
            try { WinRt.Close(_framePoolPtr); } catch { }
            try { Marshal.Release(_framePoolPtr); } catch { }
            _framePoolPtr = IntPtr.Zero;
        }
        if (_itemPtr != IntPtr.Zero)
        {
            try { Marshal.Release(_itemPtr); } catch { }
            _itemPtr = IntPtr.Zero;
        }
        if (_winrtDevicePtr != IntPtr.Zero)
        {
            try { Marshal.Release(_winrtDevicePtr); } catch { }
            _winrtDevicePtr = IntPtr.Zero;
        }
        try { _stagingTexture?.Dispose(); } catch { }
        _stagingTexture = null;
        try { _device?.Dispose(); } catch { }
        _device = null;
    }
}
