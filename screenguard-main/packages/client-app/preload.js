const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("screenGuardClient", {
  getRuntime: () => ipcRenderer.invoke("sg:get-runtime"),
  getClientState: (options) => ipcRenderer.invoke("sg:get-client-state", options),
  saveClientState: (state) => ipcRenderer.invoke("sg:save-client-state", state),
  saveLicenseBinding: (binding) => ipcRenderer.invoke("sg:save-license-binding", binding),
  clearLicenseBinding: () => ipcRenderer.invoke("sg:clear-license-binding"),
  scanProcesses: (names) => ipcRenderer.invoke("sg:scan-processes", names),
  exportDiagnosticReport: () => ipcRenderer.invoke("sg:export-diagnostic-report"),
  uploadDiagnosticReport: () => ipcRenderer.invoke("sg:upload-diagnostic-report"),
  checkForUpdates: () => ipcRenderer.invoke("sg:check-for-updates"),
  setActiveSession: (payload) => ipcRenderer.invoke("sg:set-active-session", payload),
  clearActiveSession: () => ipcRenderer.invoke("sg:clear-active-session"),
  // Plan A: 接收渲染进程的诊断事件，写到主进程的 startup-YYYY-MM-DD.log
  // 方便排查自动重连 / 启动恢复的完整时间线
  logEvent: (event) => ipcRenderer.invoke("sg:log-event", event),
  onSecurityEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("sg:security-event", handler);
    return () => ipcRenderer.removeListener("sg:security-event", handler);
  },
  windowAction: (action) => ipcRenderer.invoke("sg:window-action", action)
});
