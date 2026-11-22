import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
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
});
