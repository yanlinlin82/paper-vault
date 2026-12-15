---
id: TASK-025
title: Wire the reload action to open tabs, labels and inbox entries
commit_title: Refresh open tabs and labels on UI reload
item: REQ-010
status: merged
priority: P1
paths: frontend/src/App.tsx, frontend/src/components/Inbox.tsx, frontend/src/__tests__/Inbox.test.tsx, frontend/src/__tests__/PaperDetail.drafts.test.tsx
deps: TASK-028
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/Inbox.test.tsx src/__tests__/PaperDetail.drafts.test.tsx
attempts: 1
branch: workloop/TASK-025
base: 279103f5413919070d9c4df9572d0c3bcc06b789
created: 2026-12-16
last_failure: 6e7db9e27e29
blocked_at: verify
dec: -
verified_sha: 1ccf16cf15ad
verdict: pass
verdict_sha: 1ccf16cf15ad
risk: T1
merged_sha: da5b46a20d0a
---
## 目标
让 `uiActions.reload` 通过 `runUiReload` 刷新当前页列表、标签列表与样式、已打开标签页及收件箱条目，保持页码/筛选/排序/选择与编辑草稿不变，并仅按 404 关闭标签页。

## AC mapping
AC-10 → frontend/src/__tests__/Inbox.test.tsx::refetches entries when entriesRefreshKey changes
AC-11 → frontend/src/__tests__/PaperDetail.drafts.test.tsx::keeps an unsaved notes draft when the paper is refreshed with the same key

## 备注
- `frontend/src/App.tsx`：
  - 新增 state `inboxEntriesTick` 与 `setInboxEntriesTick`（与现有 `inboxRulesTick` 并列），传给 `<Inbox ... />` 的 `entriesRefreshKey={inboxEntriesTick}`；新增 `currentPageRef`、`selectedKeyRef`（每次渲染同步 `.current`，与现有 `goToPageRef`/`loadPapersRef` 写法一致）与 `uiReloadInFlightRef`。
  - `refreshOpenTabs` 改为委托 `refreshOpenPaperTabs(openTabsRef.current.map((t) => t.key), refreshTabPaper, handleCloseTab)`（依赖 `[refreshTabPaper, handleCloseTab]`），保持逐个 `await`、仅 `null`（404）关闭、`undefined` 保留的语义。
  - `uiActions.reload` 改为：
    - `reloadPage: async (page) => { const result = await goToPageRef.current(page); if (result) { const preserved = selectionToPreserve(selectedKeyRef.current, result.items); if (preserved) manualPreservedSelectionRef.current = preserved; } return result; }` —— 不要用 `loadPapers()`（会回到第 0 页），保留筛选、排序与页码；
    - `reloadTrash: async () => { const result = await loadTrash(); const preserved = selectionToPreserve(selectedKeyRef.current, result); if (preserved) manualPreservedSelectionRef.current = preserved; return result; }`；
    - `reloadStats: () => loadStats()`、`reloadInbox: () => refreshInboxStats()`、`reloadInboxRules: () => setInboxRulesTick((t) => t + 1)`、`reloadInboxEntries: () => setInboxEntriesTick((t) => t + 1)`、`refreshLabels: () => setLabelsRefreshTick((t) => t + 1)`、`refreshLabelStyles: () => refreshLabelStyles()`、`refreshOpenTabs: () => refreshOpenTabs()`；
    - 调用 `runUiReload(scope, currentPageRef.current, actions)` 时置 `uiReloadInFlightRef.current = true`，在 `.finally` 复位；现有按当前页 `papers` 清除 `selectedKey` 的 effect（`manualRefreshInFlightRef.current` 判断处）追加 `|| uiReloadInFlightRef.current`，避免刷新期间误清选择。reload 内不得调用 `setSelectedKey` / `setCheckedKeys` / `setPreviewEditing` / `setPreviewEditFields`，不改变视图、筛选、排序与页码。
  - 保持现有 `uiActions.inbox` 分支语义（`setInboxRulesTick` 等）不变；`uiActions` 其余动作不动。
- `frontend/src/components/Inbox.tsx`：新增可选 prop `entriesRefreshKey?: number`（默认 `0`，注释说明由父组件在 reload `inbox` 时递增以重取条目列表），加入现有条目加载 effect 的依赖数组（与 `refreshTick` 一起）。
- `frontend/src/__tests__/Inbox.test.tsx`：新增 `it("refetches entries when entriesRefreshKey changes", ...)`，参考 `Sidebar.test.tsx` 的 `labelsRefreshKey` 测试：首次渲染等 `fetchInboxEntries` 一次，`rerender` 改变 `entriesRefreshKey` 后断言再次调用。
- 新建 `frontend/src/__tests__/PaperDetail.drafts.test.tsx`：`vi.mock("../api")` 提供 PaperDetail 用到的全部具名导出（`fetchNotes` 返回 `"old note"`，其余按调用返回 `{}`/`[]`/`""` 等最小合法值；必要时 `vi.mock` 掉 `PdfViewer`/`TextViewer`/`AiPanel`/`CitationPanel` 以降低渲染负担），渲染 `PaperDetail`（`paper` 为 `{key:"k1", title:"T", files:[], labels:[], raw_bib:""}`，`view="library"`，`onRefresh={() => {}}`，`active`）；通过 `window.dispatchEvent(new Event("focus-notes"))`（`act` 包裹）切到 Notes 编辑区，输入草稿 `"draft"`；以同一个 `key:"k1"` 但带新 `files`/`title` 的新 `paper` 对象 `rerender`（模拟 `refreshTabPaper` 结果），断言 textarea 仍为 `"draft"` 且 `fetchNotes` 未再次调用。测试名与 AC 一致。
- 不改 `PaperDetail.tsx`（其草稿态 effect 已按 `paper?.key` 依赖）；若发现必须在 PaperDetail 改动，先记录在核查结果中，不要扩宽本卡写边界。