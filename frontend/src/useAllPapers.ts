import { useCallback, useEffect, useRef, useState } from "react";
import { fetchPapers } from "./api";
import type { Paper } from "./types";

/**
 * Unfiltered paper cache used for tab titles and metadata lookups.
 *
 * Business code updates it directly with ``setAllPapers``; this hook only
 * owns the state, the live ref and the initial 2000-item fetch.
 */
export function useAllPapers() {
  const [allPapers, setAllPapers] = useState<Paper[]>([]);
  const allPapersRef = useRef(allPapers);

  useEffect(() => {
    allPapersRef.current = allPapers;
  }, [allPapers]);

  const loadAllPapers = useCallback(async (): Promise<Paper[] | null> => {
    try {
      // Load a generous initial batch for tab metadata lookups.
      const result = await fetchPapers({ limit: 2000, offset: 0 });
      setAllPapers(result.items);
      return result.items;
    } catch (e) {
      console.error("Failed to load all papers:", e);
      return null;
    }
  }, []);

  return { allPapers, setAllPapers, allPapersRef, loadAllPapers };
}
