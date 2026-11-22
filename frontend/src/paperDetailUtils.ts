import { isTextFile } from "./components/TextViewer";
import { renderMarkdown } from "./markdown";
import type { FileInfo } from "./types";

/** Markdown → sanitized HTML, shaped for `dangerouslySetInnerHTML`. */
export function md(text: string | null | undefined): { __html: string } {
  return { __html: renderMarkdown(text) };
}

/** The first PDF in the (already sort_order-sorted) attachment list. */
export function getBodyFile(atts?: FileInfo[]): FileInfo | undefined {
  if (!atts) return undefined;
  return atts.find((a) => a.name.toLowerCase().endsWith(".pdf"));
}

export function getFileType(name: string): "pdf" | "image" | "text" | "other" {
  if (name.toLowerCase().endsWith(".pdf")) return "pdf";
  if (name.match(/\.(png|jpg|jpeg|gif|webp|bmp|tiff?)$/i)) return "image";
  if (isTextFile(name)) return "text";
  return "other";
}

/** Local `YYYY-MM-DD HH:mm` timestamp, or the input when empty. */
export function formatDate(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  try {
    const d = new Date(iso);
    const y = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, "0");
    const da = String(d.getDate()).padStart(2, "0");
    const h = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${y}-${mo}-${da} ${h}:${mi}`;
  } catch {
    return iso;
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
