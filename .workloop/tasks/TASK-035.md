---
id: TASK-035
title: Add ActiveFilterBar and combinable sidebar toggles
commit_title: Add combinable filter bar and sidebar toggles
item: REQ-008
status: merged
priority: P2
paths: frontend/src/components/ActiveFilterBar.tsx, frontend/src/components/Sidebar.tsx, frontend/src/App.tsx, frontend/src/App.css, frontend/src/__tests__/ActiveFilterBar.test.tsx, frontend/src/__tests__/Sidebar.test.tsx
deps: TASK-034
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/ActiveFilterBar.test.tsx src/__tests__/Sidebar.test.tsx
attempts: 1
branch: workloop/TASK-035
base: 17a5056aa8993f6de89179cfefa55511cfc4a938
created: 2026-12-16
verified_sha: 4878a66fdcb9
verdict: pass
verdict_sha: 4878a66fdcb9
risk: T1
merged_sha: 986ed4b216c5
---
## 目标

- Create `frontend/src/components/ActiveFilterBar.tsx`: given `filterLabel[]`, `filterYear`, `filterType`, `filterPreset`, `dateFrom`, `dateTo`, `query` and per-condition clear callbacks plus `onClearAll`, render `.library-active-filters` with one removable `FilterChip` per selected label (`Label: <label>`), year (`Year: <year>`), type (`Type: <type>`), preset (`Preset: <preset>`), date range (`Date: <from> ~ <to>`) and search text (`Search: <query>`), plus a `Clear all` button. Return `null` when no condition is active. Reuse existing `.library-active-filters`/`.filter-chip` CSS; add only minimal `.library-active-filters` empty/button spacing if needed.
- In `Sidebar.tsx`: label click toggles via `onFilterLabel(label)` without calling `onFilterYear(null)`, `onFilterType(null)`, `onFilterPreset(null)`, and without the single-label refresh short-circuit; preset and Unlabeled clicks toggle only `onFilterPreset(...)` without clearing other conditions. Add optional `onShowLibraryKeepingFilters?: () => void` used before `onViewChange("library")` for label/preset/Unlabeled clicks (fallback keeps existing tests valid). `isPresetActive` should depend on `view === "library" && filterPreset === preset` so a combined preset shows active. Deleting a label that is filtered removes only that label by toggling/removing it.
- In `App.tsx`: pass `onFilterLabel={toggleLabel}`, `onFilterPreset={togglePreset}` and `onShowLibraryKeepingFilters={showLibraryKeepingFilters}` to all three `Sidebar` render sites; replace the inline active-filter chips block with `ActiveFilterBar` (render only when `view !== "trash"` and all conditions are wired; query value is `fullTextQuery`, clear query calls `setFullTextQuery("")`, clear all calls `clearAllFilters()`). Keep the date-range bar, search input, sort controls and pagination unchanged.
- Add `frontend/src/__tests__/ActiveFilterBar.test.tsx` with tests:
  - `renders a removable chip for every active condition`
  - `removing a chip clears only that condition`
  - `clear all clears every condition`
  - `renders nothing when no conditions are active`
- Update `frontend/src/__tests__/Sidebar.test.tsx` with tests:
  - `clicking labels toggles them without clearing other active conditions`
  - `clicking a preset toggles it without clearing other active conditions`
  Keep existing sidebar tests passing.

## AC mapping
AC-2 → frontend/src/__tests__/Sidebar.test.tsx::clicking labels toggles them without clearing other active conditions
AC-3 → frontend/src/__tests__/Sidebar.test.tsx::clicking a preset toggles it without clearing other active conditions
AC-4 → frontend/src/__tests__/ActiveFilterBar.test.tsx::renders a removable chip for every active condition
AC-5 → frontend/src/__tests__/ActiveFilterBar.test.tsx::removing a chip clears only that condition
AC-7 → frontend/src/__tests__/ActiveFilterBar.test.tsx::clear all clears every condition

## 备注

- The chip bar displays the live `fullTextQuery`; requests continue to use `usePaperFilters`' debounced query.
- `onShowLibraryKeepingFilters` is the new navigation action from `useCalendarNavigation`; it must be used for label/preset/Unlabeled clicks so conditions survive from calendar/inbox views as well as within the library.
- Do not alter the existing "All Papers" reset semantics, date-range "Back to Calendar" bar, or `FilterChip` component API.