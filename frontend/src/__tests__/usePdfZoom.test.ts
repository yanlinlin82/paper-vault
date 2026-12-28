import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { usePdfZoom } from "../usePdfZoom";

const DEFAULT_ELECTRON_API = { apiUrl: "/api", scaleFactor: 1 };

const KEY_A = "pdf-zoom:k1:a.pdf";
const KEY_B = "pdf-zoom:k2:b.pdf";

beforeEach(() => {
  localStorage.clear();
  (window as any).electronAPI = DEFAULT_ELECTRON_API;
});

afterEach(() => {
  (window as any).electronAPI = DEFAULT_ELECTRON_API;
});

describe("usePdfZoom", () => {
  it("restores the saved zoom on mount", () => {
    localStorage.setItem(KEY_A, "1.75");

    const { result } = renderHook(() => usePdfZoom(KEY_A));

    expect(result.current[0]).toBe(1.75);
  });

  it("resets to 1.0 when nothing is saved", () => {
    const { result } = renderHook(() => usePdfZoom(KEY_A));

    expect(result.current[0]).toBe(1.0);
  });

  it("restores the other key's zoom without leaking the previous value", () => {
    localStorage.setItem(KEY_A, "1.75");
    localStorage.setItem(KEY_B, "2.5");

    const { result, rerender } = renderHook(({ zoomKey }) => usePdfZoom(zoomKey), {
      initialProps: { zoomKey: KEY_A },
    });
    expect(result.current[0]).toBe(1.75);

    rerender({ zoomKey: KEY_B });

    expect(result.current[0]).toBe(2.5);
    expect(localStorage.getItem(KEY_B)).toBe("2.5");
    expect(localStorage.getItem(KEY_A)).toBe("1.75");
  });

  it("resets to 1.0 for an unsaved key without leaking the previous value", () => {
    localStorage.setItem(KEY_B, "2.5");

    const { result, rerender } = renderHook(({ zoomKey }) => usePdfZoom(zoomKey), {
      initialProps: { zoomKey: KEY_B },
    });
    expect(result.current[0]).toBe(2.5);

    rerender({ zoomKey: KEY_A });

    expect(result.current[0]).toBe(1.0);
    expect(localStorage.getItem(KEY_A)).not.toBe("2.5");
  });

  it("setZoom updates the zoom and persists it under the current key", () => {
    const { result } = renderHook(() => usePdfZoom(KEY_A));

    act(() => result.current[1](1.4));

    expect(result.current[0]).toBe(1.4);
    expect(localStorage.getItem(KEY_A)).toBe("1.4");
  });

  it("restores the shared zoom from Electron UI state", async () => {
    localStorage.setItem(KEY_A, "1.2");
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async (key: string) => (key === KEY_A ? 1.9 : null)),
      saveUiState: vi.fn(async () => undefined),
    };

    const { result } = renderHook(() => usePdfZoom(KEY_A));

    await waitFor(() => expect(result.current[0]).toBe(1.9));
    expect(localStorage.getItem(KEY_A)).toBe("1.9");
  });

  it("persists zoom changes to Electron UI state", () => {
    const saveUiState = vi.fn(async () => undefined);
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async () => null),
      saveUiState,
    };

    const { result } = renderHook(() => usePdfZoom(KEY_A));

    act(() => result.current[1](1.4));

    expect(saveUiState).toHaveBeenCalledWith(KEY_A, 1.4);
  });
});
