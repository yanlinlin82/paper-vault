import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../api", () => ({ fetchReindexProgress: vi.fn() }));

import { fetchReindexProgress } from "../api";
import { useReindexPolling } from "../useReindexPolling";
import type { ReindexProgress } from "../api";

const mockedFetch = vi.mocked(fetchReindexProgress);

const progress = (status: ReindexProgress["status"]) =>
  ({
    status,
    total: 10,
    current: 5,
    percent: 50,
    phase: "indexing",
    error: null,
    elapsed: 1,
  }) as ReindexProgress;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useReindexPolling", () => {
  it("polls while building and calls onReady when ready", async () => {
    vi.useFakeTimers();
    const onReady = vi.fn();
    mockedFetch
      .mockResolvedValueOnce(progress("building"))
      .mockResolvedValueOnce(progress("ready"));

    const { result } = renderHook(() => useReindexPolling(onReady));
    act(() => {
      result.current.start();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.progress?.status).toBe("building");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(onReady).toHaveBeenCalledTimes(1);
  });

  it("keeps progress unset when the first poll is idle", async () => {
    mockedFetch.mockResolvedValue(progress("idle"));

    const { result } = renderHook(() => useReindexPolling(vi.fn()));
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

    const { result } = renderHook(() => useReindexPolling(vi.fn()));
    act(() => {
      result.current.start(true);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  it("stops polling after stop()", async () => {
    vi.useFakeTimers();
    mockedFetch.mockResolvedValue(progress("building"));

    const { result } = renderHook(() => useReindexPolling(vi.fn()));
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
