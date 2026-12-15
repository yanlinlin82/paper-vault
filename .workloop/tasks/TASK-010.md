---
id: TASK-010
title: Persist paper sidebar open state and width restore
item: REQ-002
status: merged
priority: P2
paths: frontend/src/useSidebarWidths.ts, frontend/src/__tests__/useSidebarWidths.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/useSidebarWidths.test.ts
attempts: 1
branch: workloop/TASK-010
base: a4eafebebd4f7affaa88e0716ba2cc4b39be2f89
created: 2026-12-15
verified_sha: 32d49050d314
verdict: pass
verdict_sha: 32d49050d314
risk: T1
merged_sha: 5722b1334b5a
---
## 目标

在 `useSidebarWidths` 中增加显式 `paperSidebarOpen` 状态与 `openPaperSidebar`/`closePaperSidebar`/`togglePaperSidebar`，持久化到 `paper-vault:paperSidebarOpen`（默认 `true`）。关闭时记住当前宽度但不把 `paperSidebarWidth` 覆盖为 `0`；重新打开时恢复并夹取到 `[300, 50% window.innerWidth]`。兼容旧存储：若 `paper-vault:paperSidebarWidth` 为 `0`，初始视为关闭，宽度取 `lastPaperSidebarWidth`（无则 380）。保留现有 setter 与原测试行为；导出宽度夹取 helper 供 App/PaperSidebar 复用。补充 hook 测试覆盖关闭/重开宽度恢复、夹取、持久化与旧值迁移。

## AC mapping

AC-3 → frontend/src/__tests__/useSidebarWidths.test.ts::restores previous width after closing and reopening
AC-6 → frontend/src/__tests__/useSidebarWidths.test.ts::restores previous width after closing and reopening

## 备注

不要移除 `lastPaperSidebarWidth`/`rememberPaperSidebarWidth` 的现有导出；仅新增字段。`setPaperSidebarWidth(0)` 的旧测试仍需通过。