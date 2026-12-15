import { useCallback, useMemo } from "react";
import type { Dispatch, SetStateAction } from "react";
import { buildHash } from "./urlState";
import type { View } from "./urlState";
import { useUrlHashSync } from "./useUrlHashSync";
import type { UrlHashSyncParams } from "./useUrlHashSync";
import type { CalendarFilters } from "./components/CalendarView";

type FilterState = {
  filterLabel: string[];
  setFilterLabel: Dispatch<SetStateAction<string[]>>;
  filterYear: string | null;
  setFilterYear: Dispatch<SetStateAction<string | null>>;
  filterType: string | null;
  setFilterType: Dispatch<SetStateAction<string | null>>;
  filterPreset: string | null;
  setFilterPreset: Dispatch<SetStateAction<string | null>>;
  labelIncludeSub: boolean;
  dateFrom: string | null;
  setDateFrom: Dispatch<SetStateAction<string | null>>;
  dateTo: string | null;
  setDateTo: Dispatch<SetStateAction<string | null>>;
  setFullTextQuery: Dispatch<SetStateAction<string>>;
  debouncedQuery: string;
};

export interface UseCalendarNavigationParams {
  filters: FilterState;
  setView: Dispatch<SetStateAction<View>>;
  setSelectedKey: Dispatch<SetStateAction<string | null>>;
  setCheckedKeys: Dispatch<SetStateAction<Set<string>>>;
  setLibraryShowCalendar: Dispatch<SetStateAction<boolean>>;
  setInboxShowCalendar: Dispatch<SetStateAction<boolean>>;
}

/**
 * View transitions that involve the calendar.  Switching to the calendar keeps
 * the active paper filters so its heatmap reflects the current list scope.
 */
export function useCalendarNavigation({
  filters,
  setView,
  setSelectedKey,
  setCheckedKeys,
  setLibraryShowCalendar,
  setInboxShowCalendar,
}: UseCalendarNavigationParams) {
  const {
    filterLabel,
    setFilterLabel,
    setFilterYear,
    filterType,
    setFilterType,
    filterPreset,
    setFilterPreset,
    labelIncludeSub,
    setDateFrom,
    setDateTo,
    setFullTextQuery,
    debouncedQuery,
  } = filters;

  const closeCalendars = useCallback(() => {
    setLibraryShowCalendar(false);
    setInboxShowCalendar(false);
  }, [setLibraryShowCalendar, setInboxShowCalendar]);

  const resetSelection = useCallback(() => {
    setSelectedKey(null);
    setCheckedKeys(new Set());
  }, [setSelectedKey, setCheckedKeys]);

  const clearPaperFilters = useCallback(() => {
    setFilterLabel([]);
    setFullTextQuery("");
    setFilterYear(null);
    setFilterType(null);
    setFilterPreset(null);
    setDateFrom(null);
    setDateTo(null);
  }, [
    setFilterLabel,
    setFullTextQuery,
    setFilterYear,
    setFilterType,
    setFilterPreset,
    setDateFrom,
    setDateTo,
  ]);

  const changeView = useCallback(
    (v: View) => {
      setView(v);
      resetSelection();
      closeCalendars();
      if (v === "calendar") return;
      clearPaperFilters();
    },
    [
      setView,
      resetSelection,
      closeCalendars,
      clearPaperFilters,
    ],
  );

  const showLibraryKeepingFilters = useCallback(() => {
    setView("library");
    resetSelection();
    closeCalendars();
  }, [setView, resetSelection, closeCalendars]);

  const selectDateRange = useCallback(
    (from: string, to: string) => {
      setDateFrom(from);
      setDateTo(to);
      setView("library");
      resetSelection();
      closeCalendars();
    },
    [setDateFrom, setDateTo, setView, resetSelection, closeCalendars],
  );

  const selectYear = useCallback(
    (year: string) => {
      setFilterYear(year);
      setDateFrom(null);
      setDateTo(null);
      setView("library");
      resetSelection();
      closeCalendars();
    },
    [
      setFilterYear,
      setDateFrom,
      setDateTo,
      setView,
      resetSelection,
      closeCalendars,
    ],
  );

  const clearDateRange = useCallback(() => {
    setDateFrom(null);
    setDateTo(null);
  }, [setDateFrom, setDateTo]);

  const calendarFilters = useMemo<CalendarFilters>(
    () => ({
      labels: filterLabel,
      labelIncludeSub,
      type: filterType,
      preset: filterPreset,
      query: debouncedQuery,
    }),
    [filterLabel, labelIncludeSub, filterType, filterPreset, debouncedQuery],
  );

  return {
    changeView,
    showLibraryKeepingFilters,
    selectDateRange,
    selectYear,
    clearDateRange,
    calendarFilters,
  };
}

function guardSelfHashChange<T>(
  setter: Dispatch<SetStateAction<T>>,
  expectedHash: string,
): Dispatch<SetStateAction<T>> {
  return (value) => {
    // A hashchange caused by our own state→hash write must not re-apply the
    // parsed hash: buildHash cannot encode every filter dimension (for
    // example preset/year/type while viewing Calendar, or a year selected on
    // top of a label).  Re-applying it would silently drop those filters.
    if (window.location.hash === expectedHash) return;
    setter(value);
  };
}

/**
 * `useUrlHashSync` with a guard for self-induced hash changes, so calendar
 * navigation preserves filters that the URL hash does not represent.
 */
export function useCalendarHashSync(params: UrlHashSyncParams) {
  const expectedHash = buildHash({
    view: params.view,
    filterYear: params.filterYear,
    filterType: params.filterType,
    filterLabel: params.filterLabel[0] || null,
    filterPreset: params.filterPreset,
    selectedKey: params.selectedKey,
  });
  useUrlHashSync({
    ...params,
    setView: guardSelfHashChange(params.setView, expectedHash),
    setFilterYear: guardSelfHashChange(params.setFilterYear, expectedHash),
    setFilterType: guardSelfHashChange(params.setFilterType, expectedHash),
    setFilterPreset: guardSelfHashChange(params.setFilterPreset, expectedHash),
    setSelectedKey: guardSelfHashChange(params.setSelectedKey, expectedHash),
    setFilterLabel: guardSelfHashChange(params.setFilterLabel, expectedHash),
    setFullTextQuery: guardSelfHashChange(
      params.setFullTextQuery,
      expectedHash,
    ),
    setDateFrom: guardSelfHashChange(params.setDateFrom, expectedHash),
    setDateTo: guardSelfHashChange(params.setDateTo, expectedHash),
  });
}
