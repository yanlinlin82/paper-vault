---
id: TASK-055
title: Resync index from file routes and test
commit_title: Resync paper index after file upload and delete
item: BUG-008
status: merged
priority: P1
paths: backend/paper_vault/file_routes.py, backend/tests/test_api.py
deps: -
verify: uv run --locked pytest backend/tests/test_api.py
attempts: 1
branch: workloop/TASK-055
base: b900ec69031aaae4b371360a223bb0ade79e0d2c
created: 2026-12-19
verified_sha: e15094f3196e
verdict: pass
verdict_sha: e15094f3196e
risk: T1
merged_sha: 2865c157fc31
---
## 目标
- `upload_file`：`repo.save_stream(...)` 成功后、返回前调用 `repo.db_index.sync_file_info(key, repo)`。
- `delete_file`：`repo.delete_file(key, filename)` 返回成功后调用 `repo.db_index.sync_file_info(key, repo)`。
- `import_pdf_paper`：`import_pdf_service` 成功且 `result["record"]` 非 None 时调用 `repo.db_index.sync_file_info(result["record"].key, repo)`，再返回序列化结果。
- 在 `backend/tests/test_api.py` 新增模块级测试（真实 `PaperRepository` + `repo.db_index.rebuild(repo)` + `patch("paper_vault.api.get_repo")`）：
  - `test_upload_pdf_refreshes_index_has_pdf_and_file_count`：POST PDF 上传，检查 `db.search()`（或 `query_all`）行 `has_pdf=1`、`file_count=1`，且 `GET /api/papers` 该条目 `files` 含该 PDF。
  - `test_upload_non_pdf_refreshes_index_file_count_only`：上传 `.txt`，行 `has_pdf=0`、`file_count=1`。
  - `test_delete_file_refreshes_index_has_pdf_and_file_count`：先上传 PDF 再 DELETE，行 `has_pdf=0`、`file_count=0`。
  - `test_import_pdf_indexes_new_paper_with_pdf_flag`：POST 最小 PDF（`%PDF-1.4` 字节）到 `/api/papers/import-pdf`（必要时 mock 首过提取/元数据查询避免网络），检查新论文索引行 `has_pdf=1`、`file_count=1`。

## AC mapping
AC-1 → backend/tests/test_api.py::test_upload_pdf_refreshes_index_has_pdf_and_file_count
AC-2 → backend/tests/test_api.py::test_upload_non_pdf_refreshes_index_file_count_only
AC-3 → backend/tests/test_api.py::test_delete_file_refreshes_index_has_pdf_and_file_count
AC-4 → backend/tests/test_api.py::test_import_pdf_indexes_new_paper_with_pdf_flag

## 备注
- 仓储层已有同步调用，路由层显式调用为幂等兜底，勿删除仓储层同步。
- `import-pdf` 测试不要发起真实 DOI/DeepSeek 网络请求；按 `backend/tests/test_pdf_import.py` 的既有 patch 方式隔离。
- 不修改响应字段与状态码。