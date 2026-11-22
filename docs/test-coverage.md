# Test Coverage Tracking

> A living document tracking test coverage status and remaining work.
> Update this file as test coverage improves.

---

## Current Status

| Layer | Test framework | Test files | Test cases | Last updated |
|---|---|---|---|---|
| Python backend | pytest | 33 | 861 | 2026-11-22 |
| Frontend unit (src) | vitest | 31 | 363 | 2026-11-22 |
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

### Fully covered (component tests)

| Component | Tests | Key scenarios | File |
|---|---|---|---|
| `FilterChip` | 3 | Rendering, remove button, click callback | `src/__tests__/FilterChip.test.tsx` |
| `EditLabelDialog` | 6 | Rename, color, parent, error, empty name | `src/__tests__/EditLabelDialog.test.tsx` |
| `CreateLabelDialog` | 9 | Create, parent select, color picker, Enter/Escape | `src/__tests__/CreateLabelDialog.test.tsx` |
| `LabelSearchDialog` | 11 | Search filter, keyboard nav, empty states, overlay close | `src/__tests__/LabelSearchDialog.test.tsx` |
| `BatchLabelDialog` | 12 | Add/remove labels, indeterminate state, create, loading | `src/__tests__/BatchLabelDialog.test.tsx` |
| `CalendarView` | 11 | Year/month render, year jump(+-1/+-5), date select | `src/__tests__/CalendarView.test.tsx` |
| `RulesEditor` | 12 | Tabs, create/edit/delete, validation, empty/loading | `src/__tests__/RulesEditor.test.tsx` |
| `Sidebar` | 13 | Label tree, nav clicks, badges, includeSub | `src/__tests__/Sidebar.test.tsx` |
| `PaperListContextMenu` | 29 | Star/unstar, mixed state, DOI/PDF enabled/disabled, single/multi select, translate, move-to-trash/permanent-delete, click handlers | `src/__tests__/PaperListContextMenu.test.tsx` |
| `LabelManagerDialog` | 8 | Labels CRUD, filter, edit sub-dialog, delete confirm, error/retry, empty | `src/__tests__/LabelManagerDialog.test.tsx` |
| `Inbox` | 9 | Entry list rendering, loading/empty states, status filter, search, pagination, rules dialog, gear/more menu, refresh | `src/__tests__/Inbox.test.tsx` |
| `api.ts` | 20 | fetchPapers URL construction, fetchLabels, createLabel, trashPaper, restorePaper, importPdfFile, locatePaper, citation relations, citation batch refresh, error handling | `src/__tests__/api.test.ts` |

---

## Remaining Work

- **Component tests for `App.tsx` (~3780 lines) and `PaperDetail.tsx` (~2030 lines)** — low priority; they involve heavy PDF/global state and are better covered by E2E
- **E2E scenario expansion** — current suite is smoke-level; the harness is `tests/e2e/scripts/test-electron.sh`

---

## Running Tests

```bash
# Frontend unit tests
cd frontend && npm test              # single run
cd frontend && npm run test:watch    # watch mode

# Backend unit tests
npm test                              # uv run pytest

# Full check (ruff + tsc + vitest)
npm run check

# E2E tests (Electron mode — needs a packaged build: `npm run package`; see docs/architecture.md §9)
bash tests/e2e/scripts/test-electron.sh
```

## CI

`.github/workflows/check.yml` runs on pushes to `main` and on pull requests: it syncs the Python environment, runs `ruff` and `pytest`, then runs `tsc` and `vitest` for the frontend and the PDF enhancer. Coverage thresholds are not enforced yet; add them once a baseline has been measured in CI.

---

## Convention

- **Pure functions**: extract to utility modules, test with vitest `describe`/`it`/`expect`
- **Components with API calls**: `vi.mock("../api", ...)`, mock resolved/rejected values
- **Components with callbacks**: pass `vi.fn()`, verify calls with `toHaveBeenCalledWith`
- **User interactions**: `userEvent.setup()` for realistic event simulation
- **File naming**: `src/__tests__/<moduleName>.test.ts` for utils, `src/__tests__/<ComponentName>.test.tsx` for components
- **Test setup**: Vitest globals enabled via `vitest.config.ts`; `test-setup.ts` provides `electronAPI` mock and `scrollIntoView` polyfill
