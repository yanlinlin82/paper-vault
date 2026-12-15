---
id: TASK-039
title: Test compact paper list title rows
commit_title: Test compact paper list title rows
item: REQ-013
status: merged
priority: P2
paths: frontend/src/__tests__/PaperList.test.tsx, frontend/src/__tests__/paperListStyles.test.ts, docs/test-coverage.md
deps: TASK-040
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test
attempts: 2
branch: workloop/TASK-039
base: d47585e64d4259386d32efcbb510e14c0157c794
created: 2026-12-16
last_failure: 6e7db9e27e29
verified_sha: 60e1a605cf5a
verdict: pass
verdict_sha: 60e1a605cf5a
risk: T1
merged_sha: 4d97b479861c
---
## 目标

- Extend `frontend/src/__tests__/PaperList.test.tsx`:
  - Add `"renders translated title and labels inline in a single title line"`: render a paper with `title`, `translated_title` and multiple labels; assert there is one `.lib-title-line` inside its `.library-table-td-title`, and that the original title, `.library-table-title-translated` and each `.item-label-badge` are all descendants of that line in title → translation → labels order.
  - Add `"keeps label click-to-filter and existing title-cell controls"`: pass `onLabelClick` and `onSelect`; click a label badge and assert `onLabelClick` is called with the label while `onSelect` is not called; assert the badge keeps its `label-color-*` class and the row still renders the star button and tab-open badge alongside the inline cell.
  - Add `"renders translate status indicators inline in the title line"`: use `batchPendingKeys` for one paper and `batchActiveKeys` for another; assert `Waiting...` and `Translating...` status elements are rendered inside `.lib-title-line` while the title remains present. Do not alter the existing error/retry/dismiss markup.
- Extend `frontend/src/__tests__/paperListStyles.test.ts` with:
  - `"keeps translated title and labels inline on one line"`: assert `.library-table-td-title` has `white-space: nowrap`; `.lib-title-line` is `display: flex`, `flex-wrap: nowrap`, `white-space: nowrap`, `min-width: 0`, `max-width: 100%`, `overflow: hidden`; scoped title/translated/labels/status children have `min-width: 0` and `margin-top: 0`; the translated row has the muted separator rule; `.lib-title-line .library-table-title-translated` uses the muted colour.
  - `"truncates inline translated title and labels with ellipsis without growing the table"`: assert `.lib-title-line .lib-translated-text` and scoped label badges have `overflow: hidden`, `text-overflow: ellipsis`, `white-space: nowrap`, badge `max-width` is set, and the labels container has `flex-wrap: nowrap` and `overflow: hidden`; keep existing fixed-table/ellipsis rules and the base `.lib-labels-row` rule assertions passing.
- Update `docs/test-coverage.md` PaperList and paperListStyles rows/counts and scenario descriptions after running the full frontend suite; use the actual vitest `Test Files` / `Tests` output, not guessed numbers.

## AC mapping
AC-1 → frontend/src/__tests__/PaperList.test.tsx::renders translated title and labels inline in a single title line
AC-2 → frontend/src/__tests__/paperListStyles.test.ts::keeps translated title and labels inline on one line
AC-3 → frontend/src/__tests__/PaperList.test.tsx::keeps label click-to-filter and existing title-cell controls
AC-4 → frontend/src/__tests__/PaperList.test.tsx::renders translate status indicators inline in the title line
AC-5 → frontend/src/__tests__/paperListStyles.test.ts::truncates inline translated title and labels with ellipsis without growing the table

## 备注
Use the existing `getRule` / `getDeclaration` helpers in `paperListStyles.test.ts`. Keep the Inbox resize and base `.lib-labels-row` regression assertions unchanged.