import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../api", () => ({ fetchPapers: vi.fn() }));

import { fetchPapers } from "../api";
import { usePaperList } from "../usePaperList";
import type { Paper } from "../types";

const mockedFetch = vi.mocked(fetchPapers);
const paper = (key: string) => ({ key }) as unknown as Paper;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("usePaperList", () => {
  it("starts loading and loads the first page", async () => {
    mockedFetch.mockResolvedValue({ items: [paper("a")], total: 1 });
    const { result } = renderHook(() => usePaperList({}, 10));

    expect(result.current.loading).toBe(true);

    await act(async () => {
      await result.current.goToPage(0);
    });

    expect(mockedFetch).toHaveBeenCalledWith({ limit: 10, offset: 0 });
    expect(result.current.papers).toEqual([paper("a")]);
    expect(result.current.paperTotal).toBe(1);
    expect(result.current.currentPage).toBe(0);
    expect(result.current.loading).toBe(false);
  });

  it("merges filters and drops the query when skipSearch is set", async () => {
    mockedFetch.mockResolvedValue({ items: [], total: 0 });
    const { result } = renderHook(() =>
      usePaperList({ query: "x", label: "a" }, 25),
    );

    await act(async () => {
      await result.current.goToPage(0, undefined, true);
    });

    expect(mockedFetch).toHaveBeenCalledWith({ label: "a", limit: 25, offset: 0 });
  });

  it("uses the page and page-size override for the offset", async () => {
    mockedFetch.mockResolvedValue({ items: [], total: 0 });
    const { result } = renderHook(() => usePaperList({}, 10));

    await act(async () => {
      await result.current.goToPage(2, undefined, false, 25);
    });

    expect(mockedFetch).toHaveBeenCalledWith({ limit: 25, offset: 50 });
  });

  it("auto-selects the first and last item", async () => {
    mockedFetch.mockResolvedValue({ items: [paper("a"), paper("b")], total: 2 });
    const onAutoSelect = vi.fn();
    const { result } = renderHook(() =>
      usePaperList({}, 10, onAutoSelect),
    );

    await act(async () => {
      await result.current.goToPage(0, "first");
    });
    expect(onAutoSelect).toHaveBeenCalledWith("a");

    await act(async () => {
      await result.current.goToPage(0, "last");
    });
    expect(onAutoSelect).toHaveBeenCalledWith("b");
  });

  it("keeps the last good list when a later page fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedFetch.mockResolvedValueOnce({ items: [paper("a")], total: 2 });
    const { result } = renderHook(() => usePaperList({}, 10));

    await act(async () => {
      await result.current.goToPage(0);
    });

    mockedFetch.mockRejectedValueOnce(new Error("boom"));
    await act(async () => {
      await result.current.goToPage(1);
    });

    expect(result.current.papers).toEqual([paper("a")]);
    expect(result.current.loading).toBe(false);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("returns the refreshed page and keeps the requested page and filters", async () => {
    const items = [paper("a"), paper("b")];
    mockedFetch.mockResolvedValue({ items, total: 42 });
    const { result } = renderHook(() =>
      usePaperList({ label: "AI", sort_by: "year" }, 10),
    );

    let refreshed: Awaited<ReturnType<typeof result.current.goToPage>> = null;
    await act(async () => {
      refreshed = await result.current.goToPage(3);
    });

    expect(mockedFetch).toHaveBeenCalledWith({
      label: "AI",
      sort_by: "year",
      limit: 10,
      offset: 30,
    });
    expect(refreshed).toEqual({ items, total: 42 });
    expect(result.current.papers).toEqual(items);
    expect(result.current.paperTotal).toBe(42);
    expect(result.current.currentPage).toBe(3);
  });

  it("clamps an out-of-range page to the last valid page", async () => {
    mockedFetch
      .mockResolvedValueOnce({ items: [], total: 25 })
      .mockResolvedValueOnce({ items: [paper("c")], total: 25 });
    const { result } = renderHook(() => usePaperList({ label: "AI" }, 10));

    let refreshed: Awaited<ReturnType<typeof result.current.goToPage>> = null;
    await act(async () => {
      refreshed = await result.current.goToPage(4);
    });

    expect(mockedFetch).toHaveBeenNthCalledWith(1, {
      label: "AI",
      limit: 10,
      offset: 40,
    });
    expect(mockedFetch).toHaveBeenNthCalledWith(2, {
      label: "AI",
      limit: 10,
      offset: 20,
    });
    expect(refreshed).toEqual({ items: [paper("c")], total: 25 });
    expect(result.current.papers).toEqual([paper("c")]);
    expect(result.current.currentPage).toBe(2);
  });

  it("returns null when a request fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedFetch.mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => usePaperList({}, 10));

    let refreshed: Awaited<ReturnType<typeof result.current.goToPage>> = null;
    await act(async () => {
      refreshed = await result.current.goToPage(1);
    });

    expect(refreshed).toBeNull();
    spy.mockRestore();
  });

  it("schedules a retry when the first load fails", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    mockedFetch.mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => usePaperList({}, 10));

    await act(async () => {
      await result.current.goToPage(0);
    });

    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 500);
    expect(result.current.loading).toBe(false);
    errorSpy.mockRestore();
    timeoutSpy.mockRestore();
  });
});
