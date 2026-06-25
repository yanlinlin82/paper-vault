import { app, BrowserWindow, ipcMain, shell, dialog } from "electron";
import fs from "fs";
import { exec, spawn, type ChildProcess } from "child_process";
import os from "os";
import path from "path";
import http from "http";
import net from "net";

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
      args.push("--reload", "--reload-dir", path.join(PROJECT_ROOT, "src"));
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
      "worker-src 'self' blob:",
  ];
}

/* ------------------------------------------------------------------ */
/*  Create the Electron window                                        */
/* ------------------------------------------------------------------ */

function createWindow(): void {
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

  windowOpts.webPreferences!.additionalArguments = [`--api-port=${apiPort}`];

  mainWindow = new BrowserWindow(windowOpts);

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
                "worker-src 'self' blob:",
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
/*  Browser-window page extraction (for CAPTCHA / anti-crawler pages) */
/* ------------------------------------------------------------------ */

/**
 * JavaScript injected into the Electron BrowserWindow to scrape article
 * metadata from the DOM after the user has navigated to the article page
 * (e.g. after passing a CAPTCHA challenge).
 *
 * Returns an object with extracted metadata, or empty fields when the
 * page does not look like a scholarly article.
 */
/**
 * JavaScript injected into the Electron BrowserWindow to:
 * 1. Detect Cloudflare / bot-challenge pages
 * 2. Extract article metadata from a successfully-loaded article page
 *
 * Returns an object with extracted metadata (``title``, ``doi``, …) and
 * a special ``\_\_challenge`` flag when the page is a security challenge.
 */
const PAGE_EXTRACTION_SCRIPT = `
(() => {
  const html = document.documentElement?.outerHTML || "";
  const text = document.body?.innerText || "";
  const title = document.title || "";
  const result: Record<string, unknown> = {};

  // ── Detect Cloudflare / security challenge pages ──
  if (
    title.toLowerCase().includes("just a moment")
    || text.includes("security verification")
    || text.includes("checking your browser")
    || text.includes("verifying you are not a bot")
    || html.includes("challenges.cloudflare.com")
    || html.includes("cf-browser-verification")
    || html.includes("__cf_chl_opt")
    || !!document.querySelector("#challenge-form, #cf-content, .cf-browser-verification")
  ) {
    result.__challenge = true;
    return result;
  }

  // ── Title ──
  result.title =
    document.querySelector('meta[name="citation_title"]')?.content
    || document.querySelector('meta[property="og:title"]')?.content
    || document.querySelector('meta[name="DC.Title"]')?.content
    || document.title;

  // ── DOI ──
  result.doi =
    document.querySelector('meta[name="citation_doi"]')?.content
    || document.querySelector('meta[name="DC.Identifier"][scheme="DOI"]')?.content
    || document.querySelector('meta[property="og:url"]')?.content?.match(/10\\.[0-9]{4,}[^\\s"]*/)?.[0]
    || '';

  // ── Authors ──
  const authorEls = document.querySelectorAll('meta[name="citation_author"]');
  result.authors = authorEls.length
    ? [...authorEls].map(m => m.content)
    : [];

  // ── Journal ──
  result.journal =
    document.querySelector('meta[name="citation_journal_title"]')?.content
    || document.querySelector('meta[property="og:site_name"]')?.content
    || document.querySelector('meta[name="DC.Source"]')?.content
    || '';

  // ── Date / Year ──
  result.date =
    document.querySelector('meta[name="citation_date"]')?.content
    || document.querySelector('meta[name="citation_publication_date"]')?.content
    || document.querySelector('meta[property="article:published_time"]')?.content
    || '';
  result.year = result.date ? result.date.slice(0, 4) : '';

  // ── Publisher ──
  result.publisher =
    document.querySelector('meta[name="citation_publisher"]')?.content
    || '';

  // ── Abstract ──
  result.abstract =
    document.querySelector('meta[name="citation_abstract"]')?.content
    || document.querySelector('meta[name="DC.Description"]')?.content
    || document.querySelector('meta[property="og:description"]')?.content
    || document.querySelector('meta[name="description"]')?.content
    || '';

  // ── Volume / Issue / Pages ──
  result.volume = document.querySelector('meta[name="citation_volume"]')?.content || '';
  result.issue = document.querySelector('meta[name="citation_issue"]')?.content || '';
  result.pages = document.querySelector('meta[name="citation_firstpage"]')?.content || '';
  const lastPage = document.querySelector('meta[name="citation_lastpage"]')?.content;
  if (result.pages && lastPage) result.pages = result.pages + '-' + lastPage;

  // ── Keywords ──
  const kwEls = document.querySelectorAll('meta[name="citation_keywords"]');
  result.keywords = kwEls.length ? [...kwEls].map(m => m.content) : [];

  // ── JSON-LD backup ──
  if (!result.doi || !result.authors.length) {
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const items = [].concat(JSON.parse(script.textContent || "{}"));
        for (const item of items) {
          if (/Article/i.test(item["@type"] || "")) {
            if (!result.doi && item.identifier) {
              const id = typeof item.identifier === "string" ? item.identifier
                : (Array.isArray(item.identifier)
                  ? item.identifier.find(i => i["@type"] === "PropertyValue" && i.propertyID === "DOI")?.value
                  : "");
              if (id) result.doi = id;
            }
            if (!result.authors.length && item.author) {
              result.authors = (Array.isArray(item.author) ? item.author : [item.author])
                .map(a => typeof a === "string" ? a : a.name || "")
                .filter(Boolean);
            }
            if (!result.date && item.datePublished) {
              result.date = item.datePublished;
              result.year = result.date.slice(0, 4);
            }
            if (!result.publisher && item.publisher?.name) result.publisher = item.publisher.name;
            if (!result.abstract && item.description) result.abstract = item.description;
            if (!result.journal && item.isPartOf?.name) result.journal = item.isPartOf.name;
            break;
          }
        }
      } catch {}
    }
  }

  return result;
})()`;

/**
 * Guess whether extracted metadata looks like a real scholarly article
 * (has at least a title AND one of DOI / authors / journal).
 */
function _looksLikeArticle(meta: Record<string, unknown>): boolean {
  if ((meta as any).__challenge) return false;
  if (!meta.title) return false;
  if (
    !meta.doi &&
    (!Array.isArray(meta.authors) || meta.authors.length === 0) &&
    !meta.journal
  )
    return false;
  return true;
}

function _isChallenge(meta: Record<string, unknown>): boolean {
  return (meta as any).__challenge === true;
}

/**
 * Open a browser window for a URL that the backend could not fetch.
 *
 * When Cloudflare / bot-detection is detected on the initial page load,
 * the promise resolves quickly with ``{ success: false, error: "challenge" }``
 * and the caller should open the URL in the **system browser** instead.
 *
 * When the page loads normally and article metadata is found, the promise
 * resolves with ``{ success: true, metadata }``.
 */
ipcMain.handle("open-browser-window", async (_event, url: string) => {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      width: 1100,
      height: 800,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    let shown = false;
    win.once("ready-to-show", () => {
      shown = true;
      win.show();
    });

    let resolved = false;
    const TIMEOUT_MS = 5 * 60 * 1000;
    const timeout = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      resolve({ success: false, error: "timeout" });
      win.close();
    }, TIMEOUT_MS);

    function checkPage() {
      if (resolved) return;
      win.webContents
        .executeJavaScript(PAGE_EXTRACTION_SCRIPT)
        .then((meta: Record<string, unknown>) => {
          if (resolved) return;

          // Cloudflare / bot challenge detected → give up quickly
          if (_isChallenge(meta)) {
            resolved = true;
            clearTimeout(timeout);
            resolve({ success: false, error: "challenge" });
            win.close();
            return;
          }

          if (_looksLikeArticle(meta)) {
            resolved = true;
            clearTimeout(timeout);
            meta.url = win.webContents.getURL();
            resolve({ success: true, metadata: meta });
            win.close();
          }
        })
        .catch(() => {
          // Script injection failed — try on next navigation
        });
    }

    win.webContents.on("did-finish-load", checkPage);
    win.webContents.on("did-navigate", checkPage);

    win.on("closed", () => {
      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        resolve({ success: false, error: "cancelled" });
      }
    });

    win.loadURL(url);
  });
});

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
    console.log("[electron] Starting Python backend...");
    await startPythonBackend();

    if (!isPackaged) {
      vitePort = await findFreePort();
      console.log(`[electron] Using port ${vitePort} for Vite dev server`);
      console.log("[electron] Starting Vite dev server...");
      await startVite();
    }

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
