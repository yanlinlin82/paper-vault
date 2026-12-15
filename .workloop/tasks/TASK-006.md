---
id: TASK-006
title: Whitelist open-tabs and active-tab-id UI state keys
item: BUG-001
status: merged
priority: P1
paths: shared/runtime.ts, frontend/src/__tests__/runtime.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/runtime.test.ts
attempts: 1
branch: workloop/TASK-006
base: 5b8ee7c791caaafa9bd3e9ea8d53c89dcced45dc
created: 2026-12-15
verified_sha: 6d56d89886f9
verdict: pass
verdict_sha: 6d56d89886f9
risk: T1
merged_sha: e28a6b51de66
---
## 目标
在 `shared/runtime.ts` 的 `UI_STATE_KEYS` 中加入 `open-tabs` 与 `active-tab-id`，使 Electron 的 `save-ui-state` / `load-ui-state` 接受这两个键，并补充白名单测试。

## AC mapping
AC-1 → frontend/src/__tests__/runtime.test.ts::accepts open-tabs and active-tab-id as UI state keys

## 备注
- `shared/runtime.ts`：把 `"open-tabs"` 和 `"active-tab-id"` 加入 `UI_STATE_KEYS`，与现有 `preview-panel-*`、`sidebar-collapsed` 同风格（kebab-case）。不要改动 `isUiStateKey` 逻辑或其他常量。
- `frontend/src/__tests__/runtime.test.ts`：在 `isUiStateKey` 的 describe 中新增测试 `accepts open-tabs and active-tab-id as UI state keys`，断言 `isUiStateKey("open-tabs")` 与 `isUiStateKey("active-tab-id")` 均为 `true`。
- 同时把这两个 key 加入已有的 `accepts every key the renderer persists` 测试的 key 列表，保持"全部白名单键"覆盖；`rejects unknown and prototype-pollution keys` 保持不变。
- 不要修改 `electron/main.ts` 或 `electron/preload.js`——它们已通过 `isUiStateKey` 复用白名单。