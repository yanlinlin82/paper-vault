/**
 * Viewer State Sync - Bridges pdf.js's own per-document view history
 * (`pdfjs.history`, keyed by document fingerprint inside the iframe origin's
 * localStorage) to the parent app, which persists it in ui-state.json.
 *
 * Without this sync the restored page/scroll would differ between dev and
 * packaged runs: the dev iframe is served from the Vite origin while the
 * packaged iframe is served from the backend port, and localStorage is
 * partitioned per origin.
 */

export const PDFJS_HISTORY_KEY = "pdfjs.history";

/** Replace the iframe-local `pdfjs.history` with the app-provided one. */
export function hydratePdfHistory(value: unknown): boolean {
  if (typeof value !== "string" || value.length === 0) {
    return false;
  }
  try {
    localStorage.setItem(PDFJS_HISTORY_KEY, value);
    return true;
  } catch {
    return false;
  }
}

let historyReporter: ((value: string) => void) | null = null;
let storagePatched = false;

/**
 * Report every write of `pdfjs.history` made by pdf.js (view history saves on
 * page/zoom/scroll changes) so the parent can persist the latest value.
 */
export function installHistorySync(report: (value: string) => void): void {
  historyReporter = report;
  if (storagePatched || typeof Storage === "undefined") return;
  storagePatched = true;

  const originalSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function patchedSetItem(
    this: Storage,
    key: string,
    value: string,
  ) {
    originalSetItem.call(this, key, value);
    if (key === PDFJS_HISTORY_KEY) {
      historyReporter?.(String(value));
    }
  };
}
