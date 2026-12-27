import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { usePdfZoom } from "../usePdfZoom";

const KEY_A = "pdf-zoom:k1:a.pdf";
const KEY_B = "pdf-zoom:k2:b.pdf";

beforeEach(() => {
  localStorage.clear();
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
});
