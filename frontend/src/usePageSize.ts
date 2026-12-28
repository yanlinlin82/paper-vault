import { useCallback } from "react";
import { useUiStatePref } from "./uiStatePrefs";

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const STORAGE_KEY = "page-size";
const UI_STATE_KEY = "page-size";

function isPageSize(value: number): value is PageSize {
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(value);
}

function readStoredPageSize(fallback: PageSize): PageSize {
  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    return isPageSize(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredPageSize(value: PageSize): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    /* ignore quota / disabled storage */
  }
}

function parsePageSize(raw: unknown): PageSize | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return isPageSize(n) ? n : null;
}

/**
 * Paper-list page size, persisted to Electron's UI state with localStorage as
 * the fallback.
 *
 * Only the options in ``PAGE_SIZE_OPTIONS`` are accepted; an invalid stored
 * value falls back to *fallback*.
 */
export function usePageSize(fallback: PageSize = 10): [PageSize, (n: number) => void] {
  const [pageSize, setPageSizeState] = useUiStatePref<PageSize>({
    key: UI_STATE_KEY,
    readLocal: () => readStoredPageSize(fallback),
    writeLocal: writeStoredPageSize,
    parse: parsePageSize,
  });

  const setPageSize = useCallback(
    (next: number) => {
      if (!isPageSize(next)) return;
      setPageSizeState(next);
    },
    [setPageSizeState],
  );

  return [pageSize, setPageSize];
}
