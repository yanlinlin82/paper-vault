---
id: TASK-032
title: Make 0.8 the effective default zoom
commit_title: Default UI zoom to 0.8 and reset Ctrl+0 to 0.8
item: REQ-012
status: merged
priority: P2
paths: frontend/src/zoom.ts, frontend/src/useZoomPersistence.ts, frontend/src/App.tsx, frontend/src/__tests__/useZoomPersistence.test.ts, frontend/src/__tests__/zoom.test.ts, docs/dev-workflow.md, docs/test-coverage.md
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/useZoomPersistence.test.ts src/__tests__/zoom.test.ts
attempts: 1
branch: workloop/TASK-032
base: 7b6a6b20e390b42f97d376f0fa827bdd1462d28b
created: 2026-12-16
verified_sha: 61e5e9ab5ac5
verdict: pass
verdict_sha: 61e5e9ab5ac5
risk: T1
merged_sha: ebb9b2d2f669
---
## 目标
- Add `frontend/src/zoom.ts` with `DEFAULT_ZOOM = 0.8`, `ZOOM_STEP = 0.1`, `MIN_ZOOM = 0.3`, `MAX_ZOOM = 2.0`, `zoomIn`, `zoomOut`, `resetZoom`, and `zoomForShortcut(key, current)` preserving the existing 0.1 step and 0.3–2.0 clamps (`=`, `+`; `-`; `0`; other keys → `null`).
- Update `frontend/src/useZoomPersistence.ts`: default `fallback` to `DEFAULT_ZOOM`; always apply `String(loadNumber(key, fallback))` to `document.body.style.zoom` on mount (so missing storage yields 0.8 and saved values are honored); update the doc comment to mention 0.8.
- Update `frontend/src/App.tsx` Ctrl zoom branches to use `DEFAULT_ZOOM` as the empty-style fallback and `zoomForShortcut`/`resetZoom` so Ctrl+0 saves 0.8 instead of 1.0. Keep steps, clamps and shortcut order unchanged.
- Update `frontend/src/__tests__/useZoomPersistence.test.ts`: keep stored-zoom and setter tests; replace the "leaves zoom untouched when nothing is stored" test with one asserting `document.body.style.zoom === "0.8"` when nothing is stored (test name: `applies the default 0.8 zoom when nothing is stored`).
- Add `frontend/src/__tests__/zoom.test.ts` with tests named:
  - `resets Ctrl+0 to the 0.8 default`
  - `steps zoom by 0.1 and clamps to 0.3-2.0`
  - `documents the 0.8 default zoom in dev-workflow` (reads `docs/dev-workflow.md`, asserts `loadNumber(LS_KEY_ZOOM, 0.8)` and no `loadNumber(LS_KEY_ZOOM, 1.0)`)
  - `keyboard shortcuts dialog does not mention 100% zoom` (reads `frontend/src/components/KeyboardShortcutsDialog.tsx`, asserts it contains `Reset zoom` and not `100%`)
- Update `docs/dev-workflow.md` §6.3 to use `loadNumber(LS_KEY_ZOOM, 0.8)` and unconditional `document.body.style.zoom = String(saved)`; note Ctrl+0 resets to 0.8.
- Do not edit `KeyboardShortcutsDialog.tsx` (its entry does not mention 100%). Refresh `docs/test-coverage.md` test counts/rows after running the frontend suite.

## AC mapping
AC-1 → frontend/src/__tests__/useZoomPersistence.test.ts::applies the default 0.8 zoom when nothing is stored
AC-2 → frontend/src/__tests__/zoom.test.ts::resets Ctrl+0 to the 0.8 default
AC-3 → frontend/src/__tests__/useZoomPersistence.test.ts::applies a stored zoom on mount
AC-4 → frontend/src/__tests__/zoom.test.ts::steps zoom by 0.1 and clamps to 0.3-2.0
AC-5 → frontend/src/__tests__/zoom.test.ts::documents the 0.8 default zoom in dev-workflow
AC-6 → frontend/src/__tests__/zoom.test.ts::keyboard shortcuts dialog does not mention 100% zoom

## 备注
Use `toBeCloseTo` for floating-point step assertions (e.g. `0.8 - 0.1`). `zoomForShortcut` should return `number | null`; use a non-null assertion or explicit branch in `App.tsx` after checking the key. Do not touch PDF viewer zoom or Electron zoom factor logic.