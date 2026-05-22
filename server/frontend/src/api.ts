import type { Paper, Stats } from './types';

const BASE = '/api';

export async function fetchPapers(params?: {
  query?: string;
  year?: string;
  author?: string;
  title?: string;
}): Promise<Paper[]> {
  const search = new URLSearchParams();
  if (params?.query) search.set('query', params.query);
  if (params?.year) search.set('year', params.year);
  if (params?.author) search.set('author', params.author);
  if (params?.title) search.set('title', params.title);
  const qs = search.toString();
  const url = `${BASE}/papers${qs ? '?' + qs : ''}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchPaper(key: string): Promise<Paper | null> {
  const res = await fetch(`${BASE}/papers/${encodeURIComponent(key)}`);
  if (!res.ok) return null;
  return res.json();
}

export async function fetchStats(): Promise<Stats> {
  const res = await fetch(`${BASE}/stats`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function attachmentUrl(key: string, filename: string): string {
  return `${BASE}/attachments/${encodeURIComponent(key)}/${encodeURIComponent(filename)}`;
}
