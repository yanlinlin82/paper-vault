---
id: TASK-008
title: Make overflowing Tabs strip horizontally scrollable
item: BUG-003
status: merged
priority: P1
paths: frontend/src/components/Tabs.tsx, frontend/src/App.css, frontend/src/__tests__/Tabs.test.tsx
deps: -
verify: npm --prefix frontend run test -- src/__tests__/Tabs.test.tsx && npm --prefix frontend run typecheck
attempts: 1
branch: workloop/TASK-008
base: cc9222a9c99621c2864a688e9d757cec215c0b16
created: 2026-12-15
verified_sha: 2f037bc28143
verdict: pass
verdict_sha: 2f037bc28143
risk: T1
merged_sha: 8652965f0c6c
---
## 目标
让共享 `Tabs` 组件在 tab strip 溢出时自动提供横向滚动、滚轮/触控板横向导航、可见左右滚动按钮，并在选中/恢复/键盘聚焦时把 tab 滚入可视区；未溢出时保持现有单行布局和 DOM 行为不变（不破坏 `AddPaperDialog` 等调用方）。补齐 `frontend/src/__tests__/Tabs.test.tsx` 覆盖所有验收场景。

## AC mapping
AC-1 → frontend/src/__tests__/Tabs.test.tsx::shows scroll controls and scrolls horizontally when the tab strip overflows
AC-2 → frontend/src/__tests__/Tabs.test.tsx::converts vertical wheel to horizontal scroll only while overflowing
AC-3 → frontend/src/__tests__/Tabs.test.tsx::scrolls the active tab into view on selection and restore
AC-4 → frontend/src/__tests__/Tabs.test.tsx::selects every narrow-width tab by mouse and keyboard
AC-5 → frontend/src/__tests__/Tabs.test.tsx::keeps the single-row layout without scroll controls when tabs fit
AC-6 → frontend/src/__tests__/Tabs.test.tsx::recomputes overflow when the strip is resized

## 备注
- `Tabs.tsx` 实现要点（不新增必填 props，不改调用方）：
  - 增加 `navRef = useRef<HTMLElement>(null)`，把 `<nav className="tabs-nav">` 包在 `<div className="tabs-nav-wrap">` 中；当 `overflow` 时给 nav 追加 `tabs-nav--scrollable` 类，并在 nav 前后各渲染一个 `<button type="button" className="tabs-nav-scroll-btn ..." aria-label="Scroll tabs left/right" title="Scroll tabs left/right">`。
  - 状态 `overflow`、`canScrollLeft`、`canScrollRight`；用 `useCallback` 定义 `updateScrollState()`：读取 `nav.scrollWidth > nav.clientWidth + 1`、`nav.scrollLeft > 1`、`nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1`。在 `useLayoutEffect`（依赖 `tabs.length`）中调用一次；另用 `useEffect` 注册 `ResizeObserver`（observe nav）、`window` 的 `resize` 监听和 nav 的 `scroll` 监听并在 cleanup 移除，使侧栏拖动宽度变化能重算溢出。
  - `scrollByTabs(dir)`：`const step = Math.max(80, Math.floor(nav.clientWidth * 0.6)); const max = Math.max(0, nav.scrollWidth - nav.clientWidth); nav.scrollLeft = Math.min(max, Math.max(0, nav.scrollLeft + dir * step)); updateScrollState();`。左按钮 `disabled={!canScrollLeft}`，右按钮 `disabled={!canScrollRight}`。
  - 滚轮：在 `overflow` 为 true 时用 `nav.addEventListener("wheel", handler, { passive: false })`；仅当 `Math.abs(e.deltaY) >= Math.abs(e.deltaX) && e.deltaY !== 0` 时 `e.preventDefault(); nav.scrollLeft += e.deltaY; updateScrollState();`。横向 `deltaX` 交给浏览器原生 `overflow-x: auto`。`overflow` 变 false 时移除监听。
  - 激活 tab 可见：`useEffect` 依赖 `[overflow, activeId, tabs.length]`，overflow 时查询 `nav.querySelector<HTMLElement>(".tabs-tab-wrap.active .tabs-tab")` 并调用 `scrollIntoView({ block: "nearest", inline: "nearest" })`（覆盖首次恢复 activeTab 与后续选择）。tab `<button>` 增加 `onFocus={(e) => { if (overflow) e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" }); }}`，保证键盘 Tab 聚焦被裁剪的 tab 时也会滚入可视区。保留现有 drag/drop、close、keepMounted 行为与 className。
- `App.css` 在通用 `/* ===== Tabs ===== */` 区域追加：
  - `.tabs-nav-wrap { display: flex; align-items: stretch; flex-shrink: 0; min-width: 0; }`
  - `.tabs-nav-wrap > .tabs-nav { flex: 1; min-width: 0; }`
  - `.tabs-nav--scrollable { overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; }`
  - `.tabs-nav--scrollable .tabs-tab-wrap { flex-shrink: 0; }`
  - `.paper-tab-sidebar .tabs-nav--scrollable .tabs-tab { max-width: none; }`
  - `.tabs-nav-scroll-btn` 样式（背景、边框、宽度、光标、`:disabled` 透明度与 `cursor: default`，与 tab 行同高、垂直居中），不改变 `.paper-tab-sidebar` 现有 `overflow: hidden` 与 `.tabs-content` 布局。
- `Tabs.test.tsx`（vitest + jsdom + `@testing-library/react` + `@testing-library/user-event`）：
  - jsdom 无布局，用 `vi.spyOn(HTMLElement.prototype, "scrollWidth", "get")` / `"clientWidth"`（或 `Object.defineProperty` 针对 `.tabs-nav` 元素）按测试模拟尺寸，`afterEach` 调用 `vi.restoreAllMocks()` 恢复；若 spy 不适用于 jsdom 的 getter，可改用可变的模块级几何变量 + prototype getter 并在 `afterEach` 还原原始 descriptor。`scrollLeft` 在 jsdom 可直接赋值；`test-setup.ts` 已提供 `Element.prototype.scrollIntoView = vi.fn()` 与空 `ResizeObserver`，断言前 `vi.clearAllMocks()`。
  - 测试名必须与 AC mapping 完全一致：
    - `shows scroll controls and scrolls horizontally when the tab strip overflows`：mock `scrollWidth=600, clientWidth=200`，render 8 tabs；断言存在左右按钮（按 aria-label 查询）、左按钮初始 disabled、右按钮可用；点击右按钮后 `nav.scrollLeft > 0` 且左按钮可用；点击直到右端时右按钮 disabled。
    - `converts vertical wheel to horizontal scroll only while overflowing`：溢出时在 `.tabs-nav` 上 `dispatchEvent(new WheelEvent("wheel", { deltaY: 50, bubbles: true, cancelable: true }))`，断言 `event.defaultPrevented === true` 且 `nav.scrollLeft` 增大；不溢出时同样派发，断言 `defaultPrevented === false` 且 `scrollLeft` 不变。
    - `scrolls the active tab into view on selection and restore`：溢出宽度下受控渲染（用带 `useState` 的小 wrapper 或 `rerender`）初始 `activeTab="bibtex"`，断言 `scrollIntoView` 被调用且 `mock.contexts.at(-1)` 是 BibTeX 按钮、参数为 `{ block: "nearest", inline: "nearest" }`；清空 mock 后点击/切换到另一个 tab（如 Abstract→BibTeX），断言 BibTeX 按钮再次被滚入视野。
    - `selects every narrow-width tab by mouse and keyboard`：8 个 tab 在溢出宽度下，循环点击每个 tab 断言 `onTabChange` 收到对应 id/激活状态更新；再对每个 tab 按钮 `.focus()` 后 `await user.keyboard("{Enter}")`（以及至少一个用 `" "`）断言可选且 `scrollIntoView` 在聚焦时被调用。
    - `keeps the single-row layout without scroll controls when tabs fit`：mock `scrollWidth <= clientWidth`，断言不渲染任何 `.tabs-nav-scroll-btn`、nav 不含 `tabs-nav--scrollable`、点击 tab 正常切换且不调用 `scrollIntoView`（模拟 AddPaperDialog 等现有用法）。
    - `recomputes overflow when the strip is resized`：用可变几何变量先 mock 不溢出，render 后无滚动按钮；改为溢出并在 `act` 中 `window.dispatchEvent(new Event("resize"))`，断言按钮出现；再改回不溢出并派发 resize，断言按钮消失。
- 不要修改 `Tabs` 的 props 接口、`PaperDetail.tsx`、`AddPaperDialog.tsx` 或 `test-setup.ts`。完成后运行卡片 `verify` 命令（Tabs 测试 + frontend typecheck）。