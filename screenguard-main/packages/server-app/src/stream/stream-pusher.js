const { spawn, spawnSync } = require('child_process');
const { Transform } = require('stream');
const fs = require('fs');
const path = require('path');
const config = require('../utils/app-config');
const { generateHostPublishToken } = require('../utils/host-token');
const { getModuleLogger } = require('../utils/logger');

const logger = getModuleLogger('stream-pusher');

const CAPTURE_SCRIPT_PATH = path.resolve(__dirname, '../../scripts/capture-window.ps1');
const WGC_CAPTURE_EXE = path.resolve(__dirname, '../../native/wgc-capture/bin/Release/net8.0/win-x64/publish/wgc-capture.exe');
const WGC_CAPTURE_EXE_DEBUG = path.resolve(__dirname, '../../native/wgc-capture/bin/Debug/net8.0/win-x64/publish/wgc-capture.exe');

function resolveWgcCaptureExe() {
  // In dev mode, look inside the package's native/ folder.
  if (fs.existsSync(WGC_CAPTURE_EXE)) return WGC_CAPTURE_EXE;
  if (fs.existsSync(WGC_CAPTURE_EXE_DEBUG)) return WGC_CAPTURE_EXE_DEBUG;
  // In packaged builds, wgc-capture.exe is bundled under resources/native/
  // (configured via extraResources in package.json). The exe needs its
  // sibling DLLs (System.Drawing.Common, Vortice.*, etc.), so the entire
  // publish folder is copied to resources/native/wgc-capture/.
  if (process.resourcesPath) {
    const candidates = [
      path.join(process.resourcesPath, 'native', 'wgc-capture', 'wgc-capture.exe'),
      path.join(process.resourcesPath, 'native', 'wgc-capture.exe')
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function resolveCaptureScript() {
  // In dev mode, the script lives inside the package's scripts/ folder.
  if (fs.existsSync(CAPTURE_SCRIPT_PATH)) return CAPTURE_SCRIPT_PATH;
  // In packaged builds, capture-window.ps1 is bundled under
  // resources/scripts/ via extraResources in package.json.
  if (process.resourcesPath) {
    const candidates = [
      path.join(process.resourcesPath, 'scripts', 'capture-window.ps1'),
      path.join(process.resourcesPath, 'capture-window.ps1')
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

class BmpFrameUnwrapper extends Transform {
  constructor() {
    super();
    this.buffer = Buffer.alloc(0);
  }
  _transform(chunk, _encoding, callback) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const frameLen = this.buffer.readInt32LE(0);
      if (!Number.isFinite(frameLen) || frameLen <= 0 || frameLen > 50 * 1024 * 1024) {
        this.buffer = Buffer.alloc(0);
        callback(new Error(`Invalid BMP frame length: ${frameLen}`));
        return;
      }
      if (this.buffer.length < 4 + frameLen) break;
      const frame = this.buffer.slice(4, 4 + frameLen);
      this.buffer = this.buffer.slice(4 + frameLen);
      this.push(frame);
    }
    callback();
  }
}

const BENIGN_FFMPEG_ERROR_PATTERNS = [
  /failed to update header with correct filesize/i,
  /failed to update header with correct duration/i
];

function isBenignFfmpegLine(line = '') {
  return BENIGN_FFMPEG_ERROR_PATTERNS.some((pattern) => pattern.test(String(line || '')));
}

function normalizeWindowTitle(title = '') {
  return String(title || '')
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function buildWindowTitleCandidates(sourceName = '', sourceTitleCandidates = []) {
  const rawCandidates = Array.isArray(sourceTitleCandidates)
    ? [...sourceTitleCandidates]
    : [sourceTitleCandidates];
  rawCandidates.push(sourceName);

  const candidates = [];
  const add = (value) => {
    const normalized = normalizeWindowTitle(value);
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };

  for (const rawTitle of rawCandidates) {
    const title = normalizeWindowTitle(rawTitle);
    add(title);

    // Electron's desktopCapturer can include Edge/Chrome tab-count/profile
    // text that gdigrab cannot always resolve as an exact Win32 title.
    add(title.replace(/\s+和另外\s+\d+\s+个页面\s+-\s+用户配置\s+\d+\s+-\s+(Microsoft Edge|Google Chrome|Mozilla Firefox|Firefox|Chrome|Edge)$/i, ' - $1'));
    add(title.replace(/\s+-\s+用户配置\s+\d+\s+(?=-\s*(Microsoft Edge|Google Chrome|Mozilla Firefox|Firefox|Chrome|Edge)$)/i, ' '));
    add(title.replace(/\s+和另外\s+\d+\s+个页面\s+(?=-\s*(用户配置\s+\d+\s+-\s*)?(Microsoft Edge|Google Chrome|Mozilla Firefox|Firefox|Chrome|Edge)$)/i, ' '));
    add(title.replace(/\s+和另外\s+\d+\s+个页面\s+-\s+用户配置\s+\d+\s+/i, ' '));
  }

  return candidates.length > 0 ? candidates : ['desktop'];
}

function clampTitleIndex(index, length) {
  const parsed = Number(index);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(Math.floor(parsed), Math.max(0, length - 1));
}

function isWindowTitleOpenFailure(message = '') {
  return /i\/o error|cannot find|no such|not found|error opening|failed to open|could not find/i.test(String(message || ''));
}

function parseElectronWindowHandle(sourceId = '') {
  const match = /^window:(\d+)(?::|$)/.exec(String(sourceId || ''));
  if (!match) return null;
  const hwnd = Number(match[1]);
  return Number.isFinite(hwnd) && hwnd > 0 ? Math.floor(hwnd) : null;
}

function tokenizeWindowTitle(title = '') {
  return normalizeWindowTitle(title)
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function isGenericBrowserTitle(title = '') {
  return /^(microsoft edge|edge|google chrome|chrome|mozilla firefox|firefox)$/i.test(
    normalizeWindowTitle(title)
  );
}

function scoreWindowTitleMatch(windowTitle = '', titleCandidates = []) {
  const title = normalizeWindowTitle(windowTitle).toLowerCase();
  if (!title) return 0;
  const genericWindowTitle = isGenericBrowserTitle(title);

  let bestScore = 0;
  for (const rawCandidate of titleCandidates) {
    const candidate = normalizeWindowTitle(rawCandidate).toLowerCase();
    if (!candidate) continue;

    let score = 0;
    if (title === candidate) {
      score = 120;
    } else if (title.includes(candidate) || candidate.includes(title)) {
      const shorter = Math.min(title.length, candidate.length);
      const longer = Math.max(title.length, candidate.length);
      score = 80 + Math.round((shorter / Math.max(1, longer)) * 25);
    } else {
      const candidateTokens = tokenizeWindowTitle(candidate);
      const titleTokens = tokenizeWindowTitle(title);
      const titleTokenSet = new Set(titleTokens);
      const matched = candidateTokens.filter((token) => titleTokenSet.has(token)).length;
      if (matched > 0 && candidateTokens.length > 0) {
        const coverage = matched / candidateTokens.length;
        const density = matched / Math.max(1, titleTokens.length);
        score = Math.round(coverage * 72 + density * 18);
      }
    }

    if (genericWindowTitle || isGenericBrowserTitle(candidate)) {
      score = Math.min(score, 42);
    }
    bestScore = Math.max(bestScore, score);
  }

  return bestScore;
}

function resolveWindowRegionFromSourceId(sourceId = '') {
  if (process.platform !== 'win32') return null;
  const hwnd = parseElectronWindowHandle(sourceId);
  if (!hwnd) return null;

  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public struct SGRECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}

public static class SGNativeMethods {
  [DllImport("user32.dll")]
  public static extern bool IsWindow(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out SGRECT lpRect);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
}
'@
$hwnd = [IntPtr]${hwnd}
if (-not [SGNativeMethods]::IsWindow($hwnd)) { throw 'NOT_A_WINDOW' }
$rect = New-Object SGRECT
if (-not [SGNativeMethods]::GetWindowRect($hwnd, [ref]$rect)) { throw 'GET_WINDOW_RECT_FAILED' }
$title = New-Object System.Text.StringBuilder 512
[void][SGNativeMethods]::GetWindowText($hwnd, $title, $title.Capacity)
[pscustomobject]@{
  x = $rect.Left
  y = $rect.Top
  width = ($rect.Right - $rect.Left)
  height = ($rect.Bottom - $rect.Top)
  title = $title.ToString()
} | ConvertTo-Json -Compress
`;

  const result = spawnSync('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script
  ], {
    encoding: 'utf8',
    timeout: 2500,
    windowsHide: true
  });

  if (result.status !== 0 || !result.stdout) {
    logger.warn('Unable to resolve window region from source id', {
      sourceId,
      status: result.status,
      stderr: String(result.stderr || '').slice(0, 240)
    });
    return null;
  }

  try {
    const parsed = JSON.parse(result.stdout.trim());
    const width = Number(parsed.width);
    const height = Number(parsed.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) {
      return null;
    }
    return {
      x: Math.floor(Number(parsed.x || 0)),
      y: Math.floor(Number(parsed.y || 0)),
      width: Math.floor(width),
      height: Math.floor(height),
      title: normalizeWindowTitle(parsed.title || ''),
      hwnd,
      method: 'source-id'
    };
  } catch (error) {
    logger.warn('Unable to parse window region lookup output', {
      sourceId,
      error: error.message,
      stdout: String(result.stdout || '').slice(0, 240)
    });
    return null;
  }
}

function enumerateVisibleWindows() {
  if (process.platform !== 'win32') return [];

  const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public struct SGRECT {
  public int Left;
  public int Top;
  public int Right;
  public int Bottom;
}

public delegate bool SGEnumWindowsProc(IntPtr hWnd, IntPtr lParam);

public static class SGNativeWindowEnum {
  [DllImport("user32.dll")]
  public static extern bool EnumWindows(SGEnumWindowsProc lpEnumFunc, IntPtr lParam);

  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);

  [DllImport("user32.dll")]
  public static extern bool GetWindowRect(IntPtr hWnd, out SGRECT lpRect);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowTextLength(IntPtr hWnd);

  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
}
'@
$windows = New-Object System.Collections.Generic.List[object]
$callback = [SGEnumWindowsProc]{
  param([IntPtr]$hWnd, [IntPtr]$lParam)
  if (-not [SGNativeWindowEnum]::IsWindowVisible($hWnd)) { return $true }
  $length = [SGNativeWindowEnum]::GetWindowTextLength($hWnd)
  if ($length -le 0) { return $true }
  $titleBuilder = New-Object System.Text.StringBuilder ($length + 1)
  [void][SGNativeWindowEnum]::GetWindowText($hWnd, $titleBuilder, $titleBuilder.Capacity)
  $title = $titleBuilder.ToString()
  if ([string]::IsNullOrWhiteSpace($title)) { return $true }
  $rect = New-Object SGRECT
  if (-not [SGNativeWindowEnum]::GetWindowRect($hWnd, [ref]$rect)) { return $true }
  $width = $rect.Right - $rect.Left
  $height = $rect.Bottom - $rect.Top
  if ($width -lt 16 -or $height -lt 16) { return $true }
  $windows.Add([pscustomobject]@{
    hwnd = $hWnd.ToInt64()
    title = $title
    x = $rect.Left
    y = $rect.Top
    width = $width
    height = $height
  })
  return $true
}
[void][SGNativeWindowEnum]::EnumWindows($callback, [IntPtr]::Zero)
$windows | ConvertTo-Json -Compress
`;

  const result = spawnSync('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script
  ], {
    encoding: 'utf8',
    timeout: 3000,
    windowsHide: true,
    maxBuffer: 1024 * 1024
  });

  if (result.status !== 0 || !result.stdout) {
    logger.warn('Unable to enumerate visible windows for app capture', {
      status: result.status,
      stderr: String(result.stderr || '').slice(0, 300)
    });
    return [];
  }

  try {
    const parsed = JSON.parse(result.stdout.trim());
    return (Array.isArray(parsed) ? parsed : [parsed])
      .map((item) => ({
        hwnd: Number(item.hwnd || 0),
        title: normalizeWindowTitle(item.title || ''),
        x: Math.floor(Number(item.x || 0)),
        y: Math.floor(Number(item.y || 0)),
        width: Math.floor(Number(item.width || 0)),
        height: Math.floor(Number(item.height || 0))
      }))
      .filter((item) => item.title && item.width >= 16 && item.height >= 16);
  } catch (error) {
    logger.warn('Unable to parse visible window enumeration output', {
      error: error.message,
      stdout: String(result.stdout || '').slice(0, 300)
    });
    return [];
  }
}

function resolveWindowRegionFromTitleCandidates(sourceName = '', titleCandidates = []) {
  if (process.platform !== 'win32') return null;
  const candidates = buildWindowTitleCandidates(sourceName, titleCandidates);
  const windows = enumerateVisibleWindows();
  let best = null;

  for (const item of windows) {
    const score = scoreWindowTitleMatch(item.title, candidates);
    if (!best || score > best.score) {
      best = { ...item, score };
    }
  }

  if (!best || best.score < 65) {
    logger.warn('No matching visible window found for app capture', {
      sourceName,
      titleCandidates: candidates.slice(0, 8),
      best: best ? { title: best.title, score: best.score } : null
    });
    return null;
  }

  logger.info('Resolved app capture window by visible-window enumeration', {
    sourceName,
    matchedTitle: best.title,
    score: best.score,
    hwnd: best.hwnd,
    region: { x: best.x, y: best.y, width: best.width, height: best.height }
  });

  return {
    x: best.x,
    y: best.y,
    width: best.width,
    height: best.height,
    title: best.title,
    hwnd: best.hwnd,
    score: best.score,
    method: 'window-enum'
  };
}

function resolveWindowCaptureTarget(sourceId = '', sourceName = '', titleCandidates = []) {
  return (
    resolveWindowRegionFromSourceId(sourceId) ||
    resolveWindowRegionFromTitleCandidates(sourceName, titleCandidates)
  );
}

class StreamPusher {
  constructor({ onStats, onState, onConfig }) {
    this.onStats = onStats;
    this.onState = onState;
    this.onConfig = onConfig;
    this.child = null;
    this.captureChild = null;
    this.restartCount = 0;
    this.lastPayload = null;
    this.stderrBuffer = '';
    this.lastErrorLine = '';
    this.stderrTail = [];
    this.stopping = false;
    this.retryTimer = null;
    this.autoDowngraded = false;
    // -------------------------------------------------------------------------
    // Transient-error auto-reconnect (Plan A)
    // -------------------------------------------------------------------------
    // FFmpeg can self-exit with code=0 (or a short-lived non-zero code) when
    // the underlying capture pipeline hits a transient OS-level error that
    // we know how to recover from: gdigrab "Failed to capture image (error 5)
    // / desktop: I/O error", pipe broken under load, RTMP socket glitch
    // mid-stream, etc. These are NOT user-initiated stops and they do NOT
    // mean "推流失败" — the desktop is still there, RTMP is still up, and an
    // immediate restart usually succeeds. Without auto-reconnect the UI
    // flips to "stopped" and the operator has to click 开始推流 manually.
    //
    // Limits / contract:
    //  - Per push session, at most MAX_TRANSIENT_RESTARTS (3) auto-retries.
    //  - Exponential backoff: 1s, 2s, 4s.
    //  - Only triggers on a curated set of "transient" exit signatures. Any
    //    other non-zero exit (e.g. "Conversion failed" → RTMP reject) keeps
    //    its existing per-cause handler and is NOT touched by this branch.
    //  - User-initiated stop() always wins (stopping=true short-circuits).
    //  - Every attempt is logged in detail (trigger, stderr tail, delay,
    //    attempt number, last-successful-time) so the operator can see in
    //    combined-*.log exactly when and why we restarted.
    // -------------------------------------------------------------------------
    this.MAX_TRANSIENT_RESTARTS = 3;
    this.transientRestartCount = 0;
    this.transientRestartHistory = []; // {at, attempt, trigger, exitMessage, delayMs, recovered}
    this.lastSuccessfulStartAt = null;
  }

  _emitState(state, extra = {}) {
    if (typeof this.onState === 'function') this.onState({ state, ...extra });
  }

  _buildArgs({ captureMode, sourceId, sourceName, sourceTitleCandidates, sourceTitleCandidateIndex, sourceCaptureStrategy, captureBackend: requestedCaptureBackend, region, fps, bitrate, resolution, token }) {
    const [w, h] = String(resolution || config.get('capture.defaultResolution')).split('x').map(Number);
    const useFps = Number(fps || config.get('capture.defaultFps'));
    const useBitrate = Number(bitrate || config.get('capture.defaultBitrate'));
    const titleCandidates = buildWindowTitleCandidates(sourceName, sourceTitleCandidates);
    const titleCandidateIndex = clampTitleIndex(sourceTitleCandidateIndex, titleCandidates.length);
    const normalizedTitle = titleCandidates[titleCandidateIndex] || 'desktop';
    const normalizedRegion = {
      x: Math.max(0, Number(region?.x || 0)),
      y: Math.max(0, Number(region?.y || 0)),
      width: Math.max(16, Number(region?.width || w)),
      height: Math.max(16, Number(region?.height || h))
    };
    const isWindows = process.platform === 'win32';
    const windowRegion = (isWindows && (captureMode === 'app' || captureMode === 'window'))
      ? resolveWindowCaptureTarget(sourceId, sourceName, titleCandidates)
      : null;
    const ffmpegRegion = windowRegion || normalizedRegion;
    const requestedCaptureStrategy = String(sourceCaptureStrategy || '').toLowerCase();
    const useWindowRegionFallback = requestedCaptureStrategy === 'region' && !!windowRegion;
    const windowCaptureMethod = windowRegion
      ? useWindowRegionFallback
        ? `${windowRegion.method || 'window'}-region`
        : `${windowRegion.method || 'window'}-title`
      : 'title';

    const args = [];
    let useWgc = false;
    let usePrintWindow = false;
    let captureArgs = null;
    let captureCmd = null;
    let captureTitleForLog = null;
    let captureBackend = 'gdigrab';

    if (isWindows) {
      const wantsWindowCapture = (captureMode === 'app' || captureMode === 'window');
      // Resolve the requested backend from the CURRENT payload (not from
      // this.lastPayload — that field is only written after this method
      // returns, so reading it here would always see the previous attempt's
      // value and silently re-select WGC on the very first retry that asks
      // for printwindow). Fall back to this.lastPayload for legacy callers
      // that mutate the field directly.
      const requestedBackendRaw = String(
        requestedCaptureBackend ||
        this.lastPayload?.captureBackend ||
        ''
      ).toLowerCase();
      const skipWgc = requestedBackendRaw === 'gdigrab' || requestedBackendRaw === 'printwindow';
      const skipPrintWindow = requestedBackendRaw === 'wgc' || requestedBackendRaw === 'gdigrab';
      const wgcExePath = wantsWindowCapture && !skipWgc ? resolveWgcCaptureExe() : null;
      const printWindowScript = wantsWindowCapture && !wgcExePath && !skipPrintWindow ? resolveCaptureScript() : null;
      const printWindowAvailable = !!printWindowScript;
      const targetTitle = windowRegion?.title || normalizedTitle;

      if (wgcExePath) {
        // 优先使用 WGC（Windows.Graphics.Capture），支持最小化/遮挡/隐藏窗口
        useWgc = true;
        captureBackend = 'wgc';
        captureCmd = wgcExePath;
        captureArgs = [
          '--wait-title', targetTitle,
          '--wait-timeout', '10000',
          '--fps', String(useFps),
          '--width', String(w),
          '--height', String(h)
        ];
        captureTitleForLog = targetTitle;
        args.push('-f', 'image2pipe', '-framerate', String(useFps), '-i', 'pipe:0');
      } else if (printWindowAvailable) {
        // 回退到 PowerShell + PrintWindow（不支持最小化浏览器/GPU 应用）
        usePrintWindow = true;
        captureBackend = 'printwindow';
        captureCmd = 'powershell.exe';
        captureArgs = [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-Command', `& '${printWindowScript.replace(/'/g, "''")}' -Title '${targetTitle.replace(/'/g, "''")}' -Fps ${useFps} -Width ${w} -Height ${h}`
        ];
        captureTitleForLog = targetTitle;
        args.push('-f', 'image2pipe', '-framerate', String(useFps), '-i', 'pipe:0');
      } else {
        args.push('-f', 'gdigrab', '-draw_mouse', '1', '-framerate', String(useFps));
        if (wantsWindowCapture) {
          if (useWindowRegionFallback) {
            args.push(
              '-offset_x', String(windowRegion.x),
              '-offset_y', String(windowRegion.y),
              '-video_size', `${windowRegion.width}x${windowRegion.height}`,
              '-i', 'desktop'
            );
          } else if (windowRegion?.title) {
            args.push('-i', `title=${windowRegion.title}`);
          } else {
            args.push('-i', `title=${normalizedTitle}`);
          }
        } else {
          if (captureMode === 'region') {
            args.push(
              '-offset_x', String(normalizedRegion.x),
              '-offset_y', String(normalizedRegion.y),
              '-video_size', `${normalizedRegion.width}x${normalizedRegion.height}`
            );
          }
          args.push('-i', 'desktop');
        }
      }
    } else {
      // macOS/Linux开发环境下使用测试信号源，避免平台采集设备差异导致流程无法联调
      args.push('-re', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${useFps}`);
    }

    args.push(
      '-c:v', 'libx264',
      '-preset', 'faster',
      '-tune', 'zerolatency',
      '-b:v', `${useBitrate}k`,
      '-maxrate', `${Math.floor(useBitrate * 1.1)}k`,
      '-bufsize', `${useBitrate * 2}k`,
      '-r', String(useFps),
      '-g', String(useFps * 2),
      '-sc_threshold', '0',
      '-force_key_frames', 'expr:gte(t,n_forced*1)',
      '-pix_fmt', 'yuv420p',
      '-s', `${w}x${h}`,
      '-f', 'flv',
      `rtmp://127.0.0.1:${config.get('server.rtmpPort')}/live/main?token=${encodeURIComponent(token)}`
    );

    const inputLabel = captureMode === 'region'
      ? `region(${normalizedRegion.x},${normalizedRegion.y},${normalizedRegion.width},${normalizedRegion.height})`
      : windowRegion
        ? useWindowRegionFallback
          ? `app-region(${windowRegion.x},${windowRegion.y},${windowRegion.width},${windowRegion.height})`
          : windowRegion.title || normalizedTitle
      : normalizedTitle;
    return {
      args,
      useFps,
      useBitrate,
      width: w,
      height: h,
      inputLabel,
      normalizedRegion: ffmpegRegion,
      requestedRegion: normalizedRegion,
      windowRegion,
      windowCaptureMethod,
      titleCandidates,
      titleCandidateIndex,
      useWgc,
      usePrintWindow,
      captureCmd,
      captureArgs,
      captureTitleForLog,
      captureBackend
    };
  }

  _resolveFfmpegBin() {
    const isWindows = process.platform === 'win32';
    const bundledDir = process.resourcesPath ? path.join(process.resourcesPath, 'ffmpeg') : null;

    if (isWindows) {
      if (process.env.SG_FFMPEG_PATH && fs.existsSync(process.env.SG_FFMPEG_PATH)) {
        return process.env.SG_FFMPEG_PATH;
      }

      const winFallbacks = [
        bundledDir ? path.join(bundledDir, 'ffmpeg.exe') : null,
        path.resolve(__dirname, '../../../../.local/bin/ffmpeg.exe'),
        path.resolve(__dirname, '../../../../.local/win32-x64/ffmpeg.exe')
      ].filter(Boolean);
      for (const candidate of winFallbacks) {
        if (fs.existsSync(candidate)) return candidate;
      }

      const whereResult = spawnSync('where', ['ffmpeg'], { encoding: 'utf8' });
      if (whereResult.status === 0 && whereResult.stdout) {
        const first = whereResult.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
        if (first) return first;
      }

      return 'ffmpeg';
    }

    const unixCandidates = [
      process.env.SG_FFMPEG_PATH || null,
      path.resolve(__dirname, '../../../../.local/bin/ffmpeg'),
      bundledDir ? path.join(bundledDir, 'ffmpeg') : null
    ].filter(Boolean);
    for (const candidate of unixCandidates) {
      if (fs.existsSync(candidate)) return candidate;
    }

    return 'ffmpeg';
  }

  start(payload = {}, options = {}) {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const token = generateHostPublishToken('main');
    const requestedTitleIndex = options.titleCandidateIndex ?? payload.sourceTitleCandidateIndex ?? 0;
    const candidatePayload = {
      ...payload,
      sourceTitleCandidateIndex: requestedTitleIndex,
      token
    };
    const {
      args,
      useFps,
      useBitrate,
      width,
      height,
      inputLabel,
      normalizedRegion,
      requestedRegion,
      windowRegion,
      windowCaptureMethod,
      titleCandidates,
      titleCandidateIndex,
      useWgc,
      usePrintWindow,
      captureCmd,
      captureArgs,
      captureTitleForLog,
      captureBackend
    } = this._buildArgs(candidatePayload);
    this.lastPayload = {
      ...payload,
      sourceTitleCandidates: titleCandidates,
      sourceTitleCandidateIndex: titleCandidateIndex,
      sourceCaptureStrategy: candidatePayload.sourceCaptureStrategy
    };
    if (!options.isRetry) {
      this.autoDowngraded = false;
    }

    if (this.child) this.stop();

    const ffmpegBin = this._resolveFfmpegBin();
    const safeArgs = args.map((arg) => String(arg).replace(/token=[^&\s]+/gi, 'token=***'));
    logger.streamEvent('start', {
      isRetry: !!options.isRetry,
      restartCount: this.restartCount,
      ffmpegBin,
      captureMode: payload.captureMode || 'screen',
      sourceName: payload.sourceName || 'desktop',
      sourceTitleCandidateIndex: titleCandidateIndex,
      sourceTitleCandidates: titleCandidates,
      region: payload.captureMode === 'region' ? requestedRegion : null,
      windowRegion,
      windowCaptureMethod,
      sourceCaptureStrategy: candidatePayload.sourceCaptureStrategy || 'auto',
      resolution: `${width}x${height}`,
      fps: useFps,
      bitrate: useBitrate,
      ffmpegArgs: safeArgs,
      captureBackend
    });

    const useAuxCapture = (useWgc || usePrintWindow) && captureCmd && captureArgs;
    if (useAuxCapture) {
      // Explicit log so the operator can trace the exact backend selection
      // in %APPDATA%\ScreenGuardServer\logs\server\combined-*.log. This
      // answers "which capture method did we pick for this window?" without
      // having to correlate multiple stream:capture-* events.
      logger.info(`Spawning ${captureBackend} capture process`, {
        backend: captureBackend,
        cmd: captureCmd,
        argsPreview: (captureArgs || []).map((a) => String(a).slice(0, 200)),
        targetTitle: captureTitleForLog,
        requestedBackend: String(this.lastPayload?.captureBackend || '').toLowerCase() || 'auto',
        captureScriptPath: usePrintWindow ? captureCmd : null
      });
      this.captureChild = spawn(captureCmd, captureArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      this.captureChild.stderr.on('data', (buf) => {
        const line = buf.toString().trim();
        if (!line) return;
        logger.streamEvent('capture-stderr', { line: line.slice(0, 400), backend: captureBackend });
        // Also stash into stderrTail so the UI can show the capture-side error
        // when the ffmpeg child exits with code 1 immediately (e.g. capture
        // produced no frames because the WGC session never started).
        this.stderrTail.push(`[${captureBackend}] ${line.slice(0, 320)}`);
        if (this.stderrTail.length > 40) this.stderrTail.shift();
        this.lastErrorLine = `[${captureBackend}] ${line.slice(0, 400)}`;
      });
      this.captureChild.on('error', (error) => {
        logger.error(`${captureBackend} capture process failed to start`, { error: error.message, cmd: captureCmd });
        this._emitState('error', { message: `窗口捕获进程启动失败 (${captureBackend}): ${error.message}` });
      });
      this.captureChild.on('exit', (code, signal) => {
        // Surface non-zero capture-exit codes loudly. When the WGC / PW
        // child dies immediately (code != 0 and no frames ever produced)
        // ffmpeg will follow with "End of file" on pipe:0; this line is
        // the root cause the operator needs to see.
        if (code !== 0) {
          logger.error(`${captureBackend} capture child exited non-zero`, {
            code,
            signal,
            backend: captureBackend,
            targetTitle: captureTitleForLog,
            lastStderr: this.stderrTail.slice(-3)
          });
        } else {
          logger.streamEvent('capture-exit', { code, signal, backend: captureBackend });
        }
        this.captureChild = null;
      });
      this.child = spawn(ffmpegBin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
      const unwrapper = new BmpFrameUnwrapper();
      unwrapper.on('error', (err) => {
        logger.warn('BMP frame unwrapper error', { error: err.message });
        if (this.child && !this.child.killed) {
          this.child.kill('SIGTERM');
        }
      });
      this.captureChild.stdout.pipe(unwrapper).pipe(this.child.stdin);
    } else {
      // gdigrab / screen-capture branch — log the exact ffmpeg args we're
      // launching so the operator can confirm the chosen input source.
      logger.info('Spawning ffmpeg (no auxiliary capture process)', {
        backend: captureBackend,
        ffmpegBin,
        ffmpegArgs: safeArgs
      });
      this.child = spawn(ffmpegBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    }
    this.stderrBuffer = '';
    this.lastErrorLine = '';
    this.stderrTail = [];
    if (!options.isRetry) this.restartCount = 0;

    if (typeof this.onConfig === 'function') {
      this.onConfig({
        fps: useFps,
        bitrate: useBitrate,
        resolution: `${width}x${height}`,
        captureMode: payload.captureMode || 'screen',
        sourceName: payload.sourceName || 'desktop',
        sourceTitleCandidates: titleCandidates,
        region: payload.captureMode === 'region' ? requestedRegion : null,
        windowRegion: windowRegion || null,
        windowCaptureMethod
      });
    }

    this._emitState('streaming', { input: inputLabel });

    // Mark this push session as "successfully started" so the transient
    // auto-reconnect handler can compute streamUptimeSec when FFmpeg
    // eventually dies. Set AFTER _emitState('streaming') so the timestamp
    // reflects the moment the operator sees "streaming", not the moment
    // we kicked off spawn().
    this.lastSuccessfulStartAt = Date.now();
    // If we got here from a transient auto-reconnect timer (last entry in
    // history not yet marked recovered), this counts as a successful
    // recovery.
    if (this.transientRestartHistory.length > 0) {
      const last = this.transientRestartHistory[this.transientRestartHistory.length - 1];
      if (last.recovered === undefined) this._recordTransientResult(true);
    }

    this.child.stderr.on('data', (buf) => {
      this.stderrBuffer += buf.toString();
      const lines = this.stderrBuffer.split(/[\r\n]+/);
      this.stderrBuffer = lines.pop() || '';

      for (const line of lines) {
        const normalizedLine = String(line || '').trim();
        if (normalizedLine) {
          this.stderrTail.push(normalizedLine.slice(0, 320));
          if (this.stderrTail.length > 40) this.stderrTail.shift();
        }

        if (/error|failed|invalid|cannot|no such|not found/i.test(line) && !isBenignFfmpegLine(line)) {
          const isGenericConversionFailure = /conversion failed/i.test(line);
          if (!isGenericConversionFailure || !this.lastErrorLine) {
            this.lastErrorLine = line.slice(0, 260);
          }
          logger.warn('FFmpeg stderr error line', { line: this.lastErrorLine });
        }

        const fpsMatch = /(?:^|\s)fps=\s*([0-9.]+)/.exec(line);
        const bitrateMatch = /(?:^|\s)bitrate=\s*([0-9.]+)kbits\/s/.exec(line);
        const droppedMatch = /(?:^|\s)drop=\s*([0-9.]+)/.exec(line);
        if (!fpsMatch && !bitrateMatch && !droppedMatch) continue;

        if (typeof this.onStats === 'function') {
          this.onStats({
            fps: fpsMatch ? Number(fpsMatch[1]) : 0,
            bitrateKbps: bitrateMatch ? Number(bitrateMatch[1]) : 0,
            droppedFrames: droppedMatch ? Number(droppedMatch[1]) : 0
          });
        }
      }
    });

    this.child.on('error', (error) => {
      const hint = process.platform === 'win32'
        ? '（内置 ffmpeg.exe 未找到或无法启动，请重新安装最新版服务端）'
        : '';
      // Record the error so the transient auto-reconnect handler can see it
      // in lastErrorLine if the child subsequently exits with the same
      // root cause (e.g. ENOENT races with the platform's exit event).
      this.lastErrorLine = `${error.code || ''} ${error.message}`.trim();
      logger.error('FFmpeg process spawn failed', { error, ffmpegBin });
      if (this.captureChild) {
        try { this.captureChild.kill('SIGTERM'); } catch (_) {}
        this.captureChild = null;
      }
      this._emitState('error', { message: `${error.message}${hint}` });
    });

    this.child.on('exit', (code) => {
      this.child = null;
      if (this.captureChild) {
        try { this.captureChild.kill('SIGTERM'); } catch (_) {}
        this.captureChild = null;
      }
      if (this.stopping) {
        this.stopping = false;
        this._emitState('stopped', { code: code ?? 0 });
        return;
      }
      const exitMessage = this._getExitMessage(code);

      // ---------------------------------------------------------------------
      // Transient-error auto-reconnect (Plan A) — runs BEFORE the per-cause
      // branches below. We intentionally check this first because gdigrab
      // can exit with code=0 after "desktop: I/O error" (FFmpeg treats
      // unrecoverable device-context loss as a clean exit, not a crash),
      // and we want to restart the stream instead of dropping it to
      // "stopped". If the restart budget is exhausted, fall through to the
      // normal exit handling so the operator sees the original error.
      // ---------------------------------------------------------------------
      const transientTrigger = this._matchTransientError();
      if (transientTrigger) {
        logger.info('FFmpeg exit classified as transient', {
          code,
          trigger: transientTrigger,
          attempt: this.transientRestartCount + 1,
          max: this.MAX_TRANSIENT_RESTARTS,
          exitMessage
        });
        const scheduled = this._scheduleTransientRestart(transientTrigger, exitMessage);
        if (scheduled) return; // retry will fire from the timer
        // scheduled===false means we exhausted the budget or lost
        // lastPayload — fall through so the existing branches surface a
        // real error to the operator.
      }
      const shouldFallbackToRegion =
        code !== 0 &&
        (payload.captureMode === 'app' || payload.captureMode === 'window') &&
        windowRegion &&
        /-title$/.test(windowCaptureMethod) &&
        isWindowTitleOpenFailure(exitMessage) &&
        candidatePayload.sourceCaptureStrategy !== 'region';
      if (shouldFallbackToRegion) {
        logger.warn('Application window title capture failed, falling back to window region capture', {
          code,
          exitMessage,
          sourceId: payload.sourceId,
          sourceName: payload.sourceName,
          windowCaptureMethod,
          fallbackRegion: windowRegion
        });
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: '应用标题捕获失败，已切换到窗口区域捕获'
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          sourceCaptureStrategy: 'region',
          fps: useFps,
          bitrate: useBitrate,
          resolution: `${width}x${height}`
        }, { isRetry: true, titleCandidateIndex }), 800);
        return;
      }
      const shouldTryNextTitle =
        code !== 0 &&
        (payload.captureMode === 'app' || payload.captureMode === 'window') &&
        windowCaptureMethod === 'title' &&
        titleCandidateIndex < titleCandidates.length - 1 &&
        isWindowTitleOpenFailure(exitMessage);
      if (shouldTryNextTitle) {
        const nextIndex = titleCandidateIndex + 1;
        logger.warn('Application window title failed, trying fallback title', {
          code,
          exitMessage,
          failedTitle: titleCandidates[titleCandidateIndex],
          nextTitle: titleCandidates[nextIndex],
          nextIndex,
          totalCandidates: titleCandidates.length
        });
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: `应用窗口标题匹配失败，正在尝试备用标题：${titleCandidates[nextIndex]}`
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          sourceTitleCandidateIndex: nextIndex,
          fps: useFps,
          bitrate: useBitrate,
          resolution: `${width}x${height}`
        }, { isRetry: true, titleCandidateIndex: nextIndex }), 800);
        return;
      }
      const titleCaptureExhausted =
        code !== 0 &&
        (payload.captureMode === 'app' || payload.captureMode === 'window') &&
        windowCaptureMethod === 'title' &&
        isWindowTitleOpenFailure(exitMessage);
      if (titleCaptureExhausted) {
        logger.error('Application window title capture failed after all candidates', {
          code,
          exitMessage,
          sourceId: payload.sourceId,
          sourceName: payload.sourceName,
          titleCandidates
        });
        this._emitState('stopped', {
          code,
          message: `${exitMessage}。应用窗口无法按标题捕获，请重新刷新采集源后再选，或改用框选捕获。`
        });
        return;
      }
      if (code !== 0 && this._hasOnlyBenignExitNoise()) {
        logger.info('FFmpeg stopped with benign FLV trailer warning', { code });
        this._emitState('stopped', { code: 0 });
        return;
      }
      const shouldDowngrade =
        /conversion failed/i.test(exitMessage) &&
        !this.autoDowngraded;
      if (code !== 0 && shouldDowngrade) {
        logger.error('FFmpeg exited with non-zero code', {
          code,
          exitMessage,
          action: 'auto-downgrade'
        });
        logger.warn('FFmpeg exited with conversion failure, auto-downgrade applied', {
          code,
          exitMessage
        });
        this.autoDowngraded = true;
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: `${exitMessage}，已自动降级到 1280x720/15fps/1500kbps`
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          resolution: '1280x720',
          fps: 15,
          bitrate: 1500
        }, { isRetry: true }), 1500);
        return;
      }
      // "Conversion failed!" from ffmpeg almost always means NodeMediaServer
      // rejected the new publisher (stream cleanup delay, channel still held
      // by a previous session, RTMP token expired, etc.). Retrying with the
      // same parameters / same channel will hit the same wall, and the old
      // code path also tried to "downgrade" resolution/fps/bitrate which
      // doesn't help. Stop and surface the error to the operator so they
      // can wait a few seconds and click "开始推流" again manually.
      const isConversionFailure = /conversion failed/i.test(exitMessage);
      if (code !== 0 && isConversionFailure) {
        logger.error('FFmpeg reported Conversion failed (RTMP publisher rejected); stopping without retry', {
          code,
          exitMessage
        });
        this._emitState('stopped', {
          code,
          message: `RTMP 推流被服务器拒绝（Conversion failed）。请等待 5 秒后再次点击"开始推流"。${exitMessage}`
        });
        return;
      }
      // WGC crashes with AccessViolationException for some window types
      // (Electron-rendered, UWP, MPO surfaces, DWM thumbnails). When that
      // happens the capture child dies immediately and ffmpeg reads EOF on
      // pipe:0. Step away from WGC and fall through to gdigrab. Because
      // ffmpeg's gdigrab `-i title=…` is also unreliable for the same
      // window types (FindWindow / DWM access issues), we ask the
      // auto-downgrade to capture the window's *region* of the desktop
      // (gdigrab `-i desktop -offset_x -offset_y -video_size`) in one
      // hop, skipping the doomed title-based intermediate.
      const wgcIncompatible =
        /\[wgc\]\s*Fatal error|System\.AccessViolationException|get_Size/i.test(exitMessage);
      if (
        code !== 0 &&
        wgcIncompatible &&
        !this.autoDowngradedWgc
      ) {
        this.autoDowngradedWgc = true;
        // Prefer PowerShell PrintWindow over GDIGrab region fallback:
        // PrintWindow can capture Chromium / UWP / MPO surfaces (which is
        // exactly the class of windows WGC just failed on), it follows the
        // window as it moves, and it sees through occluders (the WM_PRINT
        // message bypasses DWM composition). GDIGrab region is only used
        // as a last resort when the script is missing.
        const nextBackend = resolveCaptureScript() ? 'printwindow' : 'gdigrab';
        const nextScriptPath = nextBackend === 'printwindow' ? resolveCaptureScript() : null;
        const downgradeMessage = nextBackend === 'printwindow'
          ? `[wgc] 在此窗口上触发 AccessViolationException，已自动降级为 PowerShell PrintWindow（穿透遮挡、跟随移动）。${exitMessage}`
          : `[wgc] 在此窗口上触发 AccessViolationException，已自动降级为抓取该窗口所在桌面区域（gdigrab）。${exitMessage}`;
        logger.error('WGC capture crashed on this window; auto-downgrading', {
          exitMessage,
          nextBackend,
          nextScriptPath,
          autoDowngradedWgc: this.autoDowngradedWgc
        });
        logger.warn('WGC → nextBackend decision', {
          from: 'wgc',
          to: nextBackend,
          reason: 'WGC AccessViolationException on this window class',
          nextScriptPath,
          regionFallback: nextBackend === 'gdigrab' ? 'desktop region of the window rect' : null
        });
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: downgradeMessage
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          captureBackend: nextBackend,
          sourceCaptureStrategy: 'region'
        }, { isRetry: true }), 1500);
        return;
      }
      // PrintWindow script can fail for two reasons we should not loop on:
      //   1) PowerShell parse error / `CmdletBinding` rejected (BOM in
      //      .ps1, syntax error). The script exits 1 before ever calling
      //      PrintWindow.
      //   2) PrintWindow returned 0 / exception inside the loop.
      // In both cases we step down to gdigrab region (captures the window
      // rect via the desktop, follows it via WGC-style poll on every
      // retry). This is a one-shot downgrade so a fresh "开始推流" still
      // gets a chance to retry PrintWindow with a fixed script.
      const printWindowFailed =
        code !== 0 &&
        /\[printwindow\]/i.test(exitMessage) &&
        !this.autoDowngradedPrintWindow;
      if (printWindowFailed) {
        this.autoDowngradedPrintWindow = true;
        const nextBackend = 'gdigrab';
        logger.error('PrintWindow capture failed on this window; auto-downgrading to gdigrab region', {
          exitMessage,
          nextBackend,
          autoDowngradedPrintWindow: this.autoDowngradedPrintWindow
        });
        logger.warn('printwindow → nextBackend decision', {
          from: 'printwindow',
          to: nextBackend,
          reason: 'PrintWindow script exited non-zero on this window',
          exitMessage
        });
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: `PrintWindow 抓取失败，已自动降级为抓取该窗口所在桌面区域（gdigrab）。${exitMessage}`
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          captureBackend: nextBackend,
          sourceCaptureStrategy: 'region'
        }, { isRetry: true }), 1500);
        return;
      }
      if (code !== 0 && this.restartCount < 3) {
        this.restartCount += 1;
        logger.error('FFmpeg exited with non-zero code', {
          code,
          exitMessage,
          action: 'retry'
        });
        logger.warn('FFmpeg exited unexpectedly, scheduling retry', {
          code,
          retry: this.restartCount,
          exitMessage
        });
        this._emitState('reconnecting', { retry: this.restartCount, message: exitMessage });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          sourceTitleCandidateIndex: 0,
          fps: useFps,
          bitrate: useBitrate,
          resolution: `${width}x${height}`
        }, { isRetry: true, titleCandidateIndex: 0 }), 5000);
      } else {
        if (code !== 0) {
          logger.error('FFmpeg stopped with non-zero exit', { code, exitMessage });
        } else {
          logger.info('FFmpeg stopped normally', { code: 0 });
        }
        this._emitState('stopped', { code, message: code === 0 ? null : exitMessage });
      }
    });
  }

  stop() {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.restartCount = 0;
    // Snapshot the transient-reconnect history before we wipe it, so the
    // operator can correlate "I clicked 停止推流" with "we auto-restarted N
    // times before you stopped" in combined-*.log.
    if (this.transientRestartHistory.length > 0) {
      logger.info('Stop requested — clearing transient-restart history', {
        totalAttemptsThisSession: this.transientRestartHistory.length,
        history: this.transientRestartHistory.slice()
      });
    }
    this.transientRestartCount = 0;
    this.transientRestartHistory = [];
    this.lastSuccessfulStartAt = null;
    // Reset the one-shot downgrade flags so the next "开始推流" click
    // gets a fresh capture-backend decision. Without this, the very
    // first stream of the process pins `autoDowngradedWgc=true` for
    // the lifetime of the StreamController and the user can never
    // re-attempt the WGC → printwindow chain after a manual stop.
    this.autoDowngraded = false;
    this.autoDowngradedWgc = false;
    this.autoDowngradedPrintWindow = false;
    if (this.captureChild) {
      try { this.captureChild.kill('SIGTERM'); } catch (_) {}
      this.captureChild = null;
    }
    if (!this.child) {
      logger.info('Stop requested but FFmpeg process is not running');
      this._emitState('stopped');
      return;
    }
    logger.streamEvent('stop', { restartCount: this.restartCount });
    this.stopping = true;
    const childToKill = this.child;
    this.child = null;
    try { childToKill.kill('SIGTERM'); } catch (_) {}
    // Wait for the child to actually exit before letting a new start() go
    // through. Without this gap NodeMediaServer sometimes still has the old
    // publisher session open when a fresh ffmpeg tries to reconnect to the
    // same /live/main channel, returning "End of file" to the new ffmpeg
    // and leaving the UI in a stopped state even though the second start
    // call reported streaming.
    if (childToKill.exitCode === null && childToKill.signalCode === null) {
      const exited = new Promise((resolve) => {
        childToKill.once('exit', () => resolve());
        const timer = setTimeout(resolve, 2500);
        if (typeof timer.unref === 'function') timer.unref();
      });
      // We can't await inside a synchronous stop(), so block the event loop
      // for a short window — this is preferable to racing NMS's publisher
      // teardown and breaking the next stream. 2500 ms gives NodeMediaServer
      // enough time to fully close the old publisher session before a fresh
      // ffmpeg connects to the same /live/main channel.
      const wait = (deadline) => {
        if (childToKill.exitCode !== null || childToKill.signalCode !== null) return;
        if (Date.now() >= deadline) return;
        const remaining = Math.max(1, deadline - Date.now());
        setImmediate(() => wait(deadline));
      };
      wait(Date.now() + 2200);
      // Suppress unhandledRejection from the helper Promise if the exit
      // event never fires (the timeout above already covers us).
      exited.catch(() => {});
    }
  }

  _getExitMessage(code) {
    const specific = [...this.stderrTail]
      .reverse()
      .find((line) => (
        /server error|connection refused|i\/o error|broken pipe|permission denied|unauthorized|already publishing|error opening|failed to|invalid|cannot|no such|not found/i.test(line) &&
        !/conversion failed/i.test(line) &&
        !isBenignFfmpegLine(line)
      ));
    const tail = (this.stderrTail || []).slice(-5).join(' | ');
    if (specific) return tail ? `${specific} (${tail})` : specific;
    return tail || this.lastErrorLine || `ffmpeg exited with code ${code}`;
  }

  _hasOnlyBenignExitNoise() {
    const errorLikeLines = this.stderrTail.filter((line) => (
      /error|failed|invalid|cannot|no such|not found/i.test(line) &&
      !/conversion failed/i.test(line)
    ));
    return errorLikeLines.length > 0 && errorLikeLines.every(isBenignFfmpegLine);
  }

  // -------------------------------------------------------------------------
  // Transient-error auto-reconnect helpers
  // -------------------------------------------------------------------------

  /**
   * Curated set of "transient" FFmpeg exit signatures that we believe are
   * recoverable by an immediate restart of the same capture pipeline.
   * Anything that smells like a real failure (RTMP reject, bad codec args,
   * missing source window) is intentionally excluded.
   *
   * Each pattern is a (name, regex) pair so logs can show *which* pattern
   * fired (more useful than a giant disjunction of regexes).
   */
  static get TRANSIENT_ERROR_PATTERNS() {
    return [
      // gdigrab classic: GDI device context lost mid-stream
      ['gdigrab_io_error',        /Failed to capture image\s*\(error\s*5\)|desktop:\s*I\/O error/i],
      // generic Win32 access denied (parent admin process hit an elevated child window)
      ['access_denied',           /\baccess is denied\b|\berror 5\b/i],
      // RTMP socket glitch mid-stream
      ['rtmp_socket_reset',       /connection reset by peer|broken pipe|connection (was )?closed/i],
      // generic pipe errors from auxiliary capture child
      ['aux_pipe_error',          /pipe\s*(:\s*)?\b(error|broken|closed)/i]
    ];
  }

  /**
   * Returns the matched transient pattern name, or null if the exit is not
   * recoverable. The check is symmetric: it scans the same stderr tail that
   * _getExitMessage / the operator would see in the log, so a "false
   * positive" here means the same line shows up in combined-*.log.
   */
  _matchTransientError() {
    if (this.stopping) return null; // user-initiated stop, never auto-recover
    const haystack = (this.stderrTail || []).join('\n') + '\n' + (this.lastErrorLine || '');
    for (const [name, regex] of StreamPusher.TRANSIENT_ERROR_PATTERNS) {
      if (regex.test(haystack)) return name;
    }
    return null;
  }

  /**
   * Schedule an auto-reconnect attempt. Logs every decision with full
   * context so the operator can trace the exact sequence in
   * combined-*.log:
   *   - what triggered the restart (matched pattern)
   *   - what ffmpeg said before dying (last 5 stderr lines)
   *   - how long the stream was alive (lastSuccessfulStartAt)
   *   - which attempt this is (transientRestartCount / MAX_TRANSIENT_RESTARTS)
   *   - the actual delay before retry
   */
  _scheduleTransientRestart(triggerName, exitMessage) {
    if (this.transientRestartCount >= this.MAX_TRANSIENT_RESTARTS) {
      logger.warn('Transient-error auto-reconnect budget exhausted; surfacing to operator', {
        trigger: triggerName,
        attempt: this.transientRestartCount,
        max: this.MAX_TRANSIENT_RESTARTS,
        exitMessage,
        history: this.transientRestartHistory.slice()
      });
      return false;
    }
    this.transientRestartCount += 1;
    // Exponential backoff: 1s, 2s, 4s
    const delayMs = 1000 * Math.pow(2, this.transientRestartCount - 1);
    const lastPayload = this.lastPayload;
    if (!lastPayload) {
      logger.error('Transient-error auto-reconnect aborted: lastPayload is null', {
        trigger: triggerName,
        attempt: this.transientRestartCount
      });
      return false;
    }
    const startedAt = this.lastSuccessfulStartAt;
    const streamUptimeSec = startedAt
      ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000))
      : null;
    const historyEntry = {
      at: new Date().toISOString(),
      attempt: this.transientRestartCount,
      trigger: triggerName,
      exitMessage,
      delayMs,
      streamUptimeSec,
      stderrTail: (this.stderrTail || []).slice(-5)
    };
    this.transientRestartHistory.push(historyEntry);
    logger.warn('Auto-reconnecting stream after transient FFmpeg error', {
      trigger: triggerName,
      attempt: this.transientRestartCount,
      max: this.MAX_TRANSIENT_RESTARTS,
      delayMs,
      streamUptimeSec,
      ffmpegExitMessage: exitMessage,
      lastStderrLines: historyEntry.stderrTail
    });
    this._emitState('reconnecting', {
      retry: this.transientRestartCount,
      // Pure numeric message; UI combines with the streaming-state line.
      message: `检测到推流短暂中断（${triggerName}），${delayMs / 1000} 秒后自动重连（第 ${this.transientRestartCount}/${this.MAX_TRANSIENT_RESTARTS} 次）`
    });
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      // Re-launch with the SAME payload, same fps/bitrate/resolution. We do
      // NOT increment restartCount (that field is reserved for the legacy
      // "FFmpeg exited unexpectedly" handler at the bottom of the chain).
      this.start({ ...lastPayload }, { isRetry: true });
    }, delayMs);
    return true;
  }

  _recordTransientResult(recovered) {
    if (this.transientRestartHistory.length === 0) return;
    const last = this.transientRestartHistory[this.transientRestartHistory.length - 1];
    last.recovered = !!recovered;
    if (recovered) {
      logger.info('Transient auto-reconnect succeeded', {
        attempt: last.attempt,
        trigger: last.trigger,
        totalAttemptsThisSession: this.transientRestartHistory.length
      });
    } else {
      logger.error('Transient auto-reconnect attempt failed', {
        attempt: last.attempt,
        trigger: last.trigger,
        totalAttemptsThisSession: this.transientRestartHistory.length
      });
    }
  }
}

module.exports = {
  StreamPusher,
  _private: {
    normalizeWindowTitle,
    buildWindowTitleCandidates,
    parseElectronWindowHandle,
    tokenizeWindowTitle,
    scoreWindowTitleMatch
  }
};
