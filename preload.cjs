const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("cleanup", {
  start: () => ipcRenderer.invoke("start"),
  scan: () => ipcRenderer.invoke("scan"),
  clean: (ids) => ipcRenderer.invoke("clean", ids),
  onEvent: (listener) => ipcRenderer.on("event", (_, event) => listener(event)),
});
