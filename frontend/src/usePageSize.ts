import { useCallback, useState } from "react";

export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZE_OPTIONS)[number];

const STORAGE_KEY = "page-size";

function isPageSize(value: number): value is PageSize {
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(value);
}

/**
 * Paper-list page size, persisted to localStorage.
 *
 * Only the options in ``PAGE_SIZE_OPTIONS`` are accepted; an invalid stored
 * value falls back to *fallback*.
 */
export function usePageSize(fallback: PageSize = 10): [PageSize, (n: number) => void] {
  const [pageSize, setPageSizeState] = useState<PageSize>(() => {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    return isPageSize(stored) ? stored : fallback;
  });

  const setPageSize = useCallback((next: number) => {
    if (!isPageSize(next)) return;
    setPageSizeState(next);
    localStorage.setItem(STORAGE_KEY, String(next));
  }, []);

  return [pageSize, setPageSize];
}
