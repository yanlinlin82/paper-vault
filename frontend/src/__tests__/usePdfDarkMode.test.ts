import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  PDF_DARK_MODE_UI_STATE_KEY,
  usePdfDarkMode,
} from "../usePdfDarkMode";

const LS_KEY = "paper-vault:pdfDarkMode";

describe("usePdfDarkMode", () => {
  beforeEach(() => {
    localStorage.clear();
    // test-setup.ts defines electronAPI as writable but not configurable.
    (window as any).electronAPI = { apiUrl: "/api", scaleFactor: 1 };
  });

  afterEach(() => {
    (window as any).electronAPI = { apiUrl: "/api", scaleFactor: 1 };
  });

  it("defaults to light", () => {
    const { result } = renderHook(() => usePdfDarkMode());

    expect(result.current[0]).toBe(false);
  });

  it("reads the localStorage fallback", () => {
    localStorage.setItem(LS_KEY, "true");

    const { result } = renderHook(() => usePdfDarkMode());

    expect(result.current[0]).toBe(true);
  });

  it("restores the Electron UI state over localStorage", async () => {
    const loadUiState = vi.fn().mockResolvedValue(true);
    (window as any).electronAPI = { loadUiState, saveUiState: vi.fn() };

    const { result } = renderHook(() => usePdfDarkMode());

    await waitFor(() => expect(result.current[0]).toBe(true));
    expect(loadUiState).toHaveBeenCalledWith(PDF_DARK_MODE_UI_STATE_KEY);
    expect(localStorage.getItem(LS_KEY)).toBe("true");
  });

  it("keeps the localStorage value when the UI state has no entry", async () => {
    localStorage.setItem(LS_KEY, "true");
    (window as any).electronAPI = {
      loadUiState: vi.fn().mockResolvedValue(null),
      saveUiState: vi.fn(),
    };

    const { result } = renderHook(() => usePdfDarkMode());

    await waitFor(() =>
      expect(
        (window as any).electronAPI.loadUiState,
      ).toHaveBeenCalledWith(PDF_DARK_MODE_UI_STATE_KEY),
    );
    expect(result.current[0]).toBe(true);
  });

  it("persists a change to localStorage and Electron UI state", async () => {
    const saveUiState = vi.fn().mockResolvedValue(undefined);
    (window as any).electronAPI = {
      loadUiState: vi.fn().mockResolvedValue(null),
      saveUiState,
    };

    const { result } = renderHook(() => usePdfDarkMode());

    act(() => result.current[1](true));

    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem(LS_KEY)).toBe("true");
    expect(saveUiState).toHaveBeenCalledWith(
      PDF_DARK_MODE_UI_STATE_KEY,
      true,
    );
  });
});
