# Test Coverage Tracking

> A living document tracking test coverage status and remaining work.
> Update this file as test coverage improves.

---

## Current Status

| Layer | Test framework | Test files | Test cases | Last updated |
|---|---|---|---|---|
| Python backend | pytest | 34 | 876 | 2026-11-23 |
| Frontend unit (src) | vitest | 52 | 479 | 2026-11-23 |
| Frontend enhancer | vitest | 4 | 10 | 2026-11-22 |
| E2E (electron) | Playwright | 1 | 5 | 2026-11-22 |

---

## Frontend Unit Test Coverage

### Fully covered (extracted pure functions)

| Module | Tests | File |
|---|---|---|
| `urlState.ts` — `parseHash`, `buildHash` | 12 | `src/__tests__/urlState.test.ts` |
| `labelColors.ts` — `labelColorClass`, `colorIndex` | 7 | `src/__tests__/labelColors.test.ts` |
| `listNav.ts` — `computeListNavAction` | 19 | `src/__tests__/listNav.test.ts` |
| `paperListUtils.ts` — `hasPdfFile`, `hasNotes`, `firstLabel`, `sortPapers`, `truncateText`, `formatDate`, constants | 38 | `src/__tests__/paperListUtils.test.ts` |
| `appUtils.ts` — `loadTheme`, `applyTheme`, `loadNumber`, `loadOpenTabs`, `saveOpenTabs`, constants | 25 | `src/__tests__/appUtils.test.ts` |
| `starColors.ts` — `STAR_COLORS`, `getStarDef`, `nextStarColor`, `starChar` | 17 | `src/__tests__/starColors.test.ts` |
| `paperDetailUtils.ts` — `md`, `getBodyFile`, `getFileType`, `formatDate`, `formatSize`, `buildMetaFields` | 10 | `src/__tests__/paperDetailUtils.test.ts` |
| `inboxUtils.ts` — `splitHighlight`, `formatInboxDate` | 7 | `src/__tests__/inboxUtils.test.ts` |

### Fully covered (component tests)

| Component | Tests | Key scenarios | File |
|---|---|---|---|
| `FilterChip` | 3 | Rendering, remove button, click callback | `src/__tests__/FilterChip.test.tsx` |
| `EditLabelDialog` | 6 | Rename, color, parent, error, empty name | `src/__tests__/EditLabelDialog.test.tsx` |
| `LabelSearchDialog` | 11 | Search filter, keyboard nav, empty states, overlay close | `src/__tests__/LabelSearchDialog.test.tsx` |
| `BatchLabelDialog` | 12 | Add/remove labels, indeterminate state, create, loading | `src/__tests__/BatchLabelDialog.test.tsx` |
| `CalendarView` | 11 | Year/month render, year jump(+-1/+-5), date select | `src/__tests__/CalendarView.test.tsx` |
| `RulesEditor` | 12 | Tabs, create/edit/delete, validation, empty/loading | `src/__tests__/RulesEditor.test.tsx` |
| `Sidebar` | 13 | Label tree, nav clicks, badges, includeSub | `src/__tests__/Sidebar.test.tsx` |
| `PaperListContextMenu` | 29 | Star/unstar, mixed state, DOI/PDF enabled/disabled, single/multi select, translate, move-to-trash/permanent-delete, click handlers | `src/__tests__/PaperListContextMenu.test.tsx` |
| `LabelManagerDialog` | 8 | Labels CRUD, filter, edit sub-dialog, delete confirm, error/retry, empty | `src/__tests__/LabelManagerDialog.test.tsx` |
| `Inbox` | 9 | Entry list rendering, loading/empty states, status filter, search, pagination, rules dialog, gear/more menu, refresh | `src/__tests__/Inbox.test.tsx` |
| `api.ts` | 20 | fetchPapers URL construction, fetchLabels, createLabel, trashPaper, restorePaper, importPdfFile, locatePaper, citation relations, citation batch refresh, error handling | `src/__tests__/api.test.ts` |
| `MetaFieldList` | 3 | Metadata rows, DOI/URL links, empty-value filtering | `src/__tests__/MetaFieldList.test.tsx` |
| `HighlightedText` | 2 | Plain text without a query, `<mark>` around matches | `src/__tests__/HighlightedText.test.tsx` |
| `FileList` | 12 | Empty hint, default/viewing badges, reorder and default callbacks, rename save/cancel, delete confirmation | `src/__tests__/FileList.test.tsx` |
| `AuthorEditor` | 3 | Add blank row, name↔person toggle keeps split, single-token name conversion | `src/__tests__/AuthorEditor.test.tsx` |
| `PaperList` | 5 | Scroll restore on remount/refresh, per-list positions, double-click open, tab-open indicator | `src/__tests__/PaperList.test.tsx` |
| `ResizableHandle` | 2 | Horizontal delta callback, iframe pointer events during drag | `src/__tests__/ResizableHandle.test.tsx` |
| `TabContextMenu` | 9 | Action set per tab type, disabled Close to Right, all close/locate callbacks | `src/__tests__/TabContextMenu.test.tsx` |

Hooks in `src/use*.ts` each have a matching `src/__tests__/use*.test.ts(x)`; they are not repeated in the table above.

---

## Remaining Work

- **Component tests for `App.tsx` (~3300 lines), `PaperDetail.tsx` (~1700 lines), `Inbox.tsx` (~2550 lines) and `PdfViewer.tsx` (~1450 lines)** — low priority; they involve heavy PDF/global state and are better covered by E2E
- **E2E scenario expansion** — current suite is smoke-level; the harness is `tests/e2e/scripts/test-electron.sh`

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

# Lint + typecheck + all unit tests (the pre-commit gate)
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
