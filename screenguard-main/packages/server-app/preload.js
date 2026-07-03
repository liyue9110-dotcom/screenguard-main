const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("screenGuardServer", {
  getRuntime: () => ipcRenderer.invoke("sg:get-runtime"),
  listCaptureSources: (kind) => ipcRenderer.invoke("sg:list-capture-sources", kind),
  exportDiagnosticReport: () => ipcRenderer.invoke("sg:export-diagnostic-report")
});
