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
| Node.js | 18+ | Frontend build, Electron |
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

---

## 3. Development Workflow

Paper Vault supports **two development modes**: Electron (desktop) and Web
(browser). Choose based on what you are working on.

### 3.1 Electron mode

```bash
npm run dev:electron
```

This command orchestrates the following steps:

```
npm run dev:electron
  │
  └── electron .
        │
        └── Electron reads package.json "main": "electron/dev.js"
              │
              ├── [dev.js] require("tsx/cjs")
              │     └── Patch Node.js module resolution for .ts files
              │
              ├── [dev.js] require("./main.ts")
              │     └── Load main process TypeScript directly
              │
              └── [main.ts] app.whenReady()
                    │
                    ├── findFreePort() ──► Free TCP port for Python backend
                    ├── startPythonBackend()
                    │     └── Spawn Python backend (uvicorn) on the free port
                    │         with --reload for auto-restart on file changes
                    │
                    ├── findFreePort() ──► Free TCP port for Vite dev server
                    ├── startVite()
                    │     └── Spawn Vite dev server on the free port
                    │         with DEV_PORT and VITE_API_URL env vars
                    │
                    └── createWindow()
                          └── Dev: load http://127.0.0.1:<vite-port>
                                └── Frontend uses window.electronAPI.apiUrl
                                    to call Python backend at <api-port>
```

#### Hot-reload behavior

| Code area | Source | Reload method | Notes |
|---|---|---|---|
| **Frontend** (React) | `frontend/src/**/*` | **Vite HMR** — instant WebSocket update | Vite is auto-started by Electron; no separate terminal needed |
| **Electron main** | `electron/main.ts` | Restart Electron (`Ctrl+C` + re-run) | ~1s restart due to `tsx` |
| **Python backend** | `backend/paper_vault/**/*` | **Auto-restart** via `uvicorn --reload` | Enabled automatically in dev mode (`!isPackaged`) |
| **Preload** | `electron/preload.js` | Restart Electron | Plain JS, no compilation needed |

> **Single-command dev:** `npm run dev:electron` automatically starts both the
> Vite dev server (frontend HMR) and the Python backend (with `--reload`).
> No separate terminals are needed.

### 3.2 Web mode

```bash
npm run dev:web
```

This command executes `scripts/dev-web.sh`, which uses Docker Compose to
orchestrate the backend and frontend services:

```
npm run dev:web
  │
  └── bash scripts/dev-web.sh
        │
        └── docker compose up --build
              │
              ├── Service: backend
              │     ├── Build: backend/Dockerfile
              │     ├── Command: uvicorn paper_vault.api:app --reload
              │     ├── Port: 8000 (internal, exposed only to Docker network)
              │     └── Volumes:
              │           ├── data/ → /app/data
              │           └── config.json → /app/config.json
              │
              └── Service: frontend
                    ├── Build: frontend/Dockerfile.dev
                    ├── Command: vite --host
                    ├── Port: 8000 (host) → 5173 (container)
                    ├── HMR: WebSocket via port 8000
                    └── Environment:
                          └── VITE_API_URL=http://backend:8000
```

The two services are connected via a Docker network. The frontend Vite dev
server proxies `/api/*` requests to the backend service.

#### Web mode hot-reload

| Code area | Reload method |
|---|---|
| **Frontend** (React) | Vite HMR inside the Docker container — source files are mounted as a volume, so changes are reflected instantly |
| **Python backend** | `uvicorn --reload` for auto-restart on file changes |

> **Data directories:** The web mode mounts `$HOME/.local/share/paper-vault`
> and `$HOME/.config/paper-vault` into the Docker containers. All data
> persists across restarts.

### 3.3 Two-terminal workflow (alternative for Electron main process work)

`npm run dev:electron` starts everything with a single command. However, when
iterating on the Electron main process (`electron/main.ts`) itself, you may
prefer a separate terminal to avoid restarting Electron on every change:

```bash
# Terminal 1: Start Vite dev server
cd frontend && npm run dev

# Terminal 2 (after Vite is ready): Start Electron
npm run dev:electron
```

In this mode, Electron detects an already-running Vite instance on the default
port (5173) but dynamically allocates a different one. If you need a specific
port, set `DEV_PORT` before starting:

```bash
# Terminal 1: Vite on port 5173
cd frontend && npx vite --port 5173

# Terminal 2: Electron (uses its own auto-started Vite if 5173 is taken)
npm run dev:electron
```

---

## 4. Build Pipeline

### Web build

```bash
npm run build:web
```

```
npm run build:web
  │
  ├── frontend: tsc -b && vite build
  │     └── Output: frontend/dist/
  │         ├── index.html
  │         └── assets/index-<hash>.{js,css}
  │
  └── E2E tests: Playwright against built dist
        └── Spin up test backend → run tests → teardown
```

### Electron build

```bash
npm run build:electron
```

```
npm run build:electron
  │
  ├── Compile Electron TypeScript
  │     tsc -p electron/tsconfig.json
  │     └── Output: electron/dist/main.js
  │
  ├── Build frontend
  │     cd frontend && npm run build
  │     └── Output: frontend/dist/
  │
  ├── Package with electron-builder
  │     └── Output: release/*.AppImage, *.deb, *.dmg, *.exe
  │
  └── E2E tests: Playwright against packaged AppImage
        └── Extract AppImage → launch → run tests → teardown
```

### Full build

```bash
npm run build
```

Runs `build:web` then `build:electron` sequentially. Each stage runs its own
E2E tests.

---

## 5. TypeScript & Build Configuration

### Electron TypeScript (`electron/tsconfig.json`)

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "moduleResolution": "node",
    "strict": true,
    "outDir": "dist",
    "rootDir": ".",
    "sourceMap": true,
    "esModuleInterop": true
  },
  "include": ["main.ts", "preload.js"]
}
```

| Setting | Rationale |
|---|---|
| `module: "commonjs"` | Electron's Node.js runs CommonJS |
| `outDir: "dist"` | `electron/dist/` — consumed by electron-builder |
| `rootDir: "."` | Compiles from `electron/` directory |
| `include: ["main.ts"]` | Preload is plain JS; no tsc compilation needed |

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
    watch: {
      usePolling: true,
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
- **`host: true`**: Listens on all interfaces (required for Docker).
- **`watch.usePolling`**: Needed for file change detection in Docker mounted
  volumes.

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

### 6.2 Dual-mode API URL resolution

The frontend needs to know the backend URL in both modes:

| Mode | API URL | How it's provided |
|---|---|---|
| **Electron dev** | `http://127.0.0.1:<dynamic-port>/api` | Passed via `--api-port=<port>` in `additionalArguments`, read in preload via `process.argv` |
| **Electron prod** | Same pattern | Same mechanism |
| **Web dev (Docker)** | `/api` (same origin) | Vite proxy in dev, nginx in prod |
| **Web prod** | `/api` (same origin) | nginx reverse proxy |

In the frontend, the API client (`api.ts`) checks `window.electronAPI.apiUrl`
first, falling back to `/api`:

```typescript
const BASE_URL = window.electronAPI?.apiUrl || "/api";
```

### 6.3 Display scaling (Electron only)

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

### 6.4 Zoom persistence (frontend)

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

### 6.5 Port management

Both Electron and Web modes avoid port conflicts:

- **Electron mode**: Both the Python backend and the Vite dev server use
  `findFreePort()` to dynamically allocate ports at startup. This guarantees
  no conflict with any other process.
- **Web mode**: Docker Compose maps container ports to host ports; if a port
  is in use Docker will fail with a clear error. The frontend container uses
  port 8000 (via nginx reverse proxy) and the backend container uses an
  internal port.

### 6.6 dev.js bootstrap (tsx)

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
| **Dev orchestrator** | Docker Compose (web) / tsx (Electron) | `concurrently` + `wait-on` | Electron Forge Vite plugin | Electron Forge Vite plugin |
| **Main process** | Run via `tsx` (dev) / `tsc` (prod) | Compile via `tsc` | Build via Vite (Forge) | Build via Vite (Forge) |
| **Preload** | Plain JS (hand-written) | Compile via `tsc` | Build via Vite (Forge) | Build via Vite (Forge) |
| **Renderer HMR** | Vite | Vite | Vite | Vite |
| **Web deployment** | Docker Compose | None | None | None |
| **Packaging** | electron-builder | Manual (future) | Electron Forge | Electron Forge |
| **Testing** | Vitest + Playwright + pytest | None yet | Jest | Vitest + Playwright |
| **IPC pattern** | REST API (HTTP) + minimal Electron IPC | Typed invoke/handle | Typed + whitelisted | Typed + event bus |

---

## 8. Future Improvements

### 8.1 Unified dev command with Vite + backend orchestration

**Completed.** Electron now auto-starts the Vite dev server and Python backend
on dynamic ports, providing a single-command dev experience (`npm run dev:electron`).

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
