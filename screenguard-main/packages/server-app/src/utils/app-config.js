const path = require("path");
const fs = require("fs");
const os = require("os");

function copyDefaultConfig(targetFile, candidates) {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      fs.copyFileSync(candidate, targetFile);
      return candidate;
    }
  }
  throw new Error("DEFAULT_CONFIG_NOT_FOUND");
}

function ensureNodeConfigDir() {
  // Dev mode: explicitly set NODE_CONFIG_DIR → use it
  if (process.env.NODE_CONFIG_DIR) return process.env.NODE_CONFIG_DIR;

  let configDir = process.env.SG_CONFIG_DIR;  // main.js sets this in whenReady
  const isPackagedElectron = Boolean(process.versions?.electron) && !process.defaultApp;

  // In packaged mode, prefer the per-user data dir set by main.js. Only fall
  // back to ~/.screenguard if main.js hasn't set SG_CONFIG_DIR for some
  // reason (e.g. legacy callers).
  if (!configDir && isPackagedElectron) {
    configDir = path.join(os.homedir(), ".screenguard", "config");
  }
  if (!configDir) {
    configDir = path.resolve(__dirname, "../../../../config");
  }

  fs.mkdirSync(configDir, { recursive: true });

  const targetDefault = path.join(configDir, "default.json");
  // Always overwrite the user-data default.json from the bundled copy.
  // This guarantees the config schema stays in sync with the running app
  // even when an older build left a stale/incomplete file behind.
  // Users who need to override values should drop a `local.json` next to
  // default.json (the standard node-config layout), not edit default.json.
  // In Electron development mode process.resourcesPath exists, but its
  // resources/config/default.json does not. Selecting it merely because the
  // path string is non-empty left the old AppData config untouched, so the
  // dev start script kept using a stale local-only streaming output. Pick the
  // first candidate that actually exists instead.
  const bundled = [
    process.env.SG_BUNDLED_DEFAULT_CONFIG || null,
    process.resourcesPath ? path.join(process.resourcesPath, "config", "default.json") : null,
    path.resolve(__dirname, "../../../../config/default.json")
  ].filter(Boolean).find((candidate) => fs.existsSync(candidate));
  if (bundled && fs.existsSync(bundled)) {
    fs.copyFileSync(bundled, targetDefault);
  } else if (!fs.existsSync(targetDefault)) {
    throw new Error("DEFAULT_CONFIG_NOT_FOUND");
  }

  process.env.NODE_CONFIG_DIR = configDir;
  return configDir;
}

const _resolvedConfigDir = ensureNodeConfigDir();

// Inject a startup log line so we can see exactly which path node-config used
// and what value auth.adminSecret resolves to in the packaged build.
let _cfg;
try {
  _cfg = require("config");
  const _adminSecret = _cfg.get("auth.adminSecret");
  const _logDir = process.env.SG_LOG_DIR ||
    (process.env.SG_DATA_DIR ? require("path").join(process.env.SG_DATA_DIR, "logs", "server") : "");
  const _logLine = "[app-config] NODE_CONFIG_DIR=" + process.env.NODE_CONFIG_DIR +
    " auth.adminSecret=" + JSON.stringify(_adminSecret) +
    " bundled=" + (process.env.SG_BUNDLED_DEFAULT_CONFIG || "(none)") +
    " isPackaged=" + Boolean(process.versions?.electron && !process.defaultApp) + "\n";
  if (_logDir) {
    try { require("fs").mkdirSync(_logDir, { recursive: true }); } catch (_) {}
    try { require("fs").appendFileSync(require("path").join(_logDir, "startup-" + new Date().toISOString().slice(0, 10) + ".log"), _logLine); } catch (_) { process.stderr.write(_logLine); }
  }
} catch (_e) {
  const _logDir = process.env.SG_LOG_DIR ||
    (process.env.SG_DATA_DIR ? require("path").join(process.env.SG_DATA_DIR, "logs", "server") : "");
  const _errLine = "[app-config] FAILED: " + _e.message + "\n";
  if (_logDir) {
    try { require("fs").mkdirSync(_logDir, { recursive: true }); } catch (_) {}
    try { require("fs").appendFileSync(require("path").join(_logDir, "startup-" + new Date().toISOString().slice(0, 10) + ".log"), _errLine); } catch (__) { process.stderr.write(_errLine); }
  }
  throw _e;
}
module.exports = _cfg;
