# Paper Vault Architecture

## Overview

Paper Vault is a file-based reference manager for researchers. Its core design principle is that every paper is stored as a plain-text BibTeX file on disk, with full text and attachments as regular files. No database is required.

---

## 1. Project Layout

```
paper-vault/
├── src/
│   └── paper_vault/          # Python backend package
├── frontend/                 # React + TypeScript SPA
│   └── src/
│       ├── api.ts            # REST API client
│       ├── types.ts          # Shared TypeScript types
│       ├── urlState.ts       # URL hash → app state
│       ├── App.tsx           # Main app component
│       ├── App.css           # All styles (light/dark theme)
│       ├── labelColors.ts    # Deterministic label color hashing
│       ├── starColors.ts     # Multi-color star definitions
│       └── components/
│           ├── AddPaperDialog.tsx
│           ├── AiPanel.tsx
│           ├── LabelManagerDialog.tsx
│           ├── PaperDetail.tsx
│           ├── PaperList.tsx
│           ├── PdfViewer.tsx
│           ├── ResizableHandle.tsx
│           ├── SearchBar.tsx
│           ├── Sidebar.tsx
│           ├── Tabs.tsx
│           └── ThemeToggle.tsx
├── electron/                 # Electron desktop shell
│   ├── main.ts               # Main process (spawns backend + vite)
│   ├── preload.js            # Context bridge
│   ├── dev.js                # Dev entry (runs main.ts via tsx)
│   └── electron-wrapper.sh   # .desktop file launcher
├── tests/                    # pytest tests (19 files, 428 tests)
│   ├── test_ai.py
│   ├── test_api.py
│   ├── test_api_serializers.py
│   ├── test_bibtex.py
│   ├── test_cli.py
│   ├── test_config.py
│   ├── test_db_index.py
│   ├── test_doi.py
│   ├── test_downloader.py
│   ├── test_file_manager.py
│   ├── test_label_manager.py
│   ├── test_lookup.py
│   ├── test_pdf_util.py
│   ├── test_project_manager.py
│   ├── test_repository.py
│   ├── test_search_service.py
│   ├── test_star_state.py
│   ├── test_trash_manager.py
│   └── test_url_utils.py
├── scripts/                  # Utility scripts
│   ├── backup.sh
│   ├── bashrc.sh             # Bash shortcuts (paper-xxx functions)
│   ├── build-electron.sh
│   ├── check.sh              # Lint + tsc CI check
│   ├── clean.sh
│   ├── dev-web.sh            # Development web server
│   ├── explore-zotero.py
│   ├── generate-icon.py      # App icon generation
│   ├── import-zotero.py
│   ├── import_paper_tracker.py
│   ├── install-icon.sh
│   ├── merge-duplicate-labels.py
│   ├── start-electron.js
│   └── sync-version.js
├── assets/                   # App icons (.svg, .png, .desktop)
├── data/
│   ├── papers/               # One subdirectory per paper
│   ├── trash/                # Trashed papers
│   ├── labels.json           # Global label definitions
│   ├── projects.json         # Project definitions
│   ├── index.db              # SQLite FTS5 search index
│   └── inbox.db              # Inbox rules, entries, scan records
├── docs/
│   ├── overview.md
│   ├── architecture.md       # This file
│   ├── cli.md
│   ├── development.md
│   ├── build-and-deploy.md
│   ├── test-coverage.md
│   ├── search-redesign.md
│   └── code-review-2026Q2.md
├── Dockerfile                # Python backend container
├── docker-compose.yml        # Backend + frontend services
├── pyproject.toml            # Python dependencies
├── package.json              # Electron app definition
├── config.json.template      # DeepSeek API key template
└── README.md
```

---

## 2. Data Model

### 2.1 Paper directory structure

```
data/papers/<citekey>/
├── meta.bib                  # BibTeX entry (single entry per file)
├── meta.json                 # Runtime metadata (timestamps, star)
├── files.json                # File metadata (display_name, sort_order, description)
├── ai-data.json              # Persisted AI results + PDF annotations
├── notes.md                  # Markdown notes
└── files/
    ├── fulltext.pdf
    └── any-other-file.ext
```

### 2.2 Key files explained

| File | Purpose | Format |
|---|---|---|
| `meta.bib` | Primary BibTeX entry. Authoritative source of bibliographic data. | BibTeX text |
| `meta.json` | Runtime metadata: `added_at`, `last_read_at`, `star` (color). Not the canonical source. | JSON |
| `files.json` | Per-file display names, descriptions, sort_order. | JSON |
| `ai-data.json` | Cached AI results: `translate.result`, `summary.result`, `chat.messages`. | JSON |
| `labels.json` | Global label store: list of label names + paper-key-to-labels mapping. | JSON |
| `ai-data.json` | Cached AI results: `translate.result`, `summary.result`. Also stores PDF annotations under `annotations` key. | JSON |

### 2.3 Records layer (`models.py`)

```python
@dataclass(slots=True)
class PaperRecord:
    key: str              # BibTeX cite key
    entry_type: str       # "article", "inproceedings", etc.
    fields: dict[str, str]
    raw_bib: str          # Raw BibTeX text
    directory: Path
    labels: list[str]
    star: str | None      # "yellow" | "orange" | "red" | "purple" | "blue" | "green"
    added_at: str | None
    last_read_at: str | None
    deleted_at: str | None  # ISO-8601 timestamp when moved to trash
```

### 2.4 Trash system

When a paper is trashed, the entire key directory is moved from `data/papers/<key>/` to `data/trash/<key>/`. If the same key already exists in trash (e.g. trash+restore cycle), a letter suffix is appended (e.g. `keya`, `keyb`, ..., `keyz`, `keyaa`). Restore moves it back, adjusting the key if a paper with the same key already exists in the library.

---

## 3. Python Backend

### 3.1 Package structure

| Module | Responsibility |
|---|---|
| `cli.py` | Typer-based CLI entry point. Entry: `main()` → `cli.app()` |
| `api.py` | FastAPI REST API server (~1800 loc). Entry: `app` |
| `repository.py` | `PaperRepository` — coordinator, delegates to sub-managers |
| `models.py` | Data classes: `PaperRecord`, `ImportResult`, `LabelInfo` |
| `bibtex.py` | BibTeX parser and text builder |
| `config.py` | Configuration loading, DeepSeek API key resolution |
| `lookup.py` | Unified metadata lookup: DOI, arXiv, PMID, PMCID |
| `downloader.py` | Multi-source PDF downloader with auth detection |
| `ai.py` | DeepSeek API client (translate, summarize, chat) |
| `pdf_util.py` | PDF text extraction via pypdf |
| `db_index.py` | SQLite FTS5 index for fast search (cache over filesystem) |
| `label_manager.py` | `LabelManager` — label CRUD and paper-label associations |
| `file_manager.py` | `FileManager` — file upload, metadata, sorting, reordering |
| `trash_manager.py` | `TrashManager` — trash/restore/permanent-delete lifecycle |
| `search_service.py` | `SearchService` — filesystem-based search fallback + presets |
| `inbox_store.py` | `InboxStore` — SQLite-backed inbox for PubMed scan results |
| `inbox_scanner.py` | `InboxScanner` — PubMed XML file scanner with rule matching |
| `http_client.py` | Shared HTTP fetch with exponential-backoff retry on 429 |
| `url_utils.py` | URL-based paper ID extraction and HTML metadata scraping |
| `url_patterns.json` | URL regex patterns for arXiv, DOI, PubMed, PMC |
| `project_manager.py` | `ProjectManager` — project CRUD, paper-project associations, vector DB RAG |
| `_version.py` | Dynamic version computation from git tags |
| `doi.py` | **Deprecated** — use `lookup.lookup_doi()` instead |

### 3.2 CLI (`cli.py`)

Built with **Typer**. All commands use a shared `get_repo()` factory that reads `PAPER_VAULT_DATA_DIR` env var (default: `data/`).

**Commands:**

| Command | Purpose |
|---|---|
| `init` | Create data directory layout |
| `add <key>` | Add/update a paper (manual fields or auto-fetch via DOI) |
| `list` | List all papers with title, author, year, labels |
| `show <key>` | Show one paper's full details + file locations |
| `search [query]` | Full-text search across all papers |
| `attach <key> <file>` | Attach a file to a paper |
| `import-bib <file>` | Import BibTeX `.bib` file |
| `import-zotero <dir>` | Import Zotero-exported BibLaTeX directory |
| `export-bib <output>` | Export filtered papers to BibTeX file |
| `labels list\|create\|rename\|delete\|add\|remove` | Label management subcommands |
| `server` | Start web UI via Docker Compose |
| `backup` | Create `.tar.gz` archive of data directory |
| `restore <file>` | Restore data from a backup archive |

### 3.3 REST API (`api.py`)

FastAPI server with CORS enabled for all origins. Served on port 8000 (configurable).

**Endpoints:**

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/papers` | List/search papers (query, year, type, author, title, label, preset) |
| `GET` | `/api/papers/{key}` | Get one paper |
| `POST` | `/api/papers` | Create paper from bib data |
| `POST` | `/api/papers/lookup` | Lookup metadata by DOI/PMID/arXiv |
| `POST` | `/api/papers/{key}/download` | Download PDF from online sources |
| `POST` | `/api/papers/{key}/files` | Upload file |
| `GET` | `/api/papers/{key}/files` | List files |
| `PUT` | `/api/papers/{key}/files/{filename}` | Update file metadata |
| `DELETE` | `/api/papers/{key}/files/{filename}` | Delete file |
| `PUT` | `/api/papers/{key}/files/reorder` | Reorder files |
| `GET` | `/api/files/{key}/{filename}` | Serve file |
| `POST` | `/api/papers/{key}/touch` | Mark paper as recently read |
| `POST` | `/api/papers/{key}/trash` | Move paper to trash |
| `GET` | `/api/trash` | List trashed papers |
| `POST` | `/api/trash/{key}/restore` | Restore from trash |
| `DELETE` | `/api/trash/{key}` | Permanently delete from trash |
| `POST` | `/api/trash/empty` | Empty trash |
| `GET` | `/api/trash/stats` | Trash count |
| `GET` | `/api/stats` | Library statistics |
| `GET` | `/api/labels` | List labels |
| `POST` | `/api/labels` | Create label |
| `POST` | `/api/labels/rename` | Rename label |
| `POST` | `/api/labels/delete` | Delete label |
| `POST` | `/api/papers/{key}/labels` | Set paper labels (replace all) |
| `POST` | `/api/papers/{key}/labels/{label}` | Add label to paper |
| `DELETE` | `/api/papers/{key}/labels/{label}` | Remove label from paper |
| `POST` | `/api/papers/{key}/star` | Set star color |
| `DELETE` | `/api/papers/{key}/star` | Remove star |
| `GET` | `/api/annotations/{key}/{filename}` | Get PDF annotations |
| `PUT` | `/api/annotations/{key}/{filename}` | Save PDF annotations |
| `DELETE` | `/api/annotations/{key}/{filename}` | Delete PDF annotations |
| `GET` | `/api/papers/{key}/notes` | Get notes markdown |
| `PUT` | `/api/papers/{key}/notes` | Save notes markdown |
| `GET` | `/api/ai/config` | Check DeepSeek config status |
| `POST` | `/api/ai/translate` | Translate title/abstract |
| `POST` | `/api/ai/summarize` | Generate structured summary |
| `POST` | `/api/ai/chat` | Chat about paper with history |
| `GET` | `/api/ai/data/{key}` | Load persisted AI data |
| `GET` | `/api/config` | Frontend config (data dir paths) |

### 3.4 Repository layer

`PaperRepository` is a **coordinator** that delegates to specialised sub-managers:

```
PaperRepository
├── self.labels   → LabelManager     (label CRUD + paper-label mapping)
├── self.files    → FileManager      (file upload, metadata, sorting)
├── self.trash    → TrashManager     (trash/restore/permanent-delete)
├── self.search_svc → SearchService  (filesystem search fallback + presets)
└── self.db_index → PaperDbIndex     (SQLite FTS5 index cache)
```

Initialized with a root path, expects `papers/` and `trash/` subdirectories.

**Key design decisions:**

- **File system as source of truth**: The SQLite index (`index.db`) is a cache for fast reads. Every write path simultaneously updates the index via `upsert()`.
- **Labels**: Stored in `data/labels.json`, containing both the label registry and the paper→labels mapping.
- **Metadata**: `meta.json` stores runtime-only data (timestamps, star). The canonical bib data is always `meta.bib`.
- **Files metadata**: Stored in `files.json` per paper, tracking `display_name`, `sort_order`, and `description`.
- **Permissions**: All written files get `chmod 0o666` for Docker/host coexistence. Errors are non-fatal.
- **Key deduplication**: Letter suffixes (`a`, `b`, …, `z`, `aa`, …) for conflict resolution. Legacy numeric suffixes also detected.
- **Search routing**: `list_papers` API uses `db_index.search()` when index is ready; falls back to `SearchService.search_filesystem()` during initial rebuild.

### 3.5 Metadata lookup (`lookup.py`)

Supports four ID types via `lookup_id(raw)`:

| ID Type | Pattern | API |
|---|---|---|
| DOI | `10.XXXX/...` | CrossRef REST API |
| arXiv | `NNNN.NNNNN` or `arXiv:NNNN.NNNNN` | arXiv API (Atom XML) |
| PMID | `12345678` (6+ digits) | NCBI E-utilities summary → CrossRef |
| PMCID | `PMC123456` | NCBI E-utilities summary → CrossRef |

### 3.6 PDF downloader (`downloader.py`)

Multi-source download with priority order:

1. arXiv (from `eprint` field with `archiveprefix=arXiv`)
2. PMC / PubMed Central (from `pmc` or `pmid` field)
3. bioRxiv / medRxiv (if DOI starts with `10.1101/`)
4. CrossRef content negotiation (`Accept: application/pdf`)
5. URL from metadata field (if it ends with `.pdf`)

Detects authentication-required responses (HTTP 401/403) and returns `auth_required` status so the frontend can prompt the user to authenticate in a popup.

### 3.7 AI module (`ai.py`)

Uses **DeepSeek API** (`api.deepseek.com/chat/completions`). Features:

- **Translation**: Title + abstract → Chinese (default) or other target language. JSON response parsing with fallback.
- **Summarization**: Structured summary (Motivation, Method, Key Results, Conclusion) with optional full-text context from PDF.
- **Chat**: Paper-aware Q&A with conversation history. System prompt provides paper context.

API key resolved in order: `config.json` `deepseek.api_key` → `deepseek.api_key_command` (shell command, e.g. `pass show api/deepseek`).

---

## 4. Frontend

### 4.1 Tech stack

- **React 18** with TypeScript
- **Vite** for dev/build
- **react-pdf** + pdfjs-dist for PDF rendering
- **marked** for Markdown rendering in notes and AI output
- No React Router — URL state via hash-based routing (`urlState.ts`)

### 4.2 Component tree

```
App
├── Tab bar                           # Logo + paper tabs + gear menu
│   ├── Home tab (logo + "Paper Vault") — replaces "Library" button
│   ├── Paper tabs (open papers, draggable)
│   └── Gear menu (far right)
├── Sidebar                           # Navigation tree
│   ├── ThemeToggle                   # Light/dark/system selector
│   ├── Filter by year / type / preset
│   ├── Label tree browser (hierarchical, /-separated)
│   │   └── LabelContextMenu          # Right-click: rename, delete, change color
│   ├── Inbox (with unread count)
│   ├── Calendar view
│   └── Trash (with count)
├── [Main area: library, detail, inbox, calendar, or trash]
│   ├── Library toolbar                # Local filter + full-text search
│   │   ├── Filter by title (client-side, instant)
│   │   ├── Search all papers (Enter to search, backend FTS5)
│   │   └── Active filter chips (label, year, type)
│   ├── Tabs (multi-paper tabs, drag-to-reorder)
│   │   └── PaperTab
│   │       ├── PaperDetail           # Bib fields, files, notes, AI
│   │       │   ├── Tabs              # Info, Notes, AI sub-tabs
│   │       │   │   ├── Info panel
│   │       │   │   ├── Notes panel   # Markdown editor + preview
│   │       │   │   └── AiPanel       # Translate, Summarize, Chat
│   │       │   └── File management (upload, reorder, delete)
│   │       │       └── TextViewer    # Plain text file viewer
│   │       └── PdfViewer             # PDF.js with annotations layer
│   ├── PaperList                     # Sortable table with batch actions
│   │   ├── Sort controls (title, author, year, date added)
│   │   ├── Checkbox batch selection
│   │   ├── Star toggle per row
│   │   └── Inline translation status
│   ├── CalendarView                  # Month-grid activity calendar
│   ├── Inbox                         # PubMed scan results table
│   │   ├── Filters: read/unread, added/not-added
│   │   └── RulesEditor               # Auto-labeling rules CRUD
│   └── [Trash: paper list with restore/delete actions]
├── Dialog components:
│   ├── AddPaperDialog                # Enter ID/URL → lookup → preview → create
│   ├── FetchDialog                   # Trigger PubMed inbox scan
│   ├── LabelManagerDialog            # Rename/delete labels, change colors
│   ├── LabelSearchDialog             # Browse and filter by label
│   ├── BatchLabelDialog              # Assign/remove labels in bulk
│   ├── BatchDownloadDialog           # Batch PDF download progress
│   ├── RebuildIndexDialog            # Reindex progress bar
│   └── AboutDialog                   # App version and credits
├── ResizableHandle                   # Draggable panel dividers
└── GearMenu                          # Settings: Pubmed dir, theme, reindex
```

Key component files in `frontend/src/components/`:

```
AboutDialog.tsx
AddPaperDialog.tsx
AiPanel.tsx
BatchDownloadDialog.tsx
BatchLabelDialog.tsx
BatchProjectSelect.tsx
CalendarView.tsx
CreateLabelDialog.tsx
CreateProjectDialog.tsx
EditLabelDialog.tsx
EditProjectDialog.tsx
FetchDialog.tsx
FilterChip.tsx
Inbox.tsx
LabelContextMenu.tsx
LabelFormDialog.tsx
LabelManagerDialog.tsx
LabelSearchDialog.tsx
ManageProjectsDialog.tsx
PaperAbstract.tsx
PaperDetail.tsx
PaperList.tsx
PaperListContextMenu.tsx
PdfViewer.tsx
PreviewToggle.tsx
ProjectBanner.tsx
ProjectChatDialog.tsx
ProjectChatPanel.tsx
ProjectPanel.tsx
RebuildIndexDialog.tsx
ResizableHandle.tsx
RulesEditor.tsx
Sidebar.tsx
SplitDetailLayout.tsx
Tabs.tsx
TextViewer.tsx
ThemeToggle.tsx
TranslatableTitle.tsx
```

### 4.3 State management

All state lives in `App.tsx` via `useState`. No Redux/Zustand.

- **Filters**: `filterLabel`, `filterYear`, `filterType`, `filterPreset` (sidebar-driven)
- **Search**: `fullTextQuery` (Enter to trigger backend FTS5), `localFilter` (instant client-side title filter)
- **Papers**: `papers` (filtered), `allPapers` (unfiltered cache), `trashPapers`
- **UI**: `sidebarWidth` (persisted in localStorage), `showAddDialog`, `showLabelManager`
- **Preview panel**: `previewVisible` (persisted in localStorage, manually toggled via toolbar button — NOT auto-triggered by selecting a paper), `previewPaper`, `previewPanelPos`, `previewPanelSize`
- **Multi-tab**: `openTabs` (persisted in localStorage), `activeTabId`
- **URL sync**: `parseHash()` / `buildHash()` in `urlState.ts` — bi-directional sync with `window.location.hash`

### 4.4 API client (`api.ts`)

All REST API calls go through `BASE = "/api"`. Vite dev server proxies `/api` to the Python backend. Functions cover every API endpoint with typed return values.

### 4.5 Theming

- Two CSS themes: `[data-theme="light"]` and `[data-theme="dark"]`
- `ThemeToggle` component manages `localStorage` persistence
- "system" mode listens to `prefers-color-scheme` media query

### 4.6 Label colors

10 deterministic colors assigned via hash of label name: `hashString(name) % 10` → CSS class `label-color-{0..9}`.

### 4.7 Star colors

Multi-color stars (Gmail-style) with cycling order: yellow → orange → red → purple → blue → green. Clicking cycles through colors; clicking again on the last color removes the star.

---

## 5. Electron Desktop App

Source files: `electron/main.ts` (main process), `electron/preload.js` (context bridge), `electron/dev.js` (dev entry via tsx).

### 5.1 Startup flow

```
electron/main.ts
  1. Resolve project root and app icon
  2. Optionally: start Vite dev server (unpackaged mode only)
  3. Find a free TCP port for the Python backend
  4. Start Python backend: uvicorn on 127.0.0.1:<port>
  5. Wait for backend to respond with HTTP 200
  6. Restore saved window state (position, size, maximized)
  7. Create BrowserWindow, set CSP headers, load frontend
```

### 5.2 Python discovery

- Prefers `.venv/bin/python` (project-local venv) if it exists
- Falls back to `uv run uvicorn`
- The backend port is passed to the renderer via `--api-port` CLI argument

### 5.3 Window state persistence

Window bounds and maximized state are saved to a JSON file in `app.getPath("userData")` on close. The URL hash is also captured so the last-viewed paper and filter state are restored on next launch.

### 5.4 IPC

File operations: `showItemInFolder`, `openFile`, `openFileDialog`, `openFolderDialog`.
App lifecycle: `quitApp`.
UI persistence: `saveUiState`, `loadUiState` (survives port changes across restarts).

### 5.5 Content Security Policy

Strict CSP headers are injected via `session.webRequest.onHeadersReceived`, allowing `'self'`, inline scripts/styles, WebSocket to Vite, `data:` images, and `blob:` workers.

### 5.6 Electron Builder

Packaging is configured in `electron/electron-builder.js`. Version for the packaged build is sourced from the Python `_version.py` via `scripts/sync-version.js`, passed as `extraMetadata.version`.

### 5.7 Preload script

`electron/preload.js` exposes a minimal `window.electronAPI` via `contextBridge`:
- `apiUrl`, `platform`, `isElectron`
- File/folder dialog invocations
- `saveUiState` / `loadUiState` for persisting frontend settings

---

## 6. Docker Deployment

### 6.1 Production (`Dockerfile`)

Single Python container running uvicorn on port 8000. Mounts `data/` volume and `config.json`.

### 6.2 Development (`docker-compose.yml`)

Two services:
- **backend**: Python with `--reload`, source mounted as volume
- **frontend**: Vite dev server with `Dockerfile.dev`, HMR via polling

Frontend proxies `/api` to backend via Vite config.

### 6.3 Production frontend (`frontend/Dockerfile`)

Builds with `vite build`, serves via nginx with `/api` proxied to backend.

---

## 7. Configuration

### 7.1 Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `PAPER_VAULT_DATA_DIR` | Data directory path | `data/` |
| `PAPER_VAULT_CONFIG_PATH` | Config file path override | (see `config.py`) |
| `PAPER_VAULT_LOCAL_DATA_DIR` | Host-side data dir (for "show in folder") | (empty) |
| `DEV_PORT` | Frontend dev server port | `8000` (Docker), `9000` (Electron) |
| `VITE_API_URL` | Backend API URL for Vite proxy | `http://localhost:8000` |

### 7.2 Config file (`config.json`)

Path resolution order:
1. `$PAPER_VAULT_CONFIG_PATH` env var
2. `./config.json` (project root)
3. `~/.config/paper-vault/config.json`

Structure:
```json
{
  "deepseek": {
    "api_key": "sk-...",
    "api_key_command": "pass show api/deepseek",
    "model": "deepseek-v4-flash"
  },
  "pubmed_data_dir": "/path/to/pubmed/data"
}
```

---

## 8. Backup System

- `backup` command: creates `.tar.gz` of the entire data directory
- `restore` command: extracts backup, auto-creates a pre-restore snapshot first
- `import-zotero`: auto-creates a `pre-import-*.tar.gz` snapshot before modifying data
- Options: `--no-files` excludes PDFs for smaller backups

---

## 9. Testing

Detailed tracking: [`docs/test-coverage.md`](test-coverage.md)

### Python backend — pytest

- **Location**: `tests/` (18 test files, 146+ tests)
- **Run**: `uv run pytest`
- **Pattern**: `tmp_path` fixture for isolated file I/O; `unittest.mock.patch` for network calls
- **Coverage by file**:

| Test file | What it covers |
|---|---|
| `test_api.py` | Batch download endpoint with mocked repo/downloader |
| `test_api_serializers.py` | `to_api_dict` and `_trashed_record_to_dict` |
| `test_ai.py` | DeepSeek API client (translate, summarize, chat) |
| `test_bibtex.py` | BibTeX parsing, entry splitting, text building |
| `test_cli.py` | CLI commands via `CliRunner` |
| `test_config.py` | Config file loading and DeepSeek key resolution |
| `test_db_index.py` | SQLite schema, upsert, search, rebuild |
| `test_doi.py` | DOI validation, CrossRef metadata (deprecated module) |
| `test_downloader.py` | Source detection, download success/failure/auth |
| `test_file_manager.py` | File save/delete/list/reorder/metadata |
| `test_label_manager.py` | Label CRUD, paper-label association, normalisation |
| `test_lookup.py` | Metadata lookup for DOI, arXiv, PMID, PMCID |
| `test_pdf_util.py` | PDF text extraction |
| `test_repository.py` | Paper CRUD, search, labels, import/export, files |
| `test_search_service.py` | Filesystem search, date/star/preset filters |
| `test_star_state.py` | Star set/remove/cycle |
| `test_trash_manager.py` | Trash/restore/permanent-delete lifecycle |
| `test_url_utils.py` | URL pattern matching, ID extraction |

### Frontend unit — vitest

- **Framework**: vitest + @testing-library/react + jsdom
- **Location**: `frontend/src/__tests__/` (18 test files, 220 tests)
- **Run**: `cd frontend && npm test` (or `npm run test:watch` for watch mode)
- **Pattern**: `vi.mock()` for API calls, `vi.fn()` for callbacks, `userEvent.setup()` for realistic interactions
- **Full coverage details**: [`docs/test-coverage.md`](test-coverage.md)

### E2E tests (`tests/e2e/`)

- **Framework**: Playwright
- **Location**: `tests/e2e/web/` (web mode), `tests/e2e/electron/` (Electron mode)
- **Run**:
  - `npm run build:web` — builds frontend, then runs web e2e tests on the built dist
  - `npm run build:electron` — builds Electron package, then runs electron e2e tests
  - `npm run build` — runs both builds each with their e2e tests
  - `npm run test:e2e` — standalone Playwright run
  - `npm run test:e2e:web` — web-only e2e tests
  - `npm run test:e2e:electron` — electron-only e2e tests
- **Isolation**: Each test run creates a temporary directory (`/tmp/paper-vault-e2e-*`) with seeded test data; cleaned up after completion (use `--keep-data` to preserve for debugging)
- **Architecture**:
  - `tests/e2e/scripts/test-web.sh` orchestrates web tests: starts Python backend + static file server with API proxy, runs Playwright, cleans up
  - `tests/e2e/scripts/test-electron.sh` orchestrates Electron tests: finds AppImage, creates isolated data dir, runs Playwright
  - `tests/e2e/scripts/serve-web.mjs` — minimal Node.js HTTP server serving frontend dist and proxying `/api` to the backend (zero extra dependencies)
  - `tests/e2e/fixtures/seed-data.sh` — creates a minimal test data directory with one paper
- **Scenarios covered**:
  - Application loads and displays core layout
  - Search bar is functional
  - Static assets (JS, CSS) load without 404s
  - Trash view loads without error
  - Seeded paper is visible in the paper list
  - (Web) Label manager dialog opens
  - (Electron) Window size is reasonable
  - (Electron) Backend API is accessible
  - (Electron) IPC bridge works (if exposed)

---

## 10. Key Design Decisions

1. **File-over-DB**: No database means zero setup, easy manual inspection, git-friendly diffs, and trivial backup. The trade-off is limited query performance (linear scan) and no full-text index.

2. **Two metadata files**: `meta.bib` is the authoritative source; `meta.json` stores runtime-only data (timestamps, star). This ensures bib data remains portable to other tools.

3. **Labels as JSON, not files**: Labels are stored in a single `labels.json` rather than as filesystem tags or directories, enabling efficient label rename/delete operations.

4. **Files metadata alongside files**: `files.json` provides display names and sort order without requiring filename changes.

5. **Trash is a move, not a flag**: Physical file move to `data/trash/` means reads never hit trashed files. Restore reverses the move.

6. **Dual CLI + Web**: The CLI provides scripting/automation capability; the web UI provides visual browsing, PDF viewing, and annotations.

7. **Electron as orchestrator**: The desktop app is a thin shell that spawns the Python backend and connects to a Vite dev server, rather than bundling the frontend. This keeps development iteration fast.
