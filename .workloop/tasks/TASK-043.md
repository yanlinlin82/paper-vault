---
id: TASK-043
title: PaperList skips dropped column headers and cells
commit_title: Hide dropped table columns and cells
item: REQ-015
status: merged
priority: P2
paths: frontend/src/components/PaperList.tsx, frontend/src/__tests__/PaperList.test.tsx
deps: TASK-041
verify: npm --prefix frontend run test -- src/__tests__/PaperList.test.tsx
attempts: 2
branch: workloop/TASK-043
base: acb95e8e2f570dde64a9e30bdbd3c3e262f59e15
created: 2026-12-16
last_failure: 7d8d0330b574
verified_sha: 91fdf210c240
verdict: pass
verdict_sha: 91fdf210c240
risk: T1
merged_sha: 723cc5e2a943
---
## 目标

用参考实现覆盖两个文件，不做改动：

- `cp -a /tmp/pv-responsive-layout/files/frontend/src/components/PaperList.tsx frontend/src/components/PaperList.tsx`
- `cp -a /tmp/pv-responsive-layout/files/frontend/src/__tests__/PaperList.test.tsx frontend/src/__tests__/PaperList.test.tsx`

效果：`PaperList` 从 `computePaperListColumnWidths` 的结果构造 `visibleColumns`，`COLUMNS` 表头按 `COLUMN_KEY_BY_SORT` 过滤，`deleted` 表头与 `author` / `year` / `journal` / `added` / `deleted` 行单元格用 `showColumn(...)` 跳过；jsdom 默认 600px 下 library 为 7 列（num, checkbox, star, title, year, pdf, notes），trash 为 7 列并保留 Actions。

## AC mapping

AC-9 → frontend/src/__tests__/PaperList.test.tsx::skips the cells of dropped columns so rows match the header
AC-10 → frontend/src/__tests__/PaperList.test.tsx::renders a colgroup with one col per visible column

## 备注

- 依赖 `layout` 卡（新分配器的 preferred width / 丢列逻辑）。
- `PaperList.test.tsx` 的期望列数从 10/12 改为 7/7，这是参考实现自带的改动，不要回退。
- 不改 `PaperList` 的排序、选择、右键菜单、快捷键逻辑；不触碰 `paperListLayout.ts`。