---
id: TASK-021
title: Document inbox workspace entry and refresh test coverage
item: REQ-009
status: merged
priority: P2
paths: docs/architecture.md, docs/test-coverage.md
deps: TASK-022, TASK-024, TASK-023
verify: npm run check:docs && npm --prefix frontend run test -- src/__tests__/refreshDocs.test.ts
attempts: 1
branch: workloop/TASK-021
base: 44a5a1125089c05472d38cfd002663c61fd41232
created: 2026-12-15
verified_sha: 4664edee1f32
verdict: pass
verdict_sha: 4664edee1f32
risk: T0
merged_sha: 277c2fd115a3
---
## 目标

- 更新 `docs/architecture.md`：
  - 组件树 Tab bar 行补充顶部 Inbox 工作区入口（`InboxNavButton`，未读徽标，激活态）；
  - 删除 Sidebar 下的 `Inbox / Archived (unread counts)`，保留 Library presets / Trash / Calendar / Label tree；
  - Inbox view 行补充工具栏内部 Unread / Archived 切换（含未读、归档计数）以及 `RulesEditor` / `FetchDialog`；
  - 组件文件列表补充 `InboxNavButton.tsx`（若列出；路径必须真实存在，供 `scripts/check-doc-facts.py` 校验）；
  - §4.3 状态说明：`inboxUnreadCount` / `inboxArchivedCount` 现在供顶部入口徽标和 Inbox 内部切换使用，`view` 仍为 `inbox` / `inbox-archived` 权威状态并与 `#inbox` / `#inbox-archived` hash 同步，`inboxNav.ts` 负责与内部归档视图互转。
- 运行完整前端测试（至少 `npm --prefix frontend run test`，并按需 `npm run test:backend`），根据实际输出更新 `docs/test-coverage.md` 顶部 Current Status 的 Frontend unit 文件数/用例数/Last measured 日期（不要估算）；更新 `Sidebar` 行（移除 inbox 入口相关场景，补充不渲染 Inbox/Archived）、`Inbox` 行（补充内部 Unread/Archived 切换、计数、归档条目行为），并新增 `InboxNavButton` / `inboxNav` 覆盖行；`urlState.test.ts` 计数按实际输出更新。
- 完成后执行 `npm run check:docs`；确保文档中出现的 `frontend/src/...` 路径均已在本项中创建。

## AC mapping

- 文档与覆盖率卡，不新增验收项；验收见 `inbox-switch`、`workspace-entry`、`sidebar-cleanup`。

## 备注

- `docs/test-coverage.md` 的计数必须来自实际运行输出；不要手填估算。
- 不修改与本项无关的既有文档事实（接口表、其他章节计数说明等）；若发现 `check-doc-facts` 报错，修正引用路径或如实修正文档。