import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  useManualRefresh,
  type ManualRefreshFlatInput,
} from "../useManualRefresh";
import type { Paper } from "../types";

const paper = (key: string) => ({ key }) as unknown as Paper;

function makeInput(
  overrides: Partial<ManualRefreshFlatInput> = {},
): ManualRefreshFlatInput {
  return {
    view: "library",
    currentPage: 0,
    selectedKey: "a",
    checkedKeys: new Set<string>(),
    reloadPage: vi.fn(async () => ({ items: [paper("a")], total: 1 })),
    reloadTrash: vi.fn(async () => []),
    reloadAllPapers: vi.fn(async () => [paper("a")]),
    reloadStats: vi.fn(async () => {}),
    refreshLabelStyles: vi.fn(async () => {}),
    refreshLabels: vi.fn(() => {}),
    refreshOpenTabs: vi.fn(async () => {}),
    paperExists: vi.fn(async () => true),
    onSelectionChange: vi.fn(),
    ...overrides,
  };
}

describe("useManualRefresh", () => {
  it("toggles refreshing while running and reports the validated selection", async () => {
    let release!: (value: { items: Paper[]; total: number } | null) => void;
    const input = makeInput({
      reloadPage: vi.fn(
        () =>
          new Promise<{ items: Paper[]; total: number } | null>((resolve) => {
            release = resolve;
          }),
      ),
      reloadAllPapers: vi.fn(async () => [paper("a"), paper("b")]),
      selectedKey: "a",
      checkedKeys: new Set(["b"]),
    });
    const { result } = renderHook(() => useManualRefresh(input));

    expect(result.current.refreshing).toBe(false);

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.refresh();
    });
    expect(result.current.refreshing).toBe(true);

    await act(async () => {
      release({ items: [paper("a")], total: 1 });
      await pending;
    });

    expect(result.current.refreshing).toBe(false);
    expect(input.onSelectionChange).toHaveBeenCalledTimes(1);
    const [selected, checked] = vi.mocked(input.onSelectionChange).mock.calls[0];
    expect(selected).toBe("a");
    expect([...checked]).toEqual(["b"]);
  });

  it("resets refreshing and swallows unexpected errors", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const input = makeInput({
      onSelectionChange: vi.fn(() => {
        throw new Error("callback failed");
      }),
    });
    const { result } = renderHook(() => useManualRefresh(input));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.refreshing).toBe(false);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("keeps a stable refresh identity across input changes", () => {
    const { result, rerender } = renderHook(
      (input: ManualRefreshFlatInput) => useManualRefresh(input),
      { initialProps: makeInput() },
    );
    const first = result.current.refresh;

    rerender(makeInput());

    expect(result.current.refresh).toBe(first);
  });
});
