import { isTextFile } from "./components/TextViewer";
import { renderMarkdown } from "./markdown";
import { paperVenue } from "./paperListUtils";
import type { FileInfo, Paper } from "./types";

/** Markdown → sanitized HTML, shaped for `dangerouslySetInnerHTML`. */
export function md(text: string | null | undefined): { __html: string } {
  return { __html: renderMarkdown(text) };
}

/** The first PDF in the (already sort_order-sorted) attachment list. */
export function getBodyFile(atts?: FileInfo[]): FileInfo | undefined {
  if (!atts) return undefined;
  return atts.find((a) => a.name.toLowerCase().endsWith(".pdf"));
}

/**
 * True when the list API returned its synthetic loading placeholder instead of
 * real attachments.
 */
export function isPlaceholderFileList(files?: FileInfo[]): boolean {
  return (
    !!files &&
    files.length === 1 &&
    files[0].name === "(files)" &&
    files[0].size === 0
  );
}

/** Attachment list for display/actions, stripping the synthetic placeholder. */
export function displayFiles(files?: FileInfo[]): FileInfo[] {
  if (!files) return [];
  return isPlaceholderFileList(files) ? [] : files;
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

export type MetaField = [string, string | string[] | undefined];

/** Associated URLs for a paper, primary first, deduplicated. */
export function paperUrls(paper: {
  url?: string;
  urls?: string[];
}): string[] {
  const out: string[] = [];
  const candidates = [...(paper.urls ?? []), paper.url ?? ""];
  for (const value of candidates) {
    const url = value.trim();
    if (url && !out.includes(url)) out.push(url);
  }
  return out;
}

const STANDARD_PAPER_KEYS = new Set([
  "key",
  "entry_type",
  "title",
  "author",
  "authors",
  "year",
  "journal",
  "journaltitle",
  "doi",
  "url",
  "urls",
  "volume",
  "number",
  "pages",
  "publisher",
  "abstract",
  "raw_bib",
  "files",
  "labels",
  "star",
  "added_at",
  "last_read_at",
]);

const KNOWN_FIELD_LABELS: Record<string, string> = {
  date: "Date",
  urldate: "URL Date",
  journaltitle: "Venue",
  booktitle: "Booktitle",
  shorttitle: "Short Title",
  langid: "Language",
  keywords: "Keywords",
  annotation: "Annotation",
  rights: "Rights",
  issn: "ISSN",
  isbn: "ISBN",
  pmid: "PMID",
  pmcid: "PMCID",
  archiveprefix: "Archive",
  primaryclass: "Primary Class",
  eprint: "Eprint",
  howpublished: "How Published",
  institution: "Institution",
  organization: "Organization",
  school: "School",
  series: "Series",
  chapter: "Chapter",
  edition: "Edition",
  translator: "Translator",
};

/** Info-tab rows: standard metadata plus extra BibLaTeX fields. */
export function buildMetaFields(paper: Paper): MetaField[] {
  const extra = paper as unknown as Record<string, unknown>;
  const extraFields: [string, string][] = [];

  for (const key of Object.keys(extra)) {
    if (STANDARD_PAPER_KEYS.has(key)) continue;
    const value = extra[key];
    if (value != null && value !== "") {
      const label =
        KNOWN_FIELD_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
      extraFields.push([label, String(value)]);
    }
  }

  const urls = paperUrls(paper);
  return [
    ["Key", paper.key],
    ["Type", paper.entry_type],
    ["Venue", paperVenue(paper)],
    ["DOI", paper.doi],
    ["URL", urls.length ? urls : undefined],
    ["Volume", paper.volume],
    ["Issue", paper.number],
    ["Pages", paper.pages],
    ["Publisher", paper.publisher],
    ["Added", formatDate(paper.added_at)],
    ["Last Read", formatDate(paper.last_read_at)],
    ...extraFields,
  ];
}
