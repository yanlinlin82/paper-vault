import type {
  AnnotationStore,
  FileInfo,
  LabelInfo,
  Paper,
  Stats,
} from "./types";

// In Electron (production), the API URL is provided by the preload script.
// In browser/Vite dev, fall back to /api (proxied by Vite).
const BASE = (window as any).electronAPI?.apiUrl || "/api";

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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchPaper(key: string): Promise<Paper | null> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}`);
  if (!res.ok) return null;
  return res.json();
}

export async function fetchCalendarCounts(
  year?: number,
): Promise<Record<string, number>> {
  const params = year ? `?year=${year}` : "";
  const res = await fetch(`${BASE}/papers/calendar${params}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchStats(): Promise<Stats> {
  const res = await fetch(`${BASE}/stats`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function downloadPdf(key: string): Promise<DownloadResult> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/download`,
    { method: "POST" },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function batchDownloadPdfs(
  keys: string[],
): Promise<Record<string, DownloadResult>> {
  const res = await fetch(`${BASE}/papers/batch-download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keys }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function uploadFile(
  key: string,
  file: File,
  displayName?: string,
  description?: string,
): Promise<{ status: string; name: string; size: number }> {
  const form = new FormData();
  form.append("file", file);
  if (displayName) form.append("display_name", displayName);
  if (description) form.append("description", description);
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/files`, {
    method: "POST",
    body: form,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function deleteFile(key: string, filename: string): Promise<void> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/files/${encodeURIComponent(filename)}`,
    { method: "DELETE" },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export function fileUrl(key: string, filename: string): string {
  return `${BASE}/files/${encodeURIComponent(key)}/${encodeURIComponent(filename)}`;
}

export async function touchPaper(key: string): Promise<void> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/touch`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function trashPaper(key: string): Promise<{ key: string }> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/trash`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function restorePaper(key: string): Promise<{ key: string }> {
  const res = await fetch(`${BASE}/trash/${encodeURIComponent(key)}/restore`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function deletePaperPermanently(key: string): Promise<void> {
  const res = await fetch(`${BASE}/trash/${encodeURIComponent(key)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

export async function fetchTrashedPapers(): Promise<Paper[]> {
  const res = await fetch(`${BASE}/trash`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchTrashStats(): Promise<{ total: number }> {
  const res = await fetch(`${BASE}/trash/stats`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function lookupPaper(id: string): Promise<Paper> {
  const res = await fetch(`${BASE}/papers/lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function createPaper(data: {
  key: string;
  entry_type: string;
  fields: Record<string, string>;
  raw_bib: string;
  download_pdf?: boolean;
}): Promise<Paper> {
  const res = await fetch(`${BASE}/papers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function updatePaper(
  key: string,
  data: { entry_type?: string; fields: Record<string, string> },
): Promise<Paper> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function emptyTrash(): Promise<void> {
  const res = await fetch(`${BASE}/trash/empty`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
  // no annotations exist, so !res.ok is a genuine error.
  if (!res.ok) return { formatVersion: 1, annotations: [] };
  return res.json();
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function createLabel(name: string): Promise<void> {
  const res = await fetch(`${BASE}/labels`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
}

export async function deleteLabel(name: string): Promise<void> {
  const res = await fetch(`${BASE}/labels/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
}

export async function addPaperLabel(
  key: string,
  label: string,
): Promise<string[]> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/labels/${encodeURIComponent(label)}`,
    { method: "POST" },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  return data.labels;
}

export async function removePaperLabel(
  key: string,
  label: string,
): Promise<string[]> {
  const res = await fetch(
    `${BASE}/papers/${encodeURIComponent(key)}/labels/${encodeURIComponent(label)}`,
    { method: "DELETE" },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  const data = await res.json();
  return data.labels;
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function removeStar(key: string): Promise<void> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/star`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
}

export interface AppConfig {
  localDataDir: string;
  localDataDirHost: string;
  canOpenFolder: boolean;
  version: string;
}

let _configCache: AppConfig | null = null;

export async function fetchConfig(): Promise<AppConfig> {
  if (_configCache) return _configCache;
  const res = await fetch(`${BASE}/config`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data: AppConfig = await res.json();
  _configCache = data;
  return data;
}

/* ===== AI / DeepSeek API ===== */

export interface AiConfig {
  configured: boolean;
  source: string | null;
  error?: string;
}

export async function fetchAiConfig(): Promise<AiConfig> {
  const res = await fetch(`${BASE}/ai/config`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function chatAboutPaper(data: {
  key: string;
  title: string;
  abstract?: string;
  history: { role: string; content: string }[];
  question: string;
}): Promise<{ answer: string }> {
  const res = await fetch(`${BASE}/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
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
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

export async function fetchAiData(
  key: string,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${BASE}/ai/data/${encodeURIComponent(key)}`);
  if (!res.ok) return {};
  return res.json();
}

/* ===== Notes API ===== */

export async function fetchNotes(key: string): Promise<string> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}/notes`);
  if (!res.ok) return "";
  const data = await res.json();
  return data.content ?? "";
}

export async function saveNotes(key: string, content: string): Promise<void> {
  await fetch(`${BASE}/papers/${encodeURIComponent(key)}/notes`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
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
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchReindexProgress(): Promise<ReindexProgress> {
  const res = await fetch(`${BASE}/reindex/progress`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export interface DownloadResult {
  status: "ok" | "auth_required" | "error";
  files: { name: string; source: string; label: string }[];
  auth_url?: { url: string; source: string; label: string };
  message: string;
  errors?: string[];
}
