# Paper Vault Project Instructions

> General AI coding rules (scope control, code style, commits, etc.) are defined in `~/.config/zed/AGENTS.md`.
> This file contains only Paper Vault-specific overrides and additions.

## Context Management

- Before reading source files to understand the codebase, check `docs/` first. `docs/architecture.md` contains the project's high-level structure and design decisions; `docs/dev-workflow.md` covers the development environment and workflow.
- Write documentation under `docs/` using the existing conventions in that directory.
- **选择性加载**：`docs/dev-workflow.md` 第 2 节含开发环境安装/排障细节，仅在遇到依赖安装问题（如 `npm start` 报 `Electron failed to install correctly`、node_modules 异常）时阅读该节，平时不加载。

## Safety

- Never commit `data/` directory contents, `config.json` with real keys, or compiled artifacts.
- When changing file I/O or data layout, verify backward compatibility with existing `data/` structures.

### Data Protection Rules

These rules are derived from the 2026 Q2 code review and must be followed for all data-modifying code:

1. **Index consistency**: Any operation that removes or moves paper data (trash, permanent delete, label removal) MUST update the SQLite FTS5 index (`db_index.delete()` or `db_index.upsert()`). The index must always reflect the filesystem state. Tests must verify this.
2. **Pre-operation backup for destructive API endpoints**: Before `empty_trash()`, `delete_paper_permanently()`, or any batch-delete operation, consider whether a timestamped snapshot of the affected data should be created. The API takes a bounded, metadata-only snapshot under `trash/.snapshots/` before permanent deletion (see `docs/architecture.md` §2.4); `scripts/backup-split.sh` (tar.zst archives) remains the only full backup mechanism.
3. **Never ignore `_save_meta()` return value**: If meta.json write fails (disk full, permissions), the caller must handle it — at minimum log a warning, and consider whether the primary operation (save_entry, set_star) should be rolled back.
4. **Concurrent write awareness**: `labels.json` and per-paper `files.json` are read-then-written without locking. When adding new shared-state files or modifying existing ones, be aware that concurrent API requests or multiple processes (e.g. two app instances) can lose writes. Consider advisory file locking for critical shared state.
5. **Filesystem safety**: `shutil.rmtree()` must only be called on paths under the data/trash directory after validation. Never construct rmtree targets from unsanitized user input.

## Code Quality

### Module size limits

- `api.py` assembles the app (lifespan, security middleware, exception handlers) and holds the shared response serializers; it is not where endpoints belong. New endpoints go into an existing service module (`lookup.py`, `inbox_store.py`, …) or a new one, never into `api.py`.
- No module in `backend/paper_vault/` should grow past ~800 lines without a reason (`db_index.py` is the current largest; extract helpers rather than extending it).
- `electron/main.ts` carries both Python-process and Vite-process management. Extract one of them into its own module before adding more logic there.
- In `frontend/src/`, keep new UI state in a `use*` hook rather than in `App.tsx` (the app shell is already the largest file).

### Deduplication

- Do NOT reintroduce `doi.py`; it was removed. All DOI lookup must go through `lookup.py`.
- When adding HTTP calls for external APIs, use the shared `http_client.py` (or extend it with a new fetch method) rather than bare `urllib.request`.
- When writing JSON files, prefer a shared helper over inline `json.dumps(...).write_text(...)` — this ensures consistent formatting and chmod handling across all data files.

### Lockfile version consistency

- `frontend/package-lock.json` 顶层 `version` 与 `packages[""].version` 必须与 `frontend/package.json` 的 `version` 一致（由 `backend/tests/test_manifest_versions.py` 校验）。
- 禁止为了通过 scope gate 或满足任务 `paths` 而把 `frontend/package-lock.json` 还原到旧版本。本规则取代 DEC-010 中“若 npm install 再改 frontend/package-lock.json，提交前还原它”的旧建议：若 `npm install` 改动了 `frontend/package-lock.json`，应在任务中声明 `frontend/package-lock.json` 路径或上报，而不是还原。

### Error handling

- Avoid bare `except Exception` — catch specific exceptions or at minimum exclude `KeyboardInterrupt` and `SystemExit`.
- When an operation has multiple steps (write file → update metadata → sync index), consider atomicity: if a later step fails, is the earlier step rolled back? Document the trade-off if full atomicity is impractical.

## Releases

- Every confirmed merge gets a release: run `npm run verify`, then `npm run make`, then `npm run install:built` in this repository.
- The desktop entry `~/.local/share/applications/paper-vault.desktop` launches the installed copy `~/.local/opt/paper-vault/paper-vault` (previous install kept in `~/.local/opt/paper-vault.prev`); `electron/electron-wrapper.sh` is only the development/fallback launcher.
- The merge's build must match `out/Paper Vault-linux-x64/` and `out/make/zip/linux/x64/Paper Vault-linux-x64-<version>.zip`.
- Report the merged commit, the artifact paths, the installed path and whether verify passed. Reviewed 2026-12-29.
