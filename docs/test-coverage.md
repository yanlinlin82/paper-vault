# Test Coverage Tracking

> A living document tracking test coverage status and remaining work.
> Update this file as test coverage improves.

---

## Current Status

| Layer | Test framework | Test files | Test cases | Last measured |
|---|---|---|---|---|
| Python backend | pytest | 55 | 1279 | 2026-12-30 |
| Frontend unit (src) | vitest | 103 | 931 | 2026-12-30 |
| Frontend enhancer | vitest | 15 | 69 | 2026-12-30 |
| E2E (electron) | Playwright | 1 | 5 | 2026-12-05 |

Refresh the counts after a test run with `npm run test:backend -- --collect-only -q | tail -1`
and the `Test Files` / `Tests` lines vitest prints at the end; do not hand-maintain
numbers between runs.

---

## Frontend Unit Test Coverage

### Fully covered (extracted pure functions)

| Module | Tests | File |
|---|---|---|
| `urlState.ts` — `parseHash`, `buildHash` | 14 | `src/__tests__/urlState.test.ts` |
| `labelColors.ts` — `labelColorClass`, `colorIndex` | 7 | `src/__tests__/labelColors.test.ts` |
| `listNav.ts` — `computeListNavAction` | 19 | `src/__tests__/listNav.test.ts` |
| `paperListUtils.ts` — `hasPdfFile`, `hasNotes`, `firstLabel`, `sortPapers`, `truncateText`, `formatDate`, constants | 38 | `src/__tests__/paperListUtils.test.ts` |
| `paperListLayout.ts` — `computePaperListColumnWidths`, `minimumPaperListWidth`, fixed/flexible column constants | 6 | `src/__tests__/paperListLayout.test.ts` |
| `appUtils.ts` — `loadTheme`, `applyTheme`, `loadNumber`, `loadOpenTabs`, `saveOpenTabs`, constants | 25 | `src/__tests__/appUtils.test.ts` |
| `starColors.ts` — `STAR_COLORS`, `getStarDef`, `nextStarColor`, `starChar` | 17 | `src/__tests__/starColors.test.ts` |
| `zoom.ts` — `DEFAULT_ZOOM`, `ZOOM_STEP`, `MIN_ZOOM`, `MAX_ZOOM`, `zoomIn`, `zoomOut`, `resetZoom`, `zoomForShortcut` + docs contract | 4 | `src/__tests__/zoom.test.ts` |
| `paperDetailUtils.ts` — `md`, `getBodyFile`, `getFileType`, `formatDate`, `formatSize`, `buildMetaFields` | 10 | `src/__tests__/paperDetailUtils.test.ts` |
| `inboxUtils.ts` — `splitHighlight`, `formatInboxDate` | 7 | `src/__tests__/inboxUtils.test.ts` |
| `inboxNav.ts` — `inboxArchivedViewFor`, `viewForInboxArchivedView` | 1 | `src/__tests__/inboxNav.test.ts` |
| `extension.ts` — `stageExtension`, `EXTENSION_PORT_CANDIDATES` | 5 | `src/__tests__/extension.test.ts` |
| `manualRefresh.ts` — `runManualRefresh`, `clampRefreshPage` | 8 | `src/__tests__/manualRefresh.test.ts` |
| `useManualRefresh.ts` — `useManualRefresh`（`refreshing` 状态、稳定 `refresh`、错误恢复） | 3 | `src/__tests__/useManualRefresh.test.ts` |
| `usePaperList.ts` — `usePaperList`（分页、请求仲裁、首载重试、越界页回退） | 9 | `src/__tests__/usePaperList.test.ts` |
| `useAllPapers.ts` — `useAllPapers`（2000 条缓存、失败保留列表、live ref） | 3 | `src/__tests__/useAllPapers.test.ts` |
| `useLabelStyles.ts` — `useLabelStyles`（徽章/行文字颜色表、失败保留旧值） | 2 | `src/__tests__/useLabelStyles.test.ts` |
| `usePaperFilters.ts` — `usePaperFilters`（多条件组合、标签/预设切换保留其他条件、`filterParams` 序列化、`clearAllFilters` 清除查询并重置 `labelIncludeSub`） | 9 | `src/__tests__/usePaperFilters.test.ts` |
| `useCalendarNavigation.ts` — `useCalendarNavigation`, `useCalendarHashSync`（日历视图切换保留/清除过滤、日期与年份选择、`showLibraryKeepingFilters` 保留所有过滤条件、calendarFilters 上下文、自触发 hash 同步） | 10 | `src/__tests__/useCalendarNavigation.test.ts` |
| `uiCommands.ts` — `readFilters`, `dispatchUiCommand`, `reloadTargets`（各 scope 展开的刷新目标、未知 scope 回退全量） | 22 | `src/__tests__/uiCommands.test.ts` |
| `uiReload.ts` — `runUiReload`, `refreshOpenPaperTabs`, `selectionToPreserve` | 8 | `src/__tests__/uiReload.test.ts` |
| `agentTranscript.ts` — `applyAgentRecord`, `appendUserItem`, `appendNotice`, `messageText`, `toolResultText`, `displayToolName`, `describeToolArgs`, `parseArtifact`, `transcriptFromMessages`, `splitPromptContext`, `formatWhen`, `buildPromptContext` | 41 | `src/__tests__/agentTranscript.test.ts` |
| `shared/agentProtocol.ts` — `buildPiArgs`, `buildMcpConfig`, `buildWorkspaceInstructions`, `buildAuditEntry`, `summarizeSessionFile`, `agentExtensionPath`, `resolveMcpServerCommand`, `resolvePiCommand`, `userPiAgentDir`, `mcpServerNames`, `shortToolName`, `appendAndSplitLines`, `agentPaths` | 33 | `src/__tests__/agentProtocol.test.ts` |
| `agent/pv-agent.ts` — 运行时由 Pi 加载，故测源文件的约定：liveness 命令、`destructiveHint` 判定、`ctx.ui.confirm` 拦截、artifact 工具与 5 分钟超时 | 3 | `src/__tests__/agentProtocol.test.ts` |
| `chrome-extension/` — manifest, packaged files, popup DOM contract | 4 | `src/__tests__/extension.test.ts` |
| `refreshDocs.test.ts` — 文档回归：手动刷新入口、重载范围与选择规则、自动 reload scope、跳过工具与已打开标签页刷新 | 2 | `src/__tests__/refreshDocs.test.ts` |

### Fully covered (component tests)

| Component | Tests | Key scenarios | File |
|---|---|---|---|
| `ActiveFilterBar` | 4 | Removable chip per active condition (labels, year, type, preset, date range, search query), per-condition clear callbacks, Clear all, hidden when empty | `src/__tests__/ActiveFilterBar.test.tsx` |
| `FilterChip` | 3 | Rendering, remove button, click callback | `src/__tests__/FilterChip.test.tsx` |
| `EditLabelDialog` | 6 | Rename, color, parent, error, empty name | `src/__tests__/EditLabelDialog.test.tsx` |
| `LabelSearchDialog` | 11 | Search filter, keyboard nav, empty states, overlay close | `src/__tests__/LabelSearchDialog.test.tsx` |
| `BatchLabelDialog` | 12 | Add/remove labels, indeterminate state, create, loading | `src/__tests__/BatchLabelDialog.test.tsx` |
| `CalendarView` | 13 | Year/month render, year jump(+-1/+-5), date select, refetch on combined filter changes, inbox sources send only source/year | `src/__tests__/CalendarView.test.tsx` |
| `RulesEditor` | 12 | Tabs, create/edit/delete, validation, empty/loading | `src/__tests__/RulesEditor.test.tsx` |
| `Sidebar` | 23 | Label tree, nav clicks, badges, includeSub, collapse/expand, context menu, `labelsRefreshKey` refetch, labels header icon/accessible names, actions keep section expanded, label/preset clicks toggle and preserve other conditions, no Inbox/Archived entries | `src/__tests__/Sidebar.test.tsx` |
| Labels header styles (CSS regression) | 2 | 24-28px square icon buttons, readable SVG sizing, hover/focus-visible states, action spacing, compact section title padding | `src/__tests__/labelsHeaderStyles.test.ts` |
| `PaperListContextMenu` | 29 | Star/unstar, mixed state, DOI/PDF enabled/disabled, single/multi select, translate, move-to-trash/permanent-delete, click handlers | `src/__tests__/PaperListContextMenu.test.tsx` |
| `LabelManagerDialog` | 8 | Labels CRUD, filter, edit sub-dialog, delete confirm, error/retry, empty | `src/__tests__/LabelManagerDialog.test.tsx` |
| `Inbox` | 22 | Entry list rendering, loading/empty/error states, search, pagination, rules dialog, more menu, refresh, `entriesRefreshKey` refetch, add-to-library and skipped labels, internal Unread/Archived switch, unread/archived counts, archived entries and unarchive action | `src/__tests__/Inbox.test.tsx` |
| `InboxNavButton` | 2 | Inbox entry render, unread badge (hidden at zero), active state, click callback | `src/__tests__/InboxNavButton.test.tsx` |
| `api.ts` | 36 | fetchPapers URL construction, fetchCalendarCounts active-filter serialization, fetchLabels, createLabel, trashPaper, restorePaper, importPdfFile, locatePaper, citation relations, citation batch refresh, `paperExists` 404/inconclusive semantics, error handling | `src/__tests__/api.test.ts` |
| `MetaFieldList` | 3 | Metadata rows, DOI/URL links, empty-value filtering | `src/__tests__/MetaFieldList.test.tsx` |
| `HighlightedText` | 2 | Plain text without a query, `<mark>` around matches | `src/__tests__/HighlightedText.test.tsx` |
| `FileList` | 12 | Empty hint, default/viewing badges, reorder and default callbacks, rename save/cancel, delete confirmation | `src/__tests__/FileList.test.tsx` |
| `AuthorEditor` | 3 | Add blank row, name↔person toggle keeps split, single-token name conversion | `src/__tests__/AuthorEditor.test.tsx` |
| `PaperList` | 14 | Scroll restore on remount/refresh, per-list positions, double-click open, tab-open indicator, label badge colours/row accents, inline title/translation/labels in one line, label click-to-filter with existing title-cell controls, inline translate status indicators, fixed-layout colgroup per visible column, resize updates col widths | `src/__tests__/PaperList.test.tsx` |
| PaperList styles (CSS regression) | 5 | Fixed layout/border-box with ellipsis clipping, single-line title/translation/labels with muted separator, inline ellipsis truncation without table growth, sticky headers and essential icon column sizing, Inbox resize rules preserved | `src/__tests__/paperListStyles.test.ts` |
| `RefreshButton` | 2 | Accessible Refresh button click, busy disabled state | `src/__tests__/RefreshButton.test.tsx` |
| `ResizableHandle` | 2 | Horizontal delta callback, iframe pointer events during drag | `src/__tests__/ResizableHandle.test.tsx` |
| `TabContextMenu` | 10 | Action set per tab type, disabled Close to Right, all close/locate/open-directory callbacks | `src/__tests__/TabContextMenu.test.tsx` |
| `BrowserExtensionDialog` | 8 | Target directory display, install + path copy, install failure, pairing token copy, stale-preload and browser-mode hints, unreachable backend | `src/__tests__/BrowserExtensionDialog.test.tsx` |

The hooks listed above are covered with their modules; other hooks in `src/use*.ts` each have a matching `src/__tests__/use*.test.ts(x)` and are not repeated in the table.

---

## Backend Test Coverage

| Focus | Tests | Key scenarios | File |
|---|---|---|---|
| Calendar counts with combined filters | 4 | Combined label/type/preset/query filters, multi-label + sub-label matching, filesystem fallback applies filters, inbox/archived sources ignore paper filters | `backend/tests/test_calendar_filters.py` |
| Abstract backfill | 11 | Europe PMC then PubMed efetch chain, labelled section joining, markup cleanup, failure tolerance; `lookup_id` fills a missing abstract and rebuilds the BibTeX text, article-page fallback uses the same call | `backend/tests/test_abstract_sources.py`, `backend/tests/test_lookup.py`, `backend/tests/test_api.py` |

---

## Remaining Work

- **Component tests for `App.tsx` (the app shell, ~3.5k lines), `PaperDetail.tsx` (~1.7k), `Inbox.tsx` (~2.5k) and `PdfViewer.tsx` (~1.7k)** — low priority; they involve heavy PDF/global state and are better covered by E2E
- **E2E scenario expansion** — current suite is smoke-level; the harness is `tests/e2e/scripts/test-electron.sh`
- **Browser extension** — no browser-level test (Chrome's extension UI cannot be driven from this harness). The popup's HTTP contract is covered backend-side by `backend/tests/test_extension_routes.py`; the staging/pairing logic by `frontend/src/__tests__/extension.test.ts`

---

## Running Tests

```bash
# All unit tests (backend + frontend + pdf-enhancer)
npm test

# One layer at a time
npm run test:backend
npm run test:frontend
npm run test:enhancer
cd frontend && npm run test:watch   # frontend watch mode

# Lint + doc facts + typecheck + all unit tests (the pre-commit gate)
npm run verify

# E2E tests (Electron mode — needs a packaged build: `npm run package`; see docs/architecture.md §9)
npm run test:e2e
```

---

## Convention

- **Pure functions**: extract to utility modules, test with vitest `describe`/`it`/`expect`
- **Components with API calls**: `vi.mock("../api", ...)`, mock resolved/rejected values
- **Components with callbacks**: pass `vi.fn()`, verify calls with `toHaveBeenCalledWith`
- **User interactions**: `userEvent.setup()` for realistic event simulation
- **File naming**: `src/__tests__/<moduleName>.test.ts` for utils, `src/__tests__/<ComponentName>.test.tsx` for components
- **Test setup**: Vitest globals enabled via `vitest.config.ts`; `test-setup.ts` provides `electronAPI` mock and `scrollIntoView` polyfill
