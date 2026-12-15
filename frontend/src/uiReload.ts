import type { Paper } from "./types";
import { reloadTargets } from "./uiCommands";

/** The renderer reload callbacks a UI `reload` operation may invoke. */
export interface UiReloadActions {
  reloadPage(page: number): unknown;
  reloadTrash(): unknown;
  reloadStats(): unknown;
  reloadInbox(): unknown;
  reloadInboxRules(): unknown;
  reloadInboxEntries(): unknown;
  refreshLabels(): unknown;
  refreshLabelStyles(): unknown;
  refreshOpenTabs(): unknown;
  reloadAllPapers?(): unknown;
}

/**
 * Turn a `reload` scope into the actual renderer callbacks.
 *
 * Every callback is isolated: a sync throw or rejected promise is swallowed so
 * one failing source never prevents the others from refreshing.
 */
export async function runUiReload(
  scope: string,
  currentPage: number,
  actions: UiReloadActions,
): Promise<void> {
  const targets = reloadTargets(scope);
  const pending: Promise<unknown>[] = [];
  const run = (callback: () => unknown) => {
    try {
      pending.push(Promise.resolve(callback()));
    } catch {
      // A synchronous failure from one source must not block the rest.
    }
  };

  if (targets.library) run(() => actions.reloadPage(currentPage));
  if (targets.trash) run(() => actions.reloadTrash());
  if (targets.stats) run(() => actions.reloadStats());
  if (targets.labels) {
    run(() => actions.refreshLabels());
    run(() => actions.refreshLabelStyles());
  }
  if (targets.openTabs) run(() => actions.refreshOpenTabs());
  if (targets.allPapers) run(() => actions.reloadAllPapers?.());
  if (targets.inbox) {
    run(() => actions.reloadInbox());
    run(() => actions.reloadInboxRules());
    run(() => actions.reloadInboxEntries());
  }

  await Promise.allSettled(pending);
}

/**
 * Refresh every open paper tab. Only a `null` result (confirmed 404) closes
 * the tab; `undefined` (network error) or a returned paper keeps it open.
 */
export async function refreshOpenPaperTabs(
  keys: string[],
  refreshTab: (key: string) => Promise<Paper | null | undefined>,
  closeTab: (key: string) => void,
): Promise<void> {
  for (const key of keys) {
    let result: Paper | null | undefined;
    try {
      result = await refreshTab(key);
    } catch {
      // Treat request failures like network errors: keep the tab.
      continue;
    }
    if (result === null) closeTab(key);
  }
}

/**
 * Decide whether the current selection must be kept even though it is no
 * longer present on the reloaded page. Returning a fresh identity lets App
 * distinguish an intentionally preserved selection from a stale one.
 */
export function selectionToPreserve<T extends { key: string }>(
  selectedKey: string | null,
  refreshed: T[] | null,
): { key: string; papers: T[] } | null {
  if (!selectedKey || refreshed === null) return null;
  if (refreshed.some((p) => p.key === selectedKey)) return null;
  return { key: selectedKey, papers: refreshed };
}
