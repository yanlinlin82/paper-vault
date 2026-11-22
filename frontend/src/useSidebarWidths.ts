import { useCallback, useEffect, useRef, useState } from "react";
import { loadNumber } from "./appUtils";

const KEY_SIDEBAR = "paper-vault:sidebarWidth";
const KEY_PAPER_SIDEBAR = "paper-vault:paperSidebarWidth";
const KEY_LAST_PAPER_SIDEBAR = "paper-vault:lastPaperSidebarWidth";

/**
 * Sidebar widths, persisted to localStorage.
 *
 * ``lastPaperSidebarWidth`` remembers the width before collapsing the
 * paper-detail sidebar to zero, so toggling it back restores the old size.
 */
export function useSidebarWidths() {
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    loadNumber(KEY_SIDEBAR, 220),
  );
  const [paperSidebarWidth, setPaperSidebarWidth] = useState(() =>
    loadNumber(KEY_PAPER_SIDEBAR, 380),
  );
  const lastPaperSidebarWidth = useRef(
    loadNumber(KEY_LAST_PAPER_SIDEBAR, 380),
  );

  useEffect(() => {
    localStorage.setItem(KEY_SIDEBAR, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem(KEY_PAPER_SIDEBAR, String(paperSidebarWidth));
  }, [paperSidebarWidth]);

  const rememberPaperSidebarWidth = useCallback((width: number) => {
    lastPaperSidebarWidth.current = width;
    localStorage.setItem(KEY_LAST_PAPER_SIDEBAR, String(width));
  }, []);

  return {
    sidebarWidth,
    setSidebarWidth,
    paperSidebarWidth,
    setPaperSidebarWidth,
    lastPaperSidebarWidth,
    rememberPaperSidebarWidth,
  };
}
