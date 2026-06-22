# Code Review Checklist: Paper Vault

This document provides a systematic, end-to-end checklist for performing a manual code review of the entire Paper Vault codebase. It covers every module and concerns across architecture, correctness, security, performance, test coverage, and maintainability.

> **Before you begin**: Ensure you have the latest code checked out, all dependencies installed, and the test suite passing (`uv run pytest`).

---

## Table of Contents

1. [Project Configuration & Build](#1-project-configuration--build)
2. [Python Backend: Data Layer](#2-python-backend-data-layer)
3. [Python Backend: Business Logic](#3-python-backend-business-logic)
4. [Python Backend: API Layer](#4-python-backend-api-layer)
5. [Python Backend: Inbox System](#5-python-backend-inbox-system)
6. [Python Backend: AI Module](#6-python-backend-ai-module)
7. [Python Backend: CLI](#7-python-backend-cli)
8. [Frontend: Core & State](#8-frontend-core--state)
9. [Frontend: Components](#9-frontend-components)
10. [Electron Desktop App](#10-electron-desktop-app)
11. [Docker & Deployment](#11-docker--deployment)
12. [Testing](#12-testing)
13. [Cross-Cutting Concerns](#13-cross-cutting-concerns)

---

## 1. Project Configuration & Build

### 1.1 Root `package.json`

- [ ] `scripts.check` — does `ruff check src tests && cd frontend && npx tsc --noEmit` cover enough?
- [ ] `scripts.clean` — does it clean `electron/out` and `release` as expected?
- [ ] `devDependencies` — are pinned versions appropriate for `electron` (^33), `electron-builder` (^26)?
- [ ] `postinstall` — does `npm --prefix frontend install` run successfully?
- [ ] Version consistency — `scripts.build:electron` uses `sync-version.js`; verify it reads from the right source.

### 1.2 `pyproject.toml`

- [ ] Python version constraint (`>=3.11`) — are any features used that require 3.12+? (e.g. `Path.chmod` with missing_ok)
- [ ] Dependency groups — `dev` duplicates `server` deps plus `httpx`. Is intentional? Should `server` be included in `dev`?
- [ ] `[project.scripts]` — `paper-vault = "paper_vault.cli:main"` — verify `main()` entry point exists.
- [ ] `[tool.ruff]` — `line-length = 100` matches the codebase? Run `uv run ruff check .` and review.
- [ ] `[[tool.uv.index]]` — Aliyun mirror is default. Acceptable for the project?
- [ ] `[tool.pytest.ini_options]` — `addopts = "-q"` suppresses verbose output; consider `"-v"` for CI.

### 1.3 Frontend `package.json`

- [ ] `postinstall` — copies `pdfjs-dist` worker to `public/`. Verify the path is correct after `npm install`.
- [ ] Dependencies — `react-pdf` ^10.4.1 and `pdfjs-dist` ^5.7.284 are compatible? Check peer dependency warnings.
- [ ] `scripts.build` — `tsc -b && vite build`. Does `tsc -b` respect `tsconfig.json`?

### 1.4 TypeScript configs

- [ ] `frontend/tsconfig.json` — `strict: true`? Check for any `@ts-ignore` or `any` casts in source.
- [ ] `electron/tsconfig.json` — target matches Node.js version bundled with Electron 33.

### 1.5 `.gitignore`

- [ ] Does it cover `data/`, `config.json` (with secrets), `*.pyc`, `node_modules/`, `.venv`, `dist/`, `release/`?

---

## 2. Python Backend: Data Layer

### 2.1 `models.py` — Data classes

- [ ] `PaperRecord` — all fields present: `key`, `entry_type`, `fields`, `raw_bib`, `directory`, `labels`, `star`, `added_at`, `last_read_at`, `deleted_at`.
- [ ] `ImportResult` — `imported`, `skipped`, `errors`. Verify callers handle `errors` list.
- [ ] `LabelInfo` — `name`, `count`, `color`. Verify `color` can be `None` and frontend handles it.
- [ ] All dataclasses use `slots=True` — memory efficient, but verify no code does `__dict__` access.

### 2.2 `repository.py` — PaperRepository

**Initialization and layout:**

- [ ] `__init__` — creates `LabelManager`, `FileManager`, `TrashManager`, `SearchService`, `PaperDbIndex`. Verify all pass `self` (circular reference pattern).
- [ ] `init_layout()` — creates only `papers_dir`. What about `trash/`? It should be created on first trash operation.
- [ ] `key_dir()`, `bib_file_path()`, `files_dir()`, `notes_file()` — verify path calculations are correct (relative to `self.root`).

**Meta I/O:**

- [ ] `_load_meta()` — catches `JSONDecodeError` and `OSError`, returns `{}`. Silent corruption acceptable?
- [ ] `_save_meta()` — calls `path.chmod(0o666)`. Permission error is silently caught. Why 0o666? Evaluate security implications.
- [ ] `update_meta()` — merges with existing, calls `db_index.upsert()`. Review race condition: two concurrent updates could lose one.

**Paper CRUD:**

- [ ] `save_entry()` — handles new vs existing; sets `added_at` on new via `_save_meta()`. What if `_save_meta` fails?
- [ ] `save_fields()` — builds entry text from scratch via `build_entry_text()`. Does it preserve fields not in `build_entry_text` ordering?
- [ ] `load()` — backfills `added_at` from `.bib` mtime. Good backward compat mechanism.
- [ ] `load()` — legacy "starred" label migration strips it and sets `star= "yellow"`. One-way migration safe?
- [ ] `iter_records()` — loads every paper individually. N+1 problem for large libraries? Consider batch load.
- [ ] `search()` — delegates to `search_service.SearchService.search_filesystem()`. Ensure this is called only as fallback.

**Label delegation:**

- [ ] `list_labels()`, `create_label()`, etc. — all delegates to `self.labels`. Verify delegation layer is consistent and not missing methods.

**Trash delegation:**

- [ ] `trash_paper()`, `restore_paper()`, etc. — delegates to `self.trash`. Verify `delete_paper_permanently` and `empty_trash` also clean the DB index. (Review existing known issue.)

**File management delegation:**

- [ ] `save_file()`, `delete_file()`, `list_files()`, etc. — delegates to `self.files`. Verify all sync `db_index` where needed.

**Import/Export:**

- [ ] `import_bib_file()` — uses bare `except Exception` on entry save (line 463). Should limit to specific exceptions.
- [ ] `export_bib_file()` — builds `.bib` output from raw entries joined by `\n\n`. Verify no trailing/extra whitespace.

**Key helpers:**

- [ ] `_resolve_unique_key()` — appends letter suffixes `a`..`z`, `aa`..`zz`. Check interaction with trash restore (same key in both dirs).
- [ ] `resolve_unique_paper_key()` — clashes with existing `save_entry` overwrite logic? Ensure API caller uses one or the other.

### 2.3 `db_index.py` — PaperDbIndex

- [ ] `__init__` — creates SQLite connection lazily. Verify `_get_conn` uses `check_same_thread=False` for FastAPI async use.
- [ ] `_create_schema()` — FTS5 table definition. Verify column types and indexed fields match query patterns.
- [ ] `rebuild()` — walks all papers, re-indexes. Verify it handles large libraries without OOM (batch processing).
- [ ] `upsert()` — replaces existing row. Verify FTS content is updated.
- [ ] `delete()` — removes from both the main table and FTS.
- [ ] `search()` — FTS5 query with `_sanitize_fts_query`. Verify sanitisation prevents injection (FTS5 syntax injection risk).
- [ ] `calendar_counts()` — date-truncated aggregation. Verify timezone handling (all UTC?).
- [ ] `get_stats()` — aggregation queries. Verify performance with 10k+ records.
- [ ] `sync_file_info()`, `sync_ai_data()` — update specific columns without full upsert.
- [ ] Connection management — `close()` called anywhere? Verify connections are not leaked on app exit.
- [ ] `RebuildProgress` — thread-safe progress tracking. Verify `snapshot()` returns consistent data.

### 2.4 `file_manager.py` — FileManager

- [ ] `save_file()` — writes bytes to disk, updates `files.json` metadata, syncs index. Verify atomicity: what if write succeeds but meta save fails?
- [ ] `delete_file()` — removes file, updates meta, syncs index. Race condition: file deleted between `exists()` check and `unlink()`.
- [ ] `_sorted_files()` — discovers files from disk, merges with metadata. Legacy entries without sort_order assigned 0. Verify one-time migration is correct.
- [ ] `reorder_files()` — accepts ordered list, updates sort orders. Unknown names appended. Verify deterministic ordering for ties.
- [ ] `get_body_file()` — returns first PDF by sort order. Verify no PDF = returns `None`; callers handle this.
- [ ] `attach_file()` — uses `shutil.copy2`. Does it handle cross-filesystem copies?

### 2.5 `label_manager.py` — LabelManager

- [ ] `_labels_file()` — path is `root / "labels.json"`. Verify this is consistent with `PaperRepository.root`.
- [ ] `normalise_labels()` — strips whitespace from all label names and paths. Side effect of triggering async rebuild via thread.
- [ ] Thread spawning in `list_labels()` at line 128 — fire-and-forget `threading.Thread` for rebuild. Risk of concurrent rebuilds piling up; no cancellation.
- [ ] `create_label()` — case-insensitive duplicate check via `name.lower()`. Unicode normalization issues?
- [ ] `rename_label()` — updates all paper_label associations. Does it sync DB index for affected papers?
- [ ] `delete_label()` — removes from all papers. Does NOT sync DB index. **Bug?** Papers lose labels in index metadata.
- [ ] `add_paper_label()` — calls `db_index.upsert()` after save.
- [ ] `remove_paper_label()` — calls `db_index.upsert()` after save.
- [ ] `search_matching_keys()` — returns set of keys. Used by `search_by_label()` in `repository.py` for filesystem scans.

### 2.6 `trash_manager.py` — TrashManager

- [ ] `trash_paper()` — moves directory, writes `deleted_at` timestamp to `trash_meta.json`, calls `db_index.delete()`.
- [ ] `restore_paper()` — moves back, rewrites `.bib` key if directory name differs, calls `db_index.upsert()`.
- [ ] `delete_paper_permanently()` — `shutil.rmtree()`. Does NOT call `db_index.delete()`. **Known bug:** index is not cleaned.
- [ ] `empty_trash()` — deletes all trash dirs. Does NOT clean the index. **Known bug.**
- [ ] `load_trashed()` — reads `meta.bib` + `meta.json` from trash directory. Backward compat with star field.
- [ ] `_resolve_trash_key_by_bib_key()` — scans all trash dirs. Performance concern with many trashed items.

### 2.7 `search_service.py` — SearchService

- [ ] `search_filesystem()` — iterates all papers, applies substring matching. Fallback path only. Verify it's not called when index is available.
- [ ] `search_by_star()` — iterates all records, filters by `rec.star`. O(n) per call.
- [ ] `search_recent_added()` / `search_recent_read()` — iterates all records. Performance concern.
- [ ] `search_preset()` — dispatches to named preset methods.
- [ ] All date-based searches use `datetime.now(UTC)`. Verify consistent timezone handling.

### 2.8 `bibtex.py` — BibTeX Parser

- [ ] `split_entries()` — brace-depth parser handles nested braces. Test with entries containing math formulas (`${}$`).
- [ ] `_split_top_level_comma()` — splits at top-level commas. Edge case: entries with no commas (single field).
- [ ] `_clean_value()` — strips braces and quotes. Does not handle escaped braces inside values.
- [ ] `parse_entry()` — extracts type, key, fields. Case-insensitive field names (lowered). Verify no information loss.
- [ ] `build_entry_text()` — ordered output with preferred fields first. Verify every valid field dict produces valid BibTeX.
- [ ] `parse_entries()` — composition of `split_entries` + `parse_entry`. An error in one entry fails the entire parse? Consider per-entry error handling for bulk import.

---

## 3. Python Backend: Business Logic

### 3.1 `lookup.py` — Metadata Lookup

- [ ] `detect_id_type()` — regex-based detection of DOI, arXiv ID, PMID, PMCID. Verify patterns cover all edge cases.
- [ ] `lookup_doi()` — CrossRef API call. Verify error handling: network failure, missing metadata, rate limiting.
- [ ] `_crossref_message_to_entry()` — field mapping. Verify every CrossRef field mapped to correct BibTeX field.
- [ ] `lookup_arxiv()` — arXiv API via OAI-PMH XML parsing. Verify `<metadata>` namespace handling.
- [ ] `lookup_pmid()` / `lookup_pmcid()` — NCBI E-utilities API. Verify API key usage (if configured) for higher rate limits.
- [ ] `lookup_id()` — dispatches based on `detect_id_type()`. Fallback chain: if one fails, try next.
- [ ] `_arxiv_lookup_via_abs_page()` — HTML scraping of arXiv abstract page. Fragile; verify against arXiv HTML changes.
- [ ] `_clean_text()` — strips XML tags, normalizes whitespace. Verify Unicode handling.

### 3.2 `doi.py` — DOI Module (Deprecated)

- [ ] Deprecated module — verify all callers have migrated to `lookup.py`. Check for lingering imports.
- [ ] `get_bib_entry_from_doi()` — same CrossRef API as `lookup.py`. Duplicate code. **Scheduled for removal.**
- [ ] `try_download_pdf()` — three download strategies. Duplicated logic from `downloader.py`.

### 3.3 `downloader.py` — PDF Download

- [ ] `detect_sources()` — ordered candidates: arXiv > PMC > bioRxiv > CrossRef > URL. Verify ordering is optimal.
- [ ] `try_download()` — HTTP request with `Accept: application/pdf`. Handles 401/403 as `auth_required`. Minimum file size check (200 bytes).
- [ ] `download_paper_pdf()` — orchestrates sources, returns structured result. `auth_required` preserves first auth URL.
- [ ] No timeout on DNS or connection (only `timeout=60` on `urlopen`). Is this sufficient?
- [ ] No retry logic for transient errors (unlike `http_client.py`). Should it use the shared client?

### 3.4 `pdf_util.py` — PDF Utilities

- [ ] `extract_text_from_pdf()` — optional dependency `pypdf`. Returns empty string on import failure. Silent fallback acceptable?
- [ ] `MAX_FULLTEXT_CHARS = 8000` — truncation boundary. Verify no mid-character split on multi-byte UTF-8.
- [ ] `find_pdf_file()` — scans `files_dir` sorted, returns first PDF. Consistent with `FileManager.get_body_file()`.

### 3.5 `http_client.py` — Shared HTTP Client

- [ ] `fetch_json()` / `fetch_xml()` — shared retry logic with exponential backoff (1s, 2s, 4s, 8s).
- [ ] 429 handling: respects `Retry-After` header, capped at 15s.
- [ ] Error handling: raises `urllib.error.HTTPError` after all retries exhausted.
- [ ] **Not used consistently:** `downloader.py`, `lookup.py`, and `doi.py` each have their own HTTP call patterns. Should migrate to use `http_client.py`.

### 3.6 `url_utils.py` — URL Pattern Matching & HTML Metadata

- [ ] `url_patterns.json` — URL regex patterns for arXiv, DOI, PubMed, PMC. Verify all patterns work and no false positives.
- [ ] `load_patterns()` — loads JSON once. Verify thread safety (module-level cache).
- [ ] `match_url()` — iterates patterns, returns first match. Order matters: more specific first.
- [ ] `extract_ids_from_html()` — scraping logic for meta tags, JSON-LD. Verify against real publisher pages.
- [ ] `extract_metadata_from_html()` — Open Graph, Twitter Card, JSON-LD, Dublin Core extraction. Tolerates missing fields.
- [ ] `fetch_page_metadata()` / `fetch_page_metadata_detailed()` — fetches URL, extracts metadata. No auth/cookie support for paywalled pages.
- [ ] `_fetch_with_captcha_check()` — checks response body for CAPTCHA indicators. Returns structured `FetchResult`.
- [ ] `lookup_from_url()` — dispatches to DOI/arXiv/PMID lookup based on matched pattern.

### 3.7 `config.py` — Configuration

- [ ] `DeepSeekConfig` — `api_key`, `source`, `model`. Verify `model` defaults to `"deepseek-v4-flash"`.
- [ ] `get_settings()` — resolves `data_dir` and `config_path`. Environment variables take priority.
- [ ] `find_config_file()` — priority: explicit env var > `./config.json` > `~/.config/paper-vault/config.json`.
- [ ] `load_deepseek_config()` — resolves API key: direct string first, then `api_key_command`.
- [ ] **`shell=True` risk**: line 89 uses `shlex.split(command)` with `subprocess.run`. `shell=False` is correct here (no `shell=True`). Verify.
- [ ] Error handling: returns `None` for missing config, raises `RuntimeError` for command failures.

### 3.8 `_version.py` — Dynamic Version

- [ ] `compute_version()` — git-based versioning. Falls back to `PAPER_VAULT_VERSION` env var for packaged builds.
- [ ] Module-level `__version__ = compute_version()` runs on import. Performance impact? Git calls on every import.
- [ ] Dirty detection via `git status --porcelain`. Fast enough? Consider caching.
- [ ] Edge case: no git repository (e.g., pip install from tarball). Returns `v0.0.0-dev`?

---

## 4. Python Backend: API Layer

### 4.1 `api.py` — FastAPI Application

**Application setup:**

- [ ] `lifespan` async context manager — replaces deprecated `on_event`. Verify startup/shutdown logic.
- [ ] CORS middleware — allowed origins, methods, headers. Overly permissive in development?
- [ ] `get_repo()` — dependency with `try/finally` cache. Review thread safety (dictionary mutation).
- [ ] Global `_repos` dict — not thread-safe if multiple servers run in same process. Lazy init pattern.

**Paper CRUD endpoints:**

- [ ] `list_papers()` — pagination via `limit`/`offset`, filtering via query params. Verify sort order consistency.
- [ ] `create_paper()` — validates input, resolves unique key, saves entry. **Known bug:** was passing nonexistent `paper_key` to AI handlers.
- [ ] `update_paper()` — reads `meta.bib`, updates fields, rewrites. Partial update or full replace?
- [ ] `get_paper()` — single paper fetch. Returns 404 if not found.

**Lookup endpoints:**

- [ ] `lookup_paper()` — accepts DOI/URL/PMID/arXiv ID, returns metadata. Complex branching logic.
- [ ] `extract_page_metadata()` — fetches URL and extracts metadata. Used for "add by URL".
- [ ] `_article_metadata_to_paper_dict()` — transforms internal metadata to API response format.

**File endpoints:**

- [ ] `upload_file()` — multipart file upload. Verify file size limits, filename sanitisation.
- [ ] `serve_file()` — serves file from `files/` directory. Path traversal prevention? Verify `_slugify` is sufficient.
- [ ] `download_file()` — triggers PDF download from external sources.
- [ ] `batch_download_pdfs()` — parallel download orchestration. Verify timeout and error isolation.

**Label endpoints:**

- [ ] `list_labels()`, `create_label()`, `rename_label()`, `update_label_color()`, `delete_label()` — all delegate to `repo.labels.*`.
- [ ] `set_paper_labels()` — bulk replace labels for a paper. Calls `db_index.upsert()` at the end.
- [ ] `add_paper_label()`, `remove_paper_label()` — single label operations.

**Star endpoints:**

- [ ] `set_star()` / `remove_star()` — update `meta.json` star field. Verify `db_index.upsert()` called.

**Trash endpoints:**

- [ ] `trash_paper()`, `restore_paper()`, `delete_paper_permanently()`, `empty_trash()` — delegate to `repo.trash.*`.
- [ ] `list_trashed_papers()` — returns paginated trashed records.
- [ ] `trash_stats()` — returns count of trashed papers.

**Notes & Annotations endpoints:**

- [ ] `get_notes()` / `save_notes()` — reads/writes `notes.md`.
- [ ] `get_annotations()` / `save_annotations()` / `delete_annotations()` — JSON file in paper directory.

**AI endpoints:**

- [ ] `ai_translate()` / `ai_translate_batch()` / `ai_summarize()` / `ai_chat()` — wrap `ai.py` functions.
- [ ] `TranslateRequest` / `SummarizeRequest` / `ChatRequest` — Pydantic models. Verify validation.
- [ ] `ai_config()` — returns whether AI is configured (without leaking key).

**Inbox endpoints:**

- [ ] `list_inbox_rules()` / `create_inbox_rule()` / `delete_inbox_rule()` — CRUD for inbox rules.
- [ ] `list_inbox_entries()` / `get_inbox_entry()` / `mark_inbox_entry_read()` / `restore_inbox_entry()` — entry management.
- [ ] `add_inbox_entry_to_library()` — complex flow: create paper, attach metadata, handle duplicates.
- [ ] `inbox_fetch()` / `inbox_fetch_cancel()` / `inbox_fetch_progress()` / `inbox_fetch_cleanup()` — scan orchestration.
- [ ] `inbox_translate_title()` / `inbox_translate_abstract()` — inline translation for inbox entries.

**Config endpoints:**

- [ ] `get_config()` — returns app configuration (Pubmed data dir, etc.). Verify no secrets leaked.
- [ ] `set_pubmed_data_dir()` — updates config.

**Index endpoints:**

- [ ] `start_reindex()` / `reindex_progress()` — rebuild orchestration. Verify progress tracking thread-safe.

**Data transformation:**

- [ ] `to_api_dict()` — transforms `PaperRecord` to API response. Verify all fields mapped correctly, including `files`, `labels`, `star`, `translated_title`, `translated_abstract`.
- [ ] `_trashed_record_to_dict()` — similar to `to_api_dict` but for trashed records. Duplication risk.

**Serializers:**

- [ ] `BatchDownloadRequest` — Pydantic model with `keys: list[str]`.
- [ ] `CreateInboxRuleRequest` — Pydantic model with type/value/label_name/memo.

### 4.2 Global State & Deprecation Concerns

- [ ] Global `_repos` dict — singleton antipattern. Multiple data roots not supported.
- [ ] Deprecated `on_event` replaced with `lifespan`. Verify no remaining `on_event` usage.
- [ ] Hardcoded `"deepseek-v4-flash"` model name in `ai.py` line 11 — configurable via `config.json` but default is hardcoded twice.

---

## 5. Python Backend: Inbox System

### 5.1 `inbox_store.py` — InboxStore

- [ ] SQLite schema — entries table with all columns. Verify indexes on frequently queried columns (pmid, is_read, created_at).
- [ ] `_migrate_from_json_if_needed()` — one-time migration from legacy JSON format. Verify backward compatibility.
- [ ] `upsert_entry()` — insert or update based on PMID. Verify upsert logic handles conflicts correctly.
- [ ] `bulk_import_entries()` — transaction-wrapped bulk insert. Verify performance with thousands of entries.
- [ ] `update_translation()` — stores translated title/abstract. Verify partial update (only one field changed).
- [ ] `list_entries()` — pagination, filtering by read/added status. Verify sort order.
- [ ] `get_read_counts()` — daily aggregation. Verify timezone handling.
- [ ] Rule CRUD — `list_rules()`, `create_rule()`, `delete_rule()`, `update_rule()`. Verify rule types and validation.
- [ ] Scan tracking — `upsert_scan_record()`, `get_scan_record()`. Verify it tracks what was scanned and when.

### 5.2 `inbox_scanner.py` — InboxScanner

- [ ] `collect_xml_sources()` — discovers PubMed XML files from configured data directory. Supports `.xml.gz` and `.xml`.
- [ ] `PaperInfo` — parses PubMed XML elements: title, journal, authors, affiliations, abstract, keywords, DOI, PMID, PMCID.
- [ ] `InboxScanner.scan_file()` — processes a single XML file, matches rules, yields entries. Verify memory usage for large files.
- [ ] `InboxScanner.scan_all()` — orchestration: collect sources, scan files, report progress.
- [ ] Rule matching: `_match_cite()`, `_match_keyword()`, `_match_author()`, `_match_affiliation()`, `_match_journal()`.
- [ ] `cancel()` / `is_cancelled()` — cooperative cancellation. Verify long-running scans check cancellation flag.
- [ ] PubMed XML parsing — namespace-aware? PubMed XML schema changes could break parsing.

---

## 6. Python Backend: AI Module

### 6.1 `ai.py` — DeepSeek API Integration

- [ ] `_call_deepseek()` — constructs HTTP request, handles errors. No streaming support; synchronous HTTP call.
- [ ] `DEFAULT_MODEL = "deepseek-v4-flash"` — duplicated constant. Also in `config.py` default. Risk of drift.
- [ ] No retry logic — single attempt, timeout 120s. Transient errors fail immediately.
- [ ] `translate_title_abstract()` — requests JSON response. Fallback to raw text if JSON parsing fails.
- [ ] `summarize_paper()` — structured output format. No validation that response matches format.
- [ ] `chat_about_paper()` — maintains conversation history. No token limit management for long histories.
- [ ] API key exposure — `_get_config()` raises RuntimeError with instructions. Error messages not sent to client (processed in API layer).
- [ ] `check_config()` — returns configuration status without leaking the actual key.

---

## 7. Python Backend: CLI

### 7.1 `cli.py` — Typer Application

- [ ] `get_repo()` — initializes `PaperRepository`. Verifies `root` directory exists.
- [ ] `init()` — calls `repo.init_layout()`. Creates directories.
- [ ] `add()` — adds/updates a paper from CLI arguments. Verify all field handling.
- [ ] `list_papers()` — tabular output. Verify pagination or truncation for large libraries.
- [ ] `show()` — displays paper details. Verify all fields shown.
- [ ] `search()` — free-text search via CLI.
- [ ] `attach()` — attaches file to paper.
- [ ] `import_bib()` / `import_zotero()` / `export_bib()` — import/export workflows.
- [ ] `import_zotero()` — Zotero CSV/BetterBibTeX import. Complex logic with PDF file copying.
- [ ] `server()` — starts the FastAPI server via `uvicorn.run()`. Development convenience, not for production.
- [ ] `backup()` / `restore()` — tar-based backup system. Verify backup integrity checks.
- [ ] `reindex()` — triggers DB index rebuild with progress callback.
- [ ] Label subcommands: `list_labels`, `create`, `rename`, `delete`, `label_add`, `remove`, `keys`.
- [ ] `main()` — Typer app entry point. Verify all subcommands registered.

---

## 8. Frontend: Core & State

### 8.1 `types.ts` — Type Definitions

- [ ] `Paper` interface — matches `to_api_dict()` output? Verify every field has a corresponding backend field.
- [ ] `FileInfo` — `name`, `size`, `display_name`, `sort_order`, `description`.
- [ ] `Annotation` / `AnnotationStore` — highlight and free annotation types. Verify `formatVersion` is used.
- [ ] `LabelInfo` — matches backend `LabelInfo`.
- [ ] `InboxRule` / `InboxEntry` — match inbox API responses.
- [ ] `Stats` — `total`, `by_type`, `by_year`, `starred`, `unlabeled`.

### 8.2 `api.ts` — API Client

- [ ] `BASE` — defaults to `electronAPI.apiUrl` or `/api`. Verify for both Electron and web Docker modes.
- [ ] Every function maps to a backend endpoint. Verify method, URL, headers, body match FastAPI routes.
- [ ] Error handling — most functions return `.json()` without checking HTTP status. Non-2xx responses could throw unhelpful errors.
- [ ] `fetchPapers()` — complex URL construction with optional parameters. Missing parameter = omitted from query string.
- [ ] `fileUrl()` — constructs URL for file serving. Verify no double-encoding.
- [ ] `fetchAnnotations()` — transforms response (adds `formatVersion`). Why is this not done server-side?
- [ ] Caching: `_configCache` — module-level mutable cache. No invalidation mechanism.
- [ ] `translatePapersBatch()` — sends multiple papers in a single request. Response format is a dict keyed by paper key.

### 8.3 `urlState.ts` — URL Hash Routing

- [ ] `parseHash()` — maps URL hash to app state. Supports views: `library`, `trash`, `calendar`, `inbox`.
- [ ] `buildHash()` — inverse mapping. Verify round-trip stability.
- [ ] Edge cases: unknown hash segments, missing parameters, special characters in label names.
- [ ] No 404 handling for unknown routes — silently defaults to library view.

### 8.4 `labelColors.ts` — Label Color Assignment

- [ ] `hashString()` — naive hash for deterministic color assignment. Collisions expected and acceptable.
- [ ] `labelColorClass()` — priority: persisted color > hash-based assignment.
- [ ] `colorIndex()` — used for color picker in label manager.

### 8.5 `starColors.ts` — Star Color Definitions

- [ ] 6-color cycle: yellow > orange > red > purple > blue > green.
- [ ] `nextStarColor()` — cycles through colors. `getStarDef()` / `starChar()` helpers.
- [ ] Color values hardcoded as hex. Verify sufficient contrast in both light and dark themes.

### 8.6 `App.tsx` — Main Application Component

- [ ] State management: ~60 `useState` hooks. Consider splitting into custom hooks or context for maintainability.
- [ ] URL hash synchronization — `useEffect` syncs state to URL hash. Verify no loops or flickering.
- [ ] `goToPage()` — pagination logic with page, offset, limit calculations. Verify boundary conditions.
- [ ] `loadPapers()` / `loadAllPapers()` / `loadTrash()` — data fetching. Error handling for network failures?
- [ ] `handleBatchTranslate()` — chunked batch translation with progress. Verify error recovery.
- [ ] `handleBatchDownload()` — batch PDF download orchestration.
- [ ] `startReindexPolling()` — polling for reindex progress. Cleanup on unmount.
- [ ] Keyboard shortcuts — `handleKeyDown()` with Ctrl+1..9 for tabs. Verify no conflicts with browser defaults.
- [ ] Theme management — `loadTheme()`, `applyTheme()` with light/dark/system preference.
- [ ] Resizable sidebar — localStorage persisted width. Verify min/max constraints.
- [ ] Tab management — localStorage persisted open tabs with drag-to-reorder.
- [ ] Component is extremely large (~2400 lines). Consider splitting into smaller modules.

---

## 9. Frontend: Components

### 9.1 `Sidebar.tsx`

- [ ] Tree view for labels with hierarchical structure (`/`-separated paths).
- [ ] `buildTree()` — constructs tree from flat label list. Verify count accumulation includes sub-labels.
- [ ] Context menu for label operations (rename, delete, change color).
- [ ] Inline label creation input.
- [ ] Navigation: library, trash, calendar, inbox with counts.
- [ ] Version display, reindex button, gear menu.

### 9.2 `PaperList.tsx`

- [ ] Table view with sortable columns, checkboxes for batch operations.
- [ ] Pagination with page size selector.
- [ ] Inline translation status indicators for inbox entries.
- [ ] Star toggle, PDF indicator, notes indicator.
- [ ] Label badges with color dots.
- [ ] Bulk actions bar (trash, star, translate, download).

### 9.3 `PaperDetail.tsx`

- [ ] Tabbed layout: PDF viewer, files, notes, AI, info, BibTeX.
- [ ] PDF viewer integration with annotations.
- [ ] File list with upload/download/reorder/delete.
- [ ] Notes editor with Markdown preview.
- [ ] AI panel for translation, summarization, chat.
- [ ] Star and label management.
- [ ] Resizable preview panel (bottom or right).

### 9.4 `PdfViewer.tsx`

- [ ] `react-pdf` integration with page navigation, zoom, rotation.
- [ ] Annotation layer: text highlights and free annotations overlaid on PDF.
- [ ] Annotation persistence via API.
- [ ] Toolbar with page input, zoom controls, annotation toggle.

### 9.5 `Inbox.tsx`

- [ ] Table of inbox entries from PubMed scanning.
- [ ] Filters: read/unread, added to library, date range.
- [ ] Per-entry actions: mark read, add to library, translate.
- [ ] Fetch dialog for triggering new scans.
- [ ] Rules editor.

### 9.6 `CalendarView.tsx`

- [ ] Month grid calendar showing paper counts by day.
- [ ] Color-coded cells (low/medium/high activity).
- [ ] Year navigation, total count.

### 9.7 `AddPaperDialog.tsx`

- [ ] Multi-step: enter URL/DOI/PMID > lookup > confirm metadata > create.
- [ ] Various input modes: DOI, URL, arXiv, PMID, manual.
- [ ] Browser verification dialog for CAPTCHA-protected pages.

### 9.8 `BatchDownloadDialog.tsx`

- [ ] Progress bar with per-paper status.
- [ ] Summary: OK / auth-required / error counts.
- [ ] Expandable paper list with status details.

### 9.9 `LabelManagerDialog.tsx` / `LabelSearchDialog.tsx`

- [ ] CRUD for labels with color picker.
- [ ] Hierarchical label browser with search.
- [ ] Batch label assignment.

### 9.10 `AiPanel.tsx`

- [ ] Translation panel (title + abstract).
- [ ] Summarization with structured output.
- [ ] Chat interface with conversation history.
- [ ] Loading states and error display.

### 9.11 Supporting Components

- [ ] `Tabs.tsx` — reusable tab container with close, drag-to-reorder.
- [ ] `SearchBar.tsx` — debounced search input.
- [ ] `ThemeToggle.tsx` — light/dark/system toggle.
- [ ] `ResizableHandle.tsx` — drag handle for resizable panels.
- [ ] `TextViewer.tsx` — text file viewer with syntax highlighting.
- [ ] `RulesEditor.tsx` — inbox rules CRUD.
- [ ] `RebuildIndexDialog.tsx` — reindex progress dialog.
- [ ] `AboutDialog.tsx` — app info dialog.

### 9.12 Styling (`App.css`)

- [ ] CSS custom properties for theming (light/dark).
- [ ] Consistent color palette across components.
- [ ] Responsive layout? Verify behavior at different window sizes.
- [ ] z-index stacking: verify overlays, popups, context menus layer correctly.
- [ ] No hardcoded colors outside of theme variables.

---

## 10. Electron Desktop App

### 10.1 `electron/main.ts` — Main Process

- [ ] `findProjectRoot()` — walks up to find `package.json` or `frontend/`. Verify in packaged builds.
- [ ] `resolvePythonCmd()` — discovers Python: checks `.venv/bin/python` then system `uv run`.
- [ ] `startPythonBackend()` — spawns `uvicorn` as subprocess. Parses stdout for "Uvicorn running on" to confirm startup.
- [ ] `startVite()` — spawns Vite dev server. Reads stdout for "Local:" URL. Used only in dev mode.
- [ ] `findFreePort()` — binds to port 0 to find available port. Race condition: port could be taken between discovery and use.
- [ ] `createWindow()` — `BrowserWindow` configuration. CSP headers set via `session.webRequest.onHeadersReceived`.
- [ ] CSP policy — `default-src 'self'`, restricts script, style, connect sources. Verify it doesn't break PDF.js worker loading.
- [ ] Window state persistence — saves/restores position, size, maximized state to JSON file.
- [ ] IPC handlers — `show-item-in-folder`, `open-file`, `open-file-dialog`, `open-folder-dialog`, `quit-app`, `save-ui-state`, `load-ui-state`.
- [ ] `cleanup()` — kills Python and Vite processes on quit. Verify `SIGTERM` vs `SIGKILL`.
- [ ] `resolveAppIcon()` — searches for icon in multiple locations.
- [ ] Error handling: what happens if Python backend fails to start? Window still shown with error state?

### 10.2 `electron/preload.js` — Preload Script

- [ ] `contextBridge.exposeInMainWorld("electronAPI", ...)` — exposes limited API to renderer.
- [ ] `apiUrl` — resolves from `--api-port` argument for production, falls back to `/api` for dev (Vite proxy).
- [ ] IPC invocation methods are typed? No, plain JS. Risk of runtime errors.
- [ ] No Node.js or Electron APIs exposed to renderer directly (context isolation enabled).

### 10.3 `electron/dev.js` — Development Entry

- [ ] Uses `tsx` to run `main.ts` directly. Quick iteration in development.

### 10.4 `electron/electron-builder.js` / `scripts/sync-version.js`

- [ ] Version synchronization: `sync-version.js` reads version from `python _version.py` or git tag.
- [ ] Electron-builder config: target platforms, file inclusions, icon path.

---

## 11. Docker & Deployment

### 11.1 `Dockerfile` (Backend)

- [ ] Multi-stage: `uv` binary from external image. Pins to `ghcr.io/astral-sh/uv:latest` — consider pinning to a specific tag.
- [ ] `RUN uv sync --no-dev --extra server --frozen` — installs production dependencies only.
- [ ] COPY order: `pyproject.toml` and `uv.lock` first for layer caching, then `src/`.
- [ ] `chmod -R a+rX` — ensures readable files for the runtime user.

### 11.2 `frontend/Dockerfile` (Production Nginx)

- [ ] Build stage: `node:20-alpine`, `npm ci && npm run build`.
- [ ] Serve stage: `nginx:alpine`, copies built assets.
- [ ] `nginx.conf` — reverse proxy `/api` to backend. Verify proxy timeouts and buffer settings.

### 11.3 `docker-compose.yml` (Development)

- [ ] Backend mounts `./src:/app/src` for hot reload. `command` uses `--reload`.
- [ ] Frontend uses `Dockerfile.dev` with Vite dev server.
- [ ] User mapping via `MY_UID`/`MY_GID` — prevents permission issues with bind mounts.
- [ ] Data directory mapping: `DATA_DIR` env var. Config file: `CONFIG_FILE`.
- [ ] Dependency order: `frontend depends_on backend`. Vite proxy to `http://backend:8000`.

### 11.4 `scripts/`

- [ ] `backup.sh` / `install-icon.sh` — utility scripts. Verify they work on target OS.
- [ ] `import-zotero.py` / `import_paper_tracker.py` — one-time migration scripts.
- [ ] `merge-duplicate-labels.py` — data maintenance script.
- [ ] `generate-icon.py` / `explore-zotero.py` — development utilities.

---

## 12. Testing

### 12.1 Test Infrastructure

- [ ] `tests/` contains 18 test files. All should pass before review: `uv run pytest`.
- [ ] `conftest.py` — any shared fixtures? If not, consider adding `tmp_path` fixtures for repository tests.
- [ ] Test naming convention: `test_<module>.py` matches source module names.

### 12.2 Coverage by Module

- [ ] `test_api.py` — tests for `BatchDownloadRequest`. Uses `@patch` for mocking.
- [ ] `test_api_serializers.py` — tests for `to_api_dict` and `_trashed_record_to_dict`.
- [ ] `test_ai.py` — tests for AI module (likely mocked HTTP).
- [ ] `test_bibtex.py` — tests for BibTeX parsing/formatting.
- [ ] `test_cli.py` — CLI integration tests.
- [ ] `test_config.py` — configuration loading tests.
- [ ] `test_db_index.py` — SQLite index tests.
- [ ] `test_doi.py` — deprecated DOI module tests.
- [ ] `test_downloader.py` — PDF downloader tests.
- [ ] `test_file_manager.py` — FileManager tests.
- [ ] `test_label_manager.py` — LabelManager tests.
- [ ] `test_lookup.py` — metadata lookup tests.
- [ ] `test_pdf_util.py` — PDF utility tests.
- [ ] `test_repository.py` — PaperRepository tests.
- [ ] `test_search_service.py` — SearchService tests.
- [ ] `test_star_state.py` — star state tests.
- [ ] `test_trash_manager.py` — TrashManager tests.
- [ ] `test_url_utils.py` — URL utils tests.

### 12.3 Quality Checklist

- [ ] Each test file has a `class Test*` grouping with descriptive method names.
- [ ] No test depends on network access — all network calls are mocked.
- [ ] No test depends on real filesystem state — uses `tmp_path` or `MagicMock`.
- [ ] Tests are deterministic — no reliance on random ports, external state, or timing.
- [ ] Coverage gaps: identify untested modules or untested codepaths (see Section 13.7).
- [ ] Edge cases: empty lists, missing files, corrupt data, concurrent access.

---

## 13. Cross-Cutting Concerns

### 13.1 Security

- [ ] Path traversal — all file serving endpoints use `Path` operations. Verify `_slugify()` prevents `../` attacks.
- [ ] API key storage — `load_deepseek_config()` reads key from `config.json` or runs command. File permissions on `config.json`?
- [ ] CSP headers in Electron — restricts script sources, inline scripts.
- [ ] SQL injection — `PaperDbIndex` uses parameterized queries? Verify FTS5 query injection.
- [ ] HTML escaping — user-provided text (paper titles, abstracts) rendered via `marked.parse()`. Verify XSS prevention.
- [ ] `shlex.split()` in `config.py` — no `shell=True`. Safe from shell injection.

### 13.2 Error Handling

- [ ] API endpoints — consistent error response format? Verify status codes: 200, 201, 400, 404, 500.
- [ ] Silent failures: `_load_meta()` returns `{}` on parse error, `extract_text_from_pdf()` returns `""`.
- [ ] Bare `except` clauses: search codebase for `except:` and `except Exception:` without specific handling.
- [ ] Network error propagation — `urllib.error.HTTPError` and `URLError` are caught, re-raised as `RuntimeError`.
- [ ] Frontend error handling — most API calls do not check `response.ok` before `.json()`.

### 13.3 Logging

- [ ] `logging.getLogger(__name__)` used in `downloader.py`, `doi.py`, `http_client.py`.
- [ ] Other modules print to stdout/stderr or raise exceptions without logging.
- [ ] No structured logging — all plain text.
- [ ] No log levels used beyond `info`, `warning`.
- [ ] FastAPI access logs — handled by uvicorn.

### 13.4 Performance

- [ ] `iter_records()` — loads all papers sequentially. For 1000+ papers, this is O(n) disk I/O.
- [ ] `search_filesystem()` — text matching via `in` operator. Indexed search via `PaperDbIndex` is the fast path.
- [ ] SQLite FTS5 — verify indexes are created on queried columns.
- [ ] Lazy imports — `pypdf` imported inside `extract_text_from_pdf()`. Acceptable for optional dependency.
- [ ] Frontend bundle size — `pdfjs-dist` is large (~15MB). Verify service worker or lazy loading.
- [ ] No caching headers on API responses — every request refetches data.

### 13.5 Concurrency

- [ ] `PaperRepository` is not thread-safe. Two concurrent `save_meta()` calls could corrupt data.
- [ ] FastAPI runs in async mode. Verify `get_repo()` dependency is safe (using `threading.Lock`).
- [ ] `RebuildProgress` — lock-protected state.
- [ ] `LabelManager.list_labels()` — launches daemon thread for rebuild. Review for thread safety.
- [ ] SQLite connection — `check_same_thread=False` enables sharing across threads.

### 13.6 Maintainability

- [ ] `api.py` is ~1600 lines. Consider splitting into routers: `papers.py`, `labels.py`, `inbox.py`, `ai.py`, `config.py`.
- [ ] `App.tsx` is ~2400 lines. Consider splitting: `usePaperState`, `useTabState`, `useFilterState` custom hooks.
- [ ] `to_api_dict()` and `_trashed_record_to_dict()` share significant logic — could be unified.
- [ ] Dead code: `doi.py` is deprecated, `lb_manager.py` (if exists) not referenced.
- [ ] Magic strings: `"deepseek-v4-flash"` duplicated in `ai.py` and `config.py`.
- [ ] Duplicate HTTP logic: `doi.py`, `downloader.py`, `lookup.py` all implement their own HTTP calls instead of using `http_client.py`.

### 13.7 Test Coverage Gaps (Identified)

| Module | Potential Gaps |
|--------|---------------|
| `repository.py` | `import_bib_file()` error handling, `_resolve_unique_key()` edge cases |
| `file_manager.py` | `reorder_files()` with missing metadata, `attach_file()` cross-device |
| `trash_manager.py` | `restore_paper()` with bib key mismatch |
| `label_manager.py` | `rename_label()` with sub-labels, `delete_label()` index sync |
| `lookup.py` | arXiv OAI-PMH XML parsing edge cases, PMID lookup with missing fields |
| `downloader.py` | All download sources covered? Retry logic? |
| `http_client.py` | Retry exhaustion, `Retry-After` header parsing |
| `url_utils.py` | HTML metadata extraction from various publisher sites |
| `inbox_scanner.py` | PubMed XML namespace variations, malformed XML |
| `inbox_store.py` | Migration from JSON, concurrent writes, connection pooling |
| `ai.py` | All three operations (translate, summarize, chat) with error injection |
| `api.py` | All endpoints with permission/authorization edge cases |
| `cli.py` | All subcommands, `import_zotero()` with real CSV format |
| `config.py` | `load_deepseek_config()` with command errors, timeout |

---

## How to Use This Checklist

1. **Per-module review**: Go through each section in order. Check off items as you verify them.
2. **Focus on P0 issues first**: Look for data loss, security vulnerabilities, and silent failures.
3. **Read the code, not the docs**: Use this checklist as a guide, but always verify against the actual code.
4. **Run the tests**: Before and after each section, run relevant tests: `uv run pytest tests/test_<module>.py -v`.
5. **Take notes**: For each issue found, record the file, line number, severity (P0/P1/P2), and a brief description.
6. **File issues**: After review, file issues or create fix commits for each problem found.

### Severity Levels

| Level | Definition | Example |
|-------|-----------|---------|
| **P0** | Data loss or corruption, security vulnerability | Index not cleaned on permanent delete |
| **P1** | Incorrect behavior, broken feature, major UX issue | Paper not found after restore |
| **P2** | Code quality, maintainability, minor edge case | Unused imports, bare except clauses |
| **P3** | Cosmetic, documentation, nice-to-have | Missing docstring, inconsistent naming |

---

## Quick Reference: Key Metrics

| Metric | Value |
|--------|-------|
| Python source files | 22 modules in `src/paper_vault/` |
| Python lines of code | ~5000+ (estimated) |
| Frontend TypeScript files | 10 source + 25 components |
| Frontend lines of code | ~4000+ (estimated) |
| CSS lines | ~4500 |
| Test files | 18 |
| Test count | 146 (as of last report) |
| Electron main process | ~570 lines |
| Docker files | 3 (`Dockerfile`, `frontend/Dockerfile`, `docker-compose.yml`) |
