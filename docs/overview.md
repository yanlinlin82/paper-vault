# Paper Vault Overview

Paper Vault is a file-based reference manager for researchers.

## Design goals

- Keep metadata in plain `.bib` files — one file per paper, portable to any BibTeX tool.
- Keep attachments as plain files under each paper directory.
- No mandatory database — everything is readable from disk directly.
- SQLite FTS5 index as an optional cache for fast full-text search.
- Support import/export for interoperability with other reference managers.
- Dual interface: CLI for scripting and a web UI (Electron desktop app or Docker).

## Data layout

```text
data/
├── papers/                          # Active papers
│   └── <citekey>/
│       ├── meta.bib                 # BibTeX entry (authoritative metadata source)
│       ├── meta.json                # Runtime metadata (star, timestamps)
│       ├── files.json               # File display names, descriptions, sort order
│       ├── ai-data.json             # Cached AI results + PDF annotations
│       ├── notes.md                 # Markdown notes
│       └── files/                   # Attached files (PDFs, images, etc.)
├── trash/                           # Trashed papers (moved here, not flagged)
├── labels.json                      # Global label definitions & paper-label mapping
├── projects.json                    # Project definitions & paper-project mapping
├── index.db                         # SQLite FTS5 search index (auto-rebuildable)
└── inbox.db                         # Inbox rules, entries, scan records
```

## Technology stack

| Layer | Technology |
|-------|-----------|
| Backend | Python 3.11+, FastAPI, Typer (CLI) |
| Frontend | React 18, TypeScript, Vite |
| PDF | react-pdf, pdfjs-dist |
| Desktop | Electron 33 |
| Search | SQLite FTS5 |
| AI | DeepSeek API (translate, summarize, chat) |
| Metadata lookup | CrossRef, arXiv OAI-PMH, NCBI E-utilities |

## Key features

- **Add papers** via DOI, arXiv ID, PMID, PMCID, URL, or manual entry
- **Multi-source PDF download** — arXiv, PubMed Central, bioRxiv, CrossRef
- **Full-text search** with SQLite FTS5 index (auto-rebuildable)
- **Labels** — hierarchical (`/`-separated), color-coded, filterable
- **Multi-color stars** — 6-color Gmail-style star system
- **PDF viewer** with text highlights and free-text annotations
- **AI assistant** — translation, summarization, Q&A chat
- **Inbox** — scan PubMed XML dumps, auto-import matching papers
- **Trash** — paper lifecycle with restore and permanent delete
- **Backup/Restore** — tar.gz snapshots of the entire data directory
- **Import/Export** — BibTeX files, Zotero CSV/BetterBibTeX

## Running modes

- **Electron desktop app**: `npm run dev:electron` — Python backend + Vite frontend in a native window
- **Web only (Docker)**: `npm run dev:web` — backend and frontend containers
- **CLI only**: `uv run paper-vault <command>`
