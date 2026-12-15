---
id: TASK-054
title: Refresh allPapers during UI reload
commit_title: Refresh allPapers during UI reload
item: BUG-007
status: merged
priority: P2
paths: frontend/src/uiCommands.ts, frontend/src/uiReload.ts, frontend/src/__tests__/uiCommands.test.ts, frontend/src/__tests__/uiReload.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/uiCommands.test.ts src/__tests__/uiReload.test.ts
attempts: 1
branch: workloop/TASK-054
base: 3337153478284a997844ee2f54ee8fec8abf354d
created: 2026-12-16
verified_sha: 07264281a599
verdict: pass
verdict_sha: 07264281a599
risk: T1
merged_sha: 9d251a63884c
---
## 目标
把 `allPapers`（未过滤的 2000 条缓存）纳入 UI reload 的刷新目标与执行模型，使外部写入/重设 key 后 `ui reload` 能刷新该缓存，供后续 `ui open_paper` 命中新 key。

## AC mapping
AC-4 → frontend/src/__tests__/uiCommands.test.ts::refreshes allPapers for library, trash and all scopes
AC-5 → frontend/src/__tests__/uiReload.test.ts::refreshes allPapers alongside the library reload

## 备注
- `uiCommands.ts`：
  - `ReloadTargets` 新增 `allPapers: boolean`；`reloadTargets` 对 `library`、`trash`、`all` 及未知 scope 返回 `allPapers: true`，对 `stats`、`inbox` 返回 `false`。
  - 不修改 `UiCommandActions` 接口签名；同步更新 `uiCommands.test.ts` 中所有 `toEqual` 的 scope 期望对象（加入 `allPapers`），并新增 `it("refreshes allPapers for library, trash and all scopes", ...)` 断言 library/trash/all/unknown 为 true、stats/inbox 为 false。
- `uiReload.ts`：
  - `UiReloadActions` 新增 `reloadAllPapers(): unknown`；`runUiReload` 在 `targets.allPapers` 为真时通过现有 `run` 隔离调用 `actions.reloadAllPapers()`，失败不阻塞其他来源。
  - `uiReload.test.ts`：`makeActions()` 增加 `reloadAllPapers: vi.fn(async () => undefined)`；更新各 scope 与失败隔离测试的调用期望；新增 `it("refreshes allPapers alongside the library reload", ...)` 断言 `runUiReload("library", 3, actions)` 调用 `reloadAllPapers` 一次、`stats` 范围不调用。
- 不改 `manualRefresh.ts` / `useManualRefresh.ts`（它们已刷新 `allPapers`）；不改 `App.tsx`（由 open-tabs-rekey 卡接线 `reloadAllPapers: () => loadAllPapers()`）。
- 保持 `refreshOpenPaperTabs` 及现有测试 "closes open tabs only when the paper is confirmed missing" 的语义不变（仅 `null` 关闭，`undefined`/异常保留）。