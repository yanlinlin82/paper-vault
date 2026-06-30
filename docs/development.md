# Development

## Setup

```bash
uv sync
cd frontend && npm install && cd ..
npm install
```

## Run

Start the Electron app in development mode (starts Python backend + Vite frontend + native window):

```bash
npm run dev:electron
```

Run in browser via Docker (backend + Vite frontend containers):

```bash
npm run dev:web
```

Run CLI commands directly:

```bash
uv run paper-vault init
uv run paper-vault list
```

## Lint and test

```bash
# Full check: Python lint + TypeScript type-check
npm run check

# Python backend tests
npm test

# Frontend unit tests (vitest)
cd frontend && npm test
cd frontend && npm run test:watch   # watch mode

# Or run both backends sequentially
npm run check && npm test && cd frontend && npm test
```

### Coverage tracking

See [`docs/test-coverage.md`](test-coverage.md) for:
- Current frontend/backend/E2E coverage status
- Detailed module-by-module coverage
- Remaining work with checkboxes to track progress

## Project structure

```
paper-vault/
├── src/paper_vault/      # Python backend (22 modules)
├── frontend/src/         # React + TypeScript SPA (51 source files: 38 components + 13 utils)
├── electron/             # Electron desktop shell
├── tests/                # pytest test suite (19 files, 428 tests)
├── docs/                 # Documentation
├── scripts/              # Utility scripts
└── assets/               # App icons
```

## Application icon

The app icon lives in `assets/` as an SVG source (`icon.svg`) and generated PNG files (`icon.png`, `icon-512.png`). The Electron `BrowserWindow` picks up the PNG automatically — see `electron/main.ts`.

### Regenerating PNGs from SVG

If you modify `assets/icon.svg`, regenerate the PNG files:

```bash
uv run scripts/generate-icon.py
```

Requires `cairosvg` or `librsvg` (`rsvg-convert`) or `inkscape`.

### GNOME / .desktop file integration

For the icon to appear in the GNOME dock and Alt+Tab switcher:

1. Copy `assets/paper-vault.desktop` to `~/.local/share/applications/`.
2. Edit the `Exec` and `Icon` paths in the `.desktop` file to match your checkout location.
3. Update the desktop database:
   ```bash
   update-desktop-database ~/.local/share/applications/
   ```

The `StartupWMClass=paper-vault` field must match `app.setName("paper-vault")` in `electron/main.ts` so GNOME associates the window with the correct icon.
