---
id: TASK-045
title: Sync frontend lockfile version
commit_title: Sync frontend lockfile version
item: BUG-005
status: merged
priority: P2
paths: frontend/package-lock.json, backend/tests/test_manifest_versions.py
deps: -
verify: uv run --locked pytest backend/tests/test_manifest_versions.py
attempts: 1
branch: workloop/TASK-045
base: fa31c53ad83b793aef64fd3c4ab27fbf15d0172f
created: 2026-12-16
verified_sha: 958215c27c6f
verdict: pass
verdict_sha: 958215c27c6f
risk: T1
merged_sha: e1bb1e29de85
---
## 目标

将 `frontend/package-lock.json` 顶层和 `packages[""]` 的 `"version"` 从 `0.1.0` 改为 `0.3.0`（可编辑这两行或运行 `npm --prefix frontend install --package-lock-only`），不改动任何依赖、`resolved`、`integrity` 或其他条目。同时新增 `backend/tests/test_manifest_versions.py`，包含两个测试：`test_frontend_lockfile_root_version_matches_package_json` 和 `test_frontend_lockfile_package_entry_version_matches_package_json`，读取 JSON 并断言两处版本均等于 `frontend/package.json` 的 `version`。

## AC mapping

AC-1 → backend/tests/test_manifest_versions.py::test_frontend_lockfile_root_version_matches_package_json
AC-2 → backend/tests/test_manifest_versions.py::test_frontend_lockfile_package_entry_version_matches_package_json
AC-3 → 人工检查 `git diff frontend/package-lock.json` 仅有两处 `"version"` 行变更

## 备注

- 不要运行完整 `npm install`（会安装 `node_modules` 且可能触及其他 lockfile 细节）；如使用 npm，仅用 `--package-lock-only`。
- 若使用 npm 后 diff 出现除两行 `"version"` 之外的改动，请还原并按需手工只编辑这两行。
- 测试仅使用标准库 `json` 和 `pathlib`；项目根可用 `Path(__file__).resolve().parents[2]` 定位。