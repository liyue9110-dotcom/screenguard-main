const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const { app, BrowserWindow, dialog, shell } = require("electron");

const MAX_INSTALLER_SIZE = 1024 * 1024 * 1024;
const UPDATE_SIGNING_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAC6zCOSY/sMjAy98auv7eiuxlvwWgxPtkCXoLOvmDT7o=
-----END PUBLIC KEY-----`;

function versionParts(value) {
  const normalized = String(value || "0.0.0").trim().replace(/^v/i, "");
  const [core, prerelease = ""] = normalized.split("-", 2);
  return {
    numbers: core.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease
  };
}

function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  const length = Math.max(a.numbers.length, b.numbers.length, 3);
  for (let index = 0; index < length; index += 1) {
    const diff = (a.numbers[index] || 0) - (b.numbers[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease.localeCompare(b.prerelease, "en", { numeric: true });
}

function formatBytes(value) {
  const bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return "未知大小";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function resolveDownloadDirectory(appType, safeVersion) {
  let root = "";
  try { root = app.getPath("downloads"); } catch (_error) {}
  if (!root) root = app.getPath("temp");
  return path.join(root, "ScreenGuard-Updates", appType, safeVersion);
}

function createDownloadProgressWindow({ getMainWindow, displayName, version, totalBytes, targetPath }) {
  if (typeof BrowserWindow !== "function") {
    return { update() {}, setStatus() {}, close() {} };
  }

  const parent = safeWindow(getMainWindow);
  const progressWindow = new BrowserWindow({
    width: 590,
    height: 400,
    minWidth: 520,
    minHeight: 360,
    show: false,
    parent: parent || undefined,
    modal: !!parent,
    resizable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    autoHideMenuBar: true,
    title: "ScreenGuard 软件更新",
    backgroundColor: "#071827",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  const initialTotal = Number(totalBytes || 0);
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>ScreenGuard 软件更新</title>
<style>
  *{box-sizing:border-box}body{margin:0;overflow:hidden;background:#071827;color:#edf6ff;font-family:"Microsoft YaHei",Segoe UI,sans-serif}
  .wrap{padding:28px 30px}.brand{color:#43d5ff;font-size:13px;letter-spacing:.5px;margin-bottom:8px}
  h1{font-size:22px;margin:0 0 7px}.sub{color:#a9bfd3;font-size:14px;margin-bottom:24px}
  .row{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}.status{font-size:14px;color:#dcecff}.percent{font-size:24px;font-weight:700;color:#3de0a0}
  progress{width:100%;height:16px;border:0;border-radius:10px;overflow:hidden;background:#17324a}progress::-webkit-progress-bar{background:#17324a;border-radius:10px}progress::-webkit-progress-value{background:linear-gradient(90deg,#18aeea,#32d79a);border-radius:10px}
  .stats{margin-top:9px;color:#a9bfd3;font-size:13px}.location{margin-top:22px;border:1px solid #274861;background:#0b2234;border-radius:9px;padding:11px 13px}
  .location .label{font-size:12px;color:#78a0bc;margin-bottom:5px}.path{font-family:Consolas,"Microsoft YaHei",sans-serif;font-size:12px;color:#dcecff;overflow-wrap:anywhere;user-select:text}
  .hint{font-size:12px;color:#7897ad;margin-top:11px}
</style></head><body><div class="wrap">
  <div class="brand">SCREENGUARD UPDATE</div>
  <h1>正在下载 ${escapeHtml(displayName)} ${escapeHtml(version)}</h1>
  <div class="sub">下载完成后会进行签名和完整性校验，请保持网络连接。</div>
  <div class="row"><div id="status" class="status">正在连接更新服务器...</div><div id="percent" class="percent">0%</div></div>
  <progress id="bar" max="100" value="0"></progress>
  <div id="stats" class="stats">0 B / ${escapeHtml(formatBytes(initialTotal))}</div>
  <div class="location"><div class="label">安装包完成后保存到</div><div class="path">${escapeHtml(targetPath)}</div></div>
  <div class="hint">下载过程中也可在 Windows 任务栏查看总体进度。</div>
</div><script>
  window.sgUpdateProgress = function(state){
    var pct = Number(state.percent || 0);
    document.getElementById('bar').value = pct;
    document.getElementById('percent').textContent = Math.round(pct) + '%';
    document.getElementById('status').textContent = state.status || '正在下载更新包...';
    document.getElementById('stats').textContent = state.stats || '';
  };
</script></body></html>`;

  let ready = false;
  let closed = false;
  let latestState = null;
  const render = () => {
    if (!ready || closed || progressWindow.isDestroyed() || !latestState) return;
    progressWindow.webContents
      .executeJavaScript(`window.sgUpdateProgress(${JSON.stringify(latestState)})`)
      .catch(() => {});
  };
  progressWindow.once("ready-to-show", () => {
    ready = true;
    if (!progressWindow.isDestroyed()) progressWindow.show();
    render();
  });
  progressWindow.on("closed", () => { closed = true; });
  progressWindow.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`).catch(() => {});

  return {
    _window: progressWindow,
    update(received, total, speedBytesPerSec = 0) {
      const safeTotal = Number(total || initialTotal || 0);
      const safeReceived = Number(received || 0);
      const percent = safeTotal > 0
        ? Math.max(0, Math.min(100, (safeReceived / safeTotal) * 100))
        : 0;
      latestState = {
        percent,
        status: safeTotal > 0 ? "正在下载更新包..." : "正在下载更新包（大小未知）...",
        stats: `${formatBytes(safeReceived)} / ${formatBytes(safeTotal)}${speedBytesPerSec > 0 ? `　${formatBytes(speedBytesPerSec)}/s` : ""}`
      };
      render();
    },
    setStatus(status, received = initialTotal, total = initialTotal) {
      const safeTotal = Number(total || initialTotal || 0);
      const safeReceived = Number(received || 0);
      latestState = {
        percent: safeTotal > 0 ? Math.max(0, Math.min(100, (safeReceived / safeTotal) * 100)) : 100,
        status,
        stats: `${formatBytes(safeReceived)} / ${formatBytes(safeTotal)}`
      };
      render();
    },
    close() {
      closed = true;
      if (!progressWindow.isDestroyed()) progressWindow.destroy();
    }
  };
}

function releaseSignaturePayload(release) {
  return JSON.stringify({
    app: release.app,
    channel: release.channel,
    version: release.version,
    releaseNotes: release.releaseNotes || "",
    mandatory: release.mandatory === true,
    minVersion: release.minVersion || null,
    publishedAt: release.publishedAt,
    size: Number(release.size || 0),
    sha256: String(release.sha256 || "").toLowerCase(),
    fileName: release.fileName
  });
}

function verifyReleaseSignature(release) {
  const signature = String(release?.signature || "").trim();
  if (!signature) return false;
  try {
    return crypto.verify(
      null,
      Buffer.from(releaseSignaturePayload(release), "utf8"),
      UPDATE_SIGNING_PUBLIC_KEY,
      Buffer.from(signature, "base64")
    );
  } catch (_error) {
    return false;
  }
}

function safeWindow(getMainWindow) {
  const window = typeof getMainWindow === "function" ? getMainWindow() : null;
  return window && !window.isDestroyed() ? window : null;
}

function showMessage(getMainWindow, options) {
  const window = safeWindow(getMainWindow);
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}

function requestJson(urlValue, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlValue);
    } catch (_error) {
      reject(new Error("INVALID_UPDATE_URL"));
      return;
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      reject(new Error("UNSUPPORTED_UPDATE_PROTOCOL"));
      return;
    }
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.get(url, {
      timeout: timeoutMs,
      headers: { "User-Agent": `ScreenGuard-Updater/${app.getVersion()}` }
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          request.destroy(new Error("UPDATE_RESPONSE_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`UPDATE_HTTP_${response.statusCode}`));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (_error) {
          reject(new Error("INVALID_UPDATE_RESPONSE"));
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("UPDATE_CHECK_TIMEOUT")));
    request.on("error", reject);
  });
}

function downloadInstaller({ urlValue, targetPath, expectedSha256, expectedSize, onProgress, redirects = 0 }) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlValue);
    } catch (_error) {
      reject(new Error("INVALID_DOWNLOAD_URL"));
      return;
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      reject(new Error("UNSUPPORTED_DOWNLOAD_PROTOCOL"));
      return;
    }
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.get(url, {
      timeout: 30000,
      headers: { "User-Agent": `ScreenGuard-Updater/${app.getVersion()}` }
    }, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        if (redirects >= 3 || !response.headers.location) {
          reject(new Error("TOO_MANY_UPDATE_REDIRECTS"));
          return;
        }
        const redirectUrl = new URL(response.headers.location, url).toString();
        downloadInstaller({
          urlValue: redirectUrl,
          targetPath,
          expectedSha256,
          expectedSize,
          onProgress,
          redirects: redirects + 1
        }).then(resolve, reject);
        return;
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        response.resume();
        reject(new Error(`UPDATE_DOWNLOAD_HTTP_${response.statusCode}`));
        return;
      }

      const announcedSize = Number(response.headers["content-length"] || expectedSize || 0);
      if (announcedSize > MAX_INSTALLER_SIZE) {
        response.destroy(new Error("UPDATE_INSTALLER_TOO_LARGE"));
        return;
      }

      const hash = crypto.createHash("sha256");
      const output = fs.createWriteStream(targetPath, { flags: "w" });
      let received = 0;
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        output.destroy();
        try { fs.unlinkSync(targetPath); } catch (_cleanupError) {}
        reject(error);
      };

      response.on("data", (chunk) => {
        received += chunk.length;
        if (received > MAX_INSTALLER_SIZE) {
          response.destroy(new Error("UPDATE_INSTALLER_TOO_LARGE"));
          return;
        }
        hash.update(chunk);
        if (typeof onProgress === "function") {
          onProgress(received, announcedSize || Number(expectedSize || 0));
        }
      });
      response.on("error", fail);
      output.on("error", fail);
      output.on("finish", () => {
        if (settled) return;
        const digest = hash.digest("hex").toLowerCase();
        const expected = String(expectedSha256 || "").trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(expected) || digest !== expected) {
          fail(new Error("UPDATE_SHA256_MISMATCH"));
          return;
        }
        if (Number(expectedSize || 0) > 0 && received !== Number(expectedSize)) {
          fail(new Error("UPDATE_SIZE_MISMATCH"));
          return;
        }
        settled = true;
        resolve({ size: received, sha256: digest });
      });
      response.pipe(output);
    });
    request.on("timeout", () => request.destroy(new Error("UPDATE_DOWNLOAD_TIMEOUT")));
    request.on("error", reject);
  });
}

function createUpdateManager(options) {
  const {
    appType,
    displayName,
    getMainWindow,
    getUpdateConfig,
    prepareInstall,
    log = () => {}
  } = options || {};
  if (!["client", "server"].includes(appType)) throw new Error("INVALID_UPDATER_APP_TYPE");

  let checking = false;
  let installing = false;
  let startupTimer = null;
  let intervalTimer = null;

  function writeLog(event, details = {}) {
    try { log(event, details); } catch (_error) {}
  }

  async function resolveConfig() {
    const raw = (typeof getUpdateConfig === "function" ? await getUpdateConfig() : {}) || {};
    return {
      enabled: raw.enabled !== false,
      apiBase: String(raw.apiBase || "").trim().replace(/\/+$/, ""),
      channel: ["stable", "test"].includes(String(raw.channel || "stable").toLowerCase())
        ? String(raw.channel || "stable").toLowerCase()
        : "stable",
      checkOnStartup: raw.checkOnStartup !== false,
      startupDelayMs: Math.max(1000, Number(raw.startupDelayMs || 8000)),
      checkIntervalHours: Math.max(1, Number(raw.checkIntervalHours || 6))
    };
  }

  async function notifyError(error, manual) {
    writeLog("update_failed", { message: error?.message || String(error), manual: !!manual });
    if (!manual) return;
    await showMessage(getMainWindow, {
      type: "error",
      title: "检查更新失败",
      message: "暂时无法检查更新",
      detail: `${error?.message || error}\n\n请确认网络连接正常后重试。`,
      buttons: ["确定"]
    });
  }

  async function installRelease(release, config) {
    if (!verifyReleaseSignature(release)) {
      throw new Error("UPDATE_SIGNATURE_INVALID");
    }
    const currentVersion = app.getVersion();
    const mandatory = release.mandatory === true ||
      (!!release.minVersion && compareVersions(currentVersion, release.minVersion) < 0);
    const releaseNotes = String(release.releaseNotes || "暂无更新说明").trim();
    const firstChoice = await showMessage(getMainWindow, {
      type: "info",
      title: "ScreenGuard 软件更新",
      message: `发现 ${displayName} 新版本 ${release.version}`,
      detail: `当前版本：${currentVersion}\n更新大小：${formatBytes(release.size)}\n更新通道：${config.channel === "test" ? "测试版" : "正式版"}\n\n更新内容：\n${releaseNotes}${mandatory ? "\n\n此版本为必须更新版本。" : ""}`,
      buttons: mandatory ? ["立即更新", "退出程序"] : ["立即更新", "稍后提醒"],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (firstChoice.response !== 0) {
      writeLog("update_deferred", { version: release.version, mandatory });
      if (mandatory) app.quit();
      return { updateAvailable: true, action: mandatory ? "exit" : "deferred" };
    }

    const downloadUrl = new URL(release.downloadUrl, `${config.apiBase}/`).toString();
    const apiOrigin = new URL(config.apiBase).origin;
    if (new URL(downloadUrl).origin !== apiOrigin) {
      throw new Error("UPDATE_DOWNLOAD_ORIGIN_MISMATCH");
    }
    const safeVersion = String(release.version).replace(/[^0-9A-Za-z.-]/g, "_");
    const downloadDir = resolveDownloadDirectory(appType, safeVersion);
    fs.mkdirSync(downloadDir, { recursive: true });
    const finalPath = path.join(downloadDir, `ScreenGuard-${appType}-Setup-${safeVersion}.exe`);
    const temporaryPath = `${finalPath}.download`;
    try { fs.unlinkSync(temporaryPath); } catch (_error) {}

    const window = safeWindow(getMainWindow);
    writeLog("update_download_started", {
      version: release.version,
      url: downloadUrl,
      targetPath: finalPath
    });
    let lastProgress = -1;
    const progressUi = createDownloadProgressWindow({
      getMainWindow,
      displayName,
      version: release.version,
      totalBytes: release.size,
      targetPath: finalPath
    });
    const downloadStartedAt = Date.now();
    let lastUiUpdateAt = 0;
    let downloadedBytes = 0;
    let downloadTotal = Number(release.size || 0);
    try {
      await downloadInstaller({
        urlValue: downloadUrl,
        targetPath: temporaryPath,
        expectedSha256: release.sha256,
        expectedSize: release.size,
        onProgress(received, total) {
          downloadedBytes = received;
          downloadTotal = total || downloadTotal;
          const now = Date.now();
          const elapsedSeconds = Math.max(0.1, (now - downloadStartedAt) / 1000);
          const speed = received / elapsedSeconds;
          if (now - lastUiUpdateAt >= 120 || (downloadTotal > 0 && received >= downloadTotal)) {
            lastUiUpdateAt = now;
            progressUi.update(received, downloadTotal, speed);
          }
          if (!window || window.isDestroyed() || !downloadTotal) return;
          const progress = Math.max(0, Math.min(1, received / downloadTotal));
          if (progress - lastProgress >= 0.01 || progress === 1) {
            lastProgress = progress;
            window.setProgressBar(progress);
          }
        }
      });
      progressUi.setStatus("下载完成，完整性校验已通过", downloadedBytes, downloadTotal);
      await new Promise((resolve) => setTimeout(resolve, 450));
    } finally {
      progressUi.close();
      if (window && !window.isDestroyed()) window.setProgressBar(-1);
    }
    try { fs.unlinkSync(finalPath); } catch (_error) {}
    fs.renameSync(temporaryPath, finalPath);
    writeLog("update_download_verified", { version: release.version, filePath: finalPath });

    const installChoice = await showMessage(getMainWindow, {
      type: "info",
      title: "更新包已准备好",
      message: `${displayName} ${release.version} 已下载并通过完整性校验`,
      detail: `${appType === "server"
        ? "点击“安装更新”后将停止当前推流并退出服务端，然后打开安装程序。安装完成后请勾选运行 ScreenGuard。"
        : "点击“安装更新”后将退出客户端并打开安装程序。安装完成后请勾选运行 ScreenGuard。"}\n\n安装包位置：\n${finalPath}`,
      buttons: mandatory
        ? ["安装更新", "打开所在文件夹", "退出程序"]
        : ["安装更新", "打开所在文件夹", "稍后安装"],
      defaultId: 0,
      cancelId: 2,
      noLink: true
    });
    if (installChoice.response === 1) {
      shell.showItemInFolder(finalPath);
      writeLog("update_download_folder_opened", { version: release.version, filePath: finalPath });
      return { updateAvailable: true, action: "downloaded", installerPath: finalPath };
    }
    if (installChoice.response !== 0) {
      writeLog("update_install_deferred", { version: release.version, mandatory });
      if (mandatory) app.quit();
      return {
        updateAvailable: true,
        action: mandatory ? "exit" : "downloaded",
        installerPath: finalPath
      };
    }

    if (typeof prepareInstall === "function") {
      const prepared = await prepareInstall({ release, installerPath: finalPath });
      if (prepared === false) return { updateAvailable: true, action: "install_cancelled" };
    }
    const openError = await shell.openPath(finalPath);
    if (openError) throw new Error(`UPDATE_INSTALLER_OPEN_FAILED: ${openError}`);
    installing = true;
    writeLog("update_installer_opened", { version: release.version, filePath: finalPath });
    setTimeout(() => app.quit(), 500);
    return { updateAvailable: true, action: "installing" };
  }

  async function check({ manual = false } = {}) {
    if (checking || installing) return { skipped: true, reason: checking ? "checking" : "installing" };
    checking = true;
    try {
      const config = await resolveConfig();
      if (!config.enabled) {
        if (manual) {
          await showMessage(getMainWindow, {
            type: "info",
            title: "软件更新",
            message: "自动更新功能当前已关闭",
            buttons: ["确定"]
          });
        }
        return { skipped: true, reason: "disabled" };
      }
      if (!config.apiBase) throw new Error("UPDATE_API_NOT_CONFIGURED");
      if (!app.isPackaged && process.env.SG_ENABLE_DEV_UPDATER !== "1") {
        if (manual) {
          await showMessage(getMainWindow, {
            type: "info",
            title: "软件更新",
            message: "开发运行模式不会安装更新",
            detail: `当前开发版本：${app.getVersion()}\n打包安装后的程序会自动检查更新。`,
            buttons: ["确定"]
          });
        }
        return { skipped: true, reason: "development" };
      }

      const query = new URLSearchParams({
        app: appType,
        channel: config.channel,
        currentVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch
      });
      const url = `${config.apiBase}/api/updates/check?${query}`;
      writeLog("update_check_started", { manual, url, version: app.getVersion() });
      const result = await requestJson(url);
      const release = result?.release;
      const updateAvailable = result?.updateAvailable === true && release &&
        compareVersions(release.version, app.getVersion()) > 0;
      writeLog("update_check_finished", {
        manual,
        updateAvailable,
        currentVersion: app.getVersion(),
        latestVersion: result?.latestVersion || null
      });
      if (!updateAvailable) {
        if (manual) {
          await showMessage(getMainWindow, {
            type: "info",
            title: "软件更新",
            message: "当前已是最新版本",
            detail: `${displayName} ${app.getVersion()}（${config.channel === "test" ? "测试通道" : "正式通道"}）`,
            buttons: ["确定"]
          });
        }
        return { updateAvailable: false };
      }
      try {
        return await installRelease(release, config);
      } catch (error) {
        await notifyError(error, true);
        return { ok: false, error: error?.message || String(error) };
      }
    } catch (error) {
      const window = safeWindow(getMainWindow);
      if (window && !window.isDestroyed()) window.setProgressBar(-1);
      await notifyError(error, manual || installing);
      return { ok: false, error: error?.message || String(error) };
    } finally {
      checking = false;
    }
  }

  async function start() {
    const config = await resolveConfig().catch(() => null);
    if (!config?.enabled || !config.checkOnStartup) return;
    if (!app.isPackaged && process.env.SG_ENABLE_DEV_UPDATER !== "1") return;
    startupTimer = setTimeout(() => check({ manual: false }), config.startupDelayMs);
    intervalTimer = setInterval(
      () => check({ manual: false }),
      config.checkIntervalHours * 60 * 60 * 1000
    );
    if (typeof startupTimer.unref === "function") startupTimer.unref();
    if (typeof intervalTimer.unref === "function") intervalTimer.unref();
  }

  function stop() {
    if (startupTimer) clearTimeout(startupTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    startupTimer = null;
    intervalTimer = null;
  }

  return { start, stop, check, isInstalling: () => installing };
}

module.exports = {
  createUpdateManager,
  compareVersions,
  __test: {
    createDownloadProgressWindow,
    resolveDownloadDirectory
  }
};
