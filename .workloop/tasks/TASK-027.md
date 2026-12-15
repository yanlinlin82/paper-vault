---
id: TASK-027
title: Document MCP reload scopes and refresh behaviour
commit_title: Document MCP reload scopes and refresh rules
item: REQ-010
status: merged
priority: P1
paths: docs/agent-interfaces.md, docs/test-coverage.md, frontend/src/__tests__/refreshDocs.test.ts
deps: TASK-026, TASK-028, TASK-025
verify: npm run check:docs && npm --prefix frontend run test -- src/__tests__/refreshDocs.test.ts
attempts: 2
branch: workloop/TASK-027
base: 9b7367b4f5b7390e58336c2f59bdb5e1c8e15ce1
created: 2026-12-16
verified_sha: 094506924efa
last_failure: b2df2eeaa3f7
verdict: pass
verdict_sha: 094506924efa
risk: T1
merged_sha: 9b3e9b29655a
---
## 目标
同步更新 `docs/agent-interfaces.md` §6.5、§7.7、§7.8、开放问题 3 与实现状态，补充 `docs/test-coverage.md`，并用 `refreshDocs.test.ts` 做文档回归断言。

## AC mapping
AC-12 → frontend/src/__tests__/refreshDocs.test.ts::documents the automatic reload scopes, skipped tools and open-tab refresh

## 备注
- `docs/agent-interfaces.md`：
  - §6.5：重写为完整契约：写工具清单见 `mcp_server.UI_RELOAD_SCOPE`（`backend/paper_vault/mcp_server.py`）；`scope` 语义：`library`（当前页列表、统计、标签列表与样式、已打开标签页）、`inbox`（收件箱计数、规则与条目列表）、`all`（全部，用于跨文库/回收站/收件箱的写入）；投递尽力而为、队列满或未连接不影响写入、`reload` 会被合并、只读工具不投递。明确写出不自动 reload 的写工具清单见 `mcp_server.UI_RELOAD_SKIP`（`reindex`、`inbox_fetch`、`citations_refresh_all` 等长任务，以及取消/进度、仅配置、纯文本翻译与不持久化工具），保留“调用方完成后显式 `ui reload`”的约定。
  - §7.7 表中 `reload` 行：改为列出 `frontend/src/uiReload.ts` 的 `runUiReload`，复用当前页 `goToPage`、`loadTrash`、`loadStats`、`refreshInboxStats`、收件箱规则/条目标记、`labelsRefreshTick`、`refreshLabelStyles`、`refreshOpenTabs`（`refreshTabPaper`）。
  - §7.8：更新为：`reload` 不改变当前视图、筛选、排序、当前页、选择与打开的标签页；`library`/`trash`/`all` 刷新已打开论文标签页（仅 404 确认缺失时关闭，网络错误保留）与侧栏标签列表/标签徽章与行文字颜色；`inbox` 刷新收件箱条目、规则与计数；刷新只替换标签页数据，不清空正在编辑的草稿。开放问题 3 标注已解决（刷新不动编辑态并有回归测试）。§12 实现状态补上 `frontend/src/uiReload.ts` 与 `uiReload.test.ts`、`PaperDetail.drafts.test.tsx` 等测试文件引用（只写存在的路径，`check:docs` 会校验）。
  - §7.9 示例一第 4 步可补充“该论文若已打开，标签页内容一并刷新”，保持文案简洁。
- `docs/test-coverage.md`：在纯函数表新增 `frontend/src/uiReload.ts` 行（`runUiReload`、`refreshOpenPaperTabs`、`selectionToPreserve`，测试文件 `src/__tests__/uiReload.test.ts`）；`uiCommands.ts` 行补充新 `reloadTargets` 覆盖；`Inbox` 组件行补充 `entriesRefreshKey`；`refreshDocs.test.ts` 行描述更新。顶部 `Current Status` 计数按实际运行输出刷新（`npm run test:backend -- --collect-only -q | tail -1` 与 vitest 末尾的 `Test Files`/`Tests` 行），不要手工推算。
- `frontend/src/__tests__/refreshDocs.test.ts`：保留现有断言，新增 `it("documents the automatic reload scopes, skipped tools and open-tab refresh", ...)`，断言 `docs/agent-interfaces.md` 含 `UI_RELOAD_SKIP`、`reindex`、`citations_refresh_all`、`inbox_fetch`、`ui reload`，且 §7.8 段落提到刷新已打开标签页、404 关闭与草稿保留（可用现有 `readDoc` 与正则/`toContain`）。
- 不要改动 §6.5/§7.8 之外与本项无关的契约内容。