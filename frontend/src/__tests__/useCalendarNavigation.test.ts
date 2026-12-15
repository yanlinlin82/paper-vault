import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { usePaperFilters } from "../usePaperFilters";
import {
  useCalendarHashSync,
  useCalendarNavigation,
} from "../useCalendarNavigation";
import type { View } from "../urlState";

function useHarness() {
  const filters = usePaperFilters({
    label: null,
    year: null,
    type: null,
    preset: null,
  });
  const [view, setView] = useState<View>("library");
  const [selectedKey, setSelectedKey] = useState<string | null>("p1");
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(
    new Set(["p1"]),
  );
  const [libraryShowCalendar, setLibraryShowCalendar] = useState(false);
  const [inboxShowCalendar, setInboxShowCalendar] = useState(false);
  const nav = useCalendarNavigation({
    filters,
    setView,
    setSelectedKey,
    setCheckedKeys,
    setLibraryShowCalendar,
    setInboxShowCalendar,
  });
  return {
    filters,
    nav,
    view,
    selectedKey,
    checkedKeys,
    libraryShowCalendar,
    inboxShowCalendar,
  };
}

type Harness = ReturnType<typeof useHarness>;

function setAllFilters(result: { current: Harness }) {
  act(() => {
    result.current.filters.setFilterLabel(["ai", "ml"]);
    result.current.filters.setFilterYear("2024");
    result.current.filters.setFilterType("article");
    result.current.filters.setFilterPreset("starred");
    result.current.filters.setFullTextQuery("alpha");
  });
  act(() => {
    result.current.filters.setLabelIncludeSub(false);
  });
}

function expectOtherFiltersPreserved(result: { current: Harness }) {
  expect(result.current.filters.filterLabel).toEqual(["ai", "ml"]);
  expect(result.current.filters.filterYear).toBe("2024");
  expect(result.current.filters.filterType).toBe("article");
  expect(result.current.filters.filterPreset).toBe("starred");
  expect(result.current.filters.fullTextQuery).toBe("alpha");
  expect(result.current.filters.labelIncludeSub).toBe(false);
}

describe("useCalendarNavigation", () => {
  it("changing to calendar view preserves filters", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);
    act(() => {
      result.current.filters.setDateFrom("2024-01-01");
      result.current.filters.setDateTo("2024-12-31");
    });

    act(() => result.current.nav.changeView("calendar"));

    expect(result.current.view).toBe("calendar");
    expect(result.current.selectedKey).toBeNull();
    expect(result.current.checkedKeys.size).toBe(0);
    expectOtherFiltersPreserved(result);
    expect(result.current.filters.dateFrom).toBe("2024-01-01");
    expect(result.current.filters.dateTo).toBe("2024-12-31");
    await waitFor(() => {
      expect(result.current.nav.calendarFilters.query).toBe("alpha");
    });
  });

  it("selectDateRange preserves other filters", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);
    act(() => {
      result.current.nav.changeView("calendar");
      result.current.filters.setFilterYear("2024");
    });

    act(() =>
      result.current.nav.selectDateRange("2025-01-01", "2025-01-31"),
    );

    expect(result.current.filters.dateFrom).toBe("2025-01-01");
    expect(result.current.filters.dateTo).toBe("2025-01-31");
    expect(result.current.view).toBe("library");
    expect(result.current.selectedKey).toBeNull();
    expect(result.current.checkedKeys.size).toBe(0);
    expect(result.current.libraryShowCalendar).toBe(false);
    expect(result.current.inboxShowCalendar).toBe(false);
    expectOtherFiltersPreserved(result);
    await waitFor(() => {
      expect(result.current.nav.calendarFilters.query).toBe("alpha");
    });
  });

  it("selectYear preserves other filters", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);
    act(() => {
      result.current.nav.changeView("calendar");
      result.current.filters.setDateFrom("2024-01-01");
      result.current.filters.setDateTo("2024-12-31");
    });

    act(() => result.current.nav.selectYear("2025"));

    expect(result.current.filters.filterYear).toBe("2025");
    expect(result.current.filters.dateFrom).toBeNull();
    expect(result.current.filters.dateTo).toBeNull();
    expect(result.current.view).toBe("library");
    expect(result.current.selectedKey).toBeNull();
    expect(result.current.checkedKeys.size).toBe(0);
    expect(result.current.libraryShowCalendar).toBe(false);
    expect(result.current.inboxShowCalendar).toBe(false);
    expect(result.current.filters.filterLabel).toEqual(["ai", "ml"]);
    expect(result.current.filters.filterType).toBe("article");
    expect(result.current.filters.filterPreset).toBe("starred");
    expect(result.current.filters.fullTextQuery).toBe("alpha");
    expect(result.current.filters.labelIncludeSub).toBe(false);
    await waitFor(() => {
      expect(result.current.nav.calendarFilters.query).toBe("alpha");
    });
  });

  it("clearDateRange clears only dates", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);
    act(() => {
      result.current.filters.setDateFrom("2024-01-01");
      result.current.filters.setDateTo("2024-12-31");
    });

    act(() => result.current.nav.clearDateRange());

    expect(result.current.filters.dateFrom).toBeNull();
    expect(result.current.filters.dateTo).toBeNull();
    expectOtherFiltersPreserved(result);
    await waitFor(() => {
      expect(result.current.nav.calendarFilters.query).toBe("alpha");
    });
  });

  it("showLibraryKeepingFilters preserves all active filters", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);
    act(() => {
      result.current.filters.setDateFrom("2024-01-01");
      result.current.filters.setDateTo("2024-12-31");
    });

    act(() => result.current.nav.showLibraryKeepingFilters());

    expect(result.current.view).toBe("library");
    expect(result.current.selectedKey).toBeNull();
    expect(result.current.checkedKeys.size).toBe(0);
    expect(result.current.libraryShowCalendar).toBe(false);
    expect(result.current.inboxShowCalendar).toBe(false);
    expect(result.current.filters.filterLabel).toEqual(["ai", "ml"]);
    expect(result.current.filters.filterYear).toBe("2024");
    expect(result.current.filters.filterType).toBe("article");
    expect(result.current.filters.filterPreset).toBe("starred");
    expect(result.current.filters.dateFrom).toBe("2024-01-01");
    expect(result.current.filters.dateTo).toBe("2024-12-31");
    expect(result.current.filters.fullTextQuery).toBe("alpha");
    expect(result.current.filters.labelIncludeSub).toBe(false);
    await waitFor(() => {
      expect(result.current.nav.calendarFilters.query).toBe("alpha");
    });
  });

  it("exposes calendar filter context with multiple labels and sub flag", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);

    await waitFor(() => {
      expect(result.current.nav.calendarFilters).toEqual({
        labels: ["ai", "ml"],
        labelIncludeSub: false,
        type: "article",
        preset: "starred",
        query: "alpha",
      });
    });
  });
});

function useHashHarness() {
  const filters = usePaperFilters({
    label: null,
    year: null,
    type: null,
    preset: null,
  });
  const [view, setView] = useState<View>("library");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
  const [libraryShowCalendar, setLibraryShowCalendar] = useState(false);
  const [inboxShowCalendar, setInboxShowCalendar] = useState(false);
  const nav = useCalendarNavigation({
    filters,
    setView,
    setSelectedKey,
    setCheckedKeys,
    setLibraryShowCalendar,
    setInboxShowCalendar,
  });
  useCalendarHashSync({
    view,
    filterYear: filters.filterYear,
    filterType: filters.filterType,
    filterLabel: filters.filterLabel,
    filterPreset: filters.filterPreset,
    selectedKey,
    setView,
    setFilterYear: filters.setFilterYear,
    setFilterType: filters.setFilterType,
    setFilterPreset: filters.setFilterPreset,
    setSelectedKey,
    setFilterLabel: filters.setFilterLabel,
    setFullTextQuery: filters.setFullTextQuery,
    setDateFrom: filters.setDateFrom,
    setDateTo: filters.setDateTo,
  });
  return {
    filters,
    nav,
    view,
    selectedKey,
    setSelectedKey,
    libraryShowCalendar,
    inboxShowCalendar,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("useCalendarHashSync", () => {
  it("preserves filters across self-induced calendar and year hash changes", async () => {
    const { result } = renderHook(() => useHashHarness());
    setAllFilters(result);
    await waitFor(() => expect(window.location.hash).toBe("#label/ai"));

    act(() => result.current.nav.changeView("calendar"));
    await waitFor(() => expect(window.location.hash).toBe("#calendar"));
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(result.current.view).toBe("calendar");
    expectOtherFiltersPreserved(result);

    act(() => {
      result.current.filters.setDateFrom("2024-01-01");
      result.current.filters.setDateTo("2024-12-31");
    });
    act(() => result.current.nav.selectYear("2025"));
    await waitFor(() => expect(window.location.hash).toBe("#label/ai"));
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(result.current.view).toBe("library");
    expect(result.current.filters.filterYear).toBe("2025");
    expect(result.current.filters.dateFrom).toBeNull();
    expect(result.current.filters.dateTo).toBeNull();
    expect(result.current.filters.filterLabel).toEqual(["ai", "ml"]);
    expect(result.current.filters.filterType).toBe("article");
    expect(result.current.filters.filterPreset).toBe("starred");
    expect(result.current.filters.fullTextQuery).toBe("alpha");
    expect(result.current.filters.labelIncludeSub).toBe(false);
  });

  it("preserves unencoded filters across self-induced selected-key hash changes", async () => {
    const { result } = renderHook(() => useHashHarness());
    setAllFilters(result);
    await waitFor(() => expect(window.location.hash).toBe("#label/ai"));

    act(() => result.current.setSelectedKey("p1"));
    await waitFor(() => expect(window.location.hash).toBe("#label/ai/p1"));
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(result.current.selectedKey).toBe("p1");
    expectOtherFiltersPreserved(result);
  });

  it("still applies genuine browser back/forward hash navigation", async () => {
    const { result } = renderHook(() => useHashHarness());
    act(() => result.current.filters.setFilterType("article"));
    await waitFor(() => expect(window.location.hash).toBe("#type/article"));

    window.location.hash = "#year/2024";
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    expect(result.current.filters.filterYear).toBe("2024");
    expect(result.current.filters.filterType).toBeNull();
  });
});

describe("useCalendarNavigation reset behaviour", () => {
  it("clears filters when switching to a non-calendar view", async () => {
    const { result } = renderHook(() => useHarness());
    setAllFilters(result);
    act(() => result.current.nav.selectDateRange("2024-01-01", "2024-12-31"));

    act(() => result.current.nav.changeView("trash"));

    expect(result.current.view).toBe("trash");
    expect(result.current.filters.filterLabel).toEqual([]);
    expect(result.current.filters.filterYear).toBeNull();
    expect(result.current.filters.filterType).toBeNull();
    expect(result.current.filters.filterPreset).toBeNull();
    expect(result.current.filters.fullTextQuery).toBe("");
    expect(result.current.filters.dateFrom).toBeNull();
    expect(result.current.filters.dateTo).toBeNull();
  });
});
