// ---------------------------------------------------------------------------
// IMPORTANT: env-var bootstrap must happen BEFORE any `require` that may
// transitively load `src/utils/diagnostic-report.js`, which in turn calls
// `app.getPath('userData')` to locate logs/client. By pre-seeding
// SG_LOG_DIR here we guarantee startup logs and diagnostic-report logs
// land at the operator-visible path under the installation directory
// instead of %APPDATA% (which lives on the system C: drive).
//
// SG_DATA_DIR → %APPDATA%\ScreenGuardClient (config, client state — stays on C)
// SG_LOG_DIR  → <install-dir>\logs\client (startup logs, diagnostic logs)
//
// This keeps logs on the installation drive (e.g. D:) instead of C: to
// avoid filling up the system drive.
// ---------------------------------------------------------------------------
const { app: _earlyApp } = require("electron");
const _earlyPath = require("path");
const _earlyFs = require("fs");

function _resolveClientLogDir() {
  if (process.env.SG_LOG_DIR) return process.env.SG_LOG_DIR;
  try {
    if (_earlyApp?.isPackaged && _earlyApp?.getPath) {
      return _earlyPath.join(
        _earlyPath.dirname(_earlyApp.getPath("exe")),
        "logs",
        "client"
      );
    }
  } catch (_) {}
  try {
    if (_earlyApp?.getAppPath) {
      return _earlyPath.join(_earlyApp.getAppPath(), "logs", "client");
    }
  } catch (_) {}
  return _earlyPath.resolve(__dirname, "logs", "client");
}

if (!process.env.SG_LOG_DIR) {
  process.env.SG_LOG_DIR = _resolveClientLogDir();
}
try {
  _earlyFs.mkdirSync(process.env.SG_LOG_DIR, { recursive: true });
} catch (_error) {
  // Non-fatal: subsequent writes will surface a clear error.
}

const { app, BrowserWindow, ipcMain, globalShortcut } = require("electron");
const { exec } = require("child_process");
const dgram = require("dgram");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { generateClientDiagnosticReport } = require("./src/utils/diagnostic-report");
const { uploadDiagnosticReport } = require("./src/services/diagnostic-upload.service");

let mainWindow = null;
const APP_VERSION = app.getVersion();
const DISCOVERY_PORT = 39200;
const DISCOVERY_REQUEST = "SCREEN_GUARD_DISCOVER_V1";
const CLIENT_STATE_VERSION = 1;
let activeSession = null; // { token, sessionId, apiBase, savedAt }
let logoutInFlight = false;
let isQuitting = false;
let updateManager = null;

function loadUpdateManagerFactory() {
  const modulePath = app.isPackaged
    ? path.join(process.resourcesPath, "update", "update-manager.js")
    : path.join(__dirname, "..", "update-common", "update-manager.js");
  return require(modulePath).createUpdateManager;
}

function getStartupLogPath() {
  const day = new Date().toISOString().slice(0, 10);
  // Prefer SG_LOG_DIR (set at the top of this file, points to the
  // installation directory) so logs are easy to find. Fall back to the
  // legacy userData path for users who explicitly set SG_LOG_DIR to a
  // custom location.
  const baseDir = process.env.SG_LOG_DIR || _earlyPath.join(app.getPath("userData"), "logs", "client");
  return _earlyPath.join(baseDir, `startup-${day}.log`);
}

function serializeError(error) {
  if (!error) return null;
  return {
    name: error.name,
    message: error.message || String(error),
    stack: error.stack,
    code: error.code
  };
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

function maskLicenseKey(key = "") {
  const val = String(key || "");
  const parts = val.split("-");
  if (parts.length >= 4 && parts[0] === "SG") {
    return `${parts[0]}-${parts[1]}-***-${parts[parts.length - 1]}`;
  }
  if (!val) return "-";
  if (val.length < 10) return "***";
  return `${val.slice(0, 6)}***${val.slice(-4)}`;
}

function getClientStatePath() {
  return path.join(app.getPath("userData"), "data", "client-state.json");
}

function readClientState() {
  const statePath = getClientStatePath();
  if (!fs.existsSync(statePath)) {
    return { version: CLIENT_STATE_VERSION };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : { version: CLIENT_STATE_VERSION };
  } catch (error) {
    appendStartupLog("client_state_read_failed", { error });
    return { version: CLIENT_STATE_VERSION };
  }
}

function writeClientState(nextState) {
  const statePath = getClientStatePath();
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  const tmpPath = `${statePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify({ version: CLIENT_STATE_VERSION, ...nextState }, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, statePath);
}

function normalizeDeviceId(value) {
  const raw = String(value || "").trim();
  // Older clients used client-<number>; current renderer-generated IDs use
  // r-<random>. Accept both so a successfully authenticated binding can be
  // persisted across application restarts and upgrades.
  if (/^(?:client|r|h)-[A-Za-z0-9_-]{1,64}$/.test(raw)) return raw;
  return "";
}

function createFallbackDeviceId() {
  const n = crypto.randomBytes(4).readUInt32BE(0);
  return `client-${n}`;
}

function normalizeLicenseBinding(value) {
  if (!value || typeof value !== "object") return null;
  const licenseKey = String(value.licenseKey || "").trim().toUpperCase();
  const deviceId = normalizeDeviceId(value.deviceId);
  if (!/^SG-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(licenseKey) || !deviceId) return null;
  // This key was automatically injected by early installers. It is not an
  // administrator-issued client credential and must never survive upgrades.
  if (licenseKey === "SG-AUTO-USER-0001") return null;
  return {
    licenseKey,
    deviceId,
    updatedAt: value.updatedAt || new Date().toISOString()
  };
}

function getOrCreateClientState(fallbackDeviceId = "") {
  const state = readClientState();
  const deviceId = normalizeDeviceId(state.deviceId) || normalizeDeviceId(fallbackDeviceId) || createFallbackDeviceId();
  const licenseBinding = normalizeLicenseBinding(state.licenseBinding);
  if (state.deviceId !== deviceId || state.licenseBinding !== licenseBinding) {
    writeClientState({ ...state, deviceId, licenseBinding });
  }
  appendStartupLog("client_state_loaded", {
    hasDeviceId: !!deviceId,
    deviceId,
    hasLicenseBinding: !!licenseBinding,
    bindingDeviceMatches: !!licenseBinding && licenseBinding.deviceId === deviceId,
    license: licenseBinding ? maskLicenseKey(licenseBinding.licenseKey) : "-"
  });
  return {
    deviceId,
    licenseBinding
  };
}

function getAppIcon() {
  return process.platform === "win32"
    ? path.join(__dirname, "assets", "icon.ico")
    : path.join(__dirname, "assets", "icon.png");
}

function ensureConfigDir() {
  const configDir = process.env.SG_CONFIG_DIR || path.join(os.homedir(), ".screenguard", "config");
  fs.mkdirSync(configDir, { recursive: true });

  const target = path.join(configDir, "default.json");
  if (fs.existsSync(target)) return target;

  const candidates = [
    process.env.SG_BUNDLED_DEFAULT_CONFIG,
    process.resourcesPath ? path.join(process.resourcesPath, "config", "default.json") : null,
    // Source/script launches do not have electron-builder's extraResources.
    // Use the same client-only cloud endpoint config that is bundled into the
    // installer instead of falling back to the server's LAN configuration.
    path.resolve(__dirname, "build/client-default.json"),
    path.resolve(__dirname, "../../config/default.json")
  ].filter(Boolean);

  for (const src of candidates) {
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, target);
      return target;
    }
  }

  throw new Error("CLIENT_DEFAULT_CONFIG_NOT_FOUND");
}

function readJsonFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (_error) {
    return null;
  }
}

function findBundledConfig() {
  return [
    process.env.SG_BUNDLED_DEFAULT_CONFIG,
    process.resourcesPath ? path.join(process.resourcesPath, "config", "default.json") : null,
    path.resolve(__dirname, "build/client-default.json"),
    path.resolve(__dirname, "../../config/default.json")
  ].filter(Boolean).find((item) => fs.existsSync(item));
}

function mergeConfig(defaults = {}, current = {}) {
  return {
    ...defaults,
    ...current,
    server: {
      ...(defaults.server || {}),
      ...(current.server || {})
    },
    client: {
      ...(defaults.client || {}),
      ...(current.client || {})
    },
    webrtc: {
      ...(defaults.webrtc || {}),
      ...(current.webrtc || {})
    },
    updates: {
      ...(defaults.updates || {}),
      ...(current.updates || {})
    }
  };
}

function normalizeServerHost(value) {
  const raw = String(value || "").trim();
  if (!raw || raw === "0.0.0.0" || raw === "::") return "127.0.0.1";
  try {
    if (/^https?:\/\//i.test(raw)) return new URL(raw).hostname;
  } catch (_error) {
    return raw;
  }
  return raw.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/:\d+$/, "") || "127.0.0.1";
}

function isLoopbackHost(host = "") {
  return ["127.0.0.1", "localhost", "::1"].includes(String(host || "").toLowerCase());
}

function readCachedServerHost() {
  const raw = String(readClientState().lastServerHost || "").trim();
  if (!raw) return "";
  const host = normalizeServerHost(raw);
  return host && !isLoopbackHost(host) ? host : "";
}

function rememberServerHost(host) {
  const normalized = normalizeServerHost(host);
  if (!normalized || isLoopbackHost(normalized)) return;
  const current = readClientState();
  if (current.lastServerHost === normalized) return;
  writeClientState({
    ...current,
    lastServerHost: normalized,
    lastServerHostUpdatedAt: new Date().toISOString()
  });
  appendStartupLog("server_host_cached", { serverHost: normalized });
}

function getLocalIpv4List() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(Boolean)
    .filter((item) => item.family === "IPv4" && !item.internal)
    .map((item) => item.address);
}

function getSubnetCandidates(localIpv4s = []) {
  const seen = new Set();
  const candidates = [];
  for (const ip of localIpv4s) {
    const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
    if (!match) continue;
    const prefix = `${match[1]}.${match[2]}.${match[3]}`;
    for (let last = 1; last <= 254; last += 1) {
      const candidate = `${prefix}.${last}`;
      if (candidate === ip || seen.has(candidate)) continue;
      seen.add(candidate);
      candidates.push(candidate);
    }
  }
  return candidates;
}

async function fetchJsonWithTimeout(url, timeoutMs = 350) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json().catch(() => null);
  } catch (_error) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function scanLocalSubnetForServer({ localIpv4s, apiPort, httpFlvPort }) {
  const candidates = getSubnetCandidates(localIpv4s);
  const concurrency = 48;
  let cursor = 0;
  let found = null;

  async function worker() {
    while (!found && cursor < candidates.length) {
      const host = candidates[cursor];
      cursor += 1;
      const data = await fetchJsonWithTimeout(`http://${host}:${apiPort}/api/health`);
      if (data?.ok && String(data.version || "").startsWith("2.")) {
        found = {
          status: "tcp_scan",
          allowed: false,
          serverHost: host,
          apiPort,
          httpFlvPort,
          serverIps: [host]
        };
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return found;
}

function discoverServer(timeoutMs = 1400) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.on("message", (message, remote) => {
      try {
        const payload = JSON.parse(String(message));
        if (payload?.type !== "SCREEN_GUARD_SERVER_V1") return;
        finish({
          status: payload.allowed ? "allowed" : "denied",
          allowed: !!payload.allowed,
          serverHost: normalizeServerHost(remote.address),
          apiPort: Number(payload.apiPort || 3000),
          httpFlvPort: Number(payload.httpFlvPort || 8000),
          serverIps: Array.isArray(payload.serverIps) ? payload.serverIps : []
        });
      } catch (_error) {}
    });
    socket.on("error", () => finish(null));
    socket.bind(0, () => {
      socket.setBroadcast(true);
      socket.send(Buffer.from(DISCOVERY_REQUEST), DISCOVERY_PORT, "255.255.255.255");
    });
  });
}

async function loadRuntimeConfig() {
  const cfgPath = ensureConfigDir();
  const bundledCfg = readJsonFile(findBundledConfig()) || {};
  const cfg = mergeConfig(bundledCfg, readJsonFile(cfgPath) || {});
  if (bundledCfg.client?.lockBundledEndpoint === true) {
    cfg.server = {
      ...(cfg.server || {}),
      apiPort: bundledCfg.server?.apiPort,
      rtmpPort: bundledCfg.server?.rtmpPort,
      httpFlvPort: bundledCfg.server?.httpFlvPort
    };
    cfg.client = {
      ...(cfg.client || {}),
      ...bundledCfg.client
    };
  } else if (bundledCfg.client?.serverHost) {
    cfg.client = {
      ...(cfg.client || {}),
      serverHost: bundledCfg.client.serverHost
    };
  }
  const localIpv4s = getLocalIpv4List();
  const configServerHost = normalizeServerHost(cfg.client?.serverHost);
  const discoveryEnabled = cfg.client?.discoveryEnabled !== false;
  let discoveryResult = discoveryEnabled ? await discoverServer() : null;
  if (!discoveryResult && isLoopbackHost(configServerHost)) {
    discoveryResult = await scanLocalSubnetForServer({
      localIpv4s,
      apiPort: cfg.server.apiPort,
      httpFlvPort: cfg.server.httpFlvPort
    });
  }
  if (!discoveryResult && isLoopbackHost(configServerHost)) {
    const cachedServerHost = readCachedServerHost();
    if (cachedServerHost) {
      const data = await fetchJsonWithTimeout(`http://${cachedServerHost}:${cfg.server.apiPort}/api/health`, 900);
      if (data?.ok && String(data.version || "").startsWith("2.")) {
        discoveryResult = {
          status: "cached",
          allowed: false,
          serverHost: cachedServerHost,
          apiPort: cfg.server.apiPort,
          httpFlvPort: cfg.server.httpFlvPort,
          serverIps: [cachedServerHost]
        };
      }
    }
  }
  const serverHost = discoveryResult?.serverHost || configServerHost;
  const apiPort = discoveryResult?.apiPort || cfg.server.apiPort;
  const httpFlvPort = discoveryResult?.httpFlvPort || cfg.server.httpFlvPort;
  const discovery = discoveryResult?.status || "not_found";
  const endpointLocked = bundledCfg.client?.lockBundledEndpoint === true;

  const runtime = {
    version: APP_VERSION,
    clientBuild: "cloud-endpoint-lock-20260818-1",
    serverHost,
    configServerHost,
    endpointLocked,
    discovery,
    discoveryAllowed: !!discoveryResult?.allowed,
    discoveryServerHost: discoveryResult?.serverHost || "",
    discoveryServerIps: discoveryResult?.serverIps || [],
    cachedServerHost: readCachedServerHost(),
    localIpv4s,
    apiBase: `${cfg.client?.apiProtocol || "http"}://${serverHost}:${apiPort}`,
    flvBase: `${cfg.client?.flvProtocol || "http"}://${serverHost}:${httpFlvPort}`,
    updates: cfg.updates || {},
    webrtcIceServers: cfg.webrtc?.iceServers || [{ urls: "stun:stun.l.google.com:19302" }]
  };
  appendStartupLog("runtime_config_loaded", {
    discovery,
    endpointLocked,
    discoveryAllowed: runtime.discoveryAllowed,
    serverHost,
    configServerHost,
    discoveryServerHost: runtime.discoveryServerHost,
    discoveryServerIps: runtime.discoveryServerIps,
    cachedServerHost: runtime.cachedServerHost,
    localIpv4s
  });
  if (discoveryResult?.serverHost || !isLoopbackHost(serverHost)) {
    rememberServerHost(serverHost);
  }
  return runtime;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 760,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    icon: getAppIcon(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, "src/ui/index.html"));

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    appendStartupLog("renderer_gone", {
      reason: details?.reason || "unknown",
      exitCode: details?.exitCode
    });
    console.error("[client-app] renderer gone:", details?.reason || "unknown");
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.loadFile(path.join(__dirname, "src/ui/index.html")).catch(() => {});
      }
    }, 500);
  });

  // Electron 默认对 getUserMedia / 屏幕共享 / 通知 / 剪贴板等权限请求
  // 直接拒绝。屏幕观察端 (TASK-11 拍照确认) 和对讲 (TASK-13) 都依赖
  // navigator.mediaDevices.getUserMedia, 没有这个 handler 摄像头永远打不开。
  // 这里把所有用得到的权限都放行, 不在弹系统对话框, 否则用户也找不到。
  const ALLOWED_PERMISSIONS = new Set([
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
    const allowed = ALLOWED_PERMISSIONS.has(permission);
    appendStartupLog("permission_request", { permission, allowed });
    callback(allowed);
  });
  mainWindow.webContents.session.setPermissionCheckHandler((_wc, permission) => {
    return ALLOWED_PERMISSIONS.has(permission);
  });
}

function registerShortcuts() {
  // intentionally left blank: screenshot/minimize monitoring disabled by product decision
}

ipcMain.handle("sg:scan-processes", async (_event, names) => {
  const targets = Array.isArray(names) ? names.map((n) => String(n).toLowerCase()) : [];
  if (!targets.length) return [];

  const cmd = process.platform === "win32" ? "tasklist" : "ps -A -o comm";
  return new Promise((resolve) => {
    exec(cmd, (error, stdout = "") => {
      if (error) {
        resolve([]);
        return;
      }
      const text = stdout.toLowerCase();
      const found = targets.filter((name) => text.includes(name));
      resolve(Array.from(new Set(found)));
    });
  });
});

ipcMain.handle("sg:get-runtime", async () => {
  return loadRuntimeConfig();
});

ipcMain.handle("sg:check-for-updates", async () => {
  if (!updateManager) return { skipped: true, reason: "not_ready" };
  return updateManager.check({ manual: true });
});

ipcMain.handle("sg:get-client-state", async (_event, options = {}) => {
  return getOrCreateClientState(options?.fallbackDeviceId);
});

ipcMain.handle("sg:save-client-state", async (_event, next = {}) => {
  const current = getOrCreateClientState(next?.deviceId);
  const deviceId = normalizeDeviceId(next?.deviceId) || current.deviceId;
  const requestedBinding = normalizeLicenseBinding(next?.licenseBinding);
  const licenseBinding = requestedBinding?.deviceId === deviceId
    ? requestedBinding
    : null;
  writeClientState({
    ...readClientState(),
    deviceId,
    licenseBinding
  });
  appendStartupLog("client_state_saved", {
    deviceId,
    hasLicenseBinding: !!licenseBinding,
    license: licenseBinding ? maskLicenseKey(licenseBinding.licenseKey) : "-"
  });
  return { ok: true, deviceId, licenseBinding };
});

ipcMain.handle("sg:save-license-binding", async (_event, binding) => {
  const current = getOrCreateClientState(binding?.deviceId);
  const licenseBinding = normalizeLicenseBinding({
    ...binding,
    deviceId: normalizeDeviceId(binding?.deviceId) || current.deviceId,
    updatedAt: new Date().toISOString()
  });
  if (!licenseBinding) {
    throw new Error("INVALID_LICENSE_BINDING");
  }
  const nextState = {
    ...readClientState(),
    deviceId: current.deviceId,
    licenseBinding
  };
  writeClientState(nextState);
  appendStartupLog("license_binding_saved", {
    deviceId: licenseBinding.deviceId,
    license: maskLicenseKey(licenseBinding.licenseKey)
  });
  return { ok: true, deviceId: current.deviceId, licenseBinding };
});

ipcMain.handle("sg:clear-license-binding", async () => {
  const current = getOrCreateClientState();
  writeClientState({
    ...readClientState(),
    deviceId: current.deviceId,
    licenseBinding: null
  });
  appendStartupLog("license_binding_cleared", { deviceId: current.deviceId });
  return { ok: true, deviceId: current.deviceId };
});

// Plan A: 接收渲染进程的诊断事件，落到主进程的 startup-YYYY-MM-DD.log。
// 渲染进程侧拿不到 fs / path，安全做法是把事件名和 details 转交给主进程
// 统一格式化（统一 timestamp、level 推导、敏感字段脱敏）。如果渲染进程
// 传了 licenseKey，仅截取前后各 4 位落盘。
ipcMain.handle("sg:log-event", async (_event, payload) => {
  const safe = payload && typeof payload === "object" ? payload : {};
  const event = String(safe.event || "renderer_event").slice(0, 64);
  const details = { ...safe };
  delete details.event;
  if (details.license) details.license = maskLicenseKey(String(details.license));
  if (details.licenseKey) details.licenseKey = maskLicenseKey(String(details.licenseKey));
  appendStartupLog(event, details);
  return { ok: true };
});

ipcMain.handle("sg:export-diagnostic-report", async () => {
  appendStartupLog("diagnostic_export_requested");
  try {
    const runtime = await loadRuntimeConfig();
    const clientState = getOrCreateClientState();
    const report = await generateClientDiagnosticReport({
      apiBase: runtime.apiBase,
      flvBase: runtime.flvBase,
      windowVisible: !!mainWindow && mainWindow.isVisible(),
      discovery: runtime.discovery,
      discoveryAllowed: runtime.discoveryAllowed,
      discoveryServerHost: runtime.discoveryServerHost,
      discoveryServerIps: runtime.discoveryServerIps,
      configServerHost: runtime.configServerHost,
      localIpv4s: runtime.localIpv4s,
      deviceId: clientState.deviceId,
      licenseBinding: clientState.licenseBinding
    });
    appendStartupLog("diagnostic_export_finished", { filePath: report?.filePath, size: report?.size });
    return report;
  } catch (error) {
    appendStartupLog("diagnostic_export_failed", { error });
    throw error;
  }
});

ipcMain.handle("sg:upload-diagnostic-report", async () => {
  appendStartupLog("diagnostic_upload_requested");
  let report = null;
  try {
    const runtime = await loadRuntimeConfig();
    const clientState = getOrCreateClientState();
    const bundledConfig = readJsonFile(findBundledConfig()) || {};
    const cloud = bundledConfig.cloud || {};
    const remoteOutput = Array.isArray(bundledConfig.streaming?.outputs)
      ? bundledConfig.streaming.outputs.find((item) => item?.enabled !== false && item?.type === "rtmp" && item?.url)
      : null;
    let keyFromOutput = "";
    try { keyFromOutput = new URL(remoteOutput?.url || "").searchParams.get("ingestKey") || ""; } catch (_error) {}
    const protocol = String(cloud.apiProtocol || bundledConfig.client?.apiProtocol || "http").replace(":", "");
    const host = String(cloud.publicHost || runtime.serverHost || "").trim();
    const apiPort = Number(cloud.apiPort || new URL(runtime.apiBase).port || 13000);
    report = await generateClientDiagnosticReport({
      apiBase: runtime.apiBase,
      flvBase: runtime.flvBase,
      windowVisible: !!mainWindow && mainWindow.isVisible(),
      discovery: runtime.discovery,
      discoveryAllowed: runtime.discoveryAllowed,
      discoveryServerHost: runtime.discoveryServerHost,
      discoveryServerIps: runtime.discoveryServerIps,
      configServerHost: runtime.configServerHost,
      localIpv4s: runtime.localIpv4s,
      deviceId: clientState.deviceId,
      licenseBinding: clientState.licenseBinding
    }, { forUpload: true });
    const result = await uploadDiagnosticReport({
      filePath: report.filePath,
      strategy: `client-${report.strategy}`,
      appVersion: APP_VERSION,
      endpoint: `${protocol}://${host}:${apiPort}/api/diagnostics/upload`,
      ingestKey: String(cloud.ingestKey || keyFromOutput || "").trim()
    });
    appendStartupLog("diagnostic_upload_finished", { reportId: result.reportId, size: report.size });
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

ipcMain.handle("sg:window-action", async (_event, action) => {
  if (!mainWindow) return { ok: false };
  if (action === "minimize") {
    mainWindow.minimize();
    return { ok: true, maximized: mainWindow.isMaximized() };
  }
  if (action === "toggle-maximize") {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
    return { ok: true, maximized: mainWindow.isMaximized() };
  }
  if (action === "is-maximized") {
    return { ok: true, maximized: mainWindow.isMaximized() };
  }
  if (action === "close") {
    mainWindow.close();
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle("sg:set-active-session", async (_event, payload) => {
  if (!payload || typeof payload !== "object") {
    activeSession = null;
    return { ok: true };
  }
  const token = String(payload.token || "").trim();
  if (!token) {
    activeSession = null;
    return { ok: true };
  }
  activeSession = {
    token,
    sessionId: payload.sessionId ? String(payload.sessionId) : null,
    apiBase: String(payload.apiBase || "").trim(),
    savedAt: new Date().toISOString()
  };
  return { ok: true };
});

ipcMain.handle("sg:clear-active-session", async () => {
  activeSession = null;
  return { ok: true };
});

function postLogoutSync({ token, apiBase, sessionId }, timeoutMs = 1000) {
  if (!token) return Promise.resolve({ ok: false, reason: "no_token" });
  const base = (apiBase || "").replace(/\/+$/, "");
  if (!base) return Promise.resolve({ ok: false, reason: "no_api_base" });
  const url = `${base}/api/auth/logout?via=main&session=${encodeURIComponent(sessionId || "")}`;

  return new Promise((resolve) => {
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };
    let parsedUrl;
    try {
      parsedUrl = new URL(url);
    } catch (_error) {
      finish({ ok: false, reason: "bad_url" });
      return;
    }
    const transport = parsedUrl.protocol === "https:" ? require("https") : require("http");
    const req = transport.request(
      {
        method: "POST",
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Content-Length": 0
        },
        timeout: timeoutMs
      },
      (res) => {
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        res.on("data", () => {});
        res.on("end", () => finish({ ok, status: res.statusCode }));
      }
    );
    req.on("error", (error) => finish({ ok: false, reason: error.code || "error" }));
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.end();
  });
}

async function callLogoutSafely(reason) {
  if (logoutInFlight) return { ok: true, deduped: true };
  if (!activeSession?.token) return { ok: true, skipped: true };
  logoutInFlight = true;
  appendStartupLog("session_logout_main", {
    reason,
    sessionId: activeSession.sessionId,
    apiBase: activeSession.apiBase
  });
  try {
    const result = await postLogoutSync(activeSession, 1000);
    appendStartupLog("session_logout_main_result", { reason, ...result });
    return result;
  } catch (error) {
    appendStartupLog("session_logout_main_error", { reason, error });
    return { ok: false };
  } finally {
    logoutInFlight = false;
  }
}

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
    process.env.SG_CONFIG_DIR = path.join(app.getPath("userData"), "config");
    process.env.SG_DATA_DIR = path.join(app.getPath("userData"), "data");
    process.env.SG_BUNDLED_DEFAULT_CONFIG = app.isPackaged
      ? path.join(process.resourcesPath, "config", "default.json")
      : path.join(__dirname, "build", "client-default.json");
    createWindow();
    registerShortcuts();
    const createUpdateManager = loadUpdateManagerFactory();
    updateManager = createUpdateManager({
      appType: "client",
      displayName: "ScreenGuard 客户端",
      getMainWindow: () => mainWindow,
      getUpdateConfig: async () => {
        const runtimeConfig = await loadRuntimeConfig();
        return {
          ...runtimeConfig.updates,
          apiBase: runtimeConfig.apiBase
        };
      },
      log: appendStartupLog
    });
    await updateManager.start();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    if (isQuitting) return;
    if (!activeSession?.token) return;
    // Block quit briefly so we can release the server session before exiting.
    isQuitting = true;
    event.preventDefault();
    callLogoutSafely("before-quit")
      .catch(() => {})
      .finally(() => {
        activeSession = null;
        app.quit();
      });
  });

  app.on("will-quit", () => {
    // Final safety net in case before-quit was bypassed.
    if (activeSession?.token) {
      callLogoutSafely("will-quit").catch(() => {});
    }
    globalShortcut.unregisterAll();
    updateManager?.stop();
  });
}
