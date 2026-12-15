---
id: TASK-004
item: REQ-001
status: merged
priority: P1
paths: frontend/src/App.tsx, frontend/src/components/Sidebar.tsx, frontend/src/__tests__/Sidebar.test.tsx
deps: TASK-002, TASK-001
verify: npm --prefix frontend run typecheck && npm run test:frontend
attempts: 1
branch: workloop/TASK-004
base: 0bffc97d8dc1cebbdeb9022be4ecd31595744b94
created: 2026-12-15
verified_sha: fa9715950d19
verdict: pass
verdict_sha: fa9715950d19
risk: T1
merged_sha: da7c3822dedd
---
## 目标
把手动刷新接入 `App`：主标签栏常驻 `RefreshButton`、文库/回收站工具栏按钮和 `r` 快捷键共用 `useManualRefresh`；侧栏标签列表通过 `labelsRefreshKey` 重载；保留当前视图/筛选/页面/选择并处理缺失项。

## AC mapping
AC-4 → frontend/src/__tests__/Sidebar.test.tsx::refetches labels when labelsRefreshKey changes

## 备注
- `Sidebar.tsx`：新增可选 prop `labelsRefreshKey?: number`（默认 `0`），把 `fetchLabels` 所在 effect 的依赖改为 `[stats, refreshTick, labelsRefreshKey]`。`Sidebar.test.tsx` 新增测试：首次渲染等待 `fetchLabels` 调用一次，`rerender` 改变 `labelsRefreshKey` 后断言再次调用（用 `vi.mocked(fetchLabels)` 或现有 mock 模式）。
- `App.tsx`：
  - 新增 `labelsRefreshTick` state，并把 `labelsRefreshKey={labelsRefreshTick}` 传给现有的三个 `<Sidebar ...>` 实例（calendar / inbox / library 分支）。
  - 使用 `useManualRefresh` 组装 `reloadPage: (page) => goToPage(page)`（返回刷新后的 `{items,total}`）、`reloadTrash`、`reloadAllPapers`、`reloadStats`、`refreshLabelStyles`、`refreshLabels: () => setLabelsRefreshTick(t => t + 1)`、`refreshOpenTabs`、`paperExists`、当前 `view/currentPage/selectedKey/checkedKeys` 与 `onSelectionChange`（更新 `selectedKey`、`checkedKeys`）。不要用 `loadPapers()`（会重置到第 0 页）。
  - `loadTrash` 改为返回 `Promise<Paper[] | null>`：成功返回 `data`，失败仍走现有 `setTrashPapers([])` 并返回 `null`。其他现有调用方忽略返回值即可。
  - `refreshTabPaper` 可返回 `Promise<Paper | null | undefined>`（成功返回 `p`，`fetchPaper` 返回 `null` 表示 404，捕获异常返回 `undefined` 保持旧标签页）；自建 `refreshOpenTabs` 遍历 `openTabsRef.current`，对确认 404 的标签调用 `handleCloseTab`，网络错误不关闭；注意处理函数定义顺序（可放在 `handleCloseTab` 之后）。
  - 现有按当前页 `papers` 清除 `selectedKey` 的 effect：手动刷新由 `runManualRefresh` 以后端 `paperExists` 判定缺失，若选中论文仍存在但已不在当前页（外部新增/排序变化导致移位），不能被该 effect 误清。可用 ref（记录最近一次手动刷新确认保留的 key，在下一次 `papers` 更新时跳过清除）或在 effect 中额外检查 `allPapers`/显式验证结果；筛选切换等原有清除行为保持不变。
  - 交互入口：
    - `app-tab-trailing` 中、齿轮菜单按钮前常驻 `<RefreshButton onRefresh={handleManualRefresh} refreshing={manualRefreshing} className="app-tab-refresh" title="Refresh from backend (r)" />`（所有视图与论文标签页可见）；
    - 文库工具栏现有 `Refresh` 按钮 `onClick` 改为 `handleManualRefresh`、`disabled={manualRefreshing}`、更新 title 说明会重载论文/标签/样式；把该按钮移出 `view !== "trash"` 条件（回收站也显示），`+ Add` 等仍保持原条件；
    - 键盘 `r` 分支改为 `void handleManualRefresh()`，依赖数组加入该回调（快捷键帮助对话框已有“Refresh current view”，无需改）。
  - `handleRefreshAll` 保持原样供写操作后的回调使用（仍回第 0 页）；不要把 `uiActions.reload` 改成手动刷新。
- 本卡不改 `manualRefresh.ts` / `useManualRefresh.ts` / `RefreshButton.tsx`；若发现 core 接口不足，先在核查中记录而不是在本卡扩宽写边界。
- 手动冒烟：在文库某页选中论文并套筛选后，外部修改 `data/labels.json` 颜色与某论文标签，点标签栏 Refresh，确认当前页/筛选/选中项不变、标签树与行颜色更新；再外部删除该选中论文后刷新，确认选中被清、其打开标签页被关闭。