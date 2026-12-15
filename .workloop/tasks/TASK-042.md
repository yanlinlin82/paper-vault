---
id: TASK-042
title: Narrow-window library sidebar drawer
commit_title: Add narrow-window library sidebar drawer
item: REQ-015
status: merged
priority: P2
paths: frontend/src/useAutoHideLibrarySidebar.ts, frontend/src/components/LibrarySidebar.tsx, frontend/src/components/PanelIcon.tsx, frontend/src/components/PaperSidebar.tsx, frontend/src/App.css, frontend/src/__tests__/LibrarySidebar.test.tsx
deps: TASK-041
verify: npm --prefix frontend run test -- src/__tests__/LibrarySidebar.test.tsx src/__tests__/PaperSidebar.test.tsx
attempts: 1
branch: workloop/TASK-042
base: e2ff4eae109cea31f9090b7dc2eea2316f16d58b
created: 2026-12-16
blocked_at: out-of-scope
dec: -
verified_sha: f2ee677e79f6
verdict: pass
verdict_sha: f2ee677e79f6
risk: T1
merged_sha: 82342272b786
---
## 目标

1. 用参考实现覆盖六个文件：
   `cp -a /tmp/pv-responsive-layout/files/. .` 后确认以下文件均为参考内容：
   - `frontend/src/useAutoHideLibrarySidebar.ts`（新）
   - `frontend/src/components/LibrarySidebar.tsx`（新）
   - `frontend/src/components/PanelIcon.tsx`（新）
   - `frontend/src/components/PaperSidebar.tsx`（改为引用 `PanelIcon`）
   - `frontend/src/App.css`（`.library-sidebar-drawer` / `.library-sidebar-backdrop` / `.library-sidebar-reopen` 与 `.app-body-main { position: relative; }`）
   - `frontend/src/__tests__/LibrarySidebar.test.tsx`（新）
2. 在 `LibrarySidebar.test.tsx` 的 `describe("LibrarySidebar", ...)` 内补一个测试，确认同一份 `sidebarProps` 在 docked 与 drawer 两种模式下都透传：

```tsx
it("forwards the sidebar props in docked and drawer modes", () => {
  const onViewChange = vi.fn();
  setViewportWidth(1440);
  const { unmount } = render(
    <LibrarySidebar sidebarProps={makeSidebarProps(onViewChange)} width={220} />,
  );

  fireEvent.click(screen.getByText("Trash"));
  expect(onViewChange).toHaveBeenCalledWith("trash");
  unmount();

  onViewChange.mockClear();
  setViewportWidth(800);
  render(
    <LibrarySidebar sidebarProps={makeSidebarProps(onViewChange)} width={220} />,
  );

  fireEvent.click(screen.getByLabelText("Show sidebar"));
  fireEvent.click(screen.getByText("Trash"));
  expect(onViewChange).toHaveBeenCalledWith("trash");
});
```

## AC mapping

AC-14 → frontend/src/__tests__/LibrarySidebar.test.tsx::docks the sidebar with a resize handle in a wide window
AC-15 → frontend/src/__tests__/LibrarySidebar.test.tsx::omits the resize handle when resizing is not offered
AC-16 → frontend/src/__tests__/LibrarySidebar.test.tsx::hides the sidebar behind a reopen button in a narrow window
AC-17 → frontend/src/__tests__/LibrarySidebar.test.tsx::opens the sidebar as an overlay drawer and closes it from the backdrop
AC-18 → frontend/src/__tests__/LibrarySidebar.test.tsx::closes the drawer on Escape and after choosing a sidebar item
AC-19 → frontend/src/__tests__/LibrarySidebar.test.tsx::docks the sidebar again when the window widens
AC-20 → frontend/src/__tests__/LibrarySidebar.test.tsx::hides the docked sidebar when the window narrows
AC-21 → frontend/src/__tests__/LibrarySidebar.test.tsx::forwards the sidebar props in docked and drawer modes
AC-26 → frontend/src/__tests__/PaperSidebar.test.tsx::narrow drawer renders hide toggle in tabs row and keeps dismiss and scroll controls

## 备注

- 依赖 `layout` 卡（`useAutoHideLibrarySidebar` 引用 `shouldAutoHideLibrarySidebar`）。
- 不改 `useNarrowPaperLayout.ts` 及其 ≤ 899 px 匹配逻辑；`PaperSidebar.tsx` 仅是把内联 `PanelIcon` 移到共享组件。
- `App.tsx` 的接线在 `wiring` 卡完成，本卡不要改 `App.tsx`，否则与它并行冲突；本卡验证只需两个组件测试文件。
- `App.css` 头部/尾部已有 paper-sidebar 抽屉样式，只新增参考文件里的三个 drawer 规则和 `.app-body-main` 的 `position: relative`，不要重排其他 CSS。