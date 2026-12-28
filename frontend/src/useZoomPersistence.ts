import { useCallback, useEffect } from "react";
import { loadNumber } from "./appUtils";
import { loadUiStateValue, saveUiStateValue } from "./uiStatePrefs";
import { DEFAULT_ZOOM } from "./zoom";

/**
 * CSS page zoom, persisted to Electron's UI state with localStorage as the
 * fallback.
 *
 * Applies the saved zoom (default 1.0) on mount, lets the shared UI-state
 * value override the local one once it resolves, and returns a setter that
 * applies and persists a new value.
 */
export function useZoomPersistence(
  key: string,
  fallback = DEFAULT_ZOOM,
  uiKey = "zoom",
): (z: number) => void {
  useEffect(() => {
    const localZoom = loadNumber(key, fallback);
    document.body.style.zoom = String(localZoom);

    let cancelled = false;
    void loadUiStateValue(uiKey).then((saved) => {
      if (cancelled) return;
      if (saved === null || saved === undefined) {
        // Seed the shared value from the local fallback on first run.
        saveUiStateValue(uiKey, localZoom);
        return;
      }
      const zoom = Number(saved);
      if (!Number.isFinite(zoom) || zoom <= 0) return;
      document.body.style.zoom = String(zoom);
      try {
        localStorage.setItem(key, String(zoom));
      } catch {
        /* ignore quota / disabled storage */
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key, fallback, uiKey]);

  return useCallback(
    (z: number) => {
      document.body.style.zoom = String(z);
      try {
        localStorage.setItem(key, String(z));
      } catch {
        /* ignore quota / disabled storage */
      }
      saveUiStateValue(uiKey, z);
    },
    [key, uiKey],
  );
}
