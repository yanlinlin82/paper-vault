# Build and Deploy

## Overview

Paper Vault produces one kind of release artifact:

| Build command | Output | Use case |
|---|---|---|
| `npm run make` | `out/make/*.AppImage`, `out/make/*.deb`, etc. | End-user desktop distribution |

The build command also runs end-to-end tests against the built artifacts before
exiting successfully.

---

## 1. `npm run make` — Desktop distribution

### What it does

Uses **Electron Forge** with the Vite plugin to:
1. Compile the Electron main process (`electron/main.ts`) via Vite.
2. Build the frontend renderer via Vite.
3. Package everything into platform-specific distributables.
4. Run Playwright e2e tests against the packaged app.
5. On success, the installers are ready for distribution.

All configuration lives in `forge.config.ts` and the per-target Vite configs
(`vite.main.config.ts`, `vite.preload.config.ts`, `vite.renderer.config.ts`).

### Output: `out/make/`

```
out/make/
├── Paper Vault-<version>.AppImage    # Linux: portable self-contained binary
├── paper-vault_<version>_amd64.deb   # Linux: Debian/Ubuntu package
└── ...
```

On macOS the output includes `*.dmg`; on Windows `*.exe` (NSIS installer).

### What's inside the package

Electron Forge bundles the following into the application resources:

| Source | Destination in package |
|---|---|
| `electron/main.ts` (compiled via Vite) | App asar (`.vite/build/index.cjs`) |
| `electron/preload.js` (compiled via Vite) | App asar (`.vite/preload/index.cjs`) |
| Frontend (built via Vite) | App asar (`.vite/renderer/`) |
| `backend/paper_vault/` | Extra resource |
| `pyproject.toml`, `uv.lock` | Extra resources |

At runtime, the Python backend is started by the Electron shell (see
`electron/main.ts`). The backend source is loaded from extra resources
and executed via `uv run` or a bundled virtual environment.

### Distribution channels

**AppImage** — Recommended for Linux.
Give the file executable permission and run:

```bash
chmod +x "out/make/Paper Vault-<version>.AppImage"
./out/make/Paper Vault-<version>.AppImage
```

**Debian package** — For users who prefer system integration:

```bash
sudo dpkg -i out/make/paper-vault_<version>_amd64.deb
# Then launch from the application menu or run:
paper-vault
```

**macOS (.dmg)** — When built on macOS, the `out/make/` directory contains a
`.dmg` file that users open and drag to Applications.

**Windows (NSIS installer)** — When built on Windows, the `out/make/` directory
contains a `.exe` installer.

### Version strings

The version embedded into release artifacts is read from `package.json`. For
version auto-derivation from git tags, see `backend/paper_vault/_version.py`.

---

## 2. Development

```bash
npm run start
```

Launches the app in development mode with hot-reload:
- Electron Forge starts a Vite dev server for the renderer (frontend).
- The Python backend is auto-started by the Electron main process.
- File changes to `electron/main.ts` or `electron/preload.js` trigger a
  full recompile and Electron restart.
- Frontend changes trigger Vite HMR (no restart needed).

## 3. CI/CD integration

The build command is designed to work in CI pipelines. Example GitHub Actions
workflow:

```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - uses: astral-sh/setup-uv@v3
      - run: npm install
      - run: npm run make
      - uses: actions/upload-artifact@v4
        with:
          name: release-artifacts
          path: out/make/
```
