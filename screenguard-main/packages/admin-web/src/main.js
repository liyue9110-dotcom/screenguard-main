import logoUrl from "../assets/yunzhi-logo.png";

const state = {
  apiBase: "http://127.0.0.1:3000",
  adminKey: "sg-admin-secret-change-in-production",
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
            <div class="hint">KPI / License / 安全告警 / 操作日志</div>
          </div>
        </div>
      </div>

      <div class="row">
        <label>API地址</label>
        <input id="apiBase" value="${state.apiBase}" />
        <label>Admin Key</label>
        <input id="adminKey" value="${state.adminKey}" />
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
    ["alerts", "安全告警"],
    ["logs", "操作日志"]
  ];
  const wrap = document.getElementById("tabs");
  wrap.innerHTML = tabs
    .map(([id, label]) => `<button class="tab ${state.tab === id ? "active" : ""}" data-tab="${id}">${label}</button>`)
    .join("");
}

async function renderDashboard() {
  const content = document.getElementById("content");
  try {
    const data = await api("/api/monitor/overview");
    const kpis = [
      ["服务端实例", "1"],
      ["客户端在线", data.client.online ? "1" : "0"],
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
  if (state.tab === "dashboard") return renderDashboard();
  if (state.tab === "licenses") return renderLicenses();
  if (state.tab === "policy") return renderPolicy();
  if (state.tab === "alerts") return renderAlerts();
  return renderLogs();
}

function bindEvents() {
  document.getElementById("saveCfgBtn").addEventListener("click", () => {
    state.apiBase = document.getElementById("apiBase").value.trim();
    state.adminKey = document.getElementById("adminKey").value.trim();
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
