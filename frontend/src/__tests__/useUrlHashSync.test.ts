import { describe, it, expect, beforeEach } from "vitest";
import { useState } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useUrlHashSync } from "../useUrlHashSync";
import { buildHash } from "../urlState";
import type { View } from "../urlState";

function useHarness(initialQuery = "") {
  const [view, setView] = useState<View>("library");
  const [filterYear, setFilterYear] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<string | null>(null);
  const [filterLabel, setFilterLabel] = useState<string[]>([]);
  const [filterPreset, setFilterPreset] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fullTextQuery, setFullTextQuery] = useState(initialQuery);
  const [dateFrom, setDateFrom] = useState<string | null>(null);
  const [dateTo, setDateTo] = useState<string | null>(null);

  useUrlHashSync({
    view,
    filterYear,
    filterType,
    filterLabel,
    filterPreset,
    selectedKey,
    setView,
    setFilterYear,
    setFilterType,
    setFilterPreset,
    setSelectedKey,
    setFilterLabel,
    setFullTextQuery,
    setDateFrom,
    setDateTo,
  });

  return {
    view,
    setView,
    filterYear,
    filterLabel,
    selectedKey,
    setSelectedKey,
    fullTextQuery,
    setFullTextQuery,
    dateFrom,
    setDateFrom,
  };
}

beforeEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("useUrlHashSync", () => {
  it("writes the current state to the URL hash", async () => {
    const { result } = renderHook(() => useHarness());

    act(() => result.current.setView("trash"));

    const expected = buildHash({
      view: "trash",
      filterYear: null,
      filterType: null,
      filterLabel: null,
      filterPreset: null,
      selectedKey: null,
    });
    await waitFor(() => expect(window.location.hash).toBe(expected));
  });

  it("reads a hash navigation into state and clears query, dates and labels", async () => {
    // Start from the hash the app would already have written, so the mount
    // effect does not set the "app changed the hash" flag.
    window.history.replaceState(null, "", "#all");
    const { result } = renderHook(() => useHarness("searching"));
    act(() => result.current.setDateFrom("2024-01-01"));

    window.location.hash = buildHash({
      view: "library",
      filterYear: "2024",
      filterType: null,
      filterLabel: null,
      filterPreset: null,
      selectedKey: null,
    });
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    await waitFor(() => expect(result.current.filterYear).toBe("2024"));
    expect(result.current.view).toBe("library");
    expect(result.current.fullTextQuery).toBe("");
    expect(result.current.dateFrom).toBeNull();
  });

  it("includes a selected paper in the hash", async () => {
    const { result } = renderHook(() => useHarness());

    act(() => result.current.setSelectedKey("smith2024"));

    const expected = buildHash({
      view: "library",
      filterYear: null,
      filterType: null,
      filterLabel: null,
      filterPreset: null,
      selectedKey: "smith2024",
    });
    await waitFor(() => expect(window.location.hash).toBe(expected));
  });
});
