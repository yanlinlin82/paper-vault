import { describe, it, expect } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { usePaperFilters } from "../usePaperFilters";

const initial = { label: null, year: null, type: null, preset: null };

describe("usePaperFilters", () => {
  it("seeds state from the initial URL values", () => {
    const { result } = renderHook(() =>
      usePaperFilters({
        label: "ai",
        year: "2024",
        type: "article",
        preset: "starred",
      }),
    );

    expect(result.current.filterLabel).toEqual(["ai"]);
    expect(result.current.filterYear).toBe("2024");
    expect(result.current.filterType).toBe("article");
    expect(result.current.filterPreset).toBe("starred");
    expect(result.current.sortColumn).toBe("added_at");
    expect(result.current.sortDirection).toBe("desc");
  });

  it("normalizes label changes and re-enables includeSub", () => {
    const { result } = renderHook(() => usePaperFilters(initial));
    act(() => result.current.setLabelIncludeSub(false));

    act(() => result.current.handleFilterLabelChange("ai"));
    expect(result.current.filterLabel).toEqual(["ai"]);
    expect(result.current.labelIncludeSub).toBe(true);

    act(() => result.current.handleFilterLabelChange(["a", "b"]));
    expect(result.current.filterLabel).toEqual(["a", "b"]);

    act(() => result.current.handleFilterLabelChange(null));
    expect(result.current.filterLabel).toEqual([]);
  });

  it("builds the query params from the current filters", () => {
    const { result } = renderHook(() => usePaperFilters(initial));

    act(() => {
      result.current.setFilterLabel(["ai"]);
      result.current.setFilterYear("2024");
      result.current.setFilterType("article");
      result.current.setFilterPreset("starred");
      result.current.setDateFrom("2024-01-01");
      result.current.setDateTo("2024-12-31");
      result.current.setSortColumn("title");
      result.current.setSortDirection("asc");
    });

    expect(result.current.filterParams).toEqual({
      label: "ai",
      label_include_sub: true,
      year: "2024",
      type: "article",
      sort_by: "title",
      sort_dir: "asc",
      preset: "starred",
      date_from: "2024-01-01",
      date_to: "2024-12-31",
    });
  });

  it("omits unset filters from the query params", () => {
    const { result } = renderHook(() => usePaperFilters(initial));

    expect(result.current.filterParams).toEqual({
      sort_by: "added_at",
      sort_dir: "desc",
    });
  });

  it("re-enables includeSub when the label changes externally", () => {
    const { result } = renderHook(() => usePaperFilters(initial));
    act(() => result.current.setLabelIncludeSub(false));

    act(() => result.current.setFilterLabel(["x"]));

    expect(result.current.labelIncludeSub).toBe(true);
  });

  it("toggles labels on and off while preserving other conditions", () => {
    const { result } = renderHook(() =>
      usePaperFilters({
        label: "ai",
        year: "2024",
        type: "article",
        preset: "starred",
      }),
    );
    act(() => {
      result.current.setDateFrom("2024-01-01");
      result.current.setDateTo("2024-12-31");
      result.current.setFullTextQuery("alpha");
    });

    act(() => result.current.toggleLabel("ml"));
    expect(result.current.filterLabel).toEqual(["ai", "ml"]);
    expect(result.current.filterYear).toBe("2024");
    expect(result.current.filterType).toBe("article");
    expect(result.current.filterPreset).toBe("starred");
    expect(result.current.dateFrom).toBe("2024-01-01");
    expect(result.current.dateTo).toBe("2024-12-31");
    expect(result.current.fullTextQuery).toBe("alpha");

    act(() => result.current.toggleLabel("ai"));
    expect(result.current.filterLabel).toEqual(["ml"]);
    expect(result.current.filterYear).toBe("2024");
    expect(result.current.filterType).toBe("article");
    expect(result.current.filterPreset).toBe("starred");
    expect(result.current.fullTextQuery).toBe("alpha");
  });

  it("removeLabel and togglePreset preserve other conditions", () => {
    const { result } = renderHook(() =>
      usePaperFilters({
        label: "ai",
        year: "2024",
        type: "article",
        preset: "starred",
      }),
    );
    act(() => {
      result.current.setFilterLabel(["ai", "ml"]);
      result.current.setDateFrom("2024-01-01");
      result.current.setDateTo("2024-12-31");
      result.current.setFullTextQuery("alpha");
    });

    act(() => result.current.removeLabel("ai"));
    expect(result.current.filterLabel).toEqual(["ml"]);
    expect(result.current.filterYear).toBe("2024");
    expect(result.current.filterType).toBe("article");
    expect(result.current.filterPreset).toBe("starred");
    expect(result.current.dateFrom).toBe("2024-01-01");
    expect(result.current.dateTo).toBe("2024-12-31");
    expect(result.current.fullTextQuery).toBe("alpha");

    act(() => result.current.togglePreset("starred"));
    expect(result.current.filterPreset).toBeNull();
    expect(result.current.filterLabel).toEqual(["ml"]);
    expect(result.current.filterYear).toBe("2024");
    expect(result.current.filterType).toBe("article");
    expect(result.current.dateFrom).toBe("2024-01-01");
    expect(result.current.dateTo).toBe("2024-12-31");
    expect(result.current.fullTextQuery).toBe("alpha");

    act(() => result.current.togglePreset("starred"));
    expect(result.current.filterPreset).toBe("starred");
  });

  it("builds combined AND query params for multiple labels and other conditions", async () => {
    const { result } = renderHook(() => usePaperFilters(initial));

    act(() => {
      result.current.toggleLabel("ai");
      result.current.toggleLabel("ml");
      result.current.setDateFrom("2024-01-01");
      result.current.setDateTo("2024-12-31");
      result.current.setFilterType("article");
      result.current.togglePreset("starred");
      result.current.setFullTextQuery("alpha");
      result.current.setSortColumn("title");
      result.current.setSortDirection("asc");
    });

    await waitFor(() => {
      expect(result.current.filterParams).toEqual({
        query: "alpha",
        label: "ai,ml",
        label_include_sub: true,
        type: "article",
        sort_by: "title",
        sort_dir: "asc",
        preset: "starred",
        date_from: "2024-01-01",
        date_to: "2024-12-31",
      });
    });
  });

  it("clearAllFilters resets every condition including the search query", async () => {
    const { result } = renderHook(() =>
      usePaperFilters({
        label: "ai",
        year: "2024",
        type: "article",
        preset: "starred",
      }),
    );
    act(() => {
      result.current.toggleLabel("ml");
      result.current.setDateFrom("2024-01-01");
      result.current.setDateTo("2024-12-31");
      result.current.setFullTextQuery("alpha");
      result.current.setLabelIncludeSub(false);
    });
    await waitFor(() => {
      expect(result.current.debouncedQuery).toBe("alpha");
    });

    act(() => result.current.clearAllFilters());

    expect(result.current.filterLabel).toEqual([]);
    expect(result.current.filterYear).toBeNull();
    expect(result.current.filterType).toBeNull();
    expect(result.current.filterPreset).toBeNull();
    expect(result.current.dateFrom).toBeNull();
    expect(result.current.dateTo).toBeNull();
    expect(result.current.fullTextQuery).toBe("");
    expect(result.current.labelIncludeSub).toBe(true);
    await waitFor(() => {
      expect(result.current.filterParams).toEqual({
        sort_by: "added_at",
        sort_dir: "desc",
      });
    });
  });
});
