# capture-window.ps1
# 使用 Win32 PrintWindow + PW_RENDERFULLCONTENT 抓取指定窗口画面（BMP 帧流输出到 stdout）
# 支持窗口最小化/隐藏时的抓取
# 用法: powershell.exe -NoProfile -ExecutionPolicy Bypass -File capture-window.ps1 `
#           -Title "窗口标题" -Fps 15 -Width 1280 -Height 720

[CmdletBinding()]
param(
    [string]$Title = '',

    [long]$Hwnd = 0,

    [int]$Fps = 15,

    [int]$Width = 1280,

    [int]$Height = 720,

    [int]$MaxFrames = 0,           # 0 表示持续到进程被终止
    [switch]$AllowMinimized = $true,
    [int]$StartupTimeoutMs = 10000  # 等待窗口出现的最大毫秒
)

$ErrorActionPreference = 'Stop'

# --- 加载 Win32 API ---
Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.IO;
using System.Text;

public class WinCap {
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hwnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool GetClientRect(IntPtr hwnd, out RECT lpRect);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT lpwndpl);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindowDC(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern int ReleaseDC(IntPtr hwnd, IntPtr hDC);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WINDOWPLACEMENT {
        public uint length;
        public uint flags;
        public uint showCmd;
        public POINT ptMinPosition;
        public POINT ptMaxPosition;
        public RECT rcNormalPosition;
    }

    public const uint PW_RENDERFULLCONTENT = 0x00000002;
    public const uint PW_CLIENTONLY = 0x00000001;
}
"@ -ReferencedAssemblies System.Drawing, System.Windows.Forms

# --- 查找窗口（按标题模糊匹配，取第一个可见窗口） ---
function Find-WindowByTitle([string]$target, [int]$timeoutMs) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        $script:foundHwnd = [IntPtr]::Zero
        $script:foundTitle = ''
        $callback = [WinCap+EnumWindowsProc] {
            param($hwnd, $lparam)
            if (-not [WinCap]::IsWindowVisible($hwnd)) { return $true }
            $sb = New-Object System.Text.StringBuilder 512
            [WinCap]::GetWindowTextW($hwnd, $sb, 512) | Out-Null
            $wintitle = $sb.ToString()
            if ($wintitle.Length -gt 0 -and $wintitle -like "*$target*") {
                $script:foundHwnd = $hwnd
                $script:foundTitle = $wintitle
                return $false
            }
            return $true
        }
        [WinCap]::EnumWindows($callback, [IntPtr]::Zero) | Out-Null
        if ($script:foundHwnd -ne [IntPtr]::Zero) {
            return $script:foundHwnd
        }
        Start-Sleep -Milliseconds 200
    }
    return [IntPtr]::Zero
}

# --- 获取窗口应捕获的区域（最小化时使用 rcNormalPosition） ---
function Get-CaptureRect([IntPtr]$hwnd) {
    $placement = New-Object WinCap+WINDOWPLACEMENT
    $placement.length = [System.Runtime.InteropServices.Marshal]::SizeOf($placement)
    if (-not [WinCap]::GetWindowPlacement($hwnd, [ref]$placement)) {
        return $null
    }
    $isMinimized = [WinCap]::IsIconic($hwnd)

    if ($isMinimized) {
        # 最小化时使用 rcNormalPosition（窗口恢复正常时的位置）
        $r = $placement.rcNormalPosition
    } else {
        $r = New-Object WinCap+RECT
        if (-not [WinCap]::GetWindowRect($hwnd, [ref]$r)) { return $null }
    }

    $w = $r.Right - $r.Left
    $h = $r.Bottom - $r.Top
    if ($w -le 0 -or $h -le 0) { return $null }
    return @{ X = $r.Left; Y = $r.Top; Width = $w; Height = $h }
}

# --- 将 Bitmap 序列化为 BMP 字节数组 ---
function ConvertTo-BmpBytes([System.Drawing.Bitmap]$bmp) {
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $bytes = $ms.ToArray()
    $ms.Dispose()
    $bmp.Dispose()
    return $bytes
}

# --- 主流程 ---
$hwnd = [IntPtr]$Hwnd
if ($hwnd -eq [IntPtr]::Zero -or -not [WinCap]::IsWindow($hwnd)) {
    $hwnd = Find-WindowByTitle -target $Title -timeoutMs $StartupTimeoutMs
}
if ($hwnd -eq [IntPtr]::Zero) {
    [Console]::Error.WriteLine("ERROR: invalid hwnd=$Hwnd and window not found for title='$Title' within ${StartupTimeoutMs}ms")
    exit 2
}

[Console]::Error.WriteLine("capture-window: hwnd=$hwnd title='$Title' fps=$Fps target=${Width}x${Height}")

# 设置 Console 为二进制模式，避免 stdout 被自动转换
try {
    [Console]::OpenStandardOutput() | Out-Null
} catch {}

$frameIntervalMs = [int](1000 / $Fps)
if ($frameIntervalMs -lt 10) { $frameIntervalMs = 10 }
$frameCount = 0
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$stdout = [Console]::OpenStandardOutput()

while ($true) {
    if ($MaxFrames -gt 0 -and $frameCount -ge $MaxFrames) { break }

    $frameStart = $sw.ElapsedMilliseconds

    if (-not [WinCap]::IsWindow($hwnd)) {
        $hwnd = Find-WindowByTitle -target $Title -timeoutMs 2000
        if ($hwnd -eq [IntPtr]::Zero) {
            [Console]::Error.WriteLine("capture-window: window disappeared, exiting")
            break
        }
    }

    $rect = Get-CaptureRect -hwnd $hwnd
    if ($null -eq $rect) {
        Start-Sleep -Milliseconds $frameIntervalMs
        continue
    }

    $capW = $rect.Width
    $capH = $rect.Height

    try {
        $bmp = New-Object System.Drawing.Bitmap($capW, $capH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $hdc = $g.GetHdc()
        $ok = [WinCap]::PrintWindow($hwnd, $hdc, [WinCap]::PW_RENDERFULLCONTENT)
        $g.ReleaseHdc($hdc)
        $g.Dispose()

        if (-not $ok) {
            $bmp.Dispose()
            [Console]::Error.WriteLine("capture-window: PrintWindow returned false at frame $frameCount")
            Start-Sleep -Milliseconds $frameIntervalMs
            continue
        }

        # 保存为 BMP
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
        $bytes = $ms.ToArray()
        $ms.Dispose()
        $bmp.Dispose()

        # 写入 stdout（前 4 字节为 LE 长度，后跟 BMP 字节）
        $lenBytes = [BitConverter]::GetBytes([int]$bytes.Length)
        $stdout.Write($lenBytes, 0, 4)
        $stdout.Write($bytes, 0, $bytes.Length)
        $stdout.Flush()
        $frameCount += 1
    } catch {
        [Console]::Error.WriteLine("capture-window: frame error: $($_.Exception.Message)")
    }

    $elapsed = $sw.ElapsedMilliseconds - $frameStart
    $remaining = $frameIntervalMs - $elapsed
    if ($remaining -gt 0) {
        Start-Sleep -Milliseconds $remaining
    }
}

[Console]::Error.WriteLine("capture-window: total frames=$frameCount elapsed_ms=$($sw.ElapsedMilliseconds)")
exit 0
