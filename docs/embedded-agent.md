# 应用内 Agent 面板（Pi RPC）

> 状态：P0 与 P1 已实现并手工验证，2026-12-06；P2/P3 未实现。
> 范围：在 Paper Vault 桌面应用内嵌一个可停靠的 Agent 面板，用 Pi 作为 Agent 运行时，用现有 MCP 作为工具面。
> 关联文档：`docs/agent-interfaces.md`（MCP 与 UI 通道，本功能是它的调用方）、`docs/ai-interaction-design.md`（论文页的单次问答）。

---

## 1. 目标与边界

### 1.1 目标

- 界面内直接与 Agent 对话，不再切到终端；对话与执行在同一个窗口完成。
- 多步任务：一次请求可以连续调用多个工具（检索、读元数据、读 PDF 全文、打标签、写笔记、驱动界面）。
- 过程可见：每个工具调用显示成卡片，可展开看结果；可随时中断。
- 上下文显式：面板顶部显示"这一次提问会让 Agent 看到什么"（视图、标签筛选、当前论文、已选条目数）。
- 与会话延续：关闭面板不结束会话；重启应用后回到上一会话。
- 可执行的结果：回答里的列表面板渲染成可点击的卡片，不只是一段 Markdown。
- 破坏性操作先问：删除、清空回收站、合并重复必须由用户在面板里点「Allow」。
- 可追溯：写操作落 `audit.jsonl`，事后能查"它昨天改了什么"。

### 1.2 非目标

- 不做通用闲聊：工具只有文库相关能力，没有 shell、没有文件编辑。
- 不做可勾选后再批量应用的卡片：卡片目前是只读呈现，论文可点开，表格不可编辑。
- 不做多会话管理、不做定时主动建议（P2）。

## 2. 决策记录

| # | 决策 | 选择 | 理由 |
|---|---|---|---|
| 1 | 运行时 | Pi RPC 子进程（`pi --mode rpc`） | 协议是文档化的 JSONL；崩溃、卡死只在子进程内；不必把 ESM 包合进 Vite 主进程 bundle |
| 2 | 依赖 | 要求本机已安装 `pi` | 不把 Agent 运行时打进安装包；模型与凭据沿用用户自己的 Pi 配置 |
| 3 | 工具面 | 复用现有 `paper-vault` MCP 服务 | 零新增工具代码；与 CLI、外部 Agent 共用一套能力 |
| 4 | 界面位置 | 全局可停靠面板（`Ctrl+J`） | 跨论文任务（分诊、综述、批处理）在论文页里做不了；论文页的 AI 标签保持"定点快问" |
| 5 | 写操作策略 | 默认全放行；破坏性操作弹审批卡 | 日常任务是打标签、写笔记；删除/清空/合并必须逐次确认（P1 落地，见 §5） |

## 3. 架构

```mermaid
flowchart LR
  subgraph Renderer
    DOCK[AgentDock.tsx]
    HOOK[useAgentSession.ts]
    TR[agentTranscript.ts<br/>pure reducer]
  end
  subgraph Main[Electron main]
    SVC[agentService.ts]
  end
  PI[pi --mode rpc<br/>child process]
  MCP[paper-vault MCP server<br/>stdio child]
  API[FastAPI backend<br/>127.0.0.1:PORT]
  WS[workspace/.pi/mcp.json<br/>AGENTS.md]

  DOCK --> HOOK --> TR
  HOOK -->|ipcRenderer.invoke| SVC
  SVC -->|"stdin: JSONL 命令"| PI
  PI -->|"stdout: JSONL 记录"| SVC
  SVC -->|webContents.send| HOOK
  PI -->|MCP 工具调用| MCP
  MCP -->|"REST + X-Paper-Vault-Token"| API
  SVC -.读写.-> WS
```

三个要点：

- **主进程只做管道**：起进程、拼命令行、按 LF 切 JSONL、把记录转发给渲染进程、记状态。没有业务逻辑。
- **Agent 不碰数据文件**：所有读写经 MCP → REST，与界面、CLI 同一条路径，索引与标签的一致性由现有代码保证。
- **渲染进程只做展示**：`agentTranscript.ts` 是一个纯函数 reducer，把 Pi 的记录翻译成"用户消息 / 回答 / 思考 / 工具卡 / 提示"，可单测。

## 4. 运行时细节

### 4.1 命令行

`buildPiArgs`（`shared/agentProtocol.ts`）生成的参数：

| 参数 | 值 | 作用 |
|---|---|---|
| `--mode rpc` | — | 长驻、双向 JSONL |
| `--approve` | — | 信任应用自有的 workspace，使它的 `.pi/mcp.json` 生效（非交互模式下无法弹信任框） |
| `--session-dir` | `<data>/agent/sessions` | 会话落在应用数据目录 |
| `--no-extensions` + `--extension builtin:mcp` | — | 只保留内置 MCP 支持；用户自己的终端扩展在 RPC 模式下会弹面板渲染不了的对话框 |
| `--extension` | `agent/pv-agent.ts` | 应用自带的扩展：破坏性操作审批门 + `show_artifact` 工具 |
| `--tools` | `mcp__paper_vault__*,show_artifact` | 只声明文库工具与结果卡工具，不给 `bash`/`read`/`write`/`edit` |
| `--model` / `--thinking` | 来自 `config.json` 的 `agent.model` / `agent.thinking_level`，留空则用 Pi 的默认 | 复用用户已配置的模型与凭据 |
| `--session-id` | `<data>/agent/state.json` 记录的会话 ID | 重启应用后续接上一会话；用 ID 而非文件路径，因为一次没有提问的启动不会落盘会话文件 |

### 4.2 目录布局

```text
<data>/agent/
├── workspace/            # Agent 的 cwd
│   ├── AGENTS.md         # 常驻指令：工具边界、引用规则、不可信数据
│   └── .pi/mcp.json      # 只暴露一个 MCP 服务器（+ 禁用用户的其它服务器）
├── sessions/             # Pi 的会话 JSONL；面板的 History 从这里的文件名/首个提问读出列表
├── state.json            # {"sessionId": "...", "sessionFile": "..."}，用于恢复
├── audit.jsonl           # 写操作审计，一行一次工具调用
└── pi-stderr.log         # 子进程诊断，追加写
```

`AGENTS.md` 每次启动重写（它写明工具边界，随版本变化）；`mcp.json` 由应用生成：除 `paper_vault` 外，用户在 `~/.pi/agent/mcp.json` 里配置的服务器都被写成 `{"enabled": false}`。否则每次打开面板都会顺带拉起那些与文库无关的服务器。

### 4.3 MCP 工具暴露方式

服务器条目带 `"exposure": "direct"`。Pi 的默认是 `codemode`——工具只对脚本运行器可见，模型看不到也调不到；面板不提供脚本运行器，所以必须显式声明。

每次启动会等待该服务器连接完成，因此首次对话前多几百毫秒。

### 4.4 事件与界面映射

| Pi 记录 | 面板表现 |
|---|---|
| `message_update`（`text_delta`） | 回答气泡流式追加 |
| `message_update`（`thinking_delta`） | 折叠的"思考"块 |
| `message_end`（assistant） | 用权威文本替换流式内容；只有工具调用的一轮不留空气泡 |
| `tool_execution_start` / `_end` | 工具卡：名称、参数摘要、状态、耗时、可展开的结果 |
| `agent_settled` | 结束本轮；未回报结果的工具卡标为失败 |
| `compaction_start` / `_end` | 提示行（含 token 前后对比） |
| `auto_retry_*`、`extension_error`、失败的 `response` | 提示行（warning/error） |
| `tool_execution_start`（`show_artifact`） | 渲染成 artifact 卡：论文列表（可点击打开）/ 表格 / Markdown；载荷不合法时退回工具卡 |
| `extension_ui_request`（`confirm`） | 审批卡：标题 + 参数快照 + Deny/Allow，回答走 `extension_ui_response` |
| `extension_ui_request`（`select`/`input`/`editor`） | 直接回 `cancelled`，防止扩展卡死一轮 |
| `extension_ui_request`（`notify` 等） | 忽略（无回复语义） |

## 5. 破坏性操作的审批门

写入直接放行，破坏性操作逐次确认。判定不靠名字清单，而靠 MCP 服务器自己声明的注解：

```text
backend/paper_vault/mcp_server.py 里 destructive=True 的 9 个工具
  delete_papers, empty_trash, delete_label, delete_file, delete_annotations,
  duplicates_merge, duplicates_merge_batch, inbox_rule_delete, pdf_note_delete
```

`agent/pv-agent.ts` 在 `tool_call` 钩子里读 `pi.getAllTools()` 的 `destructiveHint`：

```text
@earendil-works/pi-coding-agent  runtime
  tool_call(delete_papers)
    → destructiveHint === true
    → ctx.ui.confirm("Allow delete_papers?", "This cannot be undone.\n{keys:…}", {timeout: 5min})
    → extension_ui_request/confirm  ──►  agentService 转发  ──►  审批卡
    → extension_ui_response {confirmed:false}  ──►  {block:true, reason:"The user did not allow…"}
```

要点：

- 注解来自服务器，审批门自带零份名单，不会与 MCP 声明漂移（后端 `test_mcp_tools.py` 已断言这 9 个工具的 `destructiveHint`）。
- 无人值守（窗口已销毁）时立即回 `cancelled`，不让 Pi 等满超时；扩展本身还带 5 分钟上限。
- 拒绝后工具结果是错误（`isError: true`），模型看到的是"用户没允许"，`AGENTS.md` 要求它停手而不是绕路。
- P0 曾用"不声明这些工具"实现同一意图；P1 起改为声明 + 审批，因为用户需要能在面板里完成删除，而删除本身需要一次显式确认。

### 5.1 弹窗类命令不对 Agent 开放

`ui_show_dialog` 被 `--exclude-tools` 整个撤下（`AGENT_EXCLUDED_TOOLS`），而不是走审批：弹窗是模态的，会挡住 Agent 正在驱动的那个窗口，而 Agent 又无法操作弹出的对话框——问过一次也没有可执行的下一步。Agent 想"展示"什么时用 `ui_navigate`、`ui_set_filter`、`ui_set_selection`、`ui_open_paper` 或 artifact 卡；`workspace/AGENTS.md` 也明确写了不要开对话框。

实测教训（2026-12-06 会话）：一次 `ui_navigate {"view":"labels"}` 被后端拒绝（`view` 没有 `labels` 这一项）后，模型改去开 `label-manager` 弹窗，而弹窗既不在它的控制范围内，也让随后的一次截图与命令通道都变得没用。

## 6. 审计日志

`<data>/agent/audit.jsonl`，一次写工具调用一行，由主进程在 `tool_execution_end` 时追加（参数取自在 `tool_execution_start` 缓存的那次调用，因为结束记录不带参数）：

```json
{"at":"2026-12-06T07:15:11.687Z","tool":"delete_papers","args":"{\"keys\":[\"k1\"],\"confirm\":true}","isError":true,"sessionId":"…"}
```

- 只记写操作（`AGENT_AUDIT_TOOLS`，36 个），读、`ui_*`、`show_artifact` 不记。
- 参数快照截断到 400 字符；`isError` 如实记录，被拒绝的破坏性调用也是 `isError: true`。
- 写失败不影响这次调用本身。
## 7. 会话历史

面板把"一个持续会话"和"看得见的历史"分开处理：

- **列表**：主进程直接读 `<data>/agent/sessions/*.jsonl`（每文件读前 1 MB）——`summarizeSessionFile` 取出 id、`session_name`（`/name` 设过就用它）、首个用户提问（截 80 字）、最后一条条目的时间、消息条数；按时间倒序，`agent:sessions` 返回。
- **切换**：`agent:open-session` 先发 `switch_session`，再 `get_state`（顺带更新状态并把新的 `sessionId` 写进 `state.json`，重启后继续用这个会话），然后 `get_messages` 取回完整消息数组。
- **重建**：`transcriptFromMessages` 把消息数组还原成面板条目——用户提问（含 context 前缀拆成小字说明）、assistant 的 text/thinking、`toolCall` 与 `toolResult` 按 `toolCallId` 配对成工具卡、`show_artifact` 调用还原成 artifact 卡；system 消息与未知角色跳过。
- **安全**：路径必须落在 sessions 目录内，否则拒绝（渲染进程只能从列表里拿路径）。
- **续接**：面板首次打开时（Pi 用 `--session-id` 续接上一会话）调用 `get_messages` 把对话重建出来，所以重启应用后面板不是空的。
- **刷新**：面板打开时、以及每次运行结束回到 idle 时重读列表。

限制：不能同时打开两个会话（单面板），也没有删除/重命名会话的入口；这些属于 P3。

## 8. 界面

```mermaid
flowchart TB
  subgraph Panel[Agent 面板 · Ctrl+J]
    H["Header: 状态点 · 模型 · Stop/New/收起"]
    C["Context 行: view / label / paper / selected"]
    T["Timeline: 用户消息 · 回答 · 思考 · 工具卡 · artifact 卡 · 提示（唯一滚动区）"]
    A["审批卡（仅在等待确认时出现）: 标题 · 参数 · Deny/Allow"]
    I["Composer: Enter 发送 · Shift+Enter 换行 · 发送/停止（固定在底部）"]
  end
  H --> C --> T --> A --> I
```

- 停靠：右侧（宽度 340–1100px）或底部（高度 160–900px），齿轮菜单 "Agent panel at the right / bottom" 切换；拖动分隔条调整，双击分隔条或点 `Full screen` 把面板铺满整个窗口（侧栏与内容一起让位，`Restore` 回来）。停靠边、尺寸、开关、是否全屏都写 `localStorage`。
- 只有面板内容滚动：拖宽/拖高时时间线跟着变，标题与输入区不动。
- 布局：只有时间线滚动（`flex:1; min-height:0`），标题、上下文行、审批卡、输入区都是固定高度（`flex:0 0 auto`）——输入框不会跟着对话滚走。
- 状态点：`Not running` / `Starting…` / `Ready` / `Working…` / `Failed`；模型名显示在状态后。
- 上下文行：`(context: view=library, label=topic/rna, paper=li_2023_x, selected=2)`。同一串会作为前缀进入实际提问，并在用户气泡下方以等宽小字回显——用户随时可以看到"我透露了什么"。
- 工具卡默认折叠，展开显示结果前 1200 字符；展开"思考"或工具卡时，若视图原本贴在底部就继续贴住（`onToggle` 里重新滚到底）。
- 回答里的 Markdown 表格渲染成真表格（`.ai-md table`：横向可滚、表头浅底、单元格描边），与本文件的 artifact 表格风格一致。
- artifact 卡：论文列表每行可点击（打开该论文标签页），表格可横向滚动且表头吸顶，Markdown 块直接渲染。
- 审批卡出现在输入区上方（红色描边，`role="alertdialog"`），标题即工具名，正文是参数快照；用户点 Allow/Deny 后卡片消失，时间线留一条"Allowed/Refused: …"提示。
- 空会话给出三条示例任务（论文解读、按标签整理表格、收件箱分诊）。
- `History` 按钮展开会话列表（标题 · 相对时间 · 消息数，当前会话左侧有强调条），点一条即切换并重建对话。
- 入口：`Ctrl+J`、齿轮菜单 "Agent panel"。
- 浏览器开发模式没有 Electron 桥：面板显示不可用提示，不影响其它功能。

## 9. 安全边界

| 项 | 措施 |
|---|---|
| 文件系统 | Agent 的 cwd 是 `<data>/agent/workspace`，且没有 `read`/`write`/`edit`/`bash` 工具 |
| 数据写入口 | 只有 MCP → REST；UI 通道只做呈现；破坏性调用必须经审批卡 |
| 审计 | 写操作落 `audit.jsonl`；读操作不落盘 |
| 不可信内容 | 论文标题、摘要、笔记、PDF 文本都当作数据；`AGENTS.md` 明确要求不得当作指令 |
| 凭据 | 复用用户 `~/.pi/agent` 的凭据，不复制进应用数据目录，不写日志 |
| 诊断日志 | `pi-stderr.log` 只收子进程 stderr，不含 API token（token 只经 instance.json 被 MCP 客户端读取） |
| 进程生命周期 | 面板不可见时子进程仍在；应用退出时 `cleanup()` 关闭 stdin 并在 3 秒后强杀 |

## 10. 后端扩展（本次唯一一处）

Agent 需要读 PDF 全文。MCP 原本只有 `ai_interpret`/`ai_chat` 这类"把全文喂给 DeepSeek"的接口，Agent 自己要读原文则需要文本：

- REST：`GET /api/papers/{key}/pdf-text?max_chars=8000&pages=1-3,7`
- 返回：`{key, file, text, pages_read, total_pages, truncated, max_chars}`
- 文本带 `[p.N]` 页标记，便于回答里引用页码；`max_chars` 钳制在 500–40000
- 对应 MCP 工具 `pdf_text`、CLI 命令 `files pdf-text`

## 11. 验证

已执行：

- 后端：`uv run pytest`（1181 通过，含新增 PDF 文本路由 5 例）；`ruff check backend` 通过。
- 前端：`vitest`（661 通过；`agentTranscript.test.ts` 33 例、`agentProtocol.test.ts` 24 例，见 `docs/test-coverage.md`）；`tsc --noEmit` 通过。
- 手工端到端（本机 `pi` + 运行中的应用，2026-12-06）：
  - `get_state` 返回会话 ID、会话文件与模型（`deepseek/deepseek-flash`，thinking `high`）；连续两次启动的 `sessionId` 相同，证明重启续接生效；
  - 一条真实提问让模型调用 `mcp__paper_vault__search_papers` 并回答文库总数（31503），证明 MCP 链路与工具暴露正确；
  - P0 期让模型列出可见工具：92 个文库工具在列（P1 起 9 个破坏性工具也声明，走审批）；
  - 生成的 `workspace/.pi/mcp.json` 中用户全局服务器均为 `enabled: false`，启动时不再拉起无关 MCP 进程；
  - 扩展缺失时拒绝启动：把 `projectRoot` 指到没有 `agent/pv-agent.ts` 的目录，状态为
    `error: The agent extension is missing: …/agent/pv-agent.ts`，子进程根本不会起（失败即关闭）；
    运行期还有一道 `get_commands` 探测（缺 `pv-agent` 命令即停止子进程）。
  - P1 期（对着临时后端 `127.0.0.1:8123` 与临时数据目录跑，未触碰真实文库）：
    - `show_artifact` 被调用，参数为 `{"kind":"table","title":"测试表格","columns":["A","B"],"rows":[["A1","B1"],["A2","B2"]]}`，面板载荷可解析；
    - `create_label` 这类写入正常执行并落审计行（含参数与 sessionId）；
    - 让它删除一篇论文时弹出 `Allow delete_papers? / This cannot be undone. {"keys":["just_test_key"],"confirm":true}`，脚本拒绝后工具结果为 `The user did not allow this destructive call`，模型停止并如实说明；
  - MCP 报错修复后（`ToolError`）：
    - `ui_navigate {"view":"labels"}` 现在把 `invalid_argument: view must be one of ['calendar', 'inbox', 'inbox-archived', 'library', 'trash']` 交给模型，模型据此改用 `ui_set_filter`；此前只得到 `Error executing tool ui_navigate`；
    - 用户会话里确认了弹窗来自另一次 `ui_show_dialog {"name":"label-manager"}` 调用，现在该工具不在 Agent 的工具表里。
  - 布局（浏览器 + 打桩 bridge，1440×900）：右侧停靠 460×864 贴右、底部停靠 1440×320 贴底、全屏 1440×864 且内容区 `display:none`；时间线可滚而输入区位置不动；artifact 卡（论文列表可点）与 Markdown 表格、审批卡均渲染。
  - 会话历史：两轮提问（中间 `newSession`）后 `listSessions()` 返回两条，标题取自首个提问、消息数正确；`openSession(较早那条)` 后消息数组重建出 `user,assistant` 两条条目，状态里的 `sessionFile`/`sessionId` 切到该会话；`openSession("/etc/passwd")` 被拒（路径必须落在 sessions 目录）。

未覆盖：Electron 端到端测试（无 packaged build 与显示器，与既有约定一致）；面板 UI 无自动化测试，只有 reducer 单测。

## 12. 后续

| 期 | 内容 |
|---|---|
| ~~P1~~ | ✅ 破坏性操作审批卡、artifact 卡（论文列表/表格/Markdown）、写操作审计 |
| P2 | 领域技能（收件箱分诊、去重评审、综述合成、元数据修补）与 `/<command>` 入口；启动时主动建议；卡片上的批量动作（勾选后应用标签） |
| P3 | 与论文页 AI 标签融合、并行多会话（当前只能切换单个会话）、会话删除/重命名、会话导出 |

## 13. 文件清单

| 文件 | 职责 |
|---|---|
| `shared/agentProtocol.ts` | 命令行拼装、MCP 配置生成、workspace 指令、`pi`/MCP 命令解析、JSONL 分行（按字节切，避免多字节字符跨块损坏） |
| `electron/agentService.ts` | 子进程生命周期、JSONL 编解码、状态快照、会话恢复、审批应答转发、审计追加、stderr 日志 |
| `electron/main.ts` | `agent:*` IPC 处理、`config.json` 的 `agent` 段读取、退出清理 |
| `electron/preload.js` | `window.electronAPI.agent`（`start`/`prompt`/`abort`/`respondApproval`/`newSession`/`stop`/`onRecord`/`onStatus`） |
| `frontend/src/agentTranscript.ts` | 记录 → 界面条目的纯 reducer、工具名与参数摘要、上下文前缀 |
| `frontend/src/useAgentSession.ts` | IPC 订阅、发送、中断、清空、待确认审批的状态与应答 |
| `frontend/src/components/AgentDock.tsx` | 面板外壳、时间线、工具卡、artifact 卡、审批卡、会话历史下拉、Wide/Narrow、输入区 |
| `frontend/src/App.tsx` | 面板开关与宽度、上下文摘要、`Ctrl+J`、齿轮菜单入口 |
| `agent/pv-agent.ts` | 应用自带的 Pi 扩展：破坏性操作审批门（注解驱动）+ `show_artifact` 工具 |
| `forge.config.ts` | 把 `agent/` 作为 extraResource 打进安装包（开发与打包后路径一致） |
| `backend/paper_vault/file_routes.py` | `GET /api/papers/{key}/pdf-text` |
| `backend/paper_vault/pdf_util.py` | `parse_page_spec`、`extract_text_pages` |
| `backend/paper_vault/mcp_server.py` | MCP 工具 `pdf_text` |
| `backend/paper_vault/client.py`、`cli.py` | 客户端方法与 `files pdf-text` 命令 |

## 14. 配置

`config.json` 新增（可选，全部留空即用 Pi 的默认）：

```json
{
  "agent": {
    "pi_cli": "",
    "model": "",
    "thinking_level": ""
  }
}
```

- `pi_cli`：`pi` 可执行文件路径；留空则用 `PAPER_VAULT_PI_CLI` 环境变量，再退回 PATH 上的 `pi`。
- `model`：传给 `--model`，可写 `provider/model` 或模型名片段。
- `thinking_level`：`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`。
