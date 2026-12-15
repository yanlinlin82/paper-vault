---
id: TASK-030
title: Add paper list column width allocator
commit_title: Add paper list column width allocator
item: REQ-011
status: merged
priority: P2
paths: frontend/src/paperListLayout.ts, frontend/src/__tests__/paperListLayout.test.ts
deps: -
verify: npm --prefix frontend run test -- src/__tests__/paperListLayout.test.ts
attempts: 2
branch: workloop/TASK-030
base: 1810ee7092032eabba203166b926b522c8f1950e
created: 2026-12-16
last_failure: 043405fa7e33
verified_sha: 7ffc811929d0
verdict: pass
verdict_sha: 7ffc811929d0
risk: T1
merged_sha: 6ab1c3981bed
---
## 目标
Create `frontend/src/paperListLayout.ts` with a pure allocator for the PaperList column set:
- Export column key/options types and a function `computePaperListColumnWidths(availableWidth, options)` returning ordered `{ key, width }` entries.
- Support conditional checkbox, trash Deleted column, and trash Actions column, matching PaperList's rendered columns; never drop or hide a column.
- Fixed columns (num, checkbox, star, pdf, notes, actions) keep sensible widths so icons/numbers are not clipped; flexible columns (title, author, year, journal, added, deleted) have minimum widths and weights.
- Integer widths sum exactly to `availableWidth` when `availableWidth >= minimumTotal` (including 600px for both library and trash views); distribute extra width proportionally by weight above minimums. Below `minimumTotal`, return each column at its minimum.
- Keep constants easy to adjust and document the column order in a comment.

Write `frontend/src/__tests__/paperListLayout.test.ts` covering:
- `fits library columns exactly into 600px with no overflow` (sum === 600, no width below minimum)
- `fits trash columns within 600px and keeps every column` (sum === 600, Deleted/Actions present)
- `keeps all columns at minimum below the minimum total width` (narrow width keeps every key and sensible minimums)
- `distributes extra width proportionally while respecting minimums` (wide width grows title more than year/authors, sum exact, widths at least minimum)
- visibility-flag cases for missing checkbox / no trash actions.

## AC mapping
AC-1 → frontend/src/__tests__/paperListLayout.test.ts::fits library columns exactly into 600px with no overflow
AC-2 → frontend/src/__tests__/paperListLayout.test.ts::fits trash columns within 600px and keeps every column
AC-3 → frontend/src/__tests__/paperListLayout.test.ts::keeps all columns at minimum below the minimum total width
AC-4 → frontend/src/__tests__/paperListLayout.test.ts::distributes extra width proportionally while respecting minimums
## 备注
Do not modify PaperList.tsx or App.css in this card; the next card consumes this module. Run the allocator test with vitest.