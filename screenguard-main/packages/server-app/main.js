// ---------------------------------------------------------------------------
// IMPORTANT: env-var bootstrap must happen BEFORE any `require` that may
// transitively load `./src/utils/logger.js`. In packaged mode logger.js is
// already pulled in via `./src/utils/diagnostic-report` below, and logger
// resolves its log directory at module-load time.
//
// SG_DATA_DIR → %APPDATA%\ScreenGuardServer (config, database)
// SG_LOG_DIR  → %APPDATA%\ScreenGuardServer\logs\server (writable for all users)
// ---------------------------------------------------------------------------
const { app: _earlyApp, BrowserWindow: _earlyBrowserWindow } = require("electron");
const _earlyPath = require("path");
const _earlyFs = require("fs");

function _resolveSgDataDir() {
  if (process.env.SG_DATA_DIR) return process.env.SG_DATA_DIR;
  if (process.platform === "win32" && process.env.APPDATA) {
    return _earlyPath.join(process.env.APPDATA, "ScreenGuardServer");
  }
  if (process.platform === "darwin") {
    return _earlyPath.join(
      process.env.HOME || "",
      "Library",
      "Application Support",
      "ScreenGuardServer"
    );
  }
  return _earlyPath.join(process.env.HOME || "", ".config", "ScreenGuardServer");
}

function _resolveLogDir() {
  if (process.env.SG_LOG_DIR) return process.env.SG_LOG_DIR;
  // Logs go to %APPDATA% (always user-writable), not the installation
  // directory which requires admin privileges under Program Files.
  try {
    if (process.platform === 'win32' && process.env.APPDATA) {
      return _earlyPath.join(process.env.APPDATA, 'ScreenGuardServer', 'logs', 'server');
    }
  } catch (_) {}
  try {
    if (_earlyApp?.getPath) {
      return _earlyPath.join(_earlyApp.getPath('userData'), 'logs', 'server');
    }
  } catch (_) {}
  return _earlyPath.resolve(__dirname, 'logs', 'server');
}

if (!process.env.SG_DATA_DIR) {
  process.env.SG_DATA_DIR = _resolveSgDataDir();
}
if (!process.env.SG_LOG_DIR) {
  process.env.SG_LOG_DIR = _resolveLogDir();
}
if (!process.env.SG_CONFIG_DIR) {
  process.env.SG_CONFIG_DIR = _earlyPath.join(process.env.SG_DATA_DIR, "config");
}
if (!process.env.SG_BUNDLED_DEFAULT_CONFIG && _earlyApp?.getAppPath) {
  try {
    // process.resourcesPath is only set in packaged mode. In dev mode we
    // leave it unset; app-config.js will fall back to the repo-local copy.
    const _resPath = _earlyApp.isPackaged ? process.resourcesPath : null;
    if (_resPath) {
      process.env.SG_BUNDLED_DEFAULT_CONFIG = _earlyPath.join(
        _resPath,
        "config",
        "default.json"
      );
    }
  } catch (_error) {
    // Ignore — app-config.js has its own fallback chain.
  }
}

try {
  _earlyFs.mkdirSync(process.env.SG_DATA_DIR, { recursive: true });
  _earlyFs.mkdirSync(process.env.SG_CONFIG_DIR, { recursive: true });
} catch (_error) {
  // Non-fatal: subsequent writes will surface a clear error.
}

const { app, BrowserWindow, ipcMain, desktopCapturer, screen } = require("electron");
const fs = require("fs");
const path = require("path");
const { generateServerDiagnosticReport } = require("./src/utils/diagnostic-report");
const { uploadDiagnosticReport } = require("./src/services/diagnostic-upload.service");

let runtime = null;
let config = null;
let startServerApp = null;
let mainWindow = null;
let startupError = null;
let updateManager = null;
let shutdownInFlight = false;
let shutdownComplete = false;

function loadUpdateManagerFactory() {
  const modulePath = app.isPackaged
    ? path.join(process.resourcesPath, "update", "update-manager.js")
    : path.join(__dirname, "..", "update-common", "update-manager.js");
  return require(modulePath).createUpdateManager;
}

function getLocalIpv4List() {
  const os = require("os");
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(Boolean)
    .filter((item) => item.family === "IPv4" && !item.internal)
    .map((item) => item.address);
}

function getStartupLogPath() {
  // Use SG_LOG_DIR (set at the top of this file) so startup logs land in
  // the same directory as the winston-managed combined-*.log files.
  const day = new Date().toISOString().slice(0, 10);
  const baseDir = process.env.SG_LOG_DIR || path.join(process.env.SG_DATA_DIR || "", "logs", "server");
  return path.join(baseDir, `startup-${day}.log`);
}

function serializeError(error) {
  if (!error) return null;
  return {
    name: error.name,
    message: error.message || String(error),
    stack: error.stack,
    code: error.code,
    original: error.original
      ? {
          name: error.original.name,
          message: error.original.message,
          code: error.original.code,
          errno: error.original.errno,
          syscall: error.original.syscall,
          address: error.original.address,
          port: error.original.port
        }
      : undefined
  };
}

function describeStartupError(error) {
  const name = String(error?.name || "");
  const message = String(error?.message || error || "");
  const originalCode = String(error?.original?.code || error?.code || "");
  if (
    name.includes("SequelizeConnection") ||
    originalCode === "ECONNREFUSED" ||
    message.includes("ECONNREFUSED")
  ) {
    return "数据库初始化失败，请导出诊断报告并联系技术支持。";
  }
  if (message.includes("SQLITE") || message.includes("sqlite")) {
    return "内置数据库初始化失败，请确认当前用户对应用数据目录具有读写权限。";
  }
  return message;
}

function appendStartupLog(event, details = {}) {
  try {
    const logPath = getStartupLogPath();
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        level: details.error ? "ERROR" : "INFO",
        event,
        ...details,
        error: details.error ? serializeError(details.error) : undefined
      })}\n`,
      "utf8"
    );
  } catch (_error) {}
}

function getAppIcon() {
  return process.platform === "win32"
    ? path.join(__dirname, "assets", "icon.ico")
    : path.join(__dirname, "assets", "icon.png");
}

function readConfig(key, fallbackValue) {
  try {
    const val = config?.get(key);
    // Treat both null and undefined as "not set"; also guard against
    // config.get() throwing when the config file is unreadable.
    return val == null ? fallbackValue : val;
  } catch (_error) {
    return fallbackValue;
  }
}

function getCloudEndpoints() {
  const outputs = readConfig("streaming.outputs", []);
  const remoteOutput = Array.isArray(outputs)
    ? outputs.find((item) => item?.enabled !== false && item?.type === "rtmp" && item?.url)
    : null;
  let parsedRtmp = null;
  try {
    parsedRtmp = remoteOutput?.url ? new URL(remoteOutput.url) : null;
  } catch (_error) {}

  const publicHost = String(
    readConfig("cloud.publicHost", parsedRtmp?.hostname || "") || ""
  ).trim();
  const apiPort = Number(readConfig("cloud.apiPort", 13000)) || 13000;
  const rtmpPort = Number(readConfig("cloud.rtmpPort", parsedRtmp?.port || 11935)) || 11935;
  const httpFlvPort = Number(readConfig("cloud.httpFlvPort", 18000)) || 18000;

  if (!publicHost) {
    return {
      configured: false,
      host: "",
      apiBase: "",
      rtmpEndpoint: "",
      flvUrl: ""
    };
  }

  return {
    configured: true,
    host: publicHost,
    apiBase: `http://${publicHost}:${apiPort}`,
    rtmpEndpoint: `rtmp://${publicHost}:${rtmpPort}/live/main`,
    flvUrl: `http://${publicHost}:${httpFlvPort}/live/main.flv`
  };
}

async function probeCloudStatus() {
  const endpoints = getCloudEndpoints();
  const checkedAt = new Date().toISOString();
  if (!endpoints.configured) {
    return {
      ...endpoints,
      reachable: false,
      latencyMs: null,
      stream: null,
      checkedAt,
      error: "CLOUD_ENDPOINT_NOT_CONFIGURED"
    };
  }

  const timeoutMs = Math.max(1000, Number(readConfig("cloud.healthCheckTimeoutMs", 3000)) || 3000);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const response = await fetch(`${endpoints.apiBase}/api/health`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.ok !== true) {
      throw new Error(`CLOUD_HEALTH_HTTP_${response.status}`);
    }
    return {
      ...endpoints,
      reachable: true,
      latencyMs: Date.now() - startedAt,
      version: payload.version || null,
      stream: payload.stream && typeof payload.stream === "object" ? payload.stream : null,
      checkedAt,
      error: null
    };
  } catch (error) {
    return {
      ...endpoints,
      reachable: false,
      latencyMs: null,
      stream: null,
      checkedAt,
      error: error?.name === "AbortError" ? "CLOUD_HEALTH_TIMEOUT" : (error?.message || String(error))
    };
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeWindowTitle(title) {
  return String(title || "")
    .replace(/[\u200B-\u200D\uFEFF\u2060]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function buildWindowTitleCandidates(title) {
  const candidates = [];
  const add = (value) => {
    const normalized = normalizeWindowTitle(value);
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  };
  const normalizedTitle = normalizeWindowTitle(title);
  add(normalizedTitle);

  // Edge/Chrome can expose multi-tab/profile decorations through Electron that
  // gdigrab cannot always resolve as an exact Win32 window title.
  add(normalizedTitle.replace(/\s+和另外\s+\d+\s+个页面\s+-\s+用户配置\s+\d+\s+-\s+(Microsoft Edge|Google Chrome|Mozilla Firefox|Firefox|Chrome|Edge)$/i, " - $1"));
  add(normalizedTitle.replace(/\s+-\s+用户配置\s+\d+\s+(?=-\s*(Microsoft Edge|Google Chrome|Mozilla Firefox|Firefox|Chrome|Edge)$)/i, " "));
  add(normalizedTitle.replace(/\s+和另外\s+\d+\s+个页面\s+(?=-\s*(用户配置\s+\d+\s+-\s*)?(Microsoft Edge|Google Chrome|Mozilla Firefox|Firefox|Chrome|Edge)$)/i, " "));
  add(normalizedTitle.replace(/\s+和另外\s+\d+\s+个页面\s+-\s+用户配置\s+\d+\s+/i, " "));
  return candidates;
}

function buildAppMenu() {
  const { Menu } = require("electron");
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" }
            ]
          }
        ]
      : []),
    {
      label: "文件",
      submenu: [isMac ? { role: "close" } : { role: "quit", label: "退出" }]
    },
    {
      label: "视图",
      submenu: [
        { role: "reload", label: "重新加载" },
        { role: "forceReload", label: "强制重新加载" },
        { type: "separator" },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
        { type: "separator" },
        { role: "togglefullscreen", label: "全屏" }
      ]
    },
    {
      label: "工具",
      submenu: [
        {
          label: "检查软件更新",
          click: () => updateManager?.check({ manual: true })
        },
        { type: "separator" },
        {
          label: "切换开发者工具",
          accelerator: "F12",
          click: (_item, win) => {
            if (win && win.webContents) {
              if (win.webContents.isDevToolsOpened()) {
                win.webContents.closeDevTools();
              } else {
                win.webContents.openDevTools({ mode: "detach" });
              }
            }
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 860,
    icon: getAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "src/ui/index.html"));
  buildAppMenu();

  // App-window / WebRTC screen capture inside the server's renderer needs
  // getUserMedia({ video: { mandatory: { chromeMediaSource: 'desktop', ... }}})
  // to actually return a MediaStream. Without a permission handler, Electron
  // rejects the request with NotAllowedError and the WebRTC offer has no
  // video track, so the client never receives frames.
  const allowedPermissions = new Set([
    "media",
    "mediaKeySystem",
    "geolocation",
    "notifications",
    "midi",
    "midiSysex",
    "pointerLock",
    "fullscreen",
    "openExternal",
    "clipboard-sanitized-write",
    "window-management",
    "display-capture"
  ]);
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, callback) => {
    const ok = allowedPermissions.has(String(permission || ""));
    if (!ok) {
      logWrite(`permission_request denied: ${permission}`);
    }
    callback(ok);
  });
  mainWindow.webContents.session.setPermissionCheckHandler((_wc, permission) => {
    return allowedPermissions.has(String(permission || ""));
  });
}

async function listCaptureSources(kind) {
  const types = kind === "screen" || kind === "region" ? ["screen"] : ["window"];
  const sources = await desktopCapturer.getSources({
    types,
    fetchWindowIcons: kind === "window" || kind === "app",
    thumbnailSize: { width: 320, height: 180 }
  });
  const displays = screen.getAllDisplays();
  const displayMap = new Map(displays.map((item) => [String(item.id), item]));
  return sources.map((item) => ({
    id: item.id,
    name: item.name,
    capture_titles: buildWindowTitleCandidates(item.name),
    display_id: item.display_id || null,
    kind: kind === "app" ? "app" : kind,
    display: displayMap.has(String(item.display_id))
      ? {
          x: displayMap.get(String(item.display_id)).bounds.x,
          y: displayMap.get(String(item.display_id)).bounds.y,
          width: displayMap.get(String(item.display_id)).bounds.width,
          height: displayMap.get(String(item.display_id)).bounds.height,
          scaleFactor: displayMap.get(String(item.display_id)).scaleFactor || 1
        }
      : null,
    app_icon: item.appIcon ? item.appIcon.toDataURL() : null,
    thumbnail: item.thumbnail ? item.thumbnail.toDataURL() : null
  }));
}

async function startEmbeddedServer() {
  if (!startServerApp) return;
  try {
    appendStartupLog("embedded_server_start");
    runtime = await startServerApp({ allowPortInUse: true });
    startupError = null;
    appendStartupLog("embedded_server_started");
  } catch (error) {
    startupError = describeStartupError(error);
    appendStartupLog("embedded_server_failed", { error });
    console.error("[server-app] startup failed:", error);
  }
}

ipcMain.handle("sg:get-runtime", async () => ({
  version: app.getVersion(),
  apiBase: `http://127.0.0.1:${readConfig("server.apiPort", 3000) || 3000}`,
  flvBase: `http://127.0.0.1:${readConfig("server.httpFlvPort", 8000) || 8000}`,
  localIps: getLocalIpv4List(),
  externalApiBases: getLocalIpv4List().map((ip) => `http://${ip}:${readConfig("server.apiPort", 3000) || 3000}`),
  externalFlvBases: getLocalIpv4List().map((ip) => `http://${ip}:${readConfig("server.httpFlvPort", 8000) || 8000}`),
  // Mirrors the fallback in auth.middleware.js so the admin key sent by the
  // frontend always matches what the middleware expects (even if config fails
  // to load in some edge-case packaged scenario).
  adminSecret: readConfig("auth.adminSecret", "sg-admin-secret-change-in-production"),
  webrtcIceServers: readConfig("webrtc.iceServers", [{ urls: "stun:stun.l.google.com:19302" }]),
  startupError
}));

ipcMain.handle("sg:get-cloud-status", async () => probeCloudStatus());

ipcMain.handle("sg:check-for-updates", async () => {
  if (!updateManager) return { skipped: true, reason: "not_ready" };
  return updateManager.check({ manual: true });
});

ipcMain.handle("sg:list-capture-sources", async (_event, kind) => {
  return listCaptureSources(kind);
});

ipcMain.handle("sg:export-diagnostic-report", async () => {
  const runtimeState = {
    apiPort: readConfig("server.apiPort", 3000),
    rtmpPort: readConfig("server.rtmpPort", 1935),
    httpFlvPort: readConfig("server.httpFlvPort", 8000),
    streamController: runtime?.streamController || null,
    mediaRelay: runtime?.mediaRelay || null,
    startupError
  };
  appendStartupLog("diagnostic_export_requested");
  try {
    const report = await generateServerDiagnosticReport(runtimeState);
    appendStartupLog("diagnostic_export_finished", { filePath: report?.filePath, size: report?.size });
    return report;
  } catch (error) {
    appendStartupLog("diagnostic_export_failed", { error });
    throw error;
  }
});

ipcMain.handle("sg:upload-diagnostic-report", async () => {
  const runtimeState = {
    apiPort: readConfig("server.apiPort", 3000),
    rtmpPort: readConfig("server.rtmpPort", 1935),
    httpFlvPort: readConfig("server.httpFlvPort", 8000),
    streamController: runtime?.streamController || null,
    mediaRelay: runtime?.mediaRelay || null,
    startupError
  };
  appendStartupLog("diagnostic_upload_requested");
  let report = null;
  try {
    report = await generateServerDiagnosticReport(runtimeState, { forUpload: true });
    const result = await uploadDiagnosticReport({
      filePath: report.filePath,
      strategy: report.strategy,
      appVersion: app.getVersion()
    });
    appendStartupLog("diagnostic_upload_finished", {
      reportId: result.reportId,
      size: report.size
    });
    return { ...result, size: report.size, strategy: report.strategy };
  } catch (error) {
    appendStartupLog("diagnostic_upload_failed", { error });
    throw error;
  } finally {
    if (report?.filePath) {
      try { fs.unlinkSync(report.filePath); } catch (_cleanupError) {}
    }
  }
});

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    appendStartupLog("app_ready");
    // SG_DATA_DIR / SG_CONFIG_DIR are set at the top of this file (before
    // any require) so logger.js already resolved to the correct directory.
    // Re-affirm them here in case some legacy code path cleared them.
    process.env.SG_DATA_DIR = process.env.SG_DATA_DIR || path.join(app.getPath("userData"), "data");
    process.env.SG_CONFIG_DIR = process.env.SG_CONFIG_DIR || path.join(process.env.SG_DATA_DIR, "config");
    process.env.SG_BUNDLED_DEFAULT_CONFIG =
      process.env.SG_BUNDLED_DEFAULT_CONFIG ||
      (process.resourcesPath ? path.join(process.resourcesPath, "config", "default.json") : "");

    try {
      config = require("./src/utils/app-config");
      ({ startServerApp } = require("./src"));
      appendStartupLog("module_init_finished", {
        sgDataDir: process.env.SG_DATA_DIR,
        sgConfigDir: process.env.SG_CONFIG_DIR,
        logDir: process.env.SG_LOG_DIR
      });
    } catch (error) {
      startupError = describeStartupError(error);
      appendStartupLog("module_init_failed", { error });
      console.error("[server-app] module init failed:", error);
    }

    createWindow();
    await startEmbeddedServer();
    const createUpdateManager = loadUpdateManagerFactory();
    updateManager = createUpdateManager({
      appType: "server",
      displayName: "ScreenGuard 服务端",
      getMainWindow: () => mainWindow,
      getUpdateConfig: async () => ({
        enabled: readConfig("updates.enabled", true),
        channel: readConfig("updates.channel", "stable"),
        checkOnStartup: readConfig("updates.checkOnStartup", true),
        startupDelayMs: readConfig("updates.startupDelayMs", 8000),
        checkIntervalHours: readConfig("updates.checkIntervalHours", 6),
        apiBase: getCloudEndpoints().apiBase
      }),
      prepareInstall: async () => {
        const controller = runtime?.streamController;
        const state = controller?.getRuntime?.().state || "stopped";
        if (state !== "stopped") {
          appendStartupLog("update_stopping_stream", { state });
          controller?.stop?.();
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline && controller?.getRuntime?.().state !== "stopped") {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        return true;
      },
      log: appendStartupLog
    });
    await updateManager.start();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    if (shutdownComplete) return;
    event.preventDefault();
    if (shutdownInFlight) return;
    shutdownInFlight = true;
    updateManager?.stop();
    Promise.resolve(runtime && typeof runtime.close === "function" ? runtime.close() : null)
      .catch((error) => appendStartupLog("shutdown_failed", { error }))
      .finally(() => {
        shutdownComplete = true;
        app.quit();
      });
  });
}
