# Paper Vault

A file-based research paper manager with Web UI and Desktop app.

## Design

- One directory per paper, plain BibTeX for metadata.
- Plain files as source of truth — no proprietary database lock-in.
- PDFs and attachments stored as files.
- Interoperable: import/export BibTeX, migrate from Zotero.
- Optional SQLite full-text search index for fast queries.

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

To create a distributable package:

```bash
npm run make
```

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
- **React 18** + **Vite** frontend (TypeScript)
- **Electron** desktop wrapper
- **SQLite FTS5** for full-text search
- **uv** for Python dependency management

## Docs

- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [Build & Deploy](docs/build-and-deploy.md)

## Note

Most of this codebase was generated through vibe coding (AI-assisted development).
