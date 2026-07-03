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
/// 输出：stdout 二进制流 [4 字节 LE 长度][BMP 数据] ...
/// 适配 ScreenGuard 推流管道的 image2pipe 接口。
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

    private const long StallTimeoutTicks = 30L * 10_000_000L; // 30s
    // Re-armable stall deadline. We let the session keep running for a long
    // time even if the source window becomes static (e.g. a modal "Settings"
    // dialog that isn't being redrawn). 10 minutes gives the operator plenty
    // of time to switch the source / restart before we give up.
    private static readonly long StallTimeoutTicksLong = 10L * 60L * 10_000_000L; // 10min
    private const int PollSleepMs = 1;
    private const int PixelFormatB8G8R8A8 = 87; // DirectXPixelFormat::B8G8R8A8UIntNormalized

    public void Start(IntPtr hwnd, int width, int height, int fps)
    {
        _width = width;
        _height = height;
        _fps = fps;
        _frameIntervalTicks = (long)(10_000_000.0 / fps);
        _lastFrameTicks = 0;
        _lastFrameActivityTicks = DateTime.UtcNow.Ticks;
        _stdout = Console.OpenStandardOutput();

        Console.Error.WriteLine($"[wgc] target fps={fps} size_hint={width}x{height}");

        // 初始化 COM Runtime（多线程）
        int initHr = WinRt.Initialize();
        if (initHr < 0 && initHr != unchecked((int)0x80010106)) // RPC_E_CHANGED_MODE 视为已初始化
        {
            throw new InvalidOperationException($"RoInitialize 失败 hr=0x{initHr:X8}");
        }

        try
        {
            // 1) D3D11 硬件设备（需 BGRA 支持以兼容 WGC）
            // Vortice 3.8.3 的 D3D11CreateDevice 简化重载（6 参数）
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
                throw new InvalidOperationException("D3D11CreateDevice 返回 null，无法创建 D3D11 设备");
            }

            // 2) 包装为 IDirect3DDevice (WinRT)
            var dxgiDevice = _device.QueryInterface<IDXGIDevice>();
            int hr = NativeMethods.CreateDirect3D11DeviceFromDXGIDevice(dxgiDevice.NativePointer, out IntPtr pDev);
            if (hr < 0 || pDev == IntPtr.Zero)
            {
                throw new InvalidOperationException($"CreateDirect3D11DeviceFromDXGIDevice 失败 hr=0x{hr:X8}");
            }
            _winrtDevicePtr = pDev;
            Console.Error.WriteLine("[wgc] 已创建 D3D11 + IDirect3DDevice");

            // 3) 通过 IGraphicsCaptureItemInterop::CreateForWindow 创建捕获项
            _itemPtr = WinRt.CreateCaptureItemFromWindow(hwnd);
            var itemObj = (IGraphicsCaptureItem)Marshal.GetObjectForIUnknown(_itemPtr);
            itemObj.get_Size(out uint itemW, out uint itemH);
            Console.Error.WriteLine($"[wgc] 已创建 GraphicsCaptureItem size={itemW}x{itemH}");

            // 4) 创建帧池（IDirect3D11CaptureFramePoolStatics::Create）
            // 帧池使用源窗口的尺寸，与 WGC 约定一致
            _framePoolPtr = WinRt.CreateFramePool(
                _winrtDevicePtr,
                PixelFormatB8G8R8A8,
                bufferCount: 2,
                width: itemW,
                height: itemH);

            // 5) 通过 IDirect3D11CaptureFramePool::CreateCaptureSession 创建捕获会话
            var pool = (IDirect3D11CaptureFramePool)Marshal.GetObjectForIUnknown(_framePoolPtr);
            pool.CreateCaptureSession(_itemPtr, out _sessionPtr);
            if (_sessionPtr == IntPtr.Zero)
            {
                throw new InvalidOperationException("IDirect3D11CaptureFramePool::CreateCaptureSession 返回 null");
            }
            var session = (IGraphicsCaptureSession)Marshal.GetObjectForIUnknown(_sessionPtr);
            session.put_IsCursorCaptureEnabled(false);
            session.StartCapture();
            Console.Error.WriteLine("[wgc] 已启动 WGC 捕获会话");

            // 6) 轮询主循环：每 1ms 调 TryGetNextFrame，节流到目标 FPS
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
                        try
                        {
                            Marshal.Release(framePtr);
                        }
                        catch { }
                    }
                }

                long now = DateTime.UtcNow.Ticks;
                if (_frameCount > 0 && now - _lastFrameActivityTicks > StallTimeoutTicksLong)
                {
                    Console.Error.WriteLine($"[wgc] {StallTimeoutTicksLong / 10_000_000L}s 无新帧，判定窗口/会话失效，退出");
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
        var frame = (IDirect3D11CaptureFrame)Marshal.GetObjectForIUnknown(framePtr);
        frame.get_Surface(out IntPtr surfacePtr);
        if (surfacePtr == IntPtr.Zero) return;
        try
        {
            // 2) IDirect3DSurface -> IDXGISurface (via IDirect3DDxgiInterfaceAccess)
            IntPtr dxgiSurfaceUnknown = WinRt.CreateDxgiSurfaceFromDirect3DSurface(surfacePtr);
            try
            {
                var dxgiSurface = new Vortice.DXGI.IDXGISurface(dxgiSurfaceUnknown);
                using var sourceTexture = dxgiSurface.QueryInterface<ID3D11Texture2D>();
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
            try { Marshal.Release(_sessionPtr); } catch { }
            _sessionPtr = IntPtr.Zero;
        }
        if (_framePoolPtr != IntPtr.Zero)
        {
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
