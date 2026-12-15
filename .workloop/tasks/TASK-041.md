---
id: TASK-041
title: Adaptive column widths and auto-hide predicate
commit_title: Add preferred column widths and hide order
item: REQ-015
status: merged
priority: P2
paths: frontend/src/paperListLayout.ts, frontend/src/__tests__/paperListLayout.test.ts
deps: -
verify: npm --prefix frontend run test -- src/__tests__/paperListLayout.test.ts
attempts: 1
branch: workloop/TASK-041
base: 3d197eec2bdf1f0e26d742d5b977274899790d44
created: 2026-12-16
verified_sha: 7844836b4a43
verdict: pass
verdict_sha: 7844836b4a43
risk: T1
merged_sha: 7886dd671e79
---
## 目标

1. 用参考实现覆盖两个文件：
   `cp -a /tmp/pv-responsive-layout/files/frontend/src/paperListLayout.ts frontend/src/paperListLayout.ts`
   `cp -a /tmp/pv-responsive-layout/files/frontend/src/__tests__/paperListLayout.test.ts frontend/src/__tests__/paperListLayout.test.ts`
2. 在 `frontend/src/__tests__/paperListLayout.test.ts` 的 `describe("computePaperListColumnWidths", ...)` 内补一个测试，覆盖 min→preferred 区间的同比例增长（参考测试只覆盖了 preferred 以上的按权重分配和 600px 结果）：

```ts
it("grows the remaining flexible column by the same fraction between the minimum and preferred totals", () => {
  const columns = computePaperListColumnWidths(370, LIBRARY_OPTIONS);
  const widths = widthByKey(columns);

  expect(columns.map((column) => column.key)).toEqual([
    "num",
    "checkbox",
    "star",
    "title",
    "pdf",
    "notes",
  ]);
  // Visible minimum total 288, preferred total 452; 370 is exactly halfway,
  // so title sits halfway between its 96 minimum and 260 preferred width.
  expect(widths.title).toBe(178);
  expect(sumWidths(columns)).toBe(370);
});
```

数值校验：`LIBRARY_OPTIONS = { showCheckbox: true }`；在 370px 时 journal/added/author/year 依次被丢弃，剩余 min 总计 288、preferred 总计 452，`growFraction = (370-288)/(452-288) = 0.5`，title = 96 + 0.5×(260-96) = 178，其余列为固定宽度 192，合计 370。

## AC mapping

AC-1 → frontend/src/__tests__/paperListLayout.test.ts::keeps every library column while the width covers the readable total
AC-2 → frontend/src/__tests__/paperListLayout.test.ts::grows the remaining flexible column by the same fraction between the minimum and preferred totals
AC-3 → frontend/src/__tests__/paperListLayout.test.ts::distributes extra width proportionally while respecting minimums
AC-4 → frontend/src/__tests__/paperListLayout.test.ts::drops journal first when the width falls just below the readable total
AC-5 → frontend/src/__tests__/paperListLayout.test.ts::drops further columns in order as the table narrows
AC-6 → frontend/src/__tests__/paperListLayout.test.ts::never drops the title or the fixed icon columns
AC-7 → frontend/src/__tests__/paperListLayout.test.ts::fits the remaining library columns into 600px with no overflow
AC-8 → frontend/src/__tests__/paperListLayout.test.ts::keeps the remaining columns at minimum below their minimum total
AC-11 → frontend/src/__tests__/paperListLayout.test.ts::hides the sidebar once the window cannot fit it beside a readable table
AC-12 → frontend/src/__tests__/paperListLayout.test.ts::accounts for a wider sidebar
AC-13 → frontend/src/__tests__/paperListLayout.test.ts::does not hide the sidebar when the viewport width is unknown

## 备注

- 不修改 `paperListLayout.ts` 本身的行为；AC-2 只新增断言测试。
- `readablePaperListWidth({ showCheckbox: true })` = 856，`LIBRARY_SIDEBAR_HANDLE_WIDTH` = 6，`shouldAutoHideLibrarySidebar` 已在参考文件中实现并有测试。
- 只允许改这两个路径；不触碰 `PaperList.tsx`、`App.tsx` 等。