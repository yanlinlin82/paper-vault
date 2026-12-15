---
id: TASK-022
title: Add internal Unread/Archived switch to the Inbox workspace
item: REQ-009
status: merged
priority: P2
paths: frontend/src/inboxNav.ts, frontend/src/components/Inbox.tsx, frontend/src/components/Inbox.css, frontend/src/App.tsx, frontend/src/__tests__/inboxNav.test.ts, frontend/src/__tests__/Inbox.test.tsx, frontend/src/__tests__/urlState.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/inboxNav.test.ts src/__tests__/Inbox.test.tsx src/__tests__/urlState.test.ts
attempts: 1
branch: workloop/TASK-022
base: e8beda6ab69c1c1b26281061e0611b94ddefea61
created: 2026-12-15
verified_sha: c900f6ac006c
verdict: pass
verdict_sha: c900f6ac006c
risk: T1
merged_sha: 96347cb9ea14
---
## 目标

- 新建 `frontend/src/inboxNav.ts`：
  - `export type InboxArchivedView = "inbox" | "archived"`；
  - `inboxArchivedViewFor(view: View): InboxArchivedView`（`inbox-archived → archived`，其他 → `inbox`）；
  - `viewForInboxArchivedView(v: InboxArchivedView): View`（`archived → inbox-archived`，`inbox → inbox`）。
- `Inbox.tsx`：用受控 props 替换 `initialArchivedView`：
  - `archivedView?: InboxArchivedView`（未传时保留内部 fallback state，方便独立渲染/测试）；
  - `onArchivedViewChange?: (v: InboxArchivedView) => void`；
  - `unreadCount?: number`、`archivedCount?: number`（仅用于切换按钮计数）。
  - 在 `.inbox-toolbar-left` 内渲染 `.inbox-mode-switch`（两个按钮 Unread / Archived，`aria-pressed` 标记当前项；计数 >0 时显示计数徽标）。点击时若传了 `onArchivedViewChange` 则调用它，否则更新本地 state。
  - 原来的 `initialArchivedView` 同步 effect 改为依赖有效 `archivedView`，切换时重置 `currentPage` / `focusedId` / `detailEntry`（保留既有切换清理行为）。
  - fetch、选择/批量、archive/unarchive、add-to-library、rules、labels、日历回调、`onStatsChanged` 逻辑保持不变；`archivedView === "archived"` 仍请求 `archived: "true"` + `sort_by: "archived_at"`，否则 `archived: "false"` + `sort_by: "default"`。
- `Inbox.css`：为 `.inbox-mode-switch`、`.inbox-mode-btn`（含 active 态）和徽标添加样式，沿用现有 Inbox 工具栏变量。
- `App.tsx` Inbox 分支：改为传入 `archivedView={inboxArchivedViewFor(view)}`、`onArchivedViewChange={(v) => handleViewChange(viewForInboxArchivedView(v))}`、`unreadCount={inboxUnreadCount}`、`archivedCount={inboxArchivedCount}`；移除 `initialArchivedView`。日历 source 推导、键盘 `g i`/`g h` 视图映射继续使用 `inboxNav.ts`（`g i` → `viewForInboxArchivedView("inbox")`，`g h` → `viewForInboxArchivedView("archived")`，保持同样的 view 常量），不要改 URL 协议。
- 测试（测试标题需与 AC 映射一致）：
  - 新建 `frontend/src/__tests__/inboxNav.test.ts`：`it("maps between inbox views and hash views", ...)` 覆盖两个方向全部分支。
  - `Inbox.test.tsx` 新增（按需补全 `vi.mock("../api", ...)` 中的 `archiveInboxEntry` / `unarchiveInboxEntry` 等 mock 与 import）：
    - `it("switches between unread and archived views from the toolbar", ...)`：受控渲染默认 `archivedView="inbox"`，点击 Archived 触发 `onArchivedViewChange("archived")`；rerender 为 `archivedView="archived"` 后断言 `fetchInboxEntries` 调用含 `archived: "true"`、`sort_by: "archived_at"`，且 Archived 按钮 `aria-pressed="true"`；再点击 Unread 触发回调 `"inbox"`，rerender 后断言 `archived: "false"`、`sort_by: "default"`。
    - `it("shows unread and archived counts on the mode switch", ...)`：传入 `unreadCount`/`archivedCount` 断言两个计数渲染在切换按钮上（为 0 时不渲染徽标）。
    - `it("keeps archived entries and their unarchive action in archived view", ...)`：`archivedView="archived"` 下端返回含 `archived_at` 的条目，断言条目正常显示且 Unarchive 操作可触发 `unarchiveInboxEntry`。
  - `urlState.test.ts` 新增 `it("round-trips inbox and inbox-archived hashes", ...)`：parse/build `#inbox` 与 `#inbox-archived` 往返一致。

## AC mapping

AC-4 → frontend/src/__tests__/Inbox.test.tsx::switches between unread and archived views from the toolbar
AC-5 → frontend/src/__tests__/Inbox.test.tsx::shows unread and archived counts on the mode switch
AC-6 → frontend/src/__tests__/Inbox.test.tsx::keeps archived entries and their unarchive action in archived view
AC-7 → frontend/src/__tests__/urlState.test.ts::round-trips inbox and inbox-archived hashes
AC-8 → frontend/src/__tests__/inboxNav.test.ts::maps between inbox views and hash views
AC-9 → frontend/src/__tests__/Inbox.test.tsx::renders the inbox table with entries after loading
AC-10 → frontend/src/__tests__/Inbox.test.tsx::shows RulesEditor inside a dialog when showRulesDialog is true
AC-11 → frontend/src/__tests__/Inbox.test.tsx::shows the add-to-library dialog and confirms the note with Enter
AC-12 → frontend/src/__tests__/Inbox.test.tsx::notifies onStatsChanged when an entry is marked read

## 备注

- 不改 `Sidebar.tsx`（另一张卡负责清理）；本卡修改 `App.tsx` 时只动 Inbox 分支与 leader key 的 view 映射，不动三处 `Sidebar` props（留给 `sidebar-cleanup`）。
- “Unread” 切换项表示非归档 Inbox 工作区（`status: "all"` 不变），不是行级 `is_read` 过滤；不要改 row read/unread 行为。
- 切换归档走 `handleViewChange(...)`，与旧侧边栏 Archived 点击语义一致（会重置 library 过滤/选择并关闭日历浮层）；`#inbox` / `#inbox-archived` 由既有 `useUrlHashSync` 同步，不改 `urlState.ts` 实现。