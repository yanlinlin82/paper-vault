---
id: TASK-046
commit_title: Add venue_from_fields helper for BibTeX entries
item: REQ-016
status: merged
priority: P2
paths: backend/paper_vault/bibtex.py, backend/tests/test_bibtex.py
deps: -
verify: uv run --locked pytest backend/tests/test_bibtex.py
attempts: 1
branch: workloop/TASK-046
base: 8d11f968591b6feaf33fd3c4acd028c54b146ab3
created: 2026-12-16
verified_sha: cb5827370e45
verdict: pass
verdict_sha: cb5827370e45
risk: T1
merged_sha: 9f2f0678c885
---
## 目标

- In `backend/paper_vault/bibtex.py` add `venue_from_fields(fields: dict[str, str]) -> str` implementing the same ordered rule as the frontend:
  1. `journal` (fallback `journaltitle`)
  2. `booktitle`
  3. `eprint` → `<prefix>:<eprint>`, prefix = `archiveprefix` else `eprinttype` else `arXiv`; if chosen prefix lowercases to `arxiv`, render `arXiv`, otherwise keep trimmed prefix; skip when `eprint` missing/blank
  4. DOI starting with `10.1101/` after strip + lower → `medRxiv` if lowercased `url` contains `medrxiv`, else `bioRxiv` if it contains `biorxiv`, else `bioRxiv/medRxiv`
  5. `howpublished`
  6. `publisher`
  Return trimmed value of first non-blank match, else `""`.
- Add tests in `backend/tests/test_bibtex.py` named exactly as in the AC mapping. Cover all rule branches, precedence, whitespace/blanks, `archiveprefix`/`eprinttype`/default `arXiv` and normalization, DOI server mapping and fallback.

## AC mapping
AC-7 → backend/tests/test_bibtex.py::test_venue_from_fields_follows_the_fallback_order
AC-8 → backend/tests/test_bibtex.py::test_venue_from_fields_formats_eprint_and_doi_servers

## 备注

- Keep `arxiv_from_fields` untouched so identifier/citation behavior does not change.
- `fields` keys are lowercase as produced by the BibTeX parser; read them with `.get(...)` and strip values.
- Ruff line length limit is 100 (repo config); run lint via the project verify if needed.