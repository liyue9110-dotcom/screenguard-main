# WGC Capture (Windows.Graphics.Capture)

支持最小化/遮挡/隐藏窗口抓帧。Windows 10 1903+。

## 编译

需要安装 .NET 8 SDK：https://dotnet.microsoft.com/download/dotnet/8.0

```cmd
cd packages\server-app\native\wgc-capture
dotnet publish -c Release
```

或运行仓库根目录的 `build-wgc.cmd`（待提供）。

编译产物路径：
```
bin\Release\net8.0-windows10.0.19041.0\win-x64\publish\wgc-capture.exe
```

## 用法

```
wgc-capture.exe --wait-title "窗口标题" --fps 15 --width 1280 --height 720
```

参数：
- `--hwnd <HWND>` 目标窗口句柄
- `--wait-title <TITLE>` 按窗口标题子串等待匹配（推荐）
- `--wait-timeout <MS>` 等待超时，默认 10000
- `--fps <N>` 目标帧率，默认 15
- `--width/--height` 输出尺寸提示

## 输出

stdout 二进制流（**先长度后数据**）：

```
[4 字节 LE 长度][BMP 数据][4 字节 LE 长度][BMP 数据] ...
```

stderr 为日志。

## 依赖

- `Microsoft.Windows.SDK.NET` 10.0.19041.41
- `Vortice.Windows` 3.6.0

## 原理

- `ID3D11Device` (Vortice) → 通过 `CreateDirect3D11DeviceFromDXGIDevice` 转成 `IDirect3DDevice` (WinRT)
- `GraphicsCaptureItemInterop.CreateFromWindow(hwnd)` 创建捕获项
- `Direct3D11CaptureFramePool` 接收 GPU 帧
- GPU 纹理 → staging texture → 内存映射 → `System.Drawing.Bitmap`
- Bitmap → BMP 字节数组 → stdout

## 限制

- 仅 Windows 10 1903 (build 18362) 及以上
- 仅 x64
- 需安装 .NET 8 桌面运行时
