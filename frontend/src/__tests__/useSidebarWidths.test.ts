import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  clampPaperSidebarWidth,
  useSidebarWidths,
} from "../useSidebarWidths";

const DEFAULT_ELECTRON_API = { apiUrl: "/api", scaleFactor: 1 };

const originalInnerWidth = window.innerWidth;

beforeEach(() => {
  localStorage.clear();
  (window as any).electronAPI = DEFAULT_ELECTRON_API;
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: originalInnerWidth,
  });
});

afterEach(() => {
  (window as any).electronAPI = DEFAULT_ELECTRON_API;
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: originalInnerWidth,
  });
});

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    writable: true,
    configurable: true,
    value: width,
  });
}

describe("clampPaperSidebarWidth", () => {
  it("clamps widths to the 300px minimum and half the viewport maximum", () => {
    expect(clampPaperSidebarWidth(100, 1200)).toBe(300);
    expect(clampPaperSidebarWidth(450, 1200)).toBe(450);
    expect(clampPaperSidebarWidth(900, 1200)).toBe(600);
  });
});

describe("useSidebarWidths", () => {
  it("uses the defaults when nothing is stored", () => {
    const { result } = renderHook(() => useSidebarWidths());

    expect(result.current.sidebarWidth).toBe(220);
    expect(result.current.paperSidebarWidth).toBe(380);
    expect(result.current.paperSidebarOpen).toBe(true);
    expect(result.current.lastPaperSidebarWidth.current).toBe(380);
  });

  it("loads stored widths", () => {
    localStorage.setItem("paper-vault:sidebarWidth", "300");
    localStorage.setItem("paper-vault:paperSidebarWidth", "500");
    localStorage.setItem("paper-vault:lastPaperSidebarWidth", "450");

    const { result } = renderHook(() => useSidebarWidths());

    expect(result.current.sidebarWidth).toBe(300);
    expect(result.current.paperSidebarWidth).toBe(500);
    expect(result.current.lastPaperSidebarWidth.current).toBe(450);
  });

  it("loads the stored open state", () => {
    localStorage.setItem("paper-vault:paperSidebarOpen", "false");

    const { result } = renderHook(() => useSidebarWidths());

    expect(result.current.paperSidebarOpen).toBe(false);
  });

  it("falls back for non-numeric stored values", () => {
    localStorage.setItem("paper-vault:sidebarWidth", "wide");

    const { result } = renderHook(() => useSidebarWidths());

    expect(result.current.sidebarWidth).toBe(220);
  });

  it("persists sidebar width changes", () => {
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.setSidebarWidth(260));

    expect(localStorage.getItem("paper-vault:sidebarWidth")).toBe("260");
  });

  it("persists paper sidebar width changes", () => {
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.setPaperSidebarWidth(0));

    expect(localStorage.getItem("paper-vault:paperSidebarWidth")).toBe("0");
  });

  it("remembers the paper sidebar width before collapsing", () => {
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.rememberPaperSidebarWidth(420));

    expect(result.current.lastPaperSidebarWidth.current).toBe(420);
    expect(localStorage.getItem("paper-vault:lastPaperSidebarWidth")).toBe(
      "420",
    );
  });

  it("closing remembers the width without zeroing it and persists open state", () => {
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.setPaperSidebarWidth(460));
    act(() => result.current.closePaperSidebar());

    expect(result.current.paperSidebarOpen).toBe(false);
    expect(result.current.paperSidebarWidth).toBe(460);
    expect(result.current.lastPaperSidebarWidth.current).toBe(460);
    expect(localStorage.getItem("paper-vault:paperSidebarWidth")).toBe("460");
    expect(localStorage.getItem("paper-vault:lastPaperSidebarWidth")).toBe(
      "460",
    );
    expect(localStorage.getItem("paper-vault:paperSidebarOpen")).toBe("false");
  });

  it("restores previous width after closing and reopening", () => {
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.setPaperSidebarWidth(460));
    act(() => result.current.closePaperSidebar());
    act(() => result.current.openPaperSidebar());

    expect(result.current.paperSidebarOpen).toBe(true);
    expect(result.current.paperSidebarWidth).toBe(460);
    expect(localStorage.getItem("paper-vault:paperSidebarOpen")).toBe("true");
  });

  it("clamps the restored width to the viewport when reopening", () => {
    setViewportWidth(1200);
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.setPaperSidebarWidth(700));
    act(() => result.current.closePaperSidebar());
    act(() => result.current.openPaperSidebar());

    expect(result.current.paperSidebarWidth).toBe(600);

    act(() => result.current.setPaperSidebarWidth(120));
    act(() => result.current.closePaperSidebar());
    act(() => result.current.openPaperSidebar());

    expect(result.current.paperSidebarWidth).toBe(300);
  });

  it("toggles the paper sidebar open state and preserves the width", () => {
    const { result } = renderHook(() => useSidebarWidths());

    act(() => result.current.setPaperSidebarWidth(420));
    act(() => result.current.togglePaperSidebar());
    expect(result.current.paperSidebarOpen).toBe(false);
    expect(result.current.paperSidebarWidth).toBe(420);

    act(() => result.current.togglePaperSidebar());
    expect(result.current.paperSidebarOpen).toBe(true);
    expect(result.current.paperSidebarWidth).toBe(420);
  });

  it("persists the closed state across reloads and restores width on open", () => {
    const first = renderHook(() => useSidebarWidths());
    act(() => first.result.current.setPaperSidebarWidth(440));
    act(() => first.result.current.closePaperSidebar());
    first.unmount();

    const second = renderHook(() => useSidebarWidths());
    expect(second.result.current.paperSidebarOpen).toBe(false);
    expect(second.result.current.paperSidebarWidth).toBe(440);

    act(() => second.result.current.openPaperSidebar());
    expect(second.result.current.paperSidebarOpen).toBe(true);
    expect(second.result.current.paperSidebarWidth).toBe(440);
  });

  it("migrates a legacy stored width of zero to the closed state", () => {
    setViewportWidth(1200);
    localStorage.setItem("paper-vault:paperSidebarWidth", "0");
    localStorage.setItem("paper-vault:lastPaperSidebarWidth", "450");

    const { result } = renderHook(() => useSidebarWidths());

    expect(result.current.paperSidebarOpen).toBe(false);
    expect(result.current.paperSidebarWidth).toBe(450);
    expect(result.current.lastPaperSidebarWidth.current).toBe(450);
    expect(localStorage.getItem("paper-vault:paperSidebarOpen")).toBe("false");
  });

  it("migrates legacy zero width with a default restored width and clamps it", () => {
    setViewportWidth(1200);
    localStorage.setItem("paper-vault:paperSidebarWidth", "0");

    const withoutLast = renderHook(() => useSidebarWidths());
    expect(withoutLast.result.current.paperSidebarOpen).toBe(false);
    expect(withoutLast.result.current.paperSidebarWidth).toBe(380);
    withoutLast.unmount();

    localStorage.clear();
    localStorage.setItem("paper-vault:paperSidebarWidth", "0");
    localStorage.setItem("paper-vault:lastPaperSidebarWidth", "900");

    const clampedLast = renderHook(() => useSidebarWidths());
    expect(clampedLast.result.current.paperSidebarOpen).toBe(false);
    expect(clampedLast.result.current.paperSidebarWidth).toBe(600);
  });

  it("restores sidebar widths from Electron UI state and persists changes", async () => {
    setViewportWidth(1200);
    const saved: Record<string, unknown> = {
      "sidebar-width": 300,
      "paper-sidebar-width": 460,
      "paper-sidebar-open": false,
      "last-paper-sidebar-width": 420,
    };
    const saveUiState = vi.fn(async () => undefined);
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async (key: string) => saved[key] ?? null),
      saveUiState,
    };

    const { result } = renderHook(() => useSidebarWidths());

    await waitFor(() => expect(result.current.sidebarWidth).toBe(300));
    expect(result.current.paperSidebarWidth).toBe(460);
    expect(result.current.paperSidebarOpen).toBe(false);
    expect(result.current.lastPaperSidebarWidth.current).toBe(420);

    act(() => result.current.setSidebarWidth(260));

    expect(saveUiState).toHaveBeenCalledWith("sidebar-width", 260);
    expect(localStorage.getItem("paper-vault:sidebarWidth")).toBe("260");
  });
});
