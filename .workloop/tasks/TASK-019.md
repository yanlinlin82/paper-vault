---
id: TASK-019
title: Document combinable calendar filters and refresh test coverage
item: REQ-007
status: merged
priority: P2
paths: docs/architecture.md, docs/test-coverage.md
deps: TASK-018, TASK-020
verify: npm run verify
attempts: 1
branch: workloop/TASK-019
base: 660e888ebadd0affc2fe302b308104dbc9dfd8d9
created: 2026-12-15
verified_sha: 11dda58f50c4
verdict: pass
verdict_sha: 11dda58f50c4
risk: T0
merged_sha: ec5888da3ce3
---
## 目标

- 更新 `docs/architecture.md`：
  - §3.2 接口表 `/api/papers/calendar` 行列出新增过滤参数（query/type/label/label_include_sub/preset/year/source）及 inbox/archived 仅支持 year/source 的说明；
  - §4.2 组件树与 §4.3 状态说明（`filterLabel`/`dateFrom`/`dateTo`、`libraryShowCalendar`/`inboxShowCalendar`）补充日历过滤上下文、`useCalendarNavigation` hook 与日期 chip 清除语义。
- 运行完整 `npm run verify`（或至少 `npm run test:backend` + `npm run test:frontend`）后，按 `docs/test-coverage.md` 文件头说明刷新 Python/Frontend 的测试文件数、用例数、Last measured 日期，并在表格中补充新增测试文件/用例（CalendarView、api.ts、useCalendarNavigation、test_calendar_filters）。

## AC mapping

- 文档与覆盖率卡，不新增验收项；验收见 `backend-calendar.md` 与 `frontend-calendar.md`。

## 备注

- `docs/test-coverage.md` 的计数必须来自实际运行输出，不要手填估算；更新后执行 `npm run check:docs` 确认文档中引用的仓库路径均存在。
- 不要改动 `docs/architecture.md` 的接口数量等与本次无关的既有事实；核对后如有必要同步修正。