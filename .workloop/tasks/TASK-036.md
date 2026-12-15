---
id: TASK-036
title: Ignore node_modules symlinks
commit_title: Ignore node_modules symlinks in .gitignore
item: REQ-014
status: merged
priority: P2
paths: .gitignore, backend/tests/test_gitignore.py
deps: -
verify: uv run --locked pytest backend/tests/test_gitignore.py
attempts: 2
branch: workloop/TASK-036
base: 4de3bcb158d8190542d2f66cc88b9b05f41d20e1
created: 2026-12-16
verified_sha: f26fab6f0b95
last_failure: 4fe73e61b34f
verdict: pass
verdict_sha: f26fab6f0b95
risk: T1
merged_sha: 308e2947075d
---
## 目标

- 在根 `.gitignore` 中将 `node_modules/` 改为 `node_modules`，使 `frontend/node_modules` 等任意层级的 `node_modules` 无论真实目录还是符号链接都被 Git 忽略。
- 新增 `backend/tests/test_gitignore.py`：
  - `test_node_modules_symlink_is_ignored`：在临时 git 仓库复制真实 `.gitignore` 并提交，创建 `frontend/node_modules` 指向外部临时目录的符号链接，断言 `git check-ignore -q frontend/node_modules` 返回 0 且 `git status --porcelain --untracked-files=all` 为空。
  - `test_node_modules_directory_is_ignored`：创建真实目录 `frontend/node_modules` 及其中文件，断言同样被 `git check-ignore` 忽略且 `git status` 干净。
- 不修改其他 `.gitignore` 条目，不安装或提交任何 `node_modules` 内容。

## AC mapping
AC-1 → backend/tests/test_gitignore.py::test_node_modules_symlink_is_ignored
AC-2 → backend/tests/test_gitignore.py::test_node_modules_directory_is_ignored

## 备注

- 测试通过 `Path(__file__).resolve().parents[2]` 定位仓库根并读取 `.gitignore`；在 `tmp_path` 内 `git init`、提交 `.gitignore`（使用 `-c user.name=... -c user.email=...`），不要在真实工作树创建 `frontend/node_modules`。
- 测试用 `subprocess.run([...], check=False, capture_output=True, text=True)` 运行 git 并断言返回码/输出；保持 ruff 规则（行宽 100、import 排序）。
- 只改 `.gitignore` 这一行并新增测试文件；不要顺手改文档或其他忽略规则。