const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("screenGuardServer", {
  getRuntime: () => ipcRenderer.invoke("sg:get-runtime"),
  getCloudStatus: () => ipcRenderer.invoke("sg:get-cloud-status"),
  checkForUpdates: () => ipcRenderer.invoke("sg:check-for-updates"),
  listCaptureSources: (kind) => ipcRenderer.invoke("sg:list-capture-sources", kind),
  exportDiagnosticReport: () => ipcRenderer.invoke("sg:export-diagnostic-report"),
  uploadDiagnosticReport: () => ipcRenderer.invoke("sg:upload-diagnostic-report")
});
