import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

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

/**
 * Per-file PDF zoom persisted to localStorage under `zoomKey`.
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

  useEffect(() => {
    if (state.key !== zoomKey) return;
    try {
      localStorage.setItem(zoomKey, String(state.zoom));
    } catch {
      /* ignore quota / disabled storage */
    }
  }, [state, zoomKey]);

  const setZoom = useCallback<Dispatch<SetStateAction<number>>>(
    (value) => {
      setState((prev) => {
        const base = prev.key === zoomKey ? prev.zoom : readZoom(zoomKey);
        const next = typeof value === "function" ? value(base) : value;
        return { key: zoomKey, zoom: next };
      });
    },
    [zoomKey],
  );

  return [zoom, setZoom];
}
