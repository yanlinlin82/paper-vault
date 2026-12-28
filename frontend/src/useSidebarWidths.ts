import { useCallback, useEffect, useRef, useState } from "react";
import { loadNumber } from "./appUtils";
import { loadUiStateValue, saveUiStateValue } from "./uiStatePrefs";

const KEY_SIDEBAR = "paper-vault:sidebarWidth";
const KEY_PAPER_SIDEBAR = "paper-vault:paperSidebarWidth";
const KEY_PAPER_SIDEBAR_OPEN = "paper-vault:paperSidebarOpen";
const KEY_LAST_PAPER_SIDEBAR = "paper-vault:lastPaperSidebarWidth";

// Shared UI-state keys (ui-state.json is the same for dev and packaged runs).
const UI_KEY_SIDEBAR = "sidebar-width";
const UI_KEY_PAPER_SIDEBAR = "paper-sidebar-width";
const UI_KEY_PAPER_SIDEBAR_OPEN = "paper-sidebar-open";
const UI_KEY_LAST_PAPER_SIDEBAR = "last-paper-sidebar-width";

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

function toFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function toBoolean(raw: unknown): boolean | null {
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
  return null;
}

function saveLocal(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* ignore quota / disabled storage */
  }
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
 * Sidebar widths, persisted to Electron's UI state with localStorage as the
 * fallback.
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
  const [restored, setRestored] = useState(false);

  // Restore from Electron UI state (wins over localStorage). Persist effects
  // stay quiet until this resolves so stale local values cannot overwrite the
  // shared ones on mount.
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadUiStateValue(UI_KEY_SIDEBAR),
      loadUiStateValue(UI_KEY_PAPER_SIDEBAR),
      loadUiStateValue(UI_KEY_PAPER_SIDEBAR_OPEN),
      loadUiStateValue(UI_KEY_LAST_PAPER_SIDEBAR),
    ]).then(([uiSidebar, uiPaperSidebar, uiOpen, uiLast]) => {
      if (cancelled) return;

      const savedSidebar = toFiniteNumber(uiSidebar);
      if (savedSidebar !== null) setSidebarWidth(savedSidebar);

      const savedLast = toFiniteNumber(uiLast);
      if (savedLast !== null) lastPaperSidebarWidth.current = savedLast;

      const savedOpen = toBoolean(uiOpen);
      const savedPaperSidebar = toFiniteNumber(uiPaperSidebar);
      if (savedPaperSidebar !== null) {
        if (savedPaperSidebar === 0) {
          const width = clampPaperSidebarWidth(
            savedLast ?? DEFAULT_PAPER_SIDEBAR_WIDTH,
          );
          lastPaperSidebarWidth.current = width;
          setPaperSidebarWidth(width);
          setPaperSidebarOpen(false);
        } else {
          setPaperSidebarWidth(clampPaperSidebarWidth(savedPaperSidebar));
          if (savedOpen !== null) setPaperSidebarOpen(savedOpen);
        }
      } else if (savedOpen !== null) {
        setPaperSidebarOpen(savedOpen);
      }

      setRestored(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    saveLocal(KEY_SIDEBAR, String(sidebarWidth));
    if (restored) saveUiStateValue(UI_KEY_SIDEBAR, sidebarWidth);
  }, [sidebarWidth, restored]);

  useEffect(() => {
    saveLocal(KEY_PAPER_SIDEBAR, String(paperSidebarWidth));
    if (restored) saveUiStateValue(UI_KEY_PAPER_SIDEBAR, paperSidebarWidth);
  }, [paperSidebarWidth, restored]);

  useEffect(() => {
    saveLocal(KEY_PAPER_SIDEBAR_OPEN, String(paperSidebarOpen));
    if (restored) saveUiStateValue(UI_KEY_PAPER_SIDEBAR_OPEN, paperSidebarOpen);
  }, [paperSidebarOpen, restored]);

  const rememberPaperSidebarWidth = useCallback((width: number) => {
    lastPaperSidebarWidth.current = width;
    saveLocal(KEY_LAST_PAPER_SIDEBAR, String(width));
    saveUiStateValue(UI_KEY_LAST_PAPER_SIDEBAR, width);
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
