/**
 * Small URL guards for renderer-side navigation.
 */

/**
 * True when `value` parses to an http(s) URL.
 *
 * Used before handing a link taken from a PDF to `window.open`: a PDF link is
 * untrusted input, and opening a `javascript:` / `file:` URL would let the
 * document reach beyond a normal web navigation.
 */
export function isExternalHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
