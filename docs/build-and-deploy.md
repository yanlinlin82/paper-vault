# Build and Deploy

## Overview

Paper Vault produces two kinds of release artifacts:

| Build command | Output | Use case |
|---|---|---|
| `npm run build:web` | `frontend/dist/` — static web assets | Self-hosted web deployment (Docker / nginx) |
| `npm run build:electron` | `release/*.AppImage`, `release/*.deb`, etc. | End-user desktop distribution |

Each build command also runs end-to-end tests against the built artifacts before
exiting successfully.

---

## 1. `npm run build:web` — Web deployment

### What it does

1. Compiles the React/TypeScript frontend via `tsc -b && vite build`.
2. Outputs static files to `frontend/dist/`.
3. Spins up an isolated test environment and runs Playwright e2e tests against
   the built dist.
4. On success, the artifacts are ready for deployment.

### Output: `frontend/dist/`

```
frontend/dist/
├── index.html                       # SPA entry point (0.5 KB)
├── assets/
│   ├── index-<hash>.css             # Bundled styles (93 KB gzip: 15 KB)
│   ├── index-<hash>.js              # Bundled application code (854 KB gzip: 248 KB)
│   └── <other hashed assets>
```

The frontend is a single-page application (SPA). All API calls go to `/api/*`
on the same origin — the web server must proxy those requests to the Python
backend (see [Deployment](#deployment) below).

### Deployment: Docker

The simplest production deployment uses the project Dockerfile:

```bash
# 1. Build the web frontend
npm run build:web

# 2. Build the Docker image (includes Python backend + frontend dist)
docker build -t paper-vault:latest .

# 3. Run
docker run -d \
  --name paper-vault \
  -p 8000:8000 \
  -v /path/to/data:/app/data \
  -v /path/to/config.json:/app/config.json \
  paper-vault:latest
```

> **Note**: The root `Dockerfile` at the project root does **not** include the
> frontend dist — it runs the Python server only. For a combined image that
> serves both the backend API and frontend static files, see the
> `docker-compose.yml` or the `frontend/Dockerfile`.

### Deployment: Standalone web server (nginx)

```nginx
server {
    listen 80;
    server_name papers.example.com;

    root /path/to/frontend/dist;
    index index.html;

    # SPA fallback — all non-file routes serve index.html
    location / {
        try_files $uri $uri/ /index.html;
    }

    # Proxy API requests to the Python backend
    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

Run the Python backend alongside the web server:

```bash
# Start the backend (listens on port 8000)
uv run --extra server uvicorn paper_vault.api:app --host 127.0.0.1 --port 8000
```

---

## 2. `npm run build:electron` — Desktop distribution

### What it does

1. Compiles the Electron TypeScript code (`tsc -p electron/tsconfig.json`).
2. Builds the frontend dist (same as `build:web`).
3. Packages everything via `electron-builder`.
4. Spins up an isolated data directory, launches the packaged AppImage, and runs
   Playwright e2e tests against the desktop app.
5. On success, the installers are ready for distribution.

### Output: `release/`

```
release/
├── Paper Vault-<version>.AppImage    # Linux: portable self-contained binary
├── paper-vault_<version>_amd64.deb   # Linux: Debian/Ubuntu package
├── linux-unpacked/                   # Unpacked app directory (debugging)
│   ├── paper-vault                   # Entry-point executable
│   ├── resources/
│   │   ├── app/                      # Packaged application code
│   │   ├── backend/paper_vault/      # Python backend sources
│   │   ├── frontend/dist/            # Built web frontend
│   │   ├── pyproject.toml
│   │   └── uv.lock
│   └── ...
├── builder-debug.yml                 # Build debug log
└── builder-effective-config.yaml     # Resolved build configuration
```

On macOS the output includes `*.dmg`; on Windows `*.exe` (NSIS installer).

### What's inside the package

Electron-builder bundles the following into the application resources:

| Source | Destination in package |
|---|---|
| `electron/` (compiled to `electron/dist/`) | `app/` |
| `frontend/dist/` | `frontend/dist/` |
| `backend/paper_vault/` | `backend/paper_vault/` |
| `pyproject.toml`, `uv.lock` | Root of resources |
| `assets/` | Application resources |
| `package.json` | `app/package.json` |

At runtime, the Python backend is started by the Electron shell (see
`electron/main.ts`). The backend source is loaded from the resources directory
and executed via `uv run` or a bundled virtual environment.

### Distribution channels

**AppImage** — Recommended for Linux.
Give the file executable permission and run:

```bash
chmod +x "release/Paper Vault-<version>.AppImage"
./release/Paper Vault-<version>.AppImage
```

AppImages are self-contained and work on any Linux distribution from the last
few years. They can be distributed via direct download or published on the
[AppImageHub](https://appimage.github.io/).

**Debian package** — For users who prefer system integration:

```bash
sudo dpkg -i release/paper-vault_<version>_amd64.deb
# Then launch from the application menu or run:
paper-vault
```

**macOS (.dmg)** — When built on macOS, the `release/` directory contains a
`.dmg` file that users open and drag to Applications.

**Windows (NSIS installer)** — When built on Windows, the `release/` directory
contains a `.exe` installer.

### Version strings

The version embedded into release artifacts is auto-derived from git tags:

- Tagged release: `X.Y.Z` (e.g. `0.1.3`)
- Development build: `0.0.<commit-count>-dev` (dirty working tree adds `-dev`)
- Matches the version shown in the About dialog

See `scripts/sync-version.js` and `backend/paper_vault/_version.py` for details.

---

## 3. Running both builds together

```bash
npm run build
```

Runs `build:web` first, then `build:electron`. Each stage includes its own e2e
test suite. The full pipeline typically takes 1–2 minutes.

## 4. E2E tests during build

Both build commands run Playwright e2e tests against the freshly built
artifacts. If any test fails, the build exits with a non-zero status.

### Test isolation

- Each test run creates a temporary directory (`/tmp/paper-vault-e2e-*`) with
  seeded test data.
- The test data directory is removed after the tests complete (use
  `--keep-data` to preserve it for debugging).
- The development environment's data directory is never touched.

### Skipping e2e tests (debugging)

If you need to build without running the e2e tests:

```bash
# Build web only, skip e2e
npm --prefix frontend run build

# Build electron only, skip e2e
bash scripts/build-electron.sh
```

## 5. CI/CD integration

These build commands are designed to work in CI pipelines. Example GitHub
Actions workflow:

```yaml
jobs:
  build-web:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - uses: astral-sh/setup-uv@v3
      - run: npm install
      - run: npm run build:web

  build-electron:
    runs-on: ubuntu-latest
    needs: build-web
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
      - uses: astral-sh/setup-uv@v3
      - run: npm install
      - run: npm run build:electron
      - uses: actions/upload-artifact@v4
        with:
          name: release-artifacts
          path: release/
```
