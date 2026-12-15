---
id: TASK-013
title: Move Hide sidebar toggle into sidebar tabs row
item: REQ-004
status: merged
priority: P2
paths: frontend/src/components/PaperSidebar.tsx, frontend/src/components/PaperDetail.tsx, frontend/src/App.css, frontend/src/__tests__/PaperSidebar.test.tsx
deps: TASK-014
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/PaperSidebar.test.tsx src/__tests__/Tabs.test.tsx
attempts: 1
branch: workloop/TASK-013
base: 6e3f0edb024e426e90960d9ea74d690f0b59d08b
created: 2026-12-15
verified_sha: 6863acdac489
verdict: pass
verdict_sha: 6863acdac489
risk: T1
merged_sha: fcf7ad835818
---
## 目标

1. `PaperSidebar.tsx`：移除宽屏与窄屏 drawer 分支中的 `.paper-tab-sidebar-header`。`children` 类型扩展为 `ReactNode | ((navAction: ReactNode) => ReactNode)`；构造现有 `.paper-sidebar-toggle` 按钮（保持 `aria-label`/`title` 为 "Hide sidebar"、图标、onClick 关闭行为），当 `children` 为函数时把该按钮作为参数传入并渲染返回值。非函数 children 保持原样渲染。窄屏 Escape/backdrop、handle、closed 态 `.paper-sidebar-reopen` 行为不变。
2. `PaperDetail.tsx`：改用 `PaperSidebar` 渲染函数，将传入的 hide 按钮作为 `<Tabs navActions={...}>`。
3. `App.css`：删除 `.paper-tab-sidebar-header` 规则；新增 `.tabs-nav-actions`（flex、align-items center、flex-shrink 0、水平 padding、与 tab strip 一致的背景与底边框，不使用 absolute 定位）；保留 `.paper-sidebar-toggle` 尺寸/悬停/`:focus-visible` 规则。
4. `PaperSidebar.test.tsx`：更新 harness 使用 `PaperSidebar` 渲染函数 + 真实 `Tabs`；断言宽屏与窄屏 drawer 下 `.paper-tab-sidebar-header` 不存在、toggle 位于 `.tabs-nav-wrap` 内；窄屏模拟 `scrollWidth`/`clientWidth` 溢出时右滚动按钮存在且 toggle 在其之后、backdrop/Escape 关闭仍生效；保留按钮可访问名/title/点击关闭、closed 态重开、拖拽 resize 与 handle 双击用例；新增 App.css 文本断言：无 `.paper-tab-sidebar-header` 规则、`.tabs-nav-actions` 为 `flex-shrink: 0` 且非 absolute、`.paper-sidebar-toggle:focus-visible` 仍存在。

## AC mapping

AC-2 → frontend/src/__tests__/PaperSidebar.test.tsx::wide sidebar renders hide toggle inside the tabs row with no header
AC-3 → frontend/src/__tests__/PaperSidebar.test.tsx::narrow drawer renders hide toggle in tabs row and keeps dismiss and scroll controls
AC-4 → frontend/src/__tests__/PaperSidebar.test.tsx::open sidebar shows a labelled toggle button that closes it
AC-5 → frontend/src/__tests__/PaperSidebar.test.tsx::css removes header strip, keeps toggle focus styles, and docks nav actions without overlay
AC-6 → frontend/src/__tests__/PaperSidebar.test.tsx::closed sidebar reclaims space, omits handle/border, and shows reopen button

## 备注

依赖 `tabs-nav-action` 提供的 `navActions` prop。`SidebarHarness` 默认渲染 `Tabs`（含至少 3 个 tab）并把收到的 toggle 传入 `navActions`；需要断言的测试名称须与上方 AC mapping 完全一致。CSS 断言使用 `readFileSync` 读取 `../App.css` 的正则方式，与 `Tabs.test.tsx` 现有做法一致。