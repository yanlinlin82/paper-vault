---
id: TASK-057
commit_title: Use 12px base font and 1.0 default zoom
item: REQ-017
status: merged
priority: P2
paths: frontend/src/zoom.ts, frontend/src/App.css, frontend/src/useZoomPersistence.ts, frontend/src/__tests__/zoom.test.ts, frontend/src/__tests__/useZoomPersistence.test.ts, docs/dev-workflow.md
deps: -
verify: npm run verify
attempts: 1
branch: workloop/TASK-057
base: becaa5e34b6814a94ccb9b2c4332cbd49bbc11a6
created: 2026-12-22
verified_sha: c6945addb570
verdict: pass
verdict_sha: c6945addb570
risk: T1
merged_sha: c6945addb570
---
## 目标
- 将 `frontend/src/zoom.ts` 的 `DEFAULT_ZOOM` 从 `0.8` 改为 `1.0`，使 `resetZoom()` 与 `Ctrl+0` 返回 `1.0`；`ZOOM_STEP=0.1`、`MIN_ZOOM=0.3`、`MAX_ZOOM=2.0` 保持不变。
- 将 `frontend/src/App.css` 顶部 `html, body, #root` 的 `font-size` 从 `13px` 改为 `12px`。
- 更新 `frontend/src/useZoomPersistence.ts` 中「default 0.8」注释为 1.0，保持 `loadNumber(key, fallback)` 优先使用已保存值，不做迁移。
- 同步更新 `frontend/src/__tests__/zoom.test.ts` 与 `frontend/src/__tests__/useZoomPersistence.test.ts` 中默认值/步骤起点/doc 契约断言为 1.0。
- 更新 `docs/dev-workflow.md` §6.3 中 `default 0.8`、`loadNumber(LS_KEY_ZOOM, 0.8)`、`Ctrl+0 resets to 0.8` 为 1.0。
- `KeyboardShortcutsDialog.tsx` 仅在现有断言契约不一致时做最小改动；否则不改。

## AC mapping
AC-1 → frontend/src/__tests__/zoomAndBaseFont.test.ts::defaultZoomIs1
AC-2 → frontend/src/__tests__/zoomAndBaseFont.test.ts::zoomStepAndRangeUnchanged
AC-3 → frontend/src/__tests__/zoomAndBaseFont.test.ts::baseFontSizeIs12px
AC-4 → frontend/src/__tests__/zoomAndBaseFont.test.ts::devWorkflowDocuments1_0Default
AC-5 → frontend/src/__tests__/zoomAndBaseFont.test.ts::storedZoomOverridesDefault
AC-6 → frontend/src/__tests__/zoomAndBaseFont.test.ts::existingTestsSyncedTo1_0

## 备注
- 不声明自动 AC 目标测试路径 `frontend/src/__tests__/zoomAndBaseFont.test.ts`；该测试路径由验收映射负责。
- 保持已保存的 `paper-vault:zoom` 优先于默认值，不做数据迁移。
- 仅修改 `html, body, #root` 基础字号，不调整组件局部字号。
- `npm run verify` 覆盖 lint、check:docs、typecheck 与全部测试。