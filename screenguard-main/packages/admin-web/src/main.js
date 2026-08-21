import logoUrl from "../assets/yunzhi-logo.png";

const browserApiBase = /^https?:$/.test(window.location.protocol)
  ? window.location.origin
  : "http://127.0.0.1:3000";

const state = {
  apiBase: sessionStorage.getItem("sg.adminApiBase") || browserApiBase,
  adminKey: sessionStorage.getItem("sg.adminKey") || "",
  tab: "dashboard",
  showRevokedLicenses: false
};

function isoDate(date = new Date()) {
  return new Date(date).toISOString().slice(0, 10);
}

function plusDays(dateISO, days) {
  const base = new Date(`${dateISO}T00:00:00`);
  return isoDate(new Date(base.getTime() + days * 24 * 60 * 60 * 1000));
}

const app = document.getElementById("app");

function html(strings, ...values) {
  return strings.reduce((acc, part, idx) => acc + part + (values[idx] ?? ""), "");
}

function renderShell() {
  app.innerHTML = html`
    <style>
      :root {
        --bg: #f5f8fd;
        --card: #ffffff;
        --line: #dbe5f2;
        --text: #0f172a;
        --muted: #64748b;
        --ok: #10b981;
        --warn: #f59e0b;
        --danger: #ef4444;
      }
      * { box-sizing: border-box; }
      body { margin: 0; }
      .wrap {
        font-family: "PingFang SC", "Microsoft YaHei", sans-serif;
        min-height: 100vh;
        background: linear-gradient(180deg, #eef4fb 0%, var(--bg) 220px);
        color: var(--text);
        padding: 22px;
      }
      .head {
        display: flex;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        align-items: center;
      }
      .head h1 { margin: 0; font-size: 28px; }
      .brand {
        display: flex;
        align-items: center;
        gap: 12px;
      }
      .brand-logo {
        width: 118px;
        height: 54px;
        object-fit: contain;
        background: #fff;
        border: 1px solid var(--line);
        border-radius: 8px;
        padding: 4px;
      }
      .hint { margin-top: 4px; color: var(--muted); font-size: 13px; }
      .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 12px; }
      input, select {
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 8px 10px;
        min-width: 160px;
        background: #fff;
      }
      button {
        border: 1px solid #c5d5ea;
        background: #fff;
        border-radius: 10px;
        padding: 8px 12px;
        cursor: pointer;
      }
      button.primary { background: #0f5fa8; border-color: #0f5fa8; color: #fff; }
      button.warn { background: #fff7ed; border-color: #f59e0b; color: #92400e; }
      button.danger { background: #fef2f2; border-color: #ef4444; color: #991b1b; }
      .tabs { margin-top: 14px; display: flex; gap: 8px; flex-wrap: wrap; }
      .tab {
        border: 1px solid #c8d9ef;
        background: #ffffff;
        border-radius: 999px;
        padding: 7px 12px;
        font-size: 13px;
      }
      .tab.active { background: #0f5fa8; border-color: #0f5fa8; color: #fff; }
      .card {
        margin-top: 14px;
        border: 1px solid var(--line);
        border-radius: 14px;
        background: var(--card);
        padding: 14px;
      }
      .kpis {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
        gap: 10px;
      }
      .kpi {
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 10px;
      }
      .kpi .label { font-size: 12px; color: var(--muted); }
      .kpi .val { margin-top: 4px; font-size: 24px; font-weight: 700; }
      table { width: 100%; border-collapse: collapse; font-size: 13px; }
      th, td { border-bottom: 1px solid var(--line); padding: 8px; text-align: left; vertical-align: top; }
      th { color: var(--muted); font-weight: 600; font-size: 12px; }
      .tone-ok { color: var(--ok); }
      .tone-warn { color: var(--warn); }
      .tone-danger { color: var(--danger); }
      .muted-row { opacity: 0.58; background: #f8fafc; }
      .toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        margin-top: 14px;
      }
      .pill-note {
        display: inline-flex;
        align-items: center;
        border: 1px solid var(--line);
        border-radius: 999px;
        background: #f8fbff;
        color: var(--muted);
        padding: 6px 10px;
        font-size: 12px;
      }
      .empty { color: var(--muted); font-size: 13px; }
      .log { max-height: 360px; overflow: auto; font-size: 12px; color: #334155; white-space: pre-wrap; }
    </style>
    <div class="wrap">
      <div class="head">
        <div class="brand">
          <img class="brand-logo" src="${logoUrl}" alt="云智电子科技有限公司" />
          <div>
            <h1>ScreenGuard 后台管理（V2）</h1>
            <div class="hint">KPI / License / 软件更新 / 安全告警 / 操作日志</div>
          </div>
        </div>
      </div>

      <div class="row">
        <label>API地址</label>
        <input id="apiBase" value="${state.apiBase}" />
        <label>Admin Key</label>
        <input id="adminKey" type="password" value="${state.adminKey}" placeholder="请输入 Admin Key" />
        <button id="saveCfgBtn" class="primary">应用配置</button>
        <button id="reloadBtn">刷新数据</button>
      </div>

      <div id="tabs" class="tabs"></div>
      <div id="content" class="card">加载中...</div>
    </div>
  `;
}

async function api(path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("x-admin-key", state.adminKey);
  headers.set("Content-Type", "application/json");
  const res = await fetch(new URL(path, state.apiBase), { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || JSON.stringify(data));
  return data;
}

function renderTabs() {
  const tabs = [
    ["dashboard", "仪表盘"],
    ["licenses", "客户与License"],
    ["policy", "条款配置"],
    ["updates", "软件更新"],
    ["diagnostics", "诊断报告"],
    ["alerts", "安全告警"],
    ["logs", "操作日志"]
  ];
  const wrap = document.getElementById("tabs");
  wrap.innerHTML = tabs
    .map(([id, label]) => `<button class="tab ${state.tab === id ? "active" : ""}" data-tab="${id}">${label}</button>`)
    .join("");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatFileSize(value) {
  const bytes = Number(value || 0);
  if (!bytes) return "-";
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function renderUpdates() {
  const content = document.getElementById("content");
  try {
    const data = await api("/api/updates/admin");
    const releases = Array.isArray(data.releases) ? data.releases : [];
    content.innerHTML = `
      <div>
        <strong>软件更新发布中心</strong>
        <div class="hint">上传完整的 Windows 安装包（EXE）。程序会在启动时检查版本，下载后核对 SHA-256，再由用户确认安装。</div>
      </div>
      <div class="row" style="align-items:flex-start;">
        <select id="updateApp">
          <option value="client">客户端</option>
          <option value="server">服务端</option>
        </select>
        <select id="updateChannel">
          <option value="stable">正式版 stable</option>
          <option value="test">测试版 test</option>
        </select>
        <input id="updateVersion" placeholder="版本号，例如 2.1.1" />
        <input id="updateMinVersion" placeholder="最低版本（可空）" />
        <label class="pill-note"><input id="updateMandatory" type="checkbox" style="min-width:auto;" /> 必须更新</label>
      </div>
      <div class="row">
        <textarea id="updateNotes" placeholder="本次更新内容" style="width:100%;min-height:100px;border:1px solid var(--line);border-radius:10px;padding:10px;"></textarea>
      </div>
      <div class="row">
        <input id="updateInstaller" type="file" accept=".exe,application/vnd.microsoft.portable-executable" />
        <button id="publishUpdateBtn" class="primary">上传并发布</button>
        <span id="publishUpdateStatus" class="hint"></span>
      </div>
      <div class="hint">建议先发布到 test 通道，在测试电脑验证后，再把同一版本安装包发布到 stable 通道。</div>

      <table style="margin-top:16px;">
        <thead>
          <tr><th>程序</th><th>通道</th><th>版本</th><th>大小</th><th>SHA-256</th><th>发布时间</th><th>策略</th><th>操作</th></tr>
        </thead>
        <tbody>
          ${releases.length ? releases.map((release) => `
            <tr>
              <td>${release.app === "client" ? "客户端" : "服务端"}</td>
              <td>${escapeHtml(release.channel)}</td>
              <td>${escapeHtml(release.version)}</td>
              <td>${formatFileSize(release.size)}</td>
              <td title="${escapeHtml(release.sha256)}"><code>${escapeHtml(String(release.sha256 || "").slice(0, 12))}...</code></td>
              <td>${release.publishedAt ? new Date(release.publishedAt).toLocaleString() : "-"}</td>
              <td>${release.mandatory ? '<span class="tone-danger">必须更新</span>' : "可稍后更新"}</td>
              <td><button class="danger" data-unpublish-app="${escapeHtml(release.app)}" data-unpublish-channel="${escapeHtml(release.channel)}">撤下版本</button></td>
            </tr>
          `).join("") : '<tr><td colspan="8" class="empty">尚未发布更新。当前 2.1.0 安装包是首次接入自动升级功能的过渡版本。</td></tr>'}
        </tbody>
      </table>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${escapeHtml(error.message)}</div>`;
  }
}

async function renderDiagnostics() {
  const content = document.getElementById("content");
  try {
    const data = await api("/api/diagnostics/admin");
    const reports = Array.isArray(data.reports) ? data.reports : [];
    content.innerHTML = `
      <div>
        <strong>服务端诊断报告</strong>
        <div class="hint">客户在服务端点击“上传诊断日志”后，报告会出现在这里。上传包已脱敏并加密传输、加密保存，${Number(data.retentionDays || 7)} 天后自动删除。</div>
      </div>
      <table style="margin-top:16px;">
        <thead>
          <tr><th>报告编号</th><th>上传时间</th><th>服务端版本</th><th>日志范围</th><th>大小</th><th>设备标识</th><th>到期时间</th><th>操作</th></tr>
        </thead>
        <tbody>
          ${reports.length ? reports.map((report) => `
            <tr>
              <td><code>${escapeHtml(report.id)}</code></td>
              <td>${report.uploadedAt ? new Date(report.uploadedAt).toLocaleString() : "-"}</td>
              <td>${escapeHtml(report.appVersion || "-")}</td>
              <td>${escapeHtml(report.strategy || "-")}</td>
              <td>${formatFileSize(report.zipSize)}</td>
              <td><code>${escapeHtml(report.sourceHostHash || "-")}</code></td>
              <td>${report.expiresAt ? new Date(report.expiresAt).toLocaleString() : "-"}</td>
              <td>
                <div class="row">
                  <button class="primary" data-download-diagnostic="${escapeHtml(report.id)}">下载 ZIP</button>
                  <button class="danger" data-delete-diagnostic="${escapeHtml(report.id)}">删除</button>
                </div>
              </td>
            </tr>
          `).join("") : '<tr><td colspan="8" class="empty">暂无诊断报告。请让客户在服务端点击“上传诊断日志”。</td></tr>'}
        </tbody>
      </table>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${escapeHtml(error.message)}</div>`;
  }
}

async function downloadDiagnosticReport(id, button) {
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "正在解密下载...";
  try {
    const res = await fetch(new URL(`/api/diagnostics/admin/${encodeURIComponent(id)}/download`, state.apiBase), {
      headers: { "x-admin-key": state.adminKey }
    });
    if (!res.ok) {
      const result = await res.json().catch(() => ({}));
      throw new Error(result.message || `HTTP ${res.status}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `ScreenGuard-${id}.zip`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

async function renderDashboard() {
  const content = document.getElementById("content");
  try {
    const data = await api("/api/monitor/overview");
    const kpis = [
      ["服务端实例", "1"],
      ["客户端在线", data.client.online ? "1" : "0"],
      ["观看权占用", data.stream.viewer_lock?.occupied ? "是" : "否"],
      ["今日观看(分钟)", String(Math.floor((data.watch.duration_sec || 0) / 60))],
      ["未处理告警", String((data.alerts || []).filter((a) => !a.handled).length)],
      ["今日通话", String(data.voice?.today_calls || 0)]
    ];

    content.innerHTML = `
      <div class="kpis">
        ${kpis
          .map(
            ([label, val]) => `
          <div class="kpi">
            <div class="label">${label}</div>
            <div class="val">${val}</div>
          </div>
        `
          )
          .join("")}
      </div>
      <div class="card" style="margin-top:12px;">
        <div><strong>当前实例</strong></div>
        <div class="hint">服务端IP: ${data.client.ip || "-"} | 客户: ${data.client.customer?.name || "-"}</div>
        <div class="hint">推流状态: ${data.stream.status} | viewer: ${data.stream.viewer_count}</div>
        <div class="hint">
          观看权: ${data.stream.viewer_lock?.occupied ? "已占用" : "空闲"}
          | 视频连接: ${data.stream.viewer_lock?.connected ? "已连接" : "未连接/重连中"}
          ${data.stream.viewer_lock?.expires_at ? `| 最晚自动释放: ${new Date(data.stream.viewer_lock.expires_at).toLocaleTimeString()}` : ""}
        </div>
        ${data.stream.viewer_lock?.occupied
          ? `<div class="row"><button id="forceReleaseViewerBtn" class="danger">强制释放观看权</button></div>`
          : ""}
      </div>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${error.message}</div>`;
  }
}

async function renderLicenses() {
  const content = document.getElementById("content");
  try {
    const [customers, licenses] = await Promise.all([api("/api/customers"), api("/api/licenses")]);
    const activeLicenses = licenses.filter((l) => l.status !== "revoked");
    const revokedCount = licenses.length - activeLicenses.length;
    const visibleLicenses = state.showRevokedLicenses ? licenses : activeLicenses;
    const today = isoDate();
    const nextMonth = plusDays(today, 30);
    const customerOptions = customers.length
      ? customers
      .map((c) => `<option value="${c.id}">${c.name} (${c.company || "-"})</option>`)
      .join("")
      : `<option value="">请先创建客户</option>`;

    content.innerHTML = `
      <div class="row">
        <input id="newCustomerName" placeholder="客户名称（必填）" />
        <input id="newCustomerContact" placeholder="联系人" />
        <input id="newCustomerCompany" placeholder="公司名称" />
        <button id="createCustomerBtn" class="primary">新建客户</button>
      </div>
      <table style="margin-top:10px;">
        <thead>
          <tr><th>ID</th><th>客户名</th><th>联系人</th><th>公司</th><th>状态</th><th>操作</th></tr>
        </thead>
        <tbody>
          ${
            customers.length
              ? customers
                  .map(
                    (c) => `
                <tr>
                  <td>${c.id}</td>
                  <td>${c.name || "-"}</td>
                  <td>${c.contact || "-"}</td>
                  <td>${c.company || "-"}</td>
                  <td>${c.status || "-"}</td>
                  <td><button data-edit-customer="${c.id}">编辑</button></td>
                </tr>
              `
                  )
                  .join("")
              : `<tr><td colspan="6" class="empty">暂无客户</td></tr>`
          }
        </tbody>
      </table>

      <div class="toolbar">
        <div>
          <strong>License列表</strong>
          <div class="hint">
            默认隐藏已吊销License，数据仍保留用于审计追溯。
            当前显示 ${visibleLicenses.length} 条，已归档 ${revokedCount} 条。
          </div>
        </div>
        <button id="toggleRevokedLicensesBtn" class="${state.showRevokedLicenses ? "warn" : ""}">
          ${state.showRevokedLicenses ? "隐藏已归档License" : `查看已归档License${revokedCount ? ` (${revokedCount})` : ""}`}
        </button>
      </div>
      <div class="row">
        <select id="newCustomerId" ${customers.length ? "" : "disabled"}>${customerOptions}</select>
        <select id="newLicenseType">
          <option value="monthly">monthly</option>
          <option value="quarterly">quarterly</option>
          <option value="yearly">yearly</option>
        </select>
        <input id="newAllowedIp" placeholder="允许客户端IP(可空)" />
        <input id="newStartDate" type="date" value="${today}" />
        <input id="newEndDate" type="date" value="${nextMonth}" />
        <button id="createLicenseBtn" class="primary" ${customers.length ? "" : "disabled"}>新建License</button>
      </div>
      <table style="margin-top:10px;">
        <thead>
          <tr>
            <th>ID</th><th>客户</th><th>Key</th><th>类型</th><th>有效期</th><th>状态</th><th>设备</th><th>允许IP</th><th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${
            visibleLicenses.length
              ? visibleLicenses
                  .map(
                    (l) => `
                <tr class="${l.status === "revoked" ? "muted-row" : ""}">
                  <td>${l.id}</td>
                  <td>${l.Customer?.name || "-"}</td>
                  <td>${l.license_key}</td>
                  <td>${l.license_type}</td>
                  <td>${l.start_date} ~ ${l.end_date}</td>
                  <td>
                    ${l.status}
                    ${l.status === "revoked" ? `<span class="pill-note">已归档</span>` : ""}
                  </td>
                  <td>${l.device_id || "-"}</td>
                  <td>${l.allowed_ip || "-"}</td>
                  <td>
                    <div class="row">
                      <button data-renew="${l.id}" class="warn">续期(月)</button>
                      <button data-set-ip="${l.id}" data-current-ip="${l.allowed_ip || ""}">设置IP</button>
                      <button data-reset-device="${l.id}">清空设备</button>
                      ${
                        l.status === "revoked"
                          ? `<button disabled>已归档</button>`
                          : `<button data-revoke="${l.id}" class="danger">吊销归档</button>`
                      }
                    </div>
                  </td>
                </tr>
              `
                  )
                  .join("")
              : `<tr><td colspan="9" class="empty">${state.showRevokedLicenses ? "暂无数据" : "暂无可用License，已吊销License默认隐藏"}</td></tr>`
          }
        </tbody>
      </table>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${error.message}</div>`;
  }
}

async function renderAlerts() {
  const content = document.getElementById("content");
  try {
    const alerts = await api("/api/security/alerts");
    content.innerHTML = `
      <table>
        <thead>
          <tr><th>ID</th><th>时间</th><th>类型</th><th>详情</th><th>处理</th></tr>
        </thead>
        <tbody>
          ${
            alerts.length
              ? alerts
                  .map(
                    (a) => `
                <tr>
                  <td>${a.id}</td>
                  <td>${new Date(a.alert_time).toLocaleString()}</td>
                  <td>${a.alert_type}</td>
                  <td>${a.details || "-"}</td>
                  <td>
                    ${
                      a.handled
                        ? `<span class="tone-ok">已处理</span>`
                        : `<button data-handle-alert="${a.id}" class="primary">标记已处理</button>`
                    }
                  </td>
                </tr>
              `
                  )
                  .join("")
              : `<tr><td colspan="5" class="empty">暂无告警</td></tr>`
          }
        </tbody>
      </table>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${error.message}</div>`;
  }
}

async function renderPolicy() {
  const content = document.getElementById("content");
  try {
    const data = await api("/api/nda-policy/admin");
    content.innerHTML = `
      <div class="row">
        <input id="policyTitle" placeholder="条款标题" value="${data.title || ""}" style="min-width:320px;" />
      </div>
      <div class="row">
        <textarea id="policyText" style="width:100%;min-height:220px;border:1px solid var(--line);border-radius:10px;padding:10px;">${data.text || ""}</textarea>
      </div>
      <div class="row">
        <input id="policyDocument" type="file" accept="application/pdf,.pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document" />
        <button id="uploadPolicyBtn" class="primary">上传并更新条款</button>
        ${
          data.document_url
            ? `<a href="${new URL(data.document_url, state.apiBase)}" target="_blank" rel="noreferrer">查看当前条款文件（${data.document_type || "file"}）</a>`
            : `<span class="empty">暂无条款文件</span>`
        }
      </div>
      <div class="hint">版本: ${data.version || 1} | 更新时间: ${data.updated_at ? new Date(data.updated_at).toLocaleString() : "-"}</div>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${error.message}</div>`;
  }
}

async function renderLogs() {
  const content = document.getElementById("content");
  try {
    const [sessions, monitor] = await Promise.all([api("/api/sessions"), api("/api/monitor/overview")]);
    content.innerHTML = `
      <div class="hint">会话总数: ${sessions.length} | 今日通话: ${monitor.voice?.today_calls || 0}</div>
      <div class="log" style="margin-top:10px;">
${sessions
  .map((s) => {
    return `[${new Date(s.login_time).toLocaleString()}] session=${s.id} license=${s.license_id} ` +
      `ip=${s.ip_address || "-"} logout=${s.logout_time ? new Date(s.logout_time).toLocaleString() : "online"} ` +
      `duration=${s.total_duration || 0}s nda=${s.nda_signed ? "yes" : "no"}`;
  })
  .join("\n")}
      </div>
    `;
  } catch (error) {
    content.innerHTML = `<div class="tone-danger">加载失败: ${error.message}</div>`;
  }
}

async function renderCurrentTab() {
  if (!state.adminKey) {
    document.getElementById("content").innerHTML =
      '<div class="tone-warn">请输入 Admin Key，然后点击“应用配置”加载后台数据。</div>';
    return;
  }
  if (state.tab === "dashboard") return renderDashboard();
  if (state.tab === "licenses") return renderLicenses();
  if (state.tab === "policy") return renderPolicy();
  if (state.tab === "updates") return renderUpdates();
  if (state.tab === "diagnostics") return renderDiagnostics();
  if (state.tab === "alerts") return renderAlerts();
  return renderLogs();
}

function bindEvents() {
  document.getElementById("saveCfgBtn").addEventListener("click", () => {
    state.apiBase = document.getElementById("apiBase").value.trim().replace(/\/+$/, "");
    state.adminKey = document.getElementById("adminKey").value.trim();
    sessionStorage.setItem("sg.adminApiBase", state.apiBase);
    sessionStorage.setItem("sg.adminKey", state.adminKey);
    renderCurrentTab();
  });

  document.getElementById("reloadBtn").addEventListener("click", () => renderCurrentTab());

  document.getElementById("tabs").addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-tab]");
    if (!btn) return;
    state.tab = btn.getAttribute("data-tab");
    renderTabs();
    renderCurrentTab();
  });

  document.getElementById("content").addEventListener("click", async (event) => {
    const downloadDiagnosticBtn = event.target.closest("button[data-download-diagnostic]");
    if (downloadDiagnosticBtn) {
      try {
        await downloadDiagnosticReport(downloadDiagnosticBtn.getAttribute("data-download-diagnostic"), downloadDiagnosticBtn);
      } catch (error) {
        alert(`下载失败：${error.message}`);
      }
      return;
    }

    const deleteDiagnosticBtn = event.target.closest("button[data-delete-diagnostic]");
    if (deleteDiagnosticBtn) {
      const id = deleteDiagnosticBtn.getAttribute("data-delete-diagnostic");
      if (!window.confirm(`确认删除诊断报告 ${id}？删除后无法恢复。`)) return;
      await api(`/api/diagnostics/admin/${encodeURIComponent(id)}`, { method: "DELETE" });
      renderCurrentTab();
      return;
    }

    if (event.target.id === "publishUpdateBtn") {
      const appName = document.getElementById("updateApp").value;
      const channel = document.getElementById("updateChannel").value;
      const version = document.getElementById("updateVersion").value.trim();
      const minVersion = document.getElementById("updateMinVersion").value.trim();
      const releaseNotes = document.getElementById("updateNotes").value.trim();
      const mandatory = document.getElementById("updateMandatory").checked;
      const installer = document.getElementById("updateInstaller").files?.[0];
      if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
        alert("请输入正确的版本号，例如 2.1.1");
        return;
      }
      if (!installer || !installer.name.toLowerCase().endsWith(".exe")) {
        alert("请选择对应程序的 EXE 安装包");
        return;
      }
      const button = event.target;
      const status = document.getElementById("publishUpdateStatus");
      button.disabled = true;
      status.textContent = `正在上传 ${installer.name}，请勿关闭页面...`;
      try {
        const form = new FormData();
        form.append("app", appName);
        form.append("channel", channel);
        form.append("version", version);
        form.append("minVersion", minVersion);
        form.append("releaseNotes", releaseNotes);
        form.append("mandatory", mandatory ? "true" : "false");
        form.append("installer", installer);
        const res = await fetch(new URL("/api/updates/admin/publish", state.apiBase), {
          method: "POST",
          headers: { "x-admin-key": state.adminKey },
          body: form
        });
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.message || result.detail || `HTTP ${res.status}`);
        alert(`${appName === "client" ? "客户端" : "服务端"} ${version} 发布成功`);
        renderCurrentTab();
      } catch (error) {
        status.textContent = `发布失败：${error.message}`;
        status.className = "tone-danger";
      } finally {
        button.disabled = false;
      }
      return;
    }

    const unpublishBtn = event.target.closest("button[data-unpublish-app]");
    if (unpublishBtn) {
      const appName = unpublishBtn.getAttribute("data-unpublish-app");
      const channel = unpublishBtn.getAttribute("data-unpublish-channel");
      if (!window.confirm(`确认撤下 ${appName} 的 ${channel} 更新？已安装的程序不受影响。`)) return;
      await api(`/api/updates/admin/${encodeURIComponent(appName)}/${encodeURIComponent(channel)}`, {
        method: "DELETE"
      });
      renderCurrentTab();
      return;
    }

    const renewBtn = event.target.closest("button[data-renew]");
    if (renewBtn) {
      await api(`/api/licenses/${renewBtn.getAttribute("data-renew")}/renew`, {
        method: "POST",
        body: JSON.stringify({ type: "monthly" })
      });
      renderCurrentTab();
      return;
    }

    const revokeBtn = event.target.closest("button[data-revoke]");
    if (revokeBtn) {
      if (!window.confirm("确认吊销并归档这个License？吊销后客户端将不能继续使用，但后台会保留记录。")) return;
      await api(`/api/licenses/${revokeBtn.getAttribute("data-revoke")}/revoke`, {
        method: "POST",
        body: JSON.stringify({})
      });
      renderCurrentTab();
      return;
    }

    const resetBtn = event.target.closest("button[data-reset-device]");
    if (resetBtn) {
      await api(`/api/licenses/${resetBtn.getAttribute("data-reset-device")}/reset-device`, {
        method: "POST",
        body: JSON.stringify({})
      });
      renderCurrentTab();
      return;
    }

    const setIpBtn = event.target.closest("button[data-set-ip]");
    if (setIpBtn) {
      const id = Number(setIpBtn.getAttribute("data-set-ip"));
      const currentIp = setIpBtn.getAttribute("data-current-ip") || "";
      const allowedIp = window.prompt("允许客户端IP（留空=不限制）", currentIp);
      if (allowedIp === null) return;
      await api(`/api/licenses/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ allowed_ip: allowedIp.trim() || null })
      });
      renderCurrentTab();
      return;
    }

    const handleBtn = event.target.closest("button[data-handle-alert]");
    if (handleBtn) {
      await api(`/api/security/alerts/${handleBtn.getAttribute("data-handle-alert")}`, {
        method: "PATCH",
        body: JSON.stringify({ handled: true, handled_note: "后台已处理" })
      });
      renderCurrentTab();
      return;
    }

    if (event.target.id === "forceReleaseViewerBtn") {
      if (!window.confirm("确定强制释放当前终端的观看权吗？当前视频连接会立即断开。")) return;
      await api("/api/stream/viewer-lock/force-release", {
        method: "POST",
        body: JSON.stringify({})
      });
      await renderCurrentTab();
      return;
    }

    if (event.target.id === "createCustomerBtn") {
      const name = document.getElementById("newCustomerName")?.value?.trim();
      const contact = document.getElementById("newCustomerContact")?.value?.trim();
      const company = document.getElementById("newCustomerCompany")?.value?.trim();
      if (!name) {
        alert("客户名称必填");
        return;
      }
      await api("/api/customers", {
        method: "POST",
        body: JSON.stringify({ name, contact: contact || null, company: company || null, status: "active" })
      });
      renderCurrentTab();
      return;
    }

    const editCustomerBtn = event.target.closest("button[data-edit-customer]");
    if (editCustomerBtn) {
      const id = Number(editCustomerBtn.getAttribute("data-edit-customer"));
      const name = window.prompt("客户名称", "")?.trim();
      if (!name) return;
      const contact = window.prompt("联系人（可空）", "")?.trim();
      const company = window.prompt("公司（可空）", "")?.trim();
      const status = window.prompt("状态（active/suspended）", "active")?.trim() || "active";
      await api(`/api/customers/${id}`, {
        method: "PUT",
        body: JSON.stringify({ name, contact: contact || null, company: company || null, status })
      });
      renderCurrentTab();
      return;
    }

    if (event.target.id === "toggleRevokedLicensesBtn") {
      state.showRevokedLicenses = !state.showRevokedLicenses;
      renderCurrentTab();
      return;
    }

    if (event.target.id === "createLicenseBtn") {
      const customerId = document.getElementById("newCustomerId").value;
      const licenseType = document.getElementById("newLicenseType").value;
      const allowedIp = document.getElementById("newAllowedIp").value.trim();
      const startDate = document.getElementById("newStartDate").value || isoDate();
      const defaultDays = licenseType === "yearly" ? 365 : licenseType === "quarterly" ? 90 : 30;
      const endDate = document.getElementById("newEndDate").value || plusDays(startDate, defaultDays);
      await api("/api/licenses", {
        method: "POST",
        body: JSON.stringify({
          customer_id: Number(customerId),
          license_type: licenseType,
          start_date: startDate,
          end_date: endDate,
          allowed_ip: allowedIp || null
        })
      });
      renderCurrentTab();
      return;
    }

    if (event.target.id === "uploadPolicyBtn") {
      const title = document.getElementById("policyTitle")?.value?.trim();
      const text = document.getElementById("policyText")?.value?.trim();
      const fileInput = document.getElementById("policyDocument");
      const file = fileInput?.files?.[0] || null;
      const form = new FormData();
      if (title) form.append("title", title);
      if (text) form.append("text", text);
      if (file) form.append("document", file);

      const res = await fetch(new URL("/api/nda-policy", state.apiBase), {
        method: "POST",
        headers: {
          "x-admin-key": state.adminKey
        },
        body: form
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || JSON.stringify(data));
      }
      alert(`更新成功，版本 ${data.version}`);
      renderCurrentTab();
    }
  });
}

function init() {
  renderShell();
  renderTabs();
  bindEvents();
  renderCurrentTab();
}

init();
