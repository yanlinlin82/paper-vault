# CLI Reference

Main entry point:

```bash
uv run paper-vault --help
```

## Core commands

| Command | Description |
|---------|-------------|
| `init` | Initialize data layout (`papers/`, `trash/` directories) |
| `add` | Add or update a paper from CLI fields |
| `list` | List all papers in a table |
| `show <key>` | Show one paper's full details and metadata |
| `search [query]` | Full-text search across all papers |
| `attach <key> <file>` | Attach a file to a paper |
| `import-bib <file.bib>` | Import entries from a BibTeX file |
| `export-bib <output.bib>` | Export filtered entries to a BibTeX file |
| `import-zotero <csv>` | Import from Zotero CSV/BetterBibTeX export (with PDF copying) |

## Label commands

| Command | Description |
|---------|-------------|
| `label list` | List all labels with paper counts |
| `label create <name>` | Create a new label |
| `label rename <old> <new>` | Rename a label |
| `label delete <name>` | Delete a label and remove from all papers |
| `label add <key> <label>` | Add a label to a paper |
| `label remove <key> <label>` | Remove a label from a paper |
| `label keys <label>` | List all paper keys with a given label |

## Maintenance commands

| Command | Description |
|---------|-------------|
| `server` | Start the FastAPI web server (development convenience) |
| `backup [output]` | Create a tar.gz backup of the entire data directory |
| `restore <backup.tar.gz>` | Restore from a backup (auto-creates pre-restore snapshot) |
| `reindex` | Rebuild the SQLite FTS5 search index from scratch |
