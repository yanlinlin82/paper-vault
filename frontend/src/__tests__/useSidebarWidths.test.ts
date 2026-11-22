import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useSidebarWidths } from "../useSidebarWidths";

beforeEach(() => {
  localStorage.clear();
});

describe("useSidebarWidths", () => {
  it("uses the defaults when nothing is stored", () => {
    const { result } = renderHook(() => useSidebarWidths());

    expect(result.current.sidebarWidth).toBe(220);
    expect(result.current.paperSidebarWidth).toBe(380);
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
});
