import type { Paper } from "./types";
import type { View } from "./urlState";

export interface PaperPage {
  items: Paper[];
  total: number;
}

export interface ManualRefreshSnapshot {
  view: View;
  currentPage: number;
  selectedKey: string | null;
  checkedKeys: Set<string>;
}

export interface ManualRefreshActions {
  reloadPage(page: number): Promise<PaperPage | null>;
  reloadTrash(): Promise<Paper[] | null>;
  reloadAllPapers(): Promise<Paper[] | null>;
  reloadStats(): Promise<unknown> | unknown;
  refreshLabelStyles(): Promise<void> | void;
  refreshLabels(): Promise<unknown> | unknown;
  refreshOpenTabs(): Promise<unknown> | unknown;
  paperExists(key: string): Promise<boolean | null>;
}

export interface ManualRefreshOutcome {
  selectedKey: string | null;
  checkedKeys: Set<string>;
}

/**
 * Clamp a requested page to the last valid page for the refreshed total.
 * Page 0 is always valid, including for an empty library.
 */
export function clampRefreshPage(
  currentPage: number,
  total: number,
  pageSize: number,
): number {
  const safePage = Math.max(0, currentPage);
  if (pageSize <= 0) return safePage;
  const lastPage = Math.max(0, Math.ceil(total / pageSize) - 1);
  return Math.min(safePage, lastPage);
}

async function safely<T>(run: () => Promise<T> | T, fallback: T): Promise<T> {
  try {
    return await run();
  } catch {
    return fallback;
  }
}

/**
 * Reload every data source touched by a manual refresh, preserving the
 * current view/page/filters, then validate the current selection against the
 * freshly loaded data. Keys proven missing (404) are dropped; keys that still
 * exist or whose existence cannot be confirmed are kept.
 */
export async function runManualRefresh(
  snapshot: ManualRefreshSnapshot,
  actions: ManualRefreshActions,
): Promise<ManualRefreshOutcome> {
  const { view, currentPage, selectedKey, checkedKeys } = snapshot;

  let pageResult: PaperPage | null = null;
  let trashResult: Paper[] | null = null;
  if (view === "trash") {
    trashResult = await safely(() => actions.reloadTrash(), null);
  } else {
    pageResult = await safely(() => actions.reloadPage(currentPage), null);
  }
  const allPapers = await safely(() => actions.reloadAllPapers(), null);

  // Every remaining source is always refreshed, even when an earlier reload
  // failed or returned null.
  await safely(() => actions.reloadStats(), undefined);
  await safely(() => actions.refreshLabelStyles(), undefined);
  await safely(() => actions.refreshLabels(), undefined);
  await safely(() => actions.refreshOpenTabs(), undefined);

  const checkedInput = new Set(checkedKeys);

  let known: Set<string> | null;
  if (view === "trash") {
    known = trashResult ? new Set(trashResult.map((p) => p.key)) : null;
  } else if (pageResult === null && allPapers === null) {
    known = null;
  } else {
    known = new Set<string>();
    for (const paper of pageResult?.items ?? []) known.add(paper.key);
    for (const paper of allPapers ?? []) known.add(paper.key);
  }

  // If we could not load any authoritative list, prune nothing.
  if (known === null) {
    return { selectedKey, checkedKeys: checkedInput };
  }

  const verdicts = new Map<string, Promise<boolean | null>>();
  const exists = (key: string): Promise<boolean | null> => {
    let pending = verdicts.get(key);
    if (!pending) {
      pending = safely(() => actions.paperExists(key), null);
      verdicts.set(key, pending);
    }
    return pending;
  };

  const isProvenMissing = async (key: string): Promise<boolean> => {
    if (known.has(key)) return false;
    const result = await exists(key);
    return result === false;
  };

  let nextSelected = selectedKey;
  if (selectedKey !== null && (await isProvenMissing(selectedKey))) {
    nextSelected = null;
  }

  const nextChecked = new Set<string>();
  for (const key of checkedInput) {
    if (!(await isProvenMissing(key))) nextChecked.add(key);
  }

  return { selectedKey: nextSelected, checkedKeys: nextChecked };
}
