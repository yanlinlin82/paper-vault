import { useEffect, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import {
  loadActiveTabId,
  loadOpenTabs,
  saveActiveTabId,
  saveOpenTabs,
} from "./appUtils";
import type { OpenTabInfo } from "./types";

export const OPEN_TABS_KEY = "open-tabs";
export const ACTIVE_TAB_KEY = "active-tab-id";

export interface TabsState {
  openTabs: OpenTabInfo[];
  setOpenTabs: Dispatch<SetStateAction<OpenTabInfo[]>>;
  activeTabId: string;
  setActiveTabId: Dispatch<SetStateAction<string>>;
  /** Live mirror for stable callbacks that need the current keys. */
  openTabsRef: MutableRefObject<OpenTabInfo[]>;
  /** True once localStorage/Electron UI-state restoration has resolved. */
  restored: boolean;
}

/** Parse IPC tab state; null means no usable saved state. */
function parseIpcTabs(saved: unknown): OpenTabInfo[] | null {
  if (!Array.isArray(saved)) return null;
  const tabs: OpenTabInfo[] = [];
  for (const item of saved) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.key !== "string" || record.key.length === 0) continue;
    const title =
      typeof record.title === "string" && record.title.length > 0
        ? record.title
        : record.key;
    tabs.push({
      ...(record as unknown as OpenTabInfo),
      key: record.key,
      title,
    });
  }
  return tabs;
}

function parseIpcActive(saved: unknown): string | null {
  return typeof saved === "string" && saved.length > 0 ? saved : null;
}

/**
 * Open paper tabs and the active tab, restored from and persisted to
 * Electron UI state with localStorage as the fallback. Tab operations
 * themselves stay with the caller.
 */
export function useTabs(initialSelectedKey: string | null): TabsState {
  const [openTabs, setOpenTabs] = useState<OpenTabInfo[]>(() => {
    return loadOpenTabs() as OpenTabInfo[];
  });

  const [activeTabId, setActiveTabId] = useState<string>(() => {
    // Prefer the tab that was active when the app last closed, so restarting
    // restores the exact view (including the library tab). Fall back to the
    // URL hash (the last-viewed paper) only when no saved tab is available.
    const savedActive = loadActiveTabId();
    if (savedActive === "library") return "library";
    if (savedActive && openTabs.some((t) => t.key === savedActive)) {
      return savedActive;
    }
    return openTabs.some((t) => t.key === initialSelectedKey)
      ? (initialSelectedKey as string)
      : "library";
  });

  const [restored, setRestored] = useState(false);

  const initialSelectedKeyRef = useRef(initialSelectedKey);
  const mountedTabsRef = useRef<OpenTabInfo[]>(openTabs);
  const mountedSavedActiveRef = useRef<string | null>(loadActiveTabId());

  const openTabsRef = useRef(openTabs);
  useEffect(() => {
    openTabsRef.current = openTabs;
  }, [openTabs]);

  // Restore from Electron's persistent UI state, which wins over localStorage.
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.loadUiState) {
      setRestored(true);
      return;
    }

    let cancelled = false;
    const loadKey = (key: string): Promise<unknown> => {
      try {
        return Promise.resolve(api.loadUiState?.(key)).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    };

    Promise.all([loadKey(OPEN_TABS_KEY), loadKey(ACTIVE_TAB_KEY)]).then(
      ([rawTabs, rawActive]) => {
        if (cancelled) return;

        const ipcTabs = parseIpcTabs(rawTabs);
        const ipcActive = parseIpcActive(rawActive);
        const nextTabs = ipcTabs ?? mountedTabsRef.current;

        const isValidActive = (id: string | null): id is string =>
          id === "library" ||
          (id !== null && nextTabs.some((t) => t.key === id));

        const mountedSavedActive = mountedSavedActiveRef.current;
        const selectedKey = initialSelectedKeyRef.current;
        let nextActive = "library";
        if (isValidActive(ipcActive)) {
          nextActive = ipcActive;
        } else if (isValidActive(mountedSavedActive)) {
          nextActive = mountedSavedActive;
        } else if (
          selectedKey &&
          nextTabs.some((t) => t.key === selectedKey)
        ) {
          nextActive = selectedKey;
        }

        setOpenTabs(nextTabs);
        setActiveTabId(nextActive);
        setRestored(true);
      },
    );

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!restored) return;
    saveOpenTabs(openTabs);
    try {
      window.electronAPI?.saveUiState?.(OPEN_TABS_KEY, openTabs)?.catch(() => {});
    } catch {
      /* ignore */
    }
  }, [openTabs, restored]);

  useEffect(() => {
    if (!restored) return;
    saveActiveTabId(activeTabId);
    try {
      window.electronAPI
        ?.saveUiState?.(ACTIVE_TAB_KEY, activeTabId)
        ?.catch(() => {});
    } catch {
      /* ignore */
    }
  }, [activeTabId, restored]);

  return {
    openTabs,
    setOpenTabs,
    activeTabId,
    setActiveTabId,
    openTabsRef,
    restored,
  };
}
