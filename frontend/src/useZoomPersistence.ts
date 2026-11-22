import { useCallback, useEffect } from "react";
import { loadNumber } from "./appUtils";

/**
 * CSS page zoom, persisted to localStorage.
 *
 * Applies the saved zoom on mount and returns a setter that applies and
 * persists a new value.
 */
export function useZoomPersistence(key: string, fallback = 1.0): (z: number) => void {
  useEffect(() => {
    const saved = loadNumber(key, fallback);
    if (saved !== fallback) {
      document.body.style.zoom = String(saved);
    }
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
