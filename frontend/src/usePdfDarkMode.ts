import { useUiStatePref } from "./uiStatePrefs";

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

function parseDark(raw: unknown): boolean | null {
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
  return null;
}

/**
 * pdf.js viewer dark mode, independent of the app theme.
 *
 * Persisted to Electron's UI state (one file shared by dev and packaged
 * runs) with localStorage as the fallback. The viewer itself is themed by
 * postMessage; see pdf-enhancer `applyPdfTheme`.
 */
export function usePdfDarkMode(): [boolean, (next: boolean) => void] {
  const [dark, setDark] = useUiStatePref<boolean>({
    key: PDF_DARK_MODE_UI_STATE_KEY,
    readLocal,
    writeLocal,
    parse: parseDark,
  });

  return [dark, setDark as (next: boolean) => void];
}
