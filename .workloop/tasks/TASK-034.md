---
id: TASK-034
title: Add combinable filter state and preserving library navigation
commit_title: Add combinable filter state actions
item: REQ-008
status: merged
priority: P2
paths: frontend/src/usePaperFilters.ts, frontend/src/useCalendarNavigation.ts, frontend/src/__tests__/usePaperFilters.test.ts, frontend/src/__tests__/useCalendarNavigation.test.ts
deps: -
verify: npm --prefix frontend run test -- src/__tests__/usePaperFilters.test.ts src/__tests__/useCalendarNavigation.test.ts
attempts: 1
branch: workloop/TASK-034
base: df34967cb7f56fed72dbf58be309e1b3d8c5c464
created: 2026-12-16
verified_sha: a80ebbed0103
verdict: pass
verdict_sha: a80ebbed0103
risk: T1
merged_sha: b76cba41ef31
---
## 目标

- In `frontend/src/usePaperFilters.ts`, add `toggleLabel(label)`, `togglePreset(preset)`, `removeLabel(label)` and `clearAllFilters()`; keep `handleFilterLabelChange`, `filterParams` and existing sort/date/year/type/query keys unchanged. `toggleLabel` adds a missing label or removes an active one without touching year/type/preset/dates/query; `togglePreset` toggles only the preset; `clearAllFilters` clears labels, year, type, preset, dates, `fullTextQuery` and resets `labelIncludeSub` to true.
- In `frontend/src/useCalendarNavigation.ts`, add `showLibraryKeepingFilters()` that switches the view to `library`, resets selection/checked keys and closes calendar overlays without calling `clearPaperFilters`; keep `changeView` clearing behavior for trash/inbox and keep `selectDateRange`, `selectYear`, `clearDateRange`, `calendarFilters` working as in REQ-007.
- Add tests in `frontend/src/__tests__/usePaperFilters.test.ts`:
  - `toggles labels on and off while preserving other conditions`
  - `removeLabel and togglePreset preserve other conditions`
  - `builds combined AND query params for multiple labels and other conditions` (date range, type, preset, query, sort_by/sort_dir)
  - `clearAllFilters resets every condition including the search query`
- Add a test in `frontend/src/__tests__/useCalendarNavigation.test.ts`: `showLibraryKeepingFilters preserves all active filters`; keep the existing REQ-007 tests passing.

## AC mapping
AC-1 → frontend/src/__tests__/usePaperFilters.test.ts::toggles labels on and off while preserving other conditions
AC-6 → frontend/src/__tests__/usePaperFilters.test.ts::clearAllFilters resets every condition including the search query
AC-8 → frontend/src/__tests__/usePaperFilters.test.ts::builds combined AND query params for multiple labels and other conditions
AC-9 → frontend/src/__tests__/useCalendarNavigation.test.ts::selectDateRange preserves other filters
AC-10 → frontend/src/__tests__/useCalendarNavigation.test.ts::showLibraryKeepingFilters preserves all active filters
AC-11 → frontend/src/__tests__/useCalendarNavigation.test.ts::exposes calendar filter context with multiple labels and sub flag

## 备注

- For the debounced query assertion use `await waitFor(...)` or advance timers; the debounce remains 300 ms.
- `removeLabel` and `togglePreset` must leave year/type/preset (as applicable)/dates/query intact; `labelIncludeSub` keeps the existing reset-on-label-change effect.
- `showLibraryKeepingFilters` must not clear labels/year/type/preset/dateFrom/dateTo/fullTextQuery.