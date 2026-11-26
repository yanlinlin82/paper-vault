/**
 * Clipboard helpers.
 *
 * The async Clipboard API is not always available: Electron packaged builds
 * load the renderer from `file://`, and a denied permission rejects the call.
 * Fall back to the legacy `execCommand("copy")` path so copying link
 * addresses and selected PDF text keeps working there.
 */

/** Copy `text` to the clipboard, returning whether a strategy succeeded. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or no secure context: try the legacy path.
  }
  return legacyCopyText(text);
}

/**
 * Synchronous copy through a hidden, off-screen textarea.
 *
 * Exposed for tests and for callers that cannot await. The textarea is removed
 * on every path, including a throwing `execCommand`.
 */
export function legacyCopyText(text: string): boolean {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-9999px";
  area.style.opacity = "0";
  document.body.appendChild(area);

  area.focus();
  area.select();

  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
