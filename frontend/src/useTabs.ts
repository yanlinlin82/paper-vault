import { useEffect, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import {
  loadActiveTabId,
  loadOpenTabs,
  saveActiveTabId,
  saveOpenTabs,
} from "./appUtils";
import type { OpenTabInfo } from "./types";

export interface TabsState {
  openTabs: OpenTabInfo[];
  setOpenTabs: Dispatch<SetStateAction<OpenTabInfo[]>>;
  activeTabId: string;
  setActiveTabId: Dispatch<SetStateAction<string>>;
  /** Live mirror for stable callbacks that need the current keys. */
  openTabsRef: MutableRefObject<OpenTabInfo[]>;
}

/**
 * Open paper tabs and the active tab, restored from and persisted to
 * localStorage. Tab operations themselves stay with the caller.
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

  const openTabsRef = useRef(openTabs);
  useEffect(() => {
    openTabsRef.current = openTabs;
  }, [openTabs]);

  useEffect(() => {
    saveOpenTabs(openTabs);
  }, [openTabs]);

  useEffect(() => {
    saveActiveTabId(activeTabId);
  }, [activeTabId]);

  return { openTabs, setOpenTabs, activeTabId, setActiveTabId, openTabsRef };
}
