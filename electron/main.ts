import { app, BrowserWindow, ipcMain, shell, dialog, screen } from "electron";
import fs from "fs";
import { exec, spawn, type ChildProcess } from "child_process";
import os from "os";
import path from "path";
import http from "http";
import net from "net";

/* ------------------------------------------------------------------ */
/*  Adaptive display scaling                                          */
/* ------------------------------------------------------------------ */

/**
 * Detect the display scale factor from environment variables before
 * the app is ready (screen API is not available yet).
 *
 * On Linux desktops with HiDPI, the scale factor is often exposed via:
 *   - GDK_SCALE (GNOME/GTK)
 *   - QT_SCALE_FACTOR (KDE/Qt)
 *   - ELM_SCALE (Enlightenment)
 */
function detectScaleFactorEarly(): number {
  const candidates = ["GDK_SCALE", "QT_SCALE_FACTOR", "ELM_SCALE"];
  for (const key of candidates) {
    const val = process.env[key];
    if (val) {
      const n = parseFloat(val);
      if (!Number.isNaN(n) && n > 0) {
        console.log(`[electron] Scale factor ${n} from $${key}`);
        return n;
      }
    }
  }
  return 1;
}

const envScaleFactor = detectScaleFactorEarly();

if (envScaleFactor !== 1) {
  app.commandLine.appendSwitch(
    "force-device-scale-factor",
    String(envScaleFactor),
  );
}

/**
 * Detect the display scale factor using the screen API (after app ready).
 * Falls back to the early env-based detection.
 */
function detectScaleFactorFromScreen(): number {
  try {
    const primary = screen.getPrimaryDisplay();
    const sf = primary.scaleFactor;
    console.log(
      `[electron] Screen API reports scale factor: ${sf} (env: ${envScaleFactor})`,
    );
    if (sf >= 1) return sf;
  } catch (e) {
    console.warn(
      "[electron] Failed to detect scale factor from screen:",
      (e as Error).message,
    );
  }
  return envScaleFactor;
}

/* ------------------------------------------------------------------ */
/*  Constants & types                                                 */
/* ------------------------------------------------------------------ */

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
  hash?: string;
}

const isPackaged = app.isPackaged;

// In production (packaged) the Python source lives in extraResources
// at process.resourcesPath; in dev it's relative to the project root.
function findProjectRoot(): string {
  if (isPackaged) return process.resourcesPath;

  // Determine project root by walking up from __dirname.
  // - tsx dev mode: __dirname = electron/
  // - Compiled dist/main.js: __dirname = electron/dist/
  let dir = __dirname;
  for (let i = 0; i < 3; i++) {
    if (fs.existsSync(path.join(dir, "package.json"))) {
      return dir;
    }
    dir = path.resolve(dir, "..");
  }
  return path.resolve(__dirname, "..");
}

const PROJECT_ROOT = findProjectRoot();

const FRONTEND_DIR = path.join(PROJECT_ROOT, "frontend");
const STATE_FILE = path.join(app.getPath("userData"), "window-state.json");

// Dynamically assigned port for the Vite dev server, set after finding a free port.
let vitePort = 0;

/* ------------------------------------------------------------------ */
/*  App icon resolution                                               */
/* ------------------------------------------------------------------ */

const APP_ROOT = path.resolve(__dirname, "..");

function resolveAppIcon(): string | undefined {
  const candidates = [
    path.join(APP_ROOT, "assets", "icon.png"),
    path.join(APP_ROOT, "assets", "icon.icns"),
    path.join(APP_ROOT, "assets", "icon.ico"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

const APP_ICON = resolveAppIcon();

let mainWindow: BrowserWindow | null = null;
let pythonProcess: ChildProcess | null = null;
let viteProcess: ChildProcess | null = null;
let apiPort = 0;
let isQuitting = false;

/* ------------------------------------------------------------------ */
/*  Window state persistence                                          */
/* ------------------------------------------------------------------ */

function loadWindowState(): WindowState | null {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8")) as WindowState;
    }
  } catch (e) {
    console.error(
      "[electron] Failed to load window state:",
      (e as Error).message,
    );
  }
  return null;
}

function saveWindowState(state: WindowState): void {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
  } catch (e) {
    console.error(
      "[electron] Failed to save window state:",
      (e as Error).message,
    );
  }
}

/* ------------------------------------------------------------------ */
/*  Find a free TCP port                                              */
/* ------------------------------------------------------------------ */

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

/* ------------------------------------------------------------------ */
/*  Wait for an HTTP endpoint to return 200                           */
/* ------------------------------------------------------------------ */

function waitForURL200(url: string, maxRetries = 60): Promise<void> {
  return new Promise((resolve, reject) => {
    const attempt = (remaining: number): void => {
      if (remaining <= 0) {
        return reject(new Error(`Timed out waiting for ${url}`));
      }
      const req = http.get(url, (res) => {
        res.resume();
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

interface PythonCmd {
  cmd: string;
  args: string[];
}

function resolvePythonCmd(): PythonCmd {
  const venvPython = path.join(PROJECT_ROOT, ".venv", "bin", "python3");
  if (fs.existsSync(venvPython)) {
    return { cmd: venvPython, args: ["-m", "uvicorn"] };
  }

  const cmd = process.platform === "win32" ? "uv.cmd" : "uv";
  return { cmd, args: ["run", "--extra", "server", "python", "-m", "uvicorn"] };
}

async function startPythonBackend(): Promise<void> {
  apiPort = await findFreePort();
  console.log(`[electron] Using port ${apiPort} for Python backend`);

  return new Promise<void>((resolve, reject) => {
    const { cmd, args: baseArgs } = resolvePythonCmd();
    const args = [
      ...baseArgs,
      "paper_vault.api:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(apiPort),
    ];

    // In development, enable uvicorn auto-reload so Python changes take
    // effect without restarting Electron.
    if (!isPackaged) {
      args.push(
        "--reload",
        "--reload-dir",
        path.join(PROJECT_ROOT, "backend", "paper_vault"),
      );
    }

    // Default: XDG_DATA_HOME/paper-vault (typically ~/.local/share/paper-vault)
    const xdgDataHome =
      process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    const defaultDataDir = path.join(xdgDataHome, "paper-vault");
    const dataDir = process.env.PAPER_VAULT_DATA_DIR || defaultDataDir;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PAPER_VAULT_DATA_DIR: dataDir,
      PAPER_VAULT_LOCAL_DATA_DIR: dataDir,
      // In packaged builds, pass the correct version from electron-builder
      // so the Python backend doesn't need git to compute it.
      ...(isPackaged ? { PAPER_VAULT_VERSION: app.getVersion() } : {}),
      UV_PROJECT_ENVIRONMENT:
        process.env.UV_PROJECT_ENVIRONMENT ||
        (isPackaged ? path.join(app.getPath("userData"), ".venv") : undefined),
    };

    console.log(`[electron] Starting: ${cmd} ${args.join(" ")}`);
    pythonProcess = spawn(cmd, args, {
      cwd: PROJECT_ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let started = false;

    const onData = (data: Buffer): void => {
      const text = data.toString().trimEnd();
      if (text) console.log(`[python] ${text}`);
      if (!started && text.includes("Uvicorn running on")) {
        started = true;
        resolve();
      }
    };

    pythonProcess.stdout!.on("data", onData);
    pythonProcess.stderr!.on("data", onData);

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
/*  Start the Vite dev server (development only)                      */
/* ------------------------------------------------------------------ */

function startVite(): Promise<void> {
  // In production mode, frontend is pre-built and served from disk;
  // no Vite dev server needed.
  if (isPackaged || process.env.NODE_ENV === "production") {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      VITE_API_URL: `http://127.0.0.1:${apiPort}`,
      DEV_PORT: String(vitePort),
    };

    const child = exec(`cd "${FRONTEND_DIR}" && npx vite --port ${vitePort}`, {
      env,
      maxBuffer: 10 * 1024 * 1024,
    });

    viteProcess = child as unknown as ChildProcess;

    let started = false;

    if (child.stderr) {
      child.stderr.on("data", (data: Buffer) => {
        const text = data.toString();
        if (text.trim()) {
          process.stdout.write(`[vite/stderr] ${text}`);
        }
      });
    }

    if (child.stdout) {
      child.stdout.on("data", (data: Buffer) => {
        const text = data.toString();
        if (text.trim()) {
          process.stdout.write(`[vite] ${text}`);
        }
        if (!started && text.includes("Local:")) {
          started = true;
          resolve();
        }
      });
    }

    child.on("error", (err) => {
      if (!started) reject(err);
    });

    child.on("exit", (code) => {
      if (!started) reject(new Error(`Vite process exited with code ${code}`));
    });

    waitForURL200(`http://127.0.0.1:${vitePort}`)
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
/*  CSP header generation                                            */
/* ------------------------------------------------------------------ */

function makeCSP(): string[] {
  return [
    "default-src 'self'; " +
      "script-src 'self' 'unsafe-inline'; " +
      "style-src 'self' 'unsafe-inline'; " +
      `connect-src 'self' ws://127.0.0.1:${vitePort} http://127.0.0.1:${apiPort}; ` +
      "img-src 'self' data:; " +
      "worker-src 'self' blob:; " +
      `frame-src 'self' http://127.0.0.1:${apiPort}; ` +
      `child-src 'self' http://127.0.0.1:${apiPort}`,
  ];
}

/* ------------------------------------------------------------------ */
/*  Create the Electron window                                        */
/* ------------------------------------------------------------------ */

function createWindow(scaleFactor: number): void {
  const saved = loadWindowState();

  function isInternalURL(url: string): boolean {
    try {
      const parsed = new URL(url);
      if (parsed.hostname === "127.0.0.1") {
        const port = Number(parsed.port);
        if (port === apiPort) return true;
        if (!isPackaged && port === vitePort) return true;
      }
      if (parsed.protocol === "file:") return true;
      return false;
    } catch {
      return false;
    }
  }

  const windowOpts: Electron.BrowserWindowConstructorOptions = {
    width: 1400,
    height: 900,
    icon: APP_ICON,
    webPreferences: {
      preload: isPackaged
        ? path.join(__dirname, "..", "preload.js")
        : path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  };

  if (saved) {
    if (saved.x !== undefined) windowOpts.x = saved.x;
    if (saved.y !== undefined) windowOpts.y = saved.y;
    if (saved.width !== undefined) windowOpts.width = saved.width;
    if (saved.height !== undefined) windowOpts.height = saved.height;
  }

  windowOpts.webPreferences!.additionalArguments = [
    `--api-port=${apiPort}`,
    `--scale-factor=${scaleFactor}`,
  ];

  mainWindow = new BrowserWindow(windowOpts);

  // Fallback zoom: if the screen API detects a scale factor that was
  // not already handled by force-device-scale-factor (set from env vars
  // before app ready), apply it via setZoomFactor.
  if (scaleFactor !== 1 && envScaleFactor === 1) {
    console.log(
      `[electron] Applying zoom factor ${scaleFactor} (not covered by env-based DPR)`,
    );
    mainWindow.webContents.setZoomFactor(scaleFactor);
  }

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!isInternalURL(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternalURL(url)) {
      return { action: "allow" };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });

  if (saved?.isMaximized) {
    mainWindow.maximize();
  }

  if (isPackaged) {
    const indexHtml = path.join(
      process.resourcesPath!,
      "frontend",
      "dist",
      "index.html",
    );
    mainWindow.loadFile(indexHtml);

    mainWindow.webContents.session.webRequest.onHeadersReceived(
      (details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [
              "default-src 'self'; " +
                "script-src 'self' 'unsafe-inline'; " +
                "style-src 'self' 'unsafe-inline'; " +
                `connect-src 'self' http://127.0.0.1:${apiPort}; ` +
                "img-src 'self' data:; " +
                "worker-src 'self' blob:; " +
                `frame-src 'self' http://127.0.0.1:${apiPort}; ` +
                `child-src 'self' http://127.0.0.1:${apiPort}`,
            ],
          },
        });
      },
    );
  } else {
    mainWindow.webContents.session.webRequest.onHeadersReceived(
      (details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": makeCSP(),
          },
        });
      },
    );

    const hash = saved?.hash ?? "";
    mainWindow.loadURL(`http://127.0.0.1:${vitePort}${hash}`);
  }

  if (process.env.NODE_ENV === "development") {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on("close", async (e) => {
    if (!isQuitting) {
      e.preventDefault();
      isQuitting = true;

      const { x, y, width, height } = mainWindow!.getBounds();
      const isMaximized = mainWindow!.isMaximized();
      const state: WindowState = { x, y, width, height, isMaximized };

      try {
        const hash = await mainWindow!.webContents.executeJavaScript(
          "window.location.hash",
        );
        if (hash) state.hash = hash;
      } catch {
        // Renderer may already be gone
      }

      saveWindowState(state);
      mainWindow!.destroy();
      cleanup();
      app.quit();
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

/* ------------------------------------------------------------------ */
/*  IPC handlers                                                      */
/* ------------------------------------------------------------------ */

ipcMain.handle("show-item-in-folder", async (_event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle("open-file", async (_event, filePath: string) => {
  shell.openPath(filePath);
});

ipcMain.handle("open-folder-dialog", async (_event, defaultPath?: string) => {
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory"],
    defaultPath,
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle("open-file-dialog", async (_event, defaultPath?: string) => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile", "multiSelections"],
    defaultPath,
  });
  if (result.canceled || !result.filePaths.length) return [];
  // Read each file and return as { name, data: base64 }
  return result.filePaths.map((fp) => {
    const data = fs.readFileSync(fp);
    return {
      name: path.basename(fp),
      dir: path.dirname(fp),
      data: data.toString("base64"),
    };
  });
});

ipcMain.handle("quit-app", async () => {
  app.quit();
});

const UI_STATE_FILE = path.join(app.getPath("userData"), "ui-state.json");

ipcMain.handle("save-ui-state", async (_event, key: string, data: unknown) => {
  try {
    let state: Record<string, unknown> = {};
    if (fs.existsSync(UI_STATE_FILE)) {
      state = JSON.parse(fs.readFileSync(UI_STATE_FILE, "utf-8"));
    }
    state[key] = data;
    fs.writeFileSync(UI_STATE_FILE, JSON.stringify(state, null, 2) + "\n");
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle("load-ui-state", async (_event, key: string) => {
  try {
    if (!fs.existsSync(UI_STATE_FILE)) return null;
    const state = JSON.parse(fs.readFileSync(UI_STATE_FILE, "utf-8"));
    return state[key] ?? null;
  } catch {
    return null;
  }
});

/* ------------------------------------------------------------------ */
/*  Cleanup child processes                                           */
/* ------------------------------------------------------------------ */

function cleanup(): void {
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

app.setName("paper-vault");

app
  .whenReady()
  .then(async () => {
    const scaleFactor = detectScaleFactorFromScreen();

    console.log("[electron] Starting Python backend...");
    await startPythonBackend();

    if (!isPackaged) {
      vitePort = await findFreePort();
      console.log(`[electron] Using port ${vitePort} for Vite dev server`);
      console.log("[electron] Starting Vite dev server...");
      await startVite();
    }

    console.log("[electron] Creating window...");
    createWindow(scaleFactor);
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
    const scaleFactor = detectScaleFactorFromScreen();
    createWindow(scaleFactor);
  }
});
