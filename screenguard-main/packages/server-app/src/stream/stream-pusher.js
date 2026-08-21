const { spawn, spawnSync } = require('child_process');
const { Transform } = require('stream');
const fs = require('fs');
const path = require('path');
const config = require('../utils/app-config');
const { generateHostPublishToken } = require('../utils/host-token');
const { getModuleLogger } = require('../utils/logger');
const {
  detectGpuType,
  getEncoderForCodec,
  getHwaccelArgs,
  buildEncoderArgs,
  buildOutputArgs,
  buildOverlayArgs,
  detectFullGpuInfo
} = require('./gpu-detector');
const RecordingService = require('./recording-service');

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

const TRACK_SCRIPT_PATH = path.resolve(__dirname, '../../scripts/capture-window-track.ps1');

function resolveTrackCaptureScript() {
  if (fs.existsSync(TRACK_SCRIPT_PATH)) return TRACK_SCRIPT_PATH;
  if (process.resourcesPath) {
    const candidate = path.join(process.resourcesPath, 'scripts', 'capture-window-track.ps1');
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function nextContentCaptureBackend(currentBackend) {
  if (currentBackend === 'wgc' && resolveTrackCaptureScript()) return 'windowtrack';
  if ((currentBackend === 'wgc' || currentBackend === 'windowtrack') && resolveCaptureScript()) {
    return 'printwindow';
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

class RawFrameUnwrapper extends Transform {
  // Reads WGC raw format: [4B totalLen][4B width][4B height][4B rowPitch][BGRA data]
  // Outputs cleaned BGRA data with rowPitch → contiguous conversion
  constructor() {
    super();
    this.buffer = Buffer.alloc(0);
  }
  _transform(chunk, _encoding, callback) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 16) {
      const totalLen = this.buffer.readInt32LE(0);
      const fw = this.buffer.readInt32LE(4);
      const fh = this.buffer.readInt32LE(8);
      const rowPitch = this.buffer.readInt32LE(12);
      if (!Number.isFinite(totalLen) || totalLen <= 16 || totalLen > 200 * 1024 * 1024 ||
          !Number.isFinite(fw) || fw < 1 || fw > 8192 ||
          !Number.isFinite(fh) || fh < 1 || fh > 8192) {
        this.buffer = Buffer.alloc(0);
        callback(new Error(`Invalid raw frame header: totalLen=${totalLen} w=${fw} h=${fh} pitch=${rowPitch}`));
        return;
      }
      if (this.buffer.length < totalLen) break;
      // Extract data: starts at offset 16, length = totalLen - 16
      const dataLen = totalLen - 16;
      const dataStart = 16;
      const targetRowLen = fw * 4;

      if (rowPitch === targetRowLen) {
        // No padding, direct copy
        const frame = this.buffer.slice(dataStart, dataStart + dataLen);
        this.buffer = this.buffer.slice(totalLen);
        this.push(frame);
      } else {
        // RowPitch > width*4: copy row-by-row
        const output = Buffer.alloc(fh * targetRowLen);
        for (let y = 0; y < fh; y++) {
          const srcOffset = dataStart + y * rowPitch;
          const dstOffset = y * targetRowLen;
          this.buffer.copy(output, dstOffset, srcOffset, srcOffset + targetRowLen);
        }
        this.buffer = this.buffer.slice(totalLen);
        this.push(output);
      }
    }
    callback();
  }
}

const BENIGN_FFMPEG_ERROR_PATTERNS = [
  /failed to update header with correct filesize/i,
  /failed to update header with correct duration/i
];

const HW_ENCODER_FAILURE_PATTERNS = [
  /Cannot load nvenc/i,
  /Cannot load cuvid/i,
  /h264_nvenc.*not found/i,
  /No capable devices found/i,
  /Driver does not support/i,
  /nvEncodeAPI.*failed/i,
  /cuInit.*failed/i,
  /CUDA_ERROR/i,
  /AMF.*not available/i,
  /h264_amf.*failed/i,
  /QSV.*not supported/i,
  /h264_qsv.*not available/i,
  /Failed to create D3D11/i,
  /hwaccel.*failed/i,
  /Cannot init CUDA/i,
  /dl_fn->cuda/i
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
    this.gpuInfo = detectFullGpuInfo();
    this.hwEncoderFailed = false;
    this.recordingService = new RecordingService(
      config.has('streaming.recordingDir') ? config.get('streaming.recordingDir') : './recordings'
    );
    this.trackCapture = null;
    this.trackRectChanged = false;
    this.lastTrackRect = null;
    this.runId = 0;
    this.captureFallbackPendingRunId = null;
    this.captureStartupTimer = null;
    this.ffmpegStartupTimer = null;
    this.startupFailureRunId = null;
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

  _clearCaptureStartupTimer() {
    if (!this.captureStartupTimer) return;
    clearTimeout(this.captureStartupTimer);
    this.captureStartupTimer = null;
  }

  _clearFfmpegStartupTimer() {
    if (!this.ffmpegStartupTimer) return;
    clearTimeout(this.ffmpegStartupTimer);
    this.ffmpegStartupTimer = null;
  }

  _scheduleCaptureFallback(runId, captureBackend, reason) {
    if (
      runId !== this.runId ||
      this.stopping ||
      this.captureFallbackPendingRunId === runId
    ) {
      return false;
    }

    const nextBackend = nextContentCaptureBackend(captureBackend);
    if (!nextBackend) {
      this._clearCaptureStartupTimer();
      logger.error(`${captureBackend} capture failed; no safe content-capture fallback`, {
        captureBackend,
        reason
      });
      this._emitState('error', {
        message: `${captureBackend} 窗口内容捕获失败，且没有可用的备用窗口捕获方式。${reason}`
      });
      return false;
    }

    this._clearCaptureStartupTimer();
    this._clearFfmpegStartupTimer();
    this.captureFallbackPendingRunId = runId;
    if (captureBackend === 'wgc') this.autoDowngradedWgc = true;

    logger.warn(`${captureBackend} capture produced no usable frames; auto-downgrading`, {
      from: captureBackend,
      to: nextBackend,
      reason,
      runId
    });
    this._emitState('reconnecting', {
      retry: 0,
      message: `${captureBackend} 未能获取窗口画面，正在切换到 ${nextBackend}`
    });

    if (this.captureChild && !this.captureChild.killed) {
      try { this.captureChild.kill('SIGTERM'); } catch (_) {}
    }
    if (this.child && !this.child.killed) {
      try { this.child.kill('SIGTERM'); } catch (_) {}
    }

    this.retryTimer = setTimeout(() => this.start({
      ...(this.lastPayload || {}),
      captureBackend: nextBackend
    }, { isRetry: true }), 500);
    return true;
  }

  _buildArgs({ captureMode, sourceId, sourceName, sourceTitleCandidates, sourceTitleCandidateIndex, sourceCaptureStrategy, captureBackend: requestedCaptureBackend, captureInputWidth, captureInputHeight, region, fps, bitrate, resolution, token, streamingOutputs }) {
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

    // --- Hardware encoding selection (P1) ---
    const requestedEncoder = config.has('streaming.encoder')
      ? config.get('streaming.encoder') : 'auto';
    const useHwaccel = config.has('streaming.hwaccel')
      ? config.get('streaming.hwaccel') : true;
    const gpuType = this.hwEncoderFailed ? 'none' : this.gpuInfo.type;
    const encoder = requestedEncoder === 'auto'
      ? getEncoderForCodec(gpuType)
      : (requestedEncoder === 'h264_nvenc' || requestedEncoder === 'h264_amf' ||
         requestedEncoder === 'h264_qsv' ? requestedEncoder : getEncoderForCodec(gpuType));

    // --- Build input args (capture source) ---
    const inputArgs = [];
    let useWgc = false;
    let usePrintWindow = false;
    let captureArgs = null;
    let captureCmd = null;
    let captureTitleForLog = null;
    let captureBackend = 'gdigrab';
    if (isWindows) {
      const wantsWindowCapture = (captureMode === 'app' || captureMode === 'window');
      let requestedBackendRaw = String(
        requestedCaptureBackend ||
        this.lastPayload?.captureBackend ||
        ''
      ).toLowerCase();
      // The customer's AMD driver repeatedly removes the D3D11 device as
      // soon as WGC maps the first frame (DXGI_ERROR_DEVICE_REMOVED). For
      // ordinary business/CCTV windows PrintWindow is the stable content
      // capture path and does not depend on that GPU device. Prefer it on
      // AMD in auto mode; explicit backend selections are still honoured.
      if (wantsWindowCapture && !requestedBackendRaw && gpuType === 'amd') {
        requestedBackendRaw = 'printwindow';
        logger.info('AMD GPU detected; selecting PrintWindow compatibility backend', {
          sourceName,
          gpuType
        });
      }
      // gdigrab captures pixels from the desktop compositor. Even its
      // `title=` mode is only a desktop crop, so occluders are captured and
      // a title lookup failure can pin the stream to stale coordinates.
      // That behaviour is never valid for application capture.
      if (wantsWindowCapture && requestedBackendRaw === 'gdigrab') {
        logger.warn('Ignoring gdigrab for application capture; using content capture instead', {
          requestedBackend: requestedBackendRaw,
          sourceName
        });
        requestedBackendRaw = 'windowtrack';
      }
      const skipWgc = requestedBackendRaw === 'gdigrab' || requestedBackendRaw === 'printwindow' || requestedBackendRaw === 'windowtrack';
      const skipPrintWindow = requestedBackendRaw === 'wgc' || requestedBackendRaw === 'gdigrab' || requestedBackendRaw === 'windowtrack';
      const skipWindowTrack = requestedBackendRaw === 'wgc' || requestedBackendRaw === 'gdigrab' || requestedBackendRaw === 'printwindow';
      // WGC captures the compositor surface, so Chromium video remains
      // available even when another maximized window fully covers it.
      const wgcExePath = wantsWindowCapture && !skipWgc
        ? resolveWgcCaptureExe()
        : null;
      const printWindowScript = wantsWindowCapture && !wgcExePath && !skipPrintWindow ? resolveCaptureScript() : null;
      const printWindowAvailable = !!printWindowScript;
      const trackScriptAvailable = wantsWindowCapture && !wgcExePath && !skipWindowTrack
        ? !!resolveTrackCaptureScript() : false;
      const targetTitle = windowRegion?.title || normalizedTitle;
      const targetHwnd = Number(windowRegion?.hwnd || parseElectronWindowHandle(sourceId) || 0);
      const trackInputWidth = Math.max(16, Math.floor(Number(captureInputWidth || windowRegion?.width || w)));
      const trackInputHeight = Math.max(16, Math.floor(Number(captureInputHeight || windowRegion?.height || h)));

      if (wgcExePath) {
        useWgc = true;
        captureBackend = 'wgc';
        captureCmd = wgcExePath;
        captureArgs = [
          ...(targetHwnd > 0
            ? ['--hwnd', String(targetHwnd)]
            : ['--wait-title', targetTitle, '--wait-timeout', '10000']),
          '--fps', String(useFps),
          '--width', String(w),
          '--height', String(h),
          // WGC raw frames use the window's native dimensions, while FFmpeg's
          // rawvideo input requires one fixed size. BMP carries dimensions per
          // frame and is safely scaled by the existing encoder output options.
          '--format', 'bmp'
        ];
        captureTitleForLog = targetTitle;
        inputArgs.push('-f', 'image2pipe', '-framerate', String(useFps), '-i', 'pipe:0');
      } else if (trackScriptAvailable) {
        // OBS-style window tracking capture (P6)
        // Uses capture-window-track.ps1, which already handles:
        // - minimized windows (WINDOWPLACEMENT)
        // - moving windows (polling title every frame)
        // - occluded windows (PrintWindow PW_RENDERFULLCONTENT)
        useWgc = false;
        usePrintWindow = true;
        captureBackend = 'windowtrack';
        captureCmd = 'powershell.exe';
        const trackScript = resolveTrackCaptureScript();
        captureArgs = [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy', 'Bypass',
          '-File', trackScript,
          '-Title', targetTitle,
          '-Hwnd', String(targetHwnd),
          '-Fps', String(useFps),
          '-Width', String(trackInputWidth),
          '-Height', String(trackInputHeight)
        ];
        captureTitleForLog = targetTitle;
        inputArgs.push('-f', 'rawvideo', '-pixel_format', 'bgra',
          '-video_size', `${trackInputWidth}x${trackInputHeight}`, '-framerate', String(useFps),
          '-use_wallclock_as_timestamps', '1', '-i', 'pipe:0');
      } else if (printWindowAvailable) {
        usePrintWindow = true;
        captureBackend = 'printwindow';
        captureCmd = 'powershell.exe';
        captureArgs = [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy', 'Bypass',
          '-File', printWindowScript,
          '-Title', targetTitle,
          '-Hwnd', String(targetHwnd),
          '-Fps', String(useFps),
          '-Width', String(w),
          '-Height', String(h)
        ];
        captureTitleForLog = targetTitle;
        inputArgs.push('-f', 'image2pipe', '-framerate', String(useFps), '-i', 'pipe:0');
      } else {
        if (wantsWindowCapture) {
          throw new Error(
            '应用窗口内容捕获组件不可用（WGC/窗口追踪/PrintWindow 均不可用）。' +
            '为避免泄露桌面或推送错误位置，已拒绝降级为桌面区域捕获。'
          );
        }
        inputArgs.push('-f', 'gdigrab', '-draw_mouse', '1', '-framerate', String(useFps));
        if (captureMode === 'region') {
          const cx = Math.max(0, Math.floor(normalizedRegion.x || 0));
          const cy = Math.max(0, Math.floor(normalizedRegion.y || 0));
          inputArgs.push(
            '-offset_x', String(cx),
            '-offset_y', String(cy),
            '-video_size', `${normalizedRegion.width}x${normalizedRegion.height}`
          );
        }
        inputArgs.push('-i', 'desktop');
      }
    } else {
      inputArgs.push('-re', '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=${useFps}`);
    }

    // --- Build args array ---
    const args = [];

    // --- HW acceleration (P2) ---
    // HW acceleration is only useful for hardware-decoding compressed video
    // sources (e.g. H.264/HEVC files). For raw (software-decoded) sources
    // like gdigrab, rawvideo, or image2pipe, hwaccel causes "device creation
    // failed" because the raw decoder can't run on GPU. The hardware encoder
    // (h264_nvenc/qsv/amf) works independently and doesn't need hwaccel.
    // We always skip hwaccel for software-captured inputs.
    args.push(...inputArgs);

    // --- Overlay / watermark (P5) ---
    const configuredStreaming = config.has('streaming') ? config.get('streaming') : {};
    const streamingConfig = {
      ...configuredStreaming,
      outputs: Array.isArray(streamingOutputs) ? streamingOutputs : configuredStreaming.outputs
    };
    const overlayConfig = streamingConfig.overlay || { enabled: false };
    if (overlayConfig.enabled && (overlayConfig.timestamp || overlayConfig.title || overlayConfig.watermarkImage)) {
      if (overlayConfig.timestamp && !overlayConfig.watermarkImage) {
        args.push('-vf',
          `drawtext=text='${overlayConfig.timestamp}':x=20:y=20:fontsize=18:` +
          `fontcolor=white@0.8:box=1:boxcolor=black@0.4:boxborderw=6`
        );
      }
      if (overlayConfig.title && !overlayConfig.watermarkImage) {
        const titleVf = `drawtext=text='${overlayConfig.title}':x=(w-text_w)/2:y=h-th-20:` +
          `fontsize=22:fontcolor=white@0.7:box=1:boxcolor=black@0.3:boxborderw=6`;
        const vfIdx = args.indexOf('-vf');
        if (vfIdx >= 0) {
          args[vfIdx + 1] = args[vfIdx + 1] + ',' + titleVf.split('=').slice(1).join('=');
        } else {
          args.push('-vf', titleVf);
        }
      }
    }

    // --- Encoder args (P1) ---
    const encoderArgs = buildEncoderArgs(encoder, useFps, useBitrate, w, h);
    args.push(...encoderArgs);
    if (captureBackend === 'windowtrack') {
      // Keep the outgoing FLV clock real-time even when PrintWindow produces
      // an occasional slow frame. FFmpeg duplicates the latest frame instead
      // of letting the client consume the stream faster than it is produced.
      // The bundled FFmpeg predates -fps_mode; -vsync cfr is the compatible
      // equivalent and keeps the raw window capture at the requested rate.
      args.push('-vsync', 'cfr', '-r', String(useFps));
    }

    // --- Output targets (P3 + P4) ---
    const outputs = (streamingConfig.outputs || []).filter(o => o.enabled !== false);
    const recordingEnabled = streamingConfig.enableRecording;

    if (outputs.length === 0 && !recordingEnabled) {
      // Default: local NMS output
      args.push('-f', 'flv',
        `rtmp://127.0.0.1:${config.get('server.rtmpPort')}/live/main?token=${encodeURIComponent(token)}`);
    } else {
      // Multiple outputs via tee or separate -map
      const outputCount = outputs.length + (recordingEnabled ? 1 : 0);
      if (outputCount === 1) {
        if (recordingEnabled) {
          const recArgs = this.recordingService.getRecordingArgs({
            format: 'mp4',
            segmentTime: streamingConfig.recordingSegmentTime || 600
          });
          args.push(...recArgs);
        } else {
          const first = outputs[0];
          if (first.type === 'local') {
            args.push('-f', 'flv',
              `rtmp://127.0.0.1:${config.get('server.rtmpPort')}/live/main?token=${encodeURIComponent(token)}`);
          } else if (first.type === 'rtmp') {
            args.push('-f', 'flv', first.url);
          } else if (first.type === 'srt') {
            args.push('-f', 'mpegts', first.url);
          }
        }
      } else {
        // Multiple outputs: use tee muxer
        const teeParts = [];
        for (const output of outputs) {
          if (output.type === 'local') {
            teeParts.push(`[f=flv]rtmp://127.0.0.1:${config.get('server.rtmpPort')}/live/main?token=${encodeURIComponent(token)}`);
          } else if (output.type === 'rtmp') {
            // Do not hide a failed cloud output. If the cloud watchdog closes
            // an idle/frozen publisher, FFmpeg must exit so the transient
            // recovery path restarts both window capture and cloud ingest.
            // With onfail=ignore FFmpeg kept the local branch alive forever
            // but never re-opened the cloud RTMP connection.
            teeParts.push(`[f=flv]${output.url}`);
          } else if (output.type === 'srt') {
            teeParts.push(`[f=mpegts]${output.url}`);
          }
        }
        if (recordingEnabled) {
          const recPath = this.recordingService.generateFileName();
          teeParts.push(`[f=segment:segment_time=${streamingConfig.recordingSegmentTime || 600}:segment_format=mp4:reset_timestamps=1]${recPath.replace(/\.\w+$/, '_%03d.mp4')}`);
        }
        // The tee muxer itself has no concrete container flags, so FFmpeg
        // does not automatically set AV_CODEC_FLAG_GLOBAL_HEADER from its
        // FLV slave outputs. Without this, libx264 emits Annex-B start codes
        // and the FLV sequence header contains only the 5-byte AVC wrapper
        // (no AVCDecoderConfigurationRecord). FFmpeg can conceal that defect
        // while flv.js correctly rejects every NALU as malformed, leaving the
        // browser at readyState=0/buffered=empty. Force encoder extradata and
        // length-prefixed AVC before writing any tee output.
        args.push('-flags', '+global_header');
        // The tee muxer does not perform FFmpeg's automatic stream selection.
        // Explicitly map the captured video or FFmpeg exits immediately with
        // "Output file #0 does not contain any stream" before opening either
        // the local or cloud RTMP destination.
        args.push('-map', '0:v:0', '-f', 'tee', teeParts.join('|'));
      }
    }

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
      captureBackend,
      encoder,
      gpuType,
      hwaccelEnabled: useHwaccel && !this.hwEncoderFailed && gpuType !== 'none',
      recordingEnabled: !!streamingConfig.enableRecording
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
    this._clearCaptureStartupTimer();
    this._clearFfmpegStartupTimer();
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
      captureBackend,
      encoder,
      gpuType,
      hwaccelEnabled,
      recordingEnabled
    } = this._buildArgs(candidatePayload);
    this.lastPayload = {
      ...payload,
      sourceTitleCandidates: titleCandidates,
      sourceTitleCandidateIndex: titleCandidateIndex,
      sourceCaptureStrategy: candidatePayload.sourceCaptureStrategy,
      captureInputWidth: payload.captureInputWidth || windowRegion?.width || undefined,
      captureInputHeight: payload.captureInputHeight || windowRegion?.height || undefined
    };
    if (!options.isRetry) {
      this.autoDowngraded = false;
    }

    if (this.child) this.stop();
    const runId = ++this.runId;
    this.captureFallbackPendingRunId = null;
    this.stopping = false;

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
      captureBackend,
      encoder,
      gpuType,
      hwaccelEnabled,
      recordingEnabled
    });

    const useAuxCapture = (useWgc || usePrintWindow || captureBackend === 'windowtrack') && captureCmd && captureArgs;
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
        // Track stderr tail
        this.stderrTail.push(`[${captureBackend}] ${line.slice(0, 320)}`);
        if (this.stderrTail.length > 40) this.stderrTail.shift();
        this.lastErrorLine = `[${captureBackend}] ${line.slice(0, 400)}`;

        // WGC may keep running after the Direct3D device has been removed,
        // leaving FFmpeg blocked on pipe:0 forever.  Treat the device-loss
        // line as a capture failure immediately instead of showing a false
        // "streaming" state until the operator stops it manually.
        if (
          captureBackend === 'wgc' &&
          /DXGI_ERROR_DEVICE_(?:REMOVED|RESET)|DeviceRemoved|Map\s+.*(?:failed|失败)/i.test(line)
        ) {
          this._scheduleCaptureFallback(runId, captureBackend, line.slice(0, 240));
          return;
        }

        // --- WindowTrack: detect position changes for auto-adjust (P6) ---
        if (captureBackend === 'windowtrack') {
          const rectMatch = /\[track\]\s*rect_change\s+x=(-?\d+)\s+y=(-?\d+)\s+w=(\d+)\s+h=(\d+)/i.exec(line);
          if (rectMatch) {
            const newRect = {
              x: parseInt(rectMatch[1], 10),
              y: parseInt(rectMatch[2], 10),
              width: parseInt(rectMatch[3], 10),
              height: parseInt(rectMatch[4], 10)
            };
            const hasChanged = !this.lastTrackRect ||
              this.lastTrackRect.x !== newRect.x ||
              this.lastTrackRect.y !== newRect.y ||
              this.lastTrackRect.width !== newRect.width ||
              this.lastTrackRect.height !== newRect.height;

            if (hasChanged) {
              const oldRect = this.lastTrackRect;
              this.lastTrackRect = newRect;
              logger.info('WindowTrack position updated; capture remains attached to HWND', {
                oldRect,
                newRect
              });
            }
          }
        }
      });
      this.captureChild.on('error', (error) => {
        logger.error(`${captureBackend} capture process failed to start`, { error: error.message, cmd: captureCmd });
        this._emitState('error', { message: `窗口捕获进程启动失败 (${captureBackend}): ${error.message}` });
      });
      this.captureChild.on('exit', (code, signal) => {
        if (runId !== this.runId) return;
        this._clearCaptureStartupTimer();
        if (this.captureFallbackPendingRunId === runId) {
          logger.streamEvent('capture-exit', {
            code: code ?? 0,
            signal,
            backend: captureBackend,
            expected: true,
            reason: 'capture-backend-fallback'
          });
          this.captureChild = null;
          return;
        }
        if (this.stopping || signal === 'SIGTERM') {
          logger.streamEvent('capture-exit', { code: code ?? 0, signal, backend: captureBackend, expected: true });
          this.captureChild = null;
          return;
        }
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

          // If user clicked stop, don't auto-restart.
          if (this.stopping) {
            this.captureChild = null;
            return;
          }

          // Windows access violation: 3221225477 = 0xC0000005 = STATUS_ACCESS_VIOLATION
          const isWgcCrash = captureBackend === 'wgc' &&
            code === 3221225477 &&
            !this.autoDowngradedWgc;

          if (isWgcCrash) {
            this.autoDowngradedWgc = true;
            this.captureFallbackPendingRunId = runId;
            if (this.child && !this.child.killed) {
              try { this.child.kill('SIGTERM'); } catch (_) {}
            }
            const nextBackend = nextContentCaptureBackend('wgc');
            if (!nextBackend) {
              this._emitState('error', {
                message: 'WGC 捕获失败，且没有可用的窗口内容捕获后端；已停止推流，未降级为桌面区域捕获。'
              });
              this.captureChild = null;
              return;
            }
            logger.warn('WGC crashed with access violation, auto-downgrading', { from: 'wgc', to: nextBackend, exitCode: code });
            this._emitState('reconnecting', {
              retry: 0,
              message: `WGC 对此窗口不兼容，已降级为 ${nextBackend}`
            });
            this.retryTimer = setTimeout(() => this.start({
              ...(this.lastPayload || {}),
              captureBackend: nextBackend
            }, { isRetry: true }), 500);
            return;
          }

          // Keep every app-capture fallback content-based. A desktop-region
          // fallback would expose occluders and stale window coordinates.
          const isAuxCrash = !isWgcCrash &&
            ['wgc', 'printwindow', 'windowtrack'].includes(captureBackend);

          if (isAuxCrash) {
            this.captureFallbackPendingRunId = runId;
            if (this.child && !this.child.killed) {
              try { this.child.kill('SIGTERM'); } catch (_) {}
            }
            const nextBackend = nextContentCaptureBackend(captureBackend);
            if (!nextBackend) {
              logger.error(`${captureBackend} capture failed; no safe content-capture fallback`, {
                captureBackend,
                exitCode: code
              });
              this._emitState('error', {
                message: `${captureBackend} 窗口内容捕获失败；为避免推送桌面或错误位置，已停止推流。`
              });
              this.captureChild = null;
              return;
            }
            logger.warn(`${captureBackend} capture child crashed, trying safe content-capture fallback`, {
              from: captureBackend,
              to: nextBackend,
              exitCode: code
            });
            this._emitState('reconnecting', {
              retry: 0,
              message: `${captureBackend} 窗口捕获失败，正在切换到 ${nextBackend}`
            });
            this.retryTimer = setTimeout(() => this.start({
              ...(this.lastPayload || {}),
              captureBackend: nextBackend
            }, { isRetry: true }), 500);
            return;
          }
        } else {
          logger.streamEvent('capture-exit', { code, signal, backend: captureBackend });
        }
        this.captureChild = null;
      });
      this.child = spawn(ffmpegBin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
      const isRawCapture = (useWgc || captureBackend === 'windowtrack') && captureArgs &&
        captureArgs.includes('--format') && captureArgs[captureArgs.indexOf('--format') + 1] === 'raw';
      // windowtrack backend always outputs raw BGRA when using the new script
      const isTrackRaw = captureBackend === 'windowtrack' && useWgc === false;
      const isRaw = isRawCapture || isTrackRaw;
      const unwrapper = isRaw ? new RawFrameUnwrapper() : new BmpFrameUnwrapper();
      unwrapper.on('error', (err) => {
        logger.warn('Frame unwrapper error', { error: err.message, format: isRaw ? 'raw' : 'bmp' });
        if (this.child && !this.child.killed) {
          this.child.kill('SIGTERM');
        }
      });
      // Handle write-after-close errors when stopping - the pipe can
      // still have buffered data when the FFmpeg child is killed.
      this.child.stdin.on('error', (err) => {
        if (err.code !== 'EPIPE') {
          logger.warn('FFmpeg stdin error', { error: err.message });
        }
      });
      this.captureChild.stdout.pipe(unwrapper).pipe(this.child.stdin);
      // Every auxiliary backend can remain alive while producing zero bytes.
      // Previously only WGC had a watchdog, so WindowTrack/PrintWindow could
      // leave FFmpeg blocked on pipe:0 forever and the UI incorrectly showed
      // "streaming". Treat the first stdout bytes as capture readiness and
      // move through the safe content-capture chain when they never arrive.
      this.captureChild.stdout.once('data', (chunk) => {
        if (runId !== this.runId) return;
        this._clearCaptureStartupTimer();
        logger.info(`${captureBackend} produced first frame bytes`, {
          runId,
          backend: captureBackend,
          bytes: chunk.length,
          targetTitle: captureTitleForLog
        });
      });
      const captureStartupTimeoutMs = captureBackend === 'wgc' ? 5000 : 8000;
      this.captureStartupTimer = setTimeout(() => {
        this.captureStartupTimer = null;
        this._scheduleCaptureFallback(
          runId,
          captureBackend,
          `${captureBackend} 启动后 ${captureStartupTimeoutMs / 1000} 秒内没有输出首帧`
        );
      }, captureStartupTimeoutMs);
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
        windowCaptureMethod,
        encoder,
        gpuType,
        hwaccelEnabled,
        recordingEnabled
      });
    }

    // Spawning FFmpeg is not proof that a video frame exists. In particular,
    // gdigrab can open an RTMP connection while a locked/RDP/driver-affected
    // desktop yields no frames. Keep the state at "starting" until FFmpeg
    // reports frame progress, then promote it to streaming below.
    this._emitState('starting', { input: inputLabel, message: '正在等待采集并编码首帧' });
    this.ffmpegStartupTimer = setTimeout(() => {
      this.ffmpegStartupTimer = null;
      if (runId !== this.runId || this.stopping || !this.child) return;
      if (useAuxCapture) {
        this._scheduleCaptureFallback(runId, captureBackend, '捕获进程已有输出，但 FFmpeg 在 12 秒内未编码出视频帧');
        return;
      }
      this.startupFailureRunId = runId;
      const message = '全屏捕获启动后 12 秒内未编码出视频帧；请确认 Windows 桌面处于解锁状态、未断开远程桌面，并检查显卡驱动。';
      logger.error('FFmpeg produced no encoded frames before startup timeout', {
        runId,
        captureBackend,
        stderrTail: this.stderrTail.slice(-8)
      });
      this._emitState('error', { message });
      try { this.child.kill('SIGTERM'); } catch (_) {}
    }, 12000);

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

        const frameMatch = /(?:^|\s)frame=\s*([0-9]+)/.exec(line);
        if (frameMatch && Number(frameMatch[1]) > 0 && this.ffmpegStartupTimer) {
          this._clearFfmpegStartupTimer();
          this._clearCaptureStartupTimer();
          this.lastSuccessfulStartAt = Date.now();
          this._emitState('streaming', { input: inputLabel });
          logger.info('FFmpeg encoded first video frame', {
            runId,
            frame: Number(frameMatch[1]),
            captureBackend,
            encoder
          });
          if (this.transientRestartHistory.length > 0) {
            const last = this.transientRestartHistory[this.transientRestartHistory.length - 1];
            if (last.recovered === undefined) this._recordTransientResult(true);
          }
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
      this._clearFfmpegStartupTimer();
      this._clearCaptureStartupTimer();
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
      if (runId !== this.runId) return;
      this._clearFfmpegStartupTimer();
      this._clearCaptureStartupTimer();
      this.child = null;
      if (this.startupFailureRunId === runId) {
        this.startupFailureRunId = null;
        if (this.captureChild) {
          try { this.captureChild.kill('SIGTERM'); } catch (_) {}
          this.captureChild = null;
        }
        return;
      }
      if (this.captureFallbackPendingRunId === runId) {
        this.captureChild = null;
        logger.info('FFmpeg exited for a scheduled capture-backend fallback', { runId, code });
        return;
      }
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

      // --- Hardware encoder failure auto-downgrade (P1-3) ---
      const hadHwEncoderFailure = !this.hwEncoderFailed &&
        HW_ENCODER_FAILURE_PATTERNS.some(p => p.test(exitMessage));
      if (hadHwEncoderFailure) {
        this.hwEncoderFailed = true;
        logger.warn('Hardware encoder failed, auto-downgrading to libx264', {
          exitMessage,
          previousEncoder: this.gpuInfo.encoder,
          gpuType: this.gpuInfo.type
        });
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: `硬件编码器不可用，已降级为 CPU 编码 (libx264)。${exitMessage.slice(0, 120)}`
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          fps: useFps,
          bitrate: useBitrate,
          resolution: `${width}x${height}`
        }, { isRetry: true }), 1500);
        return;
      }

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
        const nextBackend = nextContentCaptureBackend('wgc');
        if (!nextBackend) {
          logger.error('WGC capture crashed; no safe content-capture fallback', { exitMessage });
          this._emitState('error', {
            message: `WGC 窗口内容捕获失败；为避免推送桌面或错误位置，已停止推流。${exitMessage}`
          });
          return;
        }
        const nextScriptPath = nextBackend === 'windowtrack'
          ? resolveTrackCaptureScript()
          : resolveCaptureScript();
        const downgradeMessage = `[wgc] 捕获失败，正在切换到 ${nextBackend}（仍按窗口内容捕获）。${exitMessage}`;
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
          nextScriptPath
        });
        this._emitState('reconnecting', {
          retry: this.restartCount,
          message: downgradeMessage
        });
        this.retryTimer = setTimeout(() => this.start({
          ...(this.lastPayload || {}),
          captureBackend: nextBackend
        }, { isRetry: true }), 1500);
        return;
      }
      // Never turn an application capture failure into a desktop crop. That
      // would make occluders visible and keep streaming stale coordinates.
      const printWindowFailed =
        code !== 0 &&
        /\[printwindow\]/i.test(exitMessage) &&
        !this.autoDowngradedPrintWindow;
      if (printWindowFailed) {
        this.autoDowngradedPrintWindow = true;
        logger.error('PrintWindow capture failed; refusing desktop-region fallback', {
          exitMessage,
          autoDowngradedPrintWindow: this.autoDowngradedPrintWindow
        });
        this._emitState('error', {
          message: `PrintWindow 窗口内容捕获失败；为避免推送桌面或错误位置，已停止推流。${exitMessage}`
        });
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
    this._clearCaptureStartupTimer();
    this._clearFfmpegStartupTimer();
    this.startupFailureRunId = null;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.restartCount = 0;
    this.recordingService.stopRecording();
    this.hwEncoderFailed = false;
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
    this.trackCapture?.stop();
    this.trackCapture = null;
    this.trackRectChanged = false;
    this.lastTrackRect = null;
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
      // FFmpeg's tee/flv muxer often reports a server-side RTMP close as a
      // generic write/trailer I/O failure rather than "connection reset".
      ['rtmp_write_error',        /av_interleaved_write_frame.*(?:error|failed)|error writing (?:trailer|output)|failed to update header|error closing file.*I\/O error/i],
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
  BmpFrameUnwrapper,
  RawFrameUnwrapper,
  _private: {
    normalizeWindowTitle,
    buildWindowTitleCandidates,
    parseElectronWindowHandle,
    tokenizeWindowTitle,
    scoreWindowTitleMatch
  }
};
