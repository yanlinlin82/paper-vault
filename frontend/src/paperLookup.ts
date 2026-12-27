import type { Paper } from "./types";

/**
 * Look up a paper by key across the capped `allPapers` cache and the current
 * page of results. A selected paper outside the cache is still found in
 * `papers`.
 */
export function findPaperByKey(
  key: string,
  allPapers: Paper[],
  papers: Paper[],
): Paper | undefined {
  return (
    allPapers.find((p) => p.key === key) || papers.find((p) => p.key === key)
  );
}
