const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  isElectron: true,

  /**
   * API base URL for the Python backend.
   * In development (Vite) this is /api (proxied by Vite).
   * In production (packaged) it is the full http://127.0.0.1:PORT/api URL.
   * The port is set by the main process before the window is created.
   */
  apiUrl: process.argv.find((a) => a.startsWith("--api-port="))
    ? `http://127.0.0.1:${process.argv.find((a) => a.startsWith("--api-port=")).split("=")[1]}/api`
    : "/api",

  /** Open a file in the native file manager, highlighting the file. */
  showItemInFolder(filePath) {
    ipcRenderer.invoke("show-item-in-folder", filePath);
  },

  /** Open a file with the system default application. */
  openFile(filePath) {
    ipcRenderer.invoke("open-file", filePath);
  },

  /** Open a native file selection dialog. Returns array of selected paths. */
  openFileDialog(defaultPath) {
    return ipcRenderer.invoke("open-file-dialog", defaultPath);
  },

  /** Open a native folder selection dialog. Returns the selected folder path or null. */
  openFolderDialog(defaultPath) {
    return ipcRenderer.invoke("open-folder-dialog", defaultPath);
  },

  /** Quit the application. */
  quitApp() {
    ipcRenderer.invoke("quit-app");
  },

  /** Persist UI state to the filesystem (survives port changes). */
  saveUiState(key, data) {
    return ipcRenderer.invoke("save-ui-state", key, data);
  },

  /** Restore previously saved UI state. */
  loadUiState(key) {
    return ipcRenderer.invoke("load-ui-state", key);
  },

  /**
   * Open a browser window for a URL that the backend could not fetch
   * automatically (e.g. behind a CAPTCHA / anti-crawler check).
   * The user navigates to the article page in the window, then the
   * metadata is extracted from the DOM and returned.
   *
   * Returns { success: true, metadata: {...} } or { success: false, error: "..." }.
   */
  openBrowserWindow(url) {
    return ipcRenderer.invoke("open-browser-window", url);
  },
});
