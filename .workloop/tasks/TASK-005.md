---
id: TASK-005
title: Persist and restore tabs through Electron UI state
item: BUG-001
status: merged
priority: P1
paths: frontend/src/useTabs.ts, frontend/src/__tests__/useTabs.test.ts
deps: TASK-006
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/useTabs.test.ts
attempts: 1
branch: workloop/TASK-005
base: ecaa3f7c5feb6e736e00438b89ad9b3392bb71a9
created: 2026-12-15
verified_sha: c1e6a1587742
verdict: pass
verdict_sha: c1e6a1587742
risk: T1
merged_sha: 887466a24908
---
## 目标
让 `useTabs` 通过 Electron UI state IPC 异步恢复并持久化 `openTabs` 与 `activeTabId`：恢复前不写回初始状态，无 IPC 状态时迁移已有 localStorage 标签，无 `electronAPI` 时保留 localStorage 回退，并处理非法/空载荷。

## AC mapping
AC-2 → frontend/src/__tests__/useTabs.test.ts::restores tabs and the active tab from Electron UI state
AC-3 → frontend/src/__tests__/useTabs.test.ts::does not save the initial state before Electron restore resolves
AC-4 → frontend/src/__tests__/useTabs.test.ts::migrates localStorage tabs to Electron when no UI state exists
AC-5 → frontend/src/__tests__/useTabs.test.ts::persists tab and active-tab changes to Electron and localStorage
AC-6 → frontend/src/__tests__/useTabs.test.ts::falls back to localStorage when electronAPI is unavailable
AC-7 → frontend/src/__tests__/useTabs.test.ts::ignores malformed Electron tab state and keeps localStorage
AC-8 → frontend/src/__tests__/useTabs.test.ts::treats an empty saved tab array as authoritative over localStorage

## 备注
- IPC key 常量放在 `useTabs.ts`：`OPEN_TABS_KEY = "open-tabs"`、`ACTIVE_TAB_KEY = "active-tab-id"`。localStorage 继续通过 `appUtils.ts` 现有 `loadOpenTabs/saveOpenTabs/loadActiveTabId/saveActiveTabId` 读写（键名不变，不要修改 `appUtils.ts`）。
- 初始状态保持现有同步初始化逻辑（从 localStorage 读取，保证首屏与回退可用）。新增 `const [restored, setRestored] = useState(false)`。
- 恢复 effect（deps `[]`；用 `useRef` 固定挂载时的 `initialSelectedKey`，避免 URL hash 变化重复触发）：
  - `const api = window.electronAPI; if (!api?.loadUiState) { setRestored(true); return; }`（无 Electron API 时立即进入 localStorage 回退模式）。
  - 并行调用 `api.loadUiState(OPEN_TABS_KEY)` 与 `api.loadUiState(ACTIVE_TAB_KEY)`；若 Promise 拒绝，均按 `null` 处理。用 `cancelled` 标记在卸载后不再 setState。
  - 解析 `open-tabs`：非数组（含 `null`/`undefined`/字符串/对象/数字）→ `null` 表示"无 IPC 状态"；数组（含 `[]`）→ 逐项保留对象且 `key` 为非空字符串的条目，`title` 非非空字符串时回退为 `key`，其余字段（如缓存 `paper`）用展开保留。`[]` 是有效保存状态，必须覆盖 localStorage（用户关闭了全部标签）。
  - 解析 `active-tab-id`：非空字符串才有效，否则 `null`。
  - `nextTabs = ipcTabs ?? 挂载时的 localStorage tabs`。
  - `nextActive` 解析顺序：IPC active（`"library"` 或存在于 `nextTabs`）→ 挂载时 localStorage active（同样校验）→ 挂载时 `initialSelectedKey`（存在于 `nextTabs`）→ `"library"`。
  - 批量调用 `setOpenTabs(nextTabs)`、`setActiveTabId(nextActive)`、`setRestored(true)`；若 tabs/active 值未变，`restored` 变化仍会触发下列持久化 effect，从而完成迁移。
- 持久化 effect（两个，各自依赖 `[openTabs, restored]` 与 `[activeTabId, restored]`）：
  - `if (!restored) return;` —— 恢复完成前绝不写 localStorage/IPC，确保初始空状态不会覆盖已保存状态。
  - 始终 `saveOpenTabs(openTabs)` / `saveActiveTabId(activeTabId)`；并在 `window.electronAPI?.saveUiState?.(OPEN_TABS_KEY, openTabs)` / `saveUiState(ACTIVE_TAB_KEY, activeTabId)` 存在时调用（不 await、不抛错）。
  - 当 IPC 无保存状态时，恢复后 effect 会把 localStorage 初始 tab 列表与 active id 写入 IPC（即迁移）；IPC 有状态时则把恢复结果镜像回 localStorage。
- 不要修改 `App.tsx`、`Sidebar.tsx`、`electron/*`，也不要改变 `useTabs` 返回字段（`openTabs, setOpenTabs, activeTabId, setActiveTabId, openTabsRef`）。
- 测试 `frontend/src/__tests__/useTabs.test.ts`：
  - `beforeEach` 清空 `localStorage` 并把 `(window as any).electronAPI` 重置为 `{ apiUrl: "/api", scaleFactor: 1 }`（`test-setup.ts` 中该属性 writable 但非 configurable，赋值新对象即可，参考 `usePreviewPanelPrefs.test.ts`）。
  - 添加 helper `setElectronApi(loadUiState)`：写入 `{ apiUrl: "/api", scaleFactor: 1, loadUiState, saveUiState: vi.fn() }` 并返回 `saveUiState` mock。
  - AC-2：localStorage 写入不同的旧值（或为空），`loadUiState` 按 key 返回保存的 tabs 与 active id；`renderHook` 后 `waitFor` 断言状态为 IPC 值，且 localStorage 被同步为 IPC 值。
  - AC-3：用 deferred Promise 控制 `loadUiState`；渲染后断言 `saveUiState` 尚未被调用；resolve 保存值后断言状态恢复且之后才出现保存调用。
  - AC-4：localStorage 预置 tabs 与 active id，`loadUiState` 对两键都返回 `null`；`renderHook` 后 `waitFor` 断言 `saveUiState` 被以 `("open-tabs", tabs)` 和 `("active-tab-id", id)` 调用，且状态保持 localStorage 值。
  - AC-5：IPC 返回已保存值，恢复完成后 `act` 调用 `setOpenTabs([tab("x")])` 与 `setActiveTabId("x")`，断言 `loadOpenTabs()`/`loadActiveTabId()` 与 `saveUiState` 均收到新值。
  - AC-6：不提供 `loadUiState`/`saveUiState` 的 `electronAPI`；localStorage 预置值能加载，`act` 修改后仍写入 localStorage，不抛错。
  - AC-7：`loadUiState("open-tabs")` 返回 `"not-an-array"`、active 返回 `42`；localStorage 预置值被保留并迁移到 `saveUiState`。
  - AC-8：localStorage 有 tabs，IPC 返回 `[]` 与 `"library"`；恢复后 `openTabs` 为 `[]`、`activeTabId` 为 `"library"`，localStorage 同步为 `[]`。
  - 保留现有全部测试（无 `loadUiState` 时默认走 localStorage 回退，应继续通过）。