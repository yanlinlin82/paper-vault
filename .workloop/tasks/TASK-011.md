---
id: TASK-011
title: Add visible paper sidebar toggle and closed layout
item: REQ-002
status: merged
priority: P2
paths: frontend/src/components/PaperSidebar.tsx, frontend/src/components/PaperDetail.tsx, frontend/src/App.tsx, frontend/src/App.css, frontend/src/__tests__/PaperSidebar.test.tsx
deps: TASK-010
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/PaperSidebar.test.tsx src/__tests__/ResizableHandle.test.tsx
attempts: 2
branch: workloop/TASK-011
base: a7420a47fb08d6f32157f4a27f06318d38981f47
created: 2026-12-15
last_failure: 6e7db9e27e29
verified_sha: 50b59f0fa74f
verdict: pass
verdict_sha: 50b59f0fa74f
risk: T1
merged_sha: c8bfae048557
---
## 目标

新增 `PaperSidebar` 组件承载 `.paper-tab-body` 右侧区域：打开且宽屏时渲染 `ResizableHandle`（保留 onResize 与 onDblClick toggle）和 `.paper-tab-sidebar`，侧栏顶部 header 放带图标、`aria-label`/`title`（"Hide sidebar"）的关闭按钮；`PaperDetail` 移除内联 handle/sidebar 块改用该组件。关闭时完全不渲染 handle 和 `.paper-tab-sidebar`（无边框/宽度），左侧内容占满，并在右边缘显示始终可见的重开按钮（"Show sidebar"，带 `aria-label`/`title`）。`App.tsx` 从 `useSidebarWidths` 取 `paperSidebarOpen` 与 open/close/toggle 回调并传给活跃 `PaperDetail`；拖动调整宽度仍经已有 `handlePaperSidebarResize` 并按 clamp helper 限制。补充 CSS 与 `PaperSidebar.test.tsx`，覆盖可见按钮关闭、关闭态 DOM/宽度回收与重开、宽度恢复渲染、拖拽回调与 handle 双击 toggle。

## AC mapping

AC-1 → frontend/src/__tests__/PaperSidebar.test.tsx::open sidebar shows a labelled toggle button that closes it
AC-2 → frontend/src/__tests__/PaperSidebar.test.tsx::closed sidebar reclaims space, omits handle/border, and shows reopen button
AC-4 → frontend/src/__tests__/PaperSidebar.test.tsx::keeps drag-resize and double-click handle behavior

## 备注

`PaperSidebar` 保持纯展示（回调通过 props），避免在测试中挂载完整 `PaperDetail`。默认 props 兼容无回调场景。窄屏逻辑由后续卡片添加，此卡只保证宽屏 docked 行为正确。