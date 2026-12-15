import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { loadActiveTabId, loadOpenTabs, saveActiveTabId, saveOpenTabs } from "../appUtils";
import { useTabs } from "../useTabs";
import type { OpenTabInfo } from "../types";

const tab = (key: string): OpenTabInfo => ({ key, title: key.toUpperCase() });

function setElectronApi(loadUiState: (key: string) => Promise<unknown>) {
  const saveUiState = vi.fn();
  // test-setup.ts defines electronAPI as writable but not configurable, so
  // assign a new object instead of redefining the property.
  (window as any).electronAPI = {
    apiUrl: "/api",
    scaleFactor: 1,
    loadUiState,
    saveUiState,
  };
  return saveUiState;
}

beforeEach(() => {
  localStorage.clear();
  (window as any).electronAPI = { apiUrl: "/api", scaleFactor: 1 };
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

  it("restores tabs and the active tab from Electron UI state", async () => {
    saveOpenTabs([tab("old")]);
    saveActiveTabId("old");
    const savedTabs = [tab("a"), tab("b")];
    const saved: Record<string, unknown> = {
      "open-tabs": savedTabs,
      "active-tab-id": "b",
    };
    setElectronApi(async (key) => saved[key] ?? null);

    const { result } = renderHook(() => useTabs(null));

    await waitFor(() => {
      expect(result.current.openTabs).toEqual(savedTabs);
      expect(result.current.activeTabId).toBe("b");
    });
    expect(loadOpenTabs()).toEqual(savedTabs);
    expect(loadActiveTabId()).toBe("b");
  });

  it("reports restored after Electron UI state resolves", async () => {
    let resolveOpen!: (value: unknown) => void;
    let resolveActive!: (value: unknown) => void;
    const openPromise = new Promise((resolve) => {
      resolveOpen = resolve;
    });
    const activePromise = new Promise((resolve) => {
      resolveActive = resolve;
    });
    setElectronApi((key) =>
      key === "open-tabs" ? openPromise : activePromise,
    );

    const { result } = renderHook(() => useTabs(null));

    expect(result.current.restored).toBe(false);

    await act(async () => {
      resolveOpen([tab("saved")]);
      resolveActive("saved");
    });

    await waitFor(() => {
      expect(result.current.restored).toBe(true);
    });
  });

  it("does not save the initial state before Electron restore resolves", async () => {
    saveOpenTabs([tab("local")]);
    saveActiveTabId("local");
    let resolveOpen!: (value: unknown) => void;
    let resolveActive!: (value: unknown) => void;
    const openPromise = new Promise((resolve) => {
      resolveOpen = resolve;
    });
    const activePromise = new Promise((resolve) => {
      resolveActive = resolve;
    });
    const saveUiState = setElectronApi((key) =>
      key === "open-tabs" ? openPromise : activePromise,
    );

    const { result } = renderHook(() => useTabs(null));

    expect(saveUiState).not.toHaveBeenCalled();
    expect(loadOpenTabs()).toEqual([tab("local")]);

    await act(async () => {
      resolveOpen([tab("saved")]);
      resolveActive("saved");
    });

    await waitFor(() => {
      expect(result.current.openTabs).toEqual([tab("saved")]);
      expect(result.current.activeTabId).toBe("saved");
    });
    expect(saveUiState).toHaveBeenCalledWith("open-tabs", [tab("saved")]);
    expect(saveUiState).toHaveBeenCalledWith("active-tab-id", "saved");
  });

  it("migrates localStorage tabs to Electron when no UI state exists", async () => {
    const tabs = [tab("a"), tab("b")];
    saveOpenTabs(tabs);
    saveActiveTabId("b");
    const saveUiState = setElectronApi(async () => null);

    const { result } = renderHook(() => useTabs(null));

    await waitFor(() => {
      expect(saveUiState).toHaveBeenCalledWith("open-tabs", tabs);
      expect(saveUiState).toHaveBeenCalledWith("active-tab-id", "b");
    });
    expect(result.current.openTabs).toEqual(tabs);
    expect(result.current.activeTabId).toBe("b");
  });

  it("persists tab and active-tab changes to Electron and localStorage", async () => {
    const savedTabs = [tab("a")];
    const saved: Record<string, unknown> = {
      "open-tabs": savedTabs,
      "active-tab-id": "a",
    };
    const saveUiState = setElectronApi(async (key) => saved[key] ?? null);

    const { result } = renderHook(() => useTabs(null));
    await waitFor(() => expect(result.current.openTabs).toEqual(savedTabs));
    saveUiState.mockClear();

    act(() => result.current.setOpenTabs([tab("x")]));
    act(() => result.current.setActiveTabId("x"));

    expect(loadOpenTabs()).toEqual([tab("x")]);
    expect(loadActiveTabId()).toBe("x");
    expect(saveUiState).toHaveBeenCalledWith("open-tabs", [tab("x")]);
    expect(saveUiState).toHaveBeenCalledWith("active-tab-id", "x");
  });

  it("falls back to localStorage when electronAPI is unavailable", async () => {
    const tabs = [tab("a"), tab("b")];
    saveOpenTabs(tabs);
    saveActiveTabId("b");
    const { result } = renderHook(() => useTabs(null));

    await waitFor(() => {
      expect(result.current.openTabs).toEqual(tabs);
      expect(result.current.activeTabId).toBe("b");
    });

    act(() => result.current.setOpenTabs([tab("x")]));
    act(() => result.current.setActiveTabId("x"));

    expect(loadOpenTabs()).toEqual([tab("x")]);
    expect(loadActiveTabId()).toBe("x");
  });

  it("ignores malformed Electron tab state and keeps localStorage", async () => {
    const tabs = [tab("local")];
    saveOpenTabs(tabs);
    saveActiveTabId("local");
    const saveUiState = setElectronApi(async (key) =>
      key === "open-tabs" ? "not-an-array" : 42,
    );

    const { result } = renderHook(() => useTabs(null));

    await waitFor(() => {
      expect(saveUiState).toHaveBeenCalledWith("open-tabs", tabs);
      expect(saveUiState).toHaveBeenCalledWith("active-tab-id", "local");
    });
    expect(result.current.openTabs).toEqual(tabs);
    expect(result.current.activeTabId).toBe("local");
    expect(loadOpenTabs()).toEqual(tabs);
    expect(loadActiveTabId()).toBe("local");
  });

  it("treats an empty saved tab array as authoritative over localStorage", async () => {
    saveOpenTabs([tab("local")]);
    saveActiveTabId("local");
    const saved: Record<string, unknown> = {
      "open-tabs": [],
      "active-tab-id": "library",
    };
    setElectronApi(async (key) => saved[key] ?? null);

    const { result } = renderHook(() => useTabs(null));

    await waitFor(() => {
      expect(result.current.openTabs).toEqual([]);
      expect(result.current.activeTabId).toBe("library");
      expect(loadOpenTabs()).toEqual([]);
      expect(loadActiveTabId()).toBe("library");
    });
  });
});
