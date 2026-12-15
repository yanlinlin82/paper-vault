---
id: TASK-029
title: Add narrow-width paper list e2e check
commit_title: Verify narrow paper list has no horizontal scroll
item: REQ-011
status: merged
priority: P2
paths: tests/e2e/electron/electron.e2e.spec.ts
deps: TASK-031
verify: npx playwright test --config=tests/e2e/playwright.config.ts --list tests/e2e/electron/electron.e2e.spec.ts
attempts: 1
branch: workloop/TASK-029
base: 2116df582585988e198fc1f603994c4cdd8ea3dc
created: 2026-12-16
verified_sha: 8ef4df032a60
verdict: pass
verdict_sha: 8ef4df032a60
risk: T0
merged_sha: 387b5b7bd06a
---
## 目标
Add an Electron e2e test to `tests/e2e/electron/electron.e2e.spec.ts`:
- Navigate to the library view (`uiCommand("navigate", { view: "library" })`) and wait for the seeded paper list to render.
- Resize the BrowserWindow via `electronApp.evaluate(({ BrowserWindow }) => win.setSize(900, 700))` and wait for layout to settle / ResizeObserver update.
- Assert `.library-table-wrapper` exists, has `scrollWidth <= clientWidth + 1`, and the `.library-table` table has a `<col>` per header column.
- Assert every header cell (`thead th`) has non-zero width and the wrapper has no horizontal overflow; keep the test independent of other numbered tests and restore a reasonable window size if needed.

## AC mapping
AC-10 → tests/e2e/electron/electron.e2e.spec.ts::narrow library view has no horizontal scrollbar
## 备注
The full check needs a packaged build: `npm run package` then `npm run test:e2e`. The fast verify only lists/collects the Playwright test so syntax errors are caught without launching Electron.