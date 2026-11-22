import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../api", () => ({ fetchCitationRefreshProgress: vi.fn() }));

import { fetchCitationRefreshProgress } from "../api";
import { useCitationPolling } from "../useCitationPolling";
import type { CitationRefreshProgress } from "../api";

const mockedFetch = vi.mocked(fetchCitationRefreshProgress);

const progress = (status: CitationRefreshProgress["status"]) =>
  ({
    status,
    total: 10,
    current: 5,
    percent: 50,
    phase: "fetching",
    error: null,
    elapsed: 1,
    updated: 1,
    skipped: 0,
    failed: 0,
    last_error: null,
  }) as CitationRefreshProgress;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useCitationPolling", () => {
  it("polls while building", async () => {
    vi.useFakeTimers();
    mockedFetch.mockResolvedValue(progress("building"));

    const { result } = renderHook(() => useCitationPolling());
    act(() => {
      result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.progress?.status).toBe("building");
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it("stops on idle by default", async () => {
    mockedFetch.mockResolvedValue(progress("idle"));

    const { result } = renderHook(() => useCitationPolling());
    act(() => {
      result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.progress).toBeNull();
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("keeps polling on idle when keepOnIdle is set", async () => {
    vi.useFakeTimers();
    mockedFetch.mockResolvedValue(progress("idle"));

    const { result } = renderHook(() => useCitationPolling());
    act(() => {
      result.current.start(true);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it("stops polling after stop()", async () => {
    vi.useFakeTimers();
    mockedFetch.mockResolvedValue(progress("building"));

    const { result } = renderHook(() => useCitationPolling());
    act(() => {
      result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      result.current.stop();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });
});
