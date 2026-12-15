---
id: TASK-014
title: Add navActions slot to Tabs nav row
item: REQ-004
status: merged
priority: P2
paths: frontend/src/components/Tabs.tsx, frontend/src/__tests__/Tabs.test.tsx
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/Tabs.test.tsx
attempts: 1
branch: workloop/TASK-014
base: 2dad2259fbb83e956915497d35209c63d6ec2bde
created: 2026-12-15
verified_sha: e5836b0e6eca
verdict: pass
verdict_sha: e5836b0e6eca
risk: T1
merged_sha: 65721c74a4f6
---
## 目标

为 `Tabs` 增加可选 prop `navActions?: ReactNode`，渲染在 `.tabs-nav-wrap` 最后一个子节点位置（右滚动按钮之后）的 `.tabs-nav-actions` 容器内。不改变无 `navActions` 时现有 DOM/行为，不改变 tabs 溢出检测与滚动逻辑。补充 `Tabs.test.tsx`：传入 `navActions` 时该节点位于 `.tabs-nav-wrap` 内且在右滚动按钮之后；存在溢出时左右滚动按钮仍渲染、`.tabs-nav` 仍带 `tabs-nav--scrollable`。

## AC mapping

AC-1 → frontend/src/__tests__/Tabs.test.tsx::renders navActions at the right end of the tabs nav row after scroll controls

## 备注

仅改 `Tabs.tsx` 与测试；CSS 与侧栏接入由后续卡片完成。`navActions` 为可选，默认 undefined 不渲染容器。