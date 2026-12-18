---
id: TASK-056
title: Harden file index sync helpers
commit_title: Refresh file index flags on every file sync
item: BUG-008
status: merged
priority: P1
paths: backend/paper_vault/db_index.py, backend/paper_vault/file_manager.py, backend/tests/test_db_index.py, backend/tests/test_repository.py
deps: -
verify: uv run --locked pytest backend/tests/test_db_index.py backend/tests/test_repository.py
attempts: 1
branch: workloop/TASK-056
base: 03ac5f3a7bee62bd750a3bcb52e736f7d262d69f
created: 2026-12-19
verified_sha: 463cb63504e8
verdict: pass
verdict_sha: 463cb63504e8
risk: T1
merged_sha: a81a31862122
---
## 目标
- `PaperDbIndex.sync_file_info` 在 `UPDATE papers ... WHERE key=?` 影响 0 行时回退调用 `self.upsert(key, repo)`（仍在 `_ready` 与连接锁保护下），确保缺失的索引行被补建并带上最新 `has_pdf` / `file_count`。
- `FileManager.attach_file` 在成功复制附件后调用 `self._repo.db_index.sync_file_info(key, self._repo)`。
- 新增测试：`test_db_index.py::test_sync_file_info_inserts_missing_paper_row`（已就绪索引 + 仅磁盘新增论文目录，sync 后行存在且 flags 正确）；`test_repository.py::test_attach_file_refreshes_index_has_pdf`（rebuild 后 attach PDF，索引行 `has_pdf=1`、`file_count=1`）。

## AC mapping
AC-5 → backend/tests/test_db_index.py::test_sync_file_info_inserts_missing_paper_row
AC-6 → backend/tests/test_repository.py::test_attach_file_refreshes_index_has_pdf

## 备注
- 不改变 `_ready=False` 时 `sync_file_info` 的 no-op 语义。
- `upsert` 在 `@_locked`（RLock）内调用是安全的；注意避免无限递归。
- 测试需先 `repo.db_index.rebuild(repo)` 使 `_ready=True`。