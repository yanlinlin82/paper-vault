import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { usePreviewPanelPrefs } from "../usePreviewPanelPrefs";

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

describe("usePreviewPanelPrefs", () => {
  it("reads valid stored values", () => {
    localStorage.setItem("preview-panel-pos", "bottom");
    localStorage.setItem("preview-panel-size", "42");
    localStorage.setItem("preview-visible", "true");

    const { result } = renderHook(() => usePreviewPanelPrefs());

    expect(result.current.pos).toBe("bottom");
    expect(result.current.size).toBe(42);
    expect(result.current.visible).toBe(true);
  });

  it("falls back when stored values are invalid", () => {
    localStorage.setItem("preview-panel-pos", "sideways");
    localStorage.setItem("preview-panel-size", "999");
    localStorage.setItem("preview-visible", "yes");

    const { result } = renderHook(() => usePreviewPanelPrefs());

    expect(result.current.pos).toBe("right");
    expect(result.current.size).toBe(50);
    expect(result.current.visible).toBe(false);
  });

  it("persists position changes to localStorage and Electron", () => {
    const saveUiState = setElectronApi(async () => null);
    const { result } = renderHook(() => usePreviewPanelPrefs());

    act(() => result.current.setPos("bottom"));

    expect(result.current.pos).toBe("bottom");
    expect(localStorage.getItem("preview-panel-pos")).toBe("bottom");
    expect(saveUiState).toHaveBeenCalledWith("preview-panel-pos", "bottom");
  });

  it("persists size and visibility changes", async () => {
    const saveUiState = setElectronApi(async () => null);
    const { result } = renderHook(() => usePreviewPanelPrefs());

    act(() => {
      result.current.setSize(65);
      result.current.setVisible(true);
    });

    await waitFor(() => {
      expect(localStorage.getItem("preview-panel-size")).toBe("65");
      expect(localStorage.getItem("preview-visible")).toBe("true");
    });
    expect(saveUiState).toHaveBeenCalledWith("preview-panel-size", 65);
    expect(saveUiState).toHaveBeenCalledWith("preview-visible", true);
  });

  it("swallows rejected load/save IPC calls and keeps working", async () => {
    const onUnhandled = vi.fn();
    process.on("unhandledRejection", onUnhandled);
    const loadUiState = vi.fn(async () => {
      throw new Error("ipc load failed");
    });
    const saveUiState = vi.fn(async () => {
      throw new Error("ipc save failed");
    });
    (window as any).electronAPI = {
      apiUrl: "/api",
      scaleFactor: 1,
      loadUiState,
      saveUiState,
    };

    try {
      const { result } = renderHook(() => usePreviewPanelPrefs());
      await waitFor(() => {
        expect(loadUiState).toHaveBeenCalledTimes(3);
      });

      act(() => result.current.setPos("bottom"));
      act(() => {
        result.current.setSize(60);
        result.current.setVisible(true);
      });
      await waitFor(() => {
        expect(saveUiState).toHaveBeenCalledWith("preview-panel-pos", "bottom");
        expect(saveUiState).toHaveBeenCalledWith("preview-panel-size", 60);
        expect(saveUiState).toHaveBeenCalledWith("preview-visible", true);
      });

      // Let the rejected promises settle before asserting.
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(onUnhandled).not.toHaveBeenCalled();
      expect(result.current.pos).toBe("bottom");
      expect(result.current.size).toBe(60);
      expect(result.current.visible).toBe(true);
      expect(localStorage.getItem("preview-panel-size")).toBe("60");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("restores Electron UI state over the stored values", async () => {
    const saved: Record<string, unknown> = {
      "preview-panel-pos": "bottom",
      "preview-panel-size": 30,
      "preview-visible": true,
    };
    setElectronApi(async (key) => saved[key] ?? null);

    const { result } = renderHook(() => usePreviewPanelPrefs());

    await waitFor(() => {
      expect(result.current.pos).toBe("bottom");
      expect(result.current.size).toBe(30);
      expect(result.current.visible).toBe(true);
    });
    expect(localStorage.getItem("preview-panel-size")).toBe("30");
  });
});
