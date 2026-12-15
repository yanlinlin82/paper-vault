---
id: TASK-047
commit_title: Sort papers by derived venue in index and API
item: REQ-016
status: merged
priority: P2
paths: backend/paper_vault/db_index.py, backend/paper_vault/api.py, backend/tests/test_db_index.py, backend/tests/test_api.py
deps: TASK-046
verify: uv run --locked pytest backend/tests/test_db_index.py backend/tests/test_api.py
attempts: 1
branch: workloop/TASK-047
base: 97e94e7cc029f966cd8b0f623803b4d6aa1c7871
created: 2026-12-16
verified_sha: c8ee55c4093c
verdict: pass
verdict_sha: c8ee55c4093c
risk: T1
merged_sha: 5350e1cecea9
---
## 目标

- In `backend/paper_vault/db_index.py` replace `SORT_COLUMNS["journal"]` with a SQLite expression matching `venue_from_fields`, built from `COALESCE` / `NULLIF` / `TRIM` over `json_extract(papers.fields_json, '$.<field>')` in the order: journal (fallback journaltitle), booktitle, eprint (`archiveprefix` else `eprinttype` else `arXiv`, normalizing `arxiv` to `arXiv`, concatenated with `':' || eprint`), DOI `10.1101/` → `medRxiv`/`bioRxiv`/`bioRxiv/medRxiv` via `url` (case-insensitive), howpublished, publisher, final `''`. Keep a module-level `_VENUE_SQL` constant (or equivalent) so the dict stays readable. Sort key remains `journal`; do not change schema or stored fields.
- In `backend/paper_vault/api.py` import `venue_from_fields` from `.bibtex` and add `"journal": lambda rec: venue_from_fields(rec.fields).lower()` to `key_functions` in `_list_papers_from_filesystem` (empty venue sorts as `""`, consistent with other string keys).
- Add tests named exactly as in AC mapping:
  - `test_db_index.py::test_sort_by_venue_uses_derived_value`: papers with a journal, a conference booktitle, an arXiv `eprint` (including lowercase `arxiv` archiveprefix normalization), and a bioRxiv/medRxiv DOI sort ascending by `sort_by="journal"` according to derived venue.
  - `test_api.py::test_list_papers_filesystem_fallback_sorts_by_venue`: with `repo.db_index.is_ready.return_value = False` (or index search raising), mocked `repo.search_svc.search_filesystem` returns records with different derived venues; `GET /api/papers?sort_by=journal&sort_dir=asc` returns them ordered by derived venue. Follow the existing `TestListPapers` fallback mock pattern (set `fields` on `PaperRecord`s).
- Keep existing `test_sort_by_journal_uses_the_journal_field` and `test_position_of_matches_journal_sort_with_nulls` passing (AC-12 and AC-10).

## AC mapping
AC-9 → backend/tests/test_db_index.py::test_sort_by_venue_uses_derived_value
AC-10 → backend/tests/test_db_index.py::test_position_of_matches_journal_sort_with_nulls
AC-11 → backend/tests/test_api.py::test_list_papers_filesystem_fallback_sorts_by_venue
AC-12 → backend/tests/test_db_index.py::test_sort_by_journal_uses_the_journal_field

## 备注

- SQLite ordering is case-sensitive while the existing Python key functions lowercase strings; keep the `.lower()` convention in `api.py` and choose test venues whose lowercase/actual ordering agrees, or assert the filesystem fallback order accordingly.
- Remember FTS joins alias `papers.`: qualify columns in the SQL expression with `papers.` as the existing `SORT_COLUMNS` entries do.
- No schema version bump or data migration; only the read-time ORDER BY expression and fallback sort function change.