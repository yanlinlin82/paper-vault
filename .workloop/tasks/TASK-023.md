---
id: TASK-023
title: Remove Inbox entry from Library sidebar
item: REQ-009
status: merged
priority: P2
paths: frontend/src/components/Sidebar.tsx, frontend/src/App.tsx, frontend/src/__tests__/Sidebar.test.tsx
deps: TASK-024
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/Sidebar.test.tsx
attempts: 1
branch: workloop/TASK-023
base: e9a9e8277fad44fe303c69aeed08c40dac93da55
created: 2026-12-15
verified_sha: 86df9af91f9f
verdict: pass
verdict_sha: 86df9af91f9f
risk: T1
merged_sha: a425923fa722
---
## 目标

- `Sidebar.tsx`：
  - 删除顶部 “Inbox & Archive” `.sidebar-section`（含 Inbox 与 Archived 两个按钮及其计数徽标）；
  - 从 `Props` 和解构参数中删除 `inboxUnreadCount`、`inboxArchivedCount`（以及不再使用的相关代码），保留 `view` 参数与其余导航（All Papers / Starred / Recent Added / Recent Read / Trash / Calendar / Labels）；`onViewChange` 仍保留给 Trash/Calendar/标签等调用。
- `App.tsx`：移除三处 `<Sidebar ... />` 调用中的 `inboxUnreadCount` 与 `inboxArchivedCount` props；保留 App 状态 `inboxUnreadCount` / `inboxArchivedCount` 及其计算/刷新（供顶部 `InboxNavButton`、Inbox 切换计数、agent context 使用）。
- `Sidebar.test.tsx`：
  - `defaultProps` 移除 `inboxUnreadCount`；
  - 删除旧的 `calls onViewChange with 'inbox' when Inbox is clicked` 与 `shows inbox unread count badge when > 0` 测试；修正 `shows sidebar sections with stats` 中的 `expect(screen.getByText("Inbox"))` 断言；
  - 新增 `it("does not render Inbox or Archived entries", ...)`：渲染默认 props 并异步 settle 后，断言 `screen.queryByText("Inbox")`、`screen.queryByText("Archived")` 均为 null，且 Library 导航仍存在。

## AC mapping

AC-3 → frontend/src/__tests__/Sidebar.test.tsx::does not render Inbox or Archived entries

## 备注

- 本卡依赖 `workspace-entry`，确保顶部入口已存在后再移除侧栏入口。
- 不要删除 `Sidebar` 的 `onViewChange` 或 Trash/Calendar/标签行为；不要把 `inboxUnreadCount`/`inboxArchivedCount` 从 `App.tsx` 状态中删除。
- `docs/test-coverage.md` 中的 Sidebar 测试计数由 `docs` 卡在完整测试运行后刷新，本卡不手改数字。