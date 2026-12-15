---
id: TASK-020
title: Make Calendar combine with label, type, preset and search filters
item: REQ-007
status: merged
priority: P2
paths: frontend/src/api.ts, frontend/src/components/CalendarView.tsx, frontend/src/useCalendarNavigation.ts, frontend/src/App.tsx, frontend/src/__tests__/api.test.ts, frontend/src/__tests__/CalendarView.test.tsx, frontend/src/__tests__/useCalendarNavigation.test.ts
deps: TASK-018
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- api.test.ts CalendarView.test.tsx useCalendarNavigation.test.ts
attempts: 3
branch: workloop/TASK-020
base: 82b615b9d88690392da4b33ee5dedbeabca34d15
created: 2026-12-15
last_failure: ddd8412ea968
verified_sha: 99a8e73348fd
verdict: pass
verdict_sha: 99a8e73348fd
risk: T1
merged_sha: 5d5408b99e49
---
## 目标

- `api.ts`：`fetchCalendarCounts` 改为接收单个参数对象（`year?`, `source?`, `label?`, `label_include_sub?`, `type?`, `preset?`, `query?`），仅序列化已设置的值。
- `CalendarView.tsx`：用 `filters?: { labels: string[]; labelIncludeSub: boolean; type: string | null; preset: string | null; query: string }` 替换单值 `labelFilter`；`source === "papers"` 时发送 `label`（逗号连接多标签）、`label_include_sub=true`、`type`、`preset`、`query`，`source !== "papers"` 时只发送 `year` 与 `source`；任意过滤条件变化时重新请求。
- 新增 `useCalendarNavigation.ts` hook（不把新状态塞进 `App.tsx`）：
  - `changeView(v)`：`v === "calendar"` 时只切换视图/清空选择态，不清任何过滤条件；其他视图保持既有重置行为；
  - `selectDateRange(from, to)`：设置 `dateFrom`/`dateTo`，切到 library、清空选择态、关闭日历浮层，保留 label/type/preset/year/query；
  - `selectYear(year)`：设置 `filterYear`、清空 `dateFrom`/`dateTo`、切回 library/关闭浮层，保留 label/type/preset/query；
  - `clearDateRange()`：只清 `dateFrom`/`dateTo`；
  - `calendarFilters`：由 `filterLabel`、`labelIncludeSub`、`filterType`、`filterPreset`、`debouncedQuery` 生成的 memo 对象。
- `App.tsx`：`handleViewChange`/`handleDateSelect` 与年份选择委托给该 hook；三处 `CalendarView`（`view === "calendar"` 分支、inbox overlay、library overlay）传入对应过滤上下文（inbox 源不传论文过滤）；活跃过滤 chip 增加日期范围 chip（移除时只调用 `clearDateRange()`），现有 `Clear all` 仍清空全部；移除 `filterLabel.length === 1` 的单标签 hack。
- 测试：
  - `api.test.ts` 新增 `fetchCalendarCounts serializes active filters` 断言 URL 查询参数；
  - `CalendarView.test.tsx` 更新现有 `fetchCalendarCounts` 断言为新对象签名，新增 `refetches counts when filters change`（多标签/子标签/type/preset/query 变化均触发新请求）和 `inbox sources send only source and year`；
  - 新增 `useCalendarNavigation.test.ts`，用 `renderHook` 与 `usePaperFilters` 组合测试：切换到 calendar 视图保留所有过滤；`selectDateRange` 保留其他过滤；`selectYear` 保留其他过滤并清空日期；`clearDateRange` 只清日期；`calendarFilters` 含多标签与 `labelIncludeSub`。

## AC mapping

AC-5 → frontend/src/__tests__/api.test.ts::fetchCalendarCounts serializes active filters
AC-6 → frontend/src/__tests__/CalendarView.test.tsx::refetches counts when filters change
AC-7 → frontend/src/__tests__/CalendarView.test.tsx::inbox sources send only source and year
AC-8 → frontend/src/__tests__/useCalendarNavigation.test.ts::changing to calendar view preserves filters
AC-9 → frontend/src/__tests__/useCalendarNavigation.test.ts::selectDateRange preserves other filters
AC-10 → frontend/src/__tests__/useCalendarNavigation.test.ts::selectYear preserves other filters
AC-11 → frontend/src/__tests__/useCalendarNavigation.test.ts::clearDateRange clears only dates
AC-12 → frontend/src/__tests__/useCalendarNavigation.test.ts::exposes calendar filter context with multiple labels and sub flag

## 备注

- `usePaperFilters` 已有 `dateFrom`/`dateTo`/`filterYear` 及 setter，无需改变其对外过滤参数；`labelIncludeSub` 默认 true，gear 菜单可关闭。
- `urlState`、`ui_navigate` 的 `calendar` 视图名保持不变；切换视图仅对 `"calendar"` 例外保留过滤条件。
- 测试标题字符串需与 AC 映射右侧测试名一致；Vitest 用 `window.location.search` 或 mock fetch 断言 `api.test.ts` 的 URL。
- 不修改 `Sidebar.tsx`（其 Calendar 点击仍调用 `onViewChange("calendar")`，由 hook 的 `changeView` 保证不清过滤）；不改 `Inbox.tsx`。