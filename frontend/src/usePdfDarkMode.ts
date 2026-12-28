import { useCallback, useEffect, useState } from "react";

export const PDF_DARK_MODE_UI_STATE_KEY = "pdf-dark-mode";
const LS_KEY = "paper-vault:pdfDarkMode";

function readLocal(): boolean {
  try {
    return localStorage.getItem(LS_KEY) === "true";
  } catch {
    return false;
  }
}

function writeLocal(dark: boolean): void {
  try {
    localStorage.setItem(LS_KEY, String(dark));
  } catch {
    /* ignore quota / disabled storage */
  }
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

function saveUiState(key: string, value: unknown): void {
  try {
    void Promise.resolve(window.electronAPI?.saveUiState?.(key, value)).catch(
      () => {},
    );
  } catch {
    /* ignore IPC failure */
  }
}

/**
 * pdf.js viewer dark mode, independent of the app theme.
 *
 * Persisted to Electron's UI state (one file shared by dev and packaged
 * runs) with localStorage as the fallback. The viewer itself is themed by
 * postMessage; see pdf-enhancer `applyPdfTheme`.
 */
export function usePdfDarkMode(): [boolean, (next: boolean) => void] {
  const [dark, setDarkState] = useState<boolean>(readLocal);

  // Electron UI state wins over localStorage: dev (http://localhost) and
  // packaged (file://) renderers have separate localStorage stores.
  useEffect(() => {
    let cancelled = false;
    void loadUiState(PDF_DARK_MODE_UI_STATE_KEY).then((saved) => {
      if (cancelled) return;
      if (saved === true || saved === "true") {
        setDarkState(true);
        writeLocal(true);
      } else if (saved === false || saved === "false") {
        setDarkState(false);
        writeLocal(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setDark = useCallback((next: boolean) => {
    setDarkState(next);
    writeLocal(next);
    saveUiState(PDF_DARK_MODE_UI_STATE_KEY, next);
  }, []);

  return [dark, setDark];
}
