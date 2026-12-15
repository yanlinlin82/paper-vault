---
id: TASK-018
title: Apply combined filters to the calendar counts API
item: REQ-007
status: merged
priority: P2
paths: backend/paper_vault/paper_routes.py, backend/paper_vault/db_index.py, backend/tests/test_calendar_filters.py
deps: -
verify: uv run --locked ruff check backend && uv run --locked pytest backend/tests/test_calendar_filters.py backend/tests/test_db_index.py backend/tests/test_inbox_store.py
attempts: 1
branch: workloop/TASK-018
base: 20f31c1f1d72c90a4db29e6d6fe5a08d220c9bfc
created: 2026-12-15
verified_sha: da8eadf3f810
verdict: pass
verdict_sha: da8eadf3f810
risk: T1
merged_sha: 2ff2080964d0
---
## 目标

- 在 `GET /api/papers/calendar`（`source=papers`）增加 `query`、`type`（alias `entry_type`）、`label_include_sub`、`preset` 参数，保留 `year`、`source`、`label`（逗号分隔多标签 AND）。
- 标签解析改用 `repo.labels.matching_keys(label, include_sub=label_include_sub)`（修复当前从未传 `include_sub` 的问题）。
- 在 `db_index.py` 抽出 `search()` 与 `calendar_counts()` 共用的过滤条件构造（entry_type、preset、label keys / 逗号 AND 标签匹配及 `include_sub`、FTS query 谓词），`calendar_counts()` 增加 `entry_type`/`preset`/`query`/`label_include_sub` 支持，同时保留 `added_at` 年份前缀过滤和按天分组；query 非空但清洗后无 FTS 词时返回 `{}`。
- 扩展索引未就绪时的文件系统回退，使 `query`/`type`/`preset`/`label_include_sub`/多标签与索引路径结果一致。
- `source=inbox`/`archived` 保持现有 `InboxStore.calendar_counts` 路径，忽略 `label`/`type`/`preset`/`query` 等论文过滤参数，不得报错或返回空。
- 新增 `backend/tests/test_calendar_filters.py`，用 `TestClient` 与 `patch("paper_vault.api.get_repo", ...)` / `patch("paper_vault.api.get_inbox_store", ...)`（参考 `test_label_filter.py` 的 `_client` 写法）；通过写入 `added_at`/`last_read_at`/`star` 和标签控制各天计数。

## AC mapping

AC-1 → backend/tests/test_calendar_filters.py::test_calendar_applies_combined_filters
AC-2 → backend/tests/test_calendar_filters.py::test_calendar_multi_label_and_sub_label
AC-3 → backend/tests/test_calendar_filters.py::test_calendar_filesystem_fallback_applies_filters
AC-4 → backend/tests/test_calendar_filters.py::test_calendar_inbox_sources_ignore_paper_filters

## 备注

- `calendar` 的 `year` 参数是 `added_at` 前缀（不是论文发表年份），不要与 `search()` 的 `papers.year` 混用。
- 注意多标签 AND 与 `label_include_sub` 必须与 `list_papers` 完全一致；`calendar_counts` 直接调用（现有 `test_db_index.py`）时仍需支持 `label=` 单值/逗号值和 `keys=` 优先语义。
- 不改 `inbox_store.py`、`api.py`（端点仍留在 `paper_routes.py`）；保持模块行数合理。
- 现有 `test_db_index.py::test_calendar_label_filter_matches_a_whole_label`、通配符测试必须继续通过。