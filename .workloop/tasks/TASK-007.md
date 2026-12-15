---
id: TASK-007
title: Set pdf.js sidebarViewOnLoad to NONE
item: BUG-002
status: merged
priority: P1
paths: frontend/pdf-enhancer/src/sidebar-guard.ts, frontend/pdf-enhancer/src/sidebar-disabler.ts, frontend/pdf-enhancer/src/index.ts, frontend/pdf-enhancer/tests/sidebar-guard.test.ts, frontend/pdf-enhancer/tests/index.test.ts
deps: -
verify: npm --prefix frontend/pdf-enhancer run typecheck && npm --prefix frontend/pdf-enhancer run test
attempts: 2
branch: workloop/TASK-007
base: 3de3e5e9151fb21d02ee49bbc2906730b7102fa0
created: 2026-12-15
last_failure: 73b6c667f8be
verified_sha: 8f9102434235
verdict: pass
verdict_sha: 8f9102434235
risk: T1
merged_sha: ce7e30ca0db7
---
## 目标
用基于 pdf.js 初始选项的 sidebar guard 替换未使用的 `sidebar-disabler.ts`：在 viewer 应用初始视图前将 `sidebarViewOnLoad` 设为 `SidebarView.NONE (0)`，并在 viewer 偏好初始化完成后重申该值，从而忽略 PDF PageMode 与每文档存储的 sidebar 状态；不调用 `pdfSidebar.close()`、不注册定时器、不影响手动工具栏切换，并补充对应测试。

## AC mapping
AC-1 → frontend/pdf-enhancer/tests/sidebar-guard.test.ts::sets sidebarViewOnLoad to NONE when the viewer options are available
AC-2 → frontend/pdf-enhancer/tests/sidebar-guard.test.ts::re-applies sidebarViewOnLoad NONE after viewer preferences resolve
AC-3 → frontend/pdf-enhancer/tests/sidebar-guard.test.ts::never closes an open sidebar or schedules a timer
AC-4 → frontend/pdf-enhancer/tests/sidebar-guard.test.ts::leaves the viewer sidebar and its manual toggle untouched
AC-5 → frontend/pdf-enhancer/tests/index.test.ts::installs the sidebar guard when the enhancer initializes
AC-6 → frontend/pdf-enhancer/tests/sidebar-guard.test.ts::removes the unused timer-based sidebar-disabler module

## 备注
- 新建 `frontend/pdf-enhancer/src/sidebar-guard.ts`：
  - 导出常量 `SIDEBAR_VIEW_ON_LOAD_OPTION = "sidebarViewOnLoad"`、`SIDEBAR_VIEW_NONE = 0`；
  - 定义/导出一个轻量 host 接口（`PDFViewerApplicationOptions?: { set(name, value) }`、`PDFViewerApplication?: { initializedPromise?: Promise<unknown>; pdfSidebar?: ... }`），默认参数为 `window`（必要时用类型断言，避免与 `core.ts` 的 `Window.PDFViewerApplication` 声明冲突；不要改动 `core.ts`）；
  - 导出 `applySidebarViewOnLoadNone(host)`：仅当 `host.PDFViewerApplicationOptions?.set` 是函数时调用 `set("sidebarViewOnLoad", 0)` 并返回 `true`，否则返回 `false` 且不抛错；
  - 导出 `installSidebarGuard(host)`：先调用一次 `applySidebarViewOnLoadNone(host)`；若 `host.PDFViewerApplication?.initializedPromise` 是 thenable，则 `then(reapply, reapply)` 再应用一次（偏好 `pdfjs.preferences` 可能覆盖早期设置，此步保证最终为 0）。不得使用 `setTimeout`/`setInterval`，不得调用 `pdfSidebar.close()` 或 `switchView()`，不得改写/替换 `PDFViewerApplication` 或 `pdfSidebar` 属性；缺少 viewer 全局时静默 no-op。
- 修改 `frontend/pdf-enhancer/src/index.ts`：导入 `installSidebarGuard`，在 `initialize()` 的 `try` 块内最先调用它（之后再调用现有四个 `init()`）；更新文件头注释，删除 "no sidebar manipulation" 的过时说法，改为说明仅通过初始选项阻止自动打开、不操作运行中的侧栏。保持现有导出的四个单例和 `window.pdf*` 赋值不变。
- 删除 `frontend/pdf-enhancer/src/sidebar-disabler.ts`（无任何 import）。
- 测试 `frontend/pdf-enhancer/tests/sidebar-guard.test.ts`（vitest + jsdom）：
  - 构造 `{ state, options: { set: vi.fn(...) } }` stub，测试名与 AC-1..AC-4、AC-6 完全一致：
    - `sets sidebarViewOnLoad to NONE when the viewer options are available`：调用 `installSidebarGuard` 后 `options.set` 收到 `("sidebarViewOnLoad", 0)`，状态为 0；
    - `re-applies sidebarViewOnLoad NONE after viewer preferences resolve`：用 deferred promise 作为 `PDFViewerApplication.initializedPromise`，安装后手动把状态改回 `-1` 模拟偏好覆盖，resolve 并等待微任务后状态为 0 且最后一次 `set` 参数为 `("sidebarViewOnLoad", 0)`；
    - `never closes an open sidebar or schedules a timer`：`vi.useFakeTimers()`，提供 `pdfSidebar: { isOpen: true, close: vi.fn() }`，安装后 `vi.advanceTimersByTime(1000)`，断言 `close` 未调用且 `vi.getTimerCount() === 0`（`afterEach` 调用 `vi.useRealTimers()` 与 `vi.restoreAllMocks()`）；
    - `leaves the viewer sidebar and its manual toggle untouched`：断言传入的 `pdfSidebar` 对象引用未被替换、`close` 未被调用、手动调用其 toggle/switchView spy 仍正常触发，且只调用了 `options.set`；
    - `removes the unused timer-based sidebar-disabler module`：用 `node:fs` 的 `existsSync` + `new URL("../src/sidebar-disabler.ts", import.meta.url)`（`fileURLToPath`）断言旧文件不存在；
    - 可额外加一条 `is a no-op when the viewer options are unavailable` 断言空 host 不抛错（不映射到 AC 亦可）。
- 测试 `frontend/pdf-enhancer/tests/index.test.ts`：用 `vi.hoisted` 创建 `installSidebarGuard` mock，`vi.mock` 掉 `../src/sidebar-guard`、`../src/core`、`../src/highlighter`、`../src/context-menu`、`../src/capture`，动态 `await import("../src/index")`；若 `document.readyState === "loading"` 则再 `document.dispatchEvent(new Event("DOMContentLoaded"))`，断言 `installSidebarGuard` 被调用（测试名与 AC-5 完全一致）。
- 不要修改 `PdfViewer.tsx`、`scripts/prepare-pdfjs.sh`、`scripts/setup-pdfjs.sh`、vendored pdf.js 或文档。当前 worktree 无 vendored `web/viewer.mjs`，测试使用 stub；若本地已生成 vendor，实现时可顺带确认 pinned 6.5.438 仍暴露 `window.PDFViewerApplicationOptions` 与 `PDFViewerApplication.initializedPromise`，如不一致记入 TBD 而不是猜测内部属性。
- 完成后运行卡片 `verify` 命令（typecheck + 全部 pdf-enhancer 测试）。