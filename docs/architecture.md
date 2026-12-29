# Paper Vault Architecture

## Overview

Paper Vault is a file-based reference manager for researchers. Its core design principle is that every paper is stored as a directory containing a plain-text BibTeX file (`meta.bib`) plus regular attachment files, so the library itself — papers, labels, notes, attachments — is fully readable from disk without any database and interoperable with any BibTeX tool. SQLite appears only in auxiliary roles: `index.db` is an auto-rebuildable full-text search cache (the app falls back to a filesystem scan while it is unavailable), and `inbox.db` is the authoritative store for the PubMed inbox feature (rules, entries, scan records).

---

## 1. Project Layout

```
paper-vault/
├── backend/
│   ├── paper_vault/          # Python backend package
│   │   └── static/           # pdf.js viewer assets (served at /static)
│   └── tests/                # pytest unit tests
├── frontend/                 # React + TypeScript SPA
│   └── src/
│       ├── api.ts            # REST API client
│       ├── types.ts          # Shared TypeScript types
│       ├── urlState.ts       # URL hash → app state
│       ├── appUtils.ts       # Theme + localStorage helpers
│       ├── labelColors.ts    # Deterministic label color hashing
│       ├── starColors.ts     # Multi-color star definitions
│       ├── listNav.ts        # j/k keyboard list navigation
│       ├── paperListUtils.ts # Paper list sort/format helpers
│       ├── App.tsx           # Main app component (all state)
│       ├── App.css           # All styles (light/dark theme)
│       ├── components/       # view components (see §4.2)
├── electron/                 # Electron desktop shell
│   ├── main.ts               # Main process (spawns backend)
│   ├── preload.js            # Context bridge
│   └── electron-wrapper.sh   # development/fallback launcher (desktop entry runs installed app)
├── chrome-extension/         # Unpacked Chrome extension (see §5.8)
│   ├── manifest.json         # MV3: activeTab + scripting + storage
│   ├── popup.html/.css/.js   # "send this page to the open directory" popup
│   └── icons/                # Action and extension icons
├── shared/                   # Cross-runtime helpers (Electron main + tests)
├── tests/
│   └── e2e/                  # Playwright E2E tests (Electron mode)
├── scripts/                  # Utility scripts
│   ├── backup-split.sh       # Split core/attachment backup (snapshot generations; or tar.zst archives)
│   ├── clean.sh
│   ├── explore-zotero.py     # Zotero sqlite explorer
│   ├── generate-icon.py      # App icon generation (SVG → PNG)
│   ├── install-built.sh      # atomic install to ~/.local/opt/paper-vault
│   ├── install-icon.sh       # refresh .desktop entry for the installed app
│   ├── merge-duplicate-labels.py
│   ├── prepare-pdfjs.sh      # Installs the pinned pdf.js into frontend/public/vendor
│   └── upgrade-pdfjs.sh      # Bumps the pdf.js pin to the latest stable release
├── assets/                   # App icons (.svg, .png, .desktop)
├── data/
│   ├── papers/               # One subdirectory per paper
│   ├── trash/                # Trashed papers (plus .snapshots/ deletion safety net)
│   ├── labels.json           # Global label definitions
│   ├── citations.json        # Citation graph between papers (PMID/DOI → refs/cited-by)
│   ├── index.db              # SQLite FTS5 search index
│   └── inbox.db              # Inbox rules, entries, scan records
├── docs/
│   ├── architecture.md           # This file (data model, backend, frontend, Electron)
│   ├── dev-workflow.md           # Dev environment setup, workflow, patterns
│   ├── build-and-deploy.md       # Packaging and distribution
│   └── test-coverage.md          # Test coverage tracking
├── forge.config.ts            # Electron Forge config
├── vite.main.config.ts        # Vite config for Electron main process
├── vite.preload.config.ts     # Vite config for preload
├── vite.renderer.config.ts    # Vite config for frontend renderer
├── pyproject.toml             # Python dependencies
├── package.json               # Electron app definition
├── config.json.template       # DeepSeek API key template
└── README.md
```

---

## 2. Data Model

### 2.1 Paper directory structure

```
data/papers/<citekey>/
├── meta.bib                  # BibTeX entry (single entry per file)
├── meta.json                 # Runtime metadata (timestamps, star, extra URLs)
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
| `meta.json` | Runtime metadata: `added_at`, `last_read_at`, `star` (color) and `urls` (extra URLs beyond the primary `meta.bib` `url`). Not the canonical source. | JSON |
| `files.json` | Per-file display names, descriptions, sort_order. | JSON |
| `ai-data.json` | Cached AI results: `translate.result`, `summary.result`, `chat.messages`; PDF annotations under `annotations`; PDF translation notes under `pdfNotes`. | JSON |
| `labels.json` | Global label store: label registry, live paper-key-to-labels mapping (a trashed paper's labels move into its trash `meta.json`), badge colours (`label_colors`) and row-text colours (`label_text_colors`). | JSON |
| `citations.json` | Citation graph over the whole library: one node per work (keyed by PMID, else DOI) holding its ``references`` and ``citations`` lists. Rebuildable cache — deleting it only forces the next refresh to re-query OpenAlex. | JSON |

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
    urls: list[str]       # associated URLs, primary (meta.bib `url`) first
```

A record can carry several associated URLs. The first is stored in the BibTeX `url` field so existing single-URL readers keep working, and the remaining ones live in `meta.json` under `urls`; the API returns the combined, deduplicated list as `urls`, and `create_paper` / `update_paper` accept `urls` to replace it.

The `fields["author"]` value is a BibTeX `and`-separated string (e.g.
`"Hu, Huiqian and Zhao, Huanbin"`). Authors are **structured at the API
boundary** by `authors.py`: `to_api_dict` adds an `authors` list to each paper
response (`[{family, given, name, ...}]`), and `create_paper`/`update_paper`
accept `{ authors: [...] }` which is serialized back into the BibTeX string for
storage. The `author` string is preserved for backward compatibility. This lets
the UI render/edit authors as people rather than the raw BibTeX string.

### 2.4 Trash system

When a paper is trashed, the entire key directory is moved from `data/papers/<key>/` to `data/trash/<key>/`. The move itself reserves the trash name: `os.rename` is attempted in a single step and, when the name is taken, the next numeric suffix (`<key>_1`, `<key>_2`, …) is tried, so two writers racing on the same key cannot both win (legacy letter-suffixed keys such as `keya` are still tolerated in existing libraries). A cross-device move falls back to copy+delete. Restore moves it back, adjusting the key if a paper with that key already exists in the library; when the bib key has to be rewritten and that write fails, the restore aborts before moving anything, because the directory name is the paper's identity. Label associations travel with the paper: trashing writes them into the trashed `meta.json` and removes them from `labels.json` (so sidebar counts cover only live papers), and restore re-applies them to the possibly re-keyed paper. Permanently deleting an entry drops any leftover association that no live paper owns.

Only the move is a required step. `meta.json`'s `deleted_at` is display-only: a failed write is logged and the entry simply carries no deletion time. The search index is a rebuildable cache, so index errors are logged and skipped, and the next rebuild reconciles. Neither is rolled back — a compensating move hits the same fault (`ENOSPC`/`EIO`/`EROFS`), can land on a path another writer has taken since, and does not exist at all if the process died between the two steps.

Before a permanent delete (single or `empty_trash`), `TrashManager` copies the small per-paper metadata (`meta.bib`, `meta.json`, `files.json`, `notes.md`, `ai-data.json`) into `data/trash/.snapshots/<timestamp>-<key>/` and writes a `manifest.json` listing the attachments that were **not** copied. Attachments are excluded on purpose: duplicating multi-gigabyte PDFs on every delete would silently double disk usage, so full attachment protection stays with the external backup. A failed snapshot aborts the delete (`OSError`, HTTP 500), leaving the trash entry untouched; `empty_trash` continues with the other entries. The newest 200 snapshots are kept and older ones pruned; `.snapshots` is hidden from the trash API by the dot-prefix guard.

---

## 3. Python Backend

### 3.1 Package structure

| Module | Responsibility |
|---|---|
| `api.py` | FastAPI app assembly: lifespan, security middleware, exception handlers and shared response serializers (530 loc). Entry: `app` |
| `providers.py` | Lazy process-wide providers: the `PaperRepository` and `InboxStore` singletons, their one-time initialisation, the index-rebuild thread, and the `configure()` / `reset()` seams used by tests |
| `paper_routes.py` | Paper listing, CRUD, lookup, stats and reindex endpoints (`/api/papers`, `/api/stats`, `/api/reindex`) |
| `file_routes.py` | Download, upload, PDF import, attachment and signed-URL endpoints |
| `label_routes.py` | Label definitions, paper-label associations and batch label endpoints |
| `trash_routes.py` | Trash, restore, permanent delete, trash listing and stats |
| `config_routes.py` | Config read/write, PubMed data dir and inbox max-age |
| `inbox_routes.py` | Inbox rules, entries, scan records and background fetch tasks |
| `ai_data_routes.py` | Annotations, notes, inbox notes, AI data and PDF notes |
| `ai_routes.py` | AI config, translate, summarize, chat and paper interpretation |
| `repository.py` | `PaperRepository` — coordinator, delegates to sub-managers |
| `models.py` | Data classes: `PaperRecord`, `ImportResult`, `LabelInfo` |
| `authors.py` | Structured author-name parsing / formatting (BibTeX ``and``-string ↔ list of names; display + ``et al.``) |
| `bibtex.py` | BibTeX parser and text builder |
| `config.py` | Configuration loading, DeepSeek API key resolution |
| `constants.py` | Shared HTTP user agent and default DeepSeek model name |
| `lookup.py` | Unified metadata lookup: DOI, arXiv, PMID, PMCID |
| `abstract_sources.py` | Abstract backfill for a missing abstract (Europe PMC, PubMed efetch) |
| `downloader.py` | Multi-source PDF downloader with auth detection |
| `oa_sources.py` | Open-access copy discovery (Unpaywall, Europe PMC) for paywalled DOIs |
| `ai.py` | DeepSeek API client (translate, summarize, chat) |
| `pdf_util.py` | PDF text extraction via pypdf |
| `db_index.py` | SQLite FTS5 index for fast search (cache over filesystem) |
| `label_manager.py` | `LabelManager` — label CRUD and paper-label associations |
| `label_policy.py` | Label path policy: which names may become labels, and which may be targeted by an inbox rule (see `docs/label-policy.md`) |
| `file_manager.py` | `FileManager` — file upload, metadata, sorting, reordering |
| `trash_manager.py` | `TrashManager` — trash/restore/permanent-delete lifecycle |
| `search_service.py` | `SearchService` — filesystem-based search fallback + presets |
| `inbox_store.py` | `InboxStore` — SQLite-backed inbox for PubMed scan results |
| `inbox_scanner.py` | `InboxScanner` — PubMed XML file scanner with rule matching |
| `http_client.py` | Shared HTTP fetch with exponential-backoff retry on 429/503 |
| `sql_like.py` | LIKE pattern helpers (`ESCAPE` clause + `%`/`_`/`\` escaping) shared by the index and inbox stores |
| `file_io.py` | Atomic file writes (temp file + `os.replace`) and corrupt-JSON-safe reads |
| `pdf_import.py` | PDF import: first-page text → DOI extraction → verified DOI lookup (DeepSeek-assisted) → record + file attach |
| `pmc_cloud.py` | PMC Cloud Service (AWS S3) full-text resolution via versioned metadata; throttled requests |
| `citations.py` | `CitationStore` — citation graph (references / cited-by) persisted in `data/citations.json`; OpenAlex lookup + identifier normalization. `CitationBatchJob` — library-wide background refresh |
| `citation_routes.py` | Citation + identifier-locate REST endpoints (`/api/citations/*`) |
| `dedup.py` | Library-wide duplicate detection (union-find over PMID / normalized DOI / title+year), merge preview, and merge into a new entry |
| `dedup_dismiss.py` | Persistence for groups marked “not a duplicate” (`data/duplicates_dismissed.json`) |
| `dedup_verify.py` | Resolve a group's identifiers against external records, flag wrong fields, propose PMID/DOI/PMCID corrections |
| `dedup_routes.py` | Duplicate scan, dismiss/restore, verify and merge REST endpoints (`/api/papers/duplicates*`) |
| `task_progress.py` | `TaskProgress` — thread-safe progress tracker shared by the index rebuild and the citation batch refresh |
| `url_utils.py` | URL-based paper ID extraction and HTML metadata scraping |
| `url_patterns.json` | URL regex patterns for arXiv, DOI, PubMed, PMC |
| `extension_routes.py` | Browser-extension bridge (`/api/extension/*`): liveness probe, current-directory report, add-a-page-from-a-tab and the merge of a stored record with the page (see §5.8) |
| `instance.py` | Discovery file read/write and the CLI/MCP client-side resolution order |
| `client.py` | Standard-library REST client shared by the CLI and MCP server |
| `cli.py` | `paper-vault` command-line interface (argparse, no third-party dependency) |
| `mcp_server.py` | MCP stdio server exposing the REST surface as tools (optional `agent` extra) |
| `ui_bus.py` | In-memory UI state snapshot and bounded, leased command queue |
| `ui_routes.py` | `/api/ui/*` presentation-channel endpoints |
| `_version.py` | Dynamic version computation from git tags |
| `static/` | pdf.js viewer assets (web viewer + `pdf-enhancer`), served at `/static` |

### 3.2 REST API

FastAPI server bound to `127.0.0.1` on a port the Electron shell picks at startup in both dev and packaged builds, preferring the range [47821, 47825] so the browser extension finds it without a full scan and falling back to any free port. CORS allows only local dev origins and the `file://` null origin, and requests with an untrusted `Host` or `Origin` are rejected. When `PAPER_VAULT_API_TOKEN` is set (the Electron shell always sets it), every `/api` request must carry `X-Paper-Vault-Token`. The one exception is the browser-extension channel: `/api/extension/*` also accepts the shell's stable `PAPER_VAULT_EXTENSION_TOKEN` (see §5.8) and its `chrome-extension://<id>` origin, `/api/extension/ping` needs no token at all, and no other route accepts either. Direct file URLs (`/api/files/*`) cannot attach a header; the renderer mints a short-lived (one-hour), path-scoped signature for each one through `POST /api/files/{key}/{filename}/url`, which requires the header token. Such a URL authorizes only that file and cannot call the rest of the API. Without a token (standalone dev backend), `/api` only accepts direct loopback clients, because the `Host` header is client-controlled and cannot identify a remote caller.

**Endpoints (112 operations across 98 paths, distributed across the route modules listed in §3.1; `api.py` only assembles the app):**

Every handler is a plain `def`, so FastAPI runs it in the threadpool: a slow download or lookup does not block the event loop. Network-bound endpoints (download, PDF import, AI calls) stay request-scoped rather than becoming queued jobs — the frontend already drives batch download one key at a time and shows per-item progress, and the AI client caps each call at 120 s. They are bounded instead: uploads by `_MAX_UPLOAD_BYTES`, batch download by `_MAX_BATCH_DOWNLOAD_KEYS`, and the index rebuild (the one genuinely long task) runs on its own thread with a progress endpoint.

| Method | Path | Purpose |
|---|---|---|
| **Papers** | | |
| `GET` | `/api/papers` | List/search papers (query, year, type, author, title, label, `label_include_sub`, preset, date_from/to, sort, limit/offset) |
| `GET` | `/api/papers/calendar` | Day-level `added_at` counts. `source=papers` (library) filters by `year`, `label`, `label_include_sub`, `type`, `preset`, `query`; `source=inbox`/`archived` accept only `source` and `year` and ignore paper filters |
| `GET` | `/api/papers/position` | Zero-based position of a paper in the current sort order (locates papers beyond the client cache) |
| `GET` | `/api/papers/{key}` | Get one paper |
| `POST` | `/api/papers` | Create paper from bib data (optional `download_pdf`) |
| `PUT` | `/api/papers/{key}` | Update paper (merge `fields`). When author/year/title change, re-keys the paper (renames dir + syncs bib key, labels, inbox, index) and returns `previous_key`; a failed `meta.bib` write rolls the rename back and answers 500 |
| `POST` | `/api/papers/{key}/touch` | Mark paper as recently read |
| `POST` | `/api/papers/lookup` | Lookup metadata by DOI/arXiv/PMID/PMCID/URL; may return `candidates`, `requires_browser`, or `url_fallback` |
| `POST` | `/api/papers/import-pdf` | Import a PDF file as a new paper record (extract first-page text → find/lookup DOI → verify title, optionally with DeepSeek → attach the PDF). Returns the paper dict plus `import_source`/`import_title_matched` |
| `POST` | `/api/papers/{key}/download` | Serve local PDF, else download from online sources |
| `POST` | `/api/papers/batch-download` | Batch PDF download (sequential, at most 100 keys per request) |
| `GET` | `/api/papers/{key}/notes` | Get notes markdown |
| `PUT` | `/api/papers/{key}/notes` | Save notes markdown (writes `notes.md` directly) |
| `GET` | `/api/papers/{key}/inbox-note` | Get inbox note (from `ai-data.json`) |
| `PUT` | `/api/papers/{key}/inbox-note` | Save inbox note |
| **Files** | | |
| `GET` | `/api/papers/{key}/resources` | Paper + file list with `has_annotations` flags |
| `GET` | `/api/papers/{key}/files` | List files |
| `GET` | `/api/papers/{key}/pdf-text` | Extracted PDF text for agents (`max_chars`, `pages` like `1-3,7`); page-marked, truncated |
| `POST` | `/api/papers/{key}/files` | Upload file (multipart; 409 `duplicate` on MD5 match) |
| `PUT` | `/api/papers/{key}/files/{filename}` | Update file metadata |
| `DELETE` | `/api/papers/{key}/files/{filename}` | Delete file |
| `PUT` | `/api/papers/{key}/files/reorder` | Reorder files |
| `GET` | `/api/files/{key}/{filename:path}` | Serve file |
| `POST` | `/api/files/{key}/{filename:path}/url` | Mint a short-lived, path-scoped token for a direct file URL |
| **Trash** | | |
| `POST` | `/api/papers/{key}/trash` | Move paper to trash |
| `GET` | `/api/trash` | List trashed papers |
| `POST` | `/api/trash/{key}/restore` | Restore from trash |
| `DELETE` | `/api/trash/{key}` | Permanently delete from trash |
| `POST` | `/api/trash/empty` | Empty trash |
| `GET` | `/api/trash/stats` | Trash count |
| **Labels** | | |
| `GET` | `/api/labels` | List labels (name, count, color, count_with_sub, text_color) |
| `POST` | `/api/labels` | Create label |
| `POST` | `/api/labels/rename` | Rename label (incl. descendants) |
| `POST` | `/api/labels/color` | Update label colour; `target` = `badge` (default) or `text` (paper-list row text) |
| `POST` | `/api/labels/delete` | Delete label (incl. descendants) |
| `POST` | `/api/papers/{key}/labels` | Add label to paper |
| `POST` | `/api/papers/{key}/labels/remove` | Remove label from paper |
| `POST` | `/api/papers/labels/batch` | Batch add/remove labels (serialized RMW of `labels.json`) |
| **Stars** | | |
| `POST` | `/api/papers/{key}/star` | Set star color |
| `DELETE` | `/api/papers/{key}/star` | Remove star |
| **Annotations** (stored in `ai-data.json` under `annotations`) | | |
| `GET` | `/api/annotations/{key}/{filename}` | Get PDF annotations |
| `PUT` | `/api/annotations/{key}/{filename}` | Save PDF annotations |
| `DELETE` | `/api/annotations/{key}/{filename}` | Delete PDF annotations |
| **AI** | | |
| `GET` | `/api/ai/config` | Check DeepSeek config status |
| `POST` | `/api/ai/translate` | Translate title/abstract (cached in `ai-data.json`) |
| `POST` | `/api/ai/translate-text` | Translate arbitrary text |
| `POST` | `/api/ai/translate-batch` | Batch translate |
| `POST` | `/api/ai/summarize` | Generate structured summary |
| `POST` | `/api/ai/chat` | Chat about paper with history |
| `GET` | `/api/ai/data/{key}` | Load persisted AI data |
| `POST` | `/api/ai/pdf-note` | Create PDF translation note |
| `POST` | `/api/ai/pdf-note/delete` | Delete PDF note |
| `POST` | `/api/ai/pdf-note/update` | Update PDF note |
| **Reindex** | | |
| `POST` | `/api/reindex` | Start async index rebuild |
| `GET` | `/api/reindex/progress` | Rebuild progress snapshot |
| **Inbox** | | |
| `GET` | `/api/inbox/load-progress` | Inbox store warm-up status |
| `GET` | `/api/inbox/stats` | Entry counts (total/unread/inbox/archived) |
| `GET` | `/api/inbox/rules` | List rules |
| `POST` | `/api/inbox/rules` | Create rule (keyword/author/affiliation/journal/cite) |
| `PUT` | `/api/inbox/rules/{rule_id}` | Update rule |
| `DELETE` | `/api/inbox/rules/{rule_id}` | Delete rule |
| `GET` | `/api/inbox/entries` | List entries (status, query, archived, sort_by, paginated) |
| `GET` | `/api/inbox/entries/{entry_id}` | Get one entry |
| `POST` | `/api/inbox/entries/{entry_id}/mark-read` | Mark read |
| `POST` | `/api/inbox/entries/{entry_id}/restore` | Mark unread |
| `POST` | `/api/inbox/entries/{entry_id}/archive` | Archive entry |
| `POST` | `/api/inbox/entries/{entry_id}/unarchive` | Unarchive entry |
| `POST` | `/api/inbox/entries/{entry_id}/add-to-library` | Add entry to library (builds bib + key, applies the labels that already exist and reports the rest in `skipped_labels`, optional `note` written to `notes.md`) |
| `GET` | `/api/inbox/entries/{entry_id}/labels` | Get labels carried to library (explicit + rule-derived) |
| `PUT` | `/api/inbox/entries/{entry_id}/labels` | Set entry labels (all must already exist; unknown names are rejected) |
| `POST` | `/api/inbox/entries/{entry_id}/translate-title` | Translate entry title |
| `POST` | `/api/inbox/entries/{entry_id}/translate-abstract` | Translate entry abstract |
| `POST` | `/api/inbox/fetch` | Start scan (background thread) |
| `POST` | `/api/inbox/fetch-cancel/{task_id}` | Cancel scan |
| `GET` | `/api/inbox/fetch-progress/{task_id}` | Scan progress + logs |
| `POST` | `/api/inbox/fetch-cleanup/{task_id}` | Discard task state |
| `GET` | `/api/inbox/scan-records` | Recent scan records |
| **Page extraction** | |
| `POST` | `/api/pages/extract` | Extract metadata from a web page |
| **Browser extension** | |
| `GET` | `/api/extension/ping` | Identify the backend (no token: the extension needs it to find the port) |
| `GET` | `/api/extension/state` | Directory the app is browsing (the extension's default target) |
| `POST` | `/api/extension/add` | Create the paper for a browser tab, or merge the page into the one already stored; label it, optionally download the PDF |
| **Citations** | |
| `GET` | `/api/citations/locate` | Find a library paper by `pmid` or `doi` (404 when absent) |
| `GET` | `/api/citations/stats` | Node/link counters for the stored citation graph |
| `GET` | `/api/citations/{key}` | Stored references/citations for a paper, with library `key` resolved per related work |
| `POST` | `/api/citations/{key}/refresh` | Fetch fresh references/citations from OpenAlex and persist them |
| `POST` | `/api/citations/refresh-all` | Start a background refresh for the whole library (`force=true` re-fetches papers that already have data) |
| `GET` | `/api/citations/refresh-all/progress` | Batch refresh progress (total/current/percent + updated/skipped/failed) |
| `POST` | `/api/citations/refresh-all/cancel` | Stop the batch refresh after the current paper |
| **Duplicates** | |
| `GET` | `/api/papers/duplicates` | Scan the library; groups that share a PMID, normalized DOI, or distinctive title+year |
| `POST` | `/api/papers/duplicates/plan` | Load every source's fields/files/AI data plus a suggested merged result |
| `POST` | `/api/papers/duplicates/merge` | Create a new merged paper from the chosen fields, copy selected files/AI data, then trash the sources |
| `POST` | `/api/papers/duplicates/merge-batch` | Merge several groups that need no review with the backend's suggested values; groups with identifier warnings are skipped and reported |
| **Config / Stats** | | |
| `GET` | `/api/config` | Frontend config (data dirs, version, pubmed dir) |
| `POST` | `/api/config/pubmed-data-dir` | Set pubmed data dir (writes `config.json`) |
| `GET` | `/api/stats` | Library statistics |
| **UI presentation (agent control)** | | |
| `GET` | `/api/ui/state` | Renderer snapshot and heartbeat status |
| `PUT` | `/api/ui/state` | Renderer reports its presentation state |
| `GET` | `/api/ui/snapshot` | Queue diagnostics (connection, pending, recent commands) |
| `POST` | `/api/ui/commands` | Enqueue a whitelisted UI command; `wait_ms` waits for the result |
| `GET` | `/api/ui/commands/next` | Renderer long-polls for the next command |
| `GET` | `/api/ui/commands/{id}` | Command status and result |
| `POST` | `/api/ui/commands/{id}/result` | Renderer reports completion |
| `POST` | `/api/ui/commands/{id}/cancel` | Cancel a pending command |
| `GET` | `/api/ui/idle` | Wait until the command queue is empty |

The CLI (`paper_vault.cli`) and MCP server (`paper_vault.mcp_server`) are thin clients of this REST API. They discover the running app through `paper_vault/instance.py` (`instance.json` with port and per-launch token) and share `paper_vault/client.py`; neither writes paper data directly. See `docs/agent-interfaces.md` for the full design and command catalog.

### 3.3 Repository layer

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
- **Labels**: Stored in `data/labels.json`, containing both the label registry and the live paper→labels mapping. A trashed paper's associations live in its trash `meta.json` until it is restored or permanently deleted.
- **Metadata**: `meta.json` stores runtime-only data (timestamps, star, extra URLs). The canonical bib data is always `meta.bib`.
- **Files metadata**: Stored in `files.json` per paper, tracking `display_name`, `sort_order`, and `description`.
- **Permissions**: metadata writes use `file_io.DEFAULT_FILE_MODE` (`0o644`, group-readable, not group-writable); a failed `chmod` is non-fatal.
- **Key deduplication**: existing `papers/<key>/` first wins and the next free numeric suffix `_1`, `_2`, … is taken (per `docs/key-conventions.md` §4); legacy letter-suffixed keys already in a library are tolerated but never generated.
- **Search routing**: `list_papers` API uses `db_index.search()` when index is ready; falls back to `SearchService.search_filesystem()` during initial rebuild. A label filter is resolved to a paper-key set from `labels.json` first (`LabelManager.matching_keys`), and the index query is narrowed by those keys: the index's own `labels` column is a copy of `labels.json` and goes stale when that file is rewritten outside the app, which silently returned no papers for every label while the sidebar (reading `labels.json`) still showed a count.
- **Index health**: `ensure_index()` compares row count *and* the cached `labels` column against `labels.json` at startup; a mismatch schedules a rebuild instead of serving a stale cache in which label filters and per-row labels disagree with the sidebar.
- **Durability**: every metadata write (`meta.json`, `files.json`, `ai-data.json`, `meta.bib`, `config.json`) goes through `file_io.atomic_write_text` / `write_json` (temp file + `os.replace`), so a crash cannot truncate a file. A corrupt `meta.json` / `ai-data.json` is renamed aside as `*.corrupt-<timestamp>` instead of being silently reset to `{}` and overwritten.
- **Deduplication**: JSON writes always use the `file_io` helpers rather than inline `json.dumps(...).write_text(...)`, so formatting and file mode stay consistent.

### 3.4 Metadata lookup (`lookup.py`)

Supports four ID types via `lookup_id(raw)`:

| ID Type | Pattern | API |
|---|---|---|
| DOI | `10.XXXX/...` | CrossRef REST API |
| arXiv | `NNNN.NNNNN` or `arXiv:NNNN.NNNNN` | arXiv API (Atom XML) |
| PMID | `12345678` (6+ digits) | NCBI E-utilities summary → CrossRef |
| PMCID | `PMC123456` | NCBI E-utilities summary → CrossRef |

Elsevier does not deposit abstracts with Crossref, so the entry built from a
DOI lookup for one of its journals has no `abstract` field. After a lookup,
`lookup_id` calls `abstract_sources.fetch_abstract()`, which tries Europe PMC
REST search (`resultType=core`) and then PubMed `efetch` XML (resolving a PMID
by DOI through `esearch`), one source at a time, and keeps the first abstract
found. A source that fails is logged and skipped, so the backfill can never
break the metadata lookup. The article-page fallback in
`api._article_metadata_to_paper_dict` uses the same call when the page carries
no description.

### 3.5 PDF downloader (`downloader.py`)

Multi-source download with priority order:

1. arXiv (from `eprint` field with `archiveprefix=arXiv`)
2. PMC / PubMed Central (from `pmc` or `pmid` field)
3. bioRxiv / medRxiv (if DOI starts with `10.1101/`)
4. Open-access copies resolved from the DOI (see below)
5. CrossRef content negotiation (`Accept: application/pdf`)
6. URL from metadata field (if it ends with `.pdf`)

Step 4 covers the gap the static list cannot: a paywalled DOI often still
has a legal OA copy (preprint, institutional repository, PMC) that only an OA
index knows about. `oa_sources.find_oa_copies()` asks Unpaywall and Europe
PMC and returns copies ordered published → accepted → submitted, so the
version of record is preferred over a preprint. The lookup is lazy — it runs
only when steps 1–3 failed — and degrades to an empty list on any network or
parsing error, so it never turns a download attempt into a failure. Unpaywall
requires a contact address (`PAPER_VAULT_UNPAYWALL_EMAIL` or
`download.unpaywall_email` in `config.json`); without one only the Europe PMC
lookup runs.

PMC full text is retrieved through the **PMC Cloud Service** (AWS S3 bucket
`pmc-oa-opendata`, anonymous HTTPS), which replaced the legacy PMC Article
Datasets distribution services (FTP files, OA Web Service API, legacy Cloud
files) in August 2026. Because the bucket is organised by article version
(`PMC<id>.<version>/`), `downloader.download_pmc_pdf()` resolves the PDF URL
from the versioned JSON metadata object first — see `pmc_cloud.py`.

**Rate limiting:** the PMC docs do not publish a numeric request quota, but
the bucket signals overload with HTTP 503 (S3 SlowDown). To avoid being
rate-limited or blocked during batch downloads the client (a) paces PMC Cloud
Service requests with a 200 ms minimum interval (`pmc_cloud.throttle()`, also
applied before the PDF download) and (b) retries transient 429/503 responses
with exponential backoff in `http_client` (1/2/4/8 s) and `try_download`
(1/2/4 s).

Detects authentication-required responses (HTTP 401/403) and returns `auth_required` status so the frontend can prompt the user to authenticate in a popup.

### 3.6 AI module (`ai.py`)

Uses **DeepSeek API** (`api.deepseek.com/chat/completions`). Features:

- **Translation**: Title + abstract → Chinese (default) or other target language. JSON response parsing with fallback.
- **Summarization**: Structured summary (Motivation, Method, Key Results, Conclusion) with optional full-text context from PDF.
- **Chat**: Paper-aware Q&A with conversation history. System prompt provides paper context.
- **Title verification**: `confirm_title_match()` — yes/no judgement on whether two titles refer to the same paper (used by PDF import).

API key resolved in order: `config.json` `deepseek.api_key` → `deepseek.api_key_command` (shell command, e.g. `pass show api/deepseek`).

### 3.7 PDF import (`pdf_import.py`)

`POST /api/papers/import-pdf` (multipart file upload) creates a paper from a PDF and attaches the file, following a metadata fallback chain:

1. Extract text from the **first page** (`pdf_util.extract_first_page_text_bytes`).
2. Find a DOI in that text (`find_doi`) and look it up via `lookup.lookup_id` (handles regular DOIs and arXiv DOIs `10.48550/arXiv.*`).
3. Extract the first-page title (`extract_title`) and compare it with the resolved title (`titles_match` → `match` / `mismatch` / `uncertain`). When the heuristic is inconclusive, `ai.confirm_title_match` asks DeepSeek for a judgement (skipped when no API key is configured).
4. On a confirmed match the DOI metadata (title, authors, year, journal, …) is used; otherwise — or when no DOI is found or the lookup fails — the PDF title is used, and finally the filename (`foo_bar.pdf` → `foo bar`).
5. The record is saved (`save_fields` + unique key resolution) and the PDF attached via `save_file`.

The response is the standard paper dict plus `import_source` (`doi` | `pdf_title` | `filename`), `import_title_matched`, and `import_file_error` (when attaching the PDF failed).

### 3.8 Inbox deduplication (fetch/scan)

PubMed update files contain a mix of new citations and **amended records of
old papers** (metadata reformatting — journal name format, author list,
abstract wording — while the paper itself is unchanged). Without dedup, a
fetch can re-surface old papers as brand-new inbox entries, and papers that
were already added to the library get recommended again. The scanner applies
five layers of dedup (see `inbox_scanner.py`):

1. **Already recommended** — `upsert_entry()` keys on PMID: a paper that
already exists in `entries` is updated in place (state like `is_read` /
`archived_at` / `added_to_library` is preserved) and never duplicated.
2. **Already in library** — before inserting a *new* entry, the paper is
checked against the library identity index built from `index.db`
(`PaperDbIndex.identifier_index()`: PMID → key and normalized DOI → key,
normalization = lowercase + trailing dot stripped). On a hit the entry is
skipped and counted as `skipped_in_library` (surfaced in fetch progress and
logs). If the search index is not ready, this layer degrades gracefully
(no dedup, warning logged).
3. **Trashed before** — a paper that was ever moved to trash is never
recommended again, even if later restored. The blacklist is stored in
`inbox.db` (`excluded_ids` table, written by `POST /api/papers/{key}/trash`)
and merged with the current trash directory contents at fetch time (covers
papers trashed before this feature existed). Counted as
`skipped_excluded`.
4. **Max paper age** — config `inbox.max_age_years` (default 3, editable in
the Fetch dialog; 0 = disabled) skips papers whose `pub_year` is older than
`current_year - max_age_years`. Counted as `skipped_old`. Only applies to
new inserts, so previously recommended papers are unaffected.
5. **Rule change flood control** — a rule only applies to files downloaded
after the rule was created/last modified (`rule_cutoffs`: file mtime vs
rule `updated_at`/`created_at`, 1-day buffer). Without this, creating or
editing a rule re-matches the whole PubMed history (baseline + updates) on
the next full-range fetch and floods the inbox with old papers. An explicit
`force_rescan` fetch bypasses the cutoff.

### 3.9 Citation graph (`citations.py`)

Records what each paper cites (**references**) and what cites it (**citations**),
so the UI can show related work for any paper without re-querying an external
service. The graph lives in its own file, `data/citations.json`, rather than
inside each paper directory, so it can be mirrored into SQLite later without
touching the per-paper layout.

**Node keys.** A work is keyed by its PMID when it has one, otherwise by its
normalized DOI (lower-cased, DOI URL prefix and trailing dot stripped). PMIDs
are digits only while DOIs always contain a `/`, so the two key spaces cannot
collide and no extra prefix is needed. Because a library paper often carries
fewer identifiers than the external record (a DOI-only paper comes back with a
PMID too), lookups use `CitationStore.find(pmid, doi)`, which matches on
*either* identifier rather than by exact key.

```json
{
  "version": 1,
  "updated_at": "2026-09-14T08:00:00+00:00",
  "nodes": {
    "12345678": {
      "id": "12345678", "pmid": "12345678", "doi": "10.1000/example",
      "title": "Example paper", "year": 2024,
      "reference_count": 59, "citation_count": 0,
      "references": [{"id": "87654321", "pmid": "87654321", "doi": ""}],
      "citations": [],
      "source": "openalex",
      "fetched_at": "2026-09-14T08:00:00+00:00"
    }
  }
}
```

**Data source.** Relations come from the **OpenAlex** API
(`api.openalex.org/works/…`). The target work is resolved by `pmid:` / `doi:` /
arXiv DOI and yields `referenced_works` (OpenAlex IDs, hydrated to DOI/PMID in
batches of 50) and `cited_by_count` (citing works fetched with
`filter=cites:` and walked by cursor). Requests go through the shared
`http_client` (retry on 429/503).

OpenAlex is used rather than Semantic Scholar because its references come from
publisher/Crossref deposits, which for recent papers is often the only source
(e.g. a 2026 *Cell* paper had 0 references in Semantic Scholar but 59 in
OpenAlex). Each direction is capped at `MAX_RELATIONS` (500) so a frequently
cited paper stays usable; the true totals are kept as `reference_count` /
`citation_count`.

**Reading back.** `GET /api/citations/{key}` returns the stored lists with each
related work decorated with the library `key` it maps to (`null` when the work
is not in the library), so the UI can navigate straight to a related paper.
The identifier maps come from `PaperDbIndex.identifier_index()`; the index must
be ready for the links to resolve.

**Re-keying / trashing.** The file is keyed by identifier, not by citekey, so
a paper that is re-keyed (see `docs/key-conventions.md` §5) keeps its relations.
A trashed paper's node is simply left in place (it costs nothing and is reused
if the paper is restored).

**Batch refresh.** `CitationBatchJob` walks every paper that has a PMID, DOI,
or arXiv ID (`PaperRepository.citation_candidates()`, taken from the identity
index when it is ready) in a background thread. Papers that already have a
stored node are skipped unless `force` is set, so an interrupted run can be
resumed cheaply. Progress and per-outcome counters (updated / skipped /
failed) are exposed through `TaskProgress`; results are flushed to disk every
50 papers, and the run can be cancelled between papers. Requests are paced to
OpenAlex's polite-pool limit (~10 req/s), and the skip test uses an in-memory
identifier set so it does not re-read the graph file per paper.

### 3.10 Library duplicate detection (`dedup.py`)

The inbox scanner only dedups *new* entries (§3.8). Papers that reach the
library through different paths (BibTeX import, PDF import, a manual entry and
later a lookup) can still exist twice. `GET /api/papers/duplicates` scans the
whole library and returns groups of papers that share an identity key:

- **PMID** — exact match of a valid identifier: 1–9 digits, no leading zero,
  with an optional leading `PMID:` label stripped. Sentinels seen in imported
  libraries (`0`, ten-digit placeholders such as `1000000221`) are ignored, so
  they cannot collapse unrelated papers into one group (strong);
- **DOI** — normalized like the citation graph (`normalize_doi`: prefix,
  whitespace and trailing dot stripped, lowercased) (strong);
- **title + year** — normalized title (case, braces, HTML tags, punctuation and
  whitespace removed) with the same year (weak). The weak key is only used when
  the normalized title is at least 20 characters, so generic titles such as
  "Editorial" never collapse unrelated papers.

Groups are built with union-find over these keys, so a transitive match (A
shares a PMID with B, B shares a DOI with C) is one group. A group joined by a
PMID or DOI is `high` confidence; one joined only by title+year is `low`
confidence. A PMID/DOI group stays `high` only when the members' normalized
titles corroborate the identifier; when they have almost nothing in common the
group is downgraded to `low` and carries a `warnings` entry, because a wrong
identifier is a common import defect. The review UI shows that warning and
requires an explicit acknowledgement before merging. Identity rows come from
`PaperDbIndex.dedup_rows()` (one query) when the index is ready, with a
filesystem fallback otherwise.

`POST /api/papers/duplicates/plan` takes `{keys: [...]}` and returns every
source's full BibTeX fields, structured authors, files, labels, star and an
AI-data summary, plus a `suggested` result: the most complete title/abstract
(longest value), exact identifiers taken from the first source that has them,
the dominant entry type, and a generated key. The review UI is a full-window
workspace rather than a modal dialog: a searchable, confidence-filtered group
list on the left, and on the right the selected group as a comparison table
where each source is a column and each field a row, so differing values are
visible side by side. Clicking a cell picks that value for the merged entry
(differing rows are marked with `≠`); the Merged column stays editable for a
typed value. "Fetch latest" reuses the existing `POST /api/papers/lookup`
(DOI/PMID/PMCID/arXiv); the result is offered as an extra **Latest** column
rather than being applied silently.

After a merge the workspace removes the merged group from its local list and
selects the next one in the current filtered order, so the list never falls
back to the scan screen; the library behind is refreshed once when the
workspace is closed.

`POST /api/papers/duplicates/merge` creates a **new** paper, so no source's
metadata wins by default. It takes:

- `keys` — the group members (validated to be one detected group);
- `entry_type` and `fields` — the chosen merged values;
- `key` — optional; omitted means the key is generated from the merged
  author/year/title;
- `files` — selected `{key, name}` attachments (omitted copies all, `[]` copies
  none);
- `ai` — which AI categories to copy (translations, summary, interpretation,
  chat, PDF annotations, PDF notes).

Files stream through `FileManager.save_stream`, so identical content is skipped
by MD5 and display metadata is kept. Chat histories are concatenated and
deduplicated, annotations follow the file they belong to (even when it was
renamed or deduplicated), and PDF notes are merged by id. Labels, the star,
notes and the earliest `added_at` are carried over. The order is deliberate:
the new paper and all copies are written first and only then are the sources
moved to the trash (`TrashManager.trash_paper`, which updates the search
index). A failure before the trash step leaves every paper in place, so the
merge can be re-run without data loss.

`POST /api/papers/duplicates/merge-batch` takes `{groups: [[key, ...], ...]}`
(at most 200 groups per request) and merges each group with the same suggested
values the editor pre-fills, copying every file and every AI category. Only a
group with no `warnings` is eligible; a low-confidence title+year match without
warnings is accepted, while warned groups are reported back as per-group errors
and left untouched. One failing group does not stop the rest, so a large batch
can be re-run after cleaning up the reported cases. The workspace calls the
endpoint one group at a time so it can show `done/total` progress, the current
group's title, and a per-group queued/merging/merged/failed tag; the endpoint
still accepts a list so other callers can process several groups in one
request.

#### Not a duplicate: dismissal and identifier verification

A shared PMID or DOI is sometimes wrong on one record (a common import
defect), and the titles almost never agree; merging such a group would destroy
one of two distinct papers. Two mechanisms handle that case without loosening
the merge rules themselves.

**Dismissal.** `POST /api/papers/duplicates/dismiss` takes `{keys: [...]}`, so
the keys may be a subset of the detected group; the whole group's sorted
member keys form its signature, stored in `data/duplicates_dismissed.json`
(each entry keeps the keys and `dismissed_at`). `find_duplicate_groups` leaves
dismissed signatures out, so the group stops appearing as pending.
`POST /api/papers/duplicates/undismiss` removes the dismissal, and
`GET /api/papers/duplicates?include_dismissed=true` returns the group again
with `dismissed: true` plus a `dismissed_count`. The identity is key-based: a
paper that later joins the group changes the signature, so the enlarged group
is reviewed again, and renaming a paper loses its dismissal (an accepted cost
of keeping the store a plain, readable file).

**Verification.** `POST /api/papers/duplicates/verify` takes `{keys: [...]}`,
resolves each member's PMID/DOI/PMCID through `lookup_id`, cross-walks the
identifier with NCBI's ID converter to learn its canonical PMID/DOI/PMCID, and
compares the resolved title with the member's own title (Jaccard ≥ 0.5). Each
identifier gets `match`, `mismatch` or `unresolved`; when a mismatched
identifier resolves to *another* member's title, the group is reported as
`likely_not_duplicates` with a `belongs_to` list, which is exactly the wrong
shared PMID case. Suggestions are the safe corrections: a mismatched
identifier is cleared, while a resolved record that corroborates the title
supplies canonical values to set. `POST /api/papers/duplicates/verify/apply`
takes `{key, field, value}` and writes one identifier in place via
`save_fields` (not `save_fields_auto_key`), so fixing a typo never renames the
paper directory; an empty `value` clears the field.

In the review UI the editor shows a verification panel with the per-member
verdicts, the resolved titles, an Apply button per suggestion, and an “Apply
all corrections” action. Applying one suggestion refreshes the comparison
table in place but keeps the panel (and the other suggestions) so every
correction can be applied; applying all then re-checks and re-scans once. When
the group is `likely_not_duplicates` the panel also offers a “Mark as not a
duplicate” action. The “Not a duplicate” button is always available, and
“Show dismissed” switches the scan to the dismissed groups, where the same
editor shows a Restore button instead of the merge action.

---

## 4. Frontend

### 4.1 Tech stack

- **React 19** with TypeScript
- **Vite** for dev/build
- **pdf.js web viewer** (iframe; the viewer page loads `pdf-enhancer` itself, see §5.5) for PDF rendering, annotations, right-click actions, and region capture
- **marked** for Markdown rendering in notes and AI output
- No React Router — URL state via hash-based routing (`urlState.ts`)

### 4.2 Component tree

Domain state is grouped into hooks in `src/use*.ts`; `App.tsx` keeps the remaining UI state and passes it to mostly controlled/presentational components.

```
App (App.tsx — the app shell: domain state in `use*` hooks, UI state held here, no context)
├── Tab bar                            # Home tab + Inbox workspace entry + paper tabs + trailing Refresh + gear menu
│   ├── Home tab (logo + "Paper Vault") + right-click context menu (Close All)
│   ├── Inbox workspace entry (InboxNavButton: unread badge, active state)
│   ├── Paper tabs (openTabs, draggable, Ctrl+1..8; right-click menu:
│   │   Close Tab / Close Others / Close to the Right / Close All /
│   │   Locate in Library / Open Directory) → TabContextMenu
│   ├── Trailing Refresh button → RefreshButton (manual refresh; busy state)
│   └── Gear menu: labelIncludeSub, preview split, theme, rules, about, locate, reindex, refresh citations
├── Sidebar                            # Navigation tree
│   ├── Library presets: All / Starred / Recent Added / Recent Read / Unlabeled
│   ├── Trash (count) + Calendar
│   ├── Label tree (hierarchical, /-separated) → LabelContextMenu, LabelFormDialog
│   └── Drag-drop label targets (from PaperList rows)
├── [Main area]
│   ├── Library:
│   │   ├── Top toolbar (shared with Trash): Refresh (manual refresh) in both views;
│   │   │   Library adds + Add, batch actions, search input
│   │   │   (fullTextQuery, debounced 300ms → backend FTS5)
│   │   ├── ActiveFilterBar → FilterChip per active condition (labels, year, type,
│   │   │   preset, date range, search query) + Clear all; date-range bar
│   │   ├── Pagination bar (page size, PreviewToggle, calendar toggle)
│   │   ├── SplitDetailLayout (right/bottom preview panel)
│   │   │   ├── PaperList              # Sortable table, batch selection
│   │   │   │   └── PaperListContextMenu
│   │   │   └── detail: multi-select summary | inline edit | PaperAbstract
│   │   └── (libraryShowCalendar → CalendarView with the current filter context)
│   ├── Paper tabs → PaperDetail       # Per-paper detail
│   │   ├── Left: PdfViewer (right-click link/text/image; region capture) / image / TextViewer
│   │   ├── Right sidebar tabs: Abstract / Info / Edit / Files / Notes / AI / Citations / BibTeX
│   │   │   ├── PaperAbstract          # en/zh abstract tabs + AI translate
│   │   │   ├── FileList               # Files tab: rename, reorder, default PDF, delete
│   │   │   ├── AuthorEditor           # structured author list editor (Info / Edit tabs)
│   │   │   ├── TranslatableTitle
│   │   │   ├── AiPanel                # Translate / Summarize / Chat
│   │   │   ├── CitationPanel          # References / Cited by (citation graph)
│   │   │   └── Tabs (keepMounted panes)
│   ├── Inbox view (Inbox.tsx)         # PubMed scan results table; toolbar Unread / Archived switch with unread & archived counts
│   │   ├── RulesEditor (full-page or dialog)
│   │   ├── FetchDialog
│   │   └── (inboxShowCalendar → CalendarView, source=inbox/archived)
│   ├── CalendarView                   # Library heatmap applies label/type/preset/query filters; inbox calendars use only year + source
│   └── Trash (shares the Library top toolbar above: Refresh + Restore/Delete forever; PaperList with trash actions)
├── Dialogs:
│   ├── AddPaperDialog                 # ID/URL → lookup → preview → create
│   ├── FetchDialog                    # Trigger PubMed scan
│   ├── AddToLibraryDialog             # Inbox: reason (Notes) + label preview before adding
│   ├── LabelManagerDialog / LabelFormDialog /
│   │   EditLabelDialog / LabelSearchDialog / BatchLabelDialog
│   ├── BatchDownloadDialog / RebuildIndexDialog / AboutDialog /
│   │   BrowserExtensionDialog / KeyboardShortcutsDialog / LocateDialog /
│   │   CitationRefreshDialog
├── Agent dock (global, Ctrl+J) → AgentDock   # Pi RPC chat surface, see docs/embedded-agent.md
│   ├── Timeline: user / assistant / thinking / tool cards / artifact cards / notices
│   ├── Approval card: destructive call waiting for Deny / Allow
│   └── Composer: prompt, context prefix, Stop
├── ResizableHandle / SplitDetailLayout / PreviewToggle
```

Key component files in `frontend/src/components/`:

```
AboutDialog.tsx          ActiveFilterBar.tsx      AddPaperDialog.tsx
AddToLibraryDialog.tsx   AgentDock.tsx            AiPanel.tsx
AuthorEditor.tsx         BatchDownloadDialog.tsx  BrowserExtensionDialog.tsx
BatchLabelDialog.tsx     CalendarView.tsx         CitationPanel.tsx
CitationRefreshDialog.tsx EditLabelDialog.tsx     FileList.tsx
FetchDialog.tsx          FilterChip.tsx           HighlightedText.tsx
Inbox.tsx                InboxNavButton.tsx       KeyboardShortcutsDialog.tsx
LabelContextMenu.tsx
LabelFormDialog.tsx      LabelManagerDialog.tsx   LabelSearchDialog.tsx
LocateDialog.tsx         MetaFieldList.tsx        PaperAbstract.tsx
PaperDetail.tsx          PaperList.tsx            PaperListContextMenu.tsx
PdfCapturePreview.tsx    PdfContextMenu.tsx       PdfViewer.tsx
PreviewToggle.tsx        RebuildIndexDialog.tsx   ResizableHandle.tsx
RefreshButton.tsx        RulesEditor.tsx           Sidebar.tsx
SplitDetailLayout.tsx    Tabs.tsx                 TabContextMenu.tsx
TextViewer.tsx           TranslatableTitle.tsx
```

Structured-author helpers live in `frontend/src/authorNames.ts` (parse
`and`-separated strings, format for display/BibTeX, `et al.` truncation);
`AuthorEditor.tsx` is the reusable editor used in `PaperDetail` and the App
preview dialog.

(Plus styles: `Inbox.css`, `FetchDialog.css`, `RulesEditor.css`.)

The viewer bundle lives in `frontend/pdf-enhancer/src/`: `core.ts`
readiness and parent messaging, `highlighter.ts` annotations, `context-menu.ts`
right-click classification, and `capture.ts` region cropping.
`selection-utils.ts` and `capture-geometry.ts` hold the shared geometry.
Right-clicks arrive as messages (`PDF_LINK_CONTEXT_MENU`,
`PDF_TEXT_CONTEXT_MENU`, `PDF_IMAGE_CONTEXT_MENU`); the parent renders
`PdfContextMenu` and, for captures, `PdfCapturePreview`.

### 4.3 State management

Domain state (tabs, filters, paper list, polling, persisted preferences, URL sync) lives in hooks under `src/use*.ts`; `App.tsx` keeps the remaining UI state. No Redux/Zustand and no context yet.

- **Filters**: `filterLabel` (array, joined with `,` for the API), `filterYear`, `filterType`, `filterPreset` (`starred`/`recent_added`/`recent_read`/`unlabeled`), `labelIncludeSub` (default true), `dateFrom`/`dateTo` (date-range from the calendar), and `fullTextQuery`. `ActiveFilterBar` renders a single removable condition bar: one `FilterChip` per active label, year, type, preset, date range, and search query, each clearing only that condition, plus a `Clear all` button. Sidebar label and preset clicks toggle their condition on/off and preserve all other active conditions. `Clear all` (`clearAllFilters`) clears the search query as well as every other condition and resets `labelIncludeSub` to true. The same paper filters feed the library Calendar through a `calendarFilters` context (`labels` = all selected `filterLabel` values, `labelIncludeSub`, `type`, `preset`, debounced `query`), so its heatmap counts match the current list scope; inbox/archived calendars send only `source` and `year`.
- **Calendar navigation**: `useCalendarNavigation` (`frontend/src/useCalendarNavigation.ts`) owns calendar view transitions and hash sync. Entering the calendar keeps all active paper filters; selecting a day/week/month sets `dateFrom`/`dateTo` and returns to the library list (other filters preserved); selecting a year sets `filterYear`, clears `dateFrom`/`dateTo`, and returns to the library; switching to any non-calendar view clears all paper filters. `showLibraryKeepingFilters()` returns to the library from a sidebar filter action while preserving all active conditions (it only closes calendars and resets selection), so clicking a sidebar label or preset toggles that condition without clearing the rest. The date `FilterChip` (`Date: <from> ~ <to>`) removes only `dateFrom`/`dateTo` via `clearDateRange()`, preserving label/year/type/preset/search filters, while the separate year chip clears only `filterYear`. `useCalendarHashSync` guards self-induced hash writes so filters the URL hash cannot encode (multiple labels, `labelIncludeSub`, dates, query) survive the round-trip; the date-range bar's “Back to Calendar” clears `filterYear`/`dateFrom`/`dateTo` and reopens the library calendar.
- **Search**: `fullTextQuery` (input value, immediate) is debounced 300 ms into `debouncedQuery`; the filtered fetch reads the debounced value, so a keystroke burst fires one backend FTS5 search (no Enter-to-search, no client-side filter)
- **Request arbitration**: paper-list fetches are sequenced via `loadGuard.ts`; only the newest request may apply its result or clear the loading state, so a slow stale response cannot overwrite a newer one
- **Papers**: `papers` (filtered + paginated), `allPapers` (unfiltered first-2000 cache), `paperTotal`, `currentPage`, `trashPapers`, `stats`, `trashCount`, `inboxUnreadCount`/`inboxArchivedCount` (top Inbox entry badge and the Inbox toolbar Unread/Archived switch), `checkedKeys` (multi-select)
- **Manual refresh**: `refreshing` is the busy flag owned by `useManualRefresh` (disables the Refresh buttons while in flight); `labelsRefreshKey` (from `labelsRefreshTick` in `App.tsx`) forces the Sidebar label tree to re-fetch labels; after reloading, only selection/checked items confirmed missing by a backend 404 are cleared and an out-of-range page is clamped back to the last valid page (§4.8)
- **Sorting**: `sortColumn` (default `added_at`) and `sortDirection` (`asc`/`desc`), sent to the API as `sort`
- **UI**: `sidebarWidth`/`paperSidebarWidth`, `pageSize`, dialog toggles, `theme` (app theme), `pdfDarkMode` (pdf.js viewer), agent-panel prefs, inbox stars/column widths and the attach-file dialog's last directory are persisted to Electron's `ui-state.json` (shared key list in `shared/runtime.ts`) via `useUiStatePref` in `frontend/src/uiStatePrefs.ts`, with localStorage kept as the fallback, so dev and packaged runs restore the same state; plus `libraryShowCalendar`/`inboxShowCalendar` (library pagination-bar toggle vs. Inbox calendar toggle) + shared `calendarYear`
- **Responsive library layout**: `PaperList` apportions widths from per-column minimum, preferred and weight values (`FLEXIBLE_COLUMN_SPECS` in `paperListLayout.ts`), dropping content columns in `COLUMN_HIDE_ORDER` order (`journal`, `added`, `author`, `year`, `deleted`) when the table narrows. `useAutoHideLibrarySidebar` turns the docked library sidebar into an overlay drawer when the viewport is narrower than `sidebarWidth + 6 px + 856 px` (sidebar + handle + readable table), reopening from the left-edge button and closing via its backdrop, `Escape`, or selecting a sidebar item; the library and calendar branches both render `LibrarySidebar` (`frontend/src/components/LibrarySidebar.tsx`). This is independent of `useNarrowPaperLayout` (≤ 899 px), which still drives the paper-detail sidebar overlay.
- **Preview panel**: `previewVisible` (persisted, manually toggled — NOT auto-triggered by selection), `previewPaper`, `previewPanelPos` (right/bottom), `previewPanelSize`; detail pane also shows a multi-select summary or an inline edit form
- **Multi-tab**: `openTabs` (persisted in localStorage with cached `paper` objects) and `activeTabId` (also persisted in localStorage, so the app reopens on the same tab — including the library tab — after a restart)
- **URL sync**: `parseHash()` / `buildHash()` in `urlState.ts` — bi-directional sync with `window.location.hash` (encodes view + one filter + `selectedKey`). `view` stays the authoritative `inbox` / `inbox-archived` state and syncs with `#inbox` / `#inbox-archived`; `frontend/src/inboxNav.ts` maps those views to and from the Inbox component's internal archived view.

### 4.4 API client (`api.ts`)

All REST API calls go through `BASE = window.electronAPI?.apiUrl || "/api"` — in Electron the preload injects the real backend URL; in dev the Vite dev server proxies `/api` (and `/static`) to the Python backend on port 8000. Functions cover every API endpoint with typed return values.

Error handling is centralised in `ensureOk(res)`: it throws the server's `error` field when the body has one and falls back to `HTTP <status>` otherwise. Every call awaits it after `fetch`, with a few intentional exceptions that encode a non-error outcome as a value instead of throwing — `fetchPaper`, `fetchPaperPosition` and `fetchPaperResources` return `null`, `locatePaper` returns `null` on a 404, `saveAnnotations`/`deleteAnnotationsFile` return a boolean, and `fetchAiData`/`fetchInboxEntryLabels` return an empty object/array.

### 4.5 Theming

- Two CSS themes: `[data-theme="light"]` and `[data-theme="dark"]`
- Theme helpers live in `appUtils.ts` (`loadTheme`/`applyTheme`); `useTheme` applies the choice and persists it to Electron's `ui-state.json` under `theme` (localStorage `paper-vault:theme` fallback)
- "system" mode listens to `prefers-color-scheme` media query
- pdf.js viewer dark mode is a separate toggle in the PDF toolbar, independent of the app theme: `usePdfDarkMode` persists `pdf-dark-mode` in `ui-state.json` (localStorage `paper-vault:pdfDarkMode` fallback) and `PdfViewer` posts `SET_PDF_DARK_MODE` to the iframe, where pdf-enhancer's `applyPdfTheme` sets `viewerCssTheme` (1 light / 2 dark), the root `color-scheme`, and the `pv-pdf-dark` class whose injected CSS turns the page background dark and inverts the `.canvasWrapper` bitmap (`invert(0.92) hue-rotate(180deg)`); highlight overlays switch to `screen` blending so they stay visible. Captures and image exports draw from the raw canvas and keep the original colours.

### 4.6 Label colors

A label carries up to two colours, both persisted by name in `labels.json`:

- `label_colors` paints the badge/dot, in the sidebar tree and in the paper-list label badges; unset falls back to the default blue. The label editor offers the 10 defined colour names.
- `label_text_colors` paints the paper-list row text of every paper carrying that label (`.row-accent-*` in `App.css`, with separate light/dark shades). It is meant for cross-cutting marks rather than classification — e.g. a root label `付费` in red for papers bought in full text. The first label of a paper that has a text colour wins, so the order of `paper_labels` decides precedence. `POST /api/labels/color` with `target: "text"` sets it; the frontend caches both colour maps in `useLabelStyles` and refreshes them on `handleRefreshAll` and on manual refresh. Row classes are `row-accent row-accent-<colour>`: the generic class is what the CSS rule matches, the colour class supplies `--row-accent`.

### 4.7 Star colors

Multi-color stars (Gmail-style) with cycling order: yellow → orange → red → purple → blue → green. Clicking cycles through colors; clicking again on the last color removes the star.

### 4.8 Manual refresh

Manual refresh is the user-triggered way to reconcile the whole UI with the backend after external changes (CLI/MCP writes, another window, files changed on disk). It is independent of the post-write `handleRefreshAll` path used by mutations inside this window.

**Entry points.** The tab-bar trailing button (`frontend/src/components/RefreshButton.tsx`), the Refresh button in the shared Library/Trash top toolbar (`frontend/src/App.tsx`), and the `r` keyboard shortcut (ignored while focus is in an input/textarea/contenteditable; Ctrl/Meta combinations are handled by the Ctrl shortcut branch). All go through `handleManualRefresh`. While a refresh is in flight, the `refreshing`/`manualRefreshing` busy flag disables both Refresh buttons, but the `r` shortcut still calls `handleManualRefresh` unconditionally, so overlapping refreshes are not prevented.

**Modules.**

- `frontend/src/manualRefresh.ts` — `runManualRefresh(snapshot, actions)` orchestrates the reloads and returns the validated selection; `clampRefreshPage(currentPage, total, pageSize)` clamps an out-of-range page to the last valid page (page 0 is always valid, including for an empty library).
- `frontend/src/useManualRefresh.ts` — `useManualRefresh` owns the `refreshing` busy flag, exposes a stable `refresh` callback, reads the latest snapshot/actions from a ref, and always resets `refreshing` on completion or unexpected error.
- `frontend/src/usePaperList.ts` — `goToPage` returns `{ items, total }` on success and `null` when the request is superseded or fails; when a page beyond the end comes back empty (`total > 0`, `items.length === 0`, `page > 0`), it recomputes the last valid page with `clampRefreshPage` and re-fetches it. `reloadPage` returns this result so selection validation sees the refreshed page keys.
- `frontend/src/openTabs.ts` — `mergeTabPaper` strips the list API's `(files)` placeholder via `displayFiles`, keeps a tab's existing non-empty real file list and display title, and merges refreshed paper data. `resolveOpenPaper` returns a cached `allPapers` entry immediately or fetches `/api/papers/{key}` on a cache miss, returning `null` for 404 or request failure so the caller can fall back to locating the paper.
- `frontend/src/api.ts` — `paperExists(key)` is the selection-validity probe: `true` when `GET /api/papers/{key}` is ok, `false` only on HTTP 404, and `null` for any other status or network failure. Only `false` is treated as proven missing; `true` and inconclusive `null` keep the item.

**Reload scope.** In library view it reloads the current page (and `allPapers`, the unfiltered 2000-item cache); in trash view it reloads `loadTrash()` instead of the library page, while still reloading `allPapers`. Every run also reloads stats, label styles (`refreshLabelStyles`, updating label badge and row-text colours), the Sidebar label list (by bumping `labelsRefreshTick`, passed down as `labelsRefreshKey`), and open paper tabs (`refreshOpenTabs`). Each source is isolated: a failure or null result in one reload does not skip the remaining sources. `ui reload` (`frontend/src/uiReload.ts`) uses the same 404-only tab contract, and its `library`/`trash`/`all` scopes additionally refresh `allPapers` through `reloadAllPapers`.

**Preservation and selection rules.** The current view, filters, sort, current page, selected paper and checked rows are kept. After reloading, the selected/checked keys are compared with the freshly loaded list and, for keys absent from it, probed with `paperExists`. Only keys confirmed missing (404) are dropped from selection/checked sets; keys that still exist or whose existence cannot be confirmed are preserved. If no authoritative list could be loaded, nothing is pruned. Open tabs are refreshed individually: successful fetches update their paper data, a refresh returning `null` closes the tab, and a thrown network failure keeps it. `handleRefreshAll` remains the lighter post-write refresh (current view, `allPapers`, stats, inbox rules tick, open tabs, label styles) and does not perform selection validation or reload the label tree.

**Tab restore and external re-key.** `useTabs` exposes `restored` once persisted tab state resolves (including Electron's asynchronous UI-state restore); `App.tsx` waits for that flag before refreshing all open tabs, so stale restored keys are closed only on confirmed 404 and kept on network errors. Merging refreshed `allPapers` data into cached tabs uses `mergeTabPaper` from `frontend/src/openTabs.ts`, which strips `(files)` placeholders and preserves existing real file lists and display titles so old cached placeholders cannot overwrite or flow back. `ui open_paper` resolves keys through `resolveOpenPaper`: cached `allPapers` entries open immediately, cache misses fetch paper detail first, and only a `null` result falls back to locating the paper in the library.

---

## 5. Electron Desktop App

Source files: `electron/main.ts` (main process, 1430 lines), `electron/preload.js` (context bridge), `electron/electron-wrapper.sh` (development/fallback launcher). The desktop entry runs the installed copy at `~/.local/opt/paper-vault/paper-vault`: `scripts/install-built.sh` performs an atomic swap from `out/Paper Vault-linux-x64/` and keeps the previous install in `~/.local/opt/paper-vault.prev` for rollback.

The app enforces a **single instance** via `app.requestSingleInstanceLock()`; a second launch focuses the existing window and exits, preventing two processes from racing on `labels.json` / `files.json` / `index.db`.

### 5.1 Startup flow

```
electron/main.ts
  1. Resolve project root (dev: walk up to package.json; packaged: process.resourcesPath)
  2. Resolve app icon and scale factor (GDK_SCALE / QT_SCALE_FACTOR / ELM_SCALE, then screen)
  3. Resolve the Python command and backend port (the first free port of [47821, 47825], else any free port, in both dev and packaged builds)
  4. Start Python backend: uvicorn on 127.0.0.1:<port> (dev adds --reload)
  5. Wait for backend: poll GET /api/config until → 200 (the "Uvicorn running on" log line is NOT used — in dev, uvicorn's --reload parent prints it before the serving child is up)
  6. Restore saved window state (position, size, maximized) + URL hash
  7. Create BrowserWindow (contextIsolation, preload); dev: inject CSP, load Vite dev server
```

The Vite dev server for the renderer is started by **Electron Forge** (`electron-forge start`), not by `main.ts`.

### 5.2 Python discovery

- Prefers `.venv/bin/python3 -m uvicorn` (project-local venv) if it exists
- Falls back to `uv run --extra server python -m uvicorn`
- Backend port + scale factor are passed to the renderer via `--api-port` / `--scale-factor` CLI arguments (read by `preload.js`)

### 5.3 Window state persistence

Window bounds and maximized state are saved to `userData/window-state.json` on close. The URL hash is also captured so the last-viewed paper and filter state are restored on next launch: the dev branch appends it to the dev-server URL, and the packaged branch passes it to `loadFile(indexHtml, { hash })`.

### 5.4 IPC

File operations: `showItemInFolder`, `openFile`, `openFileDialog`, `openFolderDialog`. `showItemInFolder`/`openFile` only accept paths that resolve inside the data directory; `openAuthWindow` returns only cookies for the requested host and its parent domains.
App lifecycle: `quitApp`.
UI persistence: `saveUiState`, `loadUiState` (stored in `userData/ui-state.json`, shared by dev and packaged runs). Allowed keys are `UI_STATE_KEYS` plus the `pdf-zoom:` and `pdf-pinned:` per-document prefixes in `shared/runtime.ts`: tabs, sidebar collapse and widths, preview panel, theme, page zoom, page size, agent panel, inbox stars/column widths, attach-file directory, pdf.js dark mode, pdf.js view history and per-PDF zoom/pins. The renderer reads these through `useUiStatePref` (`frontend/src/uiStatePrefs.ts`) and mirrors them to localStorage as a fallback.
Browser extension: `getExtensionInfo` (token, API base, install directory, whether it is staged) and `installExtension` (see §5.8). Both are main-window-only like every other handler.
Agent panel: `agent:start`, `agent:status`, `agent:prompt`, `agent:abort`, `agent:extension-response` (answers a destructive-call confirmation), `agent:new-session`, `agent:sessions` / `agent:open-session` (history list and switching), `agent:stop` (all main-window-only); records and status snapshots flow back as `agent:record` / `agent:status` events (§5.9).

### 5.5 Content Security Policy

In dev, CSP headers are injected via `session.webRequest.onHeadersReceived` (`makeCSP(devUrl)`): `default-src 'self'`, inline scripts/styles, `connect-src` adds `ws://127.0.0.1:<vitePort>` (HMR) and `http://127.0.0.1:<apiPort>`; `frame-src`/`child-src` allow the backend API port (pdf.js viewer); `img-src 'self' data: blob:` (`blob:` is needed for pdf.js sidebar thumbnails); `worker-src 'self' blob:`. Packaged builds omit `'unsafe-inline'` from `script-src` and set `base-uri 'self'`. Markdown rendered in notes, AI output, and translated abstracts is sanitized with DOMPurify. Navigation is restricted to internal URLs; external links open in the system browser via `shell.openExternal`.

pdf.js 6 ships its own CSP `<meta>` in `web/viewer.html` (5.x had none) with `style-src 'self'`, which blocks inline `<style>` elements in the viewer (the toolbar-button hiding added by `scripts/prepare-pdfjs.sh` and the highlight overlays added by `pdf-enhancer`). `scripts/setup-pdfjs.sh` relaxes only `style-src` to `'self' 'unsafe-inline'` right after extraction; the rest of the viewer policy stays strict. The PDF iframe applies the intersection of this meta policy and the session CSP above.

The viewer page loads the enhancer itself: `scripts/prepare-pdfjs.sh` adds a `<script src="../inject/pdf-enhancer.iife.js">` and the annotation-tool hiding `<style>` to `web/viewer.html` (idempotently, on every `npm start` and package run). The parent cannot inject either one. In packaged builds the renderer is a `file://` document and the viewer is served over HTTP by the backend, so `iframe.contentDocument` is `null`; the parent only uses `postMessage`, targeted at the backend origin. A viewer that never sends `PDF_VIEWER_READY` therefore has no other report path, which is why `PdfViewer.tsx` sets a 20-second watchdog that surfaces "Failed to initialize the PDF viewer."

The enhancer also bridges pdf.js's own per-document view history (`pdfjs.history`, page/zoom/scroll keyed by document fingerprint in the iframe origin's localStorage) to the app: `PdfViewer` posts `HYDRATE_PDF_STATE` on iframe load (handled before `PDF_VIEWER_READY`) so pdf.js reads the shared history, and the enhancer patches `localStorage.setItem` to report writes, which the parent persists in `ui-state.json` under `pdfjs-history`. Dev and packaged runs therefore restore the same page and scroll position.

### 5.6 Packaging (Electron Forge)

Packaging is configured in `forge.config.ts` using `@electron-forge/plugin-vite`. The Vite plugin compiles:
- **Main process** (`electron/main.ts`) — library build via `vite.main.config.ts`
- **Preload** (`electron/preload.js`) — library build via `vite.preload.config.ts`
- **Renderer** (frontend) — full Vite build via `vite.renderer.config.ts` (`base: "./"` for `file://` loading)

Makers handle platform-specific distributables: ZIP (macOS), DEB/RPM (Linux). Windows is not a build target (no Windows maker is configured). The Python package ships as `extraResource` in its source layout (`backend/paper_vault`, preserving the `pyproject.toml` package path) together with `assets/`, `chrome-extension/`, `pyproject.toml`, `uv.lock`, and `README.md`. Note: there is no AppImage maker in the current Forge config — `npm run package` produces `out/*/paper-vault`, and `release/` AppImages are leftovers from the earlier electron-builder toolchain.

### 5.7 Preload script

`electron/preload.js` exposes a minimal `window.electronAPI` via `contextBridge`:
- `apiUrl` (parsed from `--api-port`), `platform`, `isElectron`, `scaleFactor`
- File/folder dialog invocations: `openFileDialog`, `openFolderDialog`, `openFile`, `showItemInFolder`
- `quitApp`; `saveUiState` / `loadUiState` for persisting frontend settings
- `getExtensionInfo` / `installExtension` for the browser-extension dialog (§5.8)

### 5.8 Browser extension

`chrome-extension/` is an unpacked MV3 extension that sends the page in the
current tab to the directory the app is browsing. It is shipped in the
packaged app as `extraResource`; in dev it is read from the repository root.

**Installing.** Chrome refuses store-less installs from anywhere but
`chrome://extensions` with developer mode on, so the app cannot do the last
click. The in-app dialog (gear menu → *Browser extension…*,
`frontend/src/components/BrowserExtensionDialog.tsx`) does everything else:
`installExtension` copies `chrome-extension/` into
`<data dir>/chrome-extension/` file by file (never deleting the directory —
Chrome tracks a loaded extension by path and would disable it), writes
`pairing.json` there with the current API URL plus token, and puts the path on
the clipboard. The dialog then walks the user through *load unpacked* and
allows copying the pairing token for a manual pairing.

**Authentication.** The extension cannot know the renderer's per-launch
`PAPER_VAULT_API_TOKEN`. The shell therefore persists one token in
`userData/extension-token` (`0600`, minted on first launch) and exports it as
`PAPER_VAULT_EXTENSION_TOKEN`; `api.py` accepts it — and a
`chrome-extension://<id>` origin — for the `/api/extension/` prefix only. The
`pairing.json` file lets a freshly loaded copy pair itself; a token pasted into
the popup is stored in `chrome.storage.local`.

**Port discovery.** The popup probes `/api/extension/ping` on the remembered
base URL, then on port 8000 and the [47821, 47825] range (kept in sync with
`EXTENSION_PORT_CANDIDATES` in `main.ts`), and answers only when the body says
`app: paper-vault`, so an unrelated local service on the same port cannot
impersonate the app.

**Metadata and permissions.** The popup injects a reader for the page's own
`citation_*` meta tags through `chrome.scripting` under the `activeTab`
permission, granted by the toolbar click — no `<all_urls>` host permission.
That also covers publisher sites that return 403 to the backend's own fetches.
The request carries title/DOI/PMID/journal/year/authors/abstract to
`POST /api/extension/add`, which resolves identifiers by DOI/PMID, then by an
identifier inside the URL, and finally stores the page as a `misc` (or, with a
DOI/PMID, `article`) entry. The paper is labelled with the app's current
directory (read from the `ui_bus` state snapshot; the popup may override it),
never creating a label, and the app gets a toast plus a library reload.

**Already in the library.** The tab is matched against the library by PMID
(exact), DOI (normalised: prefix and trailing dot stripped, lower-cased) and,
as a fallback for pages without either, by an exactly equal entry in the
record's associated URL list (`repository.find_key_by_identifier` /
`find_key_by_url`; title and year take no part in it — that is the duplicate
finder's wider `dedup.py` rule, §3.10). A page whose URL is new to a matched
record is appended to that list on merge instead of replacing it.
A match does not replace the stored entry: the fields the record is *missing*
are filled from the page, an identifier the page states replaces a stale one
(`doi`, `pmid`, `pmcid`, `eprint`, `archiveprefix`), and everything already
there — a hand-curated title or journal included — is left alone. The label and
the PDF download still apply, and the list reloads when something changed.
Because that writes to an existing record, the popup sends `merge: null` first:
the endpoint then answers `needs_merge` with the pending changes (`changes[]`:
field, its Chinese label, the stored value) and writes nothing, and the user's
answer comes back as `merge: true` (absorb) or `false` (keep the record as it
is). A client that does not send `merge` gets `true`, so the write happens
without a prompt. Responses report `merged[]` (field + label) and, when no PDF
arrived, `pdf_skipped` — `has-pdf`, `no-doi` or `failed` — so the popup never
leaves a missing full text unexplained.

---

### 5.9 In-app agent child process

`electron/agentService.ts` owns one Pi child process started on demand when the
agent panel is first opened: `pi --mode rpc`, cwd `<data>/agent/workspace`, JSONL
on stdin/stdout, records forwarded to the renderer over IPC. The panel reuses the
user's own Pi installation and credentials, reaches the library only through the
`paper-vault` MCP server, and never touches data files directly. Command-line
construction, the generated `.pi/mcp.json`, and the JSONL splitter live in
`shared/agentProtocol.ts` so they are unit-tested without Electron.

The app also ships its own Pi extension, `agent/pv-agent.ts` (packaged as an
`extraResource`, so the path is the same in dev and in the bundle). It gates
destructive MCP calls behind `ctx.ui.confirm` — surfaced as an approval card in
the panel and answered through `agent:extension-response` — and registers the
`show_artifact` tool whose arguments the renderer turns into clickable result
cards. Writes the agent performs are appended to `<data>/agent/audit.jsonl`.

## 7. Configuration

### 7.1 Environment variables

| Variable | Purpose | Default |
|---|---|---|
| `PAPER_VAULT_DATA_DIR` | Data directory path | `~/.local/share/paper-vault` (XDG data home) |
| `PAPER_VAULT_API_TOKEN` | Per-launch API token (set by Electron; required when present) | (unset) |
| `PAPER_VAULT_EXTENSION_TOKEN` | Stable token accepted for `/api/extension/*` only (set by Electron from `userData/extension-token`) | (unset) |
| `PAPER_VAULT_CONFIG_PATH` | Config file path override | (see `config.py`) |
| `PAPER_VAULT_LOCAL_DATA_DIR` | Host-side data dir (for "show in folder") | (empty) |
| `PAPER_VAULT_VERSION` | Version string override (set by Electron in packaged builds) | (git-derived via `_version.py`) |
| `PAPER_VAULT_UNPAYWALL_EMAIL` | Contact address for Unpaywall OA lookups (see §3.5) | (empty; then `config.json`) |
| `DEV_PORT` / `VITE_PORT` | Standalone frontend dev port (`frontend/vite.config.ts`) | `5173` |
| `VITE_API_URL` | Backend API URL for the standalone Vite proxy | `http://localhost:8000` |
| `VITE_API_TOKEN` | Optional token for a standalone frontend talking to a token-protected backend | (unset) |

In the Electron dev flow, Electron Forge sets `VITE_DEV_SERVER_URL`; ordinary API calls go through the absolute URL preload derives from `--api-port`, while the pdf.js viewer iframe requests the PDF by a path relative to the Vite origin, so the proxy in `vite.renderer.config.ts` resolves its target per request from the instance file (falling back to `VITE_API_URL`, default `http://localhost:8000`).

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
    "model": "deepseek-flash"
  },
  "pubmed_data_dir": "/path/to/pubmed/data",
  "inbox": { "max_age_years": 3 },
  "download": { "unpaywall_email": "you@example.com" },
  "agent": { "pi_cli": "", "model": "", "thinking_level": "" }
}
```

`agent` configures the in-app agent panel (`docs/embedded-agent.md`): an explicit
`pi` executable, the model pattern passed to `--model`, and the thinking level.
Empty values mean "use the user's Pi defaults".

`api_key_command` is restricted to a small allowlist of secret-manager CLIs (`pass`, `secret-tool`, `op`, `security`, `keyring`, `bw`). Any other program — including an absolute path — is refused, so a shared or restored config file cannot execute arbitrary local commands. Prefer `api_key` when possible.

`download.unpaywall_email` is the contact address Unpaywall requires; the
`PAPER_VAULT_UNPAYWALL_EMAIL` environment variable wins when both are set.
Without it the Unpaywall lookup is skipped and only Europe PMC is queried, so
paywalled DOIs lose one of the two open-access sources.

---

## 8. Backup System

- `scripts/backup-split.sh` — the supported backup tool. Default root: `/mnt/usb/Backup/paper-vault`; override with `--backup-root` or `PAPER_VAULT_BACKUP_ROOT`. The default mode is `snapshot`.
  - `--mode snapshot` follows the `my-scripts/git-repos` snapshot strategy. Each generation lives in `snapshots/<YYYY-MM-DD-HHMM>/` with `core/`, `attachments/`, `aux/`, `manifest.tsv`, `.digest`, `verify.log` and `.verified`; `snapshots/latest` is a symlink to the newest verified generation. `rsync -aHAX --no-perms --link-dest=<latest>` shares unchanged inodes with earlier generations, two passes per run; `inbox.db` is copied through SQLite's online backup API (hardlinked when unchanged), so a snapshot is safe while the app is open.
  - A digest of the data tree plus the project `config.json` is compared with `latest/.digest`; an unchanged tree only records `SKIPPED-NO-CHANGE` in `logs/last-check` (the Electron ui/window state is copied into each generation's `aux/` but does not trigger one on its own). Before `latest` advances the generation is verified: manifest paths and sizes match the tree, `labels.json`/`citations.json`/`rules.json` md5 match the source, a newly copied `inbox.db` passes `PRAGMA quick_check`, and config is present. A failed verification retries once and then leaves `latest` unchanged (`VERIFY-FAILED`).
  - Verified generations are set read-only (`chmod -R a-w`). Retention keeps hour 24 / day 7 / week 4 / month 3 and deletes only verified generations; unverified ones are kept and reported. A missing `<backup-root>` (USB not mounted) logs `SKIPPED-NO-DISK` and exits 0. Free space is not judged: `du` and `df` go to `logs/backup-<date>.log`.
  - `--status` prints the latest generation, verified flag, digest, age, generation count, last run and free space; `--deep-check` (monthly) runs `PRAGMA integrity_check` on the latest `inbox.db` and md5-compares a random sample of files that are unchanged since the snapshot.
  - Scheduled on the desktop by the user systemd timers `paper-vault-backup.timer` (hourly :15) and `paper-vault-monthly.timer` (1st 04:30), tracked in `my-sys-config`.
  - `--mode archive` writes three independent archives: `core.tar.zst` (paper metadata, `labels.json`, `citations.json`, `inbox.db`, and optionally legacy data), `attachments.tar.zst` (`papers/*/files`, `trash/*/files`), and `aux.tar.zst` (`config.json`/encrypted config and Electron state, mode 600 inside the tar). GNU tar stores POSIX mode/owner/mtime and, when supported, xattrs/ACLs in the archive headers, so metadata survives an NTFS/exFAT/CIFS destination.
  - `index.db*` is excluded because it is a rebuildable cache. `--help` covers config encryption, Electron state, legacy exclusions, space checks and dry-run.
- **Restore is manual**: for a snapshot, `rsync -aHAX snapshots/latest/core/ <dest>/` and `rsync -aHAX snapshots/latest/attachments/ <dest>/`; for an archive, extract `core.tar.zst`, `attachments.tar.zst`, and the optional `aux.tar.zst` into the data directory with `tar --xattrs --acls -xf`; `index.db` is rebuilt on the next start.
- The CLI `backup`/`restore` commands and the automatic pre-import snapshot were removed together with the CLI (commit `78be890`). The API now takes a bounded, metadata-only snapshot before destructive operations (see §2.4); attachments remain covered by this external backup.

---

## 9. Testing

Detailed tracking: [`docs/test-coverage.md`](test-coverage.md)

### Python backend — pytest

- **Location**: `backend/tests/` (34 test files, 876 tests)
- **Run**: `npm run test:backend` from the repo root (equivalent to `uv run --locked pytest`)
- **Pattern**: `tmp_path` fixture for isolated file I/O; `unittest.mock.patch` for network calls
- **Coverage by file**:

| Test file | What it covers |
|---|---|
| `test_api.py` | Batch download endpoint with mocked repo/downloader |
| `test_api_auth.py` | Host/Origin allowlist, launch token, loopback-only no-token mode |
| `test_api_concurrency.py` | Concurrent API writes against shared JSON state |
| `test_api_fallback.py` | Filesystem search fallback with all filters |
| `test_api_path_security.py` | Path traversal rejection at the API boundary |
| `test_api_serializers.py` | `to_api_dict` and `_trashed_record_to_dict` |
| `test_ai.py` | DeepSeek API client (translate, summarize, chat) |
| `test_authors.py` | Structured author parsing/formatting (`and`-string ↔ names, `et al.`) |
| `test_bibtex.py` | BibTeX parsing, entry splitting, text building |
| `test_citation_routes.py` | Citation / identifier-locate REST endpoints |
| `test_citations.py` | Citation graph store, OpenAlex lookup, batch refresh |
| `test_config.py` | Config file loading and DeepSeek key resolution |
| `test_db_index.py` | SQLite schema, upsert, search, rebuild |
| `test_downloader.py` | Source detection, download success/failure/auth |
| `test_file_io.py` | Atomic writes and corrupt-JSON-safe reads |
| `test_file_manager.py` | File save/delete/list/reorder/metadata |
| `test_inbox_scanner.py` | PubMed XML scan + five-layer dedup |
| `test_inbox_store.py` | Inbox SQLite connections, busy timeout, concurrent writes |
| `test_paths.py` | `validate_component` / `validate_key` / `safe_join` |
| `test_label_filter.py` | `/api/papers?label=` follows `labels.json` when the index's label column is stale |
| `test_label_manager.py` | Label CRUD, paper-label association, normalisation, badge/row-text colours, rename/apply-batch index sync, label→key resolution (`matching_keys`) |
| `test_lookup.py` | Metadata lookup for DOI, arXiv, PMID, PMCID |
| `test_pdf_util.py` | PDF text extraction |
| `test_pdf_import.py` | PDF import: DOI extraction, title comparison, fallback chain, DeepSeek-assisted verification |
| `test_pmc_cloud.py` | PMC Cloud Service version resolution, PDF URL mapping |
| `test_providers.py` | Repository / inbox provider registry: lazy build, `reset()`, `set_repo()`, single-flight rebuild |
| `test_repository.py` | Paper CRUD, search, labels, import/export, files |
| `test_search_service.py` | Filesystem search, date/star/preset filters |
| `test_star_state.py` | Star set/remove/cycle |
| `test_trash_manager.py` | Trash/restore/permanent-delete lifecycle |
| `test_url_utils.py` | URL pattern matching, ID extraction |

### Frontend unit — vitest

- **Framework**: vitest + @testing-library/react + jsdom
- **Location**: `frontend/src/__tests__/` (53 files) plus `frontend/pdf-enhancer/tests/` (4 files); one `npx vitest run` reports 57 files / 501 tests
- **Run**: `npm run test:frontend` from the repo root (or `cd frontend && npm run test:watch` for watch mode)
- **Pattern**: `vi.mock()` for API calls, `vi.fn()` for callbacks, `userEvent.setup()` for realistic interactions
- **Full coverage details**: [`docs/test-coverage.md`](test-coverage.md)

### E2E tests (`tests/e2e/`)

- **Framework**: Playwright
- **Location**: `tests/e2e/electron/` (Electron mode only — `electron.e2e.spec.ts`, 5 scenarios)
- **Run**:
  - `tests/e2e/scripts/test-electron.sh` resolves a packaged executable (`out/*/paper-vault`, else a legacy `release/*.AppImage`), creates an isolated temp data dir (`/tmp/paper-vault-e2e-electron-*`) seeded by `tests/e2e/fixtures/seed-data.sh`, sets `E2E_EXECUTABLE`/`E2E_DATA_DIR`, and runs Playwright (pass `--keep-data` to preserve the data dir for debugging)
  - `npm run test:e2e` invokes that script; it fails when no packaged build exists instead of self-skipping
  - `npm run verify && npm run test:e2e` runs the whole gate including the suite (needs a display and a prior `npm run package`)
  - Note: the `build:electron` / `test:e2e:electron` npm scripts referenced by older docs no longer exist; an AppImage must come from a prior build (current Forge makers produce DEB/RPM/ZIP)
- **Scenarios covered**: app loads and shows core layout, search bar functional, static assets load without 404s, trash view loads, seeded paper visible, window size reasonable, backend API accessible, IPC bridge works (if exposed)

---

## 10. Key Design Decisions

1. **File-first core, SQLite for auxiliaries**: The library itself is plain files — zero database setup, easy manual inspection, git-friendly diffs, and trivial backup. SQLite is used only where it pays off: `index.db` as a rebuildable FTS5 search cache (with filesystem scan as fallback) and `inbox.db` for the inbox, where the legacy JSON store proved impractical to load on startup.

2. **Two metadata files**: `meta.bib` is the authoritative source; `meta.json` stores runtime-only data (timestamps, star, extra URLs beyond the primary `url`). This ensures bib data remains portable to other tools.

3. **Labels as JSON, not files**: Labels are stored in a single `labels.json` rather than as filesystem tags or directories, enabling efficient label rename/delete operations.

4. **Files metadata alongside files**: `files.json` provides display names and sort order without requiring filename changes.

5. **Trash is a move, not a flag**: Physical file move to `data/trash/` means reads never hit trashed files. Restore reverses the move.

6. **Desktop + Web UI only**: The CLI was removed (commit `78be890`, "Remove CLI, migrate to web/desktop-only interface"); the Electron app is now the single interface. The API layer is fully scriptable over HTTP for automation needs.

7. **Electron as orchestrator**: The desktop app is a thin shell that spawns the Python backend and connects to a Vite dev server, rather than bundling the frontend. This keeps development iteration fast.
