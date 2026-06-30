# Code Review Report: Paper Vault (2026 Q2)

> **Date**: 2026-06-30
> **Scope**: Full project — backend, frontend, Electron, tests, config
> **Tests**: 428 backend (pytest), 291 frontend (vitest), 10 E2E (Playwright) — all passing

---

## Table of Contents

1. [Overall Architecture Assessment](#1-overall-architecture-assessment)
2. [Data Protection & Safety](#2-data-protection--safety)
3. [Module-by-Module Review](#3-module-by-module-review)
4. [Code Duplication](#4-code-duplication)
5. [Error Handling](#5-error-handling)
6. [Test Coverage Assessment](#6-test-coverage-assessment)
7. [Prioritized Action Items](#7-prioritized-action-items)

---

## 1. Overall Architecture Assessment

### Strengths

- **Clean separation**: Repository pattern with dedicated managers (LabelManager, FileManager, TrashManager, ProjectManager, SearchService) is well-executed. Each manager owns its I/O and can be tested independently (confirmed by test isolation with `MagicMock`).
- **Dual-path search**: The SQLite FTS5 index as a fast path, with filesystem fallback when the index is unavailable, is a sound design. `SearchService` cleanly separates the two paths.
- **File-based data model**: Using plain `.bib` files as the authoritative source ensures portability and avoids vendor lock-in. The SQLite index is a cache that can be rebuilt from the filesystem at any time.
- **Delegate pattern**: `PaperRepository` delegates label, file, trash, and project operations to their respective managers. The delegation layer is thin and consistent.
- **Backward compatibility**: The `load()` method in `repository.py` handles legacy data migrations (backfilling `added_at` from bib mtime, migrating "starred" label to star field). This is well-implemented.

### Concerns

- **Large API module**: `api.py` is ~1800 lines with deeply nested branching logic (notably `lookup_paper()` at ~350 lines and `add_inbox_entry_to_library()` at ~70 lines). This makes the API hard to follow and test. Extraction of lookup logic and inbox-to-library conversion into separate service modules would improve clarity.
- **Circular dependency pattern**: `PaperRepository.__init__` passes `self` to all managers (e.g., `LabelManager(self)`, `FileManager(self)`). While this is a common pattern for method delegation, it creates tight coupling — managers cannot be used without a full `PaperRepository` instance.
- **`doi.py` deprecated module**: Still present in the codebase with duplicated logic from both `lookup.py` and `downloader.py`. Should be removed once all callers are migrated.

---

## 2. Data Protection & Safety

### Current protections

| Feature | Status |
|---------|--------|
| Trash system (two-phase delete) | Implemented — papers move to `trash/` before permanent deletion |
| Auto-backup before CLI import | Implemented in `cli.py` `_auto_backup()` |
| MD5 duplicate detection on file upload | Implemented via `FileConflictError` |
| Unique key resolution (letter suffixes) | Implemented via `_resolve_unique_key()` |
| `_save_meta()` returns `False` on permission error | Implemented, but **callers mostly ignore the return value** |

### Gaps identified

1. **No auto-backup on API-level destructive operations**: The CLI has `_auto_backup()` before import, but the API endpoints (`trash_paper`, `delete_paper_permanently`, `empty_trash`, `delete_label`) have no backup safeguard. A bug in API code could cause data loss without a pre-operation snapshot.

2. **Permanent delete bypasses Trash lifecycle**: `delete_paper_permanently()` and `empty_trash()` are destructive with no recovery path. The API does not require confirmation (it's assumed the frontend handles this). If an API call is made incorrectly (scripting, direct curl), data is lost.

3. **Index inconsistency after permanent delete**:
   - `TrashManager.delete_paper_permanently()` calls `shutil.rmtree()` but does **not** call `db_index.delete()`. The paper remains in the SQLite index.
   - `TrashManager.empty_trash()` has the same issue.
   - **Impact**: Search results may include deleted papers until the next full rebuild. This is a correctness bug.

4. **Concurrent write safety**: `labels.json`, `projects.json`, and per-paper `files.json` are read and written without file-level locking. Two concurrent API requests modifying the same data could lose one writer's changes. This is mitigated in practice by the single-user nature of the app, but could be a problem with the CLI+API running simultaneously.

5. **`_save_meta()` return value ignored**: `repository.py` `save_entry()` calls `_save_meta()` but ignores the return value. If meta save fails (disk full, permissions), the bib is saved but meta is lost — the paper loads with `added_at = None` and falls back to mtime.

6. **Chmod 0o666 on meta files**: `_save_meta()` and `_save_files_meta()` set `chmod(0o666)`, making files world-writable. This is intentional for Docker/Electron coexistence but is a security concern if the host system is multi-user.

### Recommended principles for AGENTS.md

See the updated `AGENTS.md` for new data-safety rules.

---

## 3. Module-by-Module Review

### 3.1 `models.py` — Data Classes

**Verdict**: Solid. All dataclasses use `slots=True` for memory efficiency. No issues.

| Item | Status | Notes |
|------|--------|-------|
| `PaperRecord` fields | OK | All fields present, `deleted_at` only set in trash context |
| `LabelInfo.count_with_sub` | OK | Computed in `list_labels()`, not persisted |
| `slots=True` | OK | No dynamic attribute access observed |

### 3.2 `repository.py` — PaperRepository

**Verdict**: Good. Clean delegation pattern. Minor concerns noted below.

| Item | Status | Notes |
|------|--------|-------|
| `save_entry()` ignores `_save_meta()` return | **Gap** | See data protection gap #5 |
| `iter_records()` N+1 pattern | Acceptable | Filesystem path only; index path is used in production |
| `import_bib_file()` bare `except Exception` | **Gap** | See error handling section |
| `export_bib_file()` edge case | OK | Handles empty result set correctly |
| `search()` delegation | OK | Thin wrapper over `SearchService` |
| Backward compat in `load()` | Good | Backfills `added_at`, migrates "starred" label |

### 3.3 `db_index.py` — PaperDbIndex

**Verdict**: Complex but well-structured. The rebuild progress tracking is properly thread-safe. The connection management with `_needs_reconnect` avoids the common mistake of closing connections other threads may be using.

| Item | Status | Notes |
|------|--------|-------|
| Connection management | Good | `check_same_thread=False`, WAL mode, `busy_timeout=5000` |
| `_needs_reconnect` pattern | Good | Never closes connections other threads hold |
| FTS5 query sanitization | Good | `_sanitize_fts_query()` handles special characters |
| `rebuild()` batch processing | Good | Iterates keys, commits in batches, reports progress |
| `upsert()` / `delete()` | Good | Proper FTS content sync |
| `_load_for_index()` regex parsing | OK | Uses regex instead of full BibTeX parser for speed. `_FIELD_RE` may fail on multi-line field values (e.g., abstract with braces). This is acceptable since the index is a cache. |
| File size | Large (1042 lines) | Could extract schema and rebuild progress into separate modules |

### 3.4 `file_manager.py` — FileManager

**Verdict**: Good. MD5 dedup and filename collision handling are well-implemented.

| Item | Status | Notes |
|------|--------|-------|
| MD5 duplicate detection | Good | Checks both metadata and disk for untracked files |
| Filename collision renaming | Good | Uses `(N)` suffix pattern |
| `_sorted_files()` legacy migration | Good | Assigns sort_order=0 to entries without one |
| `attach_file()` error handling | OK | Raises `FileNotFoundError` for missing source/paper |
| `reorder_files()` | Good | Handles unknown names gracefully, appends them |
| Atomicity | **Gap** | File write → meta save → index sync — if meta save fails, file exists but is untracked |

### 3.5 `label_manager.py` — LabelManager

**Verdict**: Good. Label CRUD is well-tested. One threading concern.

| Item | Status | Notes |
|------|--------|-------|
| `normalise_labels()` | Good | Strips whitespace, deduplicates, excludes "starred" |
| Thread spawn in `list_labels()` | **Gap** | Daemon thread for rebuild — if called multiple times before rebuild completes, multiple rebuilds pile up. No cancellation or join. |
| `delete_label()` index sync | Good | Syncs affected papers after delete (code-review checklist claim of "does NOT sync" is outdated — line 306-311 does sync) |
| `rename_label()` | Good | Handles sub-labels, color migration, paper-label updates |
| Case-insensitive duplicate check | OK | Uses `.lower()` — no Unicode normalization (NFD/NFC), which could miss visually identical names |

### 3.6 `trash_manager.py` — TrashManager

**Verdict**: Good core logic. Index sync gap for permanent delete.

| Item | Status | Notes |
|------|--------|-------|
| `trash_paper()` | Good | Moves to trash, sets `deleted_at`, calls `db_index.delete()` |
| `restore_paper()` | Good | Back to papers, updates bib key if renamed, calls `db_index.upsert()` |
| `delete_paper_permanently()` | **Bug** | Does not call `db_index.delete()` — stale index entry |
| `empty_trash()` | **Bug** | Same: no `db_index.delete()` calls |
| `_resolve_trash_key_by_bib_key()` | OK | O(n) scan — acceptable for modest trash sizes |

### 3.7 `search_service.py` — SearchService

**Verdict**: OK as a fallback. Performance concerns are mitigated by the index being the primary path.

| Item | Status | Notes |
|------|--------|-------|
| `search_filesystem()` | OK | O(n) per call — only used when index is unavailable |
| `search_by_star()` / `search_recent_*()` | OK | O(n) — acceptable for fallback path |
| `search_preset()` | Good | Clean dispatch pattern |
| "unlabeled" preset | Good | Correctly handles papers with empty label lists |

### 3.8 `bibtex.py` — BibTeX Parser

**Verdict**: Solid hand-written parser. Could be replaced by a library but the current implementation is adequate and well-tested.

| Item | Status | Notes |
|------|--------|-------|
| Brace-depth parser | Good | Handles nested braces, quoted strings |
| `_clean_value()` | OK | Strips outer braces/quotes — doesn't handle escaped braces inside values |
| `build_entry_text()` | Good | Orders preferred fields first |
| `parse_entries()` fail-fast | Acceptable | One bad entry fails entire parse — OK for individual files (one entry per file) |

### 3.9 `api.py` — FastAPI Application

**Verdict**: Functional but the largest single module (~1800 lines). Needs decomposition.

| Item | Status | Notes |
|------|--------|-------|
| `lookup_paper()` complexity | **Gap** | ~350 lines with deeply nested try/except blocks. Hard to follow the fallback chain. Should be extracted to a service module. |
| `add_inbox_entry_to_library()` | **Gap** | ~70 lines with BibTeX key generation, field mapping, and translation carry-over. Duplicates key-generation logic from `lookup_paper()`. |
| `list_papers()` | OK | Good dual-path (index vs filesystem) handling |
| CORS `allow_origins=["*"]` | Acceptable | Local app, not exposed to internet |
| `get_repo()` thread safety | Good | Uses `_repo_lock` |
| Rebuild thread management | OK | Single thread, daemon=True, but no graceful shutdown |

### 3.10 `ai.py` — DeepSeek API Integration

**Verdict**: Clean and well-structured.

| Item | Status | Notes |
|------|--------|-------|
| API key resolution | Good | `config.py` handles direct + command-based keys |
| `_extract_json()` | Good | Handles markdown code fences from LLM responses |
| `batch_translate()` | Good | Skips already-translated papers, error isolation |
| Error handling | Good | Raises `RuntimeError` with API error details |

### 3.11 Frontend — `App.tsx`

**Verdict**: Large component (~1000 lines) but utility extraction has been done. The remaining size is inherent to the main application shell.

| Item | Status | Notes |
|------|--------|-------|
| `api.ts` | Good | Complete API client, all endpoints covered |
| Utility extraction | Good | `urlState.ts`, `labelColors.ts`, `starColors.ts`, `appUtils.ts`, `paperListUtils.ts`, `inboxUtils.ts`, `listNav.ts` |
| Component tests | Good | Dialogs and smaller components well-tested |
| TypeScript strictness | OK | `tsconfig.json` has `strict: true` |

### 3.12 Electron — `main.ts`

**Verdict**: Functional. Handles Python discovery, port allocation, window state persistence.

| Item | Status | Notes |
|------|--------|-------|
| Python discovery | Good | Checks `.venv`, `python3`, falls back |
| Port allocation | Good | `findFreePort()` avoids conflicts |
| CSP configuration | Good | Restrictive CSP with API and Vite exceptions |
| `preload.js` | Good | Uses `contextBridge` with `contextIsolation: true` |
| File size | Large (570 lines) | Could extract Python startup and Vite startup into separate modules |

---

## 4. Code Duplication

| Duplicate | Locations | Recommendation |
|-----------|-----------|----------------|
| DOI/arXiv lookup logic | `doi.py` (deprecated) duplicates `lookup.py` | Remove `doi.py` once all callers are migrated |
| PDF download HTTP logic | `downloader.py` uses bare `urllib.request` instead of shared `http_client.py` | Migrate `downloader.py` to use `http_client.fetch_json()` / a new `fetch_bytes()` |
| BibTeX key generation | `lookup_paper()` (in `api.py`) and `add_inbox_entry_to_library()` (in `api.py`) both generate keys from author+year+title | Extract to a shared `_generate_paper_key()` helper |
| File metadata I/O pattern | `_save_meta()`, `_save_files_meta()`, `_save_ai_data()`, `_save_projects_data()`, `_save_labels_data()` all write JSON with `indent=2, ensure_ascii=False` + `"\n"` | Extract a shared `_write_json_file(path, data)` helper |
| PERM `0o666` chmod calls | `_save_meta()`, `_save_files_meta()`, `save_ai_data()` | Extract to shared helper with centralized comment explaining rationale |

---

## 5. Error Handling

### Patterns that need improvement

1. **Bare `except Exception`** in `import_bib_file()` (line 465 of `repository.py`): Catches all exceptions including `KeyboardInterrupt` and `SystemExit`. Should limit to expected exceptions.

2. **Silent fallback to empty** in:
   - `pdf_util.extract_text_from_pdf()` — catches all exceptions, returns `""`
   - `label_manager.load_labels_data()` — returns `{"labels": [], "paper_labels": {}}` on any error
   - `trash_manager.load_trashed()` — returns `None` on any error
   - These are mostly acceptable for a file-based system where partial data is better than crashes, but they can hide real bugs.

3. **Return value ignored**: `_save_meta()` returns `bool` but `save_entry()` and `set_star()` ignore it. If meta save fails (permission, disk full), the bib is persisted but meta is not.

4. **Index sync exceptions caught silently**: `delete_label()` wraps `db_index.upsert()` in try/except with a warning log — this hides corruption if something is structurally wrong.

---

## 6. Test Coverage Assessment

### Backend (pytest): 428 tests — Good

| Module | Tests | Coverage quality |
|--------|-------|-----------------|
| `test_repository.py` | ~30+ | Good: CRUD, search, import/export, labels, stars |
| `test_trash_manager.py` | 17 | Good: trash, restore, list, permanent delete |
| `test_file_manager.py` | 24 | Good: save, update, delete, list, reorder, attach, persistence |
| `test_label_manager.py` | ~30+ | Good: CRUD, rename (with sub-labels), colors, paper associations |
| `test_db_index.py` | ~30+ | Good: rebuild, upsert, delete, search, sync |
| `test_bibtex.py` | ~20+ | Good: parse, build, edge cases |
| `test_lookup.py` | ~30+ | Good: DOI, arXiv, PMID, PMCID detection and lookup |
| `test_api.py` | ~80+ | Good: endpoint coverage with test client |
| `test_cli.py` | ~20+ | Good: import, export, backup commands |

### Frontend (vitest): 291 tests — Good

| Module | Tests | Coverage quality |
|--------|-------|-----------------|
| Pure utilities | 135 | Excellent: `urlState`, `labelColors`, `listNav`, `paperListUtils`, `appUtils`, `inboxUtils`, `starColors` |
| Component tests | 148 | Good: Dialogs, Sidebar, Inbox, ContextMenu |
| `api.ts` | 8 | Basic URL construction and error handling |

### E2E (Playwright): 10 tests — Functional but thin

Covers basic workflows (library, projects, inbox, calendar, batch operations, labels). Good as smoke tests but doesn't cover edge cases or error states.

### Coverage gaps

| Area | Gap | Priority |
|------|-----|----------|
| `api.py` `lookup_paper()` branching | No unit tests for the complex fallback chains | Medium |
| `api.py` `add_inbox_entry_to_library()` | No direct unit test | Medium |
| `project_manager.py` `query_project()` | RAG-based — no unit test for the vector DB path | Low |
| Concurrent access scenarios | No multi-threaded tests for label/json file races | Low |
| Error recovery | No tests for corrupt bib files, partial writes, disk full | Low |

---

## 7. Prioritized Action Items

### P0 — Bugs (fix immediately)

| # | Issue | File | Fix |
|---|-------|------|-----|
| 1 | `delete_paper_permanently()` doesn't call `db_index.delete()` | `trash_manager.py:187` | Add `self._repo.db_index.delete(key)` |
| 2 | `empty_trash()` doesn't call `db_index.delete()` | `trash_manager.py:198` | Add `self._repo.db_index.delete(key)` for each key |
| 3 | `save_entry()` ignores `_save_meta()` return value | `repository.py:151-153` | At minimum log a warning; consider raising if persisted metadata is critical |

### P1 — Data Safety (implement soon)

| # | Issue | Recommendation |
|---|-------|---------------|
| 4 | No pre-operation backup in API | Add a configurable `auto_backup_before_destructive` flag. When enabled, create a timestamped tar.gz of the affected data before `empty_trash()`, `delete_paper_permanently()`, and `delete_label()`. |
| 5 | Concurrent write safety for JSON files | Add advisory file locking (e.g., `fcntl.flock` or a `.lock` file) to `_save_labels_data()`, `_save_projects_data()`, and `_save_files_meta()`. |
| 6 | Thread pile-up on label normalisation rebuild | In `label_manager.py` `list_labels()`, track if a rebuild is already in progress and skip spawning a new thread. |

### P2 — Code Quality (plan for next iteration)

| # | Issue | Recommendation |
|---|-------|---------------|
| 7 | `api.py` is ~1800 lines | Extract `lookup_paper()` logic to `lookup_service.py`. Extract inbox-to-library conversion to `inbox_service.py`. |
| 8 | Remove `doi.py` deprecated module | Audit all imports, migrate remaining callers, delete `doi.py`. |
| 9 | Migrate `downloader.py` to shared `http_client.py` | Add a `fetch_bytes()` or `fetch_raw()` function to `http_client.py` and use it in `downloader.py`. |
| 10 | Extract duplicate JSON write pattern | Create `_write_json_file(path, data)` in a shared utility, replace all `json.dumps(...).write_text(...)` calls. |
| 11 | Extract duplicate key generation | Create `_generate_paper_key(author, year, title)` helper used by both `lookup_paper()` and `add_inbox_entry_to_library()`. |
| 12 | Extract duplicate `chmod(0o666)` pattern | Create `_make_world_writable(path)` helper with comment explaining Docker/Electron rationale. |

### P3 — Testing (enhancement)

| # | Issue | Recommendation |
|---|-------|---------------|
| 13 | No unit test for permanent delete index cleanup | Add test to `test_trash_manager.py` verifying `db_index.delete()` is called on `delete_paper_permanently()` and `empty_trash()`. |
| 14 | No test for `lookup_paper()` fallback chains | Extract lookup logic to a service and test the branching. |
| 15 | E2E coverage for error states | Add E2E tests for: corrupt bib file recovery, network error during PDF download, duplicate key resolution. |

---

## Summary

Paper Vault has a solid architecture with clean separation of concerns, good test coverage, and pragmatic design decisions (file-based data, optional SQLite index, two-phase trash). The main areas for improvement are:

1. **Index cleanup bugs** in the trash system (P0).
2. **Data safety** — adding auto-backup and file locking (P1).
3. **Code organization** — decomposing the large `api.py` module and removing deprecated code (P2).

The test suite (428 backend + 291 frontend + 10 E2E) is comprehensive for the core data layer and utilities. The main gaps are in API-level integration testing for complex branching logic and in verifying data-safety properties (index consistency after delete operations).
