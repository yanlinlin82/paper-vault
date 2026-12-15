---
id: TASK-044
title: Wire LibrarySidebar into App and update docs
commit_title: Wire responsive library sidebar and docs
item: REQ-015
status: merged
priority: P2
paths: frontend/src/App.tsx, frontend/src/test-setup.ts, docs/architecture.md
deps: TASK-043, TASK-042
verify: npm run verify
attempts: 1
branch: workloop/TASK-044
base: 0f3b1e361b9bc7e96bf041ff97a675304c3121c1
created: 2026-12-16
verified_sha: ca13b228aa4a
verdict: pass
verdict_sha: ca13b228aa4a
risk: T1
merged_sha: 87cdbb92ad03
---
## 目标

1. 用参考实现覆盖三个文件：
   - `frontend/src/App.tsx`：抽出 `librarySidebarProps`，library 与 calendar 分支都用 `<LibrarySidebar sidebarProps={librarySidebarProps} width={sidebarWidth} />`，library 分支保留 `MIN_SIDEBAR..MAX_SIDEBAR` 夹取的 `onResize`。
   - `frontend/src/test-setup.ts`：jsdom `window.innerWidth` 默认 1440。
   - `docs/architecture.md`：§4.3 “UI” 列表后新增 “Responsive library layout” 条目。
2. 确认参考中 `App.tsx` 不再直接使用 `ResizableHandle`（由 `LibrarySidebar` 渲染），且 calendar 分支同样使用 `LibrarySidebar`。
3. 运行完整 `npm run verify`，必须通过（含 lint、check-doc-facts、typecheck、backend pytest、frontend vitest、enhancer vitest）。

## AC mapping

AC-22 → frontend/src/__tests__/Sidebar.test.tsx::clicking a label calls onFilterLabel
AC-23 → frontend/src/__tests__/Sidebar.test.tsx::refetches labels when labelsRefreshKey changes
AC-24 → frontend/src/__tests__/Sidebar.test.tsx::collapse all hides sub-labels and expand all brings them back
AC-25 → frontend/src/__tests__/useSidebarWidths.test.ts::persists sidebar width changes
AC-27 → manual: `docs/architecture.md` §4.3 “UI” 列表含 “Responsive library layout” 条目，写明 min/preferred/weight、`COLUMN_HIDE_ORDER`、`useAutoHideLibrarySidebar` 的 sidebar + 6 px + 856 px 阈值、drawer 关闭方式，并说明 `useNarrowPaperLayout`（≤ 899 px）不变
AC-28 → manual: `frontend/src/App.tsx` 的 library 与 calendar 分支均渲染 `LibrarySidebar`（`width={sidebarWidth}`，library 分支保留 `MIN_SIDEBAR..MAX_SIDEBAR` 的 `onResize` 夹取）
AC-29 → manual: 合并全部任务后 `npm run verify` 退出码为 0

## 备注

- 依赖 `table` 与 `sidebar` 卡；本卡是全量验证关卡，前面的卡都合入后再跑。
- `test-setup.ts` 的 1440px 必须保留，否则 `AppInboxTab.test.tsx` 等依赖 docked sidebar 的既有测试会因 1024px 默认视口触发自动隐藏而失败。
- 不改 `docs/architecture.md` 其他章节；新增条目必须以反引号写出的源码路径存在（`check-doc-facts.py` 会检查 `frontend/...` 形式路径，现有条目只写裸文件名，沿用即可）。
- 若 `npm run verify` 失败，只修本卡引入的接线/类型/文档路径问题，不要重设计参考实现。