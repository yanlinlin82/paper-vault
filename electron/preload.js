const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  isElectron: true,

  /** Open a file in the native file manager, highlighting the file. */
  showItemInFolder(filePath) {
    ipcRenderer.invoke("show-item-in-folder", filePath);
  },

  /** Quit the application. */
  quitApp() {
    ipcRenderer.invoke("quit-app");
  },
});
