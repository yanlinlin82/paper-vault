---
id: TASK-051
title: Reconcile open tabs after external re-key
commit_title: Prune stale open tabs after external re-key
item: BUG-007
status: merged
priority: P2
paths: frontend/src/openTabs.ts, frontend/src/App.tsx, frontend/src/useTabs.ts, frontend/src/__tests__/openTabs.test.ts, frontend/src/__tests__/useTabs.test.ts, docs/agent-interfaces.md, docs/architecture.md
deps: TASK-053, TASK-054
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/openTabs.test.ts src/__tests__/useTabs.test.ts && npm run check:docs
attempts: 2
branch: workloop/TASK-051
base: 6102d70a68ff0cea8cdcf95af856be53dce45416
created: 2026-12-16
last_failure: 6e7db9e27e29
verified_sha: 2d96a62dfcf7
verdict: pass
verdict_sha: 2d96a62dfcf7
risk: T1
merged_sha: aedfa18535af
---
## 目标
把打开标签页的刷新、恢复与重新打开统一到"确认 404 关闭、网络错误保留"的语义；在标签恢复完成后清理失效旧 key；`ui reload` 刷新 `allPapers`，`ui open_paper` 对新 key 先查缓存再按需拉取详情后打开，而不是静默落到 locate 分支；合并列表数据时过滤旧缓存里的 `(files)` 占位行。

## AC mapping
AC-6 → frontend/src/__tests__/uiReload.test.ts::closes open tabs only when the paper is confirmed missing
AC-7 → frontend/src/__tests__/useTabs.test.ts::reports restored after Electron UI state resolves
AC-8 → frontend/src/__tests__/openTabs.test.ts::fetches a paper missing from the cache when opening it
AC-9 → frontend/src/__tests__/openTabs.test.ts::replaces cached placeholder files when all papers refresh

## 备注
- `useTabs.ts`：`TabsState` 增加 `restored: boolean` 并返回现有 `restored` 状态；不改变 localStorage/Electron 存储格式或恢复/保存逻辑。`useTabs.test.ts` 新增 `it("reports restored after Electron UI state resolves", ...)`：初始 `restored === false`，Electron restore 完成后为 `true`。
- 新建 `frontend/src/openTabs.ts`：
  - `mergeTabPaper(tab: OpenTabInfo, listPaper: Paper): OpenTabInfo`：用 `paperDetailUtils.ts` 的 `displayFiles` 过滤 `tab.paper?.files` 与 `listPaper.files`；保留 tab 已有的非空真实文件列表，否则使用列表文件列表；保留 tab 的 display title（仅当 `listPaper.title` 非空时更新）并合并 paper。`openTabs.test.ts` 新增 `it("replaces cached placeholder files when all papers refresh", ...)` 覆盖旧缓存 `[(files)]` 被列表数据替换、真实 tab files 被保留。
  - `resolveOpenPaper(key: string, cached: Paper | undefined, fetchPaperFn: (key: string) => Promise<Paper | null>): Promise<Paper | null>`：有缓存立即返回；否则调用 `fetchPaperFn(key)`，异常按 `null` 处理（调用方回退 locate）。`openTabs.test.ts` 新增 `it("fetches a paper missing from the cache when opening it", ...)`（未缓存 key 返回新 key paper、不调用 fetch for cached key）以及 404/异常返回 null 的断言。
- `App.tsx`：
  - 从 `useTabs` 解构 `restored`；把当前挂载 effect 中对 `openTabsRef.current` 的裸 `refreshTabPaper` 循环拆分为：挂载数据加载 effect（`loadAllPapers` / `loadStats`）与 `restored` 门控 effect（`restored === true` 时 `await refreshOpenTabs()`），确保 Electron 异步恢复出的旧标签也走 404 清理。
  - 将 `handleRefreshAll`、`handleBatchDownloadDone` 中的 `for (const t of openTabsRef.current) refreshTabPaper(t.key)` 改为 `await refreshOpenTabs()`（并补齐依赖数组）；`handleOpenPaper` 调用的 `refreshTabPaper` 若返回 `null` 也通过 `handleCloseTab` 关闭（必要时调整 `handleCloseTab` 定义顺序或使用回调 ref，避免未定义依赖）。`refreshTabPaper` 本身保持返回 `null`（404）/`undefined`（网络错误）的契约。
  - `uiActions.reload` 的 `runUiReload` actions 增加 `reloadAllPapers: () => loadAllPapers()`；`uiActions.openPaper` 调用异步 `handleOpenPaperByKey`。
  - `handleOpenPaperByKey` 改为 `async`：用 `resolveOpenPaper(key, allPapers.find(...), fetchPaper)` 解析；有 paper 则 `handleOpenPaper(paper)`，否则保持现有 `handleLocateInLibrary(key)` 回退。不要改变 `handleOpenPaper` 的打开/激活/touch 行为。
  - 标题同步 effect 改用 `mergeTabPaper(tab, p)`，防止旧持久化缓存里的 `(files)` 占位行覆盖或回流。
  - 不改变 `PaperDetail` 草稿、当前视图/筛选/排序/页码与手动刷新选择校验规则。
- 文档：在 `docs/agent-interfaces.md` §7.7/§7.8 与 `docs/architecture.md` §4.8 补充说明 `ui reload` 刷新 `allPapers`、恢复后确认 404 关闭旧标签、`open_paper` 缓存未命中先拉详情再打开；确保 `npm run check:docs` 通过。