import { useCallback, useEffect, useRef, useState } from "react";
import { fetchPapers } from "./api";
import { createLoadGuard } from "./loadGuard";
import type { LoadGuard } from "./loadGuard";
import { clampRefreshPage } from "./manualRefresh";
import type { PaperPage } from "./manualRefresh";
import type { Paper } from "./types";

type AutoSelect = "first" | "last";

export type GoToPage = (
  page: number,
  autoSelect?: AutoSelect,
  skipSearch?: boolean,
  overridePageSize?: number,
) => Promise<PaperPage | null>;

/**
 * Paginated paper list with request arbitration and first-load retry.
 *
 * ``filterParams`` must be memoized by the caller: it is a dependency of
 * ``goToPage`` (and therefore of ``loadPapers``), so an unstable object would
 * refetch on every render. ``onAutoSelect`` is read from a ref for the same
 * reason; pass a stable setter or an inline callback freely.
 */
export function usePaperList(
  filterParams: Record<string, string | number | boolean>,
  pageSize: number,
  onAutoSelect?: (key: string) => void,
) {
  const [papers, setPapers] = useState<Paper[]>([]);
  const [paperTotal, setPaperTotal] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [loading, setLoading] = useState(true);

  const papersRef = useRef<Paper[]>([]);
  const initialLoadRetriesRef = useRef(0);
  const loadGuardRef = useRef<LoadGuard>(createLoadGuard());

  const onAutoSelectRef = useRef(onAutoSelect);
  useEffect(() => {
    onAutoSelectRef.current = onAutoSelect;
  }, [onAutoSelect]);

  useEffect(() => {
    papersRef.current = papers;
  }, [papers]);

  const goToPageRef = useRef<GoToPage | null>(null);

  const goToPage = useCallback<GoToPage>(
    async (page, autoSelect, skipSearch, overridePageSize) => {
      if (page < 0) return null;
      const token = loadGuardRef.current.next();
      const effectivePageSize = overridePageSize ?? pageSize;
      setCurrentPage(page);
      setLoading(true);
      try {
        // Copy before deleting so the memoized `filterParams` is not mutated.
        const filteredParams: Record<string, string | number | boolean> = {
          ...filterParams,
        };
        if (skipSearch) {
          delete filteredParams.query;
        }
        const fetchPage = async (targetPage: number) => {
          const offset = targetPage * effectivePageSize;
          const params = {
            ...filteredParams,
            limit: effectivePageSize,
            offset,
          };
          return fetchPapers(params);
        };

        let result = await fetchPage(page);
        // A newer request superseded this one — discard the stale response.
        if (!loadGuardRef.current.isCurrent(token)) return null;

        if (
          result.items.length === 0 &&
          result.total > 0 &&
          page > 0
        ) {
          const clamped = clampRefreshPage(
            page,
            result.total,
            effectivePageSize,
          );
          if (clamped !== page) {
            setCurrentPage(clamped);
            result = await fetchPage(clamped);
            if (!loadGuardRef.current.isCurrent(token)) return null;
          }
        }

        setPapers(result.items);
        initialLoadRetriesRef.current = 0;
        setPaperTotal(result.total);
        if (autoSelect === "first" && result.items.length > 0) {
          onAutoSelectRef.current?.(result.items[0].key);
        } else if (autoSelect === "last" && result.items.length > 0) {
          onAutoSelectRef.current?.(result.items[result.items.length - 1].key);
        }
        return { items: result.items, total: result.total };
      } catch (e) {
        if (!loadGuardRef.current.isCurrent(token)) return null;
        console.error("Failed to load papers:", e);
        // Keep the last known good state instead of showing an empty list.
        // On the very first load there is no previous state to fall back to,
        // so a transient backend error (index rebuilding at startup, a dev
        // worker restart) would leave the library stuck on "No papers found".
        // Retry a few times with a small backoff; later failures keep the
        // last known good list.
        if (papersRef.current.length === 0 && initialLoadRetriesRef.current < 3) {
          initialLoadRetriesRef.current += 1;
          const delay = 500 * initialLoadRetriesRef.current;
          setTimeout(
            () =>
              void goToPageRef.current?.(
                page,
                autoSelect,
                skipSearch,
                overridePageSize,
              ),
            delay,
          );
        }
        return null;
      } finally {
        // Only the current request may clear the spinner; a superseded one
        // must not hide the newer request's loading state.
        if (loadGuardRef.current.isCurrent(token)) {
          setLoading(false);
        }
      }
    },
    [filterParams, pageSize],
  );
  goToPageRef.current = goToPage;

  const loadPapers = useCallback(async () => {
    await goToPage(0);
  }, [goToPage]);

  return {
    papers,
    setPapers,
    paperTotal,
    setPaperTotal,
    currentPage,
    setCurrentPage,
    loading,
    setLoading,
    papersRef,
    loadGuardRef,
    goToPage,
    loadPapers,
  };
}
