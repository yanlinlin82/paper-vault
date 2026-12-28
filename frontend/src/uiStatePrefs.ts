import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

/**
 * IPC bridge to Electron's `ui-state.json`.
 *
 * That file lives in the shared userData directory, so it is the same for
 * dev (`http://localhost:<vite>`) and packaged (`file://`) renderers, whose
 * localStorage stores are separated by origin. Preferences therefore persist
 * here with localStorage kept as a synchronous fallback.
 */

/** Read one key from the UI-state file; null when unavailable or absent. */
export function loadUiStateValue(key: string): Promise<unknown> {
  try {
    return Promise.resolve(window.electronAPI?.loadUiState?.(key)).catch(
      () => null,
    );
  } catch {
    /* ignore IPC failure */
    return Promise.resolve(null);
  }
}

/** Persist one key to the UI-state file (best effort). */
export function saveUiStateValue(key: string, value: unknown): void {
  try {
    void Promise.resolve(window.electronAPI?.saveUiState?.(key, value)).catch(
      () => {},
    );
  } catch {
    /* ignore IPC failure */
  }
}

export interface UiStatePrefOptions<T> {
  /** Key in ui-state.json; must be allowed by shared/runtime.ts isUiStateKey. */
  key: string;
  /** Synchronous fallback source, normally localStorage. */
  readLocal: () => T;
  /** Mirror the value into the fallback store. */
  writeLocal: (value: T) => void;
  /** Accept the IPC-stored value; null drops it and keeps the local value. */
  parse: (raw: unknown) => T | null;
}

/**
 * One persisted UI preference shared by dev and packaged runs.
 *
 * The shared UI-state value wins over the localStorage fallback. The initial
 * local read is never written back before the shared value resolves, so a
 * stale local store cannot overwrite a newer shared value on mount.
 */
export function useUiStatePref<T>({
  key,
  readLocal,
  writeLocal,
  parse,
}: UiStatePrefOptions<T>): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(readLocal);
  const valueRef = useRef(value);
  valueRef.current = value;
  const writeLocalRef = useRef(writeLocal);
  writeLocalRef.current = writeLocal;
  const parseRef = useRef(parse);
  parseRef.current = parse;

  useEffect(() => {
    let cancelled = false;
    void loadUiStateValue(key).then((saved) => {
      if (cancelled) return;
      if (saved === null || saved === undefined) {
        // No shared value yet: seed it from the local fallback so dev and
        // packaged runs converge on one value from now on.
        saveUiStateValue(key, valueRef.current);
        return;
      }
      const parsed = parseRef.current(saved);
      if (parsed === null) return;
      valueRef.current = parsed;
      setValue(parsed);
      writeLocalRef.current(parsed);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const setValueAndPersist = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      const previous = valueRef.current;
      const resolved =
        typeof next === "function" ? (next as (prev: T) => T)(previous) : next;
      valueRef.current = resolved;
      setValue(resolved);
      writeLocalRef.current(resolved);
      saveUiStateValue(key, resolved);
    },
    [key],
  );

  return [value, setValueAndPersist];
}
