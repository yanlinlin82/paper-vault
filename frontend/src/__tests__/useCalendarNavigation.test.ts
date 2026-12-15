import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { usePaperFilters } from "../usePaperFilters";
import { useCalendarNavigation } from "../useCalendarNavigation";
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
