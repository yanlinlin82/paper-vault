import { useState, useEffect, useCallback, useRef } from "react";
import type { Paper, Stats } from "./types";
import {
  fetchPapers,
  fetchStats,
  fetchTrashedPapers,
  fetchTrashStats,
  touchPaper,
  trashPaper,
  restorePaper,
  deletePaperPermanently,
  emptyTrash,
  translatePapersBatch,
  setStar,
  removeStar,
  startReindex,
  fetchReindexProgress,
  addPaperLabel,
} from "./api";
import type { ReindexProgress } from "./api";
import { parseHash, buildHash } from "./urlState";
import type { View } from "./urlState";
import Sidebar from "./components/Sidebar";
import CalendarView from "./components/CalendarView";
import PaperList from "./components/PaperList";
import PaperDetail from "./components/PaperDetail";
import SearchBar from "./components/SearchBar";
import AddPaperDialog from "./components/AddPaperDialog";
import BatchLabelDialog from "./components/BatchLabelDialog";
import BatchDownloadDialog from "./components/BatchDownloadDialog";
import LabelManagerDialog from "./components/LabelManagerDialog";
import ThemeToggle from "./components/ThemeToggle";
import ResizableHandle from "./components/ResizableHandle";
import "./App.css";

const MIN_SIDEBAR = 140;
const MAX_SIDEBAR = 400;

const LS_KEY_SIDEBAR = "paper-vault:sidebarWidth";
const LS_KEY_OPEN_TABS = "paper-vault:openTabs";

interface OpenTabInfo {
  key: string;
  title: string;
  /** Cached paper object, set when the tab is opened so PaperDetail has
   *  data even if the paper is not yet indexed or outside the first 2000. */
  paper?: Paper;
}

function loadNumber(key: string, fallback: number): number {
  try {
    const v = localStorage.getItem(key);
    return v !== null ? Number(v) : fallback;
  } catch {
    return fallback;
  }
}

function loadOpenTabs(): OpenTabInfo[] {
  try {
    const v = localStorage.getItem(LS_KEY_OPEN_TABS);
    return v ? JSON.parse(v) : [];
  } catch {
    return [];
  }
}

function saveOpenTabs(tabs: OpenTabInfo[]) {
  try {
    localStorage.setItem(LS_KEY_OPEN_TABS, JSON.stringify(tabs));
  } catch {
    // ignore
  }
}

/* ── Initialise state from URL hash ─────────────────────────────── */

const initialURL = parseHash();

export default function App() {
  const [view, setView] = useState<View>(initialURL.view);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [allPapers, setAllPapers] = useState<Paper[]>([]);
  const [paperTotal, setPaperTotal] = useState(0);
  const [currentPage, setCurrentPage] = useState(0);
  const [trashPapers, setTrashPapers] = useState<Paper[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [trashCount, setTrashCount] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialURL.selectedKey,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [filterYear, setFilterYear] = useState<string | null>(
    initialURL.filterYear,
  );
  const [filterType, setFilterType] = useState<string | null>(
    initialURL.filterType,
  );
  const [filterLabel, setFilterLabel] = useState<string | null>(
    initialURL.filterLabel,
  );
  const [labelIncludeSub, setLabelIncludeSub] = useState(true);
  const [filterPreset, setFilterPreset] = useState<string | null>(
    initialURL.filterPreset ?? null,
  );
  const [sortColumn, setSortColumn] = useState("added_at");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [dateFrom, setDateFrom] = useState<string | null>(null);
  const [dateTo, setDateTo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [showTranslation, setShowTranslation] = useState(true);
  const [paperTabHint, setPaperTabHint] = useState<{
    leftTab?: string;
    sidebarTab?: string;
  }>({});
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    loadNumber(LS_KEY_SIDEBAR, 220),
  );
  const [paperSidebarWidth, setPaperSidebarWidth] = useState(() =>
    loadNumber("paper-vault:paperSidebarWidth", 380),
  );
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showLabelManager, setShowLabelManager] = useState(false);
  const [showBatchLabel, setShowBatchLabel] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [showBatchDownload, setShowBatchDownload] = useState(false);
  const [calendarYear, setCalendarYear] = useState(() =>
    new Date().getFullYear(),
  );
  const [pageInput, setPageInput] = useState<string | null>(null);
  const [reindexProgress, setReindexProgress] =
    useState<ReindexProgress | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());

  /* ── Tab management ───────────────────────────────────────────── */
  const [openTabs, setOpenTabs] = useState<OpenTabInfo[]>(() => {
    const saved = loadOpenTabs();
    return saved;
  });
  const [activeTabId, setActiveTabId] = useState<string>(
    openTabs.some((t) => t.key === initialURL.selectedKey)
      ? initialURL.selectedKey!
      : "library",
  );

  /* ── Guard against re-entrant hash updates ─────────────────────── */
  const syncingFromHash = useRef(false);
  const appChangedHash = useRef(false);

  const restoreSelectedRef = useRef(false);

  // Persist open tabs to localStorage
  useEffect(() => {
    saveOpenTabs(openTabs);
  }, [openTabs]);

  // ── Load active papers (filtered for library) ────────────────

  const getFilterParams = useCallback((): Record<
    string,
    string | number | boolean
  > => {
    const params: Record<string, string | number | boolean> = {};
    if (searchQuery) params.query = searchQuery;
    if (filterYear) params.year = filterYear;
    if (filterType) params.type = filterType;
    if (filterLabel) {
      params.label = filterLabel;
      if (labelIncludeSub) params.label_include_sub = true;
    }
    params.sort_by = sortColumn;
    params.sort_dir = sortDirection;
    if (filterPreset) params.preset = filterPreset;
    if (dateFrom) params.date_from = dateFrom;
    if (dateTo) params.date_to = dateTo;
    return params;
  }, [
    searchQuery,
    filterYear,
    filterType,
    filterLabel,
    labelIncludeSub,
    sortColumn,
    sortDirection,
    filterPreset,
    dateFrom,
    dateTo,
  ]);

  const PAGE_SIZE = 25;

  const goToPage = useCallback(
    async (page: number, autoSelect?: "first" | "last") => {
      if (page < 0) return;
      setCurrentPage(page);
      setLoading(true);
      try {
        const offset = page * PAGE_SIZE;
        const params = { ...getFilterParams(), limit: PAGE_SIZE, offset };
        console.log("[goToPage] fetching with params:", JSON.stringify(params));
        const result = await fetchPapers(params);
        console.log(
          "[goToPage] got items:",
          result.items.length,
          "total:",
          result.total,
        );
        setPapers(result.items);
        setPaperTotal(result.total);
        if (autoSelect === "first" && result.items.length > 0) {
          setSelectedKey(result.items[0].key);
        } else if (autoSelect === "last" && result.items.length > 0) {
          setSelectedKey(result.items[result.items.length - 1].key);
        }
      } catch (e) {
        console.error("Failed to load papers:", e);
        setPapers([]);
        setPaperTotal(0);
      } finally {
        setLoading(false);
      }
    },
    [getFilterParams],
  );

  const loadPapers = useCallback(async () => {
    await goToPage(0);
  }, [goToPage]);

  // ── Load all papers (unfiltered, for paper tabs) ───────────────

  const loadAllPapers = useCallback(async () => {
    try {
      // Load a generous initial batch for tab metadata lookups
      const result = await fetchPapers({ limit: 2000, offset: 0 });
      setAllPapers(result.items);
    } catch (e) {
      console.error("Failed to load all papers:", e);
    }
  }, []);

  // Reset labelIncludeSub to default (true) when switching to a different label
  useEffect(() => {
    setLabelIncludeSub(true);
  }, [filterLabel]);

  // Reset to page 0 when filters change
  useEffect(() => {
    setCurrentPage(0);
  }, [
    searchQuery,
    filterYear,
    filterType,
    filterLabel,
    labelIncludeSub,
    sortColumn,
    sortDirection,
    filterPreset,
    dateFrom,
    dateTo,
  ]);

  // ── Load trashed papers ─────────────────────────────────────────

  const loadTrash = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchTrashedPapers();
      setTrashPapers(data);
    } catch (e) {
      console.error("Failed to load trash:", e);
      setTrashPapers([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Load stats ──────────────────────────────────────────────────

  const loadStats = useCallback(async () => {
    try {
      const [s, t] = await Promise.all([fetchStats(), fetchTrashStats()]);
      setStats(s);
      setTrashCount(t.total);
    } catch {
      // ignore
    }
  }, []);

  // ── Initial loads ───────────────────────────────────────────────

  useEffect(() => {
    loadPapers();
    loadAllPapers();
    loadStats();
  }, [loadPapers, loadAllPapers, loadStats]);

  // ── Reindex progress polling (on-demand, no idle polling) ────

  const startReindexPolling = useCallback(() => {
    let mounted = true;
    let pollTimer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      try {
        const progress = await fetchReindexProgress();
        if (!mounted) return;
        console.log("[reindex] progress:", JSON.stringify(progress));
        setReindexProgress(progress);
        if (progress.status === "building") {
          pollTimer = setTimeout(poll, 1000);
        } else if (progress.status === "ready" || progress.status === "error") {
          // Index became ready: refresh data
          loadPapers();
          loadAllPapers();
          loadStats();
          // Stop polling — status will be reset to "idle" on next check
        }
        // idle → stop, do not poll further
      } catch {
        // Network error, stop polling
      }
    };

    poll();

    return () => {
      mounted = false;
      clearTimeout(pollTimer);
    };
  }, [loadPapers, loadAllPapers, loadStats]);

  // Check once on mount; only continue if a build is already in progress
  useEffect(() => {
    const cleanup = startReindexPolling();
    return cleanup;
  }, [startReindexPolling]);

  /* ── Batch actions ──────────────────────────────────────────── */
  const handleBatchTrash = useCallback(async () => {
    const keys = Array.from(checkedKeys);
    if (keys.length === 0) return;
    const msg =
      keys.length === 1
        ? `Move "${keys[0]}" to trash?`
        : `Move ${keys.length} papers to trash?`;
    if (!window.confirm(msg)) return;
    await Promise.allSettled(keys.map((k) => trashPaper(k)));
    setCheckedKeys(new Set());
    setSelectedKey((prev) => (prev && checkedKeys.has(prev) ? null : prev));
    await Promise.all([loadPapers(), loadAllPapers(), loadStats()]);
  }, [checkedKeys, loadPapers, loadAllPapers, loadStats]);

  const handleBatchTranslate = useCallback(async () => {
    const keys = Array.from(checkedKeys);
    if (keys.length === 0) return;
    setTranslating(true);
    try {
      await translatePapersBatch({ keys });
      setCheckedKeys(new Set());
      await Promise.all([loadPapers(), loadAllPapers()]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      alert(`Translation failed: ${msg}`);
    } finally {
      setTranslating(false);
    }
  }, [checkedKeys, loadPapers, loadAllPapers]);

  const handleBatchDownload = useCallback(async () => {
    const keys = Array.from(checkedKeys);
    if (keys.length === 0) return;
    setShowBatchDownload(true);
  }, [checkedKeys]);

  const handleBatchDownloadDone = useCallback(async () => {
    setShowBatchDownload(false);
    setCheckedKeys(new Set());
    if (view === "trash") {
      await loadTrash();
    } else {
      await loadPapers();
    }
    await loadAllPapers();
    await loadStats();
  }, [view, loadPapers, loadTrash, loadAllPapers, loadStats]);

  const handleBatchStar = useCallback(
    async (keys: string[], star: string | null) => {
      try {
        if (star) {
          await Promise.allSettled(keys.map((k) => setStar(k, star)));
        } else {
          await Promise.allSettled(keys.map((k) => removeStar(k)));
        }
        // Update local state optimistically
        const delta = star ? keys.length : -keys.length;
        setPapers((prev) =>
          prev.map((p) => (keys.includes(p.key) ? { ...p, star } : p)),
        );
        setAllPapers((prev) =>
          prev.map((p) => (keys.includes(p.key) ? { ...p, star } : p)),
        );
        setStats((prev) => {
          if (!prev) return prev;
          return { ...prev, starred: prev.starred + delta };
        });
        setCheckedKeys(new Set());
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("Batch star failed:", msg);
      }
    },
    [],
  );

  const handlePaperSidebarResize = useCallback((delta: number) => {
    setPaperSidebarWidth((w) => {
      const next = w - delta;
      const maxW = Math.round(window.innerWidth * 0.5);
      return Math.max(300, Math.min(next, maxW));
    });
  }, []);

  // When switching to trash view, load trashed papers
  useEffect(() => {
    if (view === "trash") {
      loadTrash();
    }
  }, [view, loadTrash]);

  // Restore selected paper after initial load, then clear selection if invalid
  useEffect(() => {
    if (loading || papers.length === 0) return;
    if (
      selectedKey &&
      !papers.find((p) => p.key === selectedKey) &&
      !restoreSelectedRef.current
    ) {
      setSelectedKey(null);
    }
    restoreSelectedRef.current = true;
  }, [loading, papers, selectedKey]);

  // Also clear selection when view changes if paper not found
  useEffect(() => {
    const currentPapers = view === "trash" ? trashPapers : papers;
    if (currentPapers.length === 0) return;
    if (selectedKey && !currentPapers.find((p) => p.key === selectedKey)) {
      setSelectedKey(null);
    }
  }, [view, papers, trashPapers, selectedKey]);

  // ── Persist panel widths ────────────────────────────────────────

  useEffect(() => {
    localStorage.setItem(LS_KEY_SIDEBAR, String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    localStorage.setItem(
      "paper-vault:paperSidebarWidth",
      String(paperSidebarWidth),
    );
  }, [paperSidebarWidth]);

  // ── Sync URL hash → state (browser back/forward) ───────────────

  useEffect(() => {
    const onHashChange = () => {
      syncingFromHash.current = true;
      const u = parseHash();
      setView(u.view);
      setFilterYear(u.filterYear);
      setFilterType(u.filterType);
      setFilterLabel(u.filterLabel);
      setFilterPreset(u.filterPreset);
      setSelectedKey(u.selectedKey);
      // Only clear non-hash state on real browser navigation (back/forward),
      // not when the app itself changes the hash (e.g. selectedKey during pagination).
      if (!appChangedHash.current) {
        setSearchQuery("");
        setDateFrom(null);
        setDateTo(null);
      }
      appChangedHash.current = false;
      syncingFromHash.current = false;
    };

    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // ── Sync state → URL hash (user clicks) ────────────────────────

  useEffect(() => {
    if (syncingFromHash.current) return;
    const hash = buildHash({
      view,
      filterYear,
      filterType,
      filterLabel,
      filterPreset,
      selectedKey,
    });
    if (window.location.hash !== hash) {
      appChangedHash.current = true;
      window.location.hash = hash;
    }
  }, [view, filterYear, filterType, filterLabel, filterPreset, selectedKey]);

  // ── Actions ─────────────────────────────────────────────────────

  const handleStarChange = useCallback(
    (key: string, newStar: string | null) => {
      let delta = 0;
      setPapers((prev) => {
        const oldPaper = prev.find((p) => p.key === key);
        if (!oldPaper) return prev;
        delta = (newStar ? 1 : 0) - (oldPaper.star ? 1 : 0);
        return prev.map((p) => (p.key === key ? { ...p, star: newStar } : p));
      });
      setAllPapers((prev) =>
        prev.map((p) => (p.key === key ? { ...p, star: newStar } : p)),
      );
      if (delta !== 0) {
        setStats((prev) => {
          if (!prev) return prev;
          return { ...prev, starred: prev.starred + delta };
        });
      }
    },
    [],
  );

  const handleRefreshAll = useCallback(async () => {
    if (view === "trash") {
      await loadTrash();
    } else {
      await loadPapers();
    }
    await loadAllPapers();
    await loadStats();
  }, [view, loadPapers, loadTrash, loadAllPapers, loadStats]);

  const handleTrash = useCallback(
    async (key: string) => {
      await trashPaper(key);
      const trashed = papers.find((p) => p.key === key);
      setPapers((prev) => prev.filter((p) => p.key !== key));
      setAllPapers((prev) => prev.filter((p) => p.key !== key));
      setTrashCount((prev) => prev + 1);
      setSelectedKey(null);
      // Close the tab for the trashed paper
      setOpenTabs((prev) => prev.filter((t) => t.key !== key));
      if (activeTabId === key) {
        setActiveTabId("library");
      }
      if (trashed && stats) {
        const byYear = { ...stats.by_year };
        if (trashed.year && byYear[trashed.year] != null) {
          byYear[trashed.year] -= 1;
        }
        const byType = { ...stats.by_type };
        if (byType[trashed.entry_type] != null) {
          byType[trashed.entry_type] -= 1;
        }
        setStats({
          total: stats.total - 1,
          by_year: byYear,
          by_type: byType,
          starred: stats.starred - (trashed.star ? 1 : 0),
        });
      }
    },
    [papers, stats, activeTabId],
  );

  const handleRestore = useCallback(
    async (key: string, trashKey?: string) => {
      try {
        // Check if a paper with this key already exists in the library
        const exists = allPapers.some((p) => p.key === key);
        if (exists) {
          const msg = `A paper with key "${key}" already exists in the library. Restore with a modified key instead?`;
          if (!window.confirm(msg)) return;
        }
        // Use the actual trash directory key for the API call, falling
        // back to the bib key when trash_key is not available.
        const effectiveKey = trashKey || key;
        const result = await restorePaper(effectiveKey);
        // If the key was modified due to a conflict (e.g. "key-1"),
        // update any open tab that referenced the old trashed key.
        if (result.key !== key) {
          setOpenTabs((prev) =>
            prev.map((t) => (t.key === key ? { ...t, key: result.key } : t)),
          );
          if (activeTabId === key) {
            setActiveTabId(result.key);
          }
        }
        await handleRefreshAll();
        // Remove restored key from checked set
        setCheckedKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      } catch (e) {
        console.error("Restore failed:", e);
        const msg = e instanceof Error ? e.message : "Unknown error";
        alert(`Failed to restore paper: ${msg}`);
      }
    },
    [handleRefreshAll, activeTabId, allPapers, setCheckedKeys],
  );

  const handleDeleteForever = useCallback(
    async (key: string) => {
      if (
        !window.confirm(`Permanently delete "${key}"? This cannot be undone.`)
      )
        return;
      await deletePaperPermanently(key);
      setOpenTabs((prev) => prev.filter((t) => t.key !== key));
      if (activeTabId === key) {
        setActiveTabId("library");
      }
      await handleRefreshAll();
      // Remove deleted key from checked set
      setCheckedKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    },
    [handleRefreshAll, activeTabId, setCheckedKeys],
  );

  const handleEmptyTrash = useCallback(async () => {
    if (
      !window.confirm(
        "Permanently delete ALL papers in trash? This cannot be undone.",
      )
    )
      return;
    await emptyTrash();
    setOpenTabs((prev) =>
      prev.filter((t) => allPapers.find((p) => p.key === t.key)),
    );
    await handleRefreshAll();
    setCheckedKeys(new Set());
  }, [handleRefreshAll, allPapers, setCheckedKeys]);

  const handleBatchRestore = useCallback(async () => {
    const keys = Array.from(checkedKeys);
    if (keys.length === 0) return;
    const msg =
      keys.length === 1
        ? `Restore "${keys[0]}"?`
        : `Restore ${keys.length} papers?`;
    if (!window.confirm(msg)) return;
    await Promise.allSettled(
      keys.map((k) => {
        const paper = allPapers.find((p) => p.key === k);
        return handleRestore(k, paper?.trash_key);
      }),
    );
    setCheckedKeys(new Set());
  }, [checkedKeys, allPapers, handleRestore]);

  const handleBatchDeleteForever = useCallback(async () => {
    const keys = Array.from(checkedKeys);
    if (keys.length === 0) return;
    const msg =
      keys.length === 1
        ? `Permanently delete "${keys[0]}"? This cannot be undone.`
        : `Permanently delete ${keys.length} papers? This cannot be undone.`;
    if (!window.confirm(msg)) return;
    await Promise.allSettled(keys.map((k) => handleDeleteForever(k)));
    setCheckedKeys(new Set());
  }, [checkedKeys, handleDeleteForever]);

  const handleViewChange = useCallback((v: View) => {
    setView(v);
    setSelectedKey(null);
    setCheckedKeys(new Set());
    setSearchQuery("");
    setFilterYear(null);
    setFilterType(null);
    setFilterLabel(null);
    setFilterPreset(null);
    setDateFrom(null);
    setDateTo(null);
  }, []);

  const handleDateSelect = useCallback((from: string, to: string) => {
    setDateFrom(from);
    setDateTo(to);
    setView("library");
    setSelectedKey(null);
    setCheckedKeys(new Set());
    setSearchQuery("");
    setFilterYear(null);
    setFilterType(null);
    setFilterLabel(null);
    setFilterPreset(null);
  }, []);

  // ── Tab handlers ────────────────────────────────────────────────

  const handleOpenPaper = useCallback((paper: Paper, tab?: string) => {
    setOpenTabs((prev) => {
      if (prev.find((t) => t.key === paper.key)) return prev;
      return [
        ...prev,
        { key: paper.key, title: paper.title || paper.key, paper },
      ];
    });
    setActiveTabId(paper.key);
    touchPaper(paper.key).catch(() => {});
    // Set tab hint for PaperDetail to read
    const hasPdf = paper.files?.some((f) =>
      f.name.toLowerCase().endsWith(".pdf"),
    );
    setPaperTabHint(
      tab === "fulltext"
        ? { leftTab: "fulltext" }
        : tab === "notes"
          ? { sidebarTab: "notes" }
          : hasPdf
            ? { leftTab: "fulltext" }
            : {},
    );
  }, []);

  const handleCloseTab = useCallback((key: string) => {
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.key === key);
      const newTabs = prev.filter((t) => t.key !== key);
      setActiveTabId((prevActive) => {
        if (prevActive === key) {
          return newTabs.length > 0
            ? newTabs[Math.min(idx, newTabs.length - 1)].key
            : "library";
        }
        return prevActive;
      });
      return newTabs;
    });
  }, []);

  // ── Keyboard shortcuts ──────────────────────────────────────────

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const target = e.target as HTMLElement;
      const inInput = target?.closest?.("input, textarea, [contenteditable]");

      // Ctrl+ shortcuts
      if (ctrl) {
        if (e.key === "w") {
          e.preventDefault();
          if (activeTabId !== "library") {
            handleCloseTab(activeTabId);
          }
          return;
        }

        if (e.key === "q") {
          e.preventDefault();
          const electronAPI = (window as any).electronAPI;
          if (electronAPI?.quitApp) {
            electronAPI.quitApp();
          } else {
            window.close();
          }
          return;
        }

        const num = Number(e.key);
        if (num >= 1 && num <= 9) {
          e.preventDefault();
          if (num === 1) {
            setActiveTabId("library");
          } else {
            const tabIndex = num - 2;
            const tab = openTabs[tabIndex];
            if (tab) {
              setActiveTabId(tab.key);
            }
          }
          return;
        }

        return;
      }

      // Non-Ctrl shortcuts
      if (inInput) return;

      if (e.key === "n" && view !== "trash") {
        e.preventDefault();
        setShowAddDialog(true);
        return;
      }

      if (e.key === "u" && activeTabId !== "library") {
        e.preventDefault();
        setActiveTabId("library");
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    activeTabId,
    handleCloseTab,
    openTabs,
    setActiveTabId,
    view,
    setShowAddDialog,
  ]);

  const handleTabReorder = useCallback((fromIndex: number, toIndex: number) => {
    setOpenTabs((prev) => {
      const newTabs = [...prev];
      const [moved] = newTabs.splice(fromIndex, 1);
      newTabs.splice(toIndex, 0, moved);
      return newTabs;
    });
  }, []);

  // Update tab title and cached paper when allPapers data changes
  useEffect(() => {
    setOpenTabs((prev) =>
      prev.map((tab) => {
        const p = allPapers.find((pp) => pp.key === tab.key);
        if (p) {
          // Always keep the cached paper up-to-date so PaperDetail
          // has the freshest data even if the paper falls outside
          // the currently visible `papers` page.
          return { ...tab, title: p.title || tab.title, paper: p };
        }
        return tab;
      }),
    );
  }, [allPapers]);

  // ── helpers for paper lookup in tabs ────────────────────────────

  const paperMap = useCallback(
    (key: string): Paper | undefined => {
      return allPapers.find((p) => p.key === key);
    },
    [allPapers],
  );

  // ── Derived state ───────────────────────────────────────────────

  const currentPapers = view === "trash" ? trashPapers : papers;

  // ── Build paper tabs data ──────────────────────────────────────

  const paperTabData = openTabs.map((tab) => {
    // Use cached paper from the tab (set when opened, refreshed via the
    // title-sync effect above), falling back to allPapers / trashPapers.
    const paper =
      tab.paper ||
      paperMap(tab.key) ||
      trashPapers.find((p) => p.key === tab.key);
    const isTrash = trashPapers.some((p) => p.key === tab.key);
    const tabView: View = isTrash ? "trash" : "library";
    return {
      key: tab.key,
      title: tab.title,
      view: tabView,
      paper: paper ?? null,
      isTrash,
    };
  });

  /* ── Drag-and-drop reorder state ────────────────────────────── */
  const dragIndexRef = useRef<number | null>(null);

  return (
    <div className="app">
      {/* ── Tab bar at the top of the window ──────────────────── */}
      <nav className="app-tab-bar">
        <div className="app-tab-bar-scroll">
          <div
            className={`app-tab-wrap ${activeTabId === "library" ? "active" : ""}`}
          >
            <button
              className="app-tab"
              onClick={() => setActiveTabId("library")}
            >
              Paper Vault
            </button>
          </div>
          {openTabs.map((tab, index) => (
            <div
              key={tab.key}
              className={`app-tab-wrap ${activeTabId === tab.key ? "active" : ""}`}
              draggable
              onDragStart={(e) => {
                dragIndexRef.current = index;
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(index));
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                e.preventDefault();
                const fromIndex = dragIndexRef.current;
                if (fromIndex !== null && fromIndex !== index) {
                  handleTabReorder(fromIndex, index);
                }
                dragIndexRef.current = null;
              }}
              onDragEnd={() => {
                dragIndexRef.current = null;
              }}
            >
              <button
                className="app-tab"
                onClick={() => setActiveTabId(tab.key)}
              >
                {tab.title}
              </button>
              <button
                className="app-tab-close"
                title="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseTab(tab.key);
                }}
              >
                &times;
              </button>
            </div>
          ))}
        </div>
        <div className="app-tab-trailing">
          <ThemeToggle />
        </div>
      </nav>

      {/* ── Reindex progress bar ─────────────────────────────── */}
      {reindexProgress && reindexProgress.status === "building" && (
        <div className="reindex-bar">
          <div className="reindex-bar-label">
            Building search index... {reindexProgress.percent.toFixed(1)}% (
            {reindexProgress.current}/{reindexProgress.total})
          </div>
          <div className="reindex-bar-track">
            <div
              className="reindex-bar-fill"
              style={{ width: `${reindexProgress.percent}%` }}
            />
          </div>
        </div>
      )}
      {reindexProgress && reindexProgress.status === "error" && (
        <div className="reindex-bar reindex-bar--error">
          <div className="reindex-bar-label">
            Index rebuild failed: {reindexProgress.error}
          </div>
        </div>
      )}

      {/* ── Content area ──────────────────────────────────────── */}
      <div className="app-body">
        {activeTabId === "library" && view === "calendar" ? (
          /* ⭐⭐⭐⭐⭐ Calendar view ⭐⭐⭐⭐⭐ */
          <>
            <Sidebar
              stats={stats}
              view={view}
              trashCount={trashCount}
              filterYear={filterYear}
              filterType={filterType}
              filterLabel={filterLabel}
              filterPreset={filterPreset}
              onFilterYear={setFilterYear}
              onFilterType={setFilterType}
              onFilterLabel={setFilterLabel}
              onFilterPreset={setFilterPreset}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onReindexStart={() => startReindexPolling()}
              style={{ width: sidebarWidth }}
            />
            <CalendarView
              onDateSelect={handleDateSelect}
              onYearSelect={setFilterYear}
              onViewPapers={() => {
                setView("library");
                setSelectedKey(null);
              }}
              initialYear={calendarYear}
              onYearChange={setCalendarYear}
            />
          </>
        ) : activeTabId === "library" ? (
          /* ⭐⭐⭐⭐⭐ Library layout: sidebar + content ⭐⭐⭐⭐⭐ */
          <>
            <Sidebar
              stats={stats}
              view={view}
              trashCount={trashCount}
              filterYear={filterYear}
              filterType={filterType}
              filterLabel={filterLabel}
              filterPreset={filterPreset}
              onFilterYear={setFilterYear}
              onFilterType={setFilterType}
              onFilterLabel={setFilterLabel}
              onFilterPreset={setFilterPreset}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onReindexStart={() => startReindexPolling()}
              style={{ width: sidebarWidth }}
            />
            <ResizableHandle
              onResize={(delta) =>
                setSidebarWidth((w) =>
                  Math.max(MIN_SIDEBAR, Math.min(MAX_SIDEBAR, w + delta)),
                )
              }
            />
            <div className="library-main-area">
              <div className="library-top-bar">
                <div className="library-top-bar-left">
                  {view !== "trash" && (
                    <button
                      className="btn btn-primary"
                      onClick={() => setShowAddDialog(true)}
                    >
                      + Add
                    </button>
                  )}
                  {view !== "trash" && checkedKeys.size > 0 && (
                    <>
                      <button
                        className="btn btn-secondary"
                        disabled={translating}
                        onClick={handleBatchTranslate}
                      >
                        {translating ? "Translating..." : "Translate"}
                      </button>
                      <button
                        className="btn btn-secondary"
                        onClick={handleBatchDownload}
                      >
                        Fetch Full Text ({checkedKeys.size})
                      </button>
                      <div
                        style={{
                          position: "relative",
                          display: "inline-block",
                        }}
                      >
                        <button
                          className="btn btn-secondary"
                          onClick={() => setShowBatchLabel((v) => !v)}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          Labels
                        </button>
                        {showBatchLabel && (
                          <BatchLabelDialog
                            paperKeys={Array.from(checkedKeys)}
                            currentLabels={
                              new Map(
                                Array.from(checkedKeys).map((k) => [
                                  k,
                                  allPapers.find((p) => p.key === k)?.labels ??
                                    [],
                                ]),
                              )
                            }
                            onDone={() => {
                              setShowBatchLabel(false);
                              setCheckedKeys(new Set());
                              handleRefreshAll();
                            }}
                            onClose={() => setShowBatchLabel(false)}
                          />
                        )}
                      </div>
                      <button
                        className="btn btn-danger"
                        onClick={handleBatchTrash}
                      >
                        Delete ({checkedKeys.size})
                      </button>
                    </>
                  )}
                  {view === "trash" && (
                    <>
                      {checkedKeys.size > 0 && (
                        <>
                          <button
                            className="btn btn-secondary"
                            onClick={handleBatchRestore}
                          >
                            Restore ({checkedKeys.size})
                          </button>
                          <button
                            className="btn btn-danger"
                            onClick={handleBatchDeleteForever}
                          >
                            Delete ({checkedKeys.size})
                          </button>
                        </>
                      )}
                      <button
                        className="btn btn-small trash-empty-btn"
                        onClick={handleEmptyTrash}
                        disabled={!loading && currentPapers.length === 0}
                      >
                        Empty trash
                      </button>
                    </>
                  )}
                </div>
                <div className="library-top-bar-center">
                  <div className="library-top-bar-search">
                    <SearchBar value={searchQuery} onChange={setSearchQuery} />
                  </div>
                </div>
                <div className="library-top-bar-right">
                  {filterLabel && (
                    <label
                      className="label-include-sub-toggle"
                      title={
                        labelIncludeSub
                          ? "Including sub-label papers"
                          : "Only this label"
                      }
                    >
                      <input
                        type="checkbox"
                        checked={labelIncludeSub}
                        onChange={(e) => setLabelIncludeSub(e.target.checked)}
                      />
                      <span>Show sub-label papers recursively</span>
                    </label>
                  )}
                  <button
                    className={`btn btn-small ${showTranslation ? "btn-active" : ""}`}
                    onClick={() => setShowTranslation((v) => !v)}
                    title={
                      showTranslation
                        ? "Hide translations"
                        : "Show translations"
                    }
                  >
                    {"中"}
                  </button>
                </div>
              </div>
              {(dateFrom || dateTo || filterYear) && view !== "trash" && (
                <div className="date-range-bar">
                  <span className="date-range-label">
                    {filterYear
                      ? `Year: ${filterYear}`
                      : `Date: ${dateFrom} ~ ${dateTo}`}
                  </span>
                  <button
                    className="btn btn-small"
                    onClick={() => {
                      setFilterYear(null);
                      setDateFrom(null);
                      setDateTo(null);
                      handleViewChange("calendar");
                    }}
                    title="Back to Calendar"
                  >
                    Back to Calendar
                  </button>
                </div>
              )}
              {/* ── Pagination bar (fixed, does NOT scroll) ── */}
              {!loading && view !== "trash" && paperTotal > PAGE_SIZE && (
                <div className="library-table-pagination-bar">
                  <span className="library-table-status-count">
                    {currentPage * PAGE_SIZE + 1}–
                    {Math.min((currentPage + 1) * PAGE_SIZE, paperTotal)} of{" "}
                    {paperTotal}
                  </span>
                  <div className="library-table-pagination">
                    <button
                      className="btn btn-small"
                      disabled={currentPage <= 0}
                      onClick={() => goToPage(currentPage - 1, "first")}
                    >
                      &larr; Prev
                    </button>
                    {pageInput !== null ? (
                      <input
                        className="library-table-page-input"
                        type="text"
                        value={pageInput}
                        onChange={(e) => setPageInput(e.target.value)}
                        onBlur={(e) => {
                          // Navigate on blur if valid
                          const totalPages = Math.max(
                            1,
                            Math.ceil(paperTotal / PAGE_SIZE),
                          );
                          const p = Math.max(
                            1,
                            Math.min(
                              totalPages,
                              parseInt(e.target.value, 10) || 1,
                            ),
                          );
                          goToPage(p - 1, "first");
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
                      / {Math.max(1, Math.ceil(paperTotal / PAGE_SIZE))}
                    </span>
                    <button
                      className="btn btn-small"
                      disabled={
                        currentPage >= Math.ceil(paperTotal / PAGE_SIZE) - 1
                      }
                      onClick={() => goToPage(currentPage + 1, "first")}
                    >
                      Next &rarr;
                    </button>
                  </div>
                </div>
              )}
              <PaperList
                papers={currentPapers}
                total={view === "trash" ? currentPapers.length : paperTotal}
                selectedKey={selectedKey}
                onSelect={setSelectedKey}
                onOpenPaper={handleOpenPaper}
                onRestore={view === "trash" ? handleRestore : undefined}
                onDeleteForever={
                  view === "trash" ? handleDeleteForever : undefined
                }
                onEmptyTrash={view === "trash" ? handleEmptyTrash : undefined}
                onStarToggle={handleStarChange}
                loading={loading}
                showTranslation={showTranslation}
                showTrashActions={view === "trash"}
                checkedKeys={checkedKeys}
                onCheckChange={setCheckedKeys}
                onBatchLabel={
                  view !== "trash"
                    ? () => setShowBatchLabel((v) => !v)
                    : undefined
                }
                onBatchDownload={
                  view !== "trash" ? handleBatchDownload : undefined
                }
                onBatchStar={view !== "trash" ? handleBatchStar : undefined}
                onFilesAttached={handleRefreshAll}
                page={currentPage}
                pageSize={PAGE_SIZE}
                onPageChange={view !== "trash" ? goToPage : undefined}
                sortColumn={sortColumn}
                sortDirection={sortDirection}
                onSortChange={(col, dir) => {
                  setSortColumn(col);
                  setSortDirection(dir);
                }}
              />
            </div>
          </>
        ) : (
          /* ══════ Paper tab content: full-width detail ════════ */
          <>
            {/* Keep all paper tabs mounted, hide inactive ones */}
            {paperTabData.map((tab) => (
              <div
                key={tab.key}
                className={
                  activeTabId === tab.key
                    ? "paper-tab-pane paper-tab-pane--active"
                    : "paper-tab-pane paper-tab-pane--hidden"
                }
              >
                <PaperDetail
                  paper={tab.paper}
                  view={tab.view}
                  onTrash={
                    !tab.isTrash && tab.paper
                      ? () => handleTrash(tab.key)
                      : undefined
                  }
                  onRestore={
                    tab.isTrash && tab.paper
                      ? () => handleRestore(tab.key, tab.paper?.trash_key)
                      : undefined
                  }
                  onDeleteForever={
                    tab.isTrash && tab.paper
                      ? () => handleDeleteForever(tab.key)
                      : undefined
                  }
                  onStarChange={handleStarChange}
                  onRefresh={handleRefreshAll}
                  onClose={() => handleCloseTab(tab.key)}
                  initialLeftTab={paperTabHint.leftTab}
                  initialSidebarTab={paperTabHint.sidebarTab}
                  {...(activeTabId === tab.key
                    ? {
                        sidebarWidth: paperSidebarWidth,
                        onSidebarResize: handlePaperSidebarResize,
                      }
                    : {})}
                />
              </div>
            ))}
            {paperTabData.length === 0 && (
              <div className="paper-detail-empty">No papers open</div>
            )}
          </>
        )}
      </div>

      {/* ── Dialogs (rendered at top level) ───────────────────── */}
      {showAddDialog && (
        <AddPaperDialog
          onClose={() => setShowAddDialog(false)}
          onAdded={async (key: string) => {
            setShowAddDialog(false);
            // If currently filtering by a label, assign it so the paper appears here
            if (filterLabel) {
              try {
                await addPaperLabel(key, filterLabel);
              } catch {}
            }
            await handleRefreshAll();
            setSelectedKey(key);
          }}
        />
      )}

      {showLabelManager && (
        <LabelManagerDialog
          onClose={() => setShowLabelManager(false)}
          onChanged={() => {
            handleRefreshAll();
          }}
        />
      )}

      {showBatchDownload && checkedKeys.size > 0 && (
        <BatchDownloadDialog
          keys={Array.from(checkedKeys)}
          titleMap={
            new Map(
              allPapers
                .filter((p) => checkedKeys.has(p.key))
                .map((p) => [p.key, p.title || p.key]),
            )
          }
          onDone={handleBatchDownloadDone}
          onClose={() => setShowBatchDownload(false)}
        />
      )}
    </div>
  );
}
