---
id: TASK-026
title: Cover every MCP write tool in the reload scope map
commit_title: Cover all MCP write tools in UI reload scope
item: REQ-010
status: merged
priority: P1
paths: backend/paper_vault/mcp_server.py, backend/tests/test_mcp_tools.py
deps: -
verify: uv run --locked pytest backend/tests/test_mcp_tools.py
attempts: 1
branch: workloop/TASK-026
base: 13acc6ea016a571eda13a65a9557bd83be295a1f
created: 2026-12-16
verified_sha: 48c816895963
verdict: pass
verdict_sha: 48c816895963
risk: T1
merged_sha: 2f889600c7fd
---
## 目标
逐一核对 `mcp_server.py` 的全部写工具并补齐 `UI_RELOAD_SCOPE`，用显式的 `UI_RELOAD_SKIP` 记录不自动 reload 的写工具及原因，并在注册时强制每个非只读、非 `ui_*` 写工具都被归类。

## AC mapping
AC-1 → backend/tests/test_mcp_tools.py::test_ui_reload_scope_covers_every_write_tool
AC-2 → backend/tests/test_mcp_tools.py::test_library_writes_ask_the_ui_to_reload
AC-3 → backend/tests/test_mcp_tools.py::test_skipped_write_tools_leave_reload_to_the_caller

## 备注
- `backend/paper_vault/mcp_server.py`：
  - `UI_RELOAD_SCOPE` 新增（值均为 `"library"`，除非另注）：`download_pdfs`、`touch_paper`、`set_notes`、`set_inbox_note`、`update_file`、`reorder_files`、`save_annotations`、`delete_annotations`、`pdf_note_create`、`pdf_note_update`、`pdf_note_delete`、`ai_translate`、`ai_translate_batch`、`ai_summarize`、`ai_interpret`、`citations_refresh`、`duplicates_dismiss`、`duplicates_undismiss`；新增（值 `"inbox"`）：`inbox_mark_read`、`inbox_archive`、`inbox_set_labels`、`inbox_translate`、`inbox_rule_create`、`inbox_rule_update`、`inbox_rule_delete`；把现有 `inbox_add_to_library` 从 `"library"` 改为 `"all"`（同时改变文库列表与收件箱条目状态）。给每类补一句注释说明为什么选 `library` / `inbox` / `all`。
  - 新增模块级 `UI_RELOAD_SKIP: dict[str, str]`（name → 原因），至少包含：`reindex`、`inbox_fetch`、`citations_refresh_all`（长任务，调用方完成后显式 `ui reload`）；`inbox_fetch_status`、`inbox_fetch_cancel`、`citations_cancel`（进度轮询/取消任务，不改可见数据）；`set_pubmed_data_dir`、`set_inbox_max_age`（仅配置，打开对应对话时读取）；`ai_translate_text`（纯文本翻译，不持久化）；`ai_chat`（只返回回答，聊天记录由 UI 显式保存）；`extract_page_metadata`（只返回元数据，不持久化）。
  - 在 `register_tools` 中把最后那组无注解工具收进一个有名字的集合（例如 `plain`），然后计算非只读、非 `ui_*` 的写工具名集合（来自 `destructive | idempotent | open_world | plain` 减去 `read_only` 与 `ui_` 前缀），保存到模块级 `_REGISTERED_WRITE_TOOLS: frozenset[str]`；若其中有名字既不在 `UI_RELOAD_SCOPE` 也不在 `UI_RELOAD_SKIP`，立刻 `raise RuntimeError` 列出遗漏名单。`with_reload` 仍按名字查 `UI_RELOAD_SCOPE`，已覆盖 `open_world` 与 `plain` 组。
- `backend/tests/test_mcp_tools.py`：
  - 新增 `test_ui_reload_scope_covers_every_write_tool(registered)`：断言 `_REGISTERED_WRITE_TOOLS` 中每个名字都在 `UI_RELOAD_SCOPE | UI_RELOAD_SKIP` 中；`UI_RELOAD_SKIP` 的每个键都是已知写工具、原因字符串非空且不在 `UI_RELOAD_SCOPE` 中；`UI_RELOAD_SCOPE` 的值均在 `{"library", "inbox", "all", "trash"}` 中。
  - 保留并确保 `test_library_writes_ask_the_ui_to_reload` 对新增条目也逐一验证实际投递一条 `ui_command("reload", {"scope": scope})`（`TOOL_ARGS` 已覆盖所有新增工具，无需新增参数夹具）。
  - 新增 `test_skipped_write_tools_leave_reload_to_the_caller(registered)`：对 `UI_RELOAD_SKIP` 每个工具调用 `mcp.tools[name](**TOOL_ARGS[name])`，断言没有任何 `reload` 的 `ui_command` 调用。
- 不改 client、CLI 与 ui_bus。