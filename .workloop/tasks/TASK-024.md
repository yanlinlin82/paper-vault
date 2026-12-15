---
id: TASK-024
title: Add top-bar Inbox workspace entry with unread badge
item: REQ-009
status: merged
priority: P2
paths: frontend/src/components/InboxNavButton.tsx, frontend/src/App.css, frontend/src/App.tsx, frontend/src/__tests__/InboxNavButton.test.tsx
deps: TASK-022
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/InboxNavButton.test.tsx src/__tests__/Inbox.test.tsx
attempts: 1
branch: workloop/TASK-024
base: 06771458f9cea836095d5ebafc3c1b3ac4cb8147
created: 2026-12-15
blocked_at: out-of-scope
dec: -
verified_sha: 99136859971d
verdict: pass
verdict_sha: 99136859971d
risk: T1
merged_sha: b6fd21f56da4
---
## 目标

- 新建 `frontend/src/components/InboxNavButton.tsx`：
  - props：`active: boolean`、`unreadCount: number`、`onClick: () => void`；
  - 渲染顶部工作区入口（外壳 `div.app-tab-wrap.app-tab-inbox`，`active` 时加 `active` class），内部 button `className="app-tab app-tab-inbox-btn"`、文本 `Inbox`、`aria-current={active ? "page" : undefined}`、`title="Inbox"`；
  - `unreadCount > 0` 时显示 `span.app-tab-badge`（内容为原始整数，`aria-label={`${unreadCount} unread`}`），为 0 时不渲染徽标；点击调用 `onClick`。
- `App.css`：在 `.app-tab-home` 样式附近添加 `.app-tab-inbox`（非拖拽、无 grab 光标、右边框）与 `.app-tab-badge`（小圆角计数徽标，适配 light/dark 主题变量）。
- `App.tsx`：在 `.app-tab-bar-scroll` 中、Home tab 之后、`openTabs.map(...)` 之前渲染：
  ```tsx
  <InboxNavButton
    active={activeTabId === "library" && (view === "inbox" || view === "inbox-archived")}
    unreadCount={inboxUnreadCount}
    onClick={() => {
      setActiveTabId("library");
      handleViewChange("inbox");
    }}
  />
  ```
  点击语义与旧侧栏 Inbox 入口一致（激活 library 页、进入 `inbox` 视图、同步 `#inbox` hash）。保持 `g i` / `g h`、gear 菜单（Manage Rules 等）与 Refresh 按钮不变；顶部入口不参与 tab 拖拽排序或关闭。
- 测试：新建 `frontend/src/__tests__/InboxNavButton.test.tsx`，测试标题与 AC 映射完全一致：
  - `it("renders the inbox entry with unread badge and active state", ...)`：渲染 `active unreadCount={7}`，断言按钮名 `Inbox`、徽标 `7`、`aria-current="page"`、外壳含 `active` class。
  - `it("hides the unread badge when zero and calls onClick", ...)`：`unreadCount={0}` 时无徽标文本/`unread` label；`userEvent.click` 触发 `onClick`（`active=false` 时也渲染）。

## AC mapping

AC-1 → frontend/src/__tests__/InboxNavButton.test.tsx::renders the inbox entry with unread badge and active state
AC-2 → frontend/src/__tests__/InboxNavButton.test.tsx::hides the unread badge when zero and calls onClick

## 备注

- 本卡依赖 `inbox-switch`（共享 `App.tsx` 且 Inbox 已由 `view` 受控）；只新增顶部入口和样式，不改 Inbox 内部实现。
- 若 `App.tsx` 中 `Sidebar` 调用仍带有 `inboxUnreadCount`/`inboxArchivedCount` props，保持原样，由 `sidebar-cleanup` 移除，避免同卡触碰无关区域。
- 徽标沿用侧栏旧行为显示原始整数，不做 376k 之类缩写（见 item 约束与未知）。