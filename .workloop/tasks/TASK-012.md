---
id: TASK-012
title: Hide tab-strip native scrollbar and add edge fade affordances
item: REQ-003
status: merged
priority: P2
paths: frontend/src/components/Tabs.tsx, frontend/src/App.css, frontend/src/__tests__/Tabs.test.tsx
deps: -
verify: npm --prefix frontend run test -- src/__tests__/Tabs.test.tsx && npm --prefix frontend run typecheck
attempts: 1
branch: workloop/TASK-012
base: 13ab2b97f7fa8680337ec8e84c17a2d50ceeaaa2
created: 2026-12-15
verified_sha: 343ff04dfecf
verdict: pass
verdict_sha: 343ff04dfecf
risk: T1
merged_sha: 19b4a1ae10d2
---
## 目标

隐藏 `.tabs-nav--scrollable` 的原生横向滚动条（保留 `overflow-x: auto` 的滚轮/触控板/触摸滚动），并用仅在对应方向仍有 tab 时显示的左右边缘渐变提示替代；保留现有滚动按钮（含 `aria-label`/`title`/禁用态）、滚轮转换、键盘聚焦与 active tab `scrollIntoView`，未溢出时（`AddPaperDialog` 等）行为与布局不变。补齐 `frontend/src/__tests__/Tabs.test.tsx` 的 CSS 契约与方向性渐变测试，并保持既有测试全绿。

## AC mapping

AC-1 → frontend/src/__tests__/Tabs.test.tsx::hides the native horizontal scrollbar and styles edge fades on the scrollable tab strip
AC-2 → frontend/src/__tests__/Tabs.test.tsx::shows edge fades only toward directions with off-screen tabs
AC-3 → frontend/src/__tests__/Tabs.test.tsx::shows scroll controls and scrolls horizontally when the tab strip overflows
AC-4 → frontend/src/__tests__/Tabs.test.tsx::converts vertical wheel to horizontal scroll only while overflowing
AC-5 → frontend/src/__tests__/Tabs.test.tsx::scrolls the active tab into view on selection and restore
AC-6 → frontend/src/__tests__/Tabs.test.tsx::selects every narrow-width tab by mouse and keyboard
AC-7 → frontend/src/__tests__/Tabs.test.tsx::keeps the single-row layout without scroll controls when tabs fit
AC-8 → frontend/src/__tests__/Tabs.test.tsx::recomputes overflow when the strip is resized

## 备注

- `App.css`（通用 `/* ===== Tabs ===== */` 区域）：
  - `.tabs-nav--scrollable`：把 `scrollbar-width: thin;` 改为 `scrollbar-width: none;`，保留 `overflow-x: auto; overflow-y: hidden;`；新增 `.tabs-nav--scrollable::-webkit-scrollbar { display: none; }`（覆盖文件末尾全局 `::-webkit-scrollbar` 的 8px 规则；Electron/Chromium 下两条同时生效）。
  - 用 `.tabs-nav-viewport` 规则替换现有 `.tabs-nav-wrap > .tabs-nav`：
    - `.tabs-nav-viewport { position: relative; display: flex; flex: 1; min-width: 0; }`
    - `.tabs-nav-viewport > .tabs-nav { flex: 1; min-width: 0; }`
  - 边缘渐变：`.tabs-nav-viewport::before, .tabs-nav-viewport::after` 绝对定位（`top: 0; bottom: 0`，宽约 18px）、`pointer-events: none`、`opacity: 0`、`transition: opacity 0.15s ease`、`z-index: 1`；`::before { left: 0; background: linear-gradient(to right, var(--bg-secondary), transparent); }`，`::after { right: 0; background: linear-gradient(to left, var(--bg-secondary), transparent); }`；`.tabs-nav-viewport--fade-left::before { opacity: 1; }`、`.tabs-nav-viewport--fade-right::after { opacity: 1; }`。遮罩挂在非滚动的 viewport 上，不随 nav 内容滚动，也不覆盖两侧按钮（按钮是 viewport 外面的 sibling）。
  - `.tabs-nav-scroll-btn`、`.tabs-nav-wrap`、`.tabs-nav--scrollable .tabs-tab-wrap`、`.paper-tab-sidebar .tabs-nav--scrollable .tabs-tab` 保持不变。
- `Tabs.tsx`：
  - 在 `<div className="tabs-nav-wrap">` 内、左右滚动按钮之间，为 `<nav ref={navRef} className={...}>` 外包一层：
    `<div className={"tabs-nav-viewport" + (canScrollLeft ? " tabs-nav-viewport--fade-left" : "") + (canScrollRight ? " tabs-nav-viewport--fade-right" : "")}>`。
  - 复用现有 `canScrollLeft` / `canScrollRight`（`updateScrollState` 仅在 `overflowing` 时才置 true，因此未溢出时两个 fade 类都不会出现）。不改 `overflow`/滚动按钮渲染条件、wheel effect、ResizeObserver、active/focus `scrollIntoView`、拖拽/关闭/`keepMounted` 逻辑与 props。
- `Tabs.test.tsx`：
  - 保留现有 6 个测试名与逻辑（name 必须与 AC mapping 完全一致），补充少量断言：
    - `shows scroll controls and scrolls horizontally when the tab strip overflows`：额外断言左右按钮 `title` 属性（`Scroll tabs left` / `Scroll tabs right`）。
    - `keeps the single-row layout without scroll controls when tabs fit`：额外断言 `.tabs-nav-viewport` 不含 `tabs-nav-viewport--fade-left` / `--fade-right`。
    - `recomputes overflow when the strip is resized`：溢出时断言 `.tabs-nav-viewport` 含 `tabs-nav-viewport--fade-right`，缩回不溢出后 fade 类消失。
  - 新增 `hides the native horizontal scrollbar and styles edge fades on the scrollable tab strip`：用 `node:fs` 的 `readFileSync` 读取 `frontend/src/App.css`（参照 `refreshDocs.test.ts` 用 `fileURLToPath(import.meta.url)` 定位路径），用正则断言 `.tabs-nav--scrollable` 规则块包含 `overflow-x: auto`、`scrollbar-width: none` 且不含 `scrollbar-width: thin`；`.tabs-nav--scrollable::-webkit-scrollbar` 规则块包含 `display: none`；存在 `.tabs-nav-viewport--fade-left::before` 与 `.tabs-nav-viewport--fade-right::after` 的 `opacity: 1` 规则以及 `pointer-events: none` 的遮罩基础规则。
  - 新增 `shows edge fades only toward directions with off-screen tabs`：`geometry = { scrollWidth: 600, clientWidth: 200 }` 渲染 8 个 tab；初始 viewport 有 `--fade-right`、无 `--fade-left`；在 `act` 中设置 `nav.scrollLeft = 200` 并派发 `nav.dispatchEvent(new Event("scroll"))`（模拟原生/触控板滚动，同时验证滚动事件重算），断言左右两个 fade 类都有；再滚到最右端（设置 `scrollLeft = 400` 并派发 `scroll`），断言仅有 `--fade-left`、无 `--fade-right`；同时断言 `.tabs-nav` 仍含 `tabs-nav--scrollable`，左右滚动按钮仍存在且可用状态正确。
  - 不修改 `test-setup.ts`、不新增依赖。
- 完成后运行卡片 `verify` 命令（Tabs 测试 + frontend typecheck）。