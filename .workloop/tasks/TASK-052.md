---
id: TASK-052
title: Drop synthetic (files) row from paper list API
commit_title: Stop returning the synthetic (files) list row
item: BUG-007
status: merged
priority: P2
paths: backend/paper_vault/api.py, backend/tests/test_api_serializers.py
deps: -
verify: uv run --locked pytest backend/tests/test_api_serializers.py
attempts: 1
branch: workloop/TASK-052
base: 95422f35f9de445bfe066f34f63a6e144de100c0
created: 2026-12-16
verified_sha: 85e846349210
verdict: pass
verdict_sha: 85e846349210
risk: T1
merged_sha: 407235628d12
---
## 目标
在 `backend/paper_vault/api.py` 的 `to_api_dict` SQLite 索引路径中，删除为"无 PDF 但有附件"论文生成 `{"name": "(files)", "size": 0, "sort_order": 0}` 占位行的分支，使列表 API 对该情况返回 `files: []`。保持 `has_pdf` 分支和 `PaperRecord` 文件系统路径不变（详情接口仍返回真实附件列表）。

## AC mapping
AC-1 → backend/tests/test_api_serializers.py::test_has_files_no_pdf

## 备注
- 更新 `backend/tests/test_api_serializers.py` 的 `test_has_files_no_pdf`：不再断言 `result["files"][0]["name"] == "(files)"`，改为断言 `result["files"] == []`（测试名保持不变）。
- 不要改动 `test_has_pdf_looks_up_filename`、`test_basic_fields` 或 `PaperRecord` 分支；不要修改 `GET /api/papers/{key}`、`files.json` 或文件上传/元数据接口。
- 备注：前端仍会对历史持久化的 `(files)` 占位行做防御性过滤（由 placeholder-ui 卡处理）。