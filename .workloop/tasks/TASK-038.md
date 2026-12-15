---
id: TASK-038
title: Test Inbox active tab and sidebar visibility in App
commit_title: Test Inbox tab state and sidebar visibility
item: BUG-004
status: merged
priority: P2
paths: frontend/src/__tests__/AppInboxTab.test.tsx
deps: TASK-037
verify: npm --prefix frontend run test -- src/__tests__/AppInboxTab.test.tsx && npm --prefix frontend run typecheck
attempts: 1
branch: workloop/TASK-038
base: 72246429efe1fea5465517c7da7a568ed85a5b94
created: 2026-12-16
last_failure: 3b3640961a28
blocked_at: verify
dec: -
verified_sha: a2c5c5ab79a9
verdict: pass
verdict_sha: a2c5c5ab79a9
risk: T1
merged_sha: 55fc95b23c98
---
## 目标
新增 App 级前端组件测试，实际渲染 `<App />` 验证 Inbox 视图下 Inbox tab 激活、Paper Vault tab 取消激活、Library 侧栏不渲染且 Inbox 占满内容区；返回 Library 后 Paper Vault tab 与侧栏/列表筛选控件恢复；Inbox 未读徽标、未读/归档计数、归档切换、日历切换与预览面板开关保持工作。

## AC mapping
AC-1 → frontend/src/__tests__/AppInboxTab.test.tsx::activates the Inbox tab and deactivates the Paper Vault tab
AC-2 → frontend/src/__tests__/AppInboxTab.test.tsx::hides the Library sidebar and gives Inbox the full content width
AC-3 → frontend/src/__tests__/AppInboxTab.test.tsx::restores the Paper Vault tab and Library sidebar when switching back to Library
AC-4 → frontend/src/__tests__/AppInboxTab.test.tsx::keeps Inbox counts, archived switch, calendar toggle, preview toggle and unread badge wired
AC-5 → frontend/src/__tests__/AppInboxTab.test.tsx::leaves Library list and filter controls available after returning from Inbox

## 备注
- 新建 `frontend/src/__tests__/AppInboxTab.test.tsx`（vitest + jsdom + `@testing-library/react` + `@testing-library/user-event`），测试名必须与上面 AC mapping 完全一致。
- 由于 `App.tsx` 模块顶部的 `const initialURL = parseHash()` 在 import 时求值，测试在每个用例前设置 `window.location.hash = "#all"`（或空 hash）、`localStorage.clear()`、把 `window.electronAPI` 重置为 `{ apiUrl: "/api", scaleFactor: 1 }`；`afterEach` 调用 testing-library 清理并恢复 hash/electronAPI，避免用例间串扰。
- Mock 策略：
  - `vi.mock("../api", ...)`：为 App 及直接调用的函数提供 resolved 默认值，至少包括 `fetchPapers`（返回 `{ items: [], total: 0 }` 形状）、`fetchStats`（`{ total: 0, by_type: {}, by_year: {}, starred: 0, unlabeled: 0, recent_added: 0, recent_read: 0 }`）、`fetchTrashStats`（`{ total: 0 }`）、`fetchInboxStats`（返回可区分的 `{ total: 0, unread: 3, inbox_total: 0, archived_total: 2 }`）、`fetchConfig`（`{ pubmedDataDir: "", canOpenFolder: false, version: "test" }`）、`fetchReindexProgress`（`{ status: "idle" }`）、`fetchCitationRefreshProgress`（`{ status: "idle" }`）、`fetchLabels`（`[]`）、`fetchPapers` 的其他后台调用；其他 App 挂载/交互用到的 API 也给出安全 resolved 值。
  - `vi.mock("../useUiCommandChannel", () => ({ useUiCommandChannel: vi.fn() }))`，避免长轮询/快照上报导致测试挂起；如不 mock 该模块，`pollUiCommand` 必须返回永不 resolve 的 Promise，不能立即返回 `null` 造成 while 循环死转。
  - 用轻量 stub 替换重子组件：
    - `../components/Sidebar` → `<aside className="sidebar" data-testid="library-sidebar">Library sidebar</aside>`，用于断言 Inbox 中不渲染、Library 中渲染；
    - `../components/Inbox` → stub 读取并显示 props：`archivedView`（`data-testid="inbox-view"`）、`unreadCount`（`data-testid="inbox-unread-count"`）、`archivedCount`（`data-testid="inbox-archived-count"`）、`detailVisible`（`data-testid="inbox-detail-visible"`），并提供按钮：`Archived view` 调用 `props.onArchivedViewChange?.("archived")`、`Toggle calendar` 调用 `props.onCalendarToggle?.()`、`Toggle preview` 调用 `props.onToggleDetail?.()`；保留 className `library-main-area` 由 App 自身提供，stub 根节点可用 `.inbox-page`；
    - `../components/CalendarView` → `<div className="calendar-view"><button onClick={() => props.onViewPapers?.()}>Back to Inbox</button></div>`；
    - `../components/PaperList` → `<div className="library-table" data-testid="library-list" />`；`../components/PaperDetail` → `<div className="paper-tab-pane-stub" />`；避免加载真实表格/PDF 逻辑。其他未用到的弹窗/Agent 不用 mock（默认关闭）。
- 断言要点：
  - AC-1：初始 Library 时 `.app-tab-home` 有 `active`，无 `.app-tab-inbox.active`；点击 `getByRole("button", { name: "Inbox" })` 后 `.app-tab-inbox` 有 `active` 且按钮有 `aria-current="page"`，home 的 `.app-tab-home` 不再有 `active`，且页面中没有其他带 `active` 的 `.app-tab-wrap`（没有论文 tab 的测试场景下）。
  - AC-2：Inbox 时 `queryByTestId("library-sidebar")` / `queryByRole("complementary")` 为 null，`document.querySelector(".resize-handle")` 为 null；`.library-main-area` 存在且其父元素为 `.app-body-main`；同时断言 Inbox stub 存在（`#inbox` hash 或 `.inbox-page`）。可用 `expect(sidebarEl).not.toBeInTheDocument()` 与 `expect(mainArea.parentElement).toHaveClass("app-body-main")` 作为无布局环境下的“占满可用宽度”结构断言。
  - AC-3：从 Inbox 点击 `getByRole("button", { name: /Paper Vault/i })` 后，`.app-tab-home` 恢复 `active`，`.app-tab-inbox` 不再 active 且按钮无 `aria-current`，`library-sidebar` 与 `.library-main-area .library-table`（或被 stub 的 list）存在，`.inbox-page` 不再存在。
  - AC-4：点击 Inbox 后等待 mock 统计生效，断言 InboxNavButton 的 `.app-tab-badge` 显示 `3` 且 `aria-label="3 unread"`；Inbox stub 显示 unread=3、archived=2、detailVisible=false；点击 `Toggle preview` 后 detailVisible=true；点击 `Archived view` 后 `data-testid="inbox-view"` 为 `archived`（hash 变为 `#inbox-archived`），此时仍无 sidebar 且 Inbox tab 仍 active；点击 `Toggle calendar` 后 `.calendar-view` 出现仍无 sidebar，点击 `Back to Inbox` 回到 Inbox 且仍未渲染 sidebar。
  - AC-5：返回 Library 后断言搜索输入框 `getByPlaceholderText("Search all papers...")` 存在、`library-sidebar` 存在、`library-list` 存在，且没有 `.inbox-page`；确认 Inbox 视图没有改动 Library 列表/筛选工具栏。
- 不要修改任何产品代码或 `App.tsx`；若实现需要额外 API 函数在 App 挂载时调用，只在测试的 `../api` mock 中补充 resolved 值，不要放宽断言。完成后运行卡片 `verify` 命令（新测试 + frontend typecheck）。