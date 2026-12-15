import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  NARROW_PAPER_LAYOUT_QUERY,
  useNarrowPaperLayout,
} from "./useNarrowPaperLayout";

const originalMatchMedia = window.matchMedia;

function installMatchMedia(initialMatches: boolean) {
  let currentMatches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const removeEventListener = vi.fn(
    (type: string, listener: (event: MediaQueryListEvent) => void) => {
      if (type === "change") listeners.delete(listener);
    },
  );
  const mediaQuery = {
    get matches() {
      return currentMatches;
    },
    get media() {
      return NARROW_PAPER_LAYOUT_QUERY;
    },
    onchange: null,
    addEventListener: vi.fn(
      (type: string, listener: (event: MediaQueryListEvent) => void) => {
        if (type === "change") listeners.add(listener);
      },
    ),
    removeEventListener,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  } as unknown as MediaQueryList;
  const matchMedia = vi.fn(() => mediaQuery);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: matchMedia,
  });

  return {
    matchMedia,
    removeEventListener,
    change(matches: boolean) {
      currentMatches = matches;
      const event = { matches, media: NARROW_PAPER_LAYOUT_QUERY } as
        MediaQueryListEvent;
      for (const listener of [...listeners]) listener(event);
    },
  };
}

afterEach(() => {
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
});

describe("useNarrowPaperLayout", () => {
  it("falls back to false when matchMedia is unavailable", () => {
    Reflect.deleteProperty(window, "matchMedia");

    const { result } = renderHook(() => useNarrowPaperLayout());

    expect(result.current).toBe(false);
  });

  it("returns the initial match for the narrow media query", () => {
    const narrow = installMatchMedia(true);
    const narrowHook = renderHook(() => useNarrowPaperLayout());
    expect(narrowHook.result.current).toBe(true);
    expect(narrow.matchMedia).toHaveBeenCalledWith(NARROW_PAPER_LAYOUT_QUERY);
    narrowHook.unmount();

    installMatchMedia(false);
    const wideHook = renderHook(() => useNarrowPaperLayout());
    expect(wideHook.result.current).toBe(false);
  });

  it("updates when the media query match changes", () => {
    const media = installMatchMedia(false);
    const { result } = renderHook(() => useNarrowPaperLayout());
    expect(result.current).toBe(false);

    act(() => media.change(true));
    expect(result.current).toBe(true);

    act(() => media.change(false));
    expect(result.current).toBe(false);
  });

  it("removes the change listener on unmount", () => {
    const media = installMatchMedia(true);
    const { unmount } = renderHook(() => useNarrowPaperLayout());

    unmount();

    expect(media.removeEventListener).toHaveBeenCalledWith(
      "change",
      expect.any(Function),
    );
  });
});
