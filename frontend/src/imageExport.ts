/**
 * Turning a page image (PNG data URL produced inside the pdf.js iframe) into
 * a saved file or a clipboard image.
 */

/** Decode a data URL into a Blob, or null when it is malformed. */
export function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(dataUrl);
  if (!match) return null;

  const mime = match[1];
  const isBase64 = Boolean(match[2]);
  const content = match[3];

  try {
    if (!isBase64) {
      return new Blob([decodeURIComponent(content)], { type: mime });
    }

    const binary = atob(content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

/** Strip the file extension and characters that are unsafe in file names. */
export function sanitizeFileStem(name: string): string {
  const stem = name.replace(/\.[^./\\]+$/, "");
  const cleaned = stem.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned || "page";
}

/** File name for an exported page image, e.g. `paper-image-p3.png`. */
export function imageFileName(
  pdfName: string,
  pageNumber: number,
  prefix = "image",
): string {
  return `${sanitizeFileStem(pdfName)}-${prefix}-p${pageNumber}.png`;
}

/** Trigger a browser/Electron download of a data URL. */
export function downloadDataUrl(dataUrl: string, filename: string): boolean {
  const link = document.createElement("a");
  link.href = dataUrl;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  return true;
}

/**
 * Copy a PNG data URL to the clipboard as an image.
 *
 * Returns false when the image clipboard API is unavailable or refuses the
 * write; callers can then fall back to the save action.
 */
export async function copyImageToClipboard(dataUrl: string): Promise<boolean> {
  const blob = dataUrlToBlob(dataUrl);
  if (!blob) return false;

  const clipboard = navigator.clipboard as unknown as
    | { write?: (items: ClipboardItem[]) => Promise<void> }
    | undefined;
  const ClipboardItemCtor = (
    window as unknown as {
      ClipboardItem?: new (items: Record<string, Blob>) => ClipboardItem;
    }
  ).ClipboardItem;

  if (!clipboard?.write || typeof ClipboardItemCtor !== "function") {
    return false;
  }

  try {
    await clipboard.write([
      new ClipboardItemCtor({ [blob.type]: blob }),
    ]);
    return true;
  } catch {
    return false;
  }
}
