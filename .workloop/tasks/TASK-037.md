---
id: TASK-037
title: Make Inbox its own active tab without sidebar
commit_title: Make Inbox its own active tab without sidebar
item: BUG-004
status: merged
priority: P2
paths: frontend/src/inboxNav.ts, frontend/src/App.tsx, frontend/src/__tests__/inboxNav.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/inboxNav.test.ts src/__tests__/InboxNavButton.test.tsx src/__tests__/Inbox.test.tsx
attempts: 1
branch: workloop/TASK-037
base: 48a03318e37881f8ad96295babb88f039941ed09
created: 2026-12-16
verified_sha: 01f55ae0b75e
verdict: pass
verdict_sha: 01f55ae0b75e
risk: T1
merged_sha: 2bcf7ead3840
---
## 目标
让 Inbox 视图拥有独立的激活态：Inbox tab 处于 active 时 Paper Vault/home tab 不再 active，Inbox 视图不再渲染 Library 侧栏并占满内容宽度；返回 Library 后恢复 Paper Vault 激活态和侧栏布局，同时不改变 Inbox 现有 props/功能与 Library 列表/筛选/阅读行为。

## AC mapping
AC-6 → frontend/src/__tests__/Inbox.test.tsx::shows unread and archived counts on the mode switch
AC-7 → frontend/src/__tests__/InboxNavButton.test.tsx::renders the inbox entry with unread badge and active state

## 备注
- `frontend/src/inboxNav.ts`：新增导出 `isInboxView(view: View): boolean`，实现 `return view === "inbox" || view === "inbox-archived";`；在 `frontend/src/__tests__/inboxNav.test.ts` 增加断言（全部 `View` 值中仅 `"inbox"` 与 `"inbox-archived"` 返回 true，并保留现有映射测试）。
- `frontend/src/App.tsx` 修改要点（不要修改 `activeTabId` 的持久化取值格式，仍为 `"library"` 或论文 key）：
  - 从 `./inboxNav` 引入 `isInboxView`。
  - 在 `view` 和 `activeTabId` 可用之后派生 `const inboxActive = isInboxView(view);`，并声明同步 effect：
    `useEffect(() => { if (inboxActive && activeTabId !== "library") setActiveTabId("library"); }, [inboxActive, activeTabId, setActiveTabId]);`
    这样 hash `#inbox`/`#inbox-archived`、UI `navigate` 命令、键盘 `g i`/`g h`、Electron 异步恢复 tab 等路径下都不会有论文 tab 在 Inbox 视图里保持 active；同时 `Ctrl+W` 与关闭 tab 守卫仍把 Inbox 当作不可关闭的 `"library"` 状态。
  - Tab bar 激活状态：
    - home `.app-tab-wrap.app-tab-home`：active 条件改为 `activeTabId === "library" && !inboxActive`。
    - `<InboxNavButton active={inboxActive} ... />`（移除 `activeTabId === "library" &&` 限制）；保留 `onClick` 里的 `setActiveTabId("library"); handleViewChange("inbox");` 和 unreadCount 传递。
    - 论文 tab 的 `.app-tab-wrap` active class、`PaperDetail` 的 `active`/`paper-tab-pane--active`/侧栏 props 判断加 `!inboxActive`（可定义 `const activePaperTabId = inboxActive ? null : activeTabId;` 并统一替换 `activeTabId === tab.key` 的比较；注意 `paperTabData.length === 0` 空态不受影响）。
  - 内容区分支：把 Inbox 分支提前为 `inboxActive ? (...) : activeTabId === "library" && view === "calendar" ? (...) : activeTabId === "library" ? (...) : (...)`（或等价的互斥条件），Inbox 分支内删除 `<Sidebar ... />` 与 `<ResizableHandle ... />`，保留：
    - `inboxShowCalendar ? <CalendarView source={inboxArchivedViewFor(view)} ... /> : <div className="library-main-area"><Inbox ...全部现有 props... /></div>`。
    - 不要改动 Library 分支（`activeTabId === "library"`）与 Library calendar 分支里的 `<Sidebar>`/`<ResizableHandle>`。
    - 不需要改 `App.css`：`.library-main-area` 与 `.calendar-view` 均有 `flex: 1`，移除 Sidebar/Handle 后自动占满 `.app-body-main`。
  - 保留 `onLocateInLibrary` 中 `setView("library"); setSelectedKey(key); setActiveTabId("library");`、home tab click 的 `setActiveTabId("library"); setView("library");` 以及 Sidebar 的 `onViewChange` 逻辑。
- 不修改 `Inbox.tsx`、`InboxNavButton.tsx`、`Sidebar.tsx`、`PaperList.tsx`、`PaperDetail.tsx`、`App.css`。
- 完成后运行卡片 `verify` 命令（frontend typecheck + inboxNav/InboxNavButton/Inbox 测试）。