---
id: TASK-009
title: Responsive narrow-width paper sidebar drawer
item: REQ-002
status: merged
priority: P2
paths: frontend/src/useNarrowPaperLayout.ts, frontend/src/useNarrowPaperLayout.test.ts, frontend/src/components/PaperSidebar.tsx, frontend/src/components/PaperDetail.tsx, frontend/src/App.css, frontend/src/__tests__/PaperSidebar.test.tsx
deps: TASK-011
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/PaperSidebar.test.tsx src/__tests__/useNarrowPaperLayout.test.ts
attempts: 1
branch: workloop/TASK-009
base: eea94ea32680c35833863881eec5e55155be405c
created: 2026-12-15
verified_sha: 8657446721a3
verdict: pass
verdict_sha: 8657446721a3
risk: T1
merged_sha: aa7f869c9d6b
---
## 目标

新增 `useNarrowPaperLayout` hook：用 `window.matchMedia("(max-width: 899px)")` 返回 `isNarrow`，监听 change 并在卸载时清理；jsdom 无 `matchMedia` 时安全回退为 `false`。`PaperSidebar` 在 `isNarrow && sidebarOpen` 时以覆盖式 drawer 渲染侧栏（`position: absolute` 贴右、覆盖 `.paper-tab-body`，不挤占左侧 PDF 宽度），隐藏 resize handle，渲染半透明 backdrop 按钮，并支持 header 关闭按钮、点击 backdrop、按 `Escape` 三种 dismiss 方式；窄屏关闭态仍显示重开按钮。抽屉宽度取当前侧栏宽度并夹取到容器可用宽度（CSS `max-width` 约束）。补充 `useNarrowPaperLayout.test.ts` 与 `PaperSidebar.test.tsx` 窄屏用例，含窄屏打开为 drawer、backdrop/关闭按钮/Escape 关闭、无 handle。

## AC mapping

AC-5 → frontend/src/__tests__/PaperSidebar.test.tsx::narrow viewport renders sidebar as overlay drawer with dismiss controls
AC-6 → frontend/src/__tests__/PaperSidebar.test.tsx::toggle, width restore, and narrow modes are covered by frontend tests

## 备注

Escape 监听只在窄屏且侧栏打开时挂载，避免影响其他快捷键；不要覆盖输入框内 Escape 行为（仅当焦点不在 input/textarea 时处理，或阻止层级最小化）。样式复用现有 CSS 变量并适配浅/深主题。