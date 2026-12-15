import { useCallback, useEffect, useMemo, useState } from "react";
import { useDebouncedValue } from "./useDebouncedValue";

export interface PaperFilterInitial {
  label: string | null;
  year: string | null;
  type: string | null;
  preset: string | null;
}

/**
 * Library search/filter/sort state.
 *
 * ``filterParams`` is the memoized query object consumed by the paper-list
 * loader; it only changes when a filter or sort value does, so the loader
 * keeps a stable identity.
 */
export function usePaperFilters(initial: PaperFilterInitial) {
  const [filterLabel, setFilterLabel] = useState<string[]>(() =>
    initial.label ? [initial.label] : [],
  );
  const [fullTextQuery, setFullTextQuery] = useState("");
  // The input reflects `fullTextQuery` immediately; fetches read the debounced
  // value below, so a burst of keystrokes yields exactly one search request.
  const debouncedQuery = useDebouncedValue(fullTextQuery, 300);

  const [filterYear, setFilterYear] = useState<string | null>(initial.year);
  const [filterType, setFilterType] = useState<string | null>(initial.type);
  const [labelIncludeSub, setLabelIncludeSub] = useState(true);
  const [filterPreset, setFilterPreset] = useState<string | null>(
    initial.preset ?? null,
  );
  const [sortColumn, setSortColumn] = useState("added_at");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [dateFrom, setDateFrom] = useState<string | null>(null);
  const [dateTo, setDateTo] = useState<string | null>(null);

  const handleFilterLabelChange = useCallback(
    (label: string | string[] | null) => {
      if (label === null) {
        setFilterLabel([]);
      } else if (typeof label === "string") {
        setFilterLabel([label]);
      } else {
        setFilterLabel(label);
      }
      setLabelIncludeSub(true);
    },
    [],
  );

  const toggleLabel = useCallback((label: string) => {
    setFilterLabel((prev) =>
      prev.includes(label)
        ? prev.filter((item) => item !== label)
        : [...prev, label],
    );
  }, []);

  const removeLabel = useCallback((label: string) => {
    setFilterLabel((prev) => prev.filter((item) => item !== label));
  }, []);

  const togglePreset = useCallback((preset: string) => {
    setFilterPreset((prev) => (prev === preset ? null : preset));
  }, []);

  const clearAllFilters = useCallback(() => {
    setFilterLabel([]);
    setFilterYear(null);
    setFilterType(null);
    setFilterPreset(null);
    setDateFrom(null);
    setDateTo(null);
    setFullTextQuery("");
    setLabelIncludeSub(true);
  }, []);

  // Reset labelIncludeSub to the default whenever the label selection changes
  // externally too (e.g. browser back/forward).
  useEffect(() => {
    setLabelIncludeSub(true);
  }, [filterLabel]);

  const filterParams = useMemo<Record<string, string | number | boolean>>(
    () => {
      const params: Record<string, string | number | boolean> = {};
      if (debouncedQuery) params.query = debouncedQuery;
      if (filterLabel.length > 0) {
        params.label = filterLabel.join(",");
        if (labelIncludeSub) params.label_include_sub = true;
      }
      if (filterYear) params.year = filterYear;
      if (filterType) params.type = filterType;
      params.sort_by = sortColumn;
      params.sort_dir = sortDirection;
      if (filterPreset) params.preset = filterPreset;
      if (dateFrom) params.date_from = dateFrom;
      if (dateTo) params.date_to = dateTo;
      return params;
    },
    [
      debouncedQuery,
      filterLabel,
      filterYear,
      filterType,
      labelIncludeSub,
      sortColumn,
      sortDirection,
      filterPreset,
      dateFrom,
      dateTo,
    ],
  );

  return {
    filterLabel,
    setFilterLabel,
    handleFilterLabelChange,
    toggleLabel,
    removeLabel,
    togglePreset,
    clearAllFilters,
    filterYear,
    setFilterYear,
    filterType,
    setFilterType,
    labelIncludeSub,
    setLabelIncludeSub,
    filterPreset,
    setFilterPreset,
    sortColumn,
    setSortColumn,
    sortDirection,
    setSortDirection,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    fullTextQuery,
    setFullTextQuery,
    debouncedQuery,
    filterParams,
  };
}
