---
id: TASK-017
title: Labels header style regression tests and coverage docs
item: REQ-006
status: merged
priority: P2
paths: frontend/src/__tests__/labelsHeaderStyles.test.ts, docs/test-coverage.md
deps: TASK-016
verify: npm --prefix frontend run test -- src/__tests__/labelsHeaderStyles.test.ts
attempts: 1
branch: workloop/TASK-017
base: 6705b67ab90cfc82266e809088b25a2fcf1a3eb0
created: 2026-12-15
verified_sha: 3c7b6dd693b7
verdict: pass
verdict_sha: 3c7b6dd693b7
risk: T1
merged_sha: 34ceebe70b62
---
## 目标
为 Labels 标题栏按钮的命中区、图标尺寸、hover/focus-visible、间距与紧凑标题内边距补充基于 `App.css` 的回归测试，并按实际测试运行结果更新覆盖文档。

## AC mapping
AC-2 → frontend/src/__tests__/labelsHeaderStyles.test.ts::styles Labels header action buttons with a 24-28px square hit area and readable SVG sizing
AC-3 → frontend/src/__tests__/labelsHeaderStyles.test.ts::defines hover and focus-visible states plus consistent spacing and compact header padding

## 备注
- 新建 `frontend/src/__tests__/labelsHeaderStyles.test.ts`（参考 `Tabs.test.tsx` / `PaperSidebar.test.tsx` 的 CSS 读取方式）：用 `node:fs` 的 `readFileSync` 读取 `resolve(dirname(fileURLToPath(import.meta.url)), "../App.css")`；写一个辅助函数按选择器提取单条规则体（对 `.`/`:` 等转义，正则匹配 `选择器\s*\{([^}]*)\}`，确保 `.btn-icon {` 不会匹配 `.btn-icon:hover {`）。测试不依赖 DOM 渲染，只断言 CSS 规则文本：
  - 测试 `styles Labels header action buttons with a 24-28px square hit area and readable SVG sizing`（名称与 AC-2 完全一致）：
    - 提取 `.btn-icon` 规则，断言存在 `width: Npx` 与 `height: Npx`，两者相等且 `24 <= N <= 28`；
    - 断言 `display: inline-flex`（或 `flex`）、`align-items: center`、`justify-content: center`；
    - 断言 `padding: 0`（允许 `0px`），不得是旧值 `0 4px`；
    - 断言 `color` 不是 `var(--text-muted)`，应为 `var(--text-secondary)`、`var(--text-primary)` 或 `var(--text-color)`；
    - 提取 `.btn-icon svg` 规则，断言存在 `width: Mpx` 与 `height: Mpx`，两者相等且 `14 <= M <= 20`。
  - 测试 `defines hover and focus-visible states plus consistent spacing and compact header padding`（名称与 AC-3 完全一致）：
    - 断言 `.btn-icon:hover` 规则存在且包含 `background:` 与 `color:`；
    - 断言 `.btn-icon:focus-visible` 规则存在且包含 `outline:`（匹配 `outline:\s*[^;]*var\(--accent\)` 或至少非 `none`）；
    - 提取 `.labels-header-actions` 规则，断言 `display: flex`、`align-items: center`，并从 `gap:` 解析数值（px/rem 均换算为 px）断言 `>= 2px`；
    - 提取 `.sidebar-section-title` 规则的 `padding`，解析四个方向值（支持 4 值/2 值/1 值简写），断言上下 padding 均 `<= 6px`（标题行保持紧凑）。
- 更新 `docs/test-coverage.md`：先运行 `npm --prefix frontend run test`，按输出的实际 `Test Files` / `Tests` 数量更新顶部 Current Status 表的前端单元测试计数；更新 `Sidebar` 行的测试数量与关键场景描述（包含新的图标/可访问名称、动作不折叠、样式回归场景），必要时在表格中说明新增的 CSS 回归测试文件 `src/__tests__/labelsHeaderStyles.test.ts`；不要臆测数字。
- 不要修改 `App.css`、`Sidebar.tsx`、`LabelsHeaderActions.tsx` 或 `Sidebar.test.tsx`（这些属于前置任务卡片）；若发现样式断言与实现不符，回报问题而不是在本卡片内改产品代码。
- 完成后运行卡片 `verify` 命令。