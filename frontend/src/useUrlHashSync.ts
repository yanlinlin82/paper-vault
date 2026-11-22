import { useEffect, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { buildHash, parseHash } from "./urlState";
import type { View } from "./urlState";

export interface UrlHashSyncParams {
  view: View;
  filterYear: string | null;
  filterType: string | null;
  filterLabel: string[];
  filterPreset: string | null;
  selectedKey: string | null;
  setView: Dispatch<SetStateAction<View>>;
  setFilterYear: Dispatch<SetStateAction<string | null>>;
  setFilterType: Dispatch<SetStateAction<string | null>>;
  setFilterPreset: Dispatch<SetStateAction<string | null>>;
  setSelectedKey: Dispatch<SetStateAction<string | null>>;
  setFilterLabel: Dispatch<SetStateAction<string[]>>;
  setFullTextQuery: Dispatch<SetStateAction<string>>;
  setDateFrom: Dispatch<SetStateAction<string | null>>;
  setDateTo: Dispatch<SetStateAction<string | null>>;
}

/**
 * Bi-directional sync between the app state and `window.location.hash`.
 *
 * The two refs guard the feedback loop: a hash change caused by the app itself
 * (pagination moving `selectedKey`) must not clear unrelated state, while a
 * real browser back/forward navigation clears the query, dates and multi-label
 * filter.
 */
export function useUrlHashSync(params: UrlHashSyncParams) {
  const syncingFromHash = useRef(false);
  const appChangedHash = useRef(false);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  // Hash → state (browser back/forward).
  useEffect(() => {
    const onHashChange = () => {
      const p = paramsRef.current;
      syncingFromHash.current = true;
      const u = parseHash();
      p.setView(u.view);
      p.setFilterYear(u.filterYear);
      p.setFilterType(u.filterType);
      p.setFilterPreset(u.filterPreset);
      p.setSelectedKey(u.selectedKey);
      // Only clear non-hash state on real browser navigation, not when the app
      // itself changed the hash (e.g. selectedKey during pagination).
      if (!appChangedHash.current) {
        p.setFilterLabel(u.filterLabel ? [u.filterLabel] : []);
        p.setFullTextQuery("");
        p.setDateFrom(null);
        p.setDateTo(null);
      }
      appChangedHash.current = false;
      syncingFromHash.current = false;
    };

    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // State → hash (user actions).
  useEffect(() => {
    if (syncingFromHash.current) return;
    const hash = buildHash({
      view: params.view,
      filterYear: params.filterYear,
      filterType: params.filterType,
      filterLabel: params.filterLabel[0] || null,
      filterPreset: params.filterPreset,
      selectedKey: params.selectedKey,
    });
    if (window.location.hash !== hash) {
      appChangedHash.current = true;
      window.location.hash = hash;
    }
  }, [
    params.view,
    params.filterYear,
    params.filterType,
    params.filterLabel,
    params.filterPreset,
    params.selectedKey,
  ]);
}
