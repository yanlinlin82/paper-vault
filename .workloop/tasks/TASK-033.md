---
id: TASK-033
title: Update architecture and test coverage docs
commit_title: Document combinable filter bar
item: REQ-008
status: merged
priority: P2
paths: docs/architecture.md, docs/test-coverage.md
deps: TASK-035
verify: npm run verify
attempts: 1
branch: workloop/TASK-033
base: ee0b0e7c8252161d0084f54e49040184d67ef9cd
created: 2026-12-16
verified_sha: 1e2aa71ec5e2
verdict: pass
verdict_sha: 1e2aa71ec5e2
risk: T0
merged_sha: 5a24ba9b0205
---
## 目标

- Update `docs/architecture.md`: add `ActiveFilterBar` to the component tree/file list, replace the active-filter chip/date-bar description with the single removable condition bar (labels, year, type, preset, date range, search query) plus Clear all, and update the Filters/Calendar-navigation state notes to say sidebar label/preset clicks toggle and preserve other conditions, Clear all clears the query and resets `labelIncludeSub`, and `showLibraryKeepingFilters` preserves filters when returning to the library from a sidebar filter action. Keep existing REQ-007 calendar descriptions accurate.
- Update `docs/test-coverage.md`: refresh the current status counts and `Last measured` after running the full test suite (`npm run test:backend -- --collect-only -q | tail -1` and the vitest summary lines), add an `ActiveFilterBar` component row, update `Sidebar`, `usePaperFilters`/`useCalendarNavigation` coverage notes and any test file counts impacted by this feature. Do not hand-invent counts; measure from the implementation run.
- Keep `docs/architecture.md` path references valid so `npm run check:docs` (via `npm run verify`) passes.

## AC mapping
AC-12 → backend/tests/test_label_filter.py::test_label_filter_multiple_labels_are_combined_with_and
AC-13 → backend/tests/test_calendar_filters.py::test_calendar_applies_combined_filters

## 备注

- Backend code is intentionally untouched; the two backend AC mappings above are existing regression tests re-run by `npm run verify`.
- `npm run verify` also runs frontend typecheck, lint, doc facts and all test suites; fix any failure rather than narrowing the command.