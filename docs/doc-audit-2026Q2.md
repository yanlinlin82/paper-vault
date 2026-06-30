# Documentation Audit Report (2026 Q2)

> **Date**: 2026-06-30
> **Scope**: All files under `docs/` and root `README.md`
> **Method**: Cross-referenced every claim against the actual source code

---

## Summary

Found **4** critical errors (wrong data layout), **8** factual errors (wrong counts, names), and **12** outdated sections. The most significant issues are in the data layout descriptions across all three documents that show it (README, overview, architecture) — all incorrectly describe annotation storage.

---

## Findings by Document

### README.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 1 | Data layout L18 | Shows `annotations.json` at paper root | Annotations are stored in `ai-data.json` under `"annotations"` key |
| 2 | Data layout L21 | Shows `ai_data.json` (underscore) | Actual filename is `ai-data.json` (hyphen) |
| 3 | Data layout | Missing `meta.json`, `files.json`, `projects.json`, `inbox.db` | These all exist in the real data layout |
| 4 | Data layout L25 | Shows `backups/` as permanent part of layout | Backups directory is created on-demand during import/backup, not a permanent fixture |

### docs/overview.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 5 | Data layout L25-L26 | Shows `*.annotations.json` under `files/` | Annotations stored in `ai-data.json`, not as separate files |
| 6 | Data layout | Missing `projects.json`, `inbox.db` | Both exist in real data layout |

### docs/architecture.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 7 | L382 component list | Lists `SearchBar.tsx` | File does not exist. Search is integrated into `App.tsx` |
| 8 | L129 `PaperRecord` | Missing `deleted_at` field | `models.py` defines `deleted_at: str \| None` |
| 9 | L101 data layout | Shows `*.annotations.json` under `files/` | Same as above — stored in `ai-data.json` |
| 10 | L136 trash description | Says "numeric suffix (e.g. key-1)" | Code uses letter suffixes via `_letter_suffixes()` (e.g. "keya", "keyb") |
| 11 | L145 `api.py` size | Says "~1600 loc" | Actual is ~1800 lines |
| 12 | L41 test count | Says "18 files" | Actual is 19 test files (includes `test_project_manager.py`) |
| 13 | L75 docs list | Shows only 4 docs: overview, architecture, cli, development | Now has 10 docs |
| 14 | L50 test file list | Missing `test_project_manager.py`, `test_star_state.py` missing, lists `test_doi.py` still | All 19 test files present |
| 15 | L32 component list | Lists `SearchBar.tsx` but missing ~17 existing components | See full component listing in `frontend/src/components/` |
| 16 | L63 scripts list | Missing `build-electron.sh`, `check.sh`, `clean.sh`, `dev-web.sh`, `explore-zotero.py`, `install-icon.sh` | All these exist in `scripts/` |

### docs/cli.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 17 | All label commands | Uses `label list`, `label create`, etc. (singular) | CLI uses `labels` sub-command: `labels list`, `labels create`, etc. |
| 18 | L33 | Claims `label keys <label>` — "List all paper keys with a given label" | Command does not exist. The `keys` command is on the main app, hidden, for shell completion |

### docs/development.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 19 | L63 | "tests/ # pytest test suite (18 files, 146+ tests)" | Actual: 19 files, 428 tests |
| 20 | L61 | "frontend/src/ # React + TypeScript SPA (35 source files)" | Actual: 51 files (38 components + 13 utilities) |

### docs/search-redesign.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| — | — | Design document, matches proposed (future) design. No factual errors. | OK |

### docs/code-review-checklist.md

> **已删除**（2026-06-30）。内容已过时，被 `code-review-2026Q2.md` 和 `AGENTS.md` 替代。

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 21 | Section 2.5 L147 | 曾声称 `delete_label()` "Does NOT sync DB index" | 代码 L306-311 实际有 sync（已在删除前修复） |
| 22 | Section 4.1 L258 | 曾提及全局 `_repos` dict | 代码使用 `_repo_instance` + `_repo_lock`（已重构） |


| # | Location | Issue | Actual |
|---|---------|-------|--------|
| — | — | Reference document about Zotero's schema. No implementation claims to verify. | OK |

### docs/code-review-2026Q2.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| — | — | Written during this review. Self-consistent. | OK |

### docs/test-coverage.md

| # | Location | Issue | Actual |
|---|---------|-------|--------|
| 23 | L13 | Backend: "19 test files" | OK (matches) |
| 24 | L12 | Backend: "457 test cases" | Actual: 428 (the number changed since this doc was written) |
| 25 | L13 | Frontend: "24 test files, 291 tests" | OK (matches) |

---

## Severity Classification

### Critical (data layout errors — causes confusion for contributors)

1. **Annotation storage location** wrong in README, overview, architecture (items 1, 5, 9)
2. **Missing data files** from README layout (items 3, 6)

### High (command/docs mismatch — breaks user workflows)

3. CLI doc uses `label` instead of `labels` (items 17, 18)

### Medium (outdated counts/names)

4. Test/file counts in development.md and architecture.md (items 11, 12, 14, 19, 20)
5. Component listing in architecture.md (items 7, 15)
6. Trash suffix mechanism (item 10)
7. `PaperRecord` missing `deleted_at` (item 8)
8. Code-review checklist outdated claim about `delete_label` (item 21)
