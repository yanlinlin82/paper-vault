import { useCallback, useEffect, useRef, useState } from "react";
import { loadNumber } from "./appUtils";

const KEY_SIDEBAR = "paper-vault:sidebarWidth";
const KEY_PAPER_SIDEBAR = "paper-vault:paperSidebarWidth";
const KEY_PAPER_SIDEBAR_OPEN = "paper-vault:paperSidebarOpen";
const KEY_LAST_PAPER_SIDEBAR = "paper-vault:lastPaperSidebarWidth";

const DEFAULT_PAPER_SIDEBAR_WIDTH = 380;
const MIN_PAPER_SIDEBAR_WIDTH = 300;

/** Clamp the paper sidebar width to [300, 50% of the viewport]. */
export function clampPaperSidebarWidth(
  width: number,
  viewportWidth: number = typeof window !== "undefined" ? window.innerWidth : 1024,
): number {
  const maxWidth = Math.round(viewportWidth * 0.5);
  return Math.max(MIN_PAPER_SIDEBAR_WIDTH, Math.min(width, maxWidth));
}

function loadBoolean(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    if (value === "true") return true;
    if (value === "false") return false;
  } catch {
    /* ignore */
  }
  return fallback;
}

type InitialPaperSidebarState = {
  open: boolean;
  width: number;
  lastWidth: number;
};

function loadInitialPaperSidebarState(): InitialPaperSidebarState {
  const storedWidth = loadNumber(
    KEY_PAPER_SIDEBAR,
    DEFAULT_PAPER_SIDEBAR_WIDTH,
  );
  const storedLastWidth = loadNumber(
    KEY_LAST_PAPER_SIDEBAR,
    DEFAULT_PAPER_SIDEBAR_WIDTH,
  );

  // Legacy storage encoded a collapsed sidebar as a width of 0.
  if (storedWidth === 0) {
    const restoredWidth = clampPaperSidebarWidth(storedLastWidth);
    return { open: false, width: restoredWidth, lastWidth: restoredWidth };
  }

  return {
    open: loadBoolean(KEY_PAPER_SIDEBAR_OPEN, true),
    width: storedWidth,
    lastWidth: storedLastWidth,
  };
}

/**
 * Sidebar widths, persisted to localStorage.
 *
 * ``paperSidebarOpen`` tracks the paper-detail sidebar explicitly while
 * ``lastPaperSidebarWidth`` remembers the width before closing so that
 * reopening restores and clamps the old size.
 */
export function useSidebarWidths() {
  const [initialPaperSidebar] = useState(loadInitialPaperSidebarState);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    loadNumber(KEY_SIDEBAR, 220),
  );
  const [paperSidebarWidth, setPaperSidebarWidth] = useState(
    initialPaperSidebar.width,
  );
  const [paperSidebarOpen, setPaperSidebarOpen] = useState(
    initialPaperSidebar.open,
  );
  const lastPaperSidebarWidth = useRef(initialPaperSidebar.lastWidth);

  useEffect(() => {
    localStorage.setItem(KEY_SIDEBAR, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem(KEY_PAPER_SIDEBAR, String(paperSidebarWidth));
  }, [paperSidebarWidth]);

  useEffect(() => {
    localStorage.setItem(KEY_PAPER_SIDEBAR_OPEN, String(paperSidebarOpen));
  }, [paperSidebarOpen]);

  const rememberPaperSidebarWidth = useCallback((width: number) => {
    lastPaperSidebarWidth.current = width;
    localStorage.setItem(KEY_LAST_PAPER_SIDEBAR, String(width));
  }, []);

  const closePaperSidebar = useCallback(() => {
    if (paperSidebarWidth > 0) {
      rememberPaperSidebarWidth(paperSidebarWidth);
    }
    setPaperSidebarOpen(false);
  }, [paperSidebarWidth, rememberPaperSidebarWidth]);

  const openPaperSidebar = useCallback(() => {
    if (!paperSidebarOpen) {
      setPaperSidebarWidth(
        clampPaperSidebarWidth(lastPaperSidebarWidth.current),
      );
    }
    setPaperSidebarOpen(true);
  }, [paperSidebarOpen]);

  const togglePaperSidebar = useCallback(() => {
    if (paperSidebarOpen) {
      closePaperSidebar();
    } else {
      openPaperSidebar();
    }
  }, [closePaperSidebar, openPaperSidebar, paperSidebarOpen]);

  return {
    sidebarWidth,
    setSidebarWidth,
    paperSidebarWidth,
    setPaperSidebarWidth,
    paperSidebarOpen,
    openPaperSidebar,
    closePaperSidebar,
    togglePaperSidebar,
    lastPaperSidebarWidth,
    rememberPaperSidebarWidth,
  };
}
