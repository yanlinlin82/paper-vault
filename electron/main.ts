import { app, BrowserWindow, ipcMain, shell, dialog, screen, Menu } from "electron";
import { randomBytes } from "crypto";
import fs from "fs";
import { spawn, type ChildProcess } from "child_process";
import os from "os";
import path from "path";
import http from "http";
import net from "net";

import { cookieMatchesHost, isPathInside } from "../shared/security";
import {
  MAX_ATTACHMENT_BATCH_BYTES,
  MAX_ATTACHMENT_BYTES,
  attachmentWithinLimits,
  isPathWithinDir,
  isUiStateKey,
  probeDelay,
  probeTimedOut,
  resolvePythonCommand,
  shouldRetryBackendStart,
} from "../shared/runtime";
import {
  EXTENSION_PORT_CANDIDATES,
  PAIRING_FILE,
  stageExtension,
} from "../shared/extension";
import type { StageResult } from "../shared/extension";
import { instanceFilePath } from "../shared/instancePath";
import {
  removeInstanceFile as removeInstanceFileAt,
  writeInstanceFile as writeInstanceFileAt,
} from "../shared/instanceFile";
import type {
  InstanceFileSystem,
  InstancePayload,
} from "../shared/instanceFile";
import {
  captureWindowPayload,
  focusWindow,
} from "../shared/windowBridge";
import {
  loadUiStateKey,
  saveUiStateKey,
  writeFileAtomicSync,
} from "../shared/uiState";
import { AgentService } from "./agentService";
import type { AgentConfig } from "./agentService";
import type { AgentStatus } from "../shared/agentProtocol";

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

console.log(`[electron] isPackaged: ${isPackaged}`);
console.log(`[electron] __dirname: ${__dirname}`);

// In production (packaged) the Python source lives in extraResources
// at process.resourcesPath; in dev it's relative to the project root.
function findProjectRoot(): string {
  if (isPackaged) return process.resourcesPath;

  // Walk up from __dirname looking for package.json.
  // With forge, __dirname = .vite/build/, so we need to go up 2 levels.
  let dir = __dirname;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(dir, "package.json"))) {
      return dir;
    }
    dir = path.resolve(dir, "..");
  }
  return path.resolve(__dirname, "..");
}

const PROJECT_ROOT = findProjectRoot();
const STATE_FILE = path.join(app.getPath("userData"), "window-state.json");

console.log(`[electron] PROJECT_ROOT: ${PROJECT_ROOT}`);

/* ------------------------------------------------------------------ */
/*  App icon resolution                                               */
/* ------------------------------------------------------------------ */

function resolveAppIcon(): string | undefined {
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
  return undefined;
}

const APP_ICON = resolveAppIcon();

function resolveDataDir(): string {
  const xdgDataHome =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  return process.env.PAPER_VAULT_DATA_DIR || path.join(xdgDataHome, "paper-vault");
}

/**
 * Discovery file for external clients (CLI, MCP).  The path rules mirror
 * ``backend/paper_vault/instance.py``; keep the two in sync.
 */
function resolveInstanceStateFile(): string {
  return instanceFilePath(process.env, os.homedir(), process.platform);
}

const instanceFs: InstanceFileSystem = {
  mkdirSync: (target, options) => fs.mkdirSync(target, options),
  writeFileSync: (target, data, options) =>
    fs.writeFileSync(target, data, options),
  renameSync: (from, to) => fs.renameSync(from, to),
  chmodSync: (target, mode) => fs.chmodSync(target, mode),
  unlinkSync: (target) => fs.unlinkSync(target),
};

function writeInstanceFile(): void {
  const target = resolveInstanceStateFile();
  const payload: InstancePayload = {
    schema: 1,
    app: "paper-vault",
    version: app.getVersion(),
    pid: process.pid,
    api_url: `http://127.0.0.1:${apiPort}`,
    api_token: apiToken,
    data_dir: resolveDataDir(),
    started_at: new Date().toISOString(),
  };
  try {
    writeInstanceFileAt(target, path.dirname(target), payload, instanceFs);
  } catch (err) {
    console.error(
      "[electron] Failed to write instance file:",
      (err as Error).message,
    );
  }
}

function removeInstanceFile(): void {
  removeInstanceFileAt(resolveInstanceStateFile(), instanceFs);
}

let mainWindow: BrowserWindow | null = null;
let pythonProcess: ChildProcess | null = null;
let apiPort = 0;
const apiToken = randomBytes(32).toString("hex");

/* ------------------------------------------------------------------ */
/*  In-app agent (Pi RPC child process)                               */
/* ------------------------------------------------------------------ */

let agentService: AgentService | null = null;

/**
 * Read the `agent` section of `config.json`.
 *
 * The panel is configured the same way as the rest of the app: one JSON file
 * the user already edits. Missing or unreadable means "use Pi's defaults".
 */
function readAgentConfig(): AgentConfig {
  const candidates = [
    process.env.PAPER_VAULT_CONFIG_PATH,
    path.join(PROJECT_ROOT, "config.json"),
    path.join(os.homedir(), ".config", "paper-vault", "config.json"),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, "utf-8")) as {
        agent?: Record<string, unknown>;
      };
      const agent = raw.agent ?? {};
      return {
        piCli: typeof agent.pi_cli === "string" ? agent.pi_cli : null,
        model: typeof agent.model === "string" ? agent.model : null,
        thinkingLevel:
          typeof agent.thinking_level === "string" ? agent.thinking_level : null,
      };
    } catch {
      // Try the next location; a missing config file is the normal case.
    }
  }
  return {};
}

/** Lazy singleton: no child process is spawned until the panel is opened. */
function getAgentService(): AgentService {
  if (!agentService) {
    agentService = new AgentService({
      dataDir: resolveDataDir(),
      projectRoot: PROJECT_ROOT,
      platform: process.platform,
      config: readAgentConfig(),
      onRecord: (record) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("agent:record", record);
        }
      },
      onStatus: (status: AgentStatus) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("agent:status", status);
        }
      },
      // Without a window nobody can answer a confirmation: refuse it at once
      // instead of letting Pi wait for the timeout.
      hasRenderer: () => Boolean(mainWindow && !mainWindow.isDestroyed()),
    });
  }
  return agentService;
}

/**
 * Stable token for the bundled browser extension.
 *
 * The extension cannot know the per-launch `apiToken`, and asking the user to
 * re-pair after every restart would make it useless, so the shell persists one
 * token and the backend accepts it for `/api/extension/*` alone
 * (see `backend/paper_vault/api.py`).
 */
const EXTENSION_TOKEN_FILE = path.join(
  app.getPath("userData"),
  "extension-token",
);

function loadOrCreateExtensionToken(): string {
  try {
    const existing = fs.readFileSync(EXTENSION_TOKEN_FILE, "utf-8").trim();
    if (existing.length >= 32) return existing;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error(
        "[electron] Cannot read the extension token, minting a new one:",
        (err as Error).message,
      );
    }
  }
  const token = randomBytes(32).toString("hex");
  try {
    fs.mkdirSync(path.dirname(EXTENSION_TOKEN_FILE), { recursive: true });
    fs.writeFileSync(EXTENSION_TOKEN_FILE, token + "\n", { mode: 0o600 });
  } catch (err) {
    // An unwritable userData directory still yields a working (if per-launch)
    // token: the extension simply has to be re-paired next start.
    console.error(
      "[electron] Failed to persist the extension token:",
      (err as Error).message,
    );
  }
  return token;
}

const extensionToken = loadOrCreateExtensionToken();

// Hand the token to the preload script over IPC instead of the renderer
// command line: `--api-token=...` is visible in `ps` / /proc to other local
// users.  The preload reads it synchronously during window creation.
ipcMain.on("get-api-token", (event) => {
  if (!isMainWindowSender(event)) {
    event.returnValue = {};
    return;
  }
  event.returnValue = { apiToken };
});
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
    writeFileAtomicSync(STATE_FILE, JSON.stringify(state, null, 2));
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

/** Whether *port* can be bound on the loopback interface right now. */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * Return a free loopback port, trying *preferred* first.
 *
 * The packaged app passes the extension's known ports
 * (`shared/extension.ts`) so the browser extension can find the backend
 * without probing the whole ephemeral range; an arbitrary port is the
 * fallback when all of them are taken.
 */
function findFreePort(preferred: number[] = []): Promise<number> {
  return (async () => {
    for (const port of preferred) {
      if (await isPortFree(port)) return port;
    }
    return new Promise<number>((resolve, reject) => {
      const server = net.createServer();
      server.listen(0, "127.0.0.1", () => {
        const port = (server.address() as net.AddressInfo).port;
        server.close(() => resolve(port));
      });
      server.on("error", reject);
    });
  })();
}

/* ------------------------------------------------------------------ */
/*  Wait for an HTTP endpoint to return 200                           */
/* ------------------------------------------------------------------ */

function waitForURL200(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let finished = false;

    const finishOk = (): void => {
      if (finished) return;
      finished = true;
      resolve();
    };

    const attempt = (): void => {
      if (finished) return;
      if (probeTimedOut(Date.now() - startedAt)) {
        reject(new Error(`Timed out waiting for ${url}`));
        return;
      }

      let scheduled = false;
      const retry = (): void => {
        if (finished || scheduled) return;
        scheduled = true;
        setTimeout(() => {
          scheduled = false;
          attempt();
        }, probeDelay(Date.now() - startedAt));
      };

      const req = http.get(
        url,
        { headers: { "X-Paper-Vault-Token": apiToken } },
        (res) => {
          res.resume();
          if (res.statusCode === 200) {
            finishOk();
          } else {
            req.destroy();
            retry();
          }
        },
      );
      req.on("error", () => {
        req.destroy();
        retry();
      });
      req.setTimeout(2000, () => {
        req.destroy();
        retry();
      });
    };

    attempt();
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
  return resolvePythonCommand(PROJECT_ROOT, process.platform, (candidate) =>
    fs.existsSync(candidate),
  );
}

async function startPythonBackend(): Promise<void> {
  // Both modes prefer the extension's known port range so the browser
  // extension finds the backend without a scan, and fall back to an arbitrary
  // free port when the range is taken.  The renderer reaches the backend
  // through the absolute --api-port URL injected by preload, so nothing needs
  // a fixed port here — and a fixed one collided with other local services.
  apiPort = await findFreePort(EXTENSION_PORT_CANDIDATES);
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
    const dataDir = resolveDataDir();
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PAPER_VAULT_DATA_DIR: dataDir,
      PAPER_VAULT_LOCAL_DATA_DIR: dataDir,
      PAPER_VAULT_API_TOKEN: apiToken,
      // Stable token for the browser extension (see extensionToken above).
      PAPER_VAULT_EXTENSION_TOKEN: extensionToken,
      // In packaged builds, pass the correct version from Electron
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

    // NOTE: do not treat the "Uvicorn running on" log line as readiness.
    // In dev mode uvicorn runs with --reload, and the reloader *parent*
    // process prints that line before it even spawns the child server, so
    // resolving on it opens the window while the app is still running its
    // startup (repository init) and the renderer's first API calls fail
    // with "Failed to fetch". Readiness is decided solely by the HTTP probe
    // below, which only answers 200 once the serving child is up.
    const onData = (data: Buffer): void => {
      const text = data.toString().trimEnd();
      if (text) console.log(`[python] ${text}`);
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
        const error = new Error(
          `Python process exited with code ${code} (signal ${signal})`,
        ) as Error & { retryable?: boolean };
        // An early exit is safe to retry with a fresh port; a timeout is not.
        error.retryable = true;
        reject(error);
      } else {
        // The window is already open against a now-dead backend; tell the
        // renderer instead of letting every request fail silently.
        pythonProcess = null;
        if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("backend-exited", { code, signal });
        }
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

async function startBackendWithRetry(): Promise<void> {
  // Both modes pick a fresh free port per attempt, so an early exit (e.g. the
  // port was grabbed between the probe and uvicorn's bind) is worth retrying.
  const attempts = 3;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await startPythonBackend();
      return;
    } catch (err) {
      lastError = err;
      const retryable = (err as { retryable?: boolean }).retryable === true;
      if (!shouldRetryBackendStart(retryable, attempt, attempts)) break;
      console.warn(
        `[electron] backend start attempt ${attempt} failed; retrying with a new port`,
      );
    }
  }
  throw lastError;
}

/* ------------------------------------------------------------------ */
/*  CSP header generation                                            */
/* ------------------------------------------------------------------ */

function makeCSP(devServerUrl?: string): string[] {
  const viteWSPort = devServerUrl ? new URL(devServerUrl).port : "";
  const wsDirective = viteWSPort ? `ws://127.0.0.1:${viteWSPort} ` : "";
  // Vite's dev server needs inline bootstrap scripts; packaged builds do not.
  const scriptDirective = devServerUrl
    ? "script-src 'self' 'unsafe-inline'; "
    : "script-src 'self'; ";
  return [
    "default-src 'self'; " +
      scriptDirective +
      "style-src 'self' 'unsafe-inline'; " +
      "base-uri 'self'; " +
      `connect-src 'self' ${wsDirective}http://127.0.0.1:${apiPort}; ` +
      "img-src 'self' data: blob:; " +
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
  const viteDevUrl = process.env.VITE_DEV_SERVER_URL;
  const devUrl = viteDevUrl || "http://localhost:5173";
  // Packaged builds load the renderer over file://; keep the set of "internal"
  // file URLs bounded to the renderer directory rather than trusting any
  // file: path.
  const rendererDir = path.resolve(__dirname, "..", "renderer");

  console.log(`[electron] VITE_DEV_SERVER_URL: ${viteDevUrl}`);
  console.log(`[electron] isPackaged: ${isPackaged}`);

  function isInternalURL(url: string): boolean {
    try {
      const parsed = new URL(url);
      // The app's own backend port (picked at startup in both modes). Only
      // that exact port counts as internal, not every local port.
      if (
        parsed.protocol === "http:" &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
        parsed.port === String(apiPort)
      ) {
        return true;
      }
      // The Vite dev server (dev mode only).  A packaged build must never
      // treat localhost:5173 as internal: any local process could serve a page
      // that would inherit the preload bridge and API token.
      if (!isPackaged && parsed.origin === new URL(devUrl).origin) {
        return true;
      }
      // The packaged renderer's own files, and nothing else under file:.
      if (parsed.protocol === "file:") {
        const filePath = decodeURIComponent(parsed.pathname);
        return isPathWithinDir(filePath, rendererDir);
      }
      return false;
    } catch {
      return false;
    }
  }

  // Handing an arbitrary URL to shell.openExternal lets a page launch local
  // handlers (file:, mailto:, custom schemes). Restrict it to real web URLs.
  function openExternalSafe(url: string): void {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        console.warn(
          `[electron] Refusing to open external URL (scheme ${parsed.protocol}): ${url}`,
        );
        return;
      }
    } catch {
      console.warn(`[electron] Refusing to open invalid external URL: ${url}`);
      return;
    }
    shell
      .openExternal(url)
      .catch((err) => console.error(`[electron] openExternal failed: ${err}`));
  }

  const windowOpts: Electron.BrowserWindowConstructorOptions = {
    width: 1400,
    height: 900,
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.cjs"),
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

  // The renderer closes the active paper tab on Ctrl+W (its global keydown
  // handler), but keydown events inside the pdf.js iframe never propagate to
  // the renderer's document/window. Intercept the shortcut at the
  // webContents level, which fires regardless of which frame has focus, and
  // ask the renderer to close the active tab (it still decides whether a
  // closeable tab is actually active). preventDefault() also stops the
  // keydown from reaching the page, so the pdf.js iframe never sees it.
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (
      input.type === "keyDown" &&
      input.key.toLowerCase() === "w" &&
      (input.control || input.meta)
    ) {
      event.preventDefault();
      mainWindow?.webContents.send("app:close-active-tab");
    }
  });

  // Log any renderer process errors
  mainWindow.webContents.on("console-message", (_event, level, message) => {
    console.log(`[renderer] ${message}`);
  });

  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription) => {
      console.error(
        `[electron] Page load failed: ${errorCode} ${errorDescription}`,
      );
    },
  );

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
      openExternalSafe(url);
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isInternalURL(url)) {
      return { action: "allow" };
    }
    openExternalSafe(url);
    return { action: "deny" };
  });

  if (saved?.isMaximized) {
    mainWindow.maximize();
  }

  if (isPackaged) {
    // In production, the renderer is inside the app package
    const indexHtml = path.join(__dirname, "..", "renderer", "index.html");
    console.log(`[electron] Loading production file: ${indexHtml}`);
    // The dev branch injects a CSP; packaged builds previously had none.
    // Reuse makeCSP() with no dev-server URL so no ws:// origin is allowed.
    // NOTE: webRequest.onHeadersReceived may not fire for file:// in every
    // Electron version; if it does not, this is a no-op (no worse than before).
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
    mainWindow.loadFile(
      indexHtml,
      saved?.hash ? { hash: saved.hash.replace(/^#/, "") } : undefined,
    );
  } else {
    // In dev mode, use the Vite dev server URL.
    // Forge's Vite plugin should set VITE_DEV_SERVER_URL, but as a
    // fallback we default to http://localhost:5173.
    console.log(`[electron] Loading dev URL: ${devUrl}`);
    mainWindow.webContents.session.webRequest.onHeadersReceived(
      (details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": makeCSP(devUrl),
          },
        });
      },
    );

    const hash = saved?.hash ?? "";
    mainWindow.loadURL(`${devUrl}${hash}`);
  }

  // DevTools can be opened manually via the Electron menu or F12.
  // Intentionally not auto-opening here to avoid focus-stealing on startup.

  mainWindow.on("close", async (e) => {
    if (isQuitting) {
      return;
    }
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

    if (process.platform === "darwin") {
      // macOS keeps the app (and its backend) running after the last window
      // closes; "activate" recreates the window. Reset the flag so the next
      // window's close handler can save state and run again.
      isQuitting = false;
    } else {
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

function isAllowedDataPath(filePath: unknown): boolean {
  if (typeof filePath !== "string" || !filePath) {
    return false;
  }
  const roots = new Set<string>([resolveDataDir()]);
  const localDataDir = process.env.PAPER_VAULT_LOCAL_DATA_DIR;
  if (localDataDir) {
    roots.add(localDataDir);
  }
  return [...roots].some((root) => isPathInside(filePath, root));
}

/** Only the app's own renderer may invoke filesystem/UI IPC handlers. */
function isMainWindowSender(event: { sender: unknown }): boolean {
  return Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents,
  );
}

ipcMain.handle("show-item-in-folder", async (event, filePath: string) => {
  if (!isMainWindowSender(event)) return;
  if (!isAllowedDataPath(filePath)) {
    console.warn(`[electron] Refusing to reveal path outside data dir: ${filePath}`);
    return;
  }
  shell.showItemInFolder(filePath);
});

ipcMain.handle("open-file", async (event, filePath: string) => {
  if (!isMainWindowSender(event)) return;
  if (!isAllowedDataPath(filePath)) {
    console.warn(`[electron] Refusing to open path outside data dir: ${filePath}`);
    return;
  }
  try {
    // Resolve symlinks, then only open regular files: a link or device node
    // inside the data dir must not launch an executable or a special file.
    const real = fs.realpathSync(filePath);
    if (!fs.lstatSync(real).isFile()) return;
    await shell.openPath(real);
  } catch {
    console.warn(`[electron] Refusing to open unreadable path: ${filePath}`);
  }
});

ipcMain.handle("open-folder", async (event, folderPath: string) => {
  if (!isMainWindowSender(event)) return;
  if (!isAllowedDataPath(folderPath)) {
    console.warn(`[electron] Refusing to open folder outside data dir: ${folderPath}`);
    return;
  }
  try {
    // Same rule as open-file: resolve symlinks and open only a directory.
    const real = fs.realpathSync(folderPath);
    if (!fs.lstatSync(real).isDirectory()) return;
    await shell.openPath(real);
  } catch {
    console.warn(`[electron] Refusing to open unreadable folder: ${folderPath}`);
  }
});

ipcMain.handle("open-folder-dialog", async (event, defaultPath?: string) => {
  if (!isMainWindowSender(event)) return null;
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory"],
    defaultPath,
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle("open-file-dialog", async (event, defaultPath?: string) => {
  if (!isMainWindowSender(event)) return [];
  const result = await dialog.showOpenDialog({
    properties: ["openFile", "multiSelections"],
    defaultPath,
  });
  if (result.canceled || !result.filePaths.length) return [];

  // Read asynchronously (the handler already runs off the UI thread) and
  // enforce a size budget before buffering anything: the renderer receives
  // base64 over IPC, which costs roughly 4/3 of the file size again.
  const files: { name: string; dir: string; data: string }[] = [];
  const skipped: string[] = [];
  let total = 0;
  for (const filePath of result.filePaths) {
    try {
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || !attachmentWithinLimits(stat.size, total)) {
        skipped.push(path.basename(filePath));
        continue;
      }
      total += stat.size;
      const data = await fs.promises.readFile(filePath);
      files.push({
        name: path.basename(filePath),
        dir: path.dirname(filePath),
        data: data.toString("base64"),
      });
    } catch {
      skipped.push(path.basename(filePath));
    }
  }

  if (skipped.length > 0) {
    const perFile = Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024);
    const perBatch = Math.round(MAX_ATTACHMENT_BATCH_BYTES / 1024 / 1024);
    await dialog.showMessageBox({
      type: "warning",
      message: "Some files were skipped",
      detail:
        `Each file may be at most ${perFile} MB and the batch at most ` +
        `${perBatch} MB. Skipped:\n${skipped.join("\n")}`,
    });
  }

  return files;
});

/* ------------------------------------------------------------------ */
/*  Browser extension                                                 */
/* ------------------------------------------------------------------ */

/** Directory the unpacked extension is staged into (``chrome://extensions``). */
function extensionInstallDir(): string {
  return path.join(resolveDataDir(), "chrome-extension");
}

/** The copy of the extension that ships with this installation. */
function extensionSourceDir(): string {
  return path.join(PROJECT_ROOT, "chrome-extension");
}

function extensionInstalled(): boolean {
  return fs.existsSync(path.join(extensionInstallDir(), "manifest.json"));
}

/**
 * Stage the bundled extension for Chrome's "load unpacked" dialog.
 *
 * The copy/pair sequence lives in `shared/extension.ts` so it can be tested
 * without Electron; `pairing.json` carries the port this launch picked plus the
 * stable extension token, so a freshly loaded copy connects immediately.
 */
function installExtension(): Promise<StageResult> {
  const source = extensionSourceDir();
  const target = extensionInstallDir();
  return stageExtension(
    {
      exists: (filePath) => fs.existsSync(filePath),
      mkdir: async (dirPath, options) => {
        await fs.promises.mkdir(dirPath, options);
      },
      cp: async (from, to, copyOptions) => {
        await fs.promises.cp(from, to, copyOptions);
      },
      writeFile: async (filePath, data, writeOptions) => {
        await fs.promises.writeFile(filePath, data, writeOptions);
      },
    },
    {
      source,
      sourceManifest: path.join(source, "manifest.json"),
      target,
      pairingPath: path.join(target, PAIRING_FILE),
      pairing: {
        api_url: `http://127.0.0.1:${apiPort}`,
        token: extensionToken,
        ports: EXTENSION_PORT_CANDIDATES,
      },
    },
  );
}

/** What the renderer's "browser extension" dialog needs to show. */
ipcMain.handle("get-extension-info", async (event) => {
  if (!isMainWindowSender(event)) return null;
  return {
    token: extensionToken,
    apiUrl: `http://127.0.0.1:${apiPort}`,
    installDir: extensionInstallDir(),
    installed: extensionInstalled(),
    ports: EXTENSION_PORT_CANDIDATES,
  };
});

ipcMain.handle("install-extension", async (event) => {
  if (!isMainWindowSender(event)) {
    return { ok: false, path: "", error: "Not allowed" };
  }
  return installExtension();
});

/**
 * Open an in-app window for the user to sign in to a publisher site.
 *
 * The window uses a dedicated in-memory session (``auth-download`` partition)
 * so login cookies land in Electron's cookie jar without being affected by
 * the main session's dev-mode CSP injection. When the user closes the window,
 * the session cookies (including HttpOnly ones) are returned to the renderer,
 * which stores them for the Python downloader.
 */
ipcMain.handle("open-auth-window", async (event, url: string) => {
  if (!isMainWindowSender(event)) return [];
  return new Promise((resolve) => {
    if (!url || typeof url !== "string") {
      resolve([]);
      return;
    }

    let target: URL;
    try {
      target = new URL(url);
    } catch {
      resolve([]);
      return;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      resolve([]);
      return;
    }
    const targetUrl = target.toString();
    const targetHost = target.hostname;

    const authWindow = new BrowserWindow({
      width: 1000,
      height: 800,
      parent: mainWindow ?? undefined,
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        // Use a dedicated in-memory session: in dev mode the main window's
        // session injects a strict CSP (makeCSP) into every response, which
        // would blank out external publisher pages. A separate partition
        // also keeps login cookies out of the main session.
        partition: "auth-download",
      },
    });
    // Capture the session while the window is still alive; after "closed"
    // the webContents is destroyed and no longer reachable.
    const authSession = authWindow.webContents.session;

    // The sign-in window only renders publisher pages; camera, microphone,
    // geolocation, and notifications are never needed.
    authSession.setPermissionRequestHandler((_wc, _permission, callback) => {
      callback(false);
    });
    authSession.setPermissionCheckHandler(() => false);

    // The custom application menu has no Ctrl+W accelerator (the main window
    // uses Ctrl+W to close the active paper tab), so the sign-in window would
    // otherwise have no keyboard shortcut to close it. Intercept Ctrl+W here
    // and close only this window; the main window's behavior is untouched.
    authWindow.webContents.on("before-input-event", (event, input) => {
      if (
        input.type === "keyDown" &&
        input.key.toLowerCase() === "w" &&
        (input.control || input.meta)
      ) {
        event.preventDefault();
        authWindow.close();
      }
    });

    // Chromium does not honour the shell's http(s)_proxy/ALL_PROXY env vars
    // (urllib in the Python backend does), so on proxy-only networks the
    // sign-in window would load nothing and stay blank. Apply the same
    // proxy to the auth session, and drop the "Electron" token from the
    // user agent so publisher sites do not serve a blank page to it.
    const proxyRules =
      process.env.ALL_PROXY ||
      process.env.all_proxy ||
      process.env.HTTPS_PROXY ||
      process.env.https_proxy ||
      process.env.HTTP_PROXY ||
      process.env.http_proxy;
    const proxyReady = proxyRules
      ? authSession.setProxy({
          proxyRules,
          proxyBypassRules: "<local>",
        }).catch((err) =>
          console.error(`[electron] Auth session setProxy failed: ${err}`),
        )
      : Promise.resolve();
    const ua = authWindow.webContents
      .getUserAgent()
      .replace(/\sElectron\/[\d.]+/, "");
    authWindow.webContents.setUserAgent(ua);

    let settled = false;
    let checkTimer: NodeJS.Timeout | null = null;
    // Baseline cookie fingerprint taken once the initial page has loaded.
    // New cookies appearing after that are treated as a successful sign-in.
    // Recorded only once: later navigations (e.g. the login redirect back
    // to the article) must not reset the baseline or the new login cookies
    // would no longer look "new".
    let baselineSet = false;
    let initialCookies: string[] = [];
    let stableCount = 0;

    const fingerprint = (cookies: Electron.Cookie[]): string[] =>
      cookies.map((c) => `${c.domain}:${c.name}=${c.value}`).sort();

    const finish = () => {
      if (settled) return;
      settled = true;
      if (checkTimer) clearInterval(checkTimer);
      authSession.cookies
        .get({ url: targetUrl })
        .then((cookies) => {
          resolve(
            cookies
              .filter((c) => {
                const d = (c.domain || "").replace(/^\./, "").toLowerCase();
                // Return only cookies for the requested publisher host.
                return (
                  d !== "" &&
                  d !== "localhost" &&
                  !d.startsWith("127.0.0.1") &&
                  !d.endsWith(".local") &&
                  cookieMatchesHost(d, targetHost)
                );
              })
              .map((c) => ({
                name: c.name,
                value: c.value,
                domain: c.domain,
                path: c.path,
                secure: c.secure,
              })),
          );
        })
        .catch(() => resolve([]));
    };

    authWindow.webContents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame) return;
        console.error(
          `[electron] Auth window failed to load ${validatedURL}: ` +
            `${errorCode} ${errorDescription}`,
        );
        // Replace the blank window with an actionable message: the site may
        // be unreachable from this machine or block the embedded browser.
        // The user can still open the URL in their system browser, sign in,
        // then close this window to continue.
        const host = (() => {
          try {
            return new URL(validatedURL || url).host;
          } catch {
            return validatedURL || url;
          }
        })();
        const html =
          `<!doctype html><html><head><meta charset="utf-8">` +
          `<style>body{font-family:system-ui,sans-serif;margin:40px;color:#333;` +
          `line-height:1.6}code{background:#f4f4f4;padding:2px 6px;border-radius:4px}` +
          `</style></head><body>` +
          `<h2>Unable to open the sign-in page</h2>` +
          `<p>Failed to load <code>${host}</code> ` +
          `(error ${errorCode}: ${errorDescription}).</p>` +
          `<p>This usually means the site is unreachable from this machine ` +
          `(proxy/firewall) or blocks the embedded browser. Open the URL in ` +
          `your system browser, sign in there, then close this window to ` +
          `continue.</p></body></html>`;
        authWindow
          .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
          .catch(() => {});
      },
    );

    // Baseline cookie state once the initial page has loaded (once only)
    authWindow.webContents.on("did-finish-load", async () => {
      if (baselineSet) return;
      baselineSet = true;
      try {
        const cookies = await authSession.cookies.get({});
        initialCookies = fingerprint(cookies);
      } catch {
        // ignore
      }
    });

    // Landing directly on a PDF means the sign-in worked — close now
    authWindow.webContents.on("did-navigate", (_event, navUrl) => {
      if (/\.pdf(\?|#|$)/i.test(navUrl)) {
        authWindow.close();
      }
    });

    // Poll for new cookies: a login usually sets a session cookie, so two
    // consecutive samples with cookies not present in the baseline mean the
    // user signed in — close the window and let the downloader retry.
    checkTimer = setInterval(async () => {
      if (settled) return;
      try {
        const cookies = await authSession.cookies.get({});
        const current = fingerprint(cookies);
        if (initialCookies.length > 0) {
          const newCookies = current.filter(
            (c) => !initialCookies.includes(c),
          );
          if (newCookies.length > 0) {
            stableCount += 1;
            if (stableCount >= 2) {
              authWindow.close();
            }
          } else {
            stableCount = 0;
          }
        }
      } catch {
        // ignore
      }
    }, 1200);

    // Keep a hint title so the user knows to close the window after login
    authWindow.on("page-title-updated", (event) => event.preventDefault());
    authWindow.setTitle("Sign in, then close this window to continue");

    // Start from a clean cookie jar: the partition session lives for the
    // whole app, so a previous sign-in would otherwise make the baseline
    // already contain the auth cookies and the new-cookie auto-close
    // detection would never fire on later attempts.
    proxyReady
      .then(() => authSession.clearStorageData({ storages: ["cookies"] }))
      .then(() =>
        authWindow.loadURL(targetUrl).catch((err) => {
          console.error(`[electron] Auth window failed to load ${targetUrl}: ${err}`);
        }),
      )
      .catch((err) => {
        console.error(`[electron] Auth window init failed: ${err}`);
        authWindow.close();
      });

    authWindow.on("closed", finish);
  });
});

ipcMain.handle("capture-window", async (event) => {
  if (!isMainWindowSender(event)) return null;
  return captureWindowPayload(mainWindow);
});

ipcMain.handle("focus-window", async (event) => {
  if (!isMainWindowSender(event)) return false;
  return focusWindow(mainWindow);
});

ipcMain.handle("quit-app", async (event) => {
  if (!isMainWindowSender(event)) return;
  app.quit();
});

/* ------------------------------------------------------------------ */
/*  Agent panel IPC                                                   */
/* ------------------------------------------------------------------ */

ipcMain.handle("agent:start", async (event) => {
  if (!isMainWindowSender(event)) return null;
  return getAgentService().start();
});

ipcMain.handle("agent:status", async (event) => {
  if (!isMainWindowSender(event)) return null;
  return agentService?.getStatus() ?? { state: "stopped" };
});

ipcMain.handle("agent:prompt", async (event, text: unknown) => {
  if (!isMainWindowSender(event)) return false;
  if (typeof text !== "string" || text.trim().length === 0) return false;
  const service = getAgentService();
  const status = await service.start();
  if (status.state === "error") return false;
  return service.prompt(text);
});

ipcMain.handle(
  "agent:extension-response",
  async (event, id: unknown, confirmed: unknown) => {
    if (!isMainWindowSender(event)) return false;
    if (typeof id !== "string" || id.length === 0) return false;
    agentService?.answerDialog(id, confirmed === true);
    return true;
  },
);

ipcMain.handle("agent:abort", async (event) => {
  if (!isMainWindowSender(event)) return false;
  agentService?.abort();
  return true;
});

ipcMain.handle("agent:messages", async (event) => {
  if (!isMainWindowSender(event)) return [];
  try {
    return await getAgentService().getMessages();
  } catch {
    return [];
  }
});

ipcMain.handle("agent:sessions", async (event) => {
  if (!isMainWindowSender(event)) return [];
  return getAgentService().listSessions();
});

ipcMain.handle("agent:open-session", async (event, sessionPath: unknown) => {
  if (!isMainWindowSender(event)) return null;
  if (typeof sessionPath !== "string" || sessionPath.length === 0) return null;
  try {
    const service = getAgentService();
    await service.start();
    return await service.openSession(sessionPath);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle("agent:new-session", async (event) => {
  if (!isMainWindowSender(event)) return null;
  const service = getAgentService();
  await service.start();
  service.newSession();
  return service.getStatus();
});

ipcMain.handle("agent:stop", async (event) => {
  if (!isMainWindowSender(event)) return false;
  agentService?.stop();
  return true;
});

const UI_STATE_FILE = path.join(app.getPath("userData"), "ui-state.json");

ipcMain.handle(
  "save-ui-state",
  async (event, key: string, data: unknown) => {
    if (!isMainWindowSender(event) || !isUiStateKey(key)) return false;
    return saveUiStateKey(UI_STATE_FILE, key, data);
  },
);

ipcMain.handle("load-ui-state", async (event, key: string) => {
  if (!isMainWindowSender(event) || !isUiStateKey(key)) return null;
  return loadUiStateKey(UI_STATE_FILE, key);
});

/* ------------------------------------------------------------------ */
/*  Application menu                                                   */
/* ------------------------------------------------------------------ */

/**
 * Build the application menu.
 *
 * The default Electron menu binds CmdOrCtrl+W to File > Close Window,
 * which closes the BrowserWindow and triggers ``app.quit()`` in this
 * single-window app — but Ctrl+W is meant to close only the current paper
 * tab (handled in the renderer). The explicit menu therefore omits the
 * File > Close item while keeping the standard Edit/View roles, which on
 * Linux/Windows are what make copy/paste shortcuts work. Quitting stays on
 * Ctrl+Q (renderer also handles it via ``quitApp``).
 */
function buildAppMenu(): Menu {
  const isMac = process.platform === "darwin";
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [{ role: "quit", accelerator: "CmdOrCtrl+Q" }],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        ...(isMac
          ? [{ role: "zoom" as const }, { role: "front" as const }]
          : []),
      ],
    },
    ...(isMac ? [] : [{ role: "help" as const }]),
  ];
  return Menu.buildFromTemplate(template);
}

/* ------------------------------------------------------------------ */
/*  Cleanup child processes                                           */
/* ------------------------------------------------------------------ */

function cleanup(): void {
  if (agentService) {
    agentService.stop();
    agentService = null;
  }
  if (pythonProcess) {
    pythonProcess.kill();
    pythonProcess = null;
  }
  removeInstanceFile();
}

/* ------------------------------------------------------------------ */
/*  App lifecycle                                                     */
/* ------------------------------------------------------------------ */

app.setName("paper-vault");

// Enforce a single running instance. Two instances would share one data
// directory and race on labels.json / files.json / index.db, losing writes.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

app.on("second-instance", () => {
  if (!mainWindow) {
    const scaleFactor = detectScaleFactorFromScreen();
    createWindow(scaleFactor);
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();
});

app
  .whenReady()
  .then(async () => {
    // A second instance failed to get the lock and is quitting; never start
    // a backend or a window for it.
    if (!gotSingleInstanceLock) {
      return;
    }

    const scaleFactor = detectScaleFactorFromScreen();

    // Replace the default menu (which binds Ctrl+W to Close Window) so
    // that Ctrl+W reaches the renderer and only closes the active paper tab.
    Menu.setApplicationMenu(buildAppMenu());

    console.log("[electron] Starting Python backend...");
    await startBackendWithRetry();

    if (!isPackaged) {
      console.log(
        `[electron] Vite dev server will be loaded from localhost:5173`,
      );
    }

    // Written before the window loads: the Vite dev proxy resolves the backend
    // port from this file (the packaged renderer does not need it).
    writeInstanceFile();

    console.log("[electron] Creating window...");
    createWindow(scaleFactor);
  })
  .catch((err) => {
    console.error("[electron] Fatal error during startup:", err);
    // Surface the failure instead of exiting silently; the most common cause
    // in a packaged build is a missing `uv` (or no network on first launch).
    dialog.showErrorBox(
      "Paper Vault could not start",
      `The backend could not be started.\n\n${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    cleanup();
    app.quit();
  });

app.on("window-all-closed", () => {
  // Do NOT kill the backend here: on macOS the app keeps running with no
  // window, and "activate" recreates the window expecting a live backend.
  // cleanup() still runs on before-quit and on the startup-failure path,
  // and it is idempotent, so the extra call here is not needed.
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  cleanup();
});

app.on("activate", () => {
  if (mainWindow === null) {
    const scaleFactor = detectScaleFactorFromScreen();
    createWindow(scaleFactor);
  }
});
