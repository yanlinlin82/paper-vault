import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useDebouncedSave } from "../useDebouncedSave";

describe("useDebouncedSave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces a burst of changes into a single save call", () => {
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();

    const { rerender } = renderHook(
      ({ dirty, save }: { dirty: boolean; save: () => void }) =>
        useDebouncedSave({ dirty, delayMs: 800, save }),
      { initialProps: { dirty: true, save: first } },
    );

    vi.advanceTimersByTime(400);
    rerender({ dirty: true, save: second });
    vi.advanceTimersByTime(400);
    rerender({ dirty: true, save: third });
    vi.advanceTimersByTime(800);

    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    expect(third).toHaveBeenCalledTimes(1);
  });

  it("flushes a pending save exactly once on unmount", () => {
    const save = vi.fn();
    const { unmount } = renderHook(() =>
      useDebouncedSave({ dirty: true, delayMs: 800, save }),
    );

    vi.advanceTimersByTime(400);
    expect(save).not.toHaveBeenCalled();

    unmount();
    expect(save).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(800);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("flushes the old pending save when the identity input changes", () => {
    const saveA = vi.fn();
    const saveB = vi.fn();

    const { rerender } = renderHook(
      ({ keyName, save }: { keyName: string; save: () => void }) =>
        useDebouncedSave({ dirty: true, delayMs: 800, save, identity: [keyName] }),
      { initialProps: { keyName: "a", save: saveA } },
    );

    vi.advanceTimersByTime(400);
    rerender({ keyName: "b", save: saveB });

    expect(saveA).toHaveBeenCalledTimes(1);
    expect(saveB).not.toHaveBeenCalled();

    vi.advanceTimersByTime(800);
    expect(saveB).toHaveBeenCalledTimes(1);
  });

  it("does not call save when not dirty", () => {
    const save = vi.fn();
    renderHook(() =>
      useDebouncedSave({ dirty: false, delayMs: 800, save }),
    );

    vi.advanceTimersByTime(5000);
    expect(save).not.toHaveBeenCalled();
  });

  it("flushes immediately when flush() is called", () => {
    const save = vi.fn();
    const { result } = renderHook(() =>
      useDebouncedSave({ dirty: true, delayMs: 800, save }),
    );

    act(() => {
      result.current.flush();
    });

    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(800);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("saves again if still dirty after a completed save", async () => {
    const resolvers: Array<() => void> = [];
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    renderHook(() => useDebouncedSave({ dirty: true, delayMs: 800, save }));

    vi.advanceTimersByTime(800);
    expect(save).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolvers[0]();
    });

    vi.advanceTimersByTime(800);
    expect(save).toHaveBeenCalledTimes(2);
  });
});
