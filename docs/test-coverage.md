# Test Coverage Tracking

> A living document tracking test coverage status and remaining work.
> Update this file as test coverage improves.

---

## Current Status

| Layer | Test framework | Test files | Test cases | Last updated |
|---|---|---|---|---|
| Python backend | pytest | 19 | 428 | 2026-06-30 |
| Frontend unit | vitest | 24 | 291 | 2026-06-27 |
| E2E (web) | Playwright | 1 | 6 | Stable |
| E2E (electron) | Playwright | 1 | 4 | Stable |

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
| `inboxUtils.ts` — `loadStatusFilter`, `saveStatusFilter`, `computePaginationInfo` | 17 | `src/__tests__/inboxUtils.test.ts` |
| `starColors.ts` — `STAR_COLORS`, `getStarDef`, `nextStarColor`, `starChar` | 17 | `src/__tests__/starColors.test.ts` |

### Fully covered (component tests)

| Component | Tests | Key scenarios | File |
|---|---|---|---|
| `FilterChip` | 3 | Rendering, remove button, click callback | `src/__tests__/FilterChip.test.tsx` |
| `EditLabelDialog` | 6 | Rename, color, parent, error, empty name | `src/__tests__/EditLabelDialog.test.tsx` |
| `CreateLabelDialog` | 9 | Create, parent select, color picker, Enter/Escape | `src/__tests__/CreateLabelDialog.test.tsx` |
| `LabelSearchDialog` | 11 | Search filter, keyboard nav, empty states, overlay close | `src/__tests__/LabelSearchDialog.test.tsx` |
| `BatchLabelDialog` | 12 | Add/remove labels, indeterminate state, create, loading | `src/__tests__/BatchLabelDialog.test.tsx` |
| `ProjectBanner` | 7 | Project info, index status, index action, error | `src/__tests__/ProjectBanner.test.tsx` |
| `ProjectChatDialog` | 14 | Chat messages, Thinking/error, Enter send, index | `src/__tests__/ProjectChatDialog.test.tsx` |
| `CreateProjectDialog` | 8 | Create form, Enter/Escape, error | `src/__tests__/CreateProjectDialog.test.tsx` |
| `ManageProjectsDialog` | 8 | CRUD, filter, rename, delete confirm, Retry | `src/__tests__/ManageProjectsDialog.test.tsx` |
| `BatchProjectSelect` | 5 | List load, batch assign, loading, cancel | `src/__tests__/BatchProjectSelect.test.tsx` |
| `CalendarView` | 11 | Year/month render, year jump(+-1/+-5), date select | `src/__tests__/CalendarView.test.tsx` |
| `RulesEditor` | 12 | Tabs, create/edit/delete, validation, empty/loading | `src/__tests__/RulesEditor.test.tsx` |
| `Sidebar` | 13 | Label tree, nav clicks, badges, includeSub | `src/__tests__/Sidebar.test.tsx` |
| `PaperListContextMenu` | 14 | Star/unstar, mixed state, DOI/PDF enabled/disabled, single/multi select, click handlers | `src/__tests__/PaperListContextMenu.test.tsx` |
| `LabelManagerDialog` | 8 | Labels CRUD, filter, edit sub-dialog, delete confirm, error/retry, empty | `src/__tests__/LabelManagerDialog.test.tsx` |
| `Inbox` | 9 | Entry list rendering, loading/empty states, status filter, search, pagination, rules dialog, gear/more menu, refresh | `src/__tests__/Inbox.test.tsx` |
| `api.ts` | 8 | fetchPapers URL construction, fetchLabels, createLabel, trashPaper, restorePaper, error handling | `src/__tests__/api.test.ts` |

---

## Remaining Work

### P0 — CI Integration

- [x] Add frontend test to `scripts/check.sh`:
  ```sh
  cd frontend && npx vitest run
  ```
  `npm run check` now runs ruff + tsc + vitest together.

### P1 — Deep Component Coverage

The following components are large and would benefit from extraction + unit testing:

| Component | Lines | Extraction strategy | Priority |
|---|---|---|---|
| **Inbox.tsx** | ~500 | Extracted `inboxUtils.ts`, added component tests (9 tests) | Done |
| **App.tsx** | ~1000 | Pure functions already extracted (`appUtils.ts`). Component-level testing is low ROI — prefer E2E | Low |
| **PaperList.tsx** | ~1300 | `paperListUtils.ts` extracted, `ContextMenu` extracted to `PaperListContextMenu.tsx` | Done |
| **PaperDetail.tsx** | unknown | Involves PDF rendering (react-pdf), difficult to unit test | Low |
| **LabelManagerDialog.tsx** | ~300 | Dialog with CRUD operations, tested (8 tests) | Done |

- [x] **Inbox.tsx**: Extract `inboxUtils.ts`, add component tests (9 tests)

### P2 — E2E Scenario Expansion

Current Playwright E2E covers only basic smoke tests. Add these scenarios:

- [x] **Library workflow**: Add paper → view detail → add label → search → delete → restore
- [x] **Projects**: Create project → batch assign papers → index → chat
- [x] **Inbox**: Browse entries → status filter → add to library → manage rules
- [x] **Calendar**: Open → select date → verify paper list filtered
- [x] **Batch operations**: Multi-select → batch label → batch download → batch project
- [x] **Labels**: Open label manager → create → rename → recolor → delete (with cascade)

### P3 — Code Health

- [x] **`PaperList.tsx`**: Extract `ContextMenu` to separate file (`src/components/PaperListContextMenu.tsx`)
- [x] **`Inbox.tsx`**: Extract `inboxUtils.ts` with `loadStatusFilter`, `saveStatusFilter`, `computePaginationInfo` (17 tests)
- [x] **`Inbox.tsx`**: Add component-level tests (9 tests)
- [x] **Test speed**: Configured `pool: "forks"` in `vitest.config.ts`. Current runtime: ~3.3s for 268 tests across 22 files.

---

## Running Tests

```bash
# Frontend unit tests
cd frontend && npm test              # single run
cd frontend && npm run test:watch    # watch mode

# Backend unit tests
npm test                              # uv run pytest

# Full check (ruff + tsc)
npm run check

# E2E tests
npm run test:e2e:web                 # web mode
npm run test:e2e:electron            # electron mode
```

---

## Convention

- **Pure functions**: extract to utility modules, test with vitest `describe`/`it`/`expect`
- **Components with API calls**: `vi.mock("../api", ...)`, mock resolved/rejected values
- **Components with callbacks**: pass `vi.fn()`, verify calls with `toHaveBeenCalledWith`
- **User interactions**: `userEvent.setup()` for realistic event simulation
- **File naming**: `src/__tests__/<moduleName>.test.ts` for utils, `src/__tests__/<ComponentName>.test.tsx` for components
- **Test setup**: Vitest globals enabled via `vitest.config.ts`; `test-setup.ts` provides `electronAPI` mock and `scrollIntoView` polyfill
