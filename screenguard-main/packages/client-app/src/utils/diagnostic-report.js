const fs = require("fs");
const os = require("os");
const path = require("path");
const archiver = require("archiver");
const si = require("systeminformation");
const { app } = require("electron");

const MAX_ZIP_SIZE_BYTES = 50 * 1024 * 1024;

function redactSensitiveText(input) {
  let text = String(input ?? "");
  text = text.replace(/\bSG-\w{4}-\w{4}-\w{4}\b/gi, "SG-****-***-****");
  text = text.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "***REDACTED***");
  text = text.replace(/([?&]token=)[^&\s]+/gi, "$1***REDACTED***");
  text = text.replace(/("?(?:secret|password|jwtSecret|adminSecret|database_password|dbPassword)"?\s*[:=]\s*")([^"]*)(")/gi, "$1***REDACTED***$3");
  text = text.replace(/((?:secret|password|jwtSecret|adminSecret)\s*[:=]\s*)([^\r\n]+)/gi, "$1***REDACTED***");
  return text;
}

function maskLicenseKey(key = "") {
  const val = String(key || "");
  const parts = val.split("-");
  if (parts.length >= 4 && parts[0] === "SG") {
    return `${parts[0]}-${parts[1]}-***-${parts[parts.length - 1]}`;
  }
  if (!val) return "";
  if (val.length < 10) return "***";
  return `${val.slice(0, 6)}***${val.slice(-4)}`;
}

function hasSensitiveLeak(input) {
  const text = String(input ?? "");
  const rules = [
    /\bSG-\w{4}-\w{4}-\w{4}\b/i,
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    /"?(?:secret|password|jwtSecret|adminSecret|database_password|dbPassword)"?\s*[:=]\s*"(?!\*\*\*REDACTED\*\*\*)[^"]+"/i,
    /(?:secret|password|jwtSecret|adminSecret)\s*[:=]\s*(?!\*\*\*REDACTED\*\*\*)[^\r\n]+/i
  ];
  return rules.some((rule) => rule.test(text));
}

function ensureNoLeakOrThrow(content, fileName) {
  if (hasSensitiveLeak(content)) {
    throw new Error(`SENSITIVE_DATA_DETECTED:${fileName}`);
  }
}

function getLogDir() {
  // Prefer SG_LOG_DIR (set at the top of main.js to the installation
  // directory, e.g. D:\Program Files\ScreenGuardClient\logs\client) so
  // the operator finds the logs in the same place they found the EXE.
  // Fall back to the legacy userData path for users who set SG_LOG_DIR
  // to a custom value or for development runs without the env var.
  if (process.env.SG_LOG_DIR) return process.env.SG_LOG_DIR;
  return path.join(app.getPath("userData"), "logs", "client");
}

function listLogFiles(logDir) {
  if (!fs.existsSync(logDir)) return [];
  return fs
    .readdirSync(logDir)
    .filter((name) => name.endsWith(".log"))
    .map((name) => {
      const fullPath = path.join(logDir, name);
      const stat = fs.statSync(fullPath);
      return { name, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function isRecentTwoDays(fileName) {
  const match = fileName.match(/(\d{4}-\d{2}-\d{2})/);
  if (!match) return false;
  const day = new Date(`${match[1]}T00:00:00`);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.floor((today - day) / (24 * 3600 * 1000));
  return diff >= 0 && diff <= 1;
}

async function collectSystemInfo() {
  const [osInfo, cpu, mem, networkInterfaces] = await Promise.all([
    si.osInfo(),
    si.cpu(),
    si.mem(),
    si.networkInterfaces()
  ]);
  return {
    os: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      hostname: os.hostname(),
      distro: osInfo.distro
    },
    hardware: {
      cpu: `${cpu.manufacturer} ${cpu.brand}`.trim(),
      memory_total_gb: Number((mem.total / 1024 / 1024 / 1024).toFixed(2)),
      memory_free_gb: Number((mem.free / 1024 / 1024 / 1024).toFixed(2))
    },
    node_version: process.version,
    electron_version: process.versions.electron,
    network: {
      interfaces: networkInterfaces
        .filter((it) => !it.internal && it.ip4)
        .map((it) => ({ name: it.iface, ip: it.ip4 }))
    },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    locale: app.getLocale()
  };
}

function buildReadme(mode, policy) {
  return [
    "ScreenGuard 诊断报告",
    "====================",
    "",
    `生成时间: ${new Date().toLocaleString("zh-CN")}`,
    `应用: 客户端 (${mode})`,
    `日志策略: ${policy}`,
    "",
    "本报告已自动脱敏，不包含密码/完整License/JWT明文。",
    "如果导出失败，请检查磁盘写入权限。"
  ].join("\n");
}

function getSafeDiagnosticPath(timestamp, options = {}) {
  const filename = `ScreenGuard-Diagnostic-client-${timestamp}.zip`;
  if (options.forUpload === true) {
    const uploadDir = path.join(app.getPath("userData"), "diagnostic-upload");
    fs.mkdirSync(uploadDir, { recursive: true });
    return path.join(uploadDir, filename);
  }
  const candidates = [
    app.getPath("desktop"),
    app.getPath("downloads"),
    path.join(app.getPath("userData"), "diagnostic-reports")
  ].filter(Boolean);

  for (const dir of candidates) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.accessSync(dir, fs.constants.W_OK);
      return path.join(dir, filename);
    } catch (_error) {}
  }

  return path.join(os.tmpdir(), filename);
}

async function createZipFile(filePath, entries) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const output = fs.createWriteStream(filePath);
  const archive = archiver("zip", { zlib: { level: 9 } });
  const done = new Promise((resolve, reject) => {
    output.on("close", () => resolve());
    output.on("error", reject);
    archive.on("error", reject);
  });
  archive.pipe(output);
  entries.forEach((entry) => archive.append(entry.content, { name: entry.name }));
  await archive.finalize();
  await done;
}

async function buildEntries(options) {
  const { runtimeState, includeAllLogs, onlyRecentTwoDays, errorOnlyLogs } = options;
  const mode = app.isPackaged ? "packaged" : "development";
  const systemInfo = await collectSystemInfo();
  const appInfo = {
    app_name: "ScreenGuard客户端",
    app_version: app.getVersion?.() || "2.0.0",
    start_time: new Date(Date.now() - Math.floor(process.uptime() * 1000)).toISOString(),
    uptime_seconds: Math.floor(process.uptime()),
    mode,
    config: {
      api_base: runtimeState?.apiBase || "",
      flv_base: runtimeState?.flvBase || "",
      config_server_host: runtimeState?.configServerHost || ""
    },
    discovery: {
      status: runtimeState?.discovery || "unknown",
      allowed: !!runtimeState?.discoveryAllowed,
      server_host: runtimeState?.discoveryServerHost || "",
      server_ips: runtimeState?.discoveryServerIps || [],
      local_ipv4s: runtimeState?.localIpv4s || [],
      note: runtimeState?.discovery === "tcp_scan"
        ? "UDP discovery did not answer, server was found by scanning local subnet TCP 3000."
        : ""
    },
    current_state: {
      window_visible: runtimeState?.windowVisible ?? true
    },
    identity: {
      device_id: runtimeState?.deviceId || ""
    },
    license_binding: {
      present: !!runtimeState?.licenseBinding,
      license_masked: runtimeState?.licenseBinding?.licenseKey
        ? maskLicenseKey(runtimeState.licenseBinding.licenseKey)
        : "",
      binding_device_id: runtimeState?.licenseBinding?.deviceId || "",
      matches_current_device: !!runtimeState?.licenseBinding
        && !!runtimeState?.deviceId
        && runtimeState.licenseBinding.deviceId === runtimeState.deviceId,
      updated_at: runtimeState?.licenseBinding?.updatedAt || ""
    },
    recent_errors_count: 0
  };

  const logsDir = getLogDir();
  let logs = listLogFiles(logsDir);
  if (!includeAllLogs) logs = logs.filter((it) => isRecentTwoDays(it.name));
  if (onlyRecentTwoDays) logs = logs.filter((it) => isRecentTwoDays(it.name));

  const entries = [];
  const logEntries = [];
  let errorCount = 0;
  for (const log of logs) {
    const raw = fs.readFileSync(log.fullPath, "utf8");
    let lines = raw.split(/\r?\n/).filter(Boolean).map((line) => redactSensitiveText(line));
    if (errorOnlyLogs) {
      lines = lines.filter((line) => /"level":"ERROR"/i.test(line));
    }
    if (!lines.length) continue;
    const content = `${lines.join("\n")}\n`;
    ensureNoLeakOrThrow(content, log.name);
    errorCount += lines.filter((line) => /"level":"ERROR"/i.test(line)).length;
    logEntries.push({ name: `diagnostic-report/logs/${log.name}`, content });
  }
  appInfo.recent_errors_count = errorCount;

  const systemInfoText = JSON.stringify(systemInfo, null, 2);
  const appInfoText = redactSensitiveText(JSON.stringify(appInfo, null, 2));
  ensureNoLeakOrThrow(systemInfoText, "system-info.json");
  ensureNoLeakOrThrow(appInfoText, "app-info.json");

  entries.push({ name: "diagnostic-report/README.txt", content: buildReadme(mode, errorOnlyLogs ? "error-only" : onlyRecentTwoDays ? "recent-2-days" : "all-logs") });
  entries.push({ name: "diagnostic-report/system-info.json", content: systemInfoText });
  entries.push({ name: "diagnostic-report/app-info.json", content: appInfoText });
  entries.push(...logEntries);
  return entries;
}

async function validateZipOrThrow(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.size || stat.size < 64) {
    throw new Error("ZIP_FILE_TOO_SMALL");
  }
  const fd = fs.openSync(filePath, "r");
  const header = Buffer.alloc(4);
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);
  if (header.toString("hex") !== "504b0304") {
    throw new Error("ZIP_HEADER_INVALID");
  }
}

async function generateClientDiagnosticReport(runtimeState = {}, options = {}) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filePath = getSafeDiagnosticPath(timestamp, options);

  const plans = [
    { includeAllLogs: true, onlyRecentTwoDays: false, errorOnlyLogs: false, label: "all-logs" },
    { includeAllLogs: false, onlyRecentTwoDays: true, errorOnlyLogs: false, label: "recent-2-days" },
    { includeAllLogs: false, onlyRecentTwoDays: true, errorOnlyLogs: true, label: "recent-2-days-error-only" }
  ];
  let selectedPlan = plans[plans.length - 1];
  for (const plan of plans) {
    const entries = await buildEntries({ runtimeState, ...plan });
    await createZipFile(filePath, entries);
    const size = fs.statSync(filePath).size;
    selectedPlan = plan;
    if (size <= MAX_ZIP_SIZE_BYTES) break;
  }
  await validateZipOrThrow(filePath);
  const finalSize = fs.statSync(filePath).size;
  return { filePath, size: finalSize, strategy: selectedPlan.label };
}

module.exports = {
  generateClientDiagnosticReport
};
