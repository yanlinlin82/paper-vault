# Paper Vault

A file-based research paper manager with Web UI and Desktop app.

## Design

- One directory per paper, plain BibTeX for metadata.
- Plain files as source of truth — no proprietary database lock-in.
- PDFs and attachments stored as files.
- Interoperable: import/export BibTeX, migrate from Zotero.
- SQLite only for auxiliary data: a rebuildable full-text search index (`index.db`) and the PubMed inbox store (`inbox.db`); the library itself is pure files.

## Data Layout

```text
data/
├── papers/<citekey>/
│   ├── meta.bib              # BibTeX metadata (authoritative source)
│   ├── meta.json             # Runtime metadata (star, timestamps)
│   ├── files.json            # File display names, descriptions, sort order
│   ├── ai-data.json           # Cached AI results + PDF annotations
│   ├── notes.md              # User notes
│   └── files/                # PDFs and attachments
├── trash/                    # Soft-deleted papers
├── labels.json               # Label definitions & paper-label mapping
├── index.db                  # SQLite FTS5 search index
└── inbox.db                  # Inbox rules, entries, scan records
```

## Quick Start

```bash
uv sync
```

## Desktop App

```bash
npm install
npm run start
```

The Electron app auto-starts the Python backend and opens a native window. Data directory defaults to `~/.local/share/paper-vault` (XDG data home); override with `PAPER_VAULT_DATA_DIR`.

### Browser extension

The app ships an unpacked Chrome extension that sends the paper in the current
tab to the directory the app is browsing. Open the gear menu → **Browser
extension…** and follow the three steps (write the files, then *load unpacked*
at `chrome://extensions` with developer mode on, then use the toolbar icon on a
paper page). The dialog stages the files under
`<data dir>/chrome-extension/` and pairs them automatically; see
[`docs/architecture.md`](docs/architecture.md) §5.8.

### Build and install locally

```bash
npm run verify
npm run make
npm run install:built
```

`npm run make` writes the packaged app to `out/Paper Vault-linux-x64/` and the
distributable zip under `out/make/`. `npm run install:built` installs the
packaged app to `~/.local/opt/paper-vault/paper-vault` with an atomic swap
(the previous version is kept at `~/.local/opt/paper-vault.prev/` for
rollback) and refreshes the desktop entry. The desktop entry runs the installed
copy, so the repository and `out/` are only the build area;
`electron/electron-wrapper.sh` remains a development/fallback launcher.

## Configuration

Environment variables:

| Variable | Description |
|----------|-------------|
| `PAPER_VAULT_DATA_DIR` | Data directory (default: `~/.local/share/paper-vault`) |
| `PAPER_VAULT_CONFIG_PATH` | Config file path |
| `DEV_PORT` | Frontend dev server port (Electron) |

Config file (`config.json` or `~/.config/paper-vault/config.json`):

```json
{
  "deepseek": {
    "api_key": "sk-...",
    "api_key_command": "pass show api/deepseek"
  }
}
```

The DeepSeek API key enables AI features: translate title/abstract, summarize papers, and chat about papers.

## Tech Stack

- **Python 3.11+** with **FastAPI** REST API
- **React 19** + **Vite** frontend (TypeScript)
- **Electron** desktop wrapper
- **SQLite FTS5** for full-text search
- **uv** for Python dependency management

## Features

- **Add papers** via DOI, arXiv ID, PMID, PMCID, URL, or manual entry
- **Multi-source PDF download** — arXiv, PubMed Central, bioRxiv, CrossRef
- **Full-text search** with SQLite FTS5 index (auto-rebuildable)
- **Labels** — hierarchical (`/`-separated), color-coded, filterable
- **Multi-color stars** — 6-color Gmail-style star system
- **Manual refresh** — refresh from the backend via the tab-bar **Refresh** button, the **Refresh** button in the shared Library/Trash top toolbar, or the `r` shortcut. Reloads the current paper list (or trash list), the `allPapers` cache, stats, the label list, label badge and row-text colours, and open paper tabs. The current view, filters, sort, page, selection and checked rows are preserved; selected/checked items are cleared only when a backend 404 confirms they no longer exist (other errors keep them), and an out-of-range page falls back to the last valid page.
- **PDF viewer** with text highlights and free-text annotations
- **AI assistant** — translation, summarization, Q&A chat
- **Inbox** — scan PubMed XML dumps, auto-import matching papers
- **Trash** — paper lifecycle with restore and permanent delete
- **Backup** — `scripts/backup-split.sh` writes hourly rsync hardlink snapshot generations to `/mnt/usb/Backup/paper-vault` (git-repos-style: digest skip, verify before `latest`, read-only generations, hour/day/week/month retention, `--status` / `--deep-check`), or timestamped `.tar.zst` archives with `--mode archive`; see `--help`
- **Import/Export** — BibTeX import/export
- **Browser extension** — send the paper you are reading into the open directory from Chrome

## Agent Interfaces (CLI + MCP)

The desktop app publishes `instance.json` with the backend port and a per-launch token under `$XDG_RUNTIME_DIR/paper-vault/` (fallback `~/.local/state/paper-vault/`). The CLI and MCP server discover it automatically; business writes go through the REST API, and UI control is limited to a whitelisted presentation vocabulary.

```bash
uv sync --extra agent
uv run paper-vault status
uv run paper-vault papers list --query crispr --limit 10
uv run paper-vault papers add --doi 10.1038/s41586-023-00000-0 --download
uv run paper-vault ui open <key> --sidebar-tab abstract
uv run paper-vault ui screenshot -o /tmp/paper-vault.png
uv run paper-vault mcp
```

MCP client configuration:

```json
{
  "mcpServers": {
    "paper-vault": {
      "command": "uv",
      "args": ["run", "--project", "/path/to/paper-vault", "paper-vault", "mcp"]
    }
  }
}
```

Destructive tools require `confirm=true`. See [Agent interfaces](docs/agent-interfaces.md) for the command catalog, UI vocabulary, and security boundaries.

## Docs

- [Architecture](docs/architecture.md)
- [Development workflow](docs/dev-workflow.md)
- [Build & Deploy](docs/build-and-deploy.md)
- [Test coverage](docs/test-coverage.md)

## TODO

Known follow-ups from the 2026-11 code review:

- Run the E2E suite in CI with a packaged build and a display; the harness now fails loudly when a build is missing, but it is not exercised automatically.
- Move publisher sign-in cookies out of the renderer: `open-auth-window` still returns the session cookies through `window.electronAPI`, which a compromised renderer could read.
- Add a component test for clearing an AI chat while preserving the strict-preference setting.
- Give `AuthorEditor` rows stable ids so focus survives reorder and edits (rows are currently keyed by index).
- Add a test for the `--no-full-path` display branch in `explore-zotero.py`.
- Add a component test that `PdfViewer` ignores messages whose origin/source is not the viewer frame; the guard is implemented but untested.
- Revisit the per-process file-signing secret if the backend ever runs with multiple workers: a token minted by one worker would not verify in another.
- Refresh module line counts in `docs/architecture.md`; endpoint and test counts are current, line counts are approximate.

## Note

Most of this codebase was generated through vibe coding (AI-assisted development).
