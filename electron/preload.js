const { contextBridge, ipcRenderer } = require("electron");

function parseArg(prefix) {
  const arg = process.argv.find((a) => a.startsWith(prefix));
  return arg ? arg.split("=")[1] : undefined;
}

// Tokens arrive over IPC (sync at load) rather than the renderer command
// line, so they cannot be read from /proc/<pid>/cmdline by other users.
let cachedTokens;
function readTokens() {
  if (cachedTokens === undefined) {
    try {
      cachedTokens = ipcRenderer.sendSync("get-api-token") || {};
    } catch {
      cachedTokens = {};
    }
  }
  return cachedTokens;
}

contextBridge.exposeInMainWorld("electronAPI", {
  platform: process.platform,
  isElectron: true,

  /**
   * API base URL for the Python backend.
   * In development (Vite) this is /api (proxied by Vite).
   * In production (packaged) it is the full http://127.0.0.1:PORT/api URL.
   * The port is set by the main process before the window is created.
   */
  apiUrl: parseArg("--api-port=")
    ? `http://127.0.0.1:${parseArg("--api-port=")}/api`
    : "/api",

  /** Per-launch bearer token required by the Python API. */
  apiToken: readTokens().apiToken,

  /** Display scale factor detected by the main process. */
  scaleFactor: Number(parseArg("--scale-factor=")) || 1,

  /** Open a file in the native file manager, highlighting the file. */
  showItemInFolder(filePath) {
    ipcRenderer.invoke("show-item-in-folder", filePath);
  },

  /** Open a file with the system default application. */
  openFile(filePath) {
    ipcRenderer.invoke("open-file", filePath);
  },

  /** Open a folder in the native file manager. */
  openFolder(folderPath) {
    ipcRenderer.invoke("open-folder", folderPath);
  },

  /** Open a native file selection dialog. Returns array of selected paths. */
  openFileDialog(defaultPath) {
    return ipcRenderer.invoke("open-file-dialog", defaultPath);
  },

  /** Open a native folder selection dialog. Returns the selected folder path or null. */
  openFolderDialog(defaultPath) {
    return ipcRenderer.invoke("open-folder-dialog", defaultPath);
  },

  /**
   * Open an in-app window for manual sign-in (e.g. a publisher site).
   * Resolves with the session cookies (name/value/domain/path/secure) after
   * the user closes the window.
   */
  openAuthWindow(url) {
    return ipcRenderer.invoke("open-auth-window", url);
  },

  /**
   * Subscribe to the main process's Ctrl+W "close active paper tab" signal.
   * The main process intercepts the shortcut before the page sees it,
   * because keydown inside the pdf.js iframe never reaches the renderer's
   * global keydown handler. Returns an unsubscribe function.
   */
  onCloseActiveTab(callback) {
    const listener = () => callback();
    ipcRenderer.on("app:close-active-tab", listener);
    return () => {
      ipcRenderer.removeListener("app:close-active-tab", listener);
    };
  },

  /** Capture the app window as a PNG (base64) for agent screenshots. */
  captureWindow() {
    return ipcRenderer.invoke("capture-window");
  },

  /** Bring the app window to the front. */
  focusWindow() {
    return ipcRenderer.invoke("focus-window");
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

  /** Pairing data for the bundled browser extension (see main.ts). */
  getExtensionInfo() {
    return ipcRenderer.invoke("get-extension-info");
  },

  /** Stage the bundled extension for Chrome's "load unpacked" dialog. */
  installExtension() {
    return ipcRenderer.invoke("install-extension");
  },

  /**
   * Notify the renderer when the Python backend exits after startup.
   * Returns an unsubscribe function.
   */
  onBackendExited(callback) {
    const listener = (_event, info) => callback(info);
    ipcRenderer.on("backend-exited", listener);
    return () => {
      ipcRenderer.removeListener("backend-exited", listener);
    };
  },

  /** In-app agent panel (Pi RPC child process, see electron/agentService.ts). */
  agent: {
    start() {
      return ipcRenderer.invoke("agent:start");
    },
    status() {
      return ipcRenderer.invoke("agent:status");
    },
    prompt(text) {
      return ipcRenderer.invoke("agent:prompt", text);
    },
    abort() {
      return ipcRenderer.invoke("agent:abort");
    },
    /** Answer a destructive-call confirmation (extension_ui_request/confirm). */
    respondApproval(id, confirmed) {
      return ipcRenderer.invoke("agent:extension-response", id, confirmed);
    },
    newSession() {
      return ipcRenderer.invoke("agent:new-session");
    },
    /** Messages of the current session (used to restore the transcript). */
    messages() {
      return ipcRenderer.invoke("agent:messages");
    },
    /** Past sessions, newest first. */
    sessions() {
      return ipcRenderer.invoke("agent:sessions");
    },
    /** Switch to an existing session; resolves with its messages. */
    openSession(sessionPath) {
      return ipcRenderer.invoke("agent:open-session", sessionPath);
    },
    stop() {
      return ipcRenderer.invoke("agent:stop");
    },
    /** Raw Pi RPC records. Returns an unsubscribe function. */
    onRecord(callback) {
      const listener = (_event, record) => callback(record);
      ipcRenderer.on("agent:record", listener);
      return () => {
        ipcRenderer.removeListener("agent:record", listener);
      };
    },
    /** Status snapshots. Returns an unsubscribe function. */
    onStatus(callback) {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on("agent:status", listener);
      return () => {
        ipcRenderer.removeListener("agent:status", listener);
      };
    },
  },
});
