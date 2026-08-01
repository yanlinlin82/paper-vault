# Development Workflow

> This document describes the development workflow, build pipeline, and
> architectural patterns used in Paper Vault. It is informed by the practices
> of three sibling projects:
> [WH-License-Manager](https://github.com/WeHelp/WH-License-Manager),
> [WH-WRP-Suite](https://github.com/WeHelp/WH-WRP-Suite), and
> [password-vault](https://github.com/yanll/password-vault).

---

## 1. Architecture Overview

Paper Vault is a **hybrid desktop + web application** with a Python backend,
a TypeScript/React frontend, and an optional Electron desktop shell.

```
┌──────────────────────────────────────────────────────────────────┐
│                        Deployment Mode                           │
│                                                                  │
│  ┌─ Electron Mode ──────────────────────────────────────────┐   │
│  │  ┌──────────────────┐    ┌────────────────────────────┐  │   │
│  │  │  Electron Shell   │    │  Python Backend               │  │   │
│  │  │  (Node.js)        │    │  (uvicorn, dynamic port)     │  │   │
│  │  │                    │    │                              │  │   │
│  │  │  electron/main.ts  │    │  paper_vault/               │  │   │
│  │  │  ├── Spawn backend │───►│  ├── api.py (REST API)     │  │   │
│  │  │  ├── Start Vite    │    │  ├── library.py            │  │   │
│  │  │  ├── Create window │    │  ├── search.py             │  │   │
│  │  │  └── IPC bridge    │    │  └── ... (22 modules)      │  │   │
│  │  └──────────────────┘    └────────────────────────────┘  │   │
│  │                           ┌────────────────────────────┐  │   │
│  │                           │  Frontend (React + Vite)    │  │   │
│  │                           │  http://127.0.0.1:<dyn>     │  │   │
│  │                           └────────────────────────────┘  │   │
│  └──────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌─ Web Mode ───────────────────────────────────────────────┐   │
│  │  ┌──────────────────┐    ┌────────────────────────────┐  │   │
│  │  │  Browser          │    │  Docker Compose            │  │   │
│  │  │                    │    │                            │  │   │
│  │  │  http://localhost  │───►│  ├── backend (Python)     │  │   │
│  │  │  :8000             │    │  │   port 8000            │  │   │
│  │  │                    │    │  ├── frontend (Vite)      │  │   │
│  │  │                    │    │  │   port 5173            │  │   │
│  │  │                    │    │  └── nginx (reverse proxy)│  │   │
│  │  │                    │    │       port 80 → backend   │  │   │
│  │  └──────────────────┘    └────────────────────────────┘  │   │
│  └──────────────────────────────────────────────────────────┘   │
└──────────────────────────────────────────────────────────────────┘
```

### Process roles

| Component | Technology | Role |
|---|---|---|
| **Backend** | Python (uv, FastAPI) | REST API: paper CRUD, search, file management, Zotero import |
| **Vite dev server** | Vite (auto-started by Electron) | Frontend dev server with HMR, dynamic port |
| **Frontend** | React + TypeScript | SPA: paper list, detail, PDF viewer, AI panel |
| **Electron shell** | Node.js + TypeScript | Desktop wrapper: window management, spawns backend, dev bootstrap |
| **Preload** | JavaScript (plain) | Context bridge: exposes backend API URL to renderer |

### Communication pattern

```
Browser / Electron Renderer
         │
         │  GET /api/papers, POST /api/search, ...
         ▼
  Python Backend (FastAPI on dynamic port)
         │
         ▼
  Filesystem (~/.local/share/paper-vault/data/papers/)
```

- **All communication is HTTP REST** — there is no Electron IPC for data access.
  The frontend calls the Python backend's REST API directly, whether running in
  a browser or inside an Electron window.
- **Electron IPC** is only used for:
  - Passing the backend API URL to the renderer (via preload `window.electronAPI.apiUrl`)
  - File system operations: `showItemInFolder`, `openFile`, `openFileDialog`
- **Electron preload** exposes the `electronAPI` object with the backend URL
  and platform info.

### Security model (Electron mode)

| Setting | Value |
|---|---|
| `contextIsolation` | `true` |
| `nodeIntegration` | `false` |
| `sandbox` | `false` (required for preload to access Node.js APIs) |
| CSP | `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:*; frame-src 'self' http://127.0.0.1:*; child-src 'self' http://127.0.0.1:*` |

---

## 2. Dev Environment Setup

### Prerequisites

| Tool | Version | Purpose |
|---|---|---|
| Node.js | 22.12+ (LTS recommended) | Frontend build, Electron (electron 43 requires >= 22.12) |
| npm | 10+ | Frontend package manager |
| Python | 3.12+ | Backend runtime |
| uv | 0.5+ | Python package manager (by Astral) |
| Docker | 24+ | Web mode container orchestration |
| `lsof` | system | Port detection (dev cleanup) |

### Installation

```bash
git clone <repo-url> paper-vault
cd paper-vault

# Install Python dependencies
uv sync

# Install frontend and Electron dependencies
npm install

# Install frontend-specific dependencies (postinstall hook)
npm run setup
```

### Verify setup

```bash
# Check Python backend
uv run python -c "from paper_vault import api; print('OK')"

# Check frontend compilation
cd frontend && npx tsc --noEmit && cd ..

# Check Electron TypeScript compilation
npx tsc -p electron/tsconfig.json --noEmit
```

### Troubleshooting: Electron binary install failure

**症状**：`npm start` 报 `Electron failed to install correctly, please delete node_modules/electron and try installing again`。

**原因**：`npm install` 时 electron 的 postinstall 脚本需要从 GitHub releases 下载二进制，国内网络常失败/中断（`node_modules/electron/dist/` 不完整、`path.txt` 缺失）。

**修复**：

1. 用国内镜像重装：

```bash
rm -rf node_modules/electron
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ npm install
```

2. 若镜像下载成功但解压异常（`dist/` 只有空 `locales/` 等残缺内容、无 `path.txt`），验证缓存 zip 后手动解压：

```bash
# 版本以 node_modules/electron/package.json 的 version 为准，例：33.4.11
unzip -t ~/.cache/electron/electron-v<版本>-linux-x64.zip   # 校验完整
cd node_modules/electron
rm -rf dist
unzip -q ~/.cache/electron/electron-v<版本>-linux-x64.zip -d dist
printf 'electron' > path.txt   # linux 平台路径；win32 为 electron.exe
./dist/electron --version      # 验证
```

（2026-08-01 实测：镜像下载成功，但 `@electron/get` 的 extract-zip 步骤静默失败，手动解压是可靠兜底。）

---

## 3. Development Workflow

### 3.1 Electron mode

```bash
npm run start
```

Uses **Electron Forge** with the Vite plugin. Forge handles compiling the
main process, preload, and starting the Vite dev server for the renderer.
The Python backend is started by the Electron main process automatically.

```
npm run start
  │
  └── electron-forge start
        │
        ├── Vite compiles main + preload (library builds)
        ├── Vite starts renderer dev server (dynamic port)
        ├── Sets VITE_DEV_SERVER_URL env var
        └── Launches Electron with compiled main
              │
              └── [main.ts] app.whenReady()
                    ├── findFreePort() ──► Free TCP port for Python backend
                    ├── startPythonBackend()
                    │     └── Spawn Python backend (uvicorn) with --reload
                    │
                    └── createWindow()
                          └── Dev: load VITE_DEV_SERVER_URL
                                └── Frontend proxies /api to Python backend
```

#### Hot-reload behavior

| Code area | Source | Reload method | Notes |
|---|---|---|---|
| **Frontend** (React) | `frontend/src/**/*` | **Vite HMR** — instant WebSocket update | Managed by Forge's Vite plugin |
| **Electron main** | `electron/main.ts` | Restart Electron (`Ctrl+C` + re-run) | Recompiled by Forge on restart |
| **Python backend** | `backend/paper_vault/**/*` | **Auto-restart** via `uvicorn --reload` | Enabled automatically in dev mode (`!isPackaged`) |
| **Preload** | `electron/preload.js` | Restart Electron | Compiled by Forge's Vite plugin |

> **Single-command dev:** `npm run start` uses Electron Forge to orchestrate
> everything — no separate terminals needed.

---

## 4. Build Pipeline

### Electron build

```bash
npm run make
```

```
npm run make
  │
  └── electron-forge make
        │
        ├── Vite compiles main + preload (library builds)
        ├── Vite builds renderer (frontend)
        ├── Packages with electron-forge makers
        │     └── Output: out/make/*.AppImage, *.deb, *.dmg, *.exe
        │
        └── E2E tests: Playwright against packaged app
```

---

## 5. TypeScript & Build Configuration

### Electron TypeScript (`electron/main.ts`)

The main process TypeScript is compiled by **Electron Forge's Vite plugin**
via `vite.main.config.ts`, which produces a CommonJS library bundle at
`.vite/build/index.cjs`. No separate `tsconfig.json` is needed — the Vite
plugin handles TypeScript compilation internally.

### Frontend TypeScript (`frontend/tsconfig.json`)

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "lib": ["ES2020", "DOM", "DOM.Iterable"]
  }
}
```

Standard Vite + React configuration. `noEmit: true` because Vite handles
compilation.

### Frontend Vite (`frontend/vite.config.ts`)

```typescript
export default defineConfig({
  base: "",
  plugins: [react()],
  server: {
    host: true,
    port: parseInt(
      process.env.VITE_PORT || process.env.DEV_PORT || "5173",
      10,
    ),
    proxy: {
      "/api": {
        target: process.env.VITE_API_URL || "http://localhost:8000",
        changeOrigin: true,
      },
      "/static": {
        target: process.env.VITE_API_URL || "http://localhost:8000",
        changeOrigin: true,
      },
    },
  },
});
```

Key details:
- **Dynamic port**: Read from `VITE_PORT` or `DEV_PORT` env var, defaulting to
  `5173`. Electron dev mode always sets `DEV_PORT` to a dynamically allocated
  free port.
- **Proxy**: Both `/api` and `/static` requests are forwarded to the Python
  backend. `VITE_API_URL` is set by Electron in dev mode.
- **`host: true`**: Listens on all interfaces.

---

## 6. Patterns & Best Practices

### 6.1 Python backend lifecycle in Electron mode

The Electron main process is responsible for starting and stopping the Python
backend:

```
app.whenReady()
  ├── findFreePort() ──────────── Find a free TCP port (Python backend)
  ├── startPythonBackend()
  │     ├── Resolve Python command:
  │     │     ├── .venv/bin/python3 -m uvicorn  (preferred)
  │     │     └── uv run --extra server python -m uvicorn  (fallback)
  │     ├── Add --reload --reload-dir <backend> in dev mode
  │     ├── Spawn subprocess on the free port
  │     ├── Forward stdout/stderr to console
  │     └── Wait for HTTP 200 on /api/config before proceeding
  │
  ├── findFreePort() ──────────── Find a free TCP port (Vite dev server)
  ├── startVite()
  │     ├── Set VITE_API_URL=http://127.0.0.1:<api-port>
  │     ├── Set DEV_PORT=<vite-port>
  │     ├── Spawn: npx vite --port <vite-port>
  │     └── Wait for HTTP 200 on http://127.0.0.1:<vite-port>
  │
  ├── createWindow()
  │     ├── Pass --api-port and --scale-factor to renderer
  │     └── Load http://127.0.0.1:<vite-port> (dev) or file:// (prod)
  │
  └── app.on("before-quit")
        └── Kill both Python and Vite subprocesses
```

Key practices:

1. **`findFreePort()`** — Use Node.js `net.createServer()` to find an available
   port at runtime. Never hardcode the backend or Vite port.
2. **Health check** — After spawning the backend, poll `http://127.0.0.1:{port}/api/config`
   (a real endpoint, not a synthetic `/health`) until it responds. This prevents
   the window from loading before the API is ready.
3. **Clean shutdown** — The `before-quit` and `window-all-closed` handlers kill
   both child processes. On macOS, also handle the `activate` event.
4. **Vite auto-start** — In dev mode (`!isPackaged`), Electron starts Vite
   automatically on a dynamic port. This provides a single-command dev
   experience.

### 6.2 Display scaling (Electron only)

HiDPI display scaling uses a two-phase detection strategy:

```typescript
// Phase 1: Before app.whenReady()
// Read GDK_SCALE, QT_SCALE_FACTOR, ELM_SCALE from environment
// → force-device-scale-factor command-line switch

// Phase 2: After app.whenReady()
// Use screen.getPrimaryDisplay().scaleFactor
// → Fallback: webContents.setZoomFactor() if env-based didn't handle it
```

This pattern (derived from password-vault) handles the gap between Linux
desktop environment scale factors and Chromium's internal DPR handling.

### 6.3 Zoom persistence (frontend)

```typescript
// Storage key (namespaced)
const LS_KEY_ZOOM = "paper-vault:zoom";

// Restore on mount
useEffect(() => {
  const saved = loadNumber(LS_KEY_ZOOM, 1.0);
  if (saved !== 1.0) document.body.style.zoom = String(saved);
}, []);

// Save on change (Ctrl+=, Ctrl+-, Ctrl+0)
const saveZoom = useCallback((z: number) => {
  document.body.style.zoom = String(z);
  localStorage.setItem(LS_KEY_ZOOM, String(z));
}, []);
```

### 6.4 Port management

The Electron mode avoids port conflicts by having both the Python backend
and the Vite dev server use `findFreePort()` to dynamically allocate ports
at startup. This guarantees no conflict with any other process.

### 6.5 dev.js bootstrap (tsx)

The `electron/dev.js` file is a minimal JavaScript bootstrap that enables
TypeScript execution in Electron's main process without pre-compilation:

```javascript
const { app } = require("electron");
const path = require("path");

const distMain = path.join(__dirname, "dist", "main.js");

if (app.isPackaged || process.env.NODE_ENV === "production") {
  require(distMain);         // Production: use pre-compiled JS
} else {
  require("tsx/cjs");        // Dev: register TypeScript loader
  require("./main.ts");      // Dev: load TypeScript source directly
}
```

This approach:
- Eliminates the `tsc` compilation step in dev mode
- Provides near-instant startup in dev
- Falls back to compiled JS in production (no `tsx` dependency)

---

## 7. Comparison with Reference Projects

| Aspect | paper-vault | password-vault | WH-License-Manager | WH-WRP-Suite |
|---|---|---|---|---|
| **Backend** | Python (uv, FastAPI) | `pass` CLI (system) | SQLite (in-process) | SQLite (in-process) |
| **Frontend** | React | React | React + Ant Design | React + refine + Ant Design |
| **Dev orchestrator** | Electron Forge Vite plugin | `concurrently` + `wait-on` | Electron Forge Vite plugin | Electron Forge Vite plugin |
| **Main process** | Build via Vite (Forge) | Compile via `tsc` | Build via Vite (Forge) | Build via Vite (Forge) |
| **Preload** | Plain JS (hand-written) | Compile via `tsc` | Build via Vite (Forge) | Build via Vite (Forge) |
| **Renderer HMR** | Vite | Vite | Vite | Vite |
| **Web deployment** | None | None | None | None |
| **Packaging** | Electron Forge | Manual (future) | Electron Forge | Electron Forge |
| **Testing** | Vitest + Playwright + pytest | None yet | Jest | Vitest + Playwright |
| **IPC pattern** | REST API (HTTP) + minimal Electron IPC | Typed invoke/handle | Typed + whitelisted | Typed + event bus |

---

## 8. Future Improvements

### 8.1 Unified dev command with Vite + backend orchestration

**Completed.** Electron Forge now orchestrates the dev experience via
`npm run start`, compiling main/preload and starting the renderer Vite dev
server automatically.

---

See [Section 3.1](#31-electron-mode) for the current startup flow. The startup
sequence is:

1. Find a free port for the Python backend
2. Spawn Python backend with `--reload` on that port
3. Wait for Python health check (`/api/config`)
4. Find a free port for the Vite dev server
5. Spawn Vite dev server on that port with `DEV_PORT` and `VITE_API_URL`
6. Wait for Vite to be ready
7. Launch Electron window loading from Vite

This matches WH-License-Manager's `npm start` experience.

### 8.2 Migrate preload to TypeScript

The preload (`electron/preload.js`) is currently hand-written JavaScript.
Migrating it to TypeScript would:

- Enable type-checking and IDE support
- Allow shared type definitions between main and preload
- Align with the Three Vite Configs pattern used by the WeHelp projects

### 8.3 Auto-restart for Python backend in Electron dev

**Completed.** The `--reload --reload-dir backend/paper_vault` flags are
added automatically in dev mode (`!isPackaged`).

### 8.4 Testing strategy

| Test type | Tool | What to test |
|---|---|---|
| Unit (Python) | pytest | API endpoints, library logic, search |
| Unit (frontend) | Vitest | React components, API client, zoom persistence |
| Integ (Electron) | Playwright | Window creation, IPC bridge, backend lifecycle |
| E2E (web) | Playwright | Full browser flow: search, open paper, edit |
| E2E (Electron) | Playwright | Full desktop flow: same as web + Electron features |
