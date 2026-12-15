import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../api", () => ({ fetchPapers: vi.fn() }));

import { fetchPapers } from "../api";
import { useAllPapers } from "../useAllPapers";
import type { Paper } from "../types";

const mockedFetch = vi.mocked(fetchPapers);
const paper = (key: string) => ({ key }) as unknown as Paper;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useAllPapers", () => {
  it("loads the 2000-item cache", async () => {
    mockedFetch.mockResolvedValue({ items: [paper("a")], total: 1 });

    const { result } = renderHook(() => useAllPapers());
    let loaded: Paper[] | null = null;
    await act(async () => {
      loaded = await result.current.loadAllPapers();
    });

    expect(mockedFetch).toHaveBeenCalledWith({ limit: 2000, offset: 0 });
    expect(loaded).toEqual([paper("a")]);
    expect(result.current.allPapers).toEqual([paper("a")]);
  });

  it("keeps the list on failure and logs the error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedFetch.mockRejectedValue(new Error("boom"));

    const { result } = renderHook(() => useAllPapers());
    let loaded: Paper[] | null = [];
    await act(async () => {
      loaded = await result.current.loadAllPapers();
    });

    expect(loaded).toBeNull();
    expect(result.current.allPapers).toEqual([]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("mirrors setAllPapers into the live ref", () => {
    const { result } = renderHook(() => useAllPapers());

    act(() => result.current.setAllPapers([paper("x")]));

    expect(result.current.allPapersRef.current).toEqual([paper("x")]);
  });
});
