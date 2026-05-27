const { app, BrowserWindow, ipcMain, shell } = require("electron");
const { spawn } = require("child_process");
const path = require("path");
const http = require("http");
const net = require("net");
const fs = require("fs");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(PROJECT_ROOT, "frontend");
const VITE_PORT = parseInt(process.env.DEV_PORT || "9000", 10);
const STATE_FILE = path.join(app.getPath("userData"), "window-state.json");

/* ------------------------------------------------------------------ */
/*  App icon resolution                                               */
/* ------------------------------------------------------------------ */

function resolveAppIcon() {
  // Linux: PNG; macOS: ICNS / PNG; Windows: ICO
  const candidates = [
    path.join(PROJECT_ROOT, "assets", "icon.png"),
    path.join(PROJECT_ROOT, "assets", "icon.icns"),
    path.join(PROJECT_ROOT, "assets", "icon.ico"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

const APP_ICON = resolveAppIcon();

let mainWindow = null;
let pythonProcess = null;
let viteProcess = null;
let apiPort = 0;
let isQuitting = false;

/* ------------------------------------------------------------------ */
/*  Window state persistence                                          */
/* ------------------------------------------------------------------ */

function loadWindowState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
    }
  } catch (e) {
    console.error("[electron] Failed to load window state:", e.message);
  }
  return null;
}

function saveWindowState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
  } catch (e) {
    console.error("[electron] Failed to save window state:", e.message);
  }
}

/* ------------------------------------------------------------------ */
/*  Find a free TCP port                                              */
/* ------------------------------------------------------------------ */

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

/* ------------------------------------------------------------------ */
/*  Wait for an HTTP endpoint to return 200                           */
/* ------------------------------------------------------------------ */

function waitForURL200(url, maxRetries = 60) {
  return new Promise((resolve, reject) => {
    const attempt = (remaining) => {
      if (remaining <= 0) {
        return reject(new Error(`Timed out waiting for ${url}`));
      }
      const req = http.get(url, (res) => {
        res.resume(); // drain response
        if (res.statusCode === 200) {
          resolve();
        } else {
          req.destroy();
          setTimeout(() => attempt(remaining - 1), 500);
        }
      });
      req.on("error", () => {
        req.destroy();
        setTimeout(() => attempt(remaining - 1), 500);
      });
      req.setTimeout(2000, () => {
        req.destroy();
        setTimeout(() => attempt(remaining - 1), 500);
      });
    };
    attempt(maxRetries);
  });
}

/* ------------------------------------------------------------------ */
/*  Start the Python backend (uvicorn)                                */
/* ------------------------------------------------------------------ */

function resolvePythonCmd() {
  // Prefer .venv Python directly (most reliable in Electron's env)
  const venvPython = path.join(PROJECT_ROOT, ".venv", "bin", "python3");
  if (fs.existsSync(venvPython)) {
    return { cmd: venvPython, args: ["-m", "uvicorn"] };
  }

  // Fall back to uv run
  const cmd = process.platform === "win32" ? "uv.cmd" : "uv";
  return { cmd, args: ["run", "uvicorn"] };
}

async function startPythonBackend() {
  apiPort = await findFreePort();
  console.log(`[electron] Using port ${apiPort} for Python backend`);

  return new Promise((resolve, reject) => {
    const { cmd, args: baseArgs } = resolvePythonCmd();
    const args = [
      ...baseArgs,
      "paper_vault.api:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(apiPort),
    ];

    const env = {
      ...process.env,
      PAPER_VAULT_DATA_DIR:
        process.env.PAPER_VAULT_DATA_DIR || path.join(PROJECT_ROOT, "data"),
    };

    console.log(`[electron] Starting: ${cmd} ${args.join(" ")}`);
    pythonProcess = spawn(cmd, args, {
      cwd: PROJECT_ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let started = false;

    const onData = (data) => {
      const text = data.toString().trimEnd();
      if (text) console.log(`[python] ${text}`);
      if (!started && text.includes("Uvicorn running on")) {
        started = true;
        resolve();
      }
    };

    pythonProcess.stdout.on("data", onData);
    pythonProcess.stderr.on("data", onData);

    pythonProcess.on("error", (err) => {
      console.error(`[electron] Failed to spawn Python: ${err.message}`);
      if (!started) reject(err);
    });

    pythonProcess.on("exit", (code, signal) => {
      console.error(
        `[electron] Python process exited (code=${code}, signal=${signal})`,
      );
      if (!started) {
        reject(
          new Error(
            `Python process exited with code ${code} (signal ${signal})`,
          ),
        );
      }
    });

    // Fallback: poll the server `/api/config` until it returns 200
    waitForURL200(`http://127.0.0.1:${apiPort}/api/config`)
      .then(() => {
        if (!started) {
          started = true;
          resolve();
        }
      })
      .catch((err) => {
        if (!started) reject(err);
      });
  });
}

/* ------------------------------------------------------------------ */
/*  Start the Vite dev server                                         */
/* ------------------------------------------------------------------ */

function startVite() {
  return new Promise((resolve, reject) => {
    const cmd = process.platform === "win32" ? "npm.cmd" : "npm";
    const args = ["run", "dev"];

    const env = {
      ...process.env,
      VITE_API_URL: `http://127.0.0.1:${apiPort}`,
    };

    viteProcess = spawn(cmd, args, {
      cwd: FRONTEND_DIR,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let started = false;

    const onData = (data) => {
      const text = data.toString();
      if (!text.includes("hmr") && !text.includes("Request") && text.trim()) {
        process.stdout.write(`[vite] ${text}`);
      }
      if (!started && text.includes("Local:")) {
        started = true;
        resolve();
      }
    };

    viteProcess.stdout.on("data", onData);
    viteProcess.stderr.on("data", onData);

    viteProcess.on("error", (err) => {
      if (!started) reject(err);
    });

    viteProcess.on("exit", (code) => {
      if (!started) reject(new Error(`Vite process exited with code ${code}`));
    });

    // Fallback: poll until the server responds with 200
    waitForURL200(`http://127.0.0.1:${VITE_PORT}`)
      .then(() => {
        if (!started) {
          started = true;
          resolve();
        }
      })
      .catch(() => {
        if (!started) reject(new Error("Vite dev server failed to start"));
      });
  });
}

/* ------------------------------------------------------------------ */
/*  Create the Electron window                                        */
/* ------------------------------------------------------------------ */

function createWindow() {
  const saved = loadWindowState();
  const windowOpts = {
    width: 1400,
    height: 900,
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  };

  // Restore previous bounds
  if (saved && saved.bounds) {
    windowOpts.x = saved.bounds.x;
    windowOpts.y = saved.bounds.y;
    windowOpts.width = saved.bounds.width;
    windowOpts.height = saved.bounds.height;
  }

  mainWindow = new BrowserWindow(windowOpts);

  // Restore maximized state
  if (saved && saved.isMaximized) {
    mainWindow.maximize();
  }

  // Add CSP header to all responses served to this window
  mainWindow.webContents.session.webRequest.onHeadersReceived(
    (details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [
            "default-src 'self'; " +
              "script-src 'self' 'unsafe-inline'; " +
              "style-src 'self' 'unsafe-inline'; " +
              `connect-src 'self' ws://127.0.0.1:${VITE_PORT}; ` +
              "img-src 'self' data:; " +
              "worker-src 'self' blob:",
          ],
        },
      });
    },
  );

  // Restore previous page state by including the hash in the initial URL
  const hash = saved && saved.hash ? saved.hash : "";
  mainWindow.loadURL(`http://127.0.0.1:${VITE_PORT}${hash}`);

  if (process.env.NODE_ENV === "development") {
    mainWindow.webContents.openDevTools();
  }

  // Save window state on close
  mainWindow.on("close", async (e) => {
    if (!isQuitting) {
      e.preventDefault();
      isQuitting = true;

      const bounds = mainWindow.getBounds();
      const isMaximized = mainWindow.isMaximized();
      const state = { bounds, isMaximized };

      // Capture current URL hash from the renderer
      try {
        const hash = await mainWindow.webContents.executeJavaScript(
          "window.location.hash",
        );
        if (hash) state.hash = hash;
      } catch {
        // Ignore — renderer may already be gone
      }

      saveWindowState(state);
      mainWindow.destroy();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

/* ------------------------------------------------------------------ */
/*  IPC handlers                                                      */
/* ------------------------------------------------------------------ */

ipcMain.handle("show-item-in-folder", async (_event, filePath) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle("quit-app", async () => {
  app.quit();
});

/* ------------------------------------------------------------------ */
/*  Cleanup child processes                                           */
/* ------------------------------------------------------------------ */

function cleanup() {
  [pythonProcess, viteProcess].forEach((proc) => {
    if (proc) {
      proc.kill();
    }
  });
  pythonProcess = null;
  viteProcess = null;
}

/* ------------------------------------------------------------------ */
/*  App lifecycle                                                     */
/* ------------------------------------------------------------------ */

// Set app name so the WM_CLASS matches StartupWMClass in the .desktop file
app.setName("paper-vault");

app
  .whenReady()
  .then(async () => {
    console.log("[electron] Starting Python backend...");
    await startPythonBackend();

    console.log("[electron] Starting Vite dev server...");
    await startVite();

    console.log("[electron] Creating window...");
    createWindow();
  })
  .catch((err) => {
    console.error("[electron] Fatal error during startup:", err);
    cleanup();
    app.quit();
  });

app.on("window-all-closed", () => {
  cleanup();
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  cleanup();
});

app.on("activate", () => {
  if (mainWindow === null) {
    createWindow();
  }
});
