---
id: TASK-002
item: REQ-001
status: merged
priority: P1
paths: frontend/src/api.ts, frontend/src/usePaperList.ts, frontend/src/useAllPapers.ts, frontend/src/useLabelStyles.ts, frontend/src/manualRefresh.ts, frontend/src/useManualRefresh.ts, frontend/src/__tests__/api.test.ts, frontend/src/__tests__/usePaperList.test.ts, frontend/src/__tests__/useAllPapers.test.ts, frontend/src/__tests__/useLabelStyles.test.ts, frontend/src/__tests__/manualRefresh.test.ts, frontend/src/__tests__/useManualRefresh.test.ts
deps: -
verify: npm --prefix frontend run typecheck && npm --prefix frontend run test -- src/__tests__/api.test.ts src/__tests__/usePaperList.test.ts src/__tests__/useAllPapers.test.ts src/__tests__/useLabelStyles.test.ts src/__tests__/manualRefresh.test.ts src/__tests__/useManualRefresh.test.ts
attempts: 1
branch: workloop/TASK-002
base: a2d74c2dc9444b0ccfb4874c9407ccb87df5861b
created: 2026-12-15
verified_sha: 14c17eee919e
verdict: pass
verdict_sha: 14c17eee919e
risk: T1
merged_sha: 6a07e801f830
---
## 目标
建立可单测的手动刷新数据层：API 存在性检查、列表/缓存/标签样式加载原语返回值，以及 `runManualRefresh` 编排与 `useManualRefresh` hook。

## AC mapping
AC-2 → frontend/src/__tests__/manualRefresh.test.ts::reloads current page, all papers, stats, labels, label styles and open tabs
AC-3 → frontend/src/__tests__/useLabelStyles.test.ts::refreshLabelStyles re-fetches both colour maps
AC-5 → frontend/src/__tests__/manualRefresh.test.ts::keeps selected and checked keys that still exist
AC-6 → frontend/src/__tests__/usePaperList.test.ts::returns the refreshed page and keeps the requested page and filters
AC-7 → frontend/src/__tests__/manualRefresh.test.ts::drops selected and checked keys proven missing
AC-8 → frontend/src/__tests__/manualRefresh.test.ts::keeps selection when existence cannot be confirmed
AC-9 → frontend/src/__tests__/usePaperList.test.ts::clamps an out-of-range page to the last valid page
AC-10 → frontend/src/__tests__/api.test.ts::paperExists treats 404 as missing and other errors as inconclusive

## 备注
- `api.ts`: add `export async function paperExists(key: string): Promise<boolean | null>` — 2xx → `true`, status 404 → `false`, other non-ok / thrown fetch → `null`. Do not change `fetchPaper`. Add the AC-10 test to existing `api.test.ts` style.
- `usePaperList.ts`:
  - change `GoToPage` / `goToPage` to return `Promise<{ items: Paper[]; total: number } | null>` (null when the request is stale/superseded or fails and no retry applies); existing callers may ignore the return value.
  - keep requested `currentPage`; if the fetched result has `items.length === 0 && total > 0 && page > 0`, compute `lastPage = Math.max(0, Math.ceil(total / effectivePageSize) - 1)`, refetch that page under the same load token, update `currentPage`, and return the final result. Export a small pure helper `clampRefreshPage(currentPage, total, pageSize)` (in `manualRefresh.ts` to avoid circular import, or inside `usePaperList.ts` and re-export) and test it.
  - add the two AC-6/AC-9 tests to `usePaperList.test.ts`: refresh request keeps `filterParams` and requested page; out-of-range page clamps.
- `useAllPapers.ts`: `loadAllPapers` returns `Promise<Paper[] | null>` (loaded items on success, `null` after the existing error log); keep state and error behavior unchanged. Extend `useAllPapers.test.ts` to assert both results.
- `useLabelStyles.ts`: make `refreshLabelStyles` return `Promise<void>` that resolves after the fetch settles; keep-on-error behavior unchanged. Add new `useLabelStyles.test.ts` (mock `../api` `fetchLabels`; initial effect + second call updates both `labelColors` and `labelTextColors`; failure keeps previous maps).
- `manualRefresh.ts`: export `runManualRefresh(snapshot, actions)` with:
  - snapshot: `{ view, currentPage, selectedKey, checkedKeys }` (`View` from `./urlState`).
  - actions: `{ reloadPage(page), reloadTrash(), reloadAllPapers(), reloadStats(), refreshLabelStyles(), refreshLabels(), refreshOpenTabs(), paperExists(key) }` where `reloadPage` returns `{items,total}|null`, `reloadTrash`/`reloadAllPapers` return `Paper[]|null`, `refreshLabels` is the sidebar tick, `refreshOpenTabs` resolves after tab refresh.
  - behavior: trash view calls `reloadTrash` only for the list; other views call `reloadPage(currentPage)` (so filters/sort/page are preserved). Always call `reloadAllPapers`, `reloadStats`, `refreshLabelStyles`, `refreshLabels`, `refreshOpenTabs` even if one earlier step returned null. Then validate selection: known = refreshed list items + refreshed allPapers (trash view: refreshed trash list only); check unknown keys via `actions.paperExists`; `false` drops, `true` keeps, `null`/reject keeps; if both list and allPapers reloads returned null, prune nothing. Return `{ selectedKey, checkedKeys }`. Do not mutate the input Set.
  - tests in `manualRefresh.test.ts` (vi.fn actions): exact test names from AC mapping plus a trash-view case and a both-reloads-failed case if useful.
- `useManualRefresh.ts`: `export function useManualRefresh(input)` returns `{ refreshing, refresh }`; `refresh` sets `refreshing=true`, calls `runManualRefresh`, invokes `onSelectionChange(outcome.selectedKey, outcome.checkedKeys)`, and in `finally` resets `refreshing`; catch unexpected errors so state never sticks. Keep input callbacks destructured or stored in refs so `refresh` identity is stable enough for button/effect deps. Add `useManualRefresh.test.ts` (renderHook) proving busy toggling and selection callback; not mapped to an AC row but follows the repo hook-test convention.
- Do not touch `App.tsx`, `Sidebar.tsx`, or docs in this card.