---
id: TASK-031
title: Wire fixed-layout paper list columns
commit_title: Fit paper list columns to table width
item: REQ-011
status: merged
priority: P2
paths: frontend/src/components/PaperList.tsx, frontend/src/App.css, frontend/src/__tests__/PaperList.test.tsx, frontend/src/__tests__/paperListStyles.test.ts, docs/test-coverage.md
deps: TASK-030
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/PaperList.test.tsx src/__tests__/paperListStyles.test.ts src/__tests__/useNarrowPaperLayout.test.ts
attempts: 2
branch: workloop/TASK-031
base: 077c2375fc1ca20ad0af05056974fdec745b8d19
created: 2026-12-16
last_failure: 6e7db9e27e29
risk: T1
blocked_at: merge
dec: DEC-008
verified_sha: 617bccbed9e4
verdict: pass
verdict_sha: 617bccbed9e4
merged_sha: 240fa0165fae
---
## 目标
Wire the allocator into `PaperList.tsx` and switch the table to fixed layout:
- Measure `.library-table-wrapper` width (`clientWidth`) in `useLayoutEffect` + `ResizeObserver`; store integer wrapper width in state and update on resize/unmount cleanup. Use a deterministic fallback width when unmeasured (jsdom).
- Render `<colgroup>` with one `<col style={{ width: `${width}px` }} />` per visible column in the exact order of the existing `<thead>`/`<tbody>` columns (num, optional checkbox, star, Title/Authors/Year/Journal/Added, optional Deleted, PDF, Notes, optional Actions). Use the same conditional booleans for allocator options and rendered cells; do not drop/hide any column.
- Keep existing scroll memory, selection, double-click, context menu, sorting and sticky handler code intact.

Update `frontend/src/App.css` library-table rules only:
- `.library-table { width: 100%; table-layout: fixed; }`; `th`/`td` `box-sizing: border-box`; keep `th { position: sticky; top: 0; ... }` and add ellipsis clipping (`overflow: hidden; text-overflow: ellipsis; white-space: nowrap`) if not already inherited.
- Keep `.library-table-td` ellipsis clipping; remove fixed `max-width` values that fight the column widths; ensure title/translated/label children (`lib-title-row`, `library-table-title-text`, `lib-translated-row`, `lib-labels-row`) shrink and ellipsize within the title cell.
- Make date/numeric cells wrap at the space instead of clipping (`white-space: normal`) while keeping year centered and readable.
- Keep essential fixed columns sized for the `#`, checkbox, star, PDF and Notes content; stack Restore/Delete buttons in the trash actions cell so it stays narrow.
- Do not change Inbox `.inbox-table` / `.col-resize-handle`, `.resize-handle`, `useNarrowPaperLayout.ts`, or `PaperSidebar.tsx`.

Tests:
- Extend `frontend/src/__tests__/PaperList.test.tsx`: colgroup renders one col per visible column in library and trash views; wrapper ResizeObserver/`clientWidth` updates col pixel widths. Keep existing tests passing.
- Add `frontend/src/__tests__/paperListStyles.test.ts` reading `App.css` (same pattern as `labelsHeaderStyles.test.ts`): asserts fixed layout/border-box, ellipsis clipping, sticky header rule, essential icon column sizing, date wrapping, and that Inbox resize rules remain present/untouched.
- Update `docs/test-coverage.md` rows/counts for PaperList and the new test files after running the full frontend suite (`npm --prefix frontend run test`).

## AC mapping
AC-5 → frontend/src/__tests__/PaperList.test.tsx::renders a colgroup with one col per visible column
AC-6 → frontend/src/__tests__/PaperList.test.tsx::updates col widths when the wrapper resizes
AC-7 → frontend/src/__tests__/paperListStyles.test.ts::clips long table content with ellipsis in fixed layout
AC-8 → frontend/src/__tests__/paperListStyles.test.ts::preserves sticky headers and essential icon column rules
AC-9 → frontend/src/useNarrowPaperLayout.test.ts::updates when the media query match changes
## 备注
`frontend/src/useNarrowPaperLayout.test.ts` is intentionally unchanged; its existing test must stay green. Keep the CSS changes scoped to `.library-table*` rules.