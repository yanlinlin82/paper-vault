---
id: TASK-001
item: REQ-001
status: merged
priority: P1
paths: frontend/src/components/RefreshButton.tsx, frontend/src/__tests__/RefreshButton.test.tsx, frontend/src/App.css
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/RefreshButton.test.tsx
attempts: 1
branch: workloop/TASK-001
base: 950931b8ba8cbb071cef86fc8f93bc4d8451d78b
created: 2026-12-15
verified_sha: 74813cd8863c
verdict: pass
verdict_sha: 74813cd8863c
risk: T1
merged_sha: 704e897d5663
---
## 目标
提供一个可复用的可见手动刷新按钮组件 `RefreshButton`，带无障碍名称、忙碌禁用态与图标，并补充样式。

## AC mapping
AC-1 → frontend/src/__tests__/RefreshButton.test.tsx::renders an accessible Refresh button and calls onRefresh

## 备注
- 新建 `frontend/src/components/RefreshButton.tsx`，props：`onRefresh: () => void`、`refreshing?: boolean`、`className?: string`、`title?: string`（默认说明从后端重新加载论文、标签和标签样式）。渲染真正的 `<button type="button">`，可见文字 `Refresh`（保证 accessible name，同时可加 `aria-label="Refresh"`），刷新图标用内联 SVG（与仓库现有内联图标风格一致），`disabled={refreshing}`、`aria-busy={refreshing}`；忙碌时可用旋转/禁用视觉但不改文字破坏可访问名称。
- 复用现有 `.btn` / `.btn-secondary` 基础类，并可加专用类（例如 `refresh-btn`）；如需紧凑样式放到 `App.css`，并新增 `.app-tab-refresh` 一类适配主标签栏高度。
- 测试 `frontend/src/__tests__/RefreshButton.test.tsx`（testing-library + userEvent）：
  - `renders an accessible Refresh button and calls onRefresh`（按 name `/refresh/i` 找到按钮，点击后回调一次）；
  - `shows a busy disabled state while refreshing`（`refreshing` 时 `disabled` 且 `aria-busy="true"`，不触发回调）。
- 不修改 `App.tsx` / `Sidebar.tsx`；本卡只交付组件、样式和组件测试。样式类名保持向后兼容，不要把 `.btn` 原有规则改坏。