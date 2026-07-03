const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("screenGuardHost", {
  version: "1.0.0"
});
