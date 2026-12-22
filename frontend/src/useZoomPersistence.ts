import { useCallback, useEffect } from "react";
import { loadNumber } from "./appUtils";
import { DEFAULT_ZOOM } from "./zoom";

/**
 * CSS page zoom, persisted to localStorage.
 *
 * Applies the saved zoom (default 1.0) on mount and returns a setter that
 * applies and persists a new value.
 */
export function useZoomPersistence(key: string, fallback = DEFAULT_ZOOM): (z: number) => void {
  useEffect(() => {
    const saved = loadNumber(key, fallback);
    document.body.style.zoom = String(saved);
  }, [key, fallback]);

  return useCallback(
    (z: number) => {
      document.body.style.zoom = String(z);
      try {
        localStorage.setItem(key, String(z));
      } catch {
        /* ignore quota / disabled storage */
      }
    },
    [key],
  );
}
