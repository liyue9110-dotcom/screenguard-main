# -------------------------------------------------------------------------
# capture-window-track.ps1
# -------------------------------------------------------------------------
# OBS 级别的窗口追踪捕获：
#   - 窗口最小化：通过 WINDOWPLACEMENT 获取正常位置后仍可捕获
#   - 窗口移动：每帧检测位置变化，通过 stderr 广播新坐标
#   - 窗口被遮挡：使用 PrintWindow + PW_RENDERFULLCONTENT 穿透遮挡
#   - 窗口消失后重现：自动等待窗口恢复
#   - 输出 raw BGRA 像素流（无 BMP 编码开销，适配 GPU 编码管线）
#
# 用法: powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass ^
#           -File capture-window-track.ps1 -Title "窗口标题" -Fps 15
#
# stdout: [4B LE totalLen][4B width][4B height][4B rowPitch][BGRA pixels]
# stderr: [track] x=... y=... w=... h=... (窗口位置/尺寸变化时)
# -------------------------------------------------------------------------
[CmdletBinding()]
param(
    [string]$Title = '',

    [long]$Hwnd = 0,

    [int]$Fps = 15,

    [int]$Width = 1280,

    [int]$Height = 720,

    [int]$StartupTimeoutMs = 30000,

    [switch]$NoBmp = $true,

    [int]$MaxFrames = 0
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Collections.Generic;

public class ObsCap {
    // Window tracking
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hwnd, out RECT lpRect);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool GetWindowPlacement(IntPtr hwnd, ref WINDOWPLACEMENT lpwndpl);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hwnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hwnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowTextW(IntPtr hWnd, StringBuilder text, int count);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassNameW(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern int GetWindowThreadProcessId(IntPtr hwnd, out int lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;  public int Top;
        public int Right; public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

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
    public const uint SW_RESTORE = 9;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_ASYNCWINDOWPOS = 0x4000;

    // Find all windows matching title (case-insensitive substring)
    public static List<IntPtr> FindWindowsByTitle(string title) {
        var results = new List<IntPtr>();
        EnumWindows((hwnd, lParam) => {
            var sb = new StringBuilder(512);
            GetWindowTextW(hwnd, sb, 512);
            var t = sb.ToString();
            if (t.Length > 0 && t.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) {
                results.Add(hwnd);
            }
            return true;
        }, IntPtr.Zero);
        return results;
    }

    // Get the most reliable capture rect for a window
    public static bool GetCaptureRect(IntPtr hwnd, out RECT rect, out bool isMinimized) {
        rect = new RECT();
        isMinimized = false;
        if (!IsWindow(hwnd)) return false;

        var placement = new WINDOWPLACEMENT();
        placement.length = (uint)Marshal.SizeOf<WINDOWPLACEMENT>();
        bool hasPlacement = GetWindowPlacement(hwnd, ref placement);

        isMinimized = IsIconic(hwnd);

            if (isMinimized && hasPlacement) {
            rect = placement.rcNormalPosition;
            int w = rect.Right - rect.Left;
            int h = rect.Bottom - rect.Top;
            return w > 0 && h > 0;
        }

        RECT wr;
        if (GetWindowRect(hwnd, out wr)) {
            rect = wr;
            int w = rect.Right - rect.Left;
            int h = rect.Bottom - rect.Top;
            return w > 0 && h > 0;
        }

        if (hasPlacement && (placement.rcNormalPosition.Right - placement.rcNormalPosition.Left) > 0) {
            rect = placement.rcNormalPosition;
            return true;
        }

        return false;
    }
}
'@ -ReferencedAssemblies System.Drawing

# -------------------------------------------------------------------------
# 查找匹配窗口（不限可见性）
# -------------------------------------------------------------------------
function Find-BestWindow {
    param([string]$targetTitle)
    $windows = [ObsCap]::FindWindowsByTitle($targetTitle)
    if ($windows.Count -eq 0) { return [IntPtr]::Zero }

    # 优先可见窗口，其次最小化窗口，最后 hidden
    foreach ($hwnd in $windows) {
        if ([ObsCap]::IsWindowVisible($hwnd) -and -not [ObsCap]::IsIconic($hwnd)) {
            return $hwnd
        }
    }
    foreach ($hwnd in $windows) {
        if ([ObsCap]::IsIconic($hwnd)) { return $hwnd }
    }
    return $windows[0]
}

function Write-FrameHeader {
    param([byte[]]$pixels, [int]$w, [int]$h, [int]$rowPitch)
    $dataLen = $pixels.Length
    $totalLen = 16 + $dataLen
    $header = @(
        [BitConverter]::GetBytes([int]$totalLen),
        [BitConverter]::GetBytes([int]$w),
        [BitConverter]::GetBytes([int]$h),
        [BitConverter]::GetBytes([int]$rowPitch)
    )
    $stdout.Write($header[0], 0, 4)
    $stdout.Write($header[1], 0, 4)
    $stdout.Write($header[2], 0, 4)
    $stdout.Write($header[3], 0, 4)
    $stdout.Write($pixels, 0, $pixels.Length)
    $stdout.Flush()
}

function Write-FrameRawBgra {
    param([System.Drawing.Bitmap]$bmp)
    # LockBits for direct pixel access
    $bmpData = $bmp.LockBits(
        [System.Drawing.Rectangle]::new(0, 0, $bmp.Width, $bmp.Height),
        [System.Drawing.Imaging.ImageLockMode]::ReadOnly,
        [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
    )
    $rowPitch = [Math]::Abs($bmpData.Stride)
    $totalLen = 16 + ($bmp.Height * $rowPitch)
    $rawSize = $bmp.Height * $rowPitch
    $raw = New-Object byte[] $rawSize
    [System.Runtime.InteropServices.Marshal]::Copy($bmpData.Scan0, $raw, 0, $rawSize)
    $bmp.UnlockBits($bmpData)

    Write-FrameHeader -pixels $raw -w $bmp.Width -h $bmp.Height -rowPitch $rowPitch
}

# -------------------------------------------------------------------------
# 主循环
# -------------------------------------------------------------------------
$frameIntervalMs = [Math]::Max(1, [int](1000 / $Fps))
$stdout = [Console]::OpenStandardOutput()
$lastRect = $null
$minimizedFrames = 0
$MAX_MINIMIZED_FRAMES = 300  # 5s @ 60fps scan before scaling back

[Console]::Error.WriteLine("[track] Starting window capture for title='$Title' fps=$Fps")

# Phase 1: wait for window
$hwnd = [IntPtr]$Hwnd
$hasProvidedWindow = $hwnd -ne [IntPtr]::Zero -and [ObsCap]::IsWindow($hwnd)
if (-not $hasProvidedWindow) { $hwnd = [IntPtr]::Zero }
$deadline = (Get-Date).AddMilliseconds($StartupTimeoutMs)
while ((Get-Date) -lt $deadline) {
    if ($hwnd -ne [IntPtr]::Zero) { break }
    if ([string]::IsNullOrWhiteSpace($Title)) { break }
    $hwnd = Find-BestWindow -targetTitle $Title
    if ($hwnd -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 500
}

if ($hwnd -eq [IntPtr]::Zero) {
    [Console]::Error.WriteLine("[track] ERROR: invalid hwnd=$Hwnd and no matching title within ${StartupTimeoutMs}ms")
    exit 2
}

[Console]::Error.WriteLine("[track] Found window hwnd=$hwnd")

$frameCount = 0
$restartAttempts = 0
$sw = [System.Diagnostics.Stopwatch]::StartNew()

:MAIN_LOOP while ($true) {
    if ($MaxFrames -gt 0 -and $frameCount -ge $MaxFrames) { break }
    $frameStart = $sw.ElapsedMilliseconds

    # Check window still exists
    if (-not [ObsCap]::IsWindow($hwnd)) {
        [Console]::Error.WriteLine("[track] Window destroyed, searching again...")
        $hwnd = [IntPtr]::Zero
        $deadline2 = (Get-Date).AddMilliseconds(30000)
        while ((Get-Date) -lt $deadline2) {
            $hwnd = Find-BestWindow -targetTitle $Title
            if ($hwnd -ne [IntPtr]::Zero -and [ObsCap]::IsWindow($hwnd)) { break }
            Start-Sleep -Milliseconds 500
        }
        if ($hwnd -eq [IntPtr]::Zero -or -not [ObsCap]::IsWindow($hwnd)) {
            [Console]::Error.WriteLine("[track] Window permanently lost, exiting")
            exit 3
        }
        $lastRect = $null
        [Console]::Error.WriteLine("[track] Reacquired window hwnd=$hwnd")
    }

    # Get capture rect
    [ObsCap+RECT]$rect = New-Object ObsCap+RECT
    $isMinimized = $false
    $gotRect = [ObsCap]::GetCaptureRect($hwnd, [ref]$rect, [ref]$isMinimized)

    if (-not $gotRect) {
        Start-Sleep -Milliseconds $frameIntervalMs
        continue
    }

    # Detect position/size change
    if ($lastRect -eq $null -or -not $rect.Equals($lastRect)) {
        [Console]::Error.WriteLine("[track] rect_change x=$($rect.Left) y=$($rect.Top) w=$($rect.Right - $rect.Left) h=$($rect.Bottom - $rect.Top) minimized=$isMinimized")
        $lastRect = $rect
    }

    # Check if window has been minimized too long (fade out frame rate)
    if ($isMinimized) {
        $minimizedFrames++
        if ($minimizedFrames -gt $MAX_MINIMIZED_FRAMES) {
            Start-Sleep -Milliseconds 2000
            continue
        }
    } else {
        $minimizedFrames = 0
    }

    $capW = $rect.Right - $rect.Left
    $capH = $rect.Bottom - $rect.Top

    $srcBmp = $null
    $outBmp = $null
    try {
        # Capture at native window size
        $srcBmp = New-Object System.Drawing.Bitmap(
            [Math]::Max(1, $capW),
            [Math]::Max(1, $capH),
            [System.Drawing.Imaging.PixelFormat]::Format32bppArgb
        )
        $g = [System.Drawing.Graphics]::FromImage($srcBmp)
        $g.Clear([System.Drawing.Color]::Black)
        $hdc = $g.GetHdc()

        $ok = $false
        try {
            $ok = [ObsCap]::PrintWindow($hwnd, $hdc, [ObsCap]::PW_RENDERFULLCONTENT)
        } catch {
            $ok = $false
        }

        $g.ReleaseHdc($hdc)
        $g.Dispose()

        if (-not $ok) {
            $srcBmp.Dispose()
            if ($frameCount -gt 0 -and $frameCount % 60 -eq 0) {
                [Console]::Error.WriteLine("[track] PrintWindow failed at frame $frameCount (isMinimized=$isMinimized)")
            }
        } else {
            if ($capW -eq $Width -and $capH -eq $Height) {
                # Normal path: preserve native size and avoid an expensive
                # per-frame resize. FFmpeg scales once in the encoder graph.
                Write-FrameRawBgra -bmp $srcBmp
                $srcBmp.Dispose()
            } else {
                # Window was resized after capture started. Keep the rawvideo
                # dimensions stable, but use fast bilinear scaling so capture
                # can still maintain real-time cadence.
                $outBmp = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
                $outG = [System.Drawing.Graphics]::FromImage($outBmp)
                $outG.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
                $outG.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighSpeed
                $outG.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::Bilinear
                $outG.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighSpeed
                $outG.DrawImage($srcBmp, 0, 0, $Width, $Height)
                $outG.Dispose()
                $srcBmp.Dispose()
                Write-FrameRawBgra -bmp $outBmp
                $outBmp.Dispose()
            }
            $frameCount++
        }
    } catch {
        if ($null -ne $outBmp) { try { $outBmp.Dispose() } catch {} }
        if ($null -ne $srcBmp) { try { $srcBmp.Dispose() } catch {} }
        [Console]::Error.WriteLine("[track] Frame error: $($_.Exception.Message)")
    }

    $elapsed = $sw.ElapsedMilliseconds - $frameStart
    $remaining = $frameIntervalMs - $elapsed
    if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
}

[Console]::Error.WriteLine("[track] Exiting: frames=$frameCount")
exit 0
