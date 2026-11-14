import type { Paper } from "./types";

export type SortColumn =
  | "title"
  | "author"
  | "year"
  | "journal"
  | "added_at"
  | "deleted_at"
  | "star"
  | "pdf"
  | "notes"
  | "labels";

export interface SortConfig {
  column: SortColumn;
  direction: "asc" | "desc";
}

export const COLUMNS: { key: SortColumn; label: string; sortable: boolean }[] = [
  { key: "title", label: "Title", sortable: true },
  { key: "author", label: "Authors", sortable: true },
  { key: "year", label: "Year", sortable: true },
  { key: "journal", label: "Journal", sortable: true },
  { key: "added_at", label: "Added", sortable: true },
];

export const STAR_CYCLE_WINDOW = 1000;

export function hasPdfFile(p: Paper): boolean {
  return p.files.some((a) => a.name.toLowerCase().endsWith(".pdf"));
}

export function hasNotes(p: Paper): boolean {
  return p.has_notes ?? false;
}

export function firstLabel(p: Paper): string {
  return p.labels.filter((l) => l !== "starred")[0] || "";
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + "...";
}

export function formatDate(iso: string): string {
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
