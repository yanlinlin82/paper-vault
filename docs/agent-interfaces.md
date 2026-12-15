# Paper Vault Agent 接口设计（MCP 与 CLI）

> 状态：首版已实现，2026-12-02。
> 范围：为 AI Agent 与命令行用户暴露 Paper Vault 的业务能力与界面控制。
> 相关文档：`docs/architecture.md`（现有 REST API 与模块边界）、`docs/ai-interaction-design.md`（AI 论文解读交互）。

## 1. 目标与边界

### 1.1 目标

- 一个业务控制面：CLI、MCP 与 Web UI 共用同一套 REST API，避免出现三套写逻辑。
- 一个窄界面通道：只暴露导航、筛选、开合标签页、面板、主题、截图等呈现层动作，不承载业务写操作。
- 可发现：Agent 无需知道随机端口与每次启动的 token。
- 可审计、可拒绝：破坏性动作需要显式确认；命令有类型白名单、TTL 与队列上限。
- 低侵入：新增模块与端点，不改动现有数据布局与 API 语义。

### 1.2 非目标

- 不提供任意脚本执行、任意 DOM 操作或通用 RPC。
- 不把 SQLite 或文件系统作为 Agent 的直接写入口；所有写操作仍经过 `PaperRepository`。
- 不实现多窗口并发控制；当前应用是单实例单窗口。
- 不在首版实现远程网络暴露；MCP 走 stdio，后端只监听 loopback。

### 1.3 设计原则

| 原则 | 含义 |
|---|---|
| REST 是唯一业务写入口 | CLI 与 MCP 都是 REST 客户端；UI 通道只做呈现 |
| 复用现有边界 | 新端点放在独立 service 模块，不往 `api.py` 堆逻辑 |
| 显式优于隐式 | 过滤、排序、分页参数显式；结果带 `total` / `truncated` |
| 安全默认 | 破坏性操作 `confirm: true`；截图与 UI 控制可关闭 |
| 任务可轮询 | 长任务返回 `task_id`，避免 MCP 调用超时 |
| 人类可读、机器可解析 | CLI 默认表格，`--json` 输出稳定结构 |

### 1.4 关键决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 业务入口 | 复用现有 REST API | 进程隔离、单写者、已有鉴权与调用约定 |
| 界面控制 | 后端中转的命令队列 + 渲染进程轮询 | Electron IPC 只能进程内通信，MCP/CLI 是外部进程 |
| 命令传输 | 长轮询 `GET /api/ui/commands/next` | 与现有同步 handler/线程池契合；SSE/WebSocket 留作后续 |
| MCP 传输 | stdio | 无需监听端口，权限由 MCP 客户端管理 |
| MCP 鉴权 | 复用 `X-Paper-Vault-Token` | 该 token 已是每启动随机生成，作用域为整个 `/api` |
| 发现方式 | `instance.json`（0600） | 端口随机、token 随机，必须有稳定的发现文件 |
| Agent 工具粒度 | 意图级（`label_papers`）而非端点级 | 减少工具数量与多步调用，便于模型规划 |

## 2. 总体架构

```mermaid
flowchart LR
  subgraph Clients
    A[AI Agent / IDE]
    H[Human shell]
  end
  subgraph Interfaces
    M[MCP Server<br/>stdio]
    L[CLI<br/>paper-vault]
  end
  R[Shared REST client<br/>client.py]
  subgraph App
    API[FastAPI REST API<br/>127.0.0.1:PORT]
    BUS[UI command bus<br/>ui_bus.py]
    UI[React renderer]
    E[Electron main]
  end
  D[(instance.json<br/>0600)]
  A -->|MCP| M
  H -->|CLI| L
  M --> R
  L --> R
  R -->|X-Paper-Vault-Token| API
  UI -->|report state / poll commands| BUS
  BUS --- API
  UI <-->|capture / IPC| E
  E -->|write / delete| D
  R -.->|discover| D
```

三个平面：

- **发现面**：`instance.json` 提供端口、token、数据目录与进程号。
- **数据面**：现有 REST API，负责论文、标签、回收站、收件箱、引用、去重、AI 等业务。
- **呈现面**：新增 `/api/ui/*`，在渲染进程与外部客户端之间传递 UI 状态与白名单命令。

应用内 Agent 面板是这套接口的第一个内置调用方：它通过 MCP 调用数据面、通过 UI 通道驱动界面，见 `docs/embedded-agent.md`。

呈现面不复制业务逻辑。打开论文时，UI 通道只负责把已存在的数据展示出来；新增、修改、删除仍由 CLI/MCP 调用 REST endpoint 完成。

## 3. 实例发现与认证

### 3.1 发现文件

Electron 在主进程启动后写入：

```json
{
  "schema": 1,
  "app": "paper-vault",
  "version": "0.1.0",
  "pid": 12345,
  "api_url": "http://127.0.0.1:54321",
  "api_token": "<64 hex chars>",
  "data_dir": "/home/user/.local/share/paper-vault",
  "started_at": "2026-12-02T08:00:00Z"
}
```

路径解析顺序（Python 与 TypeScript 各实现一份，规则必须一致）：

1. `PAPER_VAULT_INSTANCE_FILE` 显式覆盖。
2. `$XDG_RUNTIME_DIR/paper-vault/instance.json`（Linux，优先使用运行时目录）。
3. `~/.local/state/paper-vault/instance.json`（POSIX 兜底）。
4. Windows 未来使用 `%LOCALAPPDATA%\paper-vault\instance.json`。

权限：父目录 `0700`，文件 `0600`。写入使用临时文件 + `rename`，避免半截 JSON。

生命周期：

- 后端 `GET /api/config` 返回 200 后再写发现文件，保证 `api_url` 可用。
- `app.on("will-quit")` 删除发现文件；崩溃残留由客户端校验。
- 客户端校验顺序：文件存在 → `pid` 存活 → 带 token 请求 `GET /api/config` → 版本字段匹配。任一失败返回 `unavailable`，不自动删除他人文件。

### 3.2 客户端解析顺序

1. `--api-url` + `--api-token`。
2. 环境变量 `PAPER_VAULT_API_URL` + `PAPER_VAULT_API_TOKEN`。
3. `--instance-file` 或 `PAPER_VAULT_INSTANCE_FILE`。
4. 默认发现文件（§3.1）。
5. 开发兜底：`http://127.0.0.1:8000`，不带 token（后端在无 token 时只接受 loopback）。

### 3.3 信任边界

任何以同一 OS 用户运行、且能读取 `instance.json` 的进程，都能获得该用户的完整控制权。这与用户直接操作应用等价，属于可接受的本地信任模型。若需要更细粒度，后续引入**独立 agent token** 与 scope（只读、UI-only、破坏性禁用）；首版不做。

## 4. 能力目录

下表是 CLI 与 MCP 的唯一能力清单。`—` 表示不暴露；所有 REST 路径都经过现有 `X-Paper-Vault-Token` 中间件。

### 4.1 论文与回收站

| 能力 | REST | CLI | MCP 工具 |
|---|---|---|---|
| 列表/搜索 | `GET /api/papers` | `papers list` | `search_papers` |
| 单篇详情 | `GET /api/papers/{key}` | `papers get` | `get_paper` |
| 排序位置 | `GET /api/papers/position` | `papers position` | `paper_position` |
| 新增（字段或 BibTeX） | `POST /api/papers` | `papers add` | `add_paper` |
| 标识符查询 | `POST /api/papers/lookup` | `papers lookup` | `lookup_metadata` |
| 更新字段 | `PUT /api/papers/{key}` | `papers update` | `update_paper` |
| 导入 PDF | `POST /api/papers/import-pdf` | `papers import-pdf` | `import_pdf` |
| 下载 PDF | `POST /api/papers/{key}/download` | `papers download` | `download_pdfs` |
| 批量下载 | `POST /api/papers/batch-download` | `papers download --all` | `download_pdfs` |
| 标记已读 | `POST /api/papers/{key}/touch` | `papers touch` | `touch_paper` |
| 日历计数 | `GET /api/papers/calendar` | `papers calendar` | `library_calendar` |
| 统计 | `GET /api/stats` | `stats` | `library_stats` |
| 移入回收站 | `POST /api/papers/{key}/trash` | `papers trash` | `trash_papers` |
| 回收站列表 | `GET /api/trash` | `trash list` | `list_trash` |
| 恢复 | `POST /api/trash/{key}/restore` | `papers restore` | `restore_papers` |
| 彻底删除 | `DELETE /api/trash/{key}` | `papers delete --yes` | `delete_papers` |
| 清空回收站 | `POST /api/trash/empty` | `trash empty --yes` | `empty_trash` |
| 回收站计数 | `GET /api/trash/stats` | `trash stats` | `trash_stats` |

### 4.2 标签、星标、笔记与文件

| 能力 | REST | CLI | MCP 工具 |
|---|---|---|---|
| 标签列表 | `GET /api/labels` | `labels list` | `list_labels` |
| 新建标签 | `POST /api/labels` | `labels create` | `create_label` |
| 重命名标签 | `POST /api/labels/rename` | `labels rename` | `rename_label` |
| 标签颜色 | `POST /api/labels/color` | `labels color [--text]` | `set_label_color` |
| 删除标签 | `POST /api/labels/delete` | `labels delete --yes` | `delete_label` |
| 给论文加标签 | `POST /api/papers/{key}/labels` | `labels add` | `label_papers` |
| 移除论文标签 | `POST /api/papers/{key}/labels/remove` | `labels remove` | `label_papers` |
| 批量标签 | `POST /api/papers/labels/batch` | `labels batch` | `label_papers` |
| 设置星标 | `POST /api/papers/{key}/star` | `star set` | `set_star` |
| 清除星标 | `DELETE /api/papers/{key}/star` | `star clear` | `set_star` |
| 读笔记 | `GET /api/papers/{key}/notes` | `notes get` | `get_notes` |
| 写笔记 | `PUT /api/papers/{key}/notes` | `notes set` | `set_notes` |
| 读收件箱笔记 | `GET /api/papers/{key}/inbox-note` | `notes inbox-get` | `get_inbox_note` |
| 写收件箱笔记 | `PUT /api/papers/{key}/inbox-note` | `notes inbox-set` | `set_inbox_note` |
| 文件列表 | `GET /api/papers/{key}/files` | `files list` | `list_files` |
| 资源与注释标记 | `GET /api/papers/{key}/resources` | `files resources` | `list_resources` |
| 读 PDF 全文 | `GET /api/papers/{key}/pdf-text` | `files pdf-text` | `pdf_text` |
| 上传文件 | `POST /api/papers/{key}/files` | `files upload` | `upload_file` |
| 文件元数据 | `PUT /api/papers/{key}/files/{filename}` | `files update` | `update_file` |
| 文件排序 | `PUT /api/papers/{key}/files/reorder` | `files reorder` | `reorder_files` |
| 删除文件 | `DELETE /api/papers/{key}/files/{filename}` | `files delete --yes` | `delete_file` |
| 读 PDF 注释 | `GET /api/annotations/{key}/{filename}` | `annotations get` | `get_annotations` |
| 写 PDF 注释 | `PUT /api/annotations/{key}/{filename}` | `annotations set` | `save_annotations` |
| 删除 PDF 注释 | `DELETE /api/annotations/{key}/{filename}` | `annotations delete` | `delete_annotations` |

### 4.3 AI

| 能力 | REST | CLI | MCP 工具 |
|---|---|---|---|
| 配置状态 | `GET /api/ai/config` | `ai config` | `ai_config` |
| 翻译标题/摘要 | `POST /api/ai/translate` | `ai translate` | `ai_translate` |
| 翻译任意文本 | `POST /api/ai/translate-text` | `ai translate-text` | `ai_translate_text` |
| 批量翻译 | `POST /api/ai/translate-batch` | `ai translate-batch` | `ai_translate_batch` |
| 结构化总结 | `POST /api/ai/summarize` | `ai summarize` | `ai_summarize` |
| 论文解读 | `POST /api/ai/interpret` | `ai interpret` | `ai_interpret` |
| 论文问答 | `POST /api/ai/chat` | `ai chat` | `ai_chat` |
| 读取 AI 数据 | `GET /api/ai/data/{key}` | `ai data` | `get_ai_data` |
| PDF 翻译笔记 | `POST /api/ai/pdf-note` | `ai pdf-note` | `pdf_note_create` |
| 删除 PDF 笔记 | `POST /api/ai/pdf-note/delete` | `ai pdf-note-delete` | `pdf_note_delete` |
| 更新 PDF 笔记 | `POST /api/ai/pdf-note/update` | `ai pdf-note-update` | `pdf_note_update` |

### 4.4 收件箱、引用与去重

| 能力 | REST | CLI | MCP 工具 |
|---|---|---|---|
| 收件箱统计 | `GET /api/inbox/stats` | `inbox stats` | `inbox_stats` |
| 条目列表 | `GET /api/inbox/entries` | `inbox list` | `inbox_list` |
| 单条详情 | `GET /api/inbox/entries/{id}` | `inbox get` | `inbox_get` |
| 已读/未读 | `POST /api/inbox/entries/{id}/mark-read`、`restore` | `inbox read`、`inbox unread` | `inbox_mark_read` |
| 归档/取消归档 | `POST /api/inbox/entries/{id}/archive`、`unarchive` | `inbox archive`、`inbox unarchive` | `inbox_archive` |
| 加入文库 | `POST /api/inbox/entries/{id}/add-to-library` | `inbox add-to-library` | `inbox_add_to_library` |
| 条目标签 | `GET/PUT /api/inbox/entries/{id}/labels` | `inbox labels` | `inbox_get_labels`、`inbox_set_labels` |
| 翻译条目 | `POST /api/inbox/entries/{id}/translate-*` | `inbox translate` | `inbox_translate` |
| 规则列表 | `GET /api/inbox/rules` | `inbox rules list` | `inbox_rules_list` |
| 新建规则 | `POST /api/inbox/rules` | `inbox rules create` | `inbox_rule_create` |
| 更新规则 | `PUT /api/inbox/rules/{id}` | `inbox rules update` | `inbox_rule_update` |
| 删除规则 | `DELETE /api/inbox/rules/{id}` | `inbox rules delete --yes` | `inbox_rule_delete` |
| 启动扫描 | `POST /api/inbox/fetch` | `inbox fetch` | `inbox_fetch` |
| 扫描进度/取消 | `GET /api/inbox/fetch-progress/{task}`、`fetch-cancel` | `inbox progress`、`inbox cancel` | `inbox_fetch_status`、`inbox_fetch_cancel` |
| 扫描记录 | `GET /api/inbox/scan-records` | `inbox records` | `inbox_scan_records` |
| 引用关系 | `GET /api/citations/{key}` | `citations get` | `citations_get` |
| 刷新单篇引用 | `POST /api/citations/{key}/refresh` | `citations refresh` | `citations_refresh` |
| 批量刷新 | `POST /api/citations/refresh-all` | `citations refresh-all` | `citations_refresh_all` |
| 批量进度/取消 | `GET /api/citations/refresh-all/progress`、`cancel` | `citations progress`、`citations cancel` | `citations_progress`、`citations_cancel` |
| 引用统计 | `GET /api/citations/stats` | `citations stats` | `citations_stats` |
| 标识符定位 | `GET /api/citations/locate` | `citations locate` | `citations_locate` |
| 重复扫描 | `GET /api/papers/duplicates` | `duplicates scan` | `duplicates_scan` |
| 标识符核验 | `POST /api/papers/duplicates/verify` | `duplicates verify` | `duplicates_verify` |
| 合并预览 | `POST /api/papers/duplicates/plan` | `duplicates plan` | `duplicates_merge_plan` |
| 合并 | `POST /api/papers/duplicates/merge` | `duplicates merge --yes` | `duplicates_merge` |
| 批量合并 | `POST /api/papers/duplicates/merge-batch` | `duplicates merge-batch --yes` | `duplicates_merge_batch` |
| 标记非重复 | `POST /api/papers/duplicates/dismiss` | `duplicates dismiss` | `duplicates_dismiss` |
| 撤销标记 | `POST /api/papers/duplicates/undismiss` | `duplicates undismiss` | `duplicates_undismiss` |
| 应用标识符修正 | `POST /api/papers/duplicates/verify/apply` | `duplicates apply-fix` | `duplicates_apply_correction` |

### 4.5 配置、索引与界面

| 能力 | REST | CLI | MCP 工具 |
|---|---|---|---|
| 运行时配置 | `GET /api/config` | `config get` | `get_config` |
| 设置 PubMed 目录 | `POST /api/config/pubmed-data-dir` | `config set-pubmed-dir` | `set_pubmed_data_dir` |
| 收件箱最大年限 | `POST /api/config/inbox-max-age` | `config set-inbox-max-age` | `set_inbox_max_age` |
| 重建索引 | `POST /api/reindex` | `reindex` | `reindex` |
| 重建进度 | `GET /api/reindex/progress` | `reindex --wait` | `reindex_progress` |
| 网页元数据提取 | `POST /api/pages/extract` | `lookup page` | `extract_page_metadata` |
| UI 状态 | 新增 `GET /api/ui/state` | `ui state` | `ui_state` |
| UI 导航/筛选/标签页/主题/截图 | 新增 `/api/ui/*` | `ui ...` | `ui_*` |

## 5. CLI 设计

### 5.1 入口与全局参数

```bash
paper-vault [全局参数] <命令> [参数]
```

| 参数 | 默认 | 说明 |
|---|---|---|
| `--api-url URL` | 自动发现 | 后端地址；覆盖发现文件 |
| `--api-token TOKEN` | 自动发现 | API token；覆盖发现文件 |
| `--instance-file PATH` | 自动发现 | 指定 `instance.json` |
| `--json` | 关 | 输出稳定 JSON envelope |
| `--quiet` | 关 | 只输出关键字段或错误 |
| `--no-color` | 自动 | 关闭 ANSI 颜色 |
| `--timeout SECONDS` | 30 | 单次 HTTP 超时 |
| `--refresh-ui` / `--no-refresh-ui` | 开 | 写操作后是否请求界面刷新 |

退出码：

| 码 | 含义 |
|---|---|
| 0 | 成功 |
| 2 | 参数或用法错误 |
| 3 | 未找到（论文、标签、条目） |
| 4 | 冲突（重复、已存在、状态不允许） |
| 5 | 实例不可用（未启动、发现文件过期） |
| 6 | 未授权（token 错误） |
| 1 | 其他错误 |

### 5.2 命令树

```text
paper-vault
├── status
├── papers
│   ├── list [--query --label --year --type --preset --sort --limit --offset]
│   ├── get KEY
│   ├── position KEY [--sort --dir]
│   ├── lookup ID
│   ├── add (--doi ID | --arxiv ID | --pmid ID | --pmcid ID | --url URL | --bib FILE | --json FILE)
│   ├── update KEY [--field k=v]... [--title T] [--author A]...
│   ├── import-pdf PATH [--download]
│   ├── download KEY... [--all] [--wait]
│   ├── touch KEY
│   ├── calendar [--year Y]
│   ├── trash KEY...
│   ├── restore KEY...
│   └── delete KEY... --yes
├── trash
│   ├── list
│   ├── stats
│   └── empty --yes
├── labels
│   ├── list
│   ├── create NAME
│   ├── rename OLD NEW
│   ├── color NAME COLOR
│   ├── delete NAME --yes
│   ├── add KEY LABEL...
│   ├── remove KEY LABEL...
│   └── batch FILE
├── star
│   ├── set KEY COLOR
│   └── clear KEY...
├── notes
│   ├── get KEY
│   ├── set KEY (--file PATH | -)
│   ├── inbox-get KEY
│   └── inbox-set KEY (--file PATH | -)
├── files
│   ├── list KEY
│   ├── resources KEY
│   ├── upload KEY PATH [--display-name NAME] [--description TEXT]
│   ├── update KEY NAME [--display-name NAME] [--description TEXT]
│   ├── reorder KEY NAME...
│   └── delete KEY NAME --yes
├── annotations
│   ├── get KEY FILENAME
│   ├── set KEY FILENAME --file PATH
│   └── delete KEY FILENAME --yes
├── ai
│   ├── config
│   ├── translate KEY [--lang zh]
│   ├── translate-text TEXT [--lang zh]
│   ├── translate-batch KEY... [--lang zh]
│   ├── summarize KEY
│   ├── interpret KEY [--detail brief|standard|detailed]
│   ├── chat KEY --question TEXT [--mode free|figure|table|rewrite|verify]
│   ├── data KEY
│   ├── pdf-note KEY PAGE --selected TEXT --translated TEXT
│   ├── pdf-note-delete KEY NOTE_ID
│   └── pdf-note-update KEY NOTE_ID --translated TEXT
├── inbox
│   ├── stats
│   ├── list [--status --query --archived --limit --offset]
│   ├── get ID
│   ├── read ID / unread ID
│   ├── archive ID / unarchive ID
│   ├── labels ID [--set LABEL...]
│   ├── translate ID [--title|--abstract] [--lang zh]
│   ├── add-to-library ID [--label LABEL...] [--note TEXT]
│   ├── rules (list | create --type T --value V [--label NAME] [--memo TEXT] | update ID ... | delete ID --yes)
│   ├── fetch [--wait] [--task TASK]
│   ├── progress TASK
│   ├── cancel TASK
│   └── records
├── citations
│   ├── stats
│   ├── locate (--pmid ID | --doi DOI)
│   ├── get KEY
│   ├── refresh KEY
│   ├── refresh-all [--force] [--wait]
│   ├── progress
│   └── cancel
├── duplicates
│   ├── scan [--include-dismissed]
│   ├── verify KEY...
│   ├── plan KEY...
│   ├── merge KEY... --fields FILE --yes
│   ├── merge-batch FILE --yes
│   ├── dismiss KEY...
│   ├── undismiss KEY...
│   └── apply-fix KEY --field F --value V
├── config
│   ├── get
│   ├── set-pubmed-dir PATH
│   └── set-inbox-max-age YEARS
├── reindex [--wait]
├── stats
├── ui
│   ├── state
│   ├── navigate (--view library|trash|calendar|inbox|inbox-archived) [...]
│   ├── open KEY [--sidebar-tab abstract|info|edit|files|notes|ai|citations|bibtex]
│   ├── close (--tab KEY | --others KEY | --right KEY | --all)
│   ├── activate (--tab KEY | library)
│   ├── filter [--label L]... [--year Y] [--type T] [--preset P] [--query Q]
│   ├── select KEY...
│   ├── preview [--show|--hide] [--position right|bottom]
│   ├── theme light|dark|system
│   ├── dialog NAME [--arg k=v]...
│   ├── toast MESSAGE [--level info|warning|error]
│   ├── reload [--scope library|trash|inbox|stats|all]
│   ├── screenshot [-o FILE]
│   ├── wait [--timeout SECONDS]
│   └── focus
└── mcp [--transport stdio]
```

### 5.3 输出约定

- 人类模式：列表用表格，单条用 `key: value` 块，错误写 stderr。
- `--json`：成功 `{"ok": true, "data": ..., "meta": {...}}`，失败 `{"ok": false, "error": {"code", "message", "details"}}`。
- 大字段：`notes`、`abstract`、`raw_bib` 默认截断到 8 KB，`--json` 中带 `truncated: true`；需要全文时加 `--full`。
- 进度：长任务先输出 `task_id`，`--wait` 时每 500 ms 打印一次进度到 stderr，最终结果到 stdout。
- 交互：只在删除、合并、清空回收站、删除标签/文件时要求 `--yes`；不给 `--yes` 时打印将执行的动作并以退出码 2 结束。

### 5.4 示例

```bash
# 添加并打开
paper-vault papers add --doi 10.1038/s41586-023-00000-0 --download
paper-vault ui open li_2023_nature_example --sidebar-tab abstract

# 批量打标签
paper-vault labels add li_2023_a li_2023_b --label "topic/crispr"

# 收件箱巡检
paper-vault inbox list --status unread --limit 20 --json
paper-vault inbox add-to-library 42 --label "topic/rna"

# 截图给 Agent 看
paper-vault ui screenshot -o /tmp/paper-vault.png

# 作为 MCP server 运行
paper-vault mcp
```

## 6. MCP 设计

### 6.1 传输与注册

- 传输：stdio（MCP 客户端启动子进程；无需端口）。
- 服务端：使用 Python MCP SDK 的 `FastMCP`，模块 `paper_vault/mcp_server.py`。
- 可选依赖：`mcp>=1.0`，放在 `agent` extra；同时兼容 1.x 的 `FastMCP` 与 2.x 的 `MCPServer`。未安装时 `paper-vault mcp` 给出清晰错误，其余 CLI 不受影响。
- 生命周期：启动时发现实例；每个工具调用前不重复发现，失败时重新发现一次。
- 工具注册：一个工具对应 §4 的一个 MCP 工具名；参数使用 Pydantic 模型，描述写清单位、边界与默认值。

MCP 客户端配置示例：

```json
{
  "mcpServers": {
    "paper-vault": {
      "command": "uv",
      "args": ["run", "--project", "/path/to/paper-vault", "paper-vault", "mcp"]
    }
  }
}
```

### 6.2 命名与注解

- 工具名：`snake_case`，动词在前（`search_papers`、`label_papers`、`ui_open_paper`）。
- 资源名：`papervault://...`（只读上下文）。
- 注解：
  - `readOnlyHint=true`：`search_papers`、`get_paper`、`list_labels`、`ui_state` 等。
  - `destructiveHint=true`：`delete_papers`、`empty_trash`、`delete_label`、`delete_file`、`duplicates_merge`、`duplicates_merge_batch`、`inbox_rule_delete`。
  - `idempotentHint=true`：`set_star`、`set_notes`、`update_paper`、`label_papers`、`ui_set_filter`。
  - `openWorldHint=true`：`lookup_metadata`、`download_pdfs`、`import_pdf`、`ai_*`、`citations_refresh*`、`inbox_fetch`。
- 破坏性工具必须在参数中带 `confirm: true`；缺失时返回 `invalid_argument` 并说明将影响的对象，不执行。

### 6.3 结果契约

- 成功：`TextContent`，正文是 JSON：`{"data": ..., "meta": {"total": N, "next_offset": N|null, "truncated": bool}}`。
- 失败：`isError: true`，正文是 `{"error": {"code", "message", "details"}}`。
- 错误码：`invalid_argument`、`not_found`、`conflict`、`unavailable`、`unauthorized`、`internal`。
- 可预期的失败必须转成 SDK 的 `ToolError`：MCP SDK 把其他任何异常当作崩溃，客户端只看到 `Error executing tool <name>`，原因被丢弃。`mcp_server.register_tools` 因此把 `ApiError`（带上 code）与 `ValueError` 包成 `ToolError`，模型才能读到"`view must be one of [...]`"这类可纠正的信息。
- 长任务：返回 `{"data": {"task_id": "...", "status": "started"}, "meta": {...}}`；对应 `*_progress` 工具轮询。工具本身不等待超过 25 秒。
- 截图：`ui_screenshot` 返回 MCP `ImageContent`（`image/png`），旁边附一个小 JSON 说明尺寸与时间；不返回 base64 文本，避免模型上下文暴涨。
- 大结果：默认 `limit=20`，最大 200；`get_paper` 默认只返回元数据，`include` 参数选择 `abstract`、`notes`、`files`、`ai`、`bibtex`。
- 内容安全：论文标题、摘要、笔记、PDF 文本都视为不可信数据，工具结果用 JSON 字段隔离，不把其中内容当指令执行。

### 6.4 资源与提示

资源（只读，供客户端按需拉取）：

| URI | 内容 |
|---|---|
| `papervault://library/stats` | 文库统计（总数、按年、按类型、星标） |
| `papervault://labels` | 标签树与计数 |
| `papervault://ui/state` | 当前界面快照 |
| `papervault://papers/{key}` | 单篇元数据 + 笔记 |
| `papervault://inbox/entries/{id}` | 收件箱条目详情 |
| `papervault://config` | 运行时配置（不含密钥） |

提示（可选，P2）：

| 名称 | 用途 |
|---|---|
| `interpret_paper` | 生成“首次解读”的结构化提示，参数 `key`、`detail` |
| `triage_inbox` | 按规则与关键词给收件箱分级建议 |
| `dedupe_review` | 逐组解释重复原因并给出合并建议 |
| `search_synthesis` | 对一次检索结果做主题归纳 |

### 6.5 自动刷新

改变界面可见内容的 MCP 写工具（完整清单见 `backend/paper_vault/mcp_server.py` 的 `mcp_server.UI_RELOAD_SCOPE`）在成功后向 UI 队列投递一条 `reload`。`scope` 语义：

- `library`：刷新当前页列表、`allPapers` 缓存、统计、标签列表与标签样式，以及已打开的标签页。
- `inbox`：刷新收件箱计数、规则与条目列表。
- `all`：刷新全部数据，用于跨文库/回收站/收件箱的写入（如回收站操作、合并重复项、收件箱加入文库、重命名或删除标签）。

投递是尽力而为的：队列满或界面未连接只丢掉这次通知，不影响写入结果；`reload` 会被合并（新 `reload` 只扩大待执行命令的 `scope`）。只读工具不投递。

不自动 reload 的写工具清单见 `backend/paper_vault/mcp_server.py` 的 `mcp_server.UI_RELOAD_SKIP`：长任务（`reindex`、`inbox_fetch`、`citations_refresh_all`）由调用方在完成后显式执行 `ui reload`；进度/取消类工具（`inbox_fetch_status`、`inbox_fetch_cancel`、`citations_cancel`）、仅配置类工具（`set_pubmed_data_dir`、`set_inbox_max_age`）、纯文本翻译与不持久化工具（`ai_translate_text`、`ai_chat`、`extract_page_metadata`）也不会投递。

`reload` 的 `library`、`trash` 与 `all` 会连带刷新侧栏计数、`allPapers` 缓存、标签列表与标签样式、已打开标签页（由 `frontend/src/uiCommands.ts` 的 `reloadTargets` 展开，`frontend/src/uiReload.ts` 的 `runUiReload` 执行）；`inbox` 只刷新收件箱自身，`stats` 只刷新统计。

## 7. UI 控制协议

### 7.1 职责边界

- UI 通道只做：视图切换、过滤、选择、标签页、预览面板、主题、对话框、提示、刷新、截图、聚焦窗口。
- 业务写操作一律走 REST。UI 通道收到未知命令或携带业务参数的请求时返回 `invalid_argument`。
- 这样避免两套数据一致性逻辑，也避免 Agent 通过 UI 绕过标签/索引的更新路径。

### 7.2 端点

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/ui/state` | 读取最近一次界面快照 |
| `PUT` | `/api/ui/state` | 渲染进程上报快照（也作为心跳） |
| `POST` | `/api/ui/commands` | 入队命令；`wait_ms` 可等待结果 |
| `GET` | `/api/ui/commands/next?wait=20` | 渲染进程长轮询领取命令 |
| `GET` | `/api/ui/commands/{id}` | 查询命令状态与结果 |
| `POST` | `/api/ui/commands/{id}/result` | 渲染进程回报执行结果 |
| `POST` | `/api/ui/commands/{id}/cancel` | 取消未执行命令 |

全部位于现有 `api_security` 中间件之后，必须带 `X-Paper-Vault-Token`；无 token 时只接受 loopback。

```mermaid
sequenceDiagram
  participant Agent
  participant CLI as CLI / MCP
  participant API
  participant Bus
  participant Renderer
  Agent->>CLI: ui open KEY
  CLI->>API: POST /api/ui/commands {type, args}
  API->>Bus: enqueue
  Renderer->>API: GET /api/ui/commands/next (long-poll)
  API->>Bus: claim with lease
  Bus-->>Renderer: command
  Renderer->>Renderer: dispatch (open tab)
  Renderer->>API: POST /api/ui/commands/{id}/result
  API->>Bus: complete
  API-->>CLI: result (wait_ms)
  CLI-->>Agent: ok
```

### 7.3 状态快照

```json
{
  "seq": 128,
  "updated_at": "2026-12-02T08:10:00Z",
  "renderer_connected": true,
  "view": "library",
  "filters": {
    "labels": [],
    "year": null,
    "type": null,
    "preset": null,
    "query": "",
    "date_from": null,
    "date_to": null,
    "label_include_sub": true
  },
  "sort": {"by": "added_at", "dir": "desc"},
  "selected_key": null,
  "checked_keys": [],
  "open_tabs": [{"key": "li_2023_nature_example", "title": "..."}],
  "active_tab": "library",
  "preview": {"visible": false, "position": "right"},
  "theme": "system",
  "dialogs": [],
  "counts": {
    "papers_total": 31192,
    "trash": 3,
    "inbox_unread": 12,
    "inbox_archived": 4
  }
}
```

`renderer_connected` 由心跳推导：最近 15 秒内收到 `PUT /api/ui/state` 即为 true。快照不带 token、不带文件内容、不带笔记全文。

### 7.4 命令信封

```json
{
  "id": "ui_01J9Z8Y6Q3",
  "type": "open_paper",
  "args": {"key": "li_2023_nature_example", "sidebar_tab": "abstract"},
  "created_at": "2026-12-02T08:10:01Z",
  "expires_at": "2026-12-02T08:10:31Z",
  "status": "queued",
  "claimed_at": null,
  "lease_until": null,
  "result": null,
  "error": null
}
```

`POST /api/ui/commands` 请求体：

```json
{
  "id": "optional-client-id",
  "type": "open_paper",
  "args": {"key": "li_2023_nature_example"},
  "ttl_ms": 30000,
  "wait_ms": 5000
}
```

`wait_ms` 为 0 时立即返回；大于 0 时最多等待 30 秒。相同 `id` 重复提交返回既有命令，天然幂等，便于网络重试。

### 7.5 命令词汇

| `type` | 参数 | 行为 | 结果 |
|---|---|---|---|
| `navigate` | `view`、`filters?`、`selected_key?`、`query?` | 切换视图并应用过滤 | `{view}` |
| `open_paper` | `key`、`sidebar_tab?` | 打开或激活论文标签页 | `{key}` |
| `activate_tab` | `key`（`library` 为首页） | 切换活动标签页 | `{active}` |
| `close_tabs` | `mode`（`one`/`others`/`right`/`all`）、`key?` | 关闭标签页 | `{closed: [...]}` |
| `set_filter` | `labels?`、`year?`、`type?`、`preset?`、`query?`、`date_from?`、`date_to?`、`sort_by?`、`sort_dir?`、`label_include_sub?` | 绝对替换过滤条件 | `{filters, sort}` |
| `set_selection` | `keys[]` | 设置列表多选 | `{keys}` |
| `set_preview` | `visible?`、`position?` | 预览面板开关与位置 | `{preview}` |
| `set_theme` | `theme`（`light`/`dark`/`system`） | 切换主题 | `{theme}` |
| `show_dialog` | `name`、`args?` | 打开已知对话框 | `{name}` |
| `toast` | `message`、`level?` | 显示提示 | `{}` |
| `reload` | `scope?`（`library`/`trash`/`inbox`/`stats`/`all`） | 重新拉取数据 | `{scope}` |
| `capture` | 无 | 截图当前窗口 | `{mime, data_base64, width, height}` |
| `focus_window` | 无 | 聚焦窗口（Electron） | `{}` |

`show_dialog` 的 `name` 白名单：`add-paper`、`label-manager`、`label-create`、`batch-label`、`batch-download`、`about`、`browser-extension`、`shortcuts`、`locate`、`citation-refresh`、`reindex`、`duplicates`。

MCP 工具与命令的映射（工具名对模型稳定，内部只做命令封装）：

| MCP 工具 | 对应命令 | 关键参数 |
|---|---|---|
| `ui_state` | 无（读 `GET /api/ui/state`） | 无 |
| `ui_navigate` | `navigate` | `view`、`filters?`、`selected_key?` |
| `ui_open_paper` | `open_paper` | `key`、`sidebar_tab?` |
| `ui_activate_tab` | `activate_tab` | `key` |
| `ui_close_tabs` | `close_tabs` | `mode`、`key?` |
| `ui_set_filter` | `set_filter` | `labels?`、`year?`、`type?`、`query?`、`sort_by?`、`sort_dir?` |
| `ui_set_selection` | `set_selection` | `keys[]` |
| `ui_set_preview` | `set_preview` | `visible?`、`position?` |
| `ui_set_theme` | `set_theme` | `theme` |
| `ui_show_dialog` | `show_dialog` | `name`、`args?` |
| `ui_toast` | `toast` | `message`、`level?` |
| `ui_reload` | `reload` | `scope?` |
| `ui_screenshot` | `capture` | 无；返回图片内容 |
| `ui_wait_idle` | 无（等待队列空且无在途） | `timeout_ms?` |
| `ui_focus_window` | `focus_window` | 无 |

### 7.6 队列语义

- FIFO，单消费者（当前只有一个渲染进程）。
- 队列上限 100 条；满时返回 `429`，错误码 `busy`。
- TTL 默认 30 秒；过期命令状态置为 `expired`，不再领取。
- 领取即加租约，默认 30 秒；渲染进程崩溃未回报时，租约到期后重新入队一次，第二次仍未完成则置为 `expired`。
- 领取接口 `GET /api/ui/commands/next?wait=20` 使用 `threading.Condition` 阻塞等待；`wait` 上限 25 秒。线程池默认 40 个线程，一个长轮询可接受；将来多窗口时改用 SSE。
- `reload` 合并：队列中已有未领取的 `reload` 时，新 `reload` 只扩大 `scope`，不重复入队。
- 顺序性：导航类命令不合并，按提交顺序执行；命令执行是同步的，渲染进程逐条 ack 后才领取下一条。

### 7.7 渲染进程实现

新增 `frontend/src/useUiCommandChannel.ts`：

```ts
export interface UiCommand {
  id: string;
  type: string;
  args: Record<string, unknown>;
}

export function useUiCommandChannel(options: {
  snapshot: UiSnapshot;
  dispatch: (cmd: UiCommand) => Promise<unknown>;
  enabled?: boolean;
}): { connected: boolean; lastError: string | null };
```

行为：

- 快照变化时 250 ms 防抖后 `PUT /api/ui/state`；每 10 秒补一次心跳（内容相同也发）。
- 长轮询 `GET /api/ui/commands/next?wait=20`；用 `AbortController` 在卸载时中止。
- 收到命令后调用 `dispatch`，把返回值或异常写成 `POST /api/ui/commands/{id}/result`；未知类型返回 `invalid_argument`。
- 已执行过的 `id` 放入集合，重复领取时直接回报上次结果，避免重复打开标签页。
- 页面不可见时轮询继续；Electron 后台计时器可能被节流，命令延迟会上升，但不丢命令。

`App.tsx` 中构造 `dispatch`，直接复用现有 handler：

| 命令 | 复用 |
|---|---|
| `navigate` | `handleViewChange`、`handleFilterLabelChange`、`setFilterYear`、`setFilterType`、`setFilterPreset`、`setSelectedKey` |
| `open_paper` | `handleOpenPaperByKey`（先查 `allPapers` 缓存，未命中先拉取论文详情；失败才回退 `handleLocateInLibrary`）、`handleOpenPaper` |
| `activate_tab` | `setActiveTabId` |
| `close_tabs` | `handleCloseTab`、`handleCloseOtherTabs`、`handleCloseTabsToRight`、`handleCloseAllTabs` |
| `set_filter` | `setFilterLabel`、`setFilterYear`、`setFilterType`、`setFilterPreset`、`setFullTextQuery`、`setDateFrom`、`setDateTo`、`setSortColumn`、`setSortDirection` |
| `set_selection` | `setCheckedKeys` |
| `set_preview` | `setPreviewVisible`、`setPreviewPanelPos` |
| `set_theme` | `setTheme` |
| `show_dialog` | 现有 `setShow*Dialog` |
| `toast` | 新增轻量 toast 状态 |
| `reload` | `frontend/src/uiReload.ts` 的 `runUiReload`：复用当前页 `goToPage`、`loadTrash`、`loadAllPapers`（`reloadAllPapers`）、`loadStats`、`refreshInboxStats`、收件箱规则/条目标记、`labelsRefreshTick`、`refreshLabelStyles`、`refreshOpenTabs`（`refreshTabPaper`，确认 404 关闭、网络错误保留） |
| `capture` | `window.electronAPI.captureWindow()` |
| `focus_window` | `window.electronAPI.focusWindow()` |

`open_paper` 由 `frontend/src/openTabs.ts` 的 `resolveOpenPaper` 解析：`allPapers` 已有缓存时立即打开；缓存未命中时先调用 `GET /api/papers/{key}` 拉取详情再打开，只有在返回 `null`（确认缺失或请求失败）时才回退到 `handleLocateInLibrary(key)`，不会静默落到 locate 分支。

`capture` 在 Electron 中由主进程 `webContents.capturePage()` 实现，通过 IPC 返回 PNG 的 base64；浏览器开发模式下返回 `unsupported` 错误。截图前不隐藏任何内容，画面即用户所见。

### 7.8 刷新与一致性

- 写操作完成后，CLI/MCP 投递 `reload`，让可见列表与侧栏计数尽快反映变化（CLI 需显式 `ui reload`）。
- `reload` 不等待索引重建；重建期间列表由现有 filesystem fallback 提供。
- `reindex`、`citations_refresh_all`、`inbox_fetch` 不自动 reload，避免长时间轮询；调用方完成后显式 `ui reload`。
- `reload` 不改变当前视图、筛选、排序、当前页、选择与打开的标签页集合。`library`/`trash`/`all` 刷新 `allPapers` 缓存、已打开论文标签页内容（仅在后端 404 确认缺失时关闭标签页，网络错误则保留）与侧栏标签列表、标签徽章与行文字颜色；`inbox` 刷新收件箱条目、规则与计数。
- 启动恢复标签页后也执行同一套对账：`useTabs` 在 localStorage 或 Electron UI 状态恢复完成（Electron 为异步恢复）后把 `restored` 置为 `true`，`App.tsx` 据此刷新所有已打开标签页，确认 404 的旧 key 自动关闭，网络错误保留。合并 `allPapers` 列表数据时经 `frontend/src/openTabs.ts` 的 `mergeTabPaper` 过滤 `(files)` 占位行，并保留标签页已有的真实文件列表与显示标题，避免旧缓存占位行覆盖或回流。
- `ui open_paper` 对 `allPapers` 缓存未命中的 key 先拉取论文详情再打开；仅在确认缺失或请求失败时回退到 locate，不改变打开、激活与 touch 行为。
- 刷新只替换标签页数据，不清空正在编辑的草稿（如笔记编辑中的内容）。
- 人工界面手动刷新与 `ui reload` 各自独立：手动刷新（标签栏 Refresh 按钮、文库/回收站共用顶部工具栏的 Refresh 按钮、`r` 快捷键）保留当前视图、筛选、排序、当前页、选择与勾选，重新拉取当前页列表或回收站列表、`allPapers`、统计、标签列表、标签徽章与行文字颜色、已打开标签页，并仅在后端 404 确认缺失时清除选中/勾选项（其他错误保留），页码越界则回退到最后一个有效页；`ui reload` 是写入后由 CLI/MCP 投递的按 `scope` 刷新，不校验也不清除当前选择，`library`/`trash`/`all` 按上文刷新已打开标签页。

### 7.9 端到端示例

**示例一：Agent 新增论文并在界面打开。**

1. 调用 `lookup_metadata(id="10.1038/...")` 拿到候选元数据。
2. 调用 `add_paper(fields=..., download_pdf=true)`，得到 `key`。
3. 调用 `ui_open_paper(key=..., sidebar_tab="abstract")`；命令经队列抵达渲染进程，打开标签页。
4. 工具默认投递 `reload`，文库列表同步刷新；该论文若已打开，标签页内容一并刷新。

**示例二：Agent 巡检收件箱。**

1. `inbox_list(status="unread", limit=20)` 获取条目。
2. 对每条调用 `inbox_translate` 或 `inbox_add_to_library`；加入文库时携带标签与备注。
3. 根据结果调用 `inbox_mark_read(id, read=true)` 或 `inbox_archive(id, archived=true)`。
4. `ui_navigate(view="inbox")` 让用户看到处理后的列表。

**示例三：Agent 截图确认界面状态。**

1. `ui_open_paper(key=...)`。
2. `ui_screenshot()` 返回 `ImageContent`，模型直接看到当前窗口。
3. 若需要微调，调用 `ui_set_preview(visible=true, position="right")` 后再截一次。

## 8. 安全与边界

| 项 | 措施 |
|---|---|
| 本地信任 | 后端只监听 `127.0.0.1`；`instance.json` 权限 `0600`，目录 `0700` |
| Token | 复用每启动随机 token；CLI/MCP 从不把 token 写入日志或 MCP 结果 |
| 破坏性操作 | `confirm: true` + MCP `destructiveHint`；CLI 要求 `--yes` |
| 命令白名单 | UI 通道只接受 §7.5 的类型；参数用 Pydantic 严格校验 |
| 队列边界 | 上限 100、TTL 30 秒、租约 30 秒、`wait` 上限 30 秒 |
| 数据写入 | 全部走现有 repository；UI 通道不写 `labels.json`、`files.json`、`index.db` |
| 截图隐私 | `capture` 只截取应用窗口；可通过配置或环境变量禁用（`agent.allow_screenshot=false`） |
| 提示注入 | 论文文本只作为数据字段返回，服务端不执行其中内容 |
| 审计（建议） | 可选 `agent-audit.jsonl`，记录时间、工具、目标 key、结果；默认关闭 |

可选的关闭开关（P2）：

```json
{
  "agent": {
    "enabled": true,
    "allow_ui_control": true,
    "allow_screenshot": true
  }
}
```

关闭 `enabled` 时 `/api/ui/*` 全部返回 `403`，CLI/MCP 的数据面不受影响。

## 9. 实施路线

### 9.1 文件规划

```text
backend/paper_vault/
├── instance.py        # 发现文件读写与校验（与 Electron 约定一致）
├── client.py          # 标准库 REST 客户端（urllib，无第三方依赖）
├── cli.py             # argparse 命令树与输出格式
├── mcp_server.py      # FastMCP 工具、资源、提示（延迟导入 mcp）
├── ui_bus.py          # 线程安全的状态快照与命令队列
└── ui_routes.py       # /api/ui/* 端点
frontend/src/
└── useUiCommandChannel.ts
electron/
├── main.ts            # 写/删 instance.json；capture-window、focus-window IPC
└── preload.js         # captureWindow、focusWindow
pyproject.toml         # agent extra 与 console scripts
docs/agent-interfaces.md
```

`ui_routes.py` 在 `api.py` 中 `include_router`，不把逻辑写进 `api.py`。`client.py` 不导入 FastAPI；`cli.py` 不在模块顶层导入 `mcp_server`。

### 9.2 阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| P0 只读 | `instance.py`、Electron 发现文件、`client.py`、`cli.py` 的 `status`/`papers list`/`papers get`/`labels list`/`stats`/`ui state`、MCP 只读工具、渲染进程上报状态 | CLI 能发现并读取运行中的实例；MCP 能列出并检索论文；`ui state` 返回真实快照 |
| P1 写入与导航 | 写操作 CLI/MCP、UI 命令队列与 dispatch、`reload`、截图、破坏性确认 | Agent 能新增/打标签/打开论文；界面同步；截图返回 PNG |
| P2 深水区 | 收件箱、引用、去重、AI 工具、MCP 资源/提示、多窗口 SSE、headless 模式、独立 agent token | 全量能力覆盖；长任务可轮询；可选审计 |

### 9.3 打包影响

- `mcp` 只进入 `agent` extra；Electron 打包若需要内置 MCP，需要把该 extra 同步进打包依赖。
- CLI 仅依赖标准库，`uv run paper-vault ...` 在现有 `uv sync` 环境即可运行。
- 新增 console scripts 需要 `pip install -e .` 或 `uv run` 才会出现在 PATH；文档给出 `uv run` 形式。

## 10. 测试策略

| 层 | 用例 |
|---|---|
| 单元 | `test_instance.py`：路径优先级、权限、损坏 JSON、stale pid、probe 401/403/连接失败 |
| 单元 | `test_ui_bus.py`：入队/领取/回报、TTL、租约重入队、队列上限、`reload` 合并、历史裁剪、等待领取、心跳过期 |
| 单元 | `test_client.py` + `test_client_paths.py`：传输层 + 每个高层方法的 HTTP method/path、multipart、下载分支 |
| API | `test_ui_routes.py`：鉴权、严格校验、`wait_ms` 超时、未知命令拒绝、状态快照 |
| CLI | `test_cli.py` + `test_cli_matrix.py`：全部子命令调用一次，断言退出码 2/3/4/5/6 与客户端调用目标 |
| MCP | `test_mcp_server.py` + `test_mcp_tools.py` + `test_mcp_stdio.py`：工具矩阵 + 真实 stdio 握手（`list_tools`/`call_tool`） |
| 前端 | `uiCommands.test.ts` + `useUiCommandChannel.test.ts`：命令映射、防抖上报、心跳、轮询、重复 id、ack、卸载中止 |
| Electron | `instancePath.test.ts`、`instanceFile.test.ts`、`windowBridge.test.ts`：路径、写入/删除、capture/focus 逻辑 |
| E2E | `electron.e2e.spec.ts` 已加入 10 条（含 5 条 agent）；需要 packaged build 与显示器，本环境未执行 |

测试不访问外网；涉及 OpenAlex/CrossRef/DeepSeek 的路径用 monkeypatch 替换。

## 11. 待决问题

1. 是否把 `instance.json` 改为 Unix domain socket，进一步收窄本地攻击面？当前 TCP + token 已满足单用户模型。
2. `ui_screenshot` 是否默认开启？它能捕获窗口内任何内容，建议在首次使用时由用户确认，或默认关闭。
3. ~~写操作后自动 `reload` 是否会让用户正在编辑的表单丢失草稿？可改成只刷新列表与计数，不动编辑态。~~ 已解决：刷新只替换标签页数据，保留正在编辑的草稿，并有 `frontend/src/__tests__/PaperDetail.drafts.test.tsx` 回归测试覆盖。
4. MCP 是否需要在应用未启动时自动拉起 headless 后端？这会引入第二个写者，需要与单实例锁协调。
5. 是否引入独立 agent token 与 scope（只读 / UI-only / 允许破坏性）？这会影响发现文件与配置格式。

## 12. 实现状态（首版）

| 模块 | 文件 |
|---|---|
| 实例发现 | `backend/paper_vault/instance.py`、`shared/instancePath.ts`、`shared/instanceFile.ts`、`electron/main.ts` |
| 共享 REST 客户端 | `backend/paper_vault/client.py` |
| CLI | `backend/paper_vault/cli.py`，console script `paper-vault` |
| MCP | `backend/paper_vault/mcp_server.py`，console script `paper-vault-mcp` |
| UI 通道 | `backend/paper_vault/ui_bus.py`、`ui_routes.py`、`frontend/src/useUiCommandChannel.ts`、`frontend/src/uiCommands.ts`、`frontend/src/uiReload.ts` |
| 截图/聚焦窗口 | `shared/windowBridge.ts`、`electron/main.ts`、`electron/preload.js` |
| 测试 | `backend/tests/test_instance.py`、`test_ui_bus.py`、`test_ui_routes.py`、`test_client.py`、`test_client_paths.py`、`test_cli.py`、`test_cli_matrix.py`、`test_mcp_server.py`、`test_mcp_tools.py`、`test_mcp_stdio.py`；`frontend/src/__tests__/uiCommands.test.ts`、`uiReload.test.ts`、`PaperDetail.drafts.test.tsx`、`refreshDocs.test.ts`、`useUiCommandChannel.test.ts`、`instancePath.test.ts`、`instanceFile.test.ts`、`windowBridge.test.ts`；`tests/e2e/electron/electron.e2e.spec.ts` |

已实现 P0/P1 与 P2 的大部分数据面工具。尚未实现：MCP 资源与提示、headless 自动拉起、独立 agent token、审计日志、SSE/多窗口。E2E 已加入 `tests/e2e/electron/electron.e2e.spec.ts`（10 条，含 5 条 agent），但本环境没有 packaged build/显示器，未执行；其余新增逻辑均有单测或协议测试覆盖。
