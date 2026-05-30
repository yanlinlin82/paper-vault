export interface Paper {
  key: string;
  /** Actual trash directory name, set only for trashed papers. */
  trash_key?: string;
  entry_type: string;
  title?: string;
  author?: string;
  year?: string;
  journal?: string;
  doi?: string;
  url?: string;
  volume?: string;
  number?: string;
  pages?: string;
  publisher?: string;
  abstract?: string;
  raw_bib: string;
  files: FileInfo[];
  translated_title?: string | null;
  labels: string[];
  star?: string | null;
  has_notes?: boolean;
  added_at?: string;
  last_read_at?: string;
  deleted_at?: string;
}

export interface FileInfo {
  name: string;
  size: number;
  display_name?: string;
  sort_order?: number;
  description?: string;
}

/* ===== Annotation types ===== */

export interface AnnotationRect {
  left: number; // fraction of page width (0-1)
  top: number; // fraction of page height (0-1)
  width: number; // fraction of page width (0-1)
  height: number; // fraction of page height (0-1)
}

export interface TextHighlight {
  id: string;
  type: "highlight";
  pageNumber: number;
  rects: AnnotationRect[];
  text: string;
  color: string;
  note?: string;
  created: string;
  updated: string;
}

export interface FreeAnnotation {
  id: string;
  type: "free";
  pageNumber: number;
  x: number; // fraction of page width (0-1)
  y: number; // fraction of page height (0-1)
  text: string;
  color: string;
  created: string;
  updated: string;
}

export type Annotation = TextHighlight | FreeAnnotation;

export interface AnnotationStore {
  formatVersion: number;
  annotations: Annotation[];
}

export interface LabelInfo {
  name: string;
  count: number;
}

export interface Stats {
  total: number;
  by_type: Record<string, number>;
  by_year: Record<string, number>;
  starred: number;
}
