---
id: TASK-040
title: Inline translated title and labels in PaperList
commit_title: Inline translated titles and labels in rows
item: REQ-013
status: merged
priority: P2
paths: frontend/src/components/PaperList.tsx, frontend/src/App.css
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/PaperList.test.tsx src/__tests__/paperListStyles.test.ts
attempts: 1
branch: workloop/TASK-040
base: cb30dde0ec9f9cd48df11a07d488f0ee67389f92
created: 2026-12-16
verified_sha: 5cea162febd5
verdict: pass
verdict_sha: 5cea162febd5
risk: T1
merged_sha: 380be9d88ef3
---
## 目标

- In `frontend/src/components/PaperList.tsx`, wrap all children of `<td className="library-table-td-title">` in one `<div className="lib-title-line">` and keep the existing child order/classes: `.lib-title-row` (tab-open badge + title text), translate status blocks (waiting / translating / error with Retry and dismiss), the `.lib-translated-row` result and the `.lib-labels-row` badges. Keep all `onClick` handlers, `e.stopPropagation()`, label colour classes, active-label filtering, tooltip text and `star` column untouched.
- Keep the result translation and labels as siblings inside `.lib-title-line`, after the original title, with no separate block rows; render the labels wrapper inline inside the line (e.g. `<span className="lib-labels-row">`) while preserving the same badge DOM.
- In `frontend/src/App.css`, set `.library-table-td-title` to `white-space: nowrap` (keeping `overflow: hidden; min-width: 0`) and add scoped rules:
  - `.lib-title-line { display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; min-width: 0; max-width: 100%; overflow: hidden; white-space: nowrap; }`
  - `.lib-title-line .lib-title-row { flex: 0 1 auto; min-width: 0; }`
  - `.lib-title-line .lib-translated-row { flex: 0 1 auto; min-width: 0; margin-top: 0; border-left: 1px solid var(--border-color); padding-left: 6px; }`
  - `.lib-title-line .library-table-title-translated { color: var(--text-secondary); }` (keep the base font-size/line-height look)
  - `.lib-title-line .lib-translated-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`
  - `.lib-title-line .inbox-translate-status { flex: 0 1 auto; min-width: 0; margin-top: 0; white-space: nowrap; }` and keep retry/dismiss buttons non-shrinking.
  - `.lib-title-line .lib-labels-row { flex: 0 1 auto; display: flex; flex-wrap: nowrap; min-width: 0; max-width: 100%; margin-top: 0; overflow: hidden; white-space: nowrap; }`
  - `.lib-title-line .lib-labels-row .item-label-badge { flex: 0 1 auto; min-width: 0; max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }`
- Leave the base `.lib-labels-row` rule intact for Inbox and AddToLibraryDialog. Do not change the table's fixed layout, column allocator, other cells or Inbox CSS.

## AC mapping
AC-6 → tests/e2e/electron/electron.e2e.spec.ts::narrow library view has no horizontal scrollbar

## 备注
The Electron e2e test is an existing regression check; no e2e file changes are planned. The title cell itself must stay single-line at normal and narrow widths with translation and labels both present.