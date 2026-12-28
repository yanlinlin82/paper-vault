import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { loadUiStateValue, saveUiStateValue } from "./uiStatePrefs";

const DEFAULT_PDF_ZOOM = 1.0;

function readZoom(key: string): number {
  try {
    const saved = localStorage.getItem(key);
    if (saved === null) return DEFAULT_PDF_ZOOM;
    const zoom = Number(saved);
    return Number.isFinite(zoom) && zoom > 0 ? zoom : DEFAULT_PDF_ZOOM;
  } catch {
    return DEFAULT_PDF_ZOOM;
  }
}

function writeZoom(key: string, zoom: number): void {
  try {
    localStorage.setItem(key, String(zoom));
  } catch {
    /* ignore quota / disabled storage */
  }
}

/**
 * Per-file PDF zoom persisted to Electron's UI state (key = `zoomKey`) with
 * localStorage as the fallback.
 *
 * Reads the saved value when the key changes and only persists afterwards, so
 * a previous file's zoom is never written under the new file's key.
 */
export function usePdfZoom(
  zoomKey: string,
): [number, Dispatch<SetStateAction<number>>] {
  const [state, setState] = useState(() => ({
    key: zoomKey,
    zoom: readZoom(zoomKey),
  }));

  // On a key switch, read the new key's saved value during render so no
  // effect can persist the previous key's zoom under the new key first.
  const zoom = state.key === zoomKey ? state.zoom : readZoom(zoomKey);

  useEffect(() => {
    if (state.key === zoomKey) return;
    setState({ key: zoomKey, zoom: readZoom(zoomKey) });
  }, [zoomKey, state.key]);

  // Restore from Electron UI state, which wins over localStorage. The restore
  // does not persist back, so the local fallback is never pushed over a newer
  // shared value before it resolves.
  useEffect(() => {
    let cancelled = false;
    void loadUiStateValue(zoomKey).then((saved) => {
      if (cancelled) return;
      if (saved === null || saved === undefined) {
        // Seed the shared value from the local fallback on first open.
        saveUiStateValue(zoomKey, readZoom(zoomKey));
        return;
      }
      const zoom = Number(saved);
      if (!Number.isFinite(zoom) || zoom <= 0) return;
      setState({ key: zoomKey, zoom });
      writeZoom(zoomKey, zoom);
    });
    return () => {
      cancelled = true;
    };
  }, [zoomKey]);

  // Mirror the current value into the localStorage fallback.
  useEffect(() => {
    if (state.key !== zoomKey) return;
    writeZoom(zoomKey, state.zoom);
  }, [state, zoomKey]);

  const setZoom = useCallback<Dispatch<SetStateAction<number>>>(
    (value) => {
      setState((prev) => {
        const base = prev.key === zoomKey ? prev.zoom : readZoom(zoomKey);
        const next = typeof value === "function" ? value(base) : value;
        writeZoom(zoomKey, next);
        saveUiStateValue(zoomKey, next);
        return { key: zoomKey, zoom: next };
      });
    },
    [zoomKey],
  );

  return [zoom, setZoom];
}
