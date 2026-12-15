---
id: TASK-053
title: Hide synthetic files placeholder in the Files tab
commit_title: Hide synthetic (files) placeholder in Files tab
item: BUG-007
status: merged
priority: P2
paths: frontend/src/paperDetailUtils.ts, frontend/src/components/PaperDetail.tsx, frontend/src/__tests__/paperDetailUtils.test.ts, frontend/src/__tests__/PaperDetail.drafts.test.tsx
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/paperDetailUtils.test.ts src/__tests__/PaperDetail.drafts.test.tsx
attempts: 2
branch: workloop/TASK-053
base: abb0ff92ce4a619880efb1aea4ea8983c50e6150
created: 2026-12-16
last_failure: 6e7db9e27e29
verified_sha: 6a1c87926a2d
verdict: pass
verdict_sha: 6a1c87926a2d
risk: T1
merged_sha: 7cd2f2e0db83
---
## 目标
在 `frontend/src/paperDetailUtils.ts` 新增并导出占位列表判定与过滤辅助函数，在 `frontend/src/components/PaperDetail.tsx` 中不再把列表 API 的合成占位行当作附件展示，而是在仅拿到占位列表时显示加载提示。

## AC mapping
AC-2 → frontend/src/__tests__/paperDetailUtils.test.ts::strips the synthetic files placeholder from attachment lists
AC-3 → frontend/src/__tests__/PaperDetail.drafts.test.tsx::shows a loading hint instead of the files placeholder row

## 备注
- `paperDetailUtils.ts`：
  - 新增 `isPlaceholderFileList(files?: FileInfo[]): boolean`：当列表恰好只有一项且该项 `name === "(files)"` 且 `size === 0` 时为 `true`。
  - 新增 `displayFiles(files?: FileInfo[]): FileInfo[]`：占位列表返回 `[]`，其余返回原列表（`undefined` 返回 `[]`）。
  - 在 `paperDetailUtils.test.ts` 新增 `it("strips the synthetic files placeholder from attachment lists", ...)`，覆盖占位列表返回空、真实文件列表原样返回、空/`undefined` 输入。
- `PaperDetail.tsx`：
  - 用 `displayFiles(paper?.files)` 得到展示/操作用文件列表；`getBodyFile`、`Files (N)` 计数、`FileList` 的 `files`、`handleMoveFile`/`handleSetDefault` 中的文件名列表都不得包含占位行（避免把 "(files)" 发给后端）。
  - 当 `isPlaceholderFileList(paper.files)` 为真时：Files 区标题只显示 `Files`（不显示 `Files (1)`），用 `<p className="detail-empty-hint">Loading files...</p>` 替代 `<FileList>`；否则保持 `Files (N)` 与 `<FileList>` 原样。
  - 不改变 `PaperDetail` 的 hooks 顺序、草稿重置逻辑（仍只依赖 `paper?.key`）或其他标签页行为。
- `PaperDetail.drafts.test.tsx` 复用现有 `vi.mock("../api")` 与 PaperDetail mocks，新增 `it("shows a loading hint instead of the files placeholder row", ...)`：渲染 `files: [{name: "(files)", size: 0}]` 的 paper，切到 Files 标签，断言不出现 `(files)` 链接、不出现 `Files (1)`、不出现 `FILE`，并出现 `Loading files...`。