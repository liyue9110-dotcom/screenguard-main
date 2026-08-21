const fs = require("fs");
const os = require("os");
const path = require("path");
const archiver = require("archiver");
const si = require("systeminformation");
const { app } = require("electron");
const { License, Customer, SessionLog, SecurityAlert } = require("../models");
const { logger, getModuleLogger, getLogDir: resolveServerLogDir } = require("./logger");

const diagLogger = getModuleLogger("diagnostic-report");
const MAX_ZIP_SIZE_BYTES = 50 * 1024 * 1024;

function maskLicenseKey(raw) {
  const key = String(raw || "");
  const parts = key.split("-");
  if (parts.length >= 4 && parts[0] === "SG") {
    return `${parts[0]}-${parts[1]}-***-${parts[parts.length - 1]}`;
  }
  if (!key) return "";
  if (key.length <= 10) return "***";
  return `${key.slice(0, 6)}***${key.slice(-4)}`;
}

function redactSensitiveText(input) {
  let text = String(input ?? "");
  text = text.replace(/\bSG-\w{4}-\w{4}-\w{4}\b/gi, (m) => maskLicenseKey(m));
  text = text.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "***REDACTED***");
  text = text.replace(/([?&]token=)[^&\s]+/gi, "$1***REDACTED***");
  text = text.replace(/([?&]ingestKey=)[^&\s"']+/gi, "$1***REDACTED***");
  text = text.replace(/(\b(?:ingestKey|adminKey|x-admin-key)\b\s*[:=]\s*["']?)([^\s,"']+)/gi, "$1***REDACTED***");
  text = text.replace(/(\bauthorization\b\s*[:=]\s*["']?(?:Bearer\s+)?)([^\s,"']+)/gi, "$1***REDACTED***");
  text = text.replace(/(\busing\s+a?\s*password\s*(?:on\s+the\s+command\s+line\s+interface\s+can\s+be\s+insecure)?)/gi, "***REDACTED PASSWORD NOTICE***");
  text = text.replace(/(\busing\s+password\s*:\s*)(yes|no)\b/gi, "$1***REDACTED***");
  text = text.replace(/("?(?:secret|password|jwtSecret|adminSecret|database_password|dbPassword)"?\s*[:=]\s*")([^"]*)(")/gi, "$1***REDACTED***$3");
  text = text.replace(/((?:secret|password|jwtSecret|adminSecret)\s*[:=]\s*)([^\r\n]+)/gi, "$1***REDACTED***");
  return text;
}

function hasSensitiveLeak(input) {
  const text = String(input ?? "");
  const rules = [
    /\bSG-\w{4}-\w{4}-\w{4}\b/i,
    /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    /[?&]ingestKey=(?!\*\*\*REDACTED\*\*\*)[^&\s"']+/i,
    /\b(?:ingestKey|adminKey|x-admin-key)\b\s*[:=]\s*["']?(?!\*\*\*REDACTED\*\*\*)[^\s,"']+/i,
    /\bauthorization\b\s*[:=]\s*["']?(?:Bearer\s+)?(?!\*\*\*REDACTED\*\*\*)[^\s,"']+/i,
    /"?(?:secret|password|jwtSecret|adminSecret|database_password|dbPassword)"?\s*[:=]\s*"(?!\*\*\*REDACTED\*\*\*)[^"]+"/i,
    /(?:secret|password|jwtSecret|adminSecret)\s*[:=]\s*(?!\*\*\*REDACTED\*\*\*)[^\r\n]+/i
  ];
  return rules.some((rule) => rule.test(text));
}

function getLogDir() {
  // Use the same precedence chain as logger.js: SG_DATA_DIR (set early in
  // main.js) wins; fall back to Electron's userData otherwise. This keeps
  // the diagnostic zip aligned with the path the operator is told to
  // check (%APPDATA%\ScreenGuardServer\logs\server).
  return resolveServerLogDir ? resolveServerLogDir() : path.join(app.getPath("userData"), "logs", "server");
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

async function collectDatabaseSnapshot() {
  const [customersCount, licenses, recentSessions, recentAlerts] = await Promise.all([
    Customer.count().catch(() => 0),
    License.findAll({ order: [["id", "DESC"]], limit: 30 }).catch(() => []),
    SessionLog.findAll({ order: [["login_time", "DESC"]], limit: 30 }).catch(() => []),
    SecurityAlert.findAll({ order: [["alert_time", "DESC"]], limit: 30 }).catch(() => [])
  ]);

  return {
    customers_count: customersCount,
    licenses: licenses.map((row) => ({
      id: row.id,
      customer_id: row.customer_id,
      license_key: maskLicenseKey(row.license_key),
      license_type: row.license_type,
      end_date: row.end_date,
      status: row.status,
      device_id: row.device_id ? "bound" : null
    })),
    recent_sessions: recentSessions.map((row) => ({
      id: row.id,
      license_id: row.license_id,
      ip_address: row.ip_address,
      login_time: row.login_time,
      logout_time: row.logout_time,
      total_duration: row.total_duration
    })),
    recent_alerts: recentAlerts.map((row) => ({
      id: row.id,
      license_id: row.license_id,
      alert_type: row.alert_type,
      alert_time: row.alert_time,
      handled: row.handled
    }))
  };
}

function getFfmpegStatus(runtimeState) {
  return [
    "ScreenGuard FFmpeg Status",
    "=========================",
    `time: ${new Date().toISOString()}`,
    `state: ${runtimeState?.streamController?.runtime?.state || "unknown"}`,
    `source: ${runtimeState?.streamController?.runtime?.source?.mode || "-"} / ${runtimeState?.streamController?.runtime?.source?.name || "-"}`,
    `fps: ${runtimeState?.streamController?.runtime?.config?.fps || "-"}`,
    `bitrate: ${runtimeState?.streamController?.runtime?.config?.bitrate || "-"}`,
    `resolution: ${runtimeState?.streamController?.runtime?.config?.resolution || "-"}`,
    `error: ${runtimeState?.streamController?.runtime?.error || "-"}`
  ].join("\n");
}

function buildReadme(mode, policy) {
  return [
    "ScreenGuard 诊断报告",
    "====================",
    "",
    `生成时间: ${new Date().toLocaleString("zh-CN")}`,
    `应用: 服务端 (${mode})`,
    `日志策略: ${policy}`,
    "",
    "本报告已自动脱敏，不包含密码/完整License/JWT明文。",
    "如果导出失败，请检查磁盘写入权限。"
  ].join("\n");
}

function getSafeDiagnosticPath(timestamp, options = {}) {
  const filename = `ScreenGuard-Diagnostic-server-${timestamp}.zip`;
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

function ensureNoLeakOrThrow(content, filename) {
  if (!hasSensitiveLeak(content)) return;
  throw new Error(`SENSITIVE_DATA_DETECTED:${filename}`);
}

function redactLogContentOrNull(content, filename) {
  let text = redactSensitiveText(content);
  if (!hasSensitiveLeak(text)) return text;

  const sanitizedLines = text.split(/\r?\n/).map((line) => {
    if (!line) return line;
    return hasSensitiveLeak(line)
      ? `[REDACTED SENSITIVE LOG LINE: ${filename}]`
      : line;
  });
  text = sanitizedLines.join("\n");
  return hasSensitiveLeak(text) ? null : text;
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
  entries.forEach((entry) => {
    archive.append(entry.content, { name: entry.name });
  });
  await archive.finalize();
  await done;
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

async function buildReportEntries(options) {
  const {
    runtimeState,
    includeAllLogs,
    onlyRecentTwoDays,
    errorOnlyLogs,
    includeDatabaseSnapshot = true
  } = options;

  const mode = app.isPackaged ? "packaged" : "development";
  const systemInfo = await collectSystemInfo();
  const dbSnapshot = includeDatabaseSnapshot ? await collectDatabaseSnapshot() : null;
  const appInfo = {
    app_name: "ScreenGuard服务端",
    app_version: app.getVersion?.() || "2.0.0",
    start_time: new Date(Date.now() - Math.floor(process.uptime() * 1000)).toISOString(),
    uptime_seconds: Math.floor(process.uptime()),
    mode,
    config: {
      api_port: runtimeState?.apiPort || 3000,
      rtmp_port: runtimeState?.rtmpPort || 1935,
      flv_port: runtimeState?.httpFlvPort || 8000
    },
    current_state: {
      streaming: runtimeState?.streamController?.runtime?.state === "streaming",
      active_clients: runtimeState?.mediaRelay?.getStatus?.()?.viewerCount || 0,
      ffmpeg_pid: runtimeState?.streamController?.streamPusher?.child?.pid || null,
      startup_error: runtimeState?.startupError || null
    },
    recent_errors_count: 0
  };

  const logDir = getLogDir();
  let logs = listLogFiles(logDir);
  if (!includeAllLogs) {
    logs = logs.filter((item) => isRecentTwoDays(item.name));
  }
  if (onlyRecentTwoDays) {
    logs = logs.filter((item) => isRecentTwoDays(item.name));
  }

  const logEntries = [];
  const omittedSensitiveLogs = [];
  let errorCount = 0;
  for (const logFile of logs) {
    const raw = fs.readFileSync(logFile.fullPath, "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean);
    let processedLines = lines.map((line) => redactSensitiveText(line));
    if (errorOnlyLogs) {
      processedLines = processedLines.filter((line) => /"level":"ERROR"/i.test(line));
    }
    if (!processedLines.length) continue;
    const finalContent = redactLogContentOrNull(`${processedLines.join("\n")}\n`, logFile.name);
    if (!finalContent) {
      omittedSensitiveLogs.push(logFile.name);
      diagLogger.warn("Diagnostic log omitted because it still contains sensitive data after redaction", {
        logFile: logFile.name
      });
      continue;
    }
    errorCount += processedLines.filter((line) => /"level":"ERROR"/i.test(line)).length;
    logEntries.push({
      name: `diagnostic-report/logs/${logFile.name}`,
      content: finalContent
    });
  }
  appInfo.recent_errors_count = errorCount;

  const entries = [];
  const readme = buildReadme(mode, errorOnlyLogs ? "error-only" : onlyRecentTwoDays ? "recent-2-days" : "all-logs");
  entries.push({ name: "diagnostic-report/README.txt", content: readme });

  const systemInfoText = JSON.stringify(systemInfo, null, 2);
  const appInfoText = redactSensitiveText(JSON.stringify(appInfo, null, 2));
  ensureNoLeakOrThrow(systemInfoText, "system-info.json");
  ensureNoLeakOrThrow(appInfoText, "app-info.json");

  entries.push({ name: "diagnostic-report/system-info.json", content: systemInfoText });
  entries.push({ name: "diagnostic-report/app-info.json", content: appInfoText });
  if (includeDatabaseSnapshot) {
    const dbSnapshotText = redactSensitiveText(JSON.stringify(dbSnapshot, null, 2));
    ensureNoLeakOrThrow(dbSnapshotText, "database-snapshot.json");
    entries.push({ name: "diagnostic-report/database-snapshot.json", content: dbSnapshotText });
  }
  entries.push({ name: "diagnostic-report/ffmpeg-status.txt", content: redactSensitiveText(getFfmpegStatus(runtimeState)) });
  if (omittedSensitiveLogs.length) {
    entries.push({
      name: "diagnostic-report/logs/OMITTED-SENSITIVE-LOGS.txt",
      content: [
        "Some log files were omitted because sensitive data remained after automatic redaction.",
        "Please contact technical support if these logs are required.",
        "",
        ...omittedSensitiveLogs
      ].join("\n")
    });
  }
  entries.push(...logEntries);

  return entries;
}

async function generateServerDiagnosticReport(runtimeState = {}, options = {}) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filePath = getSafeDiagnosticPath(timestamp, options);

  const plans = [
    { includeAllLogs: true, onlyRecentTwoDays: false, errorOnlyLogs: false, label: "all-logs" },
    { includeAllLogs: false, onlyRecentTwoDays: true, errorOnlyLogs: false, label: "recent-2-days" },
    { includeAllLogs: false, onlyRecentTwoDays: true, errorOnlyLogs: true, label: "recent-2-days-error-only" }
  ];

  let selectedPlan = plans[plans.length - 1];
  for (const plan of plans) {
    const entries = await buildReportEntries({
      runtimeState,
      ...plan,
      includeDatabaseSnapshot: options.forUpload !== true
    });
    await createZipFile(filePath, entries);
    const size = fs.statSync(filePath).size;
    diagLogger.info("Diagnostic zip generated", { plan: plan.label, size });
    selectedPlan = plan;
    if (size <= MAX_ZIP_SIZE_BYTES) break;
  }
  await validateZipOrThrow(filePath);
  const finalSize = fs.statSync(filePath).size;
  logger.info("Diagnostic report exported", {
    filePath,
    size: finalSize,
    plan: selectedPlan.label
  });
  return {
    filePath,
    size: finalSize,
    strategy: selectedPlan.label
  };
}

module.exports = {
  generateServerDiagnosticReport,
  redactSensitiveText,
  hasSensitiveLeak
};
