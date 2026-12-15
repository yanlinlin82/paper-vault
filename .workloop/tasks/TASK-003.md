---
id: TASK-003
item: REQ-001
status: merged
priority: P1
paths: README.md, docs/architecture.md, docs/test-coverage.md, docs/agent-interfaces.md, frontend/src/__tests__/refreshDocs.test.ts
deps: TASK-004
verify: npm run check:docs && npm --prefix frontend run test -- src/__tests__/refreshDocs.test.ts
attempts: 1
branch: workloop/TASK-003
base: bc9a6ebfb4f000340e3674b858bd258aaaa4b869
created: 2026-12-15
last_failure: 67bb53932dca
verified_sha: 248fefe577dc
blocked_at: review
dec: -
verdict: pass
verdict_sha: 248fefe577dc
risk: T1
merged_sha: fd8bc7025977
---
## 目标
在用户与开发文档中说明手动刷新功能并补充文档回归测试，保证 `npm run check:docs` 通过。

## AC mapping
AC-11 → frontend/src/__tests__/refreshDocs.test.ts::documents the manual refresh entry, reload scope and selection rules

## 备注
- `README.md`：在 Features 列表增加手动刷新条目，说明入口（主标签栏 Refresh 按钮、文库/回收站工具栏 Refresh、`r` 快捷键）、刷新内容（当前页论文列表/回收站列表、`allPapers`、统计、标签列表、标签徽章与行文字颜色、已打开标签页）、状态保留规则（视图/筛选/排序/当前页/选中与勾选保留；仅后端 404 确认不存在的项清除，页码越界回退到最后一个有效页）。
- `docs/architecture.md`：
  - 更新 §4.2 组件树（Tab bar trailing 的 Refresh 按钮、Library Toolbar 的 Refresh、Trash 工具栏）与 §4.3 状态管理（`refreshing`、`labelsRefreshKey`、手动刷新选择校验）说明；必要时在 §4.6 标签颜色段落提到手动刷新也调用 `refreshLabelStyles`。
  - 新增 §4.8 “Manual refresh” 小节：入口、`frontend/src/manualRefresh.ts`（`runManualRefresh` / `clampRefreshPage`）、`frontend/src/useManualRefresh.ts`、`frontend/src/components/RefreshButton.tsx`、`api.ts` 的 `paperExists` 语义（仅 404 判缺失，其他错误保留）、`usePaperList` 返回结果与越界页回退、与写操作后 `handleRefreshAll` 的分工。正文提到的仓库路径必须是真实存在的文件路径。
- `docs/test-coverage.md`：在 pure functions 表增加 `manualRefresh.ts` 与 `useManualRefresh`（按约定 hook 行可写模块+测试文件）、组件表增加 `RefreshButton`，更新 `Sidebar`、`usePaperList`、`useAllPapers`、`useLabelStyles`、`api.ts` 行说明；按文档要求运行测试后刷新顶部计数和 Last measured（不要手填未经测量的数字）。
- `docs/agent-interfaces.md` §7.8 “刷新与一致性”：补充一条人工界面刷新说明（手动刷新与 `ui reload` 各自语义；手动刷新保留页面/选择并校验缺失项）。
- 新建 `frontend/src/__tests__/refreshDocs.test.ts`（用 `node:fs` + `import.meta.url` 解析仓库根，风格参考 `extension.test.ts`）：断言 `README.md` 包含 `Manual refresh`（或对应中文小节关键词）及 `r`/Refresh 入口说明，`docs/architecture.md` 包含 `Manual refresh` 小节与 `manualRefresh.ts`/`useManualRefresh.ts`/`RefreshButton.tsx` 引用，`docs/test-coverage.md` 列出这些新测试文件；测试名严格使用 AC-11 中的名称。
- 不要修改源码行为；若发现文档路径不被 `check-doc-facts.py` 接受（路径拼写错误），修正文档而不是加入豁免前缀。