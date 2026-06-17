# Code Review: Paper Vault

Review date: 2026-06-17
Scope: Entire codebase (Python backend, frontend TypeScript, Electron shell, tests)
Tests: 151 passed (146 original + 5 new), 0 warnings (DeprecationWarning eliminated)

## Table of Contents

1. [Architecture Issues](#1-architecture-issues)
2. [Implementation Bugs](#2-implementation-bugs)
3. [Code Quality Issues](#3-code-quality-issues)
4. [Test Coverage Analysis](#4-test-coverage-analysis)
5. [Phase Plan](#5-phase-plan)
   - [Phase 1: Bug Fixes](#phase-1-bug-fixes-urgency-critical)
   - [Phase 2: Core Refactoring](#phase-2-core-refactoring)
   - [Phase 3: Test Expansion](#phase-3-test-expansion)
   - [Phase 4: Polish](#phase-4-polish)

---

## 1. Architecture Issues

### 1.1 PaperRepository violates Single Responsibility Principle

`src/paper_vault/repository.py` (~1050 lines) integrates:

- Metadata I/O (`meta.bib`, `meta.json`)
- Label CRUD + paper-label association
- File management + file metadata + sorting
- Trash management (move, restore, permanently delete)
- Star operations
- Search logic
- Import/export BibTeX

**Why this matters**: Changes to label logic risk breaking file management. The class has no clear seam for testing — every test exercises the entire stack.

**Target**: Extract these domains into focused classes:

```
PaperRepository          -- paper CRUD, metadata I/O
LabelManager             -- label CRUD + paper-label mapping
FileManager              -- file metadata, sorting, attachment
TrashManager             -- trash operations
SearchService            -- search logic (filesystem fallback + index delegation)
```

### 1.2 Global mutable singleton in API layer

`api.py` uses a module-level `_repo_instance` guarded by `_repo_lock`, but:

- `PaperDbIndex` uses `check_same_thread=False` with its own `_conn_lock`
- `rebuild()` opens a *separate* SQLite connection
- `_repo_instance.list_keys()` and `db.ensure_index()` can race

**Target**: Replace `on_event("startup")` / global singleton with FastAPI `lifespan` + `Depends()` dependency injection.

### 1.3 Deprecated FastAPI on_event

`api.py:31` uses `@app.on_event("startup")` which emits:

```
DeprecationWarning: on_event is deprecated, use lifespan event handlers instead.
```

**Target**: Migrate to `@asynccontextmanager` lifespan.

### 1.4 DOI lookup code duplication

`doi.py` and `lookup.py` both implement CrossRef API calls, DOI validation, BibTeX field building. `lookup.py` is more comprehensive (supports retries, arXiv, PubMed).

**Target**: Deprecate `doi.py`, consolidate all lookup logic into `lookup.py`.

---

## 2. Implementation Bugs

### P0: Silent signature mismatch in create_paper

```python
# api.py:615-616
download_paper_pdf(rec.fields)
```

`download_paper_pdf()` expects `(BibEntry, Path)`, but receives `dict`. This raises `TypeError` at runtime, silently swallowed by the bare `except` on line 617. Users who check "download PDF" on paper creation get nothing — no error message, no PDF.

**Fix**:
```python
if download and rec:
    from paper_vault.bibtex import BibEntry
    entry = BibEntry(
        entry_type=rec.entry_type,
        key=rec.key,
        fields=dict(rec.fields),
        raw=rec.raw_bib,
    )
    result = download_paper_pdf(entry, repo.files_dir(key))
    if result.get("status") == "ok":
        repo.db_index.sync_file_info(key, repo)
```

### P0: AI API handlers pass nonexistent `paper_key` parameter

Three endpoints pass `paper_key=req.key` to functions that don't accept it:

- `api.py:942` -- `translate_title_abstract(paper_key=req.key, ...)`
- `api.py:981` -- `summarize_paper(paper_key=req.key, ...)`
- `api.py:1000` -- `chat_about_paper(paper_key=req.key, ...)`

All three raise `TypeError` at runtime. The `ai_translate` endpoint is caught by an `except` in `translate_title_abstract`? No — it crashes and returns a 500 to the frontend. Users see a generic error.

**Fix**: Remove `paper_key=req.key` from all three calls. If the key is needed for persistence, pass it separately (e.g. `repo.save_ai_data(req.key, ...)` after the call).

### P1: ~~delete_paper_permanently and empty_trash don't clean the index~~ **[FALSE ALARM]**

After review: `trash_paper()` (L682) already calls `self.db_index.delete(key)` when a paper is moved to trash, removing it from the active index. `delete_paper_permanently()` and `empty_trash()` only operate on the `trash/` directory, whose contents are NOT in the index. No cleanup is needed.

**Verdict**: Not a bug. No action required.

---

## 3. Code Quality Issues

### 3.1 Naming collision in repository.py

```python
_meta_file(key)   # returns meta.json
meta_file(key)    # returns meta.bib
```

These names differ only by a leading underscore. They should be renamed to clearly indicate their file type:

```python
def _meta_json_path(self, key: str) -> Path
def bib_file_path(self, key: str) -> Path
```

### 3.2 Bare except clauses

Spread across ~15 locations in `repository.py`, `api.py`, `db_index.py`. Examples:

```python
# repository.py:55
except PermissionError:
    pass  # Non-fatal

# api.py:617
except Exception:
    import logging
    logging.exception("PDF download failed for %s", key)

# api.py:272-275
except Exception:
    import logging
    logging.exception("Skipping corrupt paper %s", k)

# api.py:298-301
except Exception:
    import logging
    logging.exception("Skipping corrupt index row %s", ...)
```

**Problem**: Bare `except Exception` swallows `TypeError`, `ValueError`, `KeyError`, and actual programming bugs. Critical bugs (P0 above) are invisible to developers and users.

**Rule**: Use specific exception types. Let `TypeError` / `AttributeError` crash in development.

### 3.3 Lazy imports scattered throughout hot paths

```python
# api.py:200
import re

# api.py:274
import logging

# api.py:599
from .bibtex import parse_entries
```

Move all imports to module top level. Lazy imports hinder static analysis and make profiling harder.

### 3.4 _sqlite_row_to_dict and _record_to_dict overlap

Both functions convert a paper record to an API dict, with slightly different fields. `_sqlite_row_to_dict` guesses PDF filename from filesystem; `_record_to_dict` reads full file list. This is a maintainability hazard — new fields must be added in two places.

**Target**: Define a single `to_api_dict(record, repo, include_files=True)` that accepts either a `PaperRecord` or a SQLite row and produces consistent output.

### 3.5 config.py: shell=True in subprocess

```python
# config.py:85-87
result = subprocess.run(
    command,
    shell=True,
    ...
)
```

`shell=True` with a user-configurable command string (`api_key_command`) enables shell injection if the config file is ever written by an untrusted source. Use `shlex.split()` plus `shell=False`.

### 3.6 No connection timeout or retry for network calls

`doi.py:_fetch_json()`, `downloader.py:try_download()`, and `lookup.py:_fetch_with_retry()` all make HTTP calls with `timeout=30`, but only `lookup.py` implements retries.

**Target**: Implement a shared HTTP utility (`_fetch_with_retry`) with exponential backoff and use it consistently across `doi.py`, `downloader.py`, and `url_utils.py`.

### 3.7 Hardcoded DeepSeek model name

```python
# ai.py:11
DEEPSEEK_MODEL = "deepseek-v4-flash"
```

Model names change. Make this configurable via `config.json`.

---

## 4. Test Coverage Analysis

### Current state (146 tests, all passing)

| Test file | Tests | What it covers | Gap |
|-----------|-------|----------------|-----|
| `test_bibtex.py` | 2 | Parse + build BibTeX | No edge cases (nested braces, escape chars, empty, preamble) |
| `test_cli.py` | 4 | Full-stack CLI integration | Only add/list/show/search/import/export. No attach, backup, restore, labels, reindex |
| `test_doi.py` | 13 | is_doi, key gen, field build, entry type map, download (mocked) | Good coverage for doi.py |
| `test_repository.py` | 27 | Save/load/search, file attach, import/export, trash/restore (extensive), key resolution | No file management tests, no star tests light, no label edge cases |
| `test_url_utils.py` | 80+ | URL pattern matching, HTML scraping, JSON-LD parsing, fetch | Excellent — best-tested module |
| `test_api.py` | 8 | batch-download (6 scenarios), download endpoint (2) | Only 2 of 40+ endpoints tested |

### Coverage gaps by module

| Module | Lines | Has tests? | Coverage estimate |
|--------|-------|------------|-------------------|
| `bibtex.py` | ~130 | 2 tests | ~20% |
| `cli.py` | ~800 | 4 tests | ~10% |
| `doi.py` | ~160 | 13 tests | ~80% |
| `api.py` | ~1070 | 8 tests | ~5% |
| `repository.py` | ~1050 | 27 tests | ~40% |
| `url_utils.py` | ~1000 | 80+ tests | ~85% |
| `db_index.py` | ~970 | **0** | **0%** |
| `lookup.py` | ~590 | **0** | **0%** |
| `downloader.py` | ~200 | **0** | **0%** |
| `ai.py` | ~160 | **0** | **0%** |
| `config.py` | ~100 | **0** | **0%** |
| `pdf_util.py` | ~40 | **0** | **0%** |
| `models.py` | ~40 | **0** | **0%** |

**Key findings**:

1. **`db_index.py` (0 tests)** -- The SQLite FTS5 engine is the primary search path. Untested.
2. **`lookup.py` (0 tests)** -- All DOI/arXiv/PubMed metadata lookup untested.
3. **`downloader.py` (0 tests)** -- PDF download pipeline untested (test_doi.py tests a different downloader in doi.py).
4. **`ai.py` (0 tests)** -- AI features (translate, summarize, chat) untested.
5. **`api.py` (5%)** -- 40+ endpoints, only 2 have tests.

---

## 5. Phase Plan

### Progress Summary

| Phase | Status | Tests added |
|-------|--------|-------------|
| 1.1 | ✅ Done | `test_create_paper_calls_download_with_bibentry` |
| 1.2 | ✅ Done | `test_ai_translate_no_paper_key`, `test_ai_summarize_no_paper_key`, `test_ai_chat_no_paper_key` |
| 1.3 | ❌ False alarm (not a bug) | None |
| 1.4 | ✅ Done | `test_startup_initializes_repo` |
| 1.5 | ✅ Done | (existing tests updated) |
| 2.1 | ✅ Done | 35 tests in `test_label_manager.py` |
| 2.2 | ✅ Done | 22 tests in `test_file_manager.py` |
| 2.3 | ✅ Done | 15 tests in `test_trash_manager.py` |
| 2.4 | ✅ Done | 16 tests in `test_search_service.py` |
| 2.5 | ✅ Done | 7 tests in `test_api_serializers.py` |
| 2.6 | ✅ Done | (no new tests needed, existing pass) |
| 2.7 | ✅ Done | (no new tests needed, existing pass) |
| 3.1 db_index | ✅ Done | 20 tests in `test_db_index.py` |
| 3.2 lookup | ✅ Done | 32 tests in `test_lookup.py` |
| 3.3 downloader | ✅ Done | 21 tests in `test_downloader.py` |
| 3.4 api endpoints | ✅ Done | 13 tests added to `test_api.py` |
| 3.5 cli commands | ✅ Done | 2 tests added to `test_cli.py` |
| 3.6 ai/config/pdf_util/bibtex | ✅ Done | 12 tests in 4 new files |

### Phase 1: Bug Fixes (urgency: critical)

Estimated effort: 1-2 days

```mermaid
graph LR
    A1[Fix download_paper_pdf signature] --> D[Done]
    A2[Fix AI handler signatures] --> D
    A3[Fix trash index cleanup] --> D[False alarm]
    A4[Migrate on_event to lifespan] --> D
    A5[Add shared HTTP retry utility] --> D[Pending]
```

| # | Task | Files | Status |
|---|------|-------|--------|
| 1.1 | Fix `download_paper_pdf(rec.fields)` to pass `BibEntry + Path` | `api.py` | ✅ |
| 1.2 | Remove `paper_key=` kwarg from AI function calls | `api.py` | ✅ |
| 1.3 | ~~Add `db_index.delete()` in `delete_paper_permanently` and `empty_trash`~~ | `repository.py` | ❌ Not needed |
| 1.4 | Migrate `on_event("startup")` to `lifespan` protocol | `api.py` | ✅ |
| 1.5 | Consolidate HTTP fetch into shared utility with retry | Multiple | ⬜ Pending |

### Phase 2: Core Refactoring

Estimated effort: 3-5 days

```mermaid
graph TD
    B1[Extract LabelManager] --> B2[Extract FileManager]
    B2 --> B3[Extract TrashManager]
    B3 --> B4[Extract SearchService]
    B4 --> B5[Deduplicate to_api_dict]
    B5 --> B6[Deprecate doi.py toward lookup.py]
    B6 --> B7[Consolidate imports, fix naming]
```

| # | Task | Files | Notes |
|---|------|-------|-------|
| 2.1 | Extract `LabelManager` class | New `label_manager.py` + `repository.py` | Labels CRUD, paper-label mapping, color persistence |
| 2.2 | Extract `FileManager` class | New `file_manager.py` + `repository.py` | File metadata I/O, sorting, save/delete/reorder |
| 2.3 | Extract `TrashManager` class | New `trash_manager.py` + `repository.py` | Trash/restore/permanent-delete, key resolution |
| 2.4 | Extract `SearchService` | New `search_service.py` + `repository.py` | Routes between filesystem search and SQLite search |
| 2.5 | Define single `to_api_dict()` helper | `api.py` (or new `serializers.py`) | Merge `_sqlite_row_to_dict` + `_record_to_dict` |
| 2.6 | Route `doi.py` callers through `lookup.py` | `doi.py`, `cli.py`, `lookup.py` | After migration, delete `doi.py` |
| 2.7 | Move all lazy imports to top level | All `.py` files | `ruff check --fix` should catch most |

**Migration strategy for extraction**:

1. Create new class in a new file, keeping the original method as a thin delegate
2. Update callers one at a time
3. After all callers are migrated, remove the delegate methods from `PaperRepository`
4. Each step is a separate commit

### Phase 3: Test Expansion

Estimated effort: 4-6 days

```mermaid
graph TD
    C1[db_index tests] --> C2[lookup tests]
    C2 --> C3[downloader tests]
    C3 --> C4[api endpoint tests]
    C4 --> C5[cli command tests]
    C5 --> C6[ai + config tests]
    C6 --> C7[bibtex edge cases]
```

#### 3.1 High priority (must have)

| Module | Test file | Minimum tests | Key scenarios |
|--------|-----------|---------------|---------------|
| `db_index.py` | `test_db_index.py` | 8 | Rebuild from empty / with papers; upsert after save; FTS search; filter by year/author/label/type; delete sync; progress tracking |
| `lookup.py` | `test_lookup.py` | 6 | DOI lookup (mocked); arXiv lookup (mocked); PubMed lookup (mocked); ID type detection; network error handling; cache behavior |
| `downloader.py` | `test_downloader.py` | 6 | Source detection (arxiv/pmc/biorxiv/doi/url); download success (mocked); auth required; network error; non-PDF response; `download_paper_pdf` full flow |

#### 3.2 Medium priority (should have)

| Module | Test file | Minimum tests | Key scenarios |
|--------|-----------|---------------|---------------|
| `api.py` | `test_api.py` (expand) | 15+ | Create/update/delete paper; trash/restore; labels CRUD via API; stars; notes; annotations; config; reindex; lookup endpoint; error responses |
| `cli.py` | `test_cli.py` (expand) | 6 | Attach file; labels subcommands; backup/restore; reindex; Zotero import; bibtex import with field overrides |

#### 3.3 Low priority (nice to have)

| Module | Test file | Minimum tests | Key scenarios |
|--------|-----------|---------------|---------------|
| `ai.py` | `test_ai.py` | 4 | translate, summarize, chat, check_config (all mocked) |
| `config.py` | `test_config.py` | 4 | config path priority; direct key; command key; missing config |
| `pdf_util.py` | `test_pdf_util.py` | 3 | extract_text (mocked pypdf); find_pdf_file; empty directory |
| `bibtex.py` | `test_bibtex.py` (expand) | 4 | Nested braces; escape characters; preamble/string entries; empty content |

**Testing approach**:

```python
# Example pattern for db_index test
def test_rebuild_creates_fts_index(tmp_path):
    repo = make_repo(tmp_path)
    add_paper(repo, "smith2024", "Machine Learning", "Smith, J", "2024")

    db = PaperDbIndex(tmp_path)
    assert not db.is_ready()
    db.rebuild(repo)
    assert db.is_ready()

    rows, total = db.search(query="machine")
    assert total == 1
    assert rows[0]["key"] == "smith2024"

    rows, total = db.search(query="deep")
    assert total == 0
```

### Phase 4: Polish

Estimated effort: 2-3 days

| # | Task | Priority | Notes |
|---|------|----------|-------|
| 4.1 | Rename `_meta_file` / `meta_file` to disambiguate | Medium | Search all callers |
| 4.2 | Replace bare `except Exception` with specific types | High | Pair with Phase 1 bug fixes |
| 4.3 | Replace `shell=True` with `shlex.split` | Medium | `config.py` only |
| 4.4 | Make `DEEPSEEK_MODEL` configurable via `config.json` | Low | Requires config schema update |
| 4.5 | Add FastAPI `Depends` dependency for `get_repo` | Medium | Part of Phase 2.4 |
| 4.6 | Update `architecture.md` to reflect refactored structure | Medium | After Phases 1-2 |

---

## Summary of Effort

| Phase | Description | Estimated days |
|-------|-------------|----------------|
| 1 | Bug fixes | 1-2 |
| 2 | Core refactoring | 3-5 |
| 3 | Test expansion | 4-6 |
| 4 | Polish | 2-3 |
| **Total** | | **10-16 days** |

Each phase produces a working, tested state. Phases can be parallelized:

- Phase 1 (bug fixes) is independent of Phase 3 (tests) and can overlap
- Phase 2.1-2.3 (extractions) can be done in parallel by different developers
- Phase 4 is strictly after Phases 1-2
