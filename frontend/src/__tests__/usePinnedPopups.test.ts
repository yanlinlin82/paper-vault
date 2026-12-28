import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, fireEvent, renderHook, waitFor } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { usePinnedPopups } from "../usePinnedPopups";
import type { PinnedPopupData } from "../usePinnedPopups";

const DEFAULT_ELECTRON_API = { apiUrl: "/api", scaleFactor: 1 };

const KEY = "pdf-pinned:paper:file.pdf";

const PIN: PinnedPopupData = {
  id: "ann_1",
  pageNumber: 1,
  selectedText: "hello",
  translatedText: "你好",
  x: 10,
  y: 20,
  tab: "translation",
};

const OTHER: PinnedPopupData = { ...PIN, id: "ann_2", selectedText: "other" };

function stored(): PinnedPopupData[] | null {
  const raw = localStorage.getItem(KEY);
  return raw === null ? null : (JSON.parse(raw) as PinnedPopupData[]);
}

function mousedown(clientX: number, clientY: number): ReactMouseEvent {
  return {
    preventDefault: vi.fn(),
    clientX,
    clientY,
  } as unknown as ReactMouseEvent;
}

beforeEach(() => {
  localStorage.clear();
  (window as any).electronAPI = DEFAULT_ELECTRON_API;
});

afterEach(() => {
  (window as any).electronAPI = DEFAULT_ELECTRON_API;
});

describe("usePinnedPopups", () => {
  it("starts empty when nothing is stored", () => {
    const { result } = renderHook(() => usePinnedPopups(KEY));

    expect(result.current.pinnedPopups).toEqual([]);
  });

  it("restores stored pins without rewriting them", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN]));

    const { result } = renderHook(() => usePinnedPopups(KEY));

    expect(result.current.pinnedPopups).toEqual([PIN]);
  });

  it("drops stored entries that are not objects", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN, 7, "x", null]));

    const { result } = renderHook(() => usePinnedPopups(KEY));

    expect(result.current.pinnedPopups).toEqual([PIN]);
  });

  it("replaces the list when the key changes", () => {
    localStorage.setItem("k1", JSON.stringify([PIN]));
    localStorage.setItem("k2", JSON.stringify([OTHER]));

    const { result, rerender } = renderHook(({ k }) => usePinnedPopups(k), {
      initialProps: { k: "k1" },
    });
    expect(result.current.pinnedPopups).toEqual([PIN]);

    rerender({ k: "k2" });

    expect(result.current.pinnedPopups).toEqual([OTHER]);
  });

  it("appends a pin and persists it", () => {
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => result.current.add(PIN));

    expect(result.current.pinnedPopups).toEqual([PIN]);
    expect(stored()).toEqual([PIN]);
  });

  it("restores shared pins from Electron UI state", async () => {
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async (key: string) =>
        key === KEY ? [OTHER] : null,
      ),
      saveUiState: vi.fn(async () => undefined),
    };

    const { result } = renderHook(() => usePinnedPopups(KEY));

    await waitFor(() => expect(result.current.pinnedPopups).toEqual([OTHER]));
    expect(stored()).toEqual([OTHER]);
  });

  it("persists changes to Electron UI state", () => {
    const saveUiState = vi.fn(async () => undefined);
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async () => null),
      saveUiState,
    };
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => result.current.add(PIN));

    expect(saveUiState).toHaveBeenCalledWith(KEY, [PIN]);
  });

  it("removes a pin and persists the removal", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN, OTHER]));
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => result.current.remove(PIN.id));

    expect(result.current.pinnedPopups).toEqual([OTHER]);
    expect(stored()).toEqual([OTHER]);
  });

  it("switches a single pin's tab and persists it", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN, OTHER]));
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => result.current.setTab(PIN.id, "original"));

    expect(result.current.pinnedPopups[0].tab).toBe("original");
    expect(result.current.pinnedPopups[1].tab).toBe("translation");
    expect(stored()?.[0].tab).toBe("original");
  });

  it("moves a pin while dragging and persists only on release", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN]));
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => result.current.startDrag(PIN.id)(mousedown(100, 200)));
    act(() => {
      fireEvent.mouseMove(document, { clientX: 140, clientY: 260 });
    });

    expect(result.current.pinnedPopups[0]).toMatchObject({ x: 140, y: 260 });
    expect(stored()).toEqual([PIN]);

    act(() => {
      fireEvent.mouseUp(document);
    });

    expect(stored()?.[0]).toMatchObject({ x: 140, y: 260 });
  });

  it("ignores mouse moves when nothing is being dragged", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN]));
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => {
      fireEvent.mouseMove(document, { clientX: 500, clientY: 500 });
      fireEvent.mouseUp(document);
    });

    expect(result.current.pinnedPopups).toEqual([PIN]);
    expect(stored()).toEqual([PIN]);
  });

  it("only moves the dragged pin", () => {
    localStorage.setItem(KEY, JSON.stringify([PIN, OTHER]));
    const { result } = renderHook(() => usePinnedPopups(KEY));

    act(() => result.current.startDrag(OTHER.id)(mousedown(0, 0)));
    act(() => {
      fireEvent.mouseMove(document, { clientX: 5, clientY: 7 });
    });

    expect(result.current.pinnedPopups[0]).toMatchObject({ x: 10, y: 20 });
    expect(result.current.pinnedPopups[1]).toMatchObject({ x: 5, y: 7 });
  });
});
