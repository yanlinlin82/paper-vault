---
id: TASK-049
title: Forbid reverting lockfile for scope checks
commit_title: Forbid reverting frontend lockfile for scope checks
item: BUG-006
status: merged
priority: P2
paths: AGENTS.md
deps: -
verify: uv run --locked python scripts/check-doc-facts.py && uv run --locked pytest backend/tests/test_manifest_versions.py
attempts: 1
branch: workloop/TASK-049
base: 50968f03346d2a470cfb6b997850469fb47d8e3a
created: 2026-12-16
last_failure: c6d9574e73e1
blocked_at: out-of-scope
dec: -
verified_sha: 65fb96f15df0
verdict: pass
verdict_sha: 65fb96f15df0
risk: T1
merged_sha: 7ea006a8b9cb
---
## 目标
在 `AGENTS.md` 中新增一条项目规则：`frontend/package-lock.json` 顶层 `version` 与 `packages[""].version` 必须与 `frontend/package.json` 的 `version` 一致；禁止为通过 scope gate 或满足任务 `paths` 而把该 lockfile 还原到旧版本，并明确说明该规则取代 DEC-010 中“若 npm install 再改 frontend/package-lock.json，提交前还原它”的旧建议。若 `npm install` 改动了该文件，应在任务中声明 `frontend/package-lock.json` 路径或上报，而不是还原。

## AC mapping
AC-4 → 人工检查 `AGENTS.md` 包含禁止还原 `frontend/package-lock.json` 的规则并明确取代 DEC-010 旧建议

## 备注
- 不要修改 `.workloop/decisions/DEC-010.md` 或其他 `.workloop` 历史记录。
- `scripts/check-doc-facts.py` 会扫描 `AGENTS.md`，确保新增文本不引入不存在的仓库路径。