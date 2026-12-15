---
id: TASK-015
title: Hide pdf.js sidebar notification green dot
item: REQ-005
status: merged
priority: P2
paths: frontend/pdf-enhancer/src/sidebar-notification.ts, frontend/pdf-enhancer/src/index.ts, frontend/pdf-enhancer/tests/sidebar-notification.test.ts, frontend/pdf-enhancer/tests/index.test.ts
deps: -
verify: npm --prefix frontend/pdf-enhancer run typecheck && npm --prefix frontend/pdf-enhancer run test
attempts: 1
branch: workloop/TASK-015
base: a9b3f55e3d6399818f32671785d1e4356cb04468
created: 2026-12-15
verified_sha: 0c3d3a7f67d7
verdict: pass
verdict_sha: 0c3d3a7f67d7
risk: T1
merged_sha: 71b6bd4fd2b4
---
## 目标
在 pdf-enhancer 中注入仅隐藏 `.pdfSidebarNotification::after` 的 CSS 规则，并在 enhancer 初始化时安装，使 dev viewer 与 packaged backend static viewer 都不再显示侧栏通知绿点，同时保持侧栏切换按钮、tooltip/l10n 与手动打开侧栏完全不变；补充单元测试与准备脚本接线回归测试。

## AC mapping
AC-1 → frontend/pdf-enhancer/tests/sidebar-notification.test.ts::injects a style rule that hides the pdf.js sidebar notification dot
AC-2 → frontend/pdf-enhancer/tests/sidebar-notification.test.ts::does not add duplicate style elements when initialized twice
AC-3 → frontend/pdf-enhancer/tests/sidebar-notification.test.ts::keeps the sidebar toggle button, its tooltip and click behavior intact
AC-4 → frontend/pdf-enhancer/tests/index.test.ts::hides the sidebar notification dot when the enhancer initializes
AC-5 → frontend/pdf-enhancer/tests/sidebar-notification.test.ts::keeps the enhancer bundled and copied by pdf.js preparation for dev and packaged viewers

## 备注
- 新建 `frontend/pdf-enhancer/src/sidebar-notification.ts`：
  - 导出稳定常量（例如 `SIDEBAR_NOTIFICATION_STYLE_ID = "pv-sidebar-notification-style"` 与包含 `.pdfSidebarNotification::after { display: none !important; }` 的 CSS 常量）；
  - 导出 `hideSidebarNotification(doc: Document = document): void`：若 `doc.getElementById(STYLE_ID)` 已存在则直接返回（幂等）；否则创建 `<style id=...>`，写入规则，追加到 `doc.head ?? doc.documentElement`；
  - 不得查询/隐藏/删除/替换 `#sidebarToggleButton` 或 `.pdfSidebarNotification` 元素本身，不得修改 `title`/`aria-label`/l10n 属性或事件监听，不得调用 `pdfSidebar.close()` 或改变侧栏状态。
- 修改 `frontend/pdf-enhancer/src/index.ts`：导入 `hideSidebarNotification`，在 `initialize()` 的 `try` 块内最先调用它（或至少在任何组件 `init()` 之前），其余 `pdfCore`/`pdfHighlighter`/`pdfContextMenu`/`pdfCapture` 初始化、导出单例与 `window.pdf*` 赋值保持不变；必要时更新文件头注释。
- 新建 `frontend/pdf-enhancer/tests/sidebar-notification.test.ts`（vitest + jsdom，测试名与 AC-1/2/3/5 完全一致）：
  - 每个测试后在 `afterEach` 清理注入的样式元素与 DOM，`vi.restoreAllMocks()`；
  - `injects a style rule that hides the pdf.js sidebar notification dot`：调用 `hideSidebarNotification(document)` 后断言存在 id 为 `pv-sidebar-notification-style` 的 `<style>`，其 `textContent` 匹配 `.pdfSidebarNotification::after` 且规则含 `display: none !important`；
  - `does not add duplicate style elements when initialized twice`：连续调用两次，断言 `document.querySelectorAll("#pv-sidebar-notification-style").length === 1`；
  - `keeps the sidebar toggle button, its tooltip and click behavior intact`：先在 `document.body` 构造带 `class="pdfSidebarNotification"`、`id="sidebarToggleButton"`、`title`、`aria-label`、`data-l10n-id` 的按钮并绑定 click spy，再调用 `hideSidebarNotification(document)`，断言按钮仍在原父节点、class/属性值未变、点击仍触发 spy，且样式规则只作用于 `::after`（不包含按钮本身 `display: none` 之类选择器）；
  - `keeps the enhancer bundled and copied by pdf.js preparation for dev and packaged viewers`：用 `node:fs` 读取 `scripts/prepare-pdfjs.sh`（以 `new URL("../../../scripts/prepare-pdfjs.sh", import.meta.url)` + `fileURLToPath` 解析，参考 `sidebar-guard.test.ts` 的路径处理），断言脚本仍包含 `npm run build:pdf-enhancer` 与 `pdf-enhancer.iife.js` 注入，并在 `--package` 分支把 `$FRONTEND_VENDOR` 复制到 `$BACKEND_VENDOR`（正则允许引号/空白差异，且 build 出现在 copy 之前）。
- 更新 `frontend/pdf-enhancer/tests/index.test.ts`：
  - 在 `vi.hoisted` 中增加 `hideSidebarNotification: vi.fn()`，`vi.mock("../src/sidebar-notification", () => ({ hideSidebarNotification: mocks.hideSidebarNotification }))`；
  - 保留原有 `installs the sidebar guard when the enhancer initializes` 测试与断言不变；
  - 新增测试 `hides the sidebar notification dot when the enhancer initializes`（测试名与 AC-4 完全一致）：必要时 `vi.resetModules()` 后动态 `await import("../src/index")`，若 `document.readyState === "loading"` 则派发 `DOMContentLoaded`，断言 `mocks.hideSidebarNotification` 被调用一次（注意避免上一测试遗留的 DOMContentLoaded 监听造成重复触发，可仅在需要时重置模块/清理 mock 调用）。
- 不要修改 vendored pdf.js、`scripts/prepare-pdfjs.sh`、`scripts/setup-pdfjs.sh`、`PdfViewer.tsx`、后端或 Electron 代码；如需要，运行验证前无需生成 vendor 资产。
- 完成后运行卡片 `verify` 命令（pdf-enhancer typecheck + 全部 pdf-enhancer 测试）。