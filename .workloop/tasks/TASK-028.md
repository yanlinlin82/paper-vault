---
id: TASK-028
title: Extend reloadTargets and add the pure UI reload helper
commit_title: Add reload targets and UI reload helper
item: REQ-010
status: merged
priority: P1
paths: frontend/src/uiCommands.ts, frontend/src/uiReload.ts, frontend/src/__tests__/uiCommands.test.ts, frontend/src/__tests__/uiReload.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/uiCommands.test.ts src/__tests__/uiReload.test.ts
attempts: 1
branch: workloop/TASK-028
base: e64396ca3d1db089f5d0bf20d918303d4c945aa2
created: 2026-12-16
verified_sha: 52706ca3096c
verdict: pass
verdict_sha: 52706ca3096c
risk: T1
merged_sha: 0f05c0e6e7c8
---
## 目标
让 `reloadTargets` 表达标签与已打开标签页的刷新需求，并用纯函数模块 `uiReload.ts` 承载按 scope 执行刷新、只按 404 关闭标签页以及选择保留判定，便于单元测试。

## AC mapping
AC-4 → frontend/src/__tests__/uiCommands.test.ts::refreshes open tabs and labels for library, trash and all scopes
AC-5 → frontend/src/__tests__/uiReload.test.ts::reloads the current page, labels, label styles and open tabs for library writes
AC-6 → frontend/src/__tests__/uiReload.test.ts::reloads inbox stats, rules and entries for inbox writes
AC-7 → frontend/src/__tests__/uiReload.test.ts::keeps every source isolated when one reload callback fails
AC-8 → frontend/src/__tests__/uiReload.test.ts::closes open tabs only when the paper is confirmed missing
AC-9 → frontend/src/__tests__/uiReload.test.ts::preserves a selection that moved off the reloaded page

## 备注
- `frontend/src/uiCommands.ts`：
  - `ReloadTargets` 增加 `labels: boolean` 与 `openTabs: boolean`（`labels` 同时代表侧栏标签列表与标签徽章/行文字样式）。
  - `reloadTargets`：`library` → `{library:true, trash:false, stats:true, inbox:false, labels:true, openTabs:true}`；`trash` → `{library:false, trash:true, stats:true, inbox:false, labels:true, openTabs:true}`；`stats` 与 `inbox` 的 `labels`、`openTabs` 为 `false`；`default`（`all`/未知）= 全 `true`。更新注释说明为何 `library`/`trash` 连带刷新标签、样式与已打开标签页。
- 新建 `frontend/src/uiReload.ts`：
  - `export interface UiReloadActions { reloadPage(page: number): unknown; reloadTrash(): unknown; reloadStats(): unknown; reloadInbox(): unknown; reloadInboxRules(): unknown; reloadInboxEntries(): unknown; refreshLabels(): unknown; refreshLabelStyles(): unknown; refreshOpenTabs(): unknown; }`
  - `export async function runUiReload(scope: string, currentPage: number, actions: UiReloadActions): Promise<void>`：`targets = reloadTargets(scope)`；`library` → `reloadPage(currentPage)`（保持当前页码，不回到第 0 页）；`trash` → `reloadTrash()`；`stats` → `reloadStats()`；`labels` → `refreshLabels()` 与 `refreshLabelStyles()`；`openTabs` → `refreshOpenTabs()`；`inbox` → `reloadInbox()`、`reloadInboxRules()`、`reloadInboxEntries()`。每个回调调用都单独隔离（同步抛错或返回的 Promise reject 都吞掉，不阻断其他来源），最后 `await` 全部已触发的 Promise。接口不包含任何选择/筛选/草稿 mutator。
  - `export async function refreshOpenPaperTabs(keys: string[], refreshTab: (key: string) => Promise<Paper | null | undefined>, closeTab: (key: string) => void): Promise<void>`：逐个 `await refreshTab(key)`；仅当结果为 `null`（确认 404）时 `closeTab(key)`；`undefined`（网络错误）或返回 paper（成功）时保留标签页。
  - `export function selectionToPreserve<T extends { key: string }>(selectedKey: string | null, refreshed: T[] | null): { key: string; papers: T[] } | null`：`selectedKey` 为空或 `refreshed` 为 null 或刷新结果仍包含该 key 时返回 null；否则返回 `{key: selectedKey, papers: refreshed}`，供 App 复用 `manualPreservedSelectionRef` 的 identity 检查。
- `frontend/src/__tests__/uiCommands.test.ts`：更新现有 `reloadTargets` 断言加入 `labels`/`openTabs` 字段，并新增 `it("refreshes open tabs and labels for library, trash and all scopes", ...)` 覆盖 `library`/`trash`/`all` 为 true、`stats`/`inbox` 为 false。
- 新建 `frontend/src/__tests__/uiReload.test.ts`，用 `vi.fn` 构造 `UiReloadActions`，覆盖：`library` 调用 `reloadPage(3)`、`reloadStats`、`refreshLabels`、`refreshLabelStyles`、`refreshOpenTabs` 且不调用 `reloadTrash`/inbox 回调；`trash` 调用 `reloadTrash` 与标签/样式/标签页；`inbox` 只调用 inbox 三个回调且不调用 `reloadPage`/`refreshOpenTabs`；某个回调 reject 或同步抛错时其余来源仍被调用且 `runUiReload` 不 reject；`refreshOpenPaperTabs` 对 `null` 调用 `closeTab`、对 `undefined` 与 paper 不调用；`selectionToPreserve` 的迁移/仍在列表/无选择/刷新失败分支。测试名与 item 的 AC 名称逐字一致。
- 本卡不改 `App.tsx`、`Inbox.tsx` 与 `manualRefresh.ts`。