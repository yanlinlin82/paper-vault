import { useCallback, useEffect, useState } from "react";

export type PreviewPanelPos = "right" | "bottom";

const POS_KEY = "preview-panel-pos";
const SIZE_KEY = "preview-panel-size";
const VISIBLE_KEY = "preview-visible";

function readPos(): PreviewPanelPos {
  const saved = localStorage.getItem(POS_KEY);
  return saved === "right" || saved === "bottom" ? saved : "right";
}

function readSize(): number {
  const n = Number(localStorage.getItem(SIZE_KEY));
  return n >= 20 && n <= 80 ? n : 50;
}

function readVisible(): boolean {
  return localStorage.getItem(VISIBLE_KEY) === "true";
}

function loadUiState(key: string): Promise<unknown> {
  try {
    return Promise.resolve(window.electronAPI?.loadUiState?.(key)).catch(
      () => null,
    );
  } catch {
    /* ignore IPC failure */
    return Promise.resolve(null);
  }
}

function saveUiState(key: string, value: unknown) {
  try {
    void Promise.resolve(window.electronAPI?.saveUiState?.(key, value)).catch(
      () => {},
    );
  } catch {
    /* ignore IPC failure */
  }
}

/**
 * Preview-panel preferences persisted to localStorage and to Electron's UI
 * state file (which survives port changes).
 *
 * Position is persisted by its setter; size and visibility use effects so a
 * drag/resize that updates the value repeatedly still ends up stored.
 */
export function usePreviewPanelPrefs() {
  const [pos, setPosState] = useState<PreviewPanelPos>(readPos);
  const [size, setSize] = useState<number>(readSize);
  const [visible, setVisible] = useState<boolean>(readVisible);

  // Restore from Electron's persistent UI state, which wins over localStorage.
  useEffect(() => {
    void loadUiState(POS_KEY).then((saved) => {
      if (saved === "right" || saved === "bottom") {
        setPosState(saved);
        localStorage.setItem(POS_KEY, saved);
      }
    });
  }, []);

  useEffect(() => {
    void loadUiState(SIZE_KEY).then((saved) => {
      const n = Number(saved);
      if (n >= 20 && n <= 80) {
        setSize(n);
        localStorage.setItem(SIZE_KEY, String(n));
      }
    });
  }, []);

  useEffect(() => {
    void loadUiState(VISIBLE_KEY).then((saved) => {
      // Electron stores the boolean; older state files may hold the string.
      if (saved === true || saved === "true") {
        setVisible(true);
        localStorage.setItem(VISIBLE_KEY, "true");
      }
    });
  }, []);

  useEffect(() => {
    localStorage.setItem(SIZE_KEY, String(size));
    saveUiState(SIZE_KEY, size);
  }, [size]);

  useEffect(() => {
    localStorage.setItem(VISIBLE_KEY, String(visible));
    saveUiState(VISIBLE_KEY, visible);
  }, [visible]);

  const setPos = useCallback((next: PreviewPanelPos) => {
    setPosState(next);
    localStorage.setItem(POS_KEY, next);
    saveUiState(POS_KEY, next);
  }, []);

  return { pos, setPos, size, setSize, visible, setVisible };
}
