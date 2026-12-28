import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useAgentPanelPrefs } from "../useAgentPanelPrefs";

const DEFAULT_ELECTRON_API = { apiUrl: "/api", scaleFactor: 1 };

describe("useAgentPanelPrefs", () => {
  beforeEach(() => {
    localStorage.clear();
    (window as any).electronAPI = DEFAULT_ELECTRON_API;
  });

  afterEach(() => {
    (window as any).electronAPI = DEFAULT_ELECTRON_API;
  });

  it("uses defaults when nothing is stored", () => {
    const { result } = renderHook(() => useAgentPanelPrefs());

    expect(result.current.agentOpen).toBe(false);
    expect(result.current.agentWidth).toBe(440);
    expect(result.current.agentHeight).toBe(340);
    expect(result.current.agentExpanded).toBe(false);
    expect(result.current.agentDock).toBe("right");
  });

  it("reads the localStorage fallback", () => {
    localStorage.setItem("paper-vault:agentOpen", "true");
    localStorage.setItem("paper-vault:agentWidth", "520");
    localStorage.setItem("paper-vault:agentDock", "bottom");

    const { result } = renderHook(() => useAgentPanelPrefs());

    expect(result.current.agentOpen).toBe(true);
    expect(result.current.agentWidth).toBe(520);
    expect(result.current.agentDock).toBe("bottom");
  });

  it("restores the shared values from Electron UI state", async () => {
    const saved: Record<string, unknown> = {
      "agent-open": true,
      "agent-width": 600,
      "agent-height": 420,
      "agent-expanded": true,
      "agent-dock": "bottom",
    };
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async (key: string) => saved[key] ?? null),
      saveUiState: vi.fn(async () => undefined),
    };

    const { result } = renderHook(() => useAgentPanelPrefs());

    await waitFor(() => expect(result.current.agentOpen).toBe(true));
    expect(result.current.agentWidth).toBe(600);
    expect(result.current.agentHeight).toBe(420);
    expect(result.current.agentExpanded).toBe(true);
    expect(result.current.agentDock).toBe("bottom");
  });

  it("persists changes to localStorage and Electron UI state", () => {
    const saveUiState = vi.fn(async () => undefined);
    (window as any).electronAPI = {
      ...DEFAULT_ELECTRON_API,
      loadUiState: vi.fn(async () => null),
      saveUiState,
    };

    const { result } = renderHook(() => useAgentPanelPrefs());

    act(() => {
      result.current.setAgentOpen(true);
      result.current.setAgentWidth(500);
      result.current.setAgentDock("bottom");
    });

    expect(localStorage.getItem("paper-vault:agentOpen")).toBe("true");
    expect(localStorage.getItem("paper-vault:agentWidth")).toBe("500");
    expect(saveUiState).toHaveBeenCalledWith("agent-open", true);
    expect(saveUiState).toHaveBeenCalledWith("agent-width", 500);
    expect(saveUiState).toHaveBeenCalledWith("agent-dock", "bottom");
  });
});
