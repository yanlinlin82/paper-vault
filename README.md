# Paper Vault

A file-based research paper manager with CLI, Web UI, and Desktop app.

## Design

- One directory per paper, plain BibTeX for metadata.
- PDFs and attachments stored as files -- no database lock-in.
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
├── projects.json             # Project definitions & paper-project mapping
├── index.db                  # SQLite FTS5 search index
└── inbox.db                  # Inbox rules, entries, scan records
```

## Quick Start

```bash
uv sync
uv run paper-vault init
```

## Running Modes

| Mode | Command | Description |
|------|---------|-------------|
| CLI | `uv run paper-vault <command>` | Terminal-based management |
| Web | `uv run paper-vault server` | Docker Compose with frontend at `http://localhost:8000` |
| Desktop | `npm install && npm run start:electron` | Native Electron window with auto-started backend |

## CLI Usage

### Paper Management

```bash
# Add with manual fields
uv run paper-vault add smith2024transformers \
  --title "Transformers for Scientific Discovery" \
  --author "Smith, John and Lee, Alice" \
  --year 2024 \
  --field journal="Nature Machine Intelligence" \
  --field doi="10.1000/example-doi"

# Add with DOI (auto-fetches metadata)
uv run paper-vault add 10.1234/example --no-download

# Add with DOI and manual override
uv run paper-vault add mykey --doi 10.1234/example
```

### Listing and Searching

```bash
uv run paper-vault list
uv run paper-vault show smith2024transformers
uv run paper-vault search transformers
uv run paper-vault search --author Smith --year 2024 --label review
```

### File Attachments

```bash
uv run paper-vault attach smith2024transformers paper.pdf
uv run paper-vault attach smith2024transformers notes.md --name notes.md
```

### Import / Export

```bash
# Import BibTeX file
uv run paper-vault import-bib references.bib

# Import from Zotero-exported directory (copies PDFs, preserves notes, tags papers)
uv run paper-vault import-zotero ./zotero-export/

# Export with filters
uv run paper-vault export-bib related-work.bib --query transformers
uv run paper-vault export-bib selected.bib --key smith2024 --key lee2023
```

### Labels

```bash
uv run paper-vault labels list
uv run paper-vault labels create review
uv run paper-vault labels add smith2024 review
uv run paper-vault labels remove smith2024 review
uv run paper-vault labels rename review methodology
uv run paper-vault labels delete methodology
```

### Backup and Restore

```bash
uv run paper-vault backup                     # Full backup with PDFs
uv run paper-vault backup --no-files          # Metadata-only backup
uv run paper-vault restore backup.tar.gz      # Restore (creates pre-restore snapshot)
```

### Maintenance

```bash
uv run paper-vault reindex                    # Rebuild SQLite search index
uv run paper-vault reindex --progress         # With progress bar
```

## Web UI

```bash
uv run paper-vault server
```

Opens `http://localhost:8000` with FastAPI backend and Vite frontend via Docker Compose. Change port via `DEV_PORT` or `--dev-port`.

## Desktop App

```bash
npm install
npm run start:electron
```

The Electron app auto-starts the Python backend and a Vite dev server, then opens a native window. Data directory defaults to `data/`; override with `PAPER_VAULT_DATA_DIR`.

## Bash Shortcuts

```bash
source scripts/bashrc.sh
# Then use: paper-init, paper-add, paper-list, paper-show, paper-search,
#           paper-attach, paper-import, paper-export, paper-server
# Tab completion for citekeys on paper-show and paper-attach
```

## Configuration

Environment variables:

| Variable | Description |
|----------|-------------|
| `PAPER_VAULT_DATA_DIR` | Data directory (default: `data/`) |
| `PAPER_VAULT_CONFIG_PATH` | Config file path |
| `DEV_PORT` | Web UI port |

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

- **Python 3.11+** with **Typer** CLI and **FastAPI** REST API
- **React 18** + **Vite** frontend (TypeScript)
- **Electron** desktop wrapper
- **SQLite FTS5** for full-text search
- **uv** for Python dependency management
- **Docker** / **Docker Compose** for containerized deployment

## Docs

- [Architecture](docs/architecture.md)
- [CLI Reference](docs/cli.md)
- [Development](docs/development.md)
- [Build & Deploy](docs/build-and-deploy.md)
- [Code Review (2026 Q2)](docs/code-review-2026Q2.md)

## Note

Most of this codebase was generated through vibe coding (AI-assisted development).
