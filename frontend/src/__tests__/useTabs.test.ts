import { describe, it, expect, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { loadActiveTabId, loadOpenTabs, saveActiveTabId, saveOpenTabs } from "../appUtils";
import { useTabs } from "../useTabs";
import type { OpenTabInfo } from "../types";

const tab = (key: string): OpenTabInfo => ({ key, title: key.toUpperCase() });

beforeEach(() => {
  localStorage.clear();
});

describe("useTabs", () => {
  it("loads stored tabs and the saved active tab", () => {
    saveOpenTabs([tab("a"), tab("b")]);
    saveActiveTabId("b");

    const { result } = renderHook(() => useTabs(null));

    expect(result.current.openTabs).toEqual([tab("a"), tab("b")]);
    expect(result.current.activeTabId).toBe("b");
  });

  it("prefers the library tab when it was saved", () => {
    saveOpenTabs([tab("a")]);
    saveActiveTabId("library");

    const { result } = renderHook(() => useTabs("a"));

    expect(result.current.activeTabId).toBe("library");
  });

  it("falls back to the URL paper when the saved tab is gone", () => {
    saveOpenTabs([tab("a"), tab("b")]);
    saveActiveTabId("missing");

    const { result } = renderHook(() => useTabs("a"));

    expect(result.current.activeTabId).toBe("a");
  });

  it("falls back to the library when neither source matches", () => {
    saveOpenTabs([tab("a")]);
    saveActiveTabId("missing");

    const { result } = renderHook(() => useTabs("other"));

    expect(result.current.activeTabId).toBe("library");
  });

  it("persists tab and active-tab changes", () => {
    const { result } = renderHook(() => useTabs(null));

    act(() => result.current.setOpenTabs([tab("x")]));
    act(() => result.current.setActiveTabId("x"));

    expect(loadOpenTabs()).toEqual([tab("x")]);
    expect(loadActiveTabId()).toBe("x");
  });

  it("keeps the live ref in sync with the tab list", () => {
    const { result } = renderHook(() => useTabs(null));

    act(() => result.current.setOpenTabs([tab("x")]));

    expect(result.current.openTabsRef.current).toEqual([tab("x")]);
  });
});
