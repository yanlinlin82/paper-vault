"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const fs_1 = __importDefault(require("fs"));
const child_process_1 = require("child_process");
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const http_1 = __importDefault(require("http"));
const net_1 = __importDefault(require("net"));
const isPackaged = electron_1.app.isPackaged;
// In production (packaged) the Python source lives in extraResources
// at process.resourcesPath; in dev it's relative to the project root.
function findProjectRoot() {
    if (isPackaged)
        return process.resourcesPath;
    // Determine project root by walking up from __dirname.
    // - tsx dev mode: __dirname = electron/
    // - Compiled dist/main.js: __dirname = electron/dist/
    let dir = __dirname;
    for (let i = 0; i < 3; i++) {
        if (fs_1.default.existsSync(path_1.default.join(dir, "package.json"))) {
            return dir;
        }
        dir = path_1.default.resolve(dir, "..");
    }
    return path_1.default.resolve(__dirname, "..");
}
const PROJECT_ROOT = findProjectRoot();
const FRONTEND_DIR = path_1.default.join(PROJECT_ROOT, "frontend");
const STATE_FILE = path_1.default.join(electron_1.app.getPath("userData"), "window-state.json");
// Dynamically assigned port for the Vite dev server, set after finding a free port.
let vitePort = 0;
/* ------------------------------------------------------------------ */
/*  App icon resolution                                               */
/* ------------------------------------------------------------------ */
const APP_ROOT = path_1.default.resolve(__dirname, "..");
function resolveAppIcon() {
    const candidates = [
        path_1.default.join(APP_ROOT, "assets", "icon.png"),
        path_1.default.join(APP_ROOT, "assets", "icon.icns"),
        path_1.default.join(APP_ROOT, "assets", "icon.ico"),
    ];
    for (const candidate of candidates) {
        if (fs_1.default.existsSync(candidate)) {
            return candidate;
        }
    }
    return undefined;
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
        if (fs_1.default.existsSync(STATE_FILE)) {
            return JSON.parse(fs_1.default.readFileSync(STATE_FILE, "utf-8"));
        }
    }
    catch (e) {
        console.error("[electron] Failed to load window state:", e.message);
    }
    return null;
}
function saveWindowState(state) {
    try {
        fs_1.default.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
    }
    catch (e) {
        console.error("[electron] Failed to save window state:", e.message);
    }
}
/* ------------------------------------------------------------------ */
/*  Find a free TCP port                                              */
/* ------------------------------------------------------------------ */
function findFreePort() {
    return new Promise((resolve, reject) => {
        const server = net_1.default.createServer();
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
            const req = http_1.default.get(url, (res) => {
                res.resume();
                if (res.statusCode === 200) {
                    resolve();
                }
                else {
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
function resolvePythonCmd() {
    const venvPython = path_1.default.join(PROJECT_ROOT, ".venv", "bin", "python3");
    if (fs_1.default.existsSync(venvPython)) {
        return { cmd: venvPython, args: ["-m", "uvicorn"] };
    }
    const cmd = process.platform === "win32" ? "uv.cmd" : "uv";
    return { cmd, args: ["run", "--extra", "server", "python", "-m", "uvicorn"] };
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
        // Default: XDG_DATA_HOME/paper-vault (typically ~/.local/share/paper-vault)
        const xdgDataHome = process.env.XDG_DATA_HOME || path_1.default.join(os_1.default.homedir(), ".local", "share");
        const defaultDataDir = path_1.default.join(xdgDataHome, "paper-vault");
        const dataDir = process.env.PAPER_VAULT_DATA_DIR || defaultDataDir;
        const env = {
            ...process.env,
            PAPER_VAULT_DATA_DIR: dataDir,
            PAPER_VAULT_LOCAL_DATA_DIR: dataDir,
            UV_PROJECT_ENVIRONMENT: process.env.UV_PROJECT_ENVIRONMENT ||
                (isPackaged ? path_1.default.join(electron_1.app.getPath("userData"), ".venv") : undefined),
        };
        console.log(`[electron] Starting: ${cmd} ${args.join(" ")}`);
        pythonProcess = (0, child_process_1.spawn)(cmd, args, {
            cwd: PROJECT_ROOT,
            env,
            stdio: ["ignore", "pipe", "pipe"],
        });
        let started = false;
        const onData = (data) => {
            const text = data.toString().trimEnd();
            if (text)
                console.log(`[python] ${text}`);
            if (!started && text.includes("Uvicorn running on")) {
                started = true;
                resolve();
            }
        };
        pythonProcess.stdout.on("data", onData);
        pythonProcess.stderr.on("data", onData);
        pythonProcess.on("error", (err) => {
            console.error(`[electron] Failed to spawn Python: ${err.message}`);
            if (!started)
                reject(err);
        });
        pythonProcess.on("exit", (code, signal) => {
            console.error(`[electron] Python process exited (code=${code}, signal=${signal})`);
            if (!started) {
                reject(new Error(`Python process exited with code ${code} (signal ${signal})`));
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
            if (!started)
                reject(err);
        });
    });
}
/* ------------------------------------------------------------------ */
/*  Start the Vite dev server (development only)                      */
/* ------------------------------------------------------------------ */
function startVite() {
    // In production mode, frontend is pre-built and served from disk;
    // no Vite dev server needed.
    if (isPackaged || process.env.NODE_ENV === "production") {
        return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
        const env = {
            ...process.env,
            VITE_API_URL: `http://127.0.0.1:${apiPort}`,
            DEV_PORT: String(vitePort),
        };
        const child = (0, child_process_1.exec)(`cd "${FRONTEND_DIR}" && npx vite --port ${vitePort}`, {
            env,
            maxBuffer: 10 * 1024 * 1024,
        });
        viteProcess = child;
        let started = false;
        if (child.stderr) {
            child.stderr.on("data", (data) => {
                const text = data.toString();
                if (text.trim()) {
                    process.stdout.write(`[vite/stderr] ${text}`);
                }
            });
        }
        if (child.stdout) {
            child.stdout.on("data", (data) => {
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
            if (!started)
                reject(err);
        });
        child.on("exit", (code) => {
            if (!started)
                reject(new Error(`Vite process exited with code ${code}`));
        });
        waitForURL200(`http://127.0.0.1:${vitePort}`)
            .then(() => {
            if (!started) {
                started = true;
                resolve();
            }
        })
            .catch(() => {
            if (!started)
                reject(new Error("Vite dev server failed to start"));
        });
    });
}
/* ------------------------------------------------------------------ */
/*  CSP header generation                                            */
/* ------------------------------------------------------------------ */
function makeCSP() {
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
function createWindow() {
    const saved = loadWindowState();
    function isInternalURL(url) {
        try {
            const parsed = new URL(url);
            if (parsed.hostname === "127.0.0.1") {
                const port = Number(parsed.port);
                if (port === apiPort)
                    return true;
                if (!isPackaged && port === vitePort)
                    return true;
            }
            if (parsed.protocol === "file:")
                return true;
            return false;
        }
        catch {
            return false;
        }
    }
    const windowOpts = {
        width: 1400,
        height: 900,
        icon: APP_ICON,
        webPreferences: {
            preload: isPackaged
                ? path_1.default.join(__dirname, "..", "preload.js")
                : path_1.default.join(__dirname, "preload.js"),
            nodeIntegration: false,
            contextIsolation: true,
        },
    };
    if (saved) {
        if (saved.x !== undefined)
            windowOpts.x = saved.x;
        if (saved.y !== undefined)
            windowOpts.y = saved.y;
        if (saved.width !== undefined)
            windowOpts.width = saved.width;
        if (saved.height !== undefined)
            windowOpts.height = saved.height;
    }
    windowOpts.webPreferences.additionalArguments = [`--api-port=${apiPort}`];
    mainWindow = new electron_1.BrowserWindow(windowOpts);
    mainWindow.webContents.on("will-navigate", (event, url) => {
        if (!isInternalURL(url)) {
            event.preventDefault();
            electron_1.shell.openExternal(url);
        }
    });
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (isInternalURL(url)) {
            return { action: "allow" };
        }
        electron_1.shell.openExternal(url);
        return { action: "deny" };
    });
    if (saved?.isMaximized) {
        mainWindow.maximize();
    }
    if (isPackaged) {
        const indexHtml = path_1.default.join(process.resourcesPath, "frontend", "dist", "index.html");
        mainWindow.loadFile(indexHtml);
        mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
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
        });
    }
    else {
        mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
            callback({
                responseHeaders: {
                    ...details.responseHeaders,
                    "Content-Security-Policy": makeCSP(),
                },
            });
        });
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
            const { x, y, width, height } = mainWindow.getBounds();
            const isMaximized = mainWindow.isMaximized();
            const state = { x, y, width, height, isMaximized };
            try {
                const hash = await mainWindow.webContents.executeJavaScript("window.location.hash");
                if (hash)
                    state.hash = hash;
            }
            catch {
                // Renderer may already be gone
            }
            saveWindowState(state);
            mainWindow.destroy();
            cleanup();
            electron_1.app.quit();
        }
    });
    mainWindow.on("closed", () => {
        mainWindow = null;
    });
}
/* ------------------------------------------------------------------ */
/*  IPC handlers                                                      */
/* ------------------------------------------------------------------ */
electron_1.ipcMain.handle("show-item-in-folder", async (_event, filePath) => {
    electron_1.shell.showItemInFolder(filePath);
});
electron_1.ipcMain.handle("open-file", async (_event, filePath) => {
    electron_1.shell.openPath(filePath);
});
electron_1.ipcMain.handle("open-file-dialog", async (_event, defaultPath) => {
    const result = await electron_1.dialog.showOpenDialog({
        properties: ["openFile", "multiSelections"],
        defaultPath,
    });
    if (result.canceled || !result.filePaths.length)
        return [];
    // Read each file and return as { name, data: base64 }
    return result.filePaths.map((fp) => {
        const data = fs_1.default.readFileSync(fp);
        return {
            name: path_1.default.basename(fp),
            dir: path_1.default.dirname(fp),
            data: data.toString("base64"),
        };
    });
});
electron_1.ipcMain.handle("quit-app", async () => {
    electron_1.app.quit();
});
const UI_STATE_FILE = path_1.default.join(electron_1.app.getPath("userData"), "ui-state.json");
electron_1.ipcMain.handle("save-ui-state", async (_event, key, data) => {
    try {
        let state = {};
        if (fs_1.default.existsSync(UI_STATE_FILE)) {
            state = JSON.parse(fs_1.default.readFileSync(UI_STATE_FILE, "utf-8"));
        }
        state[key] = data;
        fs_1.default.writeFileSync(UI_STATE_FILE, JSON.stringify(state, null, 2) + "\n");
        return true;
    }
    catch {
        return false;
    }
});
electron_1.ipcMain.handle("load-ui-state", async (_event, key) => {
    try {
        if (!fs_1.default.existsSync(UI_STATE_FILE))
            return null;
        const state = JSON.parse(fs_1.default.readFileSync(UI_STATE_FILE, "utf-8"));
        return state[key] ?? null;
    }
    catch {
        return null;
    }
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
electron_1.app.setName("paper-vault");
electron_1.app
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
    electron_1.app.quit();
});
electron_1.app.on("window-all-closed", () => {
    cleanup();
    if (process.platform !== "darwin") {
        electron_1.app.quit();
    }
});
electron_1.app.on("before-quit", () => {
    cleanup();
});
electron_1.app.on("activate", () => {
    if (mainWindow === null) {
        createWindow();
    }
});
//# sourceMappingURL=main.js.map