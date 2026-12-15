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
  { key: "journal", label: "Venue", sortable: true },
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

/**
 * The display venue for a paper, derived from its bibliographic fields in
 * priority order: journal/journaltitle, booktitle, eprint, preprint DOI,
 * howpublished, then publisher.
 */
export function paperVenue(paper: Paper): string {
  const fields = paper as unknown as Record<string, unknown>;
  const text = (key: string): string => {
    const value = fields[key];
    return typeof value === "string" ? value.trim() : "";
  };

  const journal = text("journal") || text("journaltitle");
  if (journal) return journal;

  const booktitle = text("booktitle");
  if (booktitle) return booktitle;

  const eprint = text("eprint");
  if (eprint) {
    const rawPrefix = text("archiveprefix") || text("eprinttype") || "arXiv";
    const prefix = rawPrefix.toLowerCase() === "arxiv" ? "arXiv" : rawPrefix;
    return `${prefix}:${eprint}`;
  }

  const doi = text("doi");
  if (doi.toLowerCase().startsWith("10.1101/")) {
    const url = text("url").toLowerCase();
    if (url.includes("medrxiv")) return "medRxiv";
    if (url.includes("biorxiv")) return "bioRxiv";
    return "bioRxiv/medRxiv";
  }

  const howpublished = text("howpublished");
  if (howpublished) return howpublished;

  const publisher = text("publisher");
  if (publisher) return publisher;

  return "";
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
