import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useUiStatePref } from "../uiStatePrefs";

const DEFAULT_ELECTRON_API = { apiUrl: "/api", scaleFactor: 1 };
const LS_KEY = "paper-vault:theme";

function installBridge(saved: Record<string, unknown>) {
  const loadUiState = vi.fn(async (key: string) => saved[key] ?? null);
  const saveUiState = vi.fn(async () => undefined);
  (window as any).electronAPI = {
    ...DEFAULT_ELECTRON_API,
    loadUiState,
    saveUiState,
  };
  return { loadUiState, saveUiState };
}

const PREF = {
  key: "theme",
  readLocal: (): string => localStorage.getItem(LS_KEY) ?? "system",
  writeLocal: (value: string): void => localStorage.setItem(LS_KEY, value),
  parse: (raw: unknown): string | null =>
    typeof raw === "string" ? raw : null,
};

describe("useUiStatePref", () => {
  beforeEach(() => {
    localStorage.clear();
    (window as any).electronAPI = DEFAULT_ELECTRON_API;
  });

  afterEach(() => {
    (window as any).electronAPI = DEFAULT_ELECTRON_API;
  });

  it("keeps the localStorage fallback when the shared state has no entry", async () => {
    localStorage.setItem(LS_KEY, "dark");
    const { loadUiState } = installBridge({});

    const { result } = renderHook(() => useUiStatePref<string>(PREF));

    await waitFor(() => expect(loadUiState).toHaveBeenCalledWith("theme"));
    expect(result.current[0]).toBe("dark");
  });

  it("lets the shared UI state win over localStorage and mirrors it", async () => {
    localStorage.setItem(LS_KEY, "light");
    installBridge({ theme: "dark" });

    const { result } = renderHook(() => useUiStatePref<string>(PREF));

    await waitFor(() => expect(result.current[0]).toBe("dark"));
    expect(localStorage.getItem(LS_KEY)).toBe("dark");
  });

  it("persists an explicit change to both stores", () => {
    const { saveUiState } = installBridge({});

    const { result } = renderHook(() => useUiStatePref<string>(PREF));

    act(() => result.current[1]("dark"));

    expect(result.current[0]).toBe("dark");
    expect(localStorage.getItem(LS_KEY)).toBe("dark");
    expect(saveUiState).toHaveBeenCalledWith("theme", "dark");
  });

  it("supports functional updates", () => {
    const { saveUiState } = installBridge({});
    const counter = {
      key: "page-size",
      readLocal: (): number => 0,
      writeLocal: (): void => {},
      parse: (raw: unknown): number | null => (typeof raw === "number" ? raw : null),
    };

    const { result } = renderHook(() => useUiStatePref<number>(counter));

    act(() => result.current[1]((prev) => prev + 25));

    expect(result.current[0]).toBe(25);
    expect(saveUiState).toHaveBeenCalledWith("page-size", 25);
  });
});
