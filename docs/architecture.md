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
│   ├── main.js               # Main process (spawns backend + vite)
│   ├── preload.js            # Context bridge
│   └── electron-wrapper.sh   # .desktop file launcher
├── tests/                    # pytest tests
│   ├── test_bibtex.py
│   ├── test_cli.py
│   ├── test_doi.py
│   └── test_repository.py
├── scripts/                  # Utility scripts
│   ├── bashrc.sh             # Bash shortcuts (paper-xxx functions)
│   └── generate-icon.py      # App icon generation
├── assets/                   # App icons (.svg, .png, .desktop)
├── data/
│   ├── papers/               # One subdirectory per paper
│   ├── trash/                # Trashed papers
│   └── labels.json           # Global label definitions
├── docs/
│   ├── overview.md
│   ├── architecture.md       # This file
│   ├── cli.md
│   └── development.md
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
├── ai-data.json              # Persisted AI results (translations, summaries, chat)
└── files/
    ├── fulltext.pdf
    ├── <filename>.annotations.json  # PDF annotations per file
    ├── notes.md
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
| `*.annotations.json` | Per-PDF annotation data (highlights, free-text markers). | JSON |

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
```

### 2.4 Trash system

When a paper is trashed, the entire key directory is moved from `data/papers/<key>/` to `data/trash/<key>/`. If the same key already exists in trash (e.g. trash+restore cycle), a numeric suffix is appended (e.g. `key-1`). Restore moves it back, adjusting the key if a paper with the same key already exists in the library.

---

## 3. Python Backend

### 3.1 Package structure

| Module | Responsibility |
|---|---|
| `cli.py` | Typer-based CLI entry point. Entry: `main()` → `cli.app()` |
| `api.py` | FastAPI REST API server. Entry: `app` |
| `repository.py` | `PaperRepository` — coordinator (~480 loc), delegates to sub-managers |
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
| `http_client.py` | Shared HTTP fetch with exponential-backoff retry on 429 |
| `doi.py` | **Deprecated** — use `lookup.lookup_doi()` instead |
| `url_utils.py` | URL-based paper ID extraction and HTML metadata scraping |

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
├── SearchBar                         # Full-text search input
├── Sidebar                           # Navigation tree
│   ├── ThemeToggle                   # Light/dark/system selector
│   ├── Filter by year / type
│   ├── Label tree browser
│   └── Presets (starred, recent)
├── [Main area: library or detail]
│   ├── Tabs (multi-paper tabs)
│   │   └── PaperTab
│   │       ├── PaperDetail           # Bib fields, files, notes, AI
│   │       │   ├── Tabs              # Info, Notes, AI sub-tabs
│   │       │   │   ├── Info panel
│   │       │   │   ├── Notes panel   # Markdown editor + preview
│   │       │   │   └── AiPanel       # Translate, Summarize, Chat
│   │       │   └── File management
│   │       └── PdfViewer             # PDF.js with annotations
│   └── PaperList                     # Sortable table view
│       ├── Sort controls
│       ├── Checkbox batch selection
│       └── Star toggle per row
├── AddPaperDialog                    # Modal: lookup by ID → preview → create
└── LabelManagerDialog                # Modal: rename/delete labels
```

### 4.3 State management

All state lives in `App.tsx` via `useState`. No Redux/Zustand.

- **Filters**: `filterYear`, `filterType`, `filterLabel`, `filterPreset`
- **Papers**: `papers` (filtered), `allPapers` (unfiltered cache), `trashPapers`
- **UI**: `sidebarWidth` (persisted in localStorage), `showAddDialog`, `showLabelManager`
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

### 5.1 Startup flow

```
electron/main.js
  1. Find a free TCP port for the Python backend
  2. Start Python backend: uvicorn paper_vault.api:app on 127.0.0.1:<port>
  3. Start Vite dev server (npm run dev in frontend/)
  4. Wait for both to respond with HTTP 200
  5. Create BrowserWindow, load http://127.0.0.1:<vite-port>
```

### 5.2 Python discovery

- Prefers `.venv/bin/python3` if it exists
- Falls back to `uv run uvicorn`

### 5.3 Window state persistence

Window bounds and maximized state are saved to `app.getPath("userData")/window-state.json` on close. The URL hash is also captured so the last-viewed paper is restored on next launch.

### 5.4 IPC

Minimal: `showItemInFolder` (open file in native file manager) and `quitApp`.

### 5.5 Content Security Policy

Strict CSP headers are added to all responses, allowing `'self'`, inline scripts/styles, WebSocket to Vite, `data:` images, and `blob:` workers.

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
    "api_key_command": "pass show api/deepseek"
  }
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

- **Framework**: pytest
- **Location**: `tests/`
- **Coverage**:
  - `test_bibtex.py` — BibTeX parsing and building
  - `test_cli.py` — CLI commands via `CliRunner`
  - `test_doi.py` — DOI validation, CrossRef response parsing, PDF download
  - `test_repository.py` — CRUD, search, labels, import/export, files
- **Pattern**: Use `tmp_path` fixture for isolated file I/O tests
- **Mocking**: `unittest.mock.patch` for network-dependent code (CrossRef, arXiv APIs)
- **Run**: `uv run pytest`

---

## 10. Key Design Decisions

1. **File-over-DB**: No database means zero setup, easy manual inspection, git-friendly diffs, and trivial backup. The trade-off is limited query performance (linear scan) and no full-text index.

2. **Two metadata files**: `meta.bib` is the authoritative source; `meta.json` stores runtime-only data (timestamps, star). This ensures bib data remains portable to other tools.

3. **Labels as JSON, not files**: Labels are stored in a single `labels.json` rather than as filesystem tags or directories, enabling efficient label rename/delete operations.

4. **Files metadata alongside files**: `files.json` provides display names and sort order without requiring filename changes.

5. **Trash is a move, not a flag**: Physical file move to `data/trash/` means reads never hit trashed files. Restore reverses the move.

6. **Dual CLI + Web**: The CLI provides scripting/automation capability; the web UI provides visual browsing, PDF viewing, and annotations.

7. **Electron as orchestrator**: The desktop app is a thin shell that spawns the Python backend and connects to a Vite dev server, rather than bundling the frontend. This keeps development iteration fast.
