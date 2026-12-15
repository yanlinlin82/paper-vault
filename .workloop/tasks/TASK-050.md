---
id: TASK-050
title: Restore frontend lockfile version
commit_title: Restore frontend lockfile root version to 0.3.0
item: BUG-006
status: merged
priority: P2
paths: frontend/package-lock.json
deps: -
verify: uv run --locked pytest backend/tests/test_manifest_versions.py
attempts: 1
branch: workloop/TASK-050
base: c4ced6ec48ec17f99c4ec8baa16eee907ebb1b1e
created: 2026-12-16
risk: T1
blocked_at: merge
dec: DEC-012
approval: DEC-012
verified_sha: 8b1254910f7e
verdict: pass
verdict_sha: 8b1254910f7e
merged_sha: 7c23f9a7108a
---
## 目标
将 `frontend/package-lock.json` 顶层 `"version"`（第 3 行）和 `packages[""]` 下的 `"version"`（第 9 行）从 `0.1.0` 改为 `0.3.0`，与 `frontend/package.json` 一致。只编辑这两行；不要运行完整 `npm install`，不要改动依赖条目、`resolved`、`integrity` 或 `lockfileVersion`。

## AC mapping
AC-1 → backend/tests/test_manifest_versions.py::test_frontend_lockfile_root_version_matches_package_json
AC-2 → backend/tests/test_manifest_versions.py::test_frontend_lockfile_package_entry_version_matches_package_json
AC-3 → 人工检查 `git diff frontend/package-lock.json` 仅显示两处 `"version"` 行从 `0.1.0` 变为 `0.3.0`

## 备注
- 现有回归测试 `backend/tests/test_manifest_versions.py` 无需修改。
- 完成后确认 `git diff --stat` 只包含 `frontend/package-lock.json`。