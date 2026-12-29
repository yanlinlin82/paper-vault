export interface AuthorName {
  family?: string;
  given?: string;
  prefix?: string;
  suffix?: string;
  /** Literal / corporate name (used instead of family+given). */
  name?: string;
}

export interface Paper {
  key: string;
  /** Actual trash directory name, set only for trashed papers. */
  trash_key?: string;
  entry_type: string;
  title?: string;
  author?: string;
  /** Structured author list, parsed from ``author`` (preferred over the raw string). */
  authors?: AuthorName[];
  year?: string;
  journal?: string;
  doi?: string;
  /** PMID (PubMed ID), from the bib `pmid` field. */
  pmid?: string;
  /** PMCID (PubMed Central ID, may or may not include the "PMC" prefix). */
  pmc?: string;
  /** arXiv ID, from the bib `eprint` field. */
  eprint?: string;
  /** Archive prefix for the eprint field (e.g. "arXiv"). */
  archiveprefix?: string;
  url?: string;
  /** Associated URLs, primary first (falls back to `url`). */
  urls?: string[];
  volume?: string;
  number?: string;
  pages?: string;
  publisher?: string;
  abstract?: string;
  raw_bib: string;
  files: FileInfo[];
  translated_title?: string | null;
  translated_abstract?: string | null;
  labels: string[];
  star?: string | null;
  has_notes?: boolean;
  added_at?: string;
  last_read_at?: string;
  deleted_at?: string;

  /** Set when the publisher page requires browser verification (CAPTCHA). */
  requires_browser?: boolean;
  /** URL to open in the browser for verification. */
  browser_url?: string;
  /** Human-readable message about the verification requirement. */
  browser_message?: string;

  /** Set when the URL could not be looked up, but can be added as a fallback. */
  url_fallback?: boolean;
  /** Suggested display title for the fallback entry. */
  url_suggestion?: string;

  /** How metadata was derived for a PDF import: doi | pdf_title | filename. */
  import_source?: string;
  /** Whether the DOI title matched the PDF first-page title on import. */
  import_title_matched?: boolean | null;
  /** Error message when attaching the PDF to the record failed. */
  import_file_error?: string;

  /** Set on update when a metadata edit re-keyed the paper (old key). */
  previous_key?: string | null;
}

/** An open paper tab: the key, a display title, and an optional cached paper. */
export interface OpenTabInfo {
  key: string;
  title: string;
  paper?: Paper;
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

export interface PdfNote {
  id: string;
  pageNumber: number;
  selectedText: string;
  translatedText: string;
  createdAt: string;
}

export interface LabelInfo {
  name: string;
  count: number;
  color?: string | null;
  count_with_sub?: number;
  /** Palette name that colours the row text of papers carrying this label. */
  text_color?: string | null;
}

/* ===== Inbox types ===== */

export interface InboxRule {
  id: number;
  type: string;
  value: string;
  label_name: string;
  memo: string;
  created_at: string;
  updated_at: string;
}

export interface InboxEntry {
  id: number;
  pmid: string;
  doi: string;
  title: string;
  journal: string;
  pub_year: number | null;
  authors: string;
  published_date: string;
  abstract: string;
  keywords: string;
  urls: string;
  source: string;
  source_seq: number;
  matched_rule_ids: string;
  is_read: number;
  added_to_library: number;
  library_key: string;
  created_at: string;
  read_at: string | null;
  translated_title: string;
  translated_abstract: string;
  archived_at: string | null;
}

export interface Stats {
  total: number;
  by_type: Record<string, number>;
  by_year: Record<string, number>;
  starred: number;
  unlabeled?: number;
  recent_added?: number;
  recent_read?: number;
}

/* ===== Citation graph ===== */

export interface CitationNode {
  id: string;
  pmid: string;
  doi: string;
  title?: string;
  year?: number;
  /** Citekey when the related work is also in the library, else null. */
  key: string | null;
}

export interface CitationRelations {
  key: string;
  node: string;
  pmid: string;
  doi: string;
  arxiv: string;
  has_data: boolean;
  fetched_at: string | null;
  /** Totals reported by the data source (may exceed the stored lists). */
  reference_count: number;
  citation_count: number;
  references: CitationNode[];
  citations: CitationNode[];
}

/* ===== Duplicate detection ===== */

export interface DuplicateMember {
  key: string;
  title: string;
  author: string;
  year: string;
  journal: string;
  pmid: string;
  doi: string;
  star?: string | null;
  added_at?: string | null;
  has_pdf: boolean;
  file_count: number;
  labels: string[];
}

export interface DuplicateReason {
  type: "pmid" | "doi" | "title";
  value: string;
}

export interface DuplicateGroup {
  id: string;
  /** Sorted member keys; identifies the group for dismissal. */
  signature: string;
  /** The user marked this group "not a duplicate". */
  dismissed: boolean;
  confidence: "high" | "low";
  reasons: DuplicateReason[];
  /** Suspicious identifiers, e.g. a shared PMID contradicted by the titles. */
  warnings: string[];
  members: DuplicateMember[];
}

export interface DuplicateScanResult {
  groups: DuplicateGroup[];
  group_count: number;
  paper_count: number;
  dismissed_count: number;
}

/** One identifier resolved against an external record. */
export interface DuplicateVerifyCheck {
  field: string;
  value: string;
  status: "match" | "mismatch" | "unresolved" | "no_title";
  similarity?: number;
  resolved_title?: string;
  resolved_doi?: string;
  resolved_pmid?: string;
  resolved_pmcid?: string;
  /** Set when the identifier resolves to another member's paper. */
  matches_member?: string;
  message?: string;
}

/** A suggested field correction; an empty value clears the field. */
export interface DuplicateCorrection {
  field: string;
  action: "set" | "clear";
  value: string;
  reason: string;
}

export interface DuplicateVerifyMember {
  key: string;
  title: string;
  verdict: "ok" | "suspect" | "unverified";
  checks: DuplicateVerifyCheck[];
  suggestions: DuplicateCorrection[];
}

export interface DuplicateVerifyResult {
  members: DuplicateVerifyMember[];
  mismatch_count: number;
  unverified_count: number;
  /** Identifiers that resolve to a different member's paper. */
  belongs_to: { key: string; field: string; value: string; other: string }[];
  likely_not_duplicates: boolean;
  summary: string;
}

/** What AI data a source paper has (counts used by the merge editor). */
export interface DuplicateAiSummary {
  translate: boolean;
  summary: boolean;
  chat: number;
  interpret: boolean;
  annotations: number;
  pdf_notes: number;
}

/** One paper offered as a merge source, with everything the editor needs. */
export interface DuplicateSource {
  key: string;
  entry_type: string;
  fields: Record<string, string>;
  authors: AuthorName[];
  files: FileInfo[];
  labels: string[];
  star?: string | null;
  has_notes: boolean;
  added_at?: string | null;
  ai: DuplicateAiSummary;
}

/** Pre-filled result of a merge, computed by the backend. */
export interface DuplicateSuggestion {
  key: string;
  entry_type: string;
  fields: Record<string, string>;
  authors: AuthorName[];
}

export interface DuplicateMergePlan {
  sources: DuplicateSource[];
  suggested: DuplicateSuggestion;
}

export interface DuplicateAiOptions {
  translate: boolean;
  summary: boolean;
  chat: boolean;
  interpret: boolean;
  annotations: boolean;
  pdf_notes: boolean;
}

/** A file selected for copying: which source paper it comes from. */
export interface DuplicateFileRef {
  key: string;
  name: string;
}

export interface DuplicateMergePayload {
  keys: string[];
  entry_type: string;
  fields: Record<string, string>;
  /** Omit (or empty) to let the backend generate the key from the fields. */
  key?: string;
  files?: DuplicateFileRef[] | null;
  ai?: DuplicateAiOptions;
  authors?: AuthorName[];
}

export interface DuplicateMergeResult {
  key: string;
  entry_type: string;
  fields: Record<string, string>;
  trashed: { key: string; trash_key: string }[];
  files: { copied: number; skipped: number };
  ai: DuplicateAiSummary;
  labels: string[];
  notes_merged: boolean;
  errors: string[];
  /** The created paper, resolved by the API. */
  paper?: Paper;
}

export interface DuplicateBatchGroupResult {
  keys: string[];
  key?: string;
  trashed?: { key: string; trash_key: string }[];
  files?: { copied: number; skipped: number };
  ai?: DuplicateAiSummary;
  errors?: string[];
  error?: string;
}

export interface DuplicateBatchResult {
  results: DuplicateBatchGroupResult[];
  merged: number;
  failed: number;
}

/* ===== UI presentation channel ===== */

/** Renderer snapshot reported to the backend for agent inspection. */
export interface UiSnapshot {
  view: string;
  filters: Record<string, unknown>;
  sort: Record<string, unknown>;
  selected_key: string | null;
  checked_keys: string[];
  open_tabs: { key: string; title: string }[];
  active_tab: string;
  preview: { visible?: boolean; position?: string };
  theme: string;
  dialogs: string[];
  counts: Record<string, number>;
}

/** One whitelisted presentation command from the backend queue. */
export interface UiCommand {
  id: string;
  type: string;
  args: Record<string, unknown>;
}
