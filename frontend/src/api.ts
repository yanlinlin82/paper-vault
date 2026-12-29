import type {
  AnnotationStore,
  AuthorName,
  CitationRelations,
  DuplicateBatchResult,
  DuplicateMergePayload,
  DuplicateMergePlan,
  DuplicateMergeResult,
  DuplicateScanResult,
  DuplicateVerifyResult,
  FileInfo,
  InboxEntry,
  InboxRule,
  LabelInfo,
  Paper,
  Stats,
  UiCommand,
  UiSnapshot,
} from "./types";

// In Electron (production), the API URL is provided by the preload script.
// In browser/Vite dev, fall back to /api (proxied by Vite).
const BASE = (window as any).electronAPI?.apiUrl || "/api";

function apiToken(): string | undefined {
  return (
    window.electronAPI?.apiToken ||
    (import.meta.env.VITE_API_TOKEN as string | undefined)
  );
}

// Shadow the global fetch so every API call in this module carries the
// per-launch token.  With no token, preserve the original call signature.
function fetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const token = apiToken();
  if (!token) {
    return init === undefined
      ? globalThis.fetch(input)
      : globalThis.fetch(input, init);
  }

  const headers = new Headers(init?.headers);
  headers.set("X-Paper-Vault-Token", token);
  return globalThis.fetch(input, { ...(init ?? {}), headers });
}

/**
 * Throw with the server's error message when a response is not ok.
 * Returns the same response so callers can chain `.json()`.
 */
async function ensureOk(res: Response): Promise<Response> {
  if (res.ok) return res;
  let message = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    if (body && typeof body.error === "string") message = body.error;
  } catch {
    // Non-JSON error body: keep the status line.
  }
  throw new Error(message);
}

export interface PaginatedPapers {
  items: Paper[];
  total: number;
}

export async function fetchPapers(params?: {
  query?: string;
  year?: string;
  type?: string;
  author?: string;
  title?: string;
  label?: string;
  label_include_sub?: boolean;
  sort_by?: string;
  sort_dir?: string;
  preset?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
}): Promise<PaginatedPapers> {
  const search = new URLSearchParams();
  if (params?.query) search.set("query", params.query);
  if (params?.year) search.set("year", params.year);
  if (params?.type) search.set("type", params.type);
  if (params?.author) search.set("author", params.author);
  if (params?.title) search.set("title", params.title);
  if (params?.label) search.set("label", params.label);
  if (params?.label_include_sub) search.set("label_include_sub", "true");
  if (params?.sort_by) search.set("sort_by", params.sort_by);
  if (params?.sort_dir) search.set("sort_dir", params.sort_dir);
  if (params?.preset) search.set("preset", params.preset);
  if (params?.date_from) search.set("date_from", params.date_from);
  if (params?.date_to) search.set("date_to", params.date_to);
  if (params?.limit != null) search.set("limit", String(params.limit));
  if (params?.offset != null) search.set("offset", String(params.offset));
  const qs = search.toString();
  const url = `${BASE}/papers${qs ? "?" + qs : ""}`;
  const res = await fetch(url);
  return (await ensureOk(res)).json();
}

export async function fetchPaper(key: string): Promise<Paper | null> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}`);
  if (!res.ok) return null;
  return res.json();
}

/**
 * Check whether a paper still exists on the backend.
 *
 * Returns ``true`` for any 2xx response, ``false`` only for an explicit 404,
 * and ``null`` when the result is inconclusive (other HTTP errors or a
 * network failure). Callers must treat ``null`` as "keep" rather than prune.
 */
export async function paperExists(key: string): Promise<boolean | null> {
  try {
    const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}`);
    if (res.ok) return true;
    if (res.status === 404) return false;
    return null;
  } catch {
    return null;
  }
}

/**
 * Zero-based position of a paper in the given sort order, or null when the
 * paper is absent (or the index is not ready).  Used to locate papers that
 * are outside the client's 2000-item cache.
 */
export async function fetchPaperPosition(
  key: string,
  sortBy?: string,
  sortDir?: string,
): Promise<number | null> {
  const params = new URLSearchParams({ key });
  if (sortBy) params.set("sort_by", sortBy);
  if (sortDir) params.set("sort_dir", sortDir);
  const res = await fetch(`${BASE}/papers/position?${params.toString()}`);
  if (!res.ok) return null;
  const data = await res.json();
  return typeof data.position === "number" ? data.position : null;
}

export interface CalendarCountParams {
  year?: number;
  source?: string;
  label?: string;
  label_include_sub?: boolean;
  type?: string;
  preset?: string;
  query?: string;
}

export async function fetchCalendarCounts(
  params: CalendarCountParams = {},
): Promise<Record<string, number>> {
  const search = new URLSearchParams();
  if (params.year != null) search.set("year", String(params.year));
  if (params.source) search.set("source", params.source);
  if (params.label) search.set("label", params.label);
  if (params.label_include_sub) search.set("label_include_sub", "true");
  if (params.type) search.set("type", params.type);
  if (params.preset) search.set("preset", params.preset);
  if (params.query) search.set("query", params.query);
  const qs = search.toString();
  const res = await fetch(`${BASE}/papers/calendar${qs ? "?" + qs : ""}`);
  return (await ensureOk(res)).json();
}

export async function fetchStats(): Promise<Stats> {
  const res = await fetch(`${BASE}/stats`);
  return (await ensureOk(res)).json();
}

export async function downloadPdf(key: string): Promise<DownloadResult> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/download`,
    { method: "POST" },
  );
  return (await ensureOk(res)).json();
}

export interface AuthCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
}

/** Store auth cookies (from the Electron sign-in window) for the downloader. */
export async function saveDownloadCookies(
  url: string,
  cookies: AuthCookie[],
): Promise<void> {
  await fetch(`${BASE}/download-cookies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, cookies }),
  });
}

export async function batchDownloadPdfs(
  keys: string[],
): Promise<Record<string, DownloadResult>> {
  const res = await fetch(`${BASE}/papers/batch-download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys }),
  });
  return (await ensureOk(res)).json();
}

export interface UploadResult {
  status: "ok";
  name: string;
  md5: string;
  was_renamed: boolean;
  size: number;
}

export interface UploadDuplicate {
  status: "duplicate";
  existing_file: string;
  md5: string;
}

export class UploadConflictError extends Error {
  existing_file: string;
  md5: string;

  constructor(data: UploadDuplicate) {
    super(`Duplicate content: '${data.existing_file}' already exists`);
    this.name = "UploadConflictError";
    this.existing_file = data.existing_file;
    this.md5 = data.md5;
  }
}

export async function uploadFile(
  key: string,
  file: File,
  displayName?: string,
  description?: string,
): Promise<UploadResult> {
  const form = new FormData();
  form.append("file", file);
  if (displayName) form.append("display_name", displayName);
  if (description) form.append("description", description);
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/files`, {
    method: "POST",
    body: form,
  });
  const body = await res.json();
  if (body.status === "duplicate") {
    throw new UploadConflictError(body as UploadDuplicate);
  }
  await ensureOk(res);
  return body as UploadResult;
}

export async function updateFileMeta(
  key: string,
  filename: string,
  data: { display_name?: string; description?: string },
): Promise<FileInfo> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/files/${encodeURIComponent(filename)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  return (await ensureOk(res)).json();
}

export async function reorderFiles(
  key: string,
  orderedNames: string[],
): Promise<FileInfo[]> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/files/reorder`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ordered_names: orderedNames }),
    },
  );
  return (await ensureOk(res)).json();
}

export async function deleteFile(key: string, filename: string): Promise<void> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/files/${encodeURIComponent(filename)}`,
    { method: "DELETE" },
  );
  await ensureOk(res);
}

/**
 * Mint a short-lived, path-scoped URL for a file that must be loaded directly
 * by an <img>/<iframe>/download (those cannot attach a request header).
 */
export async function fetchFileUrl(
  key: string,
  filename: string,
): Promise<string> {
  const path = `${BASE}/files/${encodeURIComponent(key)}/${encodeURIComponent(filename)}`;
  const res = await fetch(`${path}/url`, { method: "POST" });
  const data = await (await ensureOk(res)).json();
  return `${path}?token=${encodeURIComponent(data.token)}`;
}

export async function touchPaper(key: string): Promise<void> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/touch`, {
    method: "POST",
  });
  await ensureOk(res);
}

export async function trashPaper(key: string): Promise<{ key: string }> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/trash`, {
    method: "POST",
  });
  return (await ensureOk(res)).json();
}

export async function restorePaper(key: string): Promise<{ key: string }> {
  const res = await fetch(`${BASE}/trash/${encodeURIComponent(key)}/restore`, {
    method: "POST",
  });
  return (await ensureOk(res)).json();
}

export async function deletePaperPermanently(key: string): Promise<void> {
  const res = await fetch(`${BASE}/trash/${encodeURIComponent(key)}`, {
    method: "DELETE",
  });
  await ensureOk(res);
}

export async function fetchTrashedPapers(): Promise<Paper[]> {
  const res = await fetch(`${BASE}/trash`);
  return (await ensureOk(res)).json();
}

export async function fetchTrashStats(): Promise<{ total: number }> {
  const res = await fetch(`${BASE}/trash/stats`);
  return (await ensureOk(res)).json();
}

export async function lookupPaper(id: string): Promise<Paper> {
  const res = await fetch(`${BASE}/papers/lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  await ensureOk(res);
  return res.json();
}

export interface WebPageMeta {
  title: string;
  description?: string;
  keywords?: string[];
  doi?: string;
  journal?: string;
  authors?: string[];
  date_published?: string;
  publisher?: string;
  language?: string;
  key: string;
  url: string;
}

export async function extractWebPage(url: string): Promise<WebPageMeta> {
  const res = await fetch(`${BASE}/pages/extract`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
  await ensureOk(res);
  return res.json();
}

export async function createPaper(data: {
  key: string;
  entry_type: string;
  fields: Record<string, string>;
  authors?: AuthorName[];
  urls?: string[];
  raw_bib: string;
  download_pdf?: boolean;
}): Promise<Paper> {
  const res = await fetch(`${BASE}/papers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function importPdfFile(file: File): Promise<Paper> {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(`${BASE}/papers/import-pdf`, {
    method: "POST",
    body: form,
  });
  await ensureOk(res);
  const body = await res.json().catch(() => ({}));
  return body as Paper;
}

export async function updatePaper(
  key: string,
  data: {
    entry_type?: string;
    fields: Record<string, string>;
    authors?: AuthorName[];
    urls?: string[];
  },
): Promise<Paper> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function emptyTrash(): Promise<void> {
  const res = await fetch(`${BASE}/trash/empty`, { method: "POST" });
  await ensureOk(res);
}

export async function fetchPaperResources(
  key: string,
): Promise<{ key: string; files: FileInfo[] } | null> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/resources`,
  );
  if (!res.ok) return null;
  return res.json();
}

export async function fetchAnnotations(
  key: string,
  filename: string,
): Promise<AnnotationStore> {
  const res = await fetch(
    `${BASE}/annotations/${encodeURIComponent(key)}/${encodeURIComponent(filename)}`,
  );
  // Backend now returns an empty store (instead of 404) when
  // no annotations exist, so !res.ok is a genuine error.  It must surface as
  // a rejection: treating it as an empty store would let the next autosave
  // overwrite the real annotations.
  return (await ensureOk(res)).json();
}

export async function saveAnnotations(
  key: string,
  filename: string,
  data: AnnotationStore,
): Promise<boolean> {
  const res = await fetch(
    `${BASE}/annotations/${encodeURIComponent(key)}/${encodeURIComponent(filename)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  return res.ok;
}

export async function deleteAnnotationsFile(
  key: string,
  filename: string,
): Promise<boolean> {
  const res = await fetch(
    `${BASE}/annotations/${encodeURIComponent(key)}/${encodeURIComponent(filename)}`,
    { method: "DELETE" },
  );
  return res.ok;
}

/* ===== Labels API ===== */

export async function fetchLabels(): Promise<LabelInfo[]> {
  const res = await fetch(`${BASE}/labels`);
  return (await ensureOk(res)).json();
}

export async function createLabel(name: string): Promise<void> {
  const res = await fetch(`${BASE}/labels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  await ensureOk(res);
}

export async function renameLabel(
  oldName: string,
  newName: string,
): Promise<void> {
  const res = await fetch(`${BASE}/labels/rename`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: oldName, new_name: newName }),
  });
  await ensureOk(res);
}

export async function updateLabelColor(
  name: string,
  color: string | null,
): Promise<void> {
  const res = await fetch(`${BASE}/labels/color`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color }),
  });
  await ensureOk(res);
}

/**
 * Set (or clear) the row-text colour of a label.
 *
 * Separate from {@link updateLabelColor}, which paints the badge: a text
 * colour makes the paper-list rows of the papers carrying the label take
 * that colour.
 */
export async function updateLabelTextColor(
  name: string,
  color: string | null,
): Promise<void> {
  const res = await fetch(`${BASE}/labels/color`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color, target: "text" }),
  });
  await ensureOk(res);
}

export async function deleteLabel(name: string): Promise<void> {
  const res = await fetch(`${BASE}/labels/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  await ensureOk(res);
}

export async function addPaperLabel(
  key: string,
  label: string,
): Promise<string[]> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/labels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label }),
  });
  await ensureOk(res);
  const data = await res.json();
  return data.labels;
}

export async function removePaperLabel(
  key: string,
  label: string,
): Promise<string[]> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/labels/remove`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label }),
    },
  );
  await ensureOk(res);
  const data = await res.json();
  return data.labels;
}

export async function batchLabel(
  operations: { key: string; label: string; action: "add" | "remove" }[],
): Promise<void> {
  const res = await fetch(`${BASE}/papers/labels/batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operations }),
  });
  await ensureOk(res);
}

/* ===== Star API ===== */

export async function setStar(
  key: string,
  color: string,
): Promise<{ star: string }> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/star`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ color }),
  });
  await ensureOk(res);
  return res.json();
}

export async function removeStar(key: string): Promise<void> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/star`, {
    method: "DELETE",
  });
  await ensureOk(res);
}

export interface AppConfig {
  localDataDir: string;
  localDataDirHost: string;
  canOpenFolder: boolean;
  version: string;
  pubmedDataDir: string;
  inboxMaxAgeYears: number;
}

let _configCache: AppConfig | null = null;

export async function fetchConfig(): Promise<AppConfig> {
  if (_configCache) return _configCache;
  const res = await fetch(`${BASE}/config`);
  const data: AppConfig = await (await ensureOk(res)).json();
  _configCache = data;
  return data;
}

/* ===== Browser extension bridge ===== */

/** What the app currently has open, as the browser extension sees it. */
export interface ExtensionBridgeState {
  renderer_connected: boolean;
  view: string;
  label: string;
  version: string;
}

/** The directory a page sent from the browser would land in. */
export async function fetchExtensionState(): Promise<ExtensionBridgeState> {
  const res = await fetch(`${BASE}/extension/state`);
  return (await ensureOk(res)).json();
}

/* ===== AI / DeepSeek API ===== */

export interface AiConfig {
  configured: boolean;
  source: string | null;
  error?: string;
}

export async function fetchAiConfig(): Promise<AiConfig> {
  const res = await fetch(`${BASE}/ai/config`);
  return (await ensureOk(res)).json();
}

export async function translatePaper(data: {
  key: string;
  title: string;
  abstract: string;
  target_lang?: string;
}): Promise<{ title: string; abstract: string }> {
  const res = await fetch(`${BASE}/ai/translate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function translateText(data: {
  text: string;
  target_lang?: string;
}): Promise<{ translated_text: string }> {
  const res = await fetch(`${BASE}/ai/translate-text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function summarizePaper(data: {
  key: string;
  title: string;
  abstract?: string;
  content?: string;
}): Promise<{ summary: string }> {
  const res = await fetch(`${BASE}/ai/summarize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export interface AiInterpretResult {
  interpretation: string;
  suggestions: string[];
}

export async function interpretPaper(data: {
  key: string;
  title: string;
  abstract?: string;
  detail?: string;
}): Promise<AiInterpretResult> {
  const res = await fetch(`${BASE}/ai/interpret`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function chatAboutPaper(data: {
  key: string;
  title: string;
  abstract?: string;
  history: { role: string; content: string }[];
  question: string;
  mode?: string;
  strict?: boolean;
  attachedText?: string;
  images?: { mime: string; data: string }[]; // base64 images for the vision model
  styleExamples?: string[];
  constraints?: string;
}): Promise<{ answer: string; warning?: string | null }> {
  const res = await fetch(`${BASE}/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function saveAiChat(data: {
  key: string;
  messages: { role: string; content: string }[];
  strict: boolean;
}): Promise<{ status: string }> {
  const res = await fetch(`${BASE}/ai/chat/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function translatePapersBatch(data: {
  keys: string[];
  target_lang?: string;
}): Promise<{
  results: { key: string; title: string; abstract: string }[];
  errors: { key: string; error: string }[];
}> {
  const res = await fetch(`${BASE}/ai/translate-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function fetchAiData(
  key: string,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}/ai/data/${encodeURIComponent(key)}`);
  if (!res.ok) return {};
  return res.json();
}

export async function savePdfNote(data: {
  key: string;
  pageNumber: number;
  selectedText: string;
  translatedText: string;
}): Promise<{ id: string }> {
  const res = await fetch(`${BASE}/ai/pdf-note`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function deletePdfNote(data: {
  key: string;
  noteId: string;
}): Promise<void> {
  const res = await fetch(`${BASE}/ai/pdf-note/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
}

export async function updatePdfNote(data: {
  key: string;
  noteId: string;
  translatedText: string;
}): Promise<void> {
  const res = await fetch(`${BASE}/ai/pdf-note/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
}

/* ===== Notes API ===== */

export async function fetchNotes(key: string): Promise<string> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/notes`);
  const data = await (await ensureOk(res)).json();
  return data.content ?? "";
}

export async function saveNotes(key: string, content: string): Promise<void> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/notes`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  await ensureOk(res);
}

/* ===== Inbox Entry Labels API ===== */

export async function fetchInboxEntryLabels(
  entryId: number,
): Promise<string[]> {
  const res = await fetch(`${BASE}/inbox/entries/${entryId}/labels`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.labels ?? [];
}

export async function saveInboxEntryLabels(
  entryId: number,
  labels: string[],
): Promise<void> {
  const res = await fetch(`${BASE}/inbox/entries/${entryId}/labels`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ labels }),
  });
  await ensureOk(res);
}

/* ===== Inbox Note API ===== */

export async function fetchInboxNote(key: string): Promise<string> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/inbox-note`,
  );
  const data = await (await ensureOk(res)).json();
  return data.content ?? "";
}

export async function saveInboxNote(
  key: string,
  content: string,
): Promise<void> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/inbox-note`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  await ensureOk(res);
}

/* ===== Reindex API ===== */

export interface ReindexProgress {
  status: "idle" | "building" | "ready" | "error";
  total: number;
  current: number;
  percent: number;
  phase: string;
  error: string | null;
  elapsed: number;
}

export async function startReindex(): Promise<{
  status: string;
  progress: ReindexProgress;
}> {
  const res = await fetch(`${BASE}/reindex`, { method: "POST" });
  return (await ensureOk(res)).json();
}

export async function fetchReindexProgress(): Promise<ReindexProgress> {
  const res = await fetch(`${BASE}/reindex/progress`);
  return (await ensureOk(res)).json();
}

// ── Inbox ──────────────────────────────────────────────────────

export interface InboxRulesResponse {
  items: InboxRule[];
}

export async function fetchInboxRules(): Promise<InboxRulesResponse> {
  const res = await fetch(`${BASE}/inbox/rules`);
  return (await ensureOk(res)).json();
}

export async function createInboxRule(data: {
  type: string;
  value: string;
  label_name?: string;
  memo?: string;
}): Promise<{ success: boolean; id: number }> {
  const res = await fetch(`${BASE}/inbox/rules`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function updateInboxRule(
  id: number,
  data: { type: string; value: string; label_name?: string; memo?: string },
): Promise<{ success: boolean }> {
  const res = await fetch(`${BASE}/inbox/rules/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  await ensureOk(res);
  return res.json();
}

export async function deleteInboxRule(
  id: number,
): Promise<{ success: boolean }> {
  const res = await fetch(`${BASE}/inbox/rules/${id}`, { method: "DELETE" });
  return (await ensureOk(res)).json();
}

export interface InboxEntriesResponse {
  items: InboxEntry[];
  total: number;
  all_total: number;
  unread_total: number;
  read_total: number;
  limit: number;
  offset: number;
}

export async function fetchInboxEntries(params?: {
  status?: string;
  query?: string;
  limit?: number;
  offset?: number;
  archived?: string;
  sort_by?: string;
}): Promise<InboxEntriesResponse> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set("status", params.status);
  if (params?.query) qs.set("query", params.query);
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.offset) qs.set("offset", String(params.offset));
  if (params?.archived) qs.set("archived", params.archived);
  if (params?.sort_by) qs.set("sort_by", params.sort_by);
  const res = await fetch(`${BASE}/inbox/entries?${qs}`);
  return (await ensureOk(res)).json();
}

export async function archiveInboxEntry(
  id: number,
): Promise<{ success: boolean; id: number }> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/archive`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await ensureOk(res)).json();
}

export async function unarchiveInboxEntry(
  id: number,
): Promise<{ success: boolean; id: number }> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/unarchive`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await ensureOk(res)).json();
}

export async function fetchInboxEntry(id: number): Promise<InboxEntry> {
  const res = await fetch(`${BASE}/inbox/entries/${id}`);
  return (await ensureOk(res)).json();
}

export async function markInboxEntryRead(
  id: number,
): Promise<{ success: boolean; id: number }> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/mark-read`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await ensureOk(res)).json();
}

export async function restoreInboxEntry(
  id: number,
): Promise<{ success: boolean; id: number }> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await ensureOk(res)).json();
}

export async function addInboxEntryToLibrary(
  id: number,
  note?: string,
): Promise<{
  success: boolean;
  key: string;
  labels?: string[];
  skipped_labels?: string[];
  paper?: Paper;
}> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/add-to-library`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note: note ?? "" }),
  });
  await ensureOk(res);
  return res.json();
}

export async function inboxFetch(data?: {
  since_days?: number | null;
  date_from?: string | null;
  date_to?: string | null;
  rule_ids?: number[];
  force_rescan?: boolean;
}): Promise<{ success: boolean; task_id: string }> {
  const res = await fetch(`${BASE}/inbox/fetch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      since_days: data?.since_days !== undefined ? data.since_days : 1,
      date_from: data?.date_from ?? null,
      date_to: data?.date_to ?? null,
      rule_ids: data?.rule_ids ?? null,
      force_rescan: data?.force_rescan ?? false,
    }),
  });
  await ensureOk(res);
  return res.json();
}

export interface InboxFetchProgress {
  status: "running" | "cancelling" | "cancelled" | "done" | "error";
  logs: string[];
  total_articles: number;
  matched: number;
  skipped_files: number;
  skipped_in_library: number;
  skipped_excluded: number;
  skipped_old: number;
  started_at?: number;
  error?: string;
}

export async function inboxFetchProgress(
  taskId: string,
): Promise<InboxFetchProgress> {
  const res = await fetch(`${BASE}/inbox/fetch-progress/${taskId}`);
  return (await ensureOk(res)).json();
}

export async function inboxFetchCancel(
  taskId: string,
): Promise<{ success: boolean }> {
  const res = await fetch(`${BASE}/inbox/fetch-cancel/${taskId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await ensureOk(res)).json();
}

export async function inboxFetchCleanup(
  taskId: string,
): Promise<{ success: boolean }> {
  const res = await fetch(`${BASE}/inbox/fetch-cleanup/${taskId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return (await ensureOk(res)).json();
}

export async function setPubmedDataDir(
  dir: string,
): Promise<{ success: boolean; pubmed_data_dir: string }> {
  const res = await fetch(`${BASE}/config/pubmed-data-dir`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pubmed_data_dir: dir }),
  });
  return (await ensureOk(res)).json();
}

export async function setInboxMaxAge(
  years: number,
): Promise<{ success: boolean; max_age_years: number }> {
  const res = await fetch(`${BASE}/config/inbox-max-age`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_age_years: years }),
  });
  return (await ensureOk(res)).json();
}

export async function fetchInboxStats(): Promise<{
  total: number;
  unread: number;
  inbox_total: number;
  archived_total: number;
}> {
  const res = await fetch(`${BASE}/inbox/stats`);
  return (await ensureOk(res)).json();
}

export async function inboxLoadProgress(): Promise<{
  loaded: boolean;
  warming_up: boolean;
}> {
  const res = await fetch(`${BASE}/inbox/load-progress`);
  return (await ensureOk(res)).json();
}

export async function translateInboxTitle(
  id: number,
  title: string,
): Promise<{ translated_title: string }> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/translate-title`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  return (await ensureOk(res)).json();
}

export async function translateInboxAbstract(
  id: number,
  abstract: string,
): Promise<{ translated_abstract: string }> {
  const res = await fetch(`${BASE}/inbox/entries/${id}/translate-abstract`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ abstract }),
  });
  return (await ensureOk(res)).json();
}

export async function fetchScanRecords(): Promise<{
  items: Array<{
    source: string;
    scanned_at: string;
    num_articles: number;
    num_matched: number;
    success: number;
  }>;
}> {
  const res = await fetch(`${BASE}/inbox/scan-records`);
  return (await ensureOk(res)).json();
}

export interface DownloadResult {
  status: "ok" | "auth_required" | "error";
  files: { name: string; source: string; label: string }[];
  auth_url?: { url: string; source: string; label: string };
  message: string;
  errors?: string[];
}

/* ===== Citation graph ===== */

/**
 * Find the library paper identified by a PMID or DOI.
 *
 * Returns ``null`` when no paper in the library matches (HTTP 404); throws on
 * other errors.
 */
export async function locatePaper(params: {
  pmid?: string;
  doi?: string;
}): Promise<Paper | null> {
  const search = new URLSearchParams();
  if (params.pmid) search.set("pmid", params.pmid);
  if (params.doi) search.set("doi", params.doi);

  const res = await fetch(`${BASE}/citations/locate?${search}`);
  if (res.status === 404) return null;
  await ensureOk(res);

  const data = await res.json();
  return data.paper ?? null;
}

/** Read the stored references/citations for a library paper. */
export async function fetchCitationRelations(
  key: string,
): Promise<CitationRelations> {
  const res = await fetch(`${BASE}/citations/${encodeURIComponent(key)}`);
  return (await ensureOk(res)).json();
}

/** Fetch fresh relations for a library paper from Semantic Scholar. */
export async function refreshCitationRelations(
  key: string,
): Promise<CitationRelations> {
  const res = await fetch(
    `${BASE}/citations/${encodeURIComponent(key)}/refresh`,
    { method: "POST" },
  );
  await ensureOk(res);
  return res.json();
}

/** Progress snapshot of the library-wide citation refresh. */
export interface CitationRefreshProgress {
  status: "idle" | "building" | "ready" | "error";
  total: number;
  current: number;
  percent: number;
  phase: string;
  error: string | null;
  elapsed: number;
  updated: number;
  skipped: number;
  failed: number;
  last_error: string | null;
}

/**
 * Start refreshing the citation graph for every paper with an identifier.
 *
 * Without ``force`` papers that already have stored relations are skipped.
 */
export async function startCitationRefresh(force = false): Promise<{
  status: string;
  progress: CitationRefreshProgress;
}> {
  const res = await fetch(`${BASE}/citations/refresh-all?force=${force}`, {
    method: "POST",
  });
  return (await ensureOk(res)).json();
}

export async function fetchCitationRefreshProgress(): Promise<CitationRefreshProgress> {
  const res = await fetch(`${BASE}/citations/refresh-all/progress`);
  return (await ensureOk(res)).json();
}

/** Ask the running refresh to stop after the current paper. */
export async function cancelCitationRefresh(): Promise<{ status: string }> {
  const res = await fetch(`${BASE}/citations/refresh-all/cancel`, {
    method: "POST",
  });
  return (await ensureOk(res)).json();
}

/** Scan the library for papers that refer to the same work. */
export async function fetchDuplicates(
  includeDismissed = false,
): Promise<DuplicateScanResult> {
  const query = includeDismissed ? "?include_dismissed=true" : "";
  const res = await fetch(`${BASE}/papers/duplicates${query}`);
  return (await ensureOk(res)).json();
}

/** Mark a reviewed group as "not a duplicate" so it stops being listed. */
export async function dismissDuplicates(
  keys: string[],
): Promise<{ dismissed: { keys: string[]; dismissed_at: string } }> {
  const res = await fetch(`${BASE}/papers/duplicates/dismiss`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys }),
  });
  return (await ensureOk(res)).json();
}

/** Restore a group that was marked "not a duplicate". */
export async function undismissDuplicates(
  keys: string[],
): Promise<{ undismissed: boolean }> {
  const res = await fetch(`${BASE}/papers/duplicates/undismiss`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys }),
  });
  return (await ensureOk(res)).json();
}

/** Resolve each member's identifiers and propose field corrections. */
export async function verifyDuplicates(
  keys: string[],
): Promise<DuplicateVerifyResult> {
  const res = await fetch(`${BASE}/papers/duplicates/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys }),
  });
  return (await ensureOk(res)).json();
}

/** Apply one identifier correction suggested by `verifyDuplicates`. */
export async function applyIdentifierCorrection(payload: {
  key: string;
  field: string;
  value: string;
}): Promise<{ key: string; field: string; value: string }> {
  const res = await fetch(`${BASE}/papers/duplicates/verify/apply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await ensureOk(res)).json();
}

/** Load every source's fields/files/AI data plus a suggested merge result. */
export async function fetchDuplicatePlan(
  keys: string[],
): Promise<DuplicateMergePlan> {
  const res = await fetch(`${BASE}/papers/duplicates/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys }),
  });
  return (await ensureOk(res)).json();
}

/** Create a new merged paper and move the sources to trash. */
export async function mergeDuplicates(
  payload: DuplicateMergePayload,
): Promise<DuplicateMergeResult> {
  const res = await fetch(`${BASE}/papers/duplicates/merge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return (await ensureOk(res)).json();
}

/** Merge several high-confidence groups with the backend's suggested values. */
export async function mergeDuplicateBatch(
  groups: string[][],
): Promise<DuplicateBatchResult> {
  const res = await fetch(`${BASE}/papers/duplicates/merge-batch`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ groups }),
  });
  return (await ensureOk(res)).json();
}

/* ===== UI presentation channel ===== */

/** Report the renderer's current state (also acts as a heartbeat). */
export async function reportUiState(state: UiSnapshot): Promise<void> {
  const res = await fetch(`${BASE}/ui/state`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state),
  });
  await ensureOk(res);
}

/** Long-poll for the next UI command; `null` on timeout. */
export async function pollUiCommand(
  waitSeconds = 20,
): Promise<UiCommand | null> {
  const res = await fetch(`${BASE}/ui/commands/next?wait=${waitSeconds}`);
  const body = await (await ensureOk(res)).json();
  return (body.command as UiCommand | null) ?? null;
}

/** Report the result of a UI command. */
export async function completeUiCommand(
  id: string,
  payload: { ok: boolean; result?: unknown; error?: unknown },
): Promise<void> {
  const res = await fetch(
    `${BASE}/ui/commands/${encodeURIComponent(id)}/result`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  await ensureOk(res);
}
