# Development Workflow

> This document describes the development workflow, build pipeline, and
> architectural patterns used in Paper Vault. It is informed by the practices
> of three sibling projects:
> [WH-License-Manager](https://github.com/WeHelp/WH-License-Manager),
> [WH-WRP-Suite](https://github.com/WeHelp/WH-WRP-Suite), and
> [password-vault](https://github.com/yanll/password-vault).

---

## 1. Architecture Overview

Paper Vault is a **desktop application**: a Python FastAPI backend plus a
TypeScript/React frontend wrapped in an Electron shell. There is no standalone
web deployment (the CLI and Docker/web mode were removed).

The full architecture — data model, backend modules, REST API, frontend
component tree, Electron startup flow, and security model (context isolation,
CSP) — is documented in [`architecture.md`](architecture.md). This document
focuses on the development workflow.

One dev-relevant fact worth restating: the renderer never talks to the backend
via Electron IPC — it uses plain HTTP against `window.electronAPI.apiUrl` (or
`/api` through the Vite proxy); IPC is limited to file dialogs, app lifecycle,
and UI-state persistence.

---

## 2. Dev Environment Setup

### Prerequisites

| Tool | Version | Purpose |
|---|---|---|
| Node.js | 22.22.2+ (LTS recommended) | Frontend build, Electron (electron 45 requires >= 22.12; electron-forge 8 requires >= 22.13; jsdom 31 requires >= 22.22.2) |
| npm | 12+ | Frontend package manager (uses `allowScripts`) |
| Python | 3.12+ | Backend runtime |
| uv | 0.5+ | Python package manager (by Astral) |
| `zstd` | system | Archive-mode backup compression (`scripts/backup-split.sh --mode archive`) |
| `rsync` | system | Snapshot backups (`scripts/backup-split.sh`, default mode) |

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

# Install the pinned pdf.js viewer (vendor assets are not in git)
bash scripts/prepare-pdfjs.sh
```

The `pdf-enhancer` bundle (`frontend/public/vendor/pdfjs/inject/`) is
rebuilt automatically by `npm start` via the `prestart` hook, which also patches
`web/viewer.html` to load it. `npm run make` /
`npm run package` additionally regenerate `backend/paper_vault/static/vendor/pdfjs/`
for the packaged app; that copy is generated output and must not be edited by hand.

### Upgrading pdf.js

The pdf.js version is pinned in `scripts/prepare-pdfjs.sh` (`PDFJS_VERSION` / `PDFJS_SHA256`); the vendor tree itself is untracked. To move to the latest stable release:

```bash
bash scripts/upgrade-pdfjs.sh
```

It rewrites the pin, downloads and checksum-verifies the release, then rebuilds the enhancer bundle and refreshes `backend/paper_vault/static/vendor/pdfjs/`. Commit the resulting `scripts/prepare-pdfjs.sh` change — that diff is the recorded version bump. `--no-sync` skips the rebuild/sync, `--force` reinstalls the pinned version.

### Verify setup

The `agent` extra (`mcp`) is optional at runtime but needed to run the MCP tests, so the
first setup installs it: `uv sync --extra agent`. CI does the same in the test job; without
it `npm run verify` skips `test_annotation_hints` instead of failing.

```bash
# Check Python backend
uv run python -c "from paper_vault import api; print('OK')"

# Lint + doc facts + typecheck + all unit tests
npm run verify
```

target `check:docs` (in `verify`) runs `scripts/check-doc-facts.py`, which fails when a
path named in `README.md` / `AGENTS.md` / `docs/*.md` no longer exists — the cheap guard
against a renamed script or module leaving stale instructions behind.

(Electron main/preload have no tsconfig — they are compiled by the Vite plugin during `npm run start`/`make`.)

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
# 版本以 node_modules/electron/package.json 的 version 为准，例：43.x.x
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
        ├── Vite starts renderer dev server
        ├── Sets VITE_DEV_SERVER_URL env var
        └── Launches Electron with compiled main
              │
              └── [main.ts] app.whenReady()
                    ├── Backend port: findFreePort() over [47821, 47825] (both modes)
                    ├── startPythonBackend()
                    │     └── Spawn Python backend (uvicorn) with --reload
                    │
                    └── createWindow()
                          └── Dev: load VITE_DEV_SERVER_URL
                                └── Renderer calls the absolute --api-port URL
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

### 3.2 Application icon and GNOME integration

The app icon lives in `assets/` as an SVG source (`icon.svg`) plus generated
PNGs (`icon.png`, `icon-512.png`); the Electron `BrowserWindow` picks up the
PNG automatically (see `electron/main.ts`).

Regenerate the PNGs after changing the SVG:

```bash
uv run scripts/generate-icon.py
```

Requires `cairosvg`, `librsvg` (`rsvg-convert`), or `inkscape`.

To build and install the packaged app for the desktop:

```bash
npm run verify
npm run make
npm run install:built
```

`scripts/install-built.sh` atomically installs `out/Paper Vault-linux-x64/`
into `~/.local/opt/paper-vault/`, keeps the previous version in
`~/.local/opt/paper-vault.prev/` for rollback, and refreshes
`~/.local/share/applications/paper-vault.desktop` with `Exec` pointing at
`~/.local/opt/paper-vault/paper-vault` and the installed icon
(`resources/assets/icon.svg`). Run `npm run install:icon` (`scripts/install-icon.sh`)
only to rewrite the same desktop entry without reinstalling the app.

`electron/electron-wrapper.sh` is a development/fallback launcher (out/ build,
AppImage in `release/`, then `npx electron .`), no longer the desktop entry.
The `StartupWMClass=paper-vault` field must match `app.setName("paper-vault")`
in `electron/main.ts`.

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
        └── Packages with electron-forge makers
              └── Output: out/make/*.deb, *.rpm (Linux), *.zip (macOS)
```

(`npm run make` does not run the E2E suite; E2E is triggered separately via
`tests/e2e/scripts/test-electron.sh` against an existing AppImage in `release/`.)

`npm run make` internally runs the same packaging step as `npm run package`
first, then creates distributables via the configured makers. For the
difference and when to use each command, see `docs/build-and-deploy.md` §2.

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
- This config is used for **standalone frontend development** (`cd frontend`);
  the Electron flow instead uses the root `vite.renderer.config.ts`, which
  builds to `.vite/renderer` with `base: "./"`; its proxy resolves the backend
  URL per request from the instance file, so it follows the port the shell
  picked (the pdf.js viewer iframe loads the PDF through it).
- **Dynamic port**: Read from `VITE_PORT` or `DEV_PORT` env var, defaulting to
  `5173` (standalone mode only).
- **Proxy**: Both `/api` and `/static` requests are forwarded to the Python
  backend. `VITE_API_URL` defaults to `http://localhost:8000`.
- **`host: true`**: Listens on all interfaces.

---

## 6. Patterns & Best Practices

### 6.1 Python backend lifecycle in Electron mode

The Electron main process is responsible for starting and stopping the Python
backend:

```
app.whenReady()
  ├── Resolve Python command:
  │     ├── .venv/bin/python3 -m uvicorn  (preferred)
  │     └── uv run --extra server python -m uvicorn  (fallback)
  ├── Determine port: findFreePort() over the extension's candidate range
  ├── Add --reload --reload-dir <backend> in dev mode
  ├── Spawn subprocess (cwd = project root, env + PAPER_VAULT_DATA_DIR etc.)
  ├── Forward stdout/stderr to console
  └── Wait until ready: poll GET /api/config until → 200 (not the "Uvicorn running on" log line — in --reload the parent prints it before the child serves)

createWindow()
  ├── Pass --api-port and --scale-factor to renderer (via additionalArguments)
  └── Load VITE_DEV_SERVER_URL (dev) or file:// (prod)

app.on("before-quit") / "window-all-closed"
  └── Kill the Python subprocess
```

Key practices:

1. **Backend port** — both modes pick the first free port of
   `[47821, 47825]`, else any free port via `findFreePort()`. Dev used to fix
   8000 to match the Vite proxy; nothing needs that any more: preload passes
   the renderer the absolute `http://127.0.0.1:<port>` URL and the dev proxy
   reads the port from the instance file.
2. **Health check** — after spawning the backend, wait for the "Uvicorn running
   on" log line or poll `http://127.0.0.1:{port}/api/config` until it responds.
   This prevents the window from loading before the API is ready.
3. **Clean shutdown** — the `before-quit` and `window-all-closed` handlers kill
   the Python child process. On macOS, also handle the `activate` event.
4. **Vite dev server** — started by Electron Forge, not by `main.ts`; the
   backend port therefore never needs to be forwarded to Vite in dev.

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
// Storage key (namespaced localStorage fallback; shared UI-state key "zoom")
const LS_KEY_ZOOM = "paper-vault:zoom";

// Restore on mount (default 1.0 when nothing is stored); the shared UI-state
// value (Electron ui-state.json) overrides the local one once it resolves
useEffect(() => {
  const saved = loadNumber(LS_KEY_ZOOM, 1.0);
  document.body.style.zoom = String(saved);
}, []);

// Save on change (Ctrl+=, Ctrl+-, Ctrl+0; Ctrl+0 resets to 1.0):
// useZoomPersistence writes localStorage and Electron UI state ("zoom").
```

### 6.4 Port management

Both dev and packaged builds call `findFreePort()` (Node `net.createServer`
on port 0) at startup: it takes the first free port of the extension's
candidate range `[47821, 47825]` and falls back to any free port, so a busy
port never fails the launch and the browser extension can still find the
backend. The port is handed to the renderer via `--api-port` and to the
extension through `pairing.json` and `instance.json`. The Vite dev server
keeps its own default (5173) and moves to the next port when it is taken;
Electron follows it through `VITE_DEV_SERVER_URL`. The dev proxy in
`vite.renderer.config.ts` is a small middleware plugin (`dev-api-proxy`, since
Vite 8's `server.proxy` resolves `target` once) that reads the backend URL from
`instance.json` on each request (the shell writes the file before the window is
created), so a proxy request cannot reach a stale fixed port.

---

## 7. Future Work

- **Preload to TypeScript** (optional): `electron/preload.js` is hand-written
  JavaScript; migrating to TypeScript would enable type-checking and shared
  types between main and preload.
