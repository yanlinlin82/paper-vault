import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useTheme } from "../useTheme";

let mediaListener: ((event: MediaQueryListEvent) => void) | null = null;
let removeListener: ReturnType<typeof vi.fn>;

function installMatchMedia(prefersDark: boolean) {
  removeListener = vi.fn();
  const mql = {
    matches: prefersDark,
    addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
      mediaListener = cb;
    },
    removeEventListener: removeListener,
  };
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockReturnValue(mql),
  });
}

beforeEach(() => {
  localStorage.clear();
  mediaListener = null;
  document.documentElement.removeAttribute("data-theme");
  installMatchMedia(false);
});

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
});

describe("useTheme", () => {
  it("loads the stored theme and applies it", () => {
    localStorage.setItem("paper-vault:theme", "dark");

    const { result } = renderHook(() => useTheme());

    expect(result.current[0]).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("defaults to system and applies the media preference", () => {
    installMatchMedia(true);

    const { result } = renderHook(() => useTheme());

    expect(result.current[0]).toBe("system");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("applies and persists a theme change", () => {
    const { result } = renderHook(() => useTheme());

    act(() => result.current[1]("light"));

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(localStorage.getItem("paper-vault:theme")).toBe("light");
  });

  it("follows system changes while the theme is system", () => {
    renderHook(() => useTheme());

    act(() => mediaListener?.({ matches: true } as MediaQueryListEvent));

    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("ignores system changes when a fixed theme is selected", () => {
    const { result } = renderHook(() => useTheme());
    act(() => result.current[1]("light"));

    act(() => mediaListener?.({ matches: true } as MediaQueryListEvent));

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });

  it("removes the media listener on unmount", () => {
    const { unmount } = renderHook(() => useTheme());

    unmount();

    expect(removeListener).toHaveBeenCalled();
  });
});
