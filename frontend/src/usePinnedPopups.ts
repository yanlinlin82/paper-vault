import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { parseJsonArray } from "./appUtils";
import { loadUiStateValue, saveUiStateValue } from "./uiStatePrefs";

/** One pinned translation popup, positioned in viewport coordinates. */
export interface PinnedPopupData {
  id: string;
  pageNumber: number;
  selectedText: string;
  translatedText: string;
  x: number;
  y: number;
  tab: "original" | "translation";
}

interface DragState {
  dragging: boolean;
  startX: number;
  startY: number;
  startLeft: number;
  startTop: number;
}

export interface PinnedPopups {
  pinnedPopups: PinnedPopupData[];
  add: (pin: PinnedPopupData) => void;
  remove: (id: string) => void;
  setTab: (id: string, tab: PinnedPopupData["tab"]) => void;
  /** Returns the `mousedown` handler that begins dragging that popup. */
  startDrag: (id: string) => (e: ReactMouseEvent) => void;
}

/**
 * Pinned translation popups for one PDF, persisted to localStorage.
 *
 * Every mutation goes through `update()`, which writes the new list back, so a
 * caller cannot change the list and forget to persist it. The restore path is
 * the only writer that intentionally leaves storage untouched.
 */
export function usePinnedPopups(pinnedKey: string): PinnedPopups {
  const [pinnedPopups, setPinnedPopups] = useState<PinnedPopupData[]>([]);
  const dragStateRef = useRef<Record<string, DragState>>({});

  // Replace the list on key change, including with an empty one: switching
  // files must not leave the previous PDF's pins on screen. The shared
  // UI-state value (when present) wins over the localStorage fallback.
  useEffect(() => {
    let cancelled = false;
    const local = parseJsonArray(localStorage.getItem(pinnedKey)).filter(
      (item): item is PinnedPopupData =>
        typeof item === "object" && item !== null,
    );
    setPinnedPopups(local);

    void loadUiStateValue(pinnedKey).then((saved) => {
      if (cancelled) return;
      if (!Array.isArray(saved)) {
        // No shared list yet: seed it so dev and packaged runs converge.
        saveUiStateValue(pinnedKey, local);
        return;
      }
      const pins = saved.filter(
        (item): item is PinnedPopupData =>
          typeof item === "object" && item !== null,
      );
      setPinnedPopups(pins);
      try {
        localStorage.setItem(pinnedKey, JSON.stringify(pins));
      } catch {
        /* ignore quota / disabled storage */
      }
    });
    return () => {
      cancelled = true;
    };
  }, [pinnedKey]);

  const update = useCallback(
    (updater: (prev: PinnedPopupData[]) => PinnedPopupData[]) => {
      setPinnedPopups((prev) => {
        const next = updater(prev);
        try {
          localStorage.setItem(pinnedKey, JSON.stringify(next));
        } catch {
          /* ignore quota / disabled storage */
        }
        saveUiStateValue(pinnedKey, next);
        return next;
      });
    },
    [pinnedKey],
  );

  const add = useCallback(
    (pin: PinnedPopupData) => update((prev) => [...prev, pin]),
    [update],
  );

  const remove = useCallback(
    (id: string) => update((prev) => prev.filter((p) => p.id !== id)),
    [update],
  );

  const setTab = useCallback(
    (id: string, tab: PinnedPopupData["tab"]) =>
      update((prev) =>
        prev.map((p) => (p.id === id ? { ...p, tab } : p)),
      ),
    [update],
  );

  const startDrag = useCallback(
    (id: string) => (e: ReactMouseEvent) => {
      e.preventDefault();
      dragStateRef.current[id] = {
        dragging: true,
        startX: e.clientX,
        startY: e.clientY,
        startLeft: e.clientX,
        startTop: e.clientY,
      };
    },
    [],
  );

  // Track the pointer while any popup is dragging; persist once on release
  // rather than on every mousemove.
  useEffect(() => {
    const handleMouseMove = (e: globalThis.MouseEvent) => {
      const dragging = Object.values(dragStateRef.current).some(
        (s) => s.dragging,
      );
      if (!dragging) return;

      setPinnedPopups((prev) =>
        prev.map((p) => {
          const state = dragStateRef.current[p.id];
          if (!state?.dragging) return p;
          return {
            ...p,
            x: state.startLeft + (e.clientX - state.startX),
            y: state.startTop + (e.clientY - state.startY),
          };
        }),
      );
    };

    const handleMouseUp = () => {
      const released = Object.values(dragStateRef.current).some((s) => {
        if (!s.dragging) return false;
        s.dragging = false;
        return true;
      });
      if (!released) return;

      setPinnedPopups((prev) => {
        try {
          localStorage.setItem(pinnedKey, JSON.stringify(prev));
        } catch {
          /* ignore quota / disabled storage */
        }
        saveUiStateValue(pinnedKey, prev);
        return prev;
      });
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
    };
  }, [pinnedKey]);

  return { pinnedPopups, add, remove, setTab, startDrag };
}
