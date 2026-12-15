---
id: TASK-016
title: Legible SVG icons for Labels header actions
item: REQ-006
status: merged
priority: P2
paths: frontend/src/components/LabelsHeaderActions.tsx, frontend/src/components/Sidebar.tsx, frontend/src/App.css, frontend/src/__tests__/Sidebar.test.tsx
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/Sidebar.test.tsx
attempts: 1
branch: workloop/TASK-016
base: f55926b363132432868a51b6ce9c3daf22ab7a95
created: 2026-12-15
verified_sha: 695b8531ca25
verdict: pass
verdict_sha: 695b8531ca25
risk: T1
merged_sha: 94bc378b346b
---
## 目标
把 Labels 标题栏四个操作按钮从内联 unicode 字形改为清晰的内联 SVG 图标，扩大并统一点击命中区，保留原有四个动作与 tooltip 语义并补充 `aria-label`，同时更新现有选择器测试并新增回归测试。

## AC mapping
AC-1 → frontend/src/__tests__/Sidebar.test.tsx::renders legible SVG icons with tooltips and accessible names for all Labels header actions
AC-4 → frontend/src/__tests__/Sidebar.test.tsx::calls each Labels header action without collapsing the section and keeps Manage labels conditional
AC-5 → frontend/src/__tests__/Sidebar.test.tsx::calls onCreateLabel when the Create label action is clicked

## 备注
- 新建 `frontend/src/components/LabelsHeaderActions.tsx`（默认导出函数组件）：
  - props：`onExpandAll: () => void`、`onCollapseAll: () => void`、`onManageLabels?: () => void`、`onCreateLabel?: () => void`；
  - 根元素 `<div className="labels-header-actions">`，四个 `<button type="button" className="btn-icon">`；Manage labels 按钮保持仅在 `onManageLabels` 存在时渲染，Create label 按钮保持始终渲染；
  - 每个按钮保留原 `title`（`Expand all` / `Collapse all` / `Manage labels` / `Create label`），并新增同名 `aria-label`；`onClick` 内先 `e.stopPropagation()` 再调用对应回调（或 `onCreateLabel?.()`），保持点击按钮不会触发标题行的折叠切换；
  - 用内联 SVG 替换所有 unicode 字形：`xmlns="http://www.w3.org/2000/svg"`、`width={16}`、`height={16}`、`viewBox="0 0 24 24"`、`fill="none"`、`stroke="currentColor"`、`strokeWidth={2}`、`strokeLinecap="round"`、`strokeLinejoin="round"`、`aria-hidden="true"`、`focusable="false"`；四个图标形状互不相同（例如 Expand all 向外四角、Collapse all 向内四角、Manage labels 齿轮、Create label 加号），不保留任何 `⊞`/`⊟`/`⚙`/`+` 文本节点，不添加内联 `fontSize` 或 `style`。
- 修改 `frontend/src/components/Sidebar.tsx`：删除 Labels 标题内现有 `<div style={{ display: "flex", gap: "0.15rem" }}>` 及其四个按钮，替换为 `<LabelsHeaderActions onExpandAll={handleExpandAll} onCollapseAll={handleCollapseAll} onManageLabels={onManageLabels} onCreateLabel={onCreateLabel} />`；保留 `sidebar-section-title sidebar-section-title--clickable` 容器、`onClick` 折叠逻辑、`title={labelsCollapsed ? "Expand Labels" : "Collapse Labels"}` 与箭头 span 不变；确认无未使用 import。
- 修改 `frontend/src/App.css`：
  - 新增 `.labels-header-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }`；
  - 更新 `.btn-icon`：`display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; background: none; border: none; color: var(--text-secondary); cursor: pointer; line-height: 1; border-radius: 5px;`（保留/移除 `font-size` 均可，但不得再依赖字号控制图标大小）；
  - 新增 `.btn-icon svg { display: block; width: 16px; height: 16px; pointer-events: none; }`；
  - 保留并更新 `.btn-icon:hover { color: var(--text-color); background: var(--hover-bg); }`；
  - 新增 `.btn-icon:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }`；
  - 调整 `.sidebar-section-title`：把 `padding: 6px 12px 4px;` 改为 `padding: 3px 8px 3px 12px;` 并加 `gap: 4px;`，保持窗口紧凑（其余 font-size/weight/letter-spacing/color/display/align-items/justify-content 不变）。
- 修改 `frontend/src/__tests__/Sidebar.test.tsx`：
  - 将 `calls onCreateLabel when + button is clicked` 改为 `calls onCreateLabel when the Create label action is clicked`，用 `screen.getByRole("button", { name: "Create label" })` 点击（保留等待 `await screen.findByText("AI")` 与断言 `onCreateLabel` 调用一次）；
  - 保留 `collapse all hides sub-labels and expand all brings them back` 与 `expand all also re-opens the collapsed Labels section` 不变（依赖 `title`）；
  - 新增测试 `renders legible SVG icons with tooltips and accessible names for all Labels header actions`：渲染带 `onManageLabels={vi.fn()}` 与 `onCreateLabel={vi.fn()}` 的 Sidebar，等待 `await screen.findByText("AI")`；对 `["Expand all", "Collapse all", "Manage labels", "Create label"]` 逐个用 `screen.getByRole("button", { name })` 断言 `title` 等于该名称、`aria-label` 等于该名称、`type="button"`、无内联 `style` 属性、包含一个 `aria-hidden="true"` 的 `<svg>`，其 `width`/`height` 数值 ≥ 14 且 `svg.querySelectorAll("path, line, polyline, polygon, rect, circle").length > 0`；断言四个 SVG 的 `innerHTML` 两两不同；断言 Labels 标题容器文本不包含 `⊞`/`⊟`/`⚙`/`+`；
  - 新增测试 `calls each Labels header action without collapsing the section and keeps Manage labels conditional`：渲染带 `onManageLabels`/`onCreateLabel` spy 的 Sidebar，等待 `await screen.findByText("Deep Learning")`；点击 `Collapse all` 后断言 `Deep Learning` 消失且仍显示 `getByTitle("Collapse Labels")`（标题行未误折叠）；点击 `Expand all` 后 `Deep Learning` 回来且 `getByTitle("Collapse Labels")` 仍在；点击 `Manage labels` 断言 spy 调用一次且 `getByTitle("Collapse Labels")` 仍在；点击 `Create label` 断言 spy 调用一次且 `getByTitle("Collapse Labels")` 仍在；随后 `rerender(<Sidebar {...defaultProps} />)`（不传 `onManageLabels`）并断言 `screen.queryByRole("button", { name: "Manage labels" })` 不在文档中。
- 不要修改 `Inbox.tsx`、`LabelContextMenu.tsx`、其他侧栏样式或后端/Electron 代码；不要修改 `docs/test-coverage.md`（由后续卡片统一更新）。
- 完成后运行卡片 `verify` 命令（frontend typecheck + Sidebar 测试）。