import { displayFiles } from "./paperDetailUtils";
import type { OpenTabInfo, Paper } from "./types";

/**
 * Merge refreshed list data into a cached tab without letting the list API's
 * `(files)` placeholder replace a real attachment list.
 */
export function mergeTabPaper(tab: OpenTabInfo, listPaper: Paper): OpenTabInfo {
  const tabFiles = displayFiles(tab.paper?.files);
  const listFiles = displayFiles(listPaper.files);
  const files = tabFiles.length > 0 ? tabFiles : listFiles;
  return {
    ...tab,
    title: listPaper.title || tab.title,
    paper: tab.paper
      ? { ...tab.paper, ...listPaper, files }
      : { ...listPaper, files },
  };
}

/**
 * Resolve a paper for `open_paper`: use the cached list entry immediately,
 * otherwise fetch its full detail. Fetch failures are treated as missing so
 * the caller can fall back to locating the paper.
 */
export async function resolveOpenPaper(
  key: string,
  cached: Paper | undefined,
  fetchPaperFn: (key: string) => Promise<Paper | null>,
): Promise<Paper | null> {
  if (cached) return cached;
  try {
    return await fetchPaperFn(key);
  } catch {
    return null;
  }
}
