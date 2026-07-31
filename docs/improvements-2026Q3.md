# 改进计划：Paper Vault（2026 Q3）

> **日期**：2026-07-31
> **来源**：代码讲解过程中发现的问题与确认项
> **状态**：第 1、2 节已修复（2026-07-31），待验证实际运行

---

## 1. 数据目录不一致（高优先级）

### 现状

运行中的应用数据目录实际默认值为 `~/.local/share/paper-vault`（XDG data home）：

- `api.py` L69-73：`DATA_DIR = os.getenv("PAPER_VAULT_DATA_DIR", ~/.local/share/paper-vault)`
- `electron/main.ts` L257-270：始终显式设置 `PAPER_VAULT_DATA_DIR`（默认 XDG data home）
- 配置文件在 `~/.config/paper-vault/config.json`（XDG config home，见 `config.py::_default_config_paths`）

项目根目录的 `data/` 是历史遗留，正常运行的应用**不会**使用它（前提：shell 环境中无 `PAPER_VAULT_DATA_DIR` 残留，已确认无 `.env`、无相关环境变量）。

注意：数据目录**不应**迁移到 `~/.config/paper-vault/` —— 按 XDG 规范，数据属于 data home（`~/.local/share/paper-vault`），配置属于 config home。当前实现的定位是正确的，需要清理的是残留代码与文档。

### 残留问题点

1. **`backend/paper_vault/config.py::get_settings()`（L42-45）**：默认 `data_dir = Path("data")`，与 `api.py` 的 XDG 默认不一致。目前**无任何调用方**（死代码），但任何调用都会在项目根目录创建 `data/papers/`（经 `PaperRepository.init_layout()`）。
2. **`scripts/import_paper_tracker.py`**：L10 `os.environ.setdefault("PAPER_VAULT_DATA_DIR", "data")` + L19-21 硬编码 `Path("data")` 并创建 `data/inbox/`；含个人机器硬编码路径（`/work/Projects/Personal/paper-tracker/db.sqlite3`）。与其他脚本（`import-zotero.py`、`merge-duplicate-labels.py` 均用 XDG 默认）不一致。
3. **文档过期**：
   - `README.md` "Configuration" 表：`PAPER_VAULT_DATA_DIR` 默认写为 `data/`
   - `docs/architecture.md` §7.1 环境变量表：同样写默认 `data/`

### 修改计划

1. `config.py`：删除 `get_settings()`（死代码）—— ✅ 已删除（连同无调用方的 `Settings` dataclass）。
2. ~~`scripts/import_paper_tracker.py`：改用与 `import-zotero.py` 一致的 XDG 默认值解析（含个人硬编码路径的一次性 legacy 脚本）~~ —— ✅ 已删除（2026-07-31，无代码引用）。
3. 更新 `README.md` 与 `docs/architecture.md` §7.1 的默认值描述 —— ✅ 已更新。
4. 验证：确认无任何代码路径再创建项目根目录 `data/` —— ✅ 已确认（`get_settings` 删除、脚本改为 XDG 默认；后端 428 个测试通过，ruff 通过）。

### 附：测试隔离风险（预防性）

`backend/tests/` 无 `conftest.py`，而 `api.py` 的 `DATA_DIR` 在模块导入时求值。当前所有 `TestClient` 测试都 mock 了 `get_repo`，未触碰真实目录；但未来新增未 mock 的测试会写入真实 XDG 数据目录。

✅ 已新增 `backend/tests/conftest.py`：在导入 `paper_vault.api` 前设置 `PAPER_VAULT_DATA_DIR` 指向临时目录，作为兑底保护。

---

## 2. 测试目录分层（低优先级）

### 现状

- 单元测试：`backend/tests/`（pytest，贴近源码）
- E2E：`tests/e2e/`（Playwright，含 `electron/`、`fixtures/`、`scripts/` 三个子目录）

单测贴近代码、E2E 独立于实现放在顶层，是常见且合理的拆分。

### 问题点

`pyproject.toml` L47：`testpaths = ["backend/tests", "tests/e2e"]` —— `tests/e2e/` 下没有任何 Python 测试文件（只有 `.ts` 和 shell 脚本），pytest 在此目录收集不到任何用例，该项是无效且易误导的配置。

### 修改计划

将 `testpaths` 改为仅 `["backend/tests"]`；E2E 由 `playwright.config.ts` / `scripts/test-electron.sh` 单独驱动，并在文档（如 `test-coverage.md`）中写明两者各自的运行方式。

✅ `pyproject.toml` `testpaths` 已改为 `["backend/tests"]`（E2E 运行方式在 `test-coverage.md` 已有说明）。

---

## 3. 已确认无需修改项

- **`backend/paper_vault/` 包命名（连字符转下划线）**：Python 导入语法的硬性要求（`-` 会被解析为减号，包名必须是合法标识符），符合 PEP 8 snake_case 约定，属标准实践，无需改动。
- **`assets/` 目录**：存放图标等静态资源，名称常规，与 Electron Forge 惯例一致，无需改动。
