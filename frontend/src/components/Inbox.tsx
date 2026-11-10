import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxEntry, InboxRule } from "../types";
import { computeListNavAction } from "../listNav";
import { labelColorClass } from "../labelColors";
import { getStarDef, nextStarColor, starChar } from "../starColors";
import { STAR_CYCLE_WINDOW } from "../paperListUtils";
import {
  addInboxEntryToLibrary,
  archiveInboxEntry,
  unarchiveInboxEntry,
  fetchPaper,
  fetchConfig,
  fetchInboxEntries,
  fetchInboxNote,
  fetchInboxRules,
  markInboxEntryRead,
  restoreInboxEntry,
  saveInboxNote,
  translateInboxTitle,
  translateInboxAbstract,
} from "../api";
import TranslatableTitle from "./TranslatableTitle";
import AddToLibraryDialog from "./AddToLibraryDialog";
import BatchLabelDialog from "./BatchLabelDialog";
import FetchDialog from "./FetchDialog";
import SplitDetailLayout from "./SplitDetailLayout";
import PreviewToggle from "./PreviewToggle";
import RulesEditor from "./RulesEditor";
import "./Inbox.css";

type InboxView = "inbox" | "archived";
type InboxPage = "inbox" | "rules";

interface InboxProps {
  onLocateInLibrary?: (libraryKey: string) => void;
  onLabelsClick?: (libraryKey: string) => void;
  previewPanelPos?: "right" | "bottom";
  previewPanelSize?: number;
  onPreviewPanelSizeChange?: (size: number) => void;
  onPreviewPanelPosChange?: (pos: "right" | "bottom") => void;
  pageSize: number;
  onPageSizeChange: (size: number) => void;
  showRulesDialog?: boolean;
  onCloseRulesDialog?: () => void;
  /** Which inbox view to show: inbox (non-archived) or archived. */
  initialArchivedView?: InboxView;
  /** Called after an inbox entry is successfully added to the library,
   *  so the parent can refresh stats (sidebar paper counts, etc.). */
  onAddToLibrary?: () => void;
  /** Called after an entry's read/unread state changes, so the parent can
   *  refresh the sidebar inbox counts without reloading the whole list. */
  onStatsChanged?: () => void;
  /** Whether the detail panel is visible (controlled by parent for shared preview state). */
  detailVisible: boolean;
  /** Called when the detail panel should toggle. */
  onToggleDetail: () => void;
  /** Whether the calendar view is active in the parent (inbox view). */
  showCalendar?: boolean;
  /** Called to toggle the calendar view within the inbox view. */
  onCalendarToggle?: () => void;
}

export default function Inbox({
  onLocateInLibrary,
  onLabelsClick,
  previewPanelPos = "right",
  previewPanelSize = 50,
  onPreviewPanelSizeChange,
  onPreviewPanelPosChange,
  pageSize,
  onPageSizeChange,
  showRulesDialog,
  onCloseRulesDialog,
  initialArchivedView = "inbox",
  onAddToLibrary,
  onStatsChanged,
  detailVisible,
  onToggleDetail,
  showCalendar,
  onCalendarToggle,
}: InboxProps) {
  // Sub-page: inbox list or rules editor
  const [page, setPage] = useState<InboxPage>("inbox");

  // Rules state (loaded when needed)
  const [rules, setRules] = useState<InboxRule[]>([]);

  // Entries state
  const [entries, setEntries] = useState<InboxEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [allTotal, setAllTotal] = useState(0);
  const [unreadTotal, setUnreadTotal] = useState(0);
  const [readTotal, setReadTotal] = useState(0);
  const [archivedView, setArchivedView] =
    useState<InboxView>(initialArchivedView);

  // Sync archivedView when parent changes initialArchivedView
  useEffect(() => {
    setArchivedView(initialArchivedView);
    setCurrentPage(0);
    setFocusedId(null);
    setDetailEntry(null);
  }, [initialArchivedView]);

  const [loading, setLoading] = useState(true);

  // Load failure message; set when the entries fetch fails and cleared on
  // success. When set, an error panel with a Retry button replaces the list,
  // so a failed load is never mistaken for an empty inbox.
  const [loadError, setLoadError] = useState<string | null>(null);

  // Transient failures at startup (backend still warming up, dev worker
  // restart) can kill the one-shot initial fetch. Mirror the library's
  // goToPage retry: retry the first load a few times with backoff before
  // surfacing the error panel.
  const initialLoadRetriesRef = useRef(0);

  // Selected entries and hovered for mark-read
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<number | null>(null);
  const [addingToLibraryId, setAddingToLibraryId] = useState<number | null>(
    null,
  );
  const [batchAdding, setBatchAdding] = useState(false);
  // Entry whose add-to-library confirmation dialog is open
  const [addDialogEntry, setAddDialogEntry] = useState<InboxEntry | null>(null);

  // Star state (client-side only, persisted to localStorage)
  const STARS_KEY = "inbox-entry-stars";
  const [entryStars, setEntryStars] = useState<Record<number, string>>(() => {
    try {
      const saved = localStorage.getItem(STARS_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const lastStarClickRef = useRef<Record<number, number>>({});

  // Persist entry stars on change
  useEffect(() => {
    localStorage.setItem(STARS_KEY, JSON.stringify(entryStars));
  }, [entryStars]);

  // Search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchInput, setSearchInput] = useState("");

  // Pagination
  const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
  const [currentPage, setCurrentPage] = useState(0);
  const [pageInput, setPageInput] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const entriesListRef = useRef<HTMLDivElement>(null);
  const pendingPageNavRef = useRef<number | null>(null);
  const pendingGKeyRef = useRef(false);
  const pendingStarKeyRef = useRef(false);
  // Monotonic id for list loads: stale responses (out-of-order fetches) are
  // discarded so rapid clicks / page turns can't clobber newer results.
  const loadSeqRef = useRef(0);
  const detailEntryRef = useRef<InboxEntry | null>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showSplitMenuInbox, setShowSplitMenuInbox] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    entry: InboxEntry;
  } | null>(null);

  // Column resize state (persisted to localStorage)
  const COL_WIDTHS_KEY = "inbox-col-widths";
  const [colWidths, setColWidths] = useState<Record<string, number>>(() => {
    try {
      const saved = localStorage.getItem(COL_WIDTHS_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });
  const dragColKey = useRef<string | null>(null);
  const dragStartX = useRef(0);
  const dragStartW = useRef(0);

  // Persist column widths on change
  useEffect(() => {
    localStorage.setItem(COL_WIDTHS_KEY, JSON.stringify(colWidths));
  }, [colWidths]);

  const handleResetColumnWidths = () => {
    setColWidths({});
  };

  const handleColResizeStart = (colKey: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragColKey.current = colKey;
    dragStartX.current = e.clientX;
    const th = (e.target as HTMLElement).closest("th");
    dragStartW.current = th?.getBoundingClientRect().width ?? 100;
    const onMove = (ev: MouseEvent) => {
      if (!dragColKey.current) return;
      const delta = ev.clientX - dragStartX.current;
      const w = Math.max(40, dragStartW.current + delta);
      setColWidths((prev) => ({ ...prev, [dragColKey.current!]: w }));
    };
    const onUp = () => {
      dragColKey.current = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  // Keyboard shortcut: / to focus search, Escape to blur
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && searchInputRef.current) {
        const tag = (e.target as HTMLElement).tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
          e.preventDefault();
          searchInputRef.current.focus();
          searchInputRef.current.select();
        }
      }
      if (e.key === "Escape") {
        const el = searchInputRef.current;
        if (el && el === document.activeElement) {
          el.blur();
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Detail view (visibility controlled by parent via detailVisible prop)
  const [detailEntry, setDetailEntry] = useState<InboxEntry | null>(null);
  const [detailNavEntries, setDetailNavEntries] = useState<InboxEntry[]>([]);
  const [detailTab, setDetailTab] = useState<"en" | "zh">("en");

  // Refresh trigger (increment to force reload)
  const [refreshTick, setRefreshTick] = useState(0);

  // Translation toggle
  const [showTranslation, setShowTranslation] = useState(true);
  const [translatingIds, setTranslatingIds] = useState<Set<number>>(new Set());
  const [pendingTranslateIds, setPendingTranslateIds] = useState<Set<number>>(
    new Set(),
  );
  const [translatingError, setTranslatingError] = useState<
    Record<number, string>
  >({});

  // Abstract translation (detail view only, one at a time)
  const [abstractTranslatingId, setAbstractTranslatingId] = useState<
    number | null
  >(null);
  const [abstractTranslatingError, setAbstractTranslatingError] = useState<
    string | null
  >(null);

  // Label popup state (inline popup in detail panel)
  const [showLabelPopup, setShowLabelPopup] = useState(false);
  const [labelPopupLabels, setLabelPopupLabels] = useState<string[]>([]);

  // Inbox note (detail view, shown when entry is already in library)
  const [noteEditorKey, setNoteEditorKey] = useState<string | null>(null);
  const [noteContent, setNoteContent] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const noteEditorRef = useRef<HTMLTextAreaElement>(null);

  // Fetch dialog
  const [showFetchDialog, setShowFetchDialog] = useState(false);
  const [pubmedDataDir, setPubmedDataDirState] = useState("");
  const [canOpenFolder, setCanOpenFolder] = useState(false);
  const [inboxMaxAgeYears, setInboxMaxAgeYearsState] = useState(3);

  // Load config
  useEffect(() => {
    fetchConfig()
      .then((cfg) => {
        setPubmedDataDirState(cfg.pubmedDataDir || "");
        setCanOpenFolder(cfg.canOpenFolder);
        setInboxMaxAgeYearsState(cfg.inboxMaxAgeYears ?? 3);
      })
      .catch(() => {});
  }, []);

  const loadRules = useCallback(async () => {
    try {
      const data = await fetchInboxRules();
      setRules(data.items);
    } catch {
      // ignore
    }
  }, []);

  // Optimistically mark an entry as read in local state (row, detail panel and
  // counters). Persistence is handled separately by the caller via
  // markInboxEntryRead(). Callers guard on `!is_read`, so counters stay in
  // sync without refetching the whole list. The parent is notified so the
  // sidebar unread badge stays current.
  const markEntryReadLocal = useCallback(
    (id: number) => {
      setEntries((prev) =>
        prev.map((e) => (e.id === id ? { ...e, is_read: 1 } : e)),
      );
      setDetailEntry((prev) =>
        prev && prev.id === id ? { ...prev, is_read: 1 } : prev,
      );
      setUnreadTotal((prev) => Math.max(0, prev - 1));
      setReadTotal((prev) => prev + 1);
      onStatsChanged?.();
    },
    [onStatsChanged],
  );

  // Optimistically mark an entry as unread in local state (row, detail panel
  // and counters). Persistence is handled separately by the caller via
  // restoreInboxEntry().
  const markEntryUnreadLocal = useCallback(
    (id: number) => {
      setEntries((prev) =>
        prev.map((e) => (e.id === id ? { ...e, is_read: 0 } : e)),
      );
      setDetailEntry((prev) =>
        prev && prev.id === id ? { ...prev, is_read: 0 } : prev,
      );
      setReadTotal((prev) => Math.max(0, prev - 1));
      setUnreadTotal((prev) => prev + 1);
      onStatsChanged?.();
    },
    [onStatsChanged],
  );

  // Debounce: sync searchInput to searchQuery as the user types
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput);
      setCurrentPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Close More menu on outside click
  useEffect(() => {
    if (!showMoreMenu) return;
    const handler = (e: MouseEvent) => {
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(e.target as Node)
      ) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMoreMenu]);

  // Load entries on mount and when filters/search/page change.
  useEffect(() => {
    const seq = ++loadSeqRef.current;
    const doLoad = async () => {
      setLoading(true);
      try {
        const data = await fetchInboxEntries({
          status: "all",
          archived: archivedView === "archived" ? "true" : "false",
          sort_by: archivedView === "archived" ? "archived_at" : "default",
          query: searchQuery || undefined,
          limit: pageSize,
          offset: currentPage * pageSize,
        });
        // A newer load superseded this one — discard the stale result.
        if (seq !== loadSeqRef.current) return;

        setLoadError(null);
        initialLoadRetriesRef.current = 0;
        setEntries(data.items);
        setTotal(data.total);
        setAllTotal(data.all_total);
        setUnreadTotal(data.unread_total);
        setReadTotal(data.read_total);
        setSelectedIds(new Set());

        // Apply pending cross-page focus after entries are loaded
        if (pendingPageNavRef.current !== null) {
          const sentinel = pendingPageNavRef.current;
          pendingPageNavRef.current = null;
          let focusId: number | null = null;
          if (sentinel === -1) {
            // -1 sentinel: focus last entry of previous page
            focusId =
              data.items.length > 0
                ? data.items[data.items.length - 1].id
                : null;
          } else if (sentinel === -2) {
            // -2 sentinel: focus first entry of next page
            focusId = data.items.length > 0 ? data.items[0].id : null;
          } else if (data.items.some((en) => en.id === sentinel)) {
            focusId = sentinel;
          }
          if (focusId !== null) {
            setFocusedId(focusId);
            requestAnimationFrame(() => scrollToEntryId(focusId));
            // If the detail panel is visible, update it to the focused entry
            if (detailVisible && detailEntryRef.current) {
              const found = data.items.find((en) => en.id === focusId);
              if (found) {
                setDetailEntry(found);
                if (!found.is_read) {
                  markInboxEntryRead(found.id).catch(() => {});
                  markEntryReadLocal(found.id);
                }
              }
            }
          }
        } else {
          // Plain refresh / filter change: clear focus so no entry is auto-selected
          setFocusedId(null);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        // Keep the last known good list instead of clearing it into a
        // misleading empty state. For the very first load, retry with backoff
        // a few times (transient backend startup) before showing the error.
        if (entries.length === 0 && initialLoadRetriesRef.current < 3) {
          initialLoadRetriesRef.current += 1;
          setTimeout(
            () => setRefreshTick((t) => t + 1),
            500 * initialLoadRetriesRef.current,
          );
        }
        setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) setLoading(false);
      }
    };
    doLoad();
  }, [archivedView, searchQuery, currentPage, pageSize, refreshTick]);

  // Load all entries for the current filter to support prev/next
  // navigation across the full result set, not just the current page.
  // Query used by the last loadDetailNav() call, so we can tell whether the
  // cached nav list still matches the current search filter.
  const detailNavQueryRef = useRef("");
  const loadDetailNav = useCallback(async () => {
    detailNavQueryRef.current = searchQuery;
    try {
      const data = await fetchInboxEntries({
        status: "all",
        archived: archivedView === "archived" ? "true" : "false",
        sort_by: archivedView === "archived" ? "archived_at" : "default",
        query: searchQuery || undefined,
        limit: 500,
        offset: 0,
      });
      setDetailNavEntries(data.items);
    } catch {
      // non-fatal
    }
  }, [archivedView, searchQuery]);

  // Load the detail nav list once per detail session — switching between
  // entries must not refetch it on every click. It is reloaded only when the
  // search filter changed since it was cached.
  const ensureDetailNavLoaded = useCallback(() => {
    if (!detailEntry || detailNavQueryRef.current !== searchQuery) {
      loadDetailNav();
    }
  }, [detailEntry, searchQuery, loadDetailNav]);

  // ESC to close detail dialog
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detailEntry && detailVisible) {
        setDetailEntry(null);
        onToggleDetail();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [detailEntry, detailVisible, onToggleDetail]);

  // Keep ref in sync with detailEntry for use in async callbacks
  useEffect(() => {
    detailEntryRef.current = detailEntry;
    if (!detailEntry) {
      setDetailNavEntries([]);
      setShowLabelPopup(false);
    }
  }, [detailEntry]);

  const handleAddToLibrary = (id: number) => {
    // Open the confirmation dialog where the user can enter the reason
    // (saved as Notes) before the entry is added to the library.
    const entry =
      entries.find((en) => en.id === id) ??
      (detailEntry && detailEntry.id === id ? detailEntry : null);
    if (entry) {
      setAddDialogEntry(entry);
    }
  };

  const confirmAddToLibrary = async (id: number, note: string) => {
    setAddingToLibraryId(id);
    try {
      await addInboxEntryToLibrary(id, note);
      // Update both entries list and detail entry in-place to avoid
      // a full list refresh that would lose scroll position.
      setEntries((prev) =>
        prev.map((e) => (e.id === id ? { ...e, added_to_library: 1 } : e)),
      );
      setDetailEntry((prev) =>
        prev && prev.id === id ? { ...prev, added_to_library: 1 } : prev,
      );
      setAddDialogEntry(null);
      onAddToLibrary?.();
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to add to library");
    } finally {
      setAddingToLibraryId(null);
    }
  };

  const handleBatchAddToLibrary = useCallback(async () => {
    if (selectedIds.size === 0) return;
    setBatchAdding(true);
    const ids = entries
      .filter((e) => selectedIds.has(e.id) && !e.added_to_library)
      .map((e) => e.id);
    for (const id of ids) {
      try {
        await addInboxEntryToLibrary(id);
        setEntries((prev) =>
          prev.map((e) => (e.id === id ? { ...e, added_to_library: 1 } : e)),
        );
      } catch (err) {
        alert(err instanceof Error ? err.message : "Failed to add to library");
        break;
      }
    }
    onAddToLibrary?.();
    setBatchAdding(false);
  }, [selectedIds, entries, onAddToLibrary]);

  const handleMarkRead = async (id: number) => {
    setActionLoading(id);
    try {
      await markInboxEntryRead(id);
      // Update locally (row + counters) instead of refetching the whole list.
      markEntryReadLocal(id);
    } catch {
      // ignore
    } finally {
      setActionLoading(null);
    }
  };

  const handleRestore = async (id: number) => {
    setActionLoading(id);
    try {
      await restoreInboxEntry(id);
      // The entry stays in the list — only its read state changes (the
      // backend sets is_read = 0). Flipping it in place avoids a full list
      // refresh and keeps the row (with its unread dot) visible.
      markEntryUnreadLocal(id);
    } catch {
      // ignore
    } finally {
      setActionLoading(null);
    }
  };

  const handleArchive = async (id: number) => {
    setActionLoading(id);
    try {
      await archiveInboxEntry(id);
      let nextFocusId: number | null = null;
      setEntries((prev) => {
        const idx = prev.findIndex((e) => e.id === id);
        // Determine next focus before removing
        if (idx >= 0) {
          nextFocusId =
            idx < prev.length - 1
              ? prev[idx + 1].id
              : idx > 0
                ? prev[idx - 1].id
                : null;
        }
        return prev.filter((e) => e.id !== id);
      });
      setTotal((prev) => Math.max(0, prev - 1));
      setAllTotal((prev) => Math.max(0, prev - 1));
      // Update detail to next entry, or clear if none
      setDetailEntry((prev) => {
        if (prev && prev.id === id) {
          if (nextFocusId !== null) {
            const nextEntry = entries.find((e) => e.id === nextFocusId);
            return nextEntry || null;
          }
          return null;
        }
        return prev;
      });
      if (nextFocusId !== null) {
        setFocusedId(nextFocusId);
        requestAnimationFrame(() => scrollToEntryId(nextFocusId!));
      } else {
        setFocusedId(null);
      }
      setDetailNavEntries([]);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      onAddToLibrary?.();
    } catch {
      // ignore
    } finally {
      setActionLoading(null);
    }
  };

  const handleUnarchive = async (id: number) => {
    setActionLoading(id);
    try {
      await unarchiveInboxEntry(id);
      // Remove from local entries list and update counts without a full re-fetch
      let nextFocusId: number | null = null;
      setEntries((prev) => {
        const idx = prev.findIndex((e) => e.id === id);
        if (idx >= 0) {
          nextFocusId =
            idx < prev.length - 1
              ? prev[idx + 1].id
              : idx > 0
                ? prev[idx - 1].id
                : null;
        }
        return prev.filter((e) => e.id !== id);
      });
      setTotal((prev) => Math.max(0, prev - 1));
      setAllTotal((prev) => Math.max(0, prev - 1));
      setDetailEntry((prev) => {
        if (prev && prev.id === id) {
          if (nextFocusId !== null) {
            const nextEntry = entries.find((e) => e.id === nextFocusId);
            return nextEntry || null;
          }
          return null;
        }
        return prev;
      });
      if (nextFocusId !== null) {
        setFocusedId(nextFocusId);
        requestAnimationFrame(() => scrollToEntryId(nextFocusId!));
      } else {
        setFocusedId(null);
      }
      setDetailNavEntries([]);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      onAddToLibrary?.();
    } catch {
      // ignore
    } finally {
      setActionLoading(null);
    }
  };

  const handleStarToggle = useCallback(
    (entryId: number) => {
      const now = Date.now();
      const lastClick = lastStarClickRef.current[entryId] || 0;
      lastStarClickRef.current[entryId] = now;

      const currentStar = entryStars[entryId];
      if (!currentStar) {
        // No star → set to yellow
        setEntryStars((prev) => ({ ...prev, [entryId]: "yellow" }));
      } else if (now - lastClick < STAR_CYCLE_WINDOW) {
        // Quick double-click → cycle to next color
        const next = nextStarColor(currentStar);
        setEntryStars((prev) => ({ ...prev, [entryId]: next }));
      } else {
        // Single click with star → remove star
        setEntryStars((prev) => {
          const next = { ...prev };
          delete next[entryId];
          return next;
        });
      }
    },
    [entryStars],
  );

  const handleStarClick = useCallback(
    (entryId: number, e: React.MouseEvent) => {
      e.stopPropagation();
      handleStarToggle(entryId);
    },
    [handleStarToggle],
  );

  // Keyboard navigation: j/k/u2191/u2193 to move focus, Enter/o to open detail
  const handleListKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (
        (e.target as HTMLElement)?.closest?.(
          "input, textarea, [contenteditable]",
        )
      )
        return;

      // While the add-to-library dialog is open, ignore list shortcuts so
      // they don't act on the entry behind the dialog.
      if (addDialogEntry) return;

      if (e.key === "Escape" && detailEntry && detailVisible) {
        e.preventDefault();
        setDetailEntry(null);
        onToggleDetail();
        return;
      }

      // Handle g+n / g+p for page navigation (vim-style leader key)
      if (pendingGKeyRef.current) {
        pendingGKeyRef.current = false;
        if (e.key === "n") {
          e.preventDefault();
          const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
          if (currentPage < maxPage) {
            pendingPageNavRef.current = -2;
            setCurrentPage((p) => p + 1);
          }
          return;
        }
        if (e.key === "p") {
          e.preventDefault();
          if (currentPage > 0) {
            pendingPageNavRef.current = -2;
            setCurrentPage((p) => p - 1);
          }
          return;
        }

        // Any other key after g cancels the leader sequence
        return;
      }

      // Handle * leader key for selection (Gmail-style: *a = select all, *n = none)
      if (pendingStarKeyRef.current) {
        pendingStarKeyRef.current = false;
        if (e.key === "a") {
          e.preventDefault();
          setSelectedIds(new Set(entries.map((en) => en.id)));
          return;
        }
        if (e.key === "n") {
          e.preventDefault();
          setSelectedIds(new Set());
          return;
        }
        // Any other key after * cancels the leader sequence
        return;
      }

      if (e.key === "*" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        pendingStarKeyRef.current = true;
        return;
      }

      if (e.key === "g" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        pendingGKeyRef.current = true;
        return;
      }

      const navAction = computeListNavAction(e, {
        items: entries,
        getKey: (en) => en.id,
        focusedKey: focusedId,
        currentPage,
        pageSize,
        total,
      });

      switch (navAction.type) {
        case "same-page": {
          e.preventDefault();
          const target = entries.find((en) => en.id === navAction.newKey);
          if (!target) break;
          setFocusedId(target.id);
          scrollToEntryId(target.id);
          if (detailVisible) {
            ensureDetailNavLoaded();
            setDetailEntry(target);
            setDetailTab("en");
          }
          if (!target.is_read) {
            markInboxEntryRead(target.id).catch(() => {});
            markEntryReadLocal(target.id);
          }
          return;
        }
        case "page-up": {
          e.preventDefault();
          if (currentPage > 0) {
            pendingPageNavRef.current = -1;
            setCurrentPage((p) => p - 1);
          }
          return;
        }
        case "page-down": {
          e.preventDefault();
          const maxPage = Math.max(0, Math.ceil(total / pageSize) - 1);
          if (currentPage < maxPage) {
            pendingPageNavRef.current = -2;
            setCurrentPage((p) => p + 1);
          }
          return;
        }
        case "open": {
          e.preventDefault();
          const entry = entries.find((en) => en.id === navAction.key);
          if (entry) {
            if (!entry.is_read) {
              markInboxEntryRead(entry.id).catch(() => {});
              markEntryReadLocal(entry.id);
            }
            setDetailEntry(entry);
            setDetailTab("en");
            ensureDetailNavLoaded();
            if (!detailVisible) {
              onToggleDetail();
            }
          }
          return;
        }
      }

      if (e.key === "x" && focusedId) {
        e.preventDefault();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(focusedId)) {
            next.delete(focusedId);
          } else {
            next.add(focusedId);
          }
          return next;
        });
        return;
      }

      if (e.key === "s" && !e.ctrlKey && !e.metaKey && !e.altKey && focusedId) {
        e.preventDefault();
        handleStarToggle(focusedId);
        return;
      }

      if (e.key === "r" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setFocusedId(null);
        setDetailEntry(null);
        setRefreshTick((t) => t + 1);
        return;
      }

      if (e.key === "a" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (detailEntry && !detailEntry.added_to_library) {
          handleAddToLibrary(detailEntry.id);
        } else if (selectedIds.size > 0) {
          handleBatchAddToLibrary();
        } else if (focusedId) {
          const entry = entries.find((en) => en.id === focusedId);
          if (entry && !entry.added_to_library) {
            handleAddToLibrary(focusedId);
          }
        }
        return;
      }

      if (e.key === "e" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (detailEntry && !detailEntry.archived_at) {
          handleArchive(detailEntry.id);
        } else if (selectedIds.size > 0) {
          const ids = entries
            .filter((en) => selectedIds.has(en.id) && !en.archived_at)
            .map((en) => en.id);
          for (const id of ids) {
            handleArchive(id);
          }
        } else if (focusedId) {
          const entry = entries.find((en) => en.id === focusedId);
          if (entry && !entry.archived_at) {
            handleArchive(focusedId);
          }
        }
        return;
      }

      if (e.key === "/" && !detailEntry) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    },
    [
      focusedId,
      entries,
      total,
      currentPage,
      pageSize,
      detailEntry,
      detailVisible,
      selectedIds,
      addDialogEntry,
      handleRestore,
      handleMarkRead,
      markEntryReadLocal,
      ensureDetailNavLoaded,
      handleAddToLibrary,
      handleBatchAddToLibrary,
      handleArchive,
      handleStarToggle,
      onToggleDetail,
    ],
  );

  useEffect(() => {
    document.addEventListener("keydown", handleListKeyDown);
    return () => document.removeEventListener("keydown", handleListKeyDown);
  }, [handleListKeyDown]);

  // Load rules on mount
  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const handleToggleDetail = useCallback(() => {
    if (detailVisible) {
      // Panel open → close
      setDetailEntry(null);
      setSelectedIds(new Set());
      onToggleDetail();
    } else {
      // Panel closed → open with focused entry or first entry
      const target = focusedId
        ? entries.find((en) => en.id === focusedId)
        : entries[0];
      if (target) {
        if (!target.is_read) {
          handleMarkRead(target.id);
        }
        setDetailEntry(target);
        setFocusedId(target.id);
        setDetailTab("en");
        ensureDetailNavLoaded();
        onToggleDetail();
      }
    }
  }, [
    detailVisible,
    selectedIds,
    focusedId,
    entries,
    handleMarkRead,
    ensureDetailNavLoaded,
    onToggleDetail,
  ]);

  const scrollToEntryId = useCallback((id: number) => {
    if (!entriesListRef.current) return;
    const row = entriesListRef.current.querySelector(
      `tr[data-entry-id="${id}"]`,
    ) as HTMLElement | null;
    if (row) {
      row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, []);

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", handleKey);
    };
  }, [contextMenu]);

  if (page === "rules") {
    return <RulesEditor onBack={() => setPage("inbox")} />;
  }

  const handleOpenRules = () => {
    setPage("rules");
  };

  const handleTranslateTitle = async (entry: InboxEntry) => {
    setTranslatingIds((prev) => new Set(prev).add(entry.id));
    setTranslatingError((prev) => {
      const next = { ...prev };
      delete next[entry.id];
      return next;
    });
    try {
      const result = await translateInboxTitle(entry.id, entry.title);
      setEntries((prev) =>
        prev.map((e) =>
          e.id === entry.id
            ? { ...e, translated_title: result.translated_title }
            : e,
        ),
      );
    } catch (err) {
      setTranslatingError((prev) => ({
        ...prev,
        [entry.id]: err instanceof Error ? err.message : "Translation failed",
      }));
    } finally {
      setTranslatingIds((prev) => {
        const next = new Set(prev);
        next.delete(entry.id);
        return next;
      });
    }
  };

  const handleReTranslate = async (entry: InboxEntry) => {
    setEntries((prev) =>
      prev.map((e) => (e.id === entry.id ? { ...e, translated_title: "" } : e)),
    );
    await handleTranslateTitle(entry);
  };

  const handleDismissTranslateError = (id: number) => {
    setTranslatingError((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const handleTranslateAbstract = async (entry: InboxEntry) => {
    if (entry.translated_abstract) return;
    setAbstractTranslatingId(entry.id);
    setAbstractTranslatingError(null);
    try {
      const result = await translateInboxAbstract(entry.id, entry.abstract);
      setEntries((prev) =>
        prev.map((e) =>
          e.id === entry.id
            ? { ...e, translated_abstract: result.translated_abstract }
            : e,
        ),
      );
      // Also update detail entry directly so the dialog shows the result immediately
      setDetailEntry((prev) =>
        prev && prev.id === entry.id
          ? { ...prev, translated_abstract: result.translated_abstract }
          : prev,
      );
    } catch (err) {
      setAbstractTranslatingError(
        err instanceof Error ? err.message : "Translation failed",
      );
    } finally {
      setAbstractTranslatingId(null);
    }
  };

  const handleReTranslateAbstract = async (entry: InboxEntry) => {
    setEntries((prev) =>
      prev.map((e) =>
        e.id === entry.id ? { ...e, translated_abstract: "" } : e,
      ),
    );
    setDetailEntry((prev) =>
      prev && prev.id === entry.id
        ? { ...prev, translated_abstract: "" }
        : prev,
    );
    setAbstractTranslatingError(null);
    await handleTranslateAbstract(entry);
  };

  const handleDismissAbstractError = () => {
    setAbstractTranslatingError(null);
  };

  const handleOpenFetchDialog = () => {
    setShowFetchDialog(true);
  };

  const handleFetchDialogDone = async (newDir?: string) => {
    setShowFetchDialog(false);
    if (newDir !== undefined && newDir !== pubmedDataDir) {
      setPubmedDataDirState(newDir);
    }
    setRefreshTick((t) => t + 1);
  };

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === entries.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(entries.map((e) => e.id)));
    }
  };

  const highlightMatch = (text: string, query: string): React.ReactNode => {
    if (!query || !text) return text;
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const parts = text.split(new RegExp(`(${escaped})`, "gi"));
    return parts.map((part, i) =>
      part.toLowerCase() === query.toLowerCase() ? (
        <mark key={i} className="inbox-highlight">
          {part}
        </mark>
      ) : (
        part
      ),
    );
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "";
    try {
      const d = new Date(dateStr);
      const y = d.getFullYear();
      const mo = String(d.getMonth() + 1).padStart(2, "0");
      const da = String(d.getDate()).padStart(2, "0");
      const h = String(d.getHours()).padStart(2, "0");
      const mi = String(d.getMinutes()).padStart(2, "0");
      const s = String(d.getSeconds()).padStart(2, "0");
      return `${y}-${mo}-${da} ${h}:${mi}:${s}`;
    } catch {
      return dateStr;
    }
  };

  const renderDetailView = () => {
    const isMulti = selectedIds.size > 1;

    // Centered prompt when no entry is focused
    if (!detailEntry && selectedIds.size <= 1) {
      return (
        <div className="inbox-detail-empty">
          <div className="inbox-detail-empty-content">
            <span className="inbox-detail-empty-icon">&#8593;</span>
            <p className="inbox-detail-empty-text">
              Press <kbd>j</kbd> or <kbd>&darr;</kbd> to select a paper
            </p>
            <div className="inbox-detail-empty-shortcuts">
              <span>
                <kbd>j</kbd>/<kbd>k</kbd> Navigate
              </span>
              <span>
                <kbd>x</kbd> Select
              </span>
              <span>
                <kbd>Enter</kbd>/<kbd>o</kbd> Open detail
              </span>
              <span>
                <kbd>s</kbd> Star
              </span>
              <span>
                <kbd>r</kbd> Refresh
              </span>
            </div>
          </div>
        </div>
      );
    }

    // Multi-select summary
    if (isMulti) {
      const checkedEntries = entries.filter((en) => selectedIds.has(en.id));
      const readCount = checkedEntries.filter((en) => en.is_read).length;
      const addedCount = checkedEntries.filter(
        (en) => en.added_to_library,
      ).length;
      const years = checkedEntries
        .map((en) => en.pub_year)
        .filter((y): y is number => y !== null);
      const sourceCount: Record<string, number> = {};
      for (const en of checkedEntries) {
        const s = en.source || "unknown";
        sourceCount[s] = (sourceCount[s] || 0) + 1;
      }

      return (
        <div className="inbox-detail-content">
          <div className="multi-select-summary">
            <h3 className="multi-select-title">
              {checkedEntries.length} entries selected
            </h3>
            <div className="multi-select-stats-row">
              <span className="multi-select-stat">
                Read: {readCount}/{checkedEntries.length}
              </span>
              <span className="multi-select-stat-sep">|</span>
              <span className="multi-select-stat">
                In Library: {addedCount}/{checkedEntries.length}
              </span>
            </div>
            {years.length > 0 && (
              <div className="multi-select-year-range">
                Year range: {Math.min(...years)}&ndash;{Math.max(...years)}
              </div>
            )}
            {Object.keys(sourceCount).length > 0 && (
              <div className="multi-select-types">
                {Object.entries(sourceCount)
                  .sort((a, b) => b[1] - a[1])
                  .map(([source, count]) => (
                    <span key={source} className="multi-select-type-badge">
                      {source}: {count}
                    </span>
                  ))}
              </div>
            )}
            <p className="multi-select-hint">
              Batch actions available via checkboxes
            </p>
          </div>
        </div>
      );
    }

    if (!detailEntry) return null;
    const e = detailEntry;

    // Resolve matched rule labels for the detail view
    let detailMatchedLabels: string[] = [];
    try {
      const ids: number[] = JSON.parse(e.matched_rule_ids || "[]");
      const matched = rules.filter((r) => ids.includes(r.id));
      detailMatchedLabels = [
        ...new Set(matched.map((r) => r.label_name).filter(Boolean)),
      ];
    } catch {
      // ignore
    }

    return (
      <div className="inbox-detail-content">
        {/* Top bar: +Library left, source+index right */}
        <div className="inbox-detail-top-bar">
          <div className="inbox-detail-lib-bar">
            {e.added_to_library ? (
              <>
                <span className="inbox-detail-lib-status">In Library</span>
                {e.library_key && (
                  <button
                    className="btn btn-sm btn-outline"
                    onClick={() => {
                      if (onLocateInLibrary && e.library_key) {
                        onLocateInLibrary(e.library_key);
                      }
                    }}
                    title="Locate in library"
                  >
                    Locate
                  </button>
                )}
                {e.library_key && (
                  <span
                    style={{ position: "relative", display: "inline-block" }}
                  >
                    <button
                      className="btn btn-sm btn-outline"
                      onClick={async (ev) => {
                        ev.stopPropagation();
                        if (!showLabelPopup) {
                          // Fetch paper labels before opening popup
                          try {
                            const paper = await fetchPaper(e.library_key!);
                            setLabelPopupLabels(paper?.labels ?? []);
                          } catch {
                            setLabelPopupLabels([]);
                          }
                        }
                        setShowLabelPopup((v) => !v);
                      }}
                      title="Manage labels"
                    >
                      Labels
                    </button>
                    {showLabelPopup && (
                      <span
                        style={{
                          position: "absolute",
                          top: "100%",
                          left: 0,
                          zIndex: 100,
                        }}
                      >
                        <BatchLabelDialog
                          paperKeys={[e.library_key!]}
                          currentLabels={
                            new Map([[e.library_key!, labelPopupLabels]])
                          }
                          onDone={() => {
                            setShowLabelPopup(false);
                            setRefreshTick((t) => t + 1);
                          }}
                          onClose={() => setShowLabelPopup(false)}
                        />
                      </span>
                    )}
                  </span>
                )}
                {e.library_key && (
                  <button
                    className="btn btn-sm btn-outline"
                    onClick={async (ev) => {
                      ev.stopPropagation();
                      if (noteEditorKey === e.library_key) {
                        // Toggle off
                        setNoteEditorKey(null);
                      } else {
                        // Load existing note and open editor
                        let content: string;
                        try {
                          content = await fetchInboxNote(e.library_key!);
                        } catch {
                          window.alert(
                            "Failed to load the note. The editor was not opened.",
                          );
                          return;
                        }
                        setNoteContent(content);
                        setNoteEditorKey(e.library_key!);
                        // Focus the textarea after render
                        requestAnimationFrame(() => {
                          noteEditorRef.current?.focus();
                        });
                      }
                    }}
                    title="Add a note about why this paper was added"
                  >
                    {noteEditorKey === e.library_key ? "Close" : "Notes"}
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => handleAddToLibrary(e.id)}
                  disabled={addingToLibraryId === e.id}
                  title="Add to library and archive"
                >
                  {addingToLibraryId === e.id ? "Adding..." : "+ Library"}
                </button>
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => handleArchive(e.id)}
                  disabled={actionLoading === e.id}
                  title="Archive without adding to library"
                >
                  {actionLoading === e.id ? "..." : "Archive"}
                </button>
              </>
            )}
            {!e.added_to_library &&
              e.archived_at &&
              archivedView === "archived" && (
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => handleUnarchive(e.id)}
                  disabled={actionLoading === e.id}
                  title="Move back to inbox"
                >
                  {actionLoading === e.id ? "..." : "Unarchive"}
                </button>
              )}
            {e.archived_at &&
              archivedView === "archived" &&
              e.added_to_library && (
                <button
                  className="btn btn-sm btn-outline"
                  onClick={() => handleUnarchive(e.id)}
                  disabled={actionLoading === e.id}
                  title="Move back to inbox"
                >
                  {actionLoading === e.id ? "..." : "Unarchive"}
                </button>
              )}
          </div>
          <div className="inbox-detail-source-info">
            {e.source && (
              <span className="inbox-detail-source-name">{e.source}</span>
            )}
            {e.source_seq != null && (
              <span className="inbox-detail-source-seq">#{e.source_seq}</span>
            )}
            {e.archived_at && (
              <span className="inbox-detail-archived-label">
                Archived: {formatDate(e.archived_at)}
              </span>
            )}
          </div>
        </div>
        {/* Inline note editor for papers already in library */}
        {!!e.added_to_library &&
          e.library_key &&
          noteEditorKey === e.library_key && (
            <div className="inbox-detail-note-editor">
              <textarea
                ref={noteEditorRef}
                className="inbox-detail-note-textarea"
                value={noteContent}
                onChange={(ev) => setNoteContent(ev.target.value)}
                placeholder="Why was this paper added to the library? (Markdown supported)"
                rows={3}
              />
              <div className="inbox-detail-note-actions">
                <button
                  className="btn btn-sm btn-primary"
                  disabled={noteSaving}
                  onClick={async (ev) => {
                    ev.stopPropagation();
                    setNoteSaving(true);
                    try {
                      await saveInboxNote(e.library_key!, noteContent);
                      setNoteEditorKey(null);
                    } catch (err) {
                      alert(
                        err instanceof Error
                          ? err.message
                          : "Failed to save note",
                      );
                    } finally {
                      setNoteSaving(false);
                    }
                  }}
                >
                  {noteSaving ? "Saving..." : "Save"}
                </button>
                <button
                  className="btn btn-sm"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setNoteEditorKey(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        {/* PubMed-style citation line: journal, year, DOI, PMID */}
        <div className="inbox-detail-pubmed-line">
          {e.journal && <span className="pubmed-journal">{e.journal}</span>}
          {e.pub_year ? (
            <span className="pubmed-year">{e.pub_year}.</span>
          ) : null}
          {e.doi && (
            <a
              className="pubmed-doi"
              href={`https://doi.org/${e.doi}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              doi:{e.doi}
            </a>
          )}
          {e.pmid && (
            <a
              className="pubmed-pmid"
              href={`https://pubmed.ncbi.nlm.nih.gov/${e.pmid}/`}
              target="_blank"
              rel="noopener noreferrer"
            >
              PMID: {e.pmid}
            </a>
          )}
        </div>
        {/* Title with inline translate */}
        <div className="inbox-detail-title-section">
          <TranslatableTitle
            title={e.title || "Untitled"}
            translatedTitle={e.translated_title}
            translating={translatingIds.has(e.id)}
            error={translatingError[e.id]}
            onTranslate={
              e.translated_title
                ? () => handleReTranslate(e)
                : () => handleTranslateTitle(e)
            }
            onRetry={() => handleTranslateTitle(e)}
            onDismissError={() => handleDismissTranslateError(e.id)}
          />
        </div>
        {e.authors && (
          <p className="inbox-detail-authors">
            {e.authors.replace(/\n/g, "; ")}
          </p>
        )}
        {detailMatchedLabels.length > 0 && (
          <div
            className="inbox-detail-keywords"
            style={{ marginBottom: "0.75rem" }}
          >
            {detailMatchedLabels.map((lb) => (
              <span
                key={lb}
                className="inbox-detail-keyword"
                style={{
                  background: "var(--bg-selected)",
                  color: "var(--accent)",
                }}
              >
                {lb}
              </span>
            ))}
          </div>
        )}
        {e.keywords && (
          <div className="inbox-detail-keywords">
            {e.keywords.split("\n").map((kw) => (
              <span key={kw} className="inbox-detail-keyword">
                {kw}
              </span>
            ))}
          </div>
        )}
        {e.abstract && (
          <div className="inbox-detail-abstract">
            <div className="inbox-detail-abstract-header">
              <h3>Abstract</h3>
              {!e.translated_abstract &&
                abstractTranslatingId !== e.id &&
                !abstractTranslatingError && (
                  <button
                    className="inbox-detail-translate-btn"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      handleTranslateAbstract(e);
                    }}
                  >
                    Translate
                  </button>
                )}
              {e.translated_abstract && abstractTranslatingId !== e.id && (
                <button
                  className="inbox-detail-translate-btn"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    handleReTranslateAbstract(e);
                  }}
                >
                  Re-translate
                </button>
              )}
            </div>
            <div className="inbox-detail-abstract-tabs">
              <button
                className={`inbox-detail-tab ${detailTab === "en" ? "inbox-detail-tab-active" : ""}`}
                onClick={() => setDetailTab("en")}
              >
                English
              </button>
              <button
                className={`inbox-detail-tab ${detailTab === "zh" ? "inbox-detail-tab-active" : ""}`}
                onClick={() => {
                  if (!e.translated_abstract) {
                    handleTranslateAbstract(e);
                  }
                  setDetailTab("zh");
                }}
              >
                Chinese
              </button>
            </div>
            {detailTab === "en" && (
              <div className="inbox-detail-abstract-content">
                <p>{e.abstract}</p>
              </div>
            )}
            {detailTab === "zh" && (
              <div className="inbox-detail-abstract-content">
                {e.translated_abstract ? (
                  <p>{e.translated_abstract}</p>
                ) : abstractTranslatingId === e.id ? (
                  <div className="inbox-detail-translate-status">
                    <span className="inbox-translate-spinner" />
                    <span className="inbox-translate-label">
                      Translating...
                    </span>
                  </div>
                ) : abstractTranslatingError ? (
                  <div className="inbox-detail-translate-status inbox-translate-error">
                    <span className="inbox-translate-label">
                      {abstractTranslatingError}
                    </span>
                    <button
                      className="inbox-translate-retry-btn"
                      onClick={() => handleTranslateAbstract(e)}
                    >
                      Retry
                    </button>
                    <button
                      className="inbox-translate-dismiss-btn"
                      onClick={handleDismissAbstractError}
                    >
                      &times;
                    </button>
                  </div>
                ) : (
                  <p className="inbox-detail-translating">
                    Click "Translate" above to translate abstract
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {e.urls && (
          <div className="inbox-detail-urls">
            {e.urls.split("\n").map((url) => (
              <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                {url}
              </a>
            ))}
          </div>
        )}
      </div>
    );
  };

  const allSelected = entries.length > 0 && selectedIds.size === entries.length;
  const someSelected =
    selectedIds.size > 0 && selectedIds.size < entries.length;
  const allSelectedNotInLibrary =
    selectedIds.size > 0 &&
    entries
      .filter((e) => selectedIds.has(e.id))
      .every((e) => !e.added_to_library);

  return (
    <div className="inbox-page">
      {/* Toolbar */}
      <div className="inbox-toolbar">
        <div className="inbox-toolbar-left">
          <button
            className="btn btn-secondary"
            onClick={() => {
              setFocusedId(null);
              setDetailEntry(null);
              setRefreshTick((t) => t + 1);
            }}
            title="Refresh the inbox list"
          >
            Refresh
          </button>
          {allSelectedNotInLibrary && (
            <button
              className="btn btn-primary"
              onClick={handleBatchAddToLibrary}
              disabled={batchAdding}
              title="Add selected entries to library"
            >
              {batchAdding ? "Adding..." : "+ Library"}
            </button>
          )}
          {selectedIds.size > 0 && (
            <button
              className="btn btn-outline"
              onClick={async () => {
                const toTranslate = entries.filter(
                  (e) => selectedIds.has(e.id) && !e.translated_title,
                );
                if (toTranslate.length === 0) return;
                setPendingTranslateIds(new Set(toTranslate.map((e) => e.id)));
                const CHUNK = 3;
                for (let i = 0; i < toTranslate.length; i += CHUNK) {
                  const chunk = toTranslate.slice(i, i + CHUNK);
                  setPendingTranslateIds((prev) => {
                    const next = new Set(prev);
                    for (const e of chunk) next.delete(e.id);
                    return next;
                  });
                  await Promise.all(
                    chunk.map((entry) => handleTranslateTitle(entry)),
                  );
                }
              }}
              title="Translate titles of selected entries (max 3 concurrent)"
            >
              Translate
            </button>
          )}
          {selectedIds.size > 0 && (
            <div className="more-menu-wrap" ref={moreMenuRef}>
              <button
                className="btn btn-outline"
                onClick={() => setShowMoreMenu((v) => !v)}
                title="More actions"
                aria-label="More actions"
              >
                More
              </button>
              {showMoreMenu && (
                <div className="more-menu-popup">
                  <button
                    className="more-menu-item"
                    onClick={async () => {
                      setShowMoreMenu(false);
                      for (const id of selectedIds) {
                        const entry = entries.find((e) => e.id === id);
                        if (entry && !entry.is_read) {
                          await handleMarkRead(id);
                        }
                      }
                    }}
                  >
                    Mark as Read
                  </button>
                  <button
                    className="more-menu-item"
                    onClick={async () => {
                      setShowMoreMenu(false);
                      for (const id of selectedIds) {
                        const entry = entries.find((e) => e.id === id);
                        if (entry && entry.is_read) {
                          await handleRestore(id);
                        }
                      }
                    }}
                  >
                    Mark as Unread
                  </button>
                  {archivedView === "inbox" && (
                    <button
                      className="more-menu-item"
                      onClick={async () => {
                        setShowMoreMenu(false);
                        const ids = entries
                          .filter(
                            (e) => selectedIds.has(e.id) && !e.archived_at,
                          )
                          .map((e) => e.id);
                        for (const id of ids) {
                          await handleArchive(id);
                        }
                      }}
                    >
                      Archive Selected
                    </button>
                  )}
                  {archivedView === "archived" && (
                    <button
                      className="more-menu-item"
                      onClick={async () => {
                        setShowMoreMenu(false);
                        const ids = entries
                          .filter((e) => selectedIds.has(e.id) && e.archived_at)
                          .map((e) => e.id);
                        for (const id of ids) {
                          await handleUnarchive(id);
                        }
                      }}
                    >
                      Unarchive Selected
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <button className="btn btn-primary" onClick={handleOpenFetchDialog}>
            Fetch
          </button>
        </div>
        <form
          className="inbox-search-form"
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="inbox-search-bar">
            <input
              ref={searchInputRef}
              type="search"
              placeholder="Search inbox..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
        </form>
      </div>

      {/* Pagination bar (full width, outside SplitDetailLayout) */}
      {!loading && total > 0 && (
        <div className="inbox-pagination-bar">
          <div className="inbox-page-size-selector">
            <span className="inbox-page-size-label">Show</span>
            <select
              className="form-input inbox-page-size-select"
              value={String(pageSize)}
              onChange={(e) => {
                const newSize = Number(e.target.value);
                onPageSizeChange(newSize);
                setCurrentPage(0);
              }}
            >
              {PAGE_SIZE_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="inbox-page-size-label">per page</span>
          </div>
          <div className="inbox-page-filter-group">
            <span className="inbox-page-label">
              {archivedView === "archived" ? "Archived" : "Inbox"}
            </span>
            <span className="status-count">{total}</span>
          </div>
          <span className="inbox-status-count">
            {currentPage * pageSize + 1}–
            {Math.min((currentPage + 1) * pageSize, total)} of {total}
          </span>
          <div className="inbox-page-right-group">
            <div className="inbox-pagination">
              <button
                className="btn btn-small"
                disabled={currentPage <= 0}
                onClick={() => {
                  pendingPageNavRef.current = -2;
                  setCurrentPage((p) => Math.max(0, p - 1));
                }}
              >
                &lt;
              </button>
              {pageInput !== null ? (
                <input
                  className="library-table-page-input"
                  type="text"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={(e) => {
                    const p = parseInt(e.target.value, 10);
                    const maxPage = Math.max(1, Math.ceil(total / pageSize));
                    if (!isNaN(p) && p >= 1 && p <= maxPage) {
                      pendingPageNavRef.current = -2;
                      setCurrentPage(p - 1);
                    }
                    setPageInput(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      (e.target as HTMLInputElement).blur();
                    }
                    if (e.key === "Escape") {
                      setPageInput(null);
                    }
                  }}
                  autoFocus
                />
              ) : (
                <span
                  className="library-table-page-text"
                  onClick={() => setPageInput(String(currentPage + 1))}
                  title="Click to jump to page"
                >
                  {currentPage + 1}
                </span>
              )}
              <span className="library-table-page-info">
                / {Math.max(1, Math.ceil(total / pageSize))}
              </span>
              <button
                className="btn btn-small"
                disabled={currentPage >= Math.ceil(total / pageSize) - 1}
                onClick={() => {
                  pendingPageNavRef.current = -2;
                  setCurrentPage((p) => p + 1);
                }}
              >
                &gt;
              </button>
            </div>
            {Object.keys(colWidths).length > 0 && (
              <button
                className="inbox-col-reset-btn"
                onClick={handleResetColumnWidths}
                title="Reset column widths to default"
              >
                Reset widths
              </button>
            )}
            <PreviewToggle
              detailVisible={detailVisible}
              panelPos={previewPanelPos}
              onToggle={handleToggleDetail}
              onPanelPosChange={(pos) => onPreviewPanelPosChange?.(pos)}
            />
            {onCalendarToggle && (
              <button
                className={`btn btn-small preview-toggle-btn ${showCalendar ? "active" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCalendarToggle();
                }}
                title="Calendar view"
                style={
                  showCalendar
                    ? { background: "var(--accent)", color: "#fff" }
                    : undefined
                }
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
                  <line x1="16" y1="2" x2="16" y2="6" />
                  <line x1="8" y1="2" x2="8" y2="6" />
                  <line x1="3" y1="10" x2="21" y2="10" />
                </svg>
              </button>
            )}
          </div>
        </div>
      )}

      <SplitDetailLayout
        panelPos={previewPanelPos}
        panelSize={previewPanelSize}
        onPanelSizeChange={onPreviewPanelSizeChange!}
        detailVisible={detailVisible}
        onToggleDetail={handleToggleDetail}
        list={
          <>
            {/* Loading state: spinner while entries are fetched */}
            {loading && (
              <div className="inbox-loading-container">
                <div className="inbox-loading-animation">
                  <div className="inbox-loading-spinner">
                    <div className="inbox-spinner-ring" />
                  </div>
                  <div className="inbox-loading-text">
                    Loading inbox data...
                  </div>
                </div>
              </div>
            )}

            {/* Load failure: show error + Retry instead of a misleading empty list */}
            {!loading && loadError && (
              <div className="inbox-error-container">
                <div className="inbox-error-title">
                  Failed to load inbox data
                </div>
                <div className="inbox-error-detail">{loadError}</div>
                <button
                  className="btn btn-sm"
                  onClick={() => {
                    initialLoadRetriesRef.current = 0;
                    setRefreshTick((t) => t + 1);
                  }}
                >
                  Retry
                </button>
              </div>
            )}

            {/* Entries list */}
            {!loading && !loadError && (
              <div className="inbox-entries-list" ref={entriesListRef}>
                {entries.length === 0 ? (
                  <div
                    className="empty-state"
                    style={{ padding: "2rem", textAlign: "center" }}
                  >
                    {searchQuery ? (
                      <>
                        <p
                          style={{
                            fontSize: "14px",
                            color: "var(--text-secondary)",
                            marginBottom: "0.5rem",
                          }}
                        >
                          No results for "<strong>{searchQuery}</strong>"
                        </p>
                        <p
                          style={{
                            fontSize: "12px",
                            color: "var(--text-muted)",
                          }}
                        >
                          Try a different search term
                        </p>
                      </>
                    ) : (
                      <>
                        <p
                          style={{
                            fontSize: "14px",
                            color: "var(--text-secondary)",
                            marginBottom: "0.5rem",
                          }}
                        >
                          No papers in inbox
                        </p>
                        <p
                          style={{
                            fontSize: "12px",
                            color: "var(--text-muted)",
                          }}
                        >
                          Define rules and click "Fetch" to scan PubMed
                        </p>
                      </>
                    )}
                  </div>
                ) : (
                  <table className="library-table inbox-table">
                    <thead>
                      <tr>
                        <th
                          className="library-table-th-num"
                          style={{
                            width: colWidths.num
                              ? `${colWidths.num}px`
                              : undefined,
                          }}
                        >
                          #
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) => handleColResizeStart("num", e)}
                          />
                        </th>
                        <th className="library-table-th-check">
                          <input
                            type="checkbox"
                            className="table-checkbox"
                            checked={allSelected}
                            ref={(el) => {
                              if (el) el.indeterminate = someSelected;
                            }}
                            onChange={toggleSelectAll}
                            onClick={(e) => (e.target as HTMLElement).blur()}
                          />
                        </th>
                        <th
                          className="library-table-th-star"
                          style={{
                            width: colWidths.star
                              ? `${colWidths.star}px`
                              : undefined,
                          }}
                          aria-label="Star"
                        >
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) => handleColResizeStart("star", e)}
                          />
                        </th>
                        <th
                          className="library-table-th-title"
                          style={{
                            width: colWidths.title
                              ? `${colWidths.title}px`
                              : undefined,
                          }}
                        >
                          Title
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) =>
                              handleColResizeStart("title", e)
                            }
                          />
                        </th>
                        <th
                          className="library-table-th"
                          style={{
                            width: colWidths.authors
                              ? `${colWidths.authors}px`
                              : undefined,
                          }}
                        >
                          Authors
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) =>
                              handleColResizeStart("authors", e)
                            }
                          />
                        </th>
                        <th
                          className="library-table-th"
                          style={{
                            width: colWidths.journal
                              ? `${colWidths.journal}px`
                              : undefined,
                          }}
                        >
                          Journal
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) =>
                              handleColResizeStart("journal", e)
                            }
                          />
                        </th>
                        <th
                          className="library-table-th-numeric"
                          style={{
                            width: colWidths.year
                              ? `${colWidths.year}px`
                              : undefined,
                          }}
                        >
                          Year
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) => handleColResizeStart("year", e)}
                          />
                        </th>
                        <th
                          className="library-table-th"
                          style={{
                            width: colWidths.source
                              ? `${colWidths.source}px`
                              : undefined,
                          }}
                        >
                          Source
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) =>
                              handleColResizeStart("source", e)
                            }
                          />
                        </th>
                        <th
                          className="library-table-th-numeric"
                          style={{
                            width: colWidths.source_seq
                              ? `${colWidths.source_seq}px`
                              : undefined,
                          }}
                        >
                          #
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) =>
                              handleColResizeStart("source_seq", e)
                            }
                          />
                        </th>
                        <th
                          className="library-table-th-numeric"
                          style={{
                            width: colWidths.added
                              ? `${colWidths.added}px`
                              : undefined,
                          }}
                        >
                          {archivedView === "archived" ? "Archived" : "Added"}
                          <div
                            className="col-resize-handle"
                            onMouseDown={(e) =>
                              handleColResizeStart("added", e)
                            }
                          />
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((entry, index) => {
                        const isUnread = !entry.is_read;
                        const isSelected = selectedIds.has(entry.id);
                        const isActLoading = actionLoading === entry.id;
                        const isTranslating = translatingIds.has(entry.id);
                        const isPending = pendingTranslateIds.has(entry.id);
                        const transError = translatingError[entry.id];

                        // Resolve matched rule labels
                        let matchedRules: InboxRule[] = [];
                        try {
                          const ids: number[] = JSON.parse(
                            entry.matched_rule_ids || "[]",
                          );
                          matchedRules = rules.filter((r) =>
                            ids.includes(r.id),
                          );
                        } catch {
                          // ignore
                        }
                        const matchedLabels = [
                          ...new Set(
                            matchedRules
                              .map((r) => r.label_name)
                              .filter(Boolean),
                          ),
                        ];

                        return (
                          <tr
                            key={entry.id}
                            data-entry-id={entry.id}
                            className={`library-table-row ${isSelected ? "checked" : ""} ${focusedId === entry.id ? "inbox-row-focused" : ""}`}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setContextMenu({
                                x: e.clientX,
                                y: e.clientY,
                                entry,
                              });
                            }}
                            onClick={() => {
                              if (!entry.is_read) {
                                handleMarkRead(entry.id);
                              }
                              setFocusedId(entry.id);
                              if (detailVisible) {
                                setDetailEntry(entry);
                                setDetailTab("en");
                                ensureDetailNavLoaded();
                              }
                            }}
                          >
                            {/* Number column */}
                            <td
                              className="library-table-td-num library-table-td-numeric"
                              style={{
                                width: colWidths.num
                                  ? `${colWidths.num}px`
                                  : undefined,
                              }}
                            >
                              {currentPage * pageSize + index + 1}
                            </td>
                            {/* Checkbox */}
                            <td
                              className="library-table-td-check"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="checkbox"
                                className="table-checkbox"
                                checked={isSelected}
                                onChange={() => toggleSelect(entry.id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  (e.target as HTMLElement).blur();
                                }}
                              />
                            </td>

                            {/* Star */}
                            <td
                              className="library-table-td-star"
                              onClick={(e) => e.stopPropagation()}
                              style={{
                                width: colWidths.star
                                  ? `${colWidths.star}px`
                                  : undefined,
                              }}
                            >
                              <button
                                className={`star-btn ${entryStars[entry.id] ? "starred" : ""}`}
                                tabIndex={-1}
                                style={
                                  entryStars[entry.id]
                                    ? {
                                        color: getStarDef(entryStars[entry.id])
                                          .color,
                                      }
                                    : undefined
                                }
                                title={
                                  entryStars[entry.id]
                                    ? `${
                                        getStarDef(entryStars[entry.id]).label
                                      } (click to unstar, quick double-click to change)`
                                    : "Star"
                                }
                                onClick={(e) => handleStarClick(entry.id, e)}
                              >
                                {starChar(entryStars[entry.id] || null)}
                              </button>
                            </td>

                            {/* Title */}
                            <td
                              className="library-table-td-title"
                              style={{
                                width: colWidths.title
                                  ? `${colWidths.title}px`
                                  : undefined,
                              }}
                            >
                              <span className="inbox-title-row">
                                {isUnread && (
                                  <span
                                    className="inbox-title-dot"
                                    title="Unread"
                                  >
                                    ●
                                  </span>
                                )}
                                {entry.added_to_library ? (
                                  <span
                                    className="inbox-lib-badge"
                                    title="In Library"
                                  >
                                    L
                                  </span>
                                ) : null}
                                <span
                                  className={`library-table-title-text ${isUnread ? "inbox-title-unread" : ""}`}
                                >
                                  {highlightMatch(
                                    entry.title || "Untitled",
                                    searchQuery,
                                  )}
                                </span>
                              </span>

                              {/* Translation: waiting */}
                              {isPending && !isTranslating && (
                                <div className="inbox-translate-status">
                                  <span className="inbox-translate-label inbox-translate-waiting">
                                    Waiting...
                                  </span>
                                </div>
                              )}

                              {/* Translation: loading */}
                              {isTranslating && (
                                <div className="inbox-translate-status">
                                  <span className="inbox-translate-spinner" />
                                  <span className="inbox-translate-label">
                                    Translating...
                                  </span>
                                </div>
                              )}

                              {/* Translation: error */}
                              {transError && !isTranslating && (
                                <div className="inbox-translate-status inbox-translate-error">
                                  <span className="inbox-translate-label">
                                    {transError}
                                  </span>
                                  <button
                                    className="inbox-translate-retry-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleTranslateTitle(entry);
                                    }}
                                    title="Retry"
                                  >
                                    Retry
                                  </button>
                                  <button
                                    className="inbox-translate-dismiss-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDismissTranslateError(entry.id);
                                    }}
                                    title="Dismiss"
                                  >
                                    &times;
                                  </button>
                                </div>
                              )}

                              {/* Translation: result */}
                              {entry.translated_title && !isTranslating && (
                                <span className="inbox-translated-row">
                                  <span className="inbox-translated-text">
                                    <span className="library-table-title-translated">
                                      {highlightMatch(
                                        entry.translated_title,
                                        searchQuery,
                                      )}
                                    </span>
                                  </span>
                                </span>
                              )}
                              {/* Labels row inside title cell */}
                              {matchedLabels.length > 0 && (
                                <div className="lib-labels-row">
                                  {matchedLabels.map((lb) => (
                                    <span
                                      key={lb}
                                      className={`item-label-badge ${labelColorClass(lb)}`}
                                    >
                                      {lb}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>

                            {/* Authors */}
                            <td
                              className="library-table-td"
                              style={{
                                width: colWidths.authors
                                  ? `${colWidths.authors}px`
                                  : undefined,
                              }}
                            >
                              {entry.authors
                                ? highlightMatch(
                                    entry.authors.split("\n")[0],
                                    searchQuery,
                                  )
                                : ""}
                            </td>

                            {/* Journal */}
                            <td
                              className="library-table-td"
                              style={{
                                width: colWidths.journal
                                  ? `${colWidths.journal}px`
                                  : undefined,
                              }}
                            >
                              {entry.journal
                                ? highlightMatch(entry.journal, searchQuery)
                                : ""}
                            </td>

                            {/* Year */}
                            <td
                              className="library-table-td library-table-td-numeric"
                              style={{
                                width: colWidths.year
                                  ? `${colWidths.year}px`
                                  : undefined,
                              }}
                            >
                              {entry.pub_year || ""}
                            </td>

                            {/* Source file */}
                            <td
                              className="library-table-td"
                              style={{
                                width: colWidths.source
                                  ? `${colWidths.source}px`
                                  : undefined,
                              }}
                            >
                              {entry.source || ""}
                            </td>

                            {/* Article index within source */}
                            <td
                              className="library-table-td library-table-td-numeric"
                              style={{
                                width: colWidths.source_seq
                                  ? `${colWidths.source_seq}px`
                                  : undefined,
                              }}
                            >
                              {entry.source_seq || ""}
                            </td>

                            {/* Added / Archived time */}
                            <td
                              className="library-table-td library-table-td-numeric"
                              style={{
                                width: colWidths.added
                                  ? `${colWidths.added}px`
                                  : undefined,
                              }}
                            >
                              {archivedView === "archived"
                                ? formatDate(
                                    entry.archived_at || entry.created_at,
                                  )
                                : formatDate(entry.created_at)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </>
        }
        detail={renderDetailView()}
      />

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          className="context-menu"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 180),
            top: Math.min(contextMenu.y, window.innerHeight - 120),
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Preview */}
          <div
            className="context-menu-item"
            onClick={() => {
              setContextMenu(null);
              const entry = contextMenu.entry;
              if (!entry.is_read) {
                handleMarkRead(entry.id);
              }
              setFocusedId(entry.id);
              setDetailEntry(entry);
              setDetailTab("en");
              ensureDetailNavLoaded();
              if (!detailVisible) {
                onToggleDetail();
              }
            }}
          >
            <span className="context-menu-icon">{"\u25B6"}</span>
            Preview
          </div>

          {/* Divider before library actions */}
          <div className="context-menu-divider" />

          {(() => {
            const entry = contextMenu.entry;
            return (
              <>
                {!entry.added_to_library && (
                  <div
                    className="context-menu-item"
                    onClick={() => {
                      const id = entry.id;
                      setContextMenu(null);
                      handleAddToLibrary(id);
                    }}
                  >
                    <span className="context-menu-icon">{"\u2795"}</span>
                    Add to library
                  </div>
                )}
                {entry.archived_at ? (
                  <div
                    className="context-menu-item"
                    onClick={() => {
                      setContextMenu(null);
                      handleUnarchive(entry.id);
                    }}
                  >
                    <span className="context-menu-icon">{"\u21A9"}</span>
                    Unarchive
                  </div>
                ) : (
                  <div
                    className="context-menu-item"
                    onClick={() => {
                      setContextMenu(null);
                      handleArchive(entry.id);
                    }}
                  >
                    <span className="context-menu-icon">{"\u25A3"}</span>
                    Archive
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {showFetchDialog && (
        <FetchDialog
          rules={rules}
          pubmedDataDir={pubmedDataDir}
          canOpenFolder={canOpenFolder}
          initialMaxAgeYears={inboxMaxAgeYears}
          onMaxAgeYearsChange={setInboxMaxAgeYearsState}
          onClose={() => setShowFetchDialog(false)}
          onDone={() => handleFetchDialogDone()}
        />
      )}

      {showRulesDialog && (
        <div className="dialog-overlay" onClick={onCloseRulesDialog}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-header">
              <h2>Inbox Rules</h2>
              <button className="dialog-close" onClick={onCloseRulesDialog}>
                &times;
              </button>
            </div>
            <div className="dialog-body" style={{ padding: 0 }}>
              <RulesEditor />
            </div>
          </div>
        </div>
      )}

      {addDialogEntry && (
        <AddToLibraryDialog
          entry={addDialogEntry}
          onConfirm={(note) => confirmAddToLibrary(addDialogEntry.id, note)}
          onClose={() => setAddDialogEntry(null)}
        />
      )}
    </div>
  );
}
