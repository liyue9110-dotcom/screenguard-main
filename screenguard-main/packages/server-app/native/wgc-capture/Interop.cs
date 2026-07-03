using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace WgcCapture;

/// <summary>
/// 通过原生 COM 接口调用 Windows.Graphics.Capture API。
/// 不依赖任何 WinRT 投影 / Windows SDK 元数据。
/// 所有 GUID 参考自公开文档和开源项目（VB6 WGC、WebRTC WgcCaptureSession）。
/// </summary>
internal static class WinRtGuids
{
    // --- 标准 WinRT / COM GUID ---
    public static readonly Guid IID_IUnknown = new("00000000-0000-0000-C000-000000000046");
    public static readonly Guid IID_IInspectable = new("AF86E2E0-B12D-4C6A-9C5A-D7AA65101E90");
    public static readonly Guid IID_IAgileObject = new("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90");
    public static readonly Guid IID_IClosable = new("30D5A829-7FA4-4026-83BB-D75BAE4DA99E");
    public static readonly Guid IID_IActivationFactory = new("00000035-0000-0000-C000-000000000046");

    // --- Direct3D / DXGI 互操作 ---
    public static readonly Guid IID_IDXGIDevice = new("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
    public static readonly Guid IID_ID3D11Texture2D = new("6F15AAF2-D208-4E89-9AB4-489535D34F9C");

    // --- WGC 接口（从 Win10 SDK 头文件 windows.graphics.capture.interop.h 等）---
    public static readonly Guid IID_IDirect3DDevice = new("A37624AB-8D5F-4650-9D3E-9EAE3D9BC670");
    public static readonly Guid IID_IDirect3DSurface = new("0BF4C146-39D7-44D5-992D-B4B2A6A8D2C0");
    public static readonly Guid IID_IGraphicsCaptureItem = new("79C3F95B-31F7-4EC2-A464-632EF5D30760");
    public static readonly Guid IID_IGraphicsCaptureItemInterop = new("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356");
    public static readonly Guid IID_IDirect3D11CaptureFrame = new("68B65687-C822-45BF-8251-41A61CF62D7E");
    public static readonly Guid IID_IDirect3D11CaptureFramePool = new("95A23B6E-3BBA-4D5E-9005-1C76E5B2C0A4");
    public static readonly Guid IID_IDirect3D11CaptureFramePoolStatics = new("7784056A-67AA-4D53-AE54-1088D5A8CA21");
    public static readonly Guid IID_IGraphicsCaptureSession = new("814E42A9-F70F-4AD7-939B-FDDCC6EB880D");
    public static readonly Guid IID_IGraphicsCaptureSessionStatics = new("2224A540-5974-49AA-B232-0882536F4CB5");
    public static readonly Guid IID_IDirect3DDxgiInterfaceAccess = new("A9B3D012-3DF2-4EE3-B8D1-8695D457D3C1");
    public static readonly Guid IID_ITypedEventHandler_Direct3D11CaptureFramePool_Object = new("9DE1C534-6AE1-11E0-84E1-18A905BCC53F");

    // --- 运行时类名 ---
    public const string RuntimeClass_Direct3D11CaptureFramePool = "Windows.Graphics.Capture.Direct3D11CaptureFramePool";
    public const string RuntimeClass_GraphicsCaptureItem = "Windows.Graphics.Capture.GraphicsCaptureItem";

    // --- DirectXPixelFormat 枚举值 ---
    public const int DirectXPixelFormat_B8G8R8A8UIntNormalized = 87;
}

/// <summary>
/// WinRT HSTRING 包装，RAII 管理生命周期。
/// </summary>
internal readonly struct HString : IDisposable
{
    public readonly IntPtr Handle;
    private HString(IntPtr handle) { Handle = handle; }

    public static HString Create(string value)
    {
        if (value == null) value = string.Empty;
        int hr = NativeMethods.WindowsCreateString(value, (uint)value.Length, out IntPtr h);
        if (hr < 0) throw Marshal.GetExceptionForHR(hr)!;
        return new HString(h);
    }

    public string GetString()
    {
        if (Handle == IntPtr.Zero) return string.Empty;
        uint len = NativeMethods.WindowsGetStringLen(Handle);
        if (len == 0) return string.Empty;
        IntPtr buffer = NativeMethods.WindowsGetStringRawBuffer(Handle, out _);
        return buffer == IntPtr.Zero ? string.Empty : Marshal.PtrToStringUni(buffer, (int)len);
    }

    public void Dispose()
    {
        if (Handle != IntPtr.Zero)
        {
            NativeMethods.WindowsDeleteString(Handle);
        }
    }

    public static implicit operator IntPtr(HString h) => h.Handle;
}

internal static class NativeMethods
{
    private const string ComBase = "combase.dll";
    private const string D3D11 = "d3d11.dll";
    private const string User32 = "user32.dll";

    // --- WinRT / Activation ---
    [DllImport(ComBase, PreserveSig = true)]
    public static extern int RoGetActivationFactory(
        IntPtr activatableClassId,
        ref Guid iid,
        out IntPtr factory);

    [DllImport(ComBase, PreserveSig = true)]
    public static extern int RoInitialize(int initType);

    [DllImport(ComBase, PreserveSig = true)]
    public static extern void RoUninitialize();

    [DllImport(ComBase, PreserveSig = true)]
    public static extern int WindowsCreateString(
        [MarshalAs(UnmanagedType.LPWStr)] string sourceString,
        uint length,
        out IntPtr hstring);

    [DllImport(ComBase, PreserveSig = true)]
    public static extern int WindowsDeleteString(IntPtr hstring);

    [DllImport(ComBase, PreserveSig = true)]
    public static extern uint WindowsGetStringLen(IntPtr hstring);

    [DllImport(ComBase, PreserveSig = true)]
    public static extern IntPtr WindowsGetStringRawBuffer(IntPtr hstring, out uint length);

    // --- D3D11 / Direct3DDevice 桥接 ---
    [DllImport(D3D11, EntryPoint = "CreateDirect3D11DeviceFromDXGIDevice", PreserveSig = true)]
    public static extern int CreateDirect3D11DeviceFromDXGIDevice(
        IntPtr dxgiDevice,
        out IntPtr graphicsDevice);

    // --- User32 for EnumWindows helper ---
    [DllImport(User32, CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);

    [DllImport(User32)]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport(User32)]
    public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
}

// =====================================================================
// WinRT 接口定义（vtable 顺序与 Windows SDK 一致）
// =====================================================================

[ComImport]
[Guid("AF86E2E0-B12D-4C6A-9C5A-D7AA65101E90")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IInspectable
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
}

[ComImport]
[Guid("30D5A829-7FA4-4026-83BB-D75BAE4DA99E")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IClosable
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
}

[ComImport]
[Guid("00000035-0000-0000-C000-000000000046")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IActivationFactory
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IActivationFactory
    void ActivateInstance(out IntPtr instance);
}

[ComImport]
[Guid("A37624AB-8D5F-4650-9D3E-9EAE3D9BC670")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3DDevice
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
    // IDirect3DDevice
    void Trim();
}

[ComImport]
[Guid("0BF4C146-39D7-44D5-992D-B4B2A6A8D2C0")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3DSurface
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
    // IDirect3DSurface::get_Description
    void get_Description(out IntPtr description);
}

[ComImport]
[Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IGraphicsCaptureItem
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
    // IGraphicsCaptureItem
    void get_DisplayName(out IntPtr displayName);
    void get_Size(out uint width, out uint height);
}

[ComImport]
[Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IGraphicsCaptureItemInterop
{
    // IUnknown
    // IGraphicsCaptureItemInterop
    void CreateForWindow(IntPtr hwnd, ref Guid iid, out IntPtr result);
    void CreateForMonitor(IntPtr hmonitor, ref Guid iid, out IntPtr result);
}

[ComImport]
[Guid("68B65687-C822-45BF-8251-41A61CF62D7E")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3D11CaptureFrame
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
    // IDirect3D11CaptureFrame
    void get_Surface(out IntPtr surface);
    void get_SystemRelativeTime(out long time);
    void get_ContentSize(out uint width, out uint height);
}

[ComImport]
[Guid("95A23B6E-3BBA-4D5E-9005-1C76E5B2C0A4")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3D11CaptureFramePool
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
    // IDirect3D11CaptureFramePool
    void Recreate(
        IntPtr device,
        int pixelFormat,
        int numberOfBuffers,
        uint width,
        uint height);
    void TryGetNextFrame(out IntPtr frame);
    void add_FrameArrived(IntPtr handler, out long token);
    void remove_FrameArrived(long token);
    void CreateCaptureSession(IntPtr item, out IntPtr session);
    void get_DispatcherQueue(out IntPtr queue);
}

[ComImport]
[Guid("7784056A-67AA-4D53-AE54-1088D5A8CA21")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3D11CaptureFramePoolStatics
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IDirect3D11CaptureFramePoolStatics
    void Create(
        IntPtr device,
        int pixelFormat,
        int numberOfBuffers,
        uint width,
        uint height,
        out IntPtr result);
    void CreateFreeThreaded(
        IntPtr device,
        int pixelFormat,
        int numberOfBuffers,
        uint width,
        uint height,
        out IntPtr result);
}

[ComImport]
[Guid("814E42A9-F70F-4AD7-939B-FDDCC6EB880D")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IGraphicsCaptureSession
{
    // IUnknown
    // IInspectable
    void GetIids(out uint iidCount, out IntPtr iids);
    void GetRuntimeClassName(out IntPtr className);
    void GetTrustLevel(out uint trustLevel);
    // IClosable
    void Close();
    // IGraphicsCaptureSession
    void StartCapture();
    void get_IsCursorCaptureEnabled(out bool value);
    void put_IsCursorCaptureEnabled(bool value);
}

[ComImport]
[Guid("A9B3D012-3DF2-4EE3-B8D1-8695D457D3C1")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDirect3DDxgiInterfaceAccess
{
    // IUnknown
    // IDirect3DDxgiInterfaceAccess
    void GetInterface(ref Guid iid, out IntPtr p);
}

[ComImport]
[Guid("9DE1C534-6AE1-11E0-84E1-18A905BCC53F")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface ITypedEventHandler
{
    void Invoke(IntPtr sender, IntPtr args);
}

/// <summary>
/// COM 工具方法：激活、QueryInterface、对象创建。
/// </summary>
internal static class WinRt
{
    public static int Initialize()
    {
        // RO_INIT_MULTITHREADED = 1
        return NativeMethods.RoInitialize(1);
    }

    public static void Uninitialize()
    {
        NativeMethods.RoUninitialize();
    }

    public static IntPtr GetActivationFactory(string runtimeClassName, ref Guid iid)
    {
        using HString className = HString.Create(runtimeClassName);
        int hr = NativeMethods.RoGetActivationFactory(className, ref iid, out IntPtr factory);
        if (hr < 0) throw Marshal.GetExceptionForHR(hr)!;
        return factory;
    }

    public static IntPtr CreateCaptureItemFromWindow(IntPtr hwnd)
    {
        Guid iid = WinRtGuids.IID_IGraphicsCaptureItemInterop;
        using HString className = HString.Create(WinRtGuids.RuntimeClass_GraphicsCaptureItem);
        IntPtr factoryPtr = GetActivationFactory(WinRtGuids.RuntimeClass_GraphicsCaptureItem, ref iid);
        try
        {
            var interop = (IGraphicsCaptureItemInterop)Marshal.GetObjectForIUnknown(factoryPtr);
            Guid itemIid = WinRtGuids.IID_IGraphicsCaptureItem;
            interop.CreateForWindow(hwnd, ref itemIid, out IntPtr itemPtr);
            if (itemPtr == IntPtr.Zero)
            {
                throw new InvalidOperationException("IGraphicsCaptureItemInterop::CreateForWindow 返回 null");
            }
            return itemPtr;
        }
        finally
        {
            Marshal.Release(factoryPtr);
        }
    }

    public static IntPtr CreateFramePool(IntPtr winrtDevice, int pixelFormat, int bufferCount, uint width, uint height)
    {
        Guid factoryIid = WinRtGuids.IID_IDirect3D11CaptureFramePoolStatics;
        IntPtr factoryPtr = GetActivationFactory(WinRtGuids.RuntimeClass_Direct3D11CaptureFramePool, ref factoryIid);
        try
        {
            var statics = (IDirect3D11CaptureFramePoolStatics)Marshal.GetObjectForIUnknown(factoryPtr);
            statics.Create(winrtDevice, pixelFormat, bufferCount, width, height, out IntPtr poolPtr);
            if (poolPtr == IntPtr.Zero)
            {
                throw new InvalidOperationException("IDirect3D11CaptureFramePoolStatics::Create 返回 null");
            }
            return poolPtr;
        }
        finally
        {
            Marshal.Release(factoryPtr);
        }
    }

    public static IntPtr CreateDxgiSurfaceFromDirect3DSurface(IntPtr direct3DSurfacePtr)
    {
        Guid accessIid = WinRtGuids.IID_IDirect3DDxgiInterfaceAccess;
        int hr = Marshal.QueryInterface(direct3DSurfacePtr, ref accessIid, out IntPtr accessPtr);
        if (hr < 0) throw Marshal.GetExceptionForHR(hr)!;
        try
        {
            var access = (IDirect3DDxgiInterfaceAccess)Marshal.GetObjectForIUnknown(accessPtr);
            Guid surfaceIid = WinRtGuids.IID_IUnknown;
            access.GetInterface(ref surfaceIid, out IntPtr pDxgiSurface);
            if (pDxgiSurface == IntPtr.Zero)
            {
                throw new InvalidOperationException("IDirect3DDxgiInterfaceAccess::GetInterface 返回 null");
            }
            return pDxgiSurface;
        }
        finally
        {
            Marshal.Release(accessPtr);
        }
    }
}
