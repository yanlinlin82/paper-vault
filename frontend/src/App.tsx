import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import type { Paper, Stats, UiCommand, UiSnapshot } from "./types";
import type { AuthorName } from "./types";
import { paperAuthors } from "./authorNames";
import AuthorEditor from "./components/AuthorEditor";
import {
  fetchLabels,
  fetchPapers,
  fetchPaperPosition,
  fetchPaper,
  paperExists,
  fetchStats,
  fetchTrashedPapers,
  fetchTrashStats,
  touchPaper,
  trashPaper,
  restorePaper,
  deletePaperPermanently,
  emptyTrash,
  translatePaper,
  updatePaper,
  setStar,
  removeStar,
  startReindex,
  fetchReindexProgress,
  startCitationRefresh,
  fetchCitationRefreshProgress,
  cancelCitationRefresh,
  fetchConfig,
  fetchInboxStats,
  addPaperLabel,
  importPdfFile,
} from "./api";

import { parseHash } from "./urlState";
import type { View } from "./urlState";
import { inboxArchivedViewFor, viewForInboxArchivedView } from "./inboxNav";

import { createLeaderKey } from "./leaderKey";
import Sidebar from "./components/Sidebar";
import RefreshButton from "./components/RefreshButton";
import InboxNavButton from "./components/InboxNavButton";
import CalendarView from "./components/CalendarView";
import PaperList from "./components/PaperList";
import PaperDetail from "./components/PaperDetail";
import PaperAbstract from "./components/PaperAbstract";

import AddPaperDialog from "./components/AddPaperDialog";
import BatchLabelDialog from "./components/BatchLabelDialog";
import BatchDownloadDialog from "./components/BatchDownloadDialog";
import DuplicateView from "./components/DuplicateView";
import LabelManagerDialog from "./components/LabelManagerDialog";
import LabelFormDialog from "./components/LabelFormDialog";
import ResizableHandle from "./components/ResizableHandle";
import SplitDetailLayout from "./components/SplitDetailLayout";
import TabContextMenu from "./components/TabContextMenu";
import RebuildIndexDialog from "./components/RebuildIndexDialog";
import AboutDialog from "./components/AboutDialog";
import BrowserExtensionDialog from "./components/BrowserExtensionDialog";
import CitationRefreshDialog from "./components/CitationRefreshDialog";
import KeyboardShortcutsDialog from "./components/KeyboardShortcutsDialog";
import LocateDialog from "./components/LocateDialog";
import Inbox from "./components/Inbox";
import AgentDock from "./components/AgentDock";
import { useAgentSession } from "./useAgentSession";
import { buildPromptContext } from "./agentTranscript";
import LabelSearchDialog from "./components/LabelSearchDialog";
import {
  THEME_LABELS,
  THEME_OPTIONS,
  loadNumber,
} from "./appUtils";
import type { Theme } from "./appUtils";
import FilterChip from "./components/FilterChip";
import { usePreviewPanelPrefs } from "./usePreviewPanelPrefs";
import { useClickOutside } from "./useClickOutside";
import { PAGE_SIZE_OPTIONS, usePageSize } from "./usePageSize";
import { useZoomPersistence } from "./useZoomPersistence";
import { useFileDrop } from "./useFileDrop";
import { useTabs } from "./useTabs";
import { useTheme } from "./useTheme";
import {
  clampPaperSidebarWidth,
  useSidebarWidths,
} from "./useSidebarWidths";
import { useAllPapers } from "./useAllPapers";
import { usePaperList } from "./usePaperList";
import { useManualRefresh } from "./useManualRefresh";
import { useReindexPolling } from "./useReindexPolling";
import { useCitationPolling } from "./useCitationPolling";
import { useLabelStyles } from "./useLabelStyles";
import { usePaperFilters } from "./usePaperFilters";
import {
  useCalendarHashSync,
  useCalendarNavigation,
} from "./useCalendarNavigation";
import { useUiCommandChannel } from "./useUiCommandChannel";
import {
  dispatchUiCommand,
  type UiCommandActions,
} from "./uiCommands";
import {
  refreshOpenPaperTabs,
  runUiReload,
  selectionToPreserve,
} from "./uiReload";
import "./App.css";

const MIN_SIDEBAR = 140;
const MAX_SIDEBAR = 400;

/* Agent panel width bounds (docs/embedded-agent.md). */
const MIN_AGENT_WIDTH = 340;
const MAX_AGENT_WIDTH = 860;
const AGENT_OPEN_KEY = "paper-vault:agentOpen";
const AGENT_WIDTH_KEY = "paper-vault:agentWidth";
const AGENT_HEIGHT_KEY = "paper-vault:agentHeight";
const AGENT_EXPANDED_KEY = "paper-vault:agentExpanded";
const AGENT_DOCK_KEY = "paper-vault:agentDock";
const MIN_AGENT_HEIGHT = 160;
const MAX_AGENT_HEIGHT = 900;


const LS_KEY_ZOOM = "paper-vault:zoom";


/* ── Initialise state from URL hash ─────────────────────────────── */

const initialURL = parseHash();

export default function App() {
  const [view, setView] = useState<View>(initialURL.view);
  const [agentOpen, setAgentOpen] = useState(
    () => localStorage.getItem(AGENT_OPEN_KEY) === "true",
  );
  const [agentWidth, setAgentWidth] = useState(() =>
    loadNumber(AGENT_WIDTH_KEY, 440),
  );
  const [agentExpanded, setAgentExpanded] = useState(
    () => localStorage.getItem(AGENT_EXPANDED_KEY) === "true",
  );
  const [agentDock, setAgentDock] = useState<"right" | "bottom">(() =>
    localStorage.getItem(AGENT_DOCK_KEY) === "bottom" ? "bottom" : "right",
  );
  const [agentHeight, setAgentHeight] = useState(() =>
    loadNumber(AGENT_HEIGHT_KEY, 340),
  );
  useEffect(() => {
    localStorage.setItem(AGENT_EXPANDED_KEY, String(agentExpanded));
  }, [agentExpanded]);
  useEffect(() => {
    localStorage.setItem(AGENT_DOCK_KEY, agentDock);
  }, [agentDock]);
  useEffect(() => {
    localStorage.setItem(AGENT_HEIGHT_KEY, String(agentHeight));
  }, [agentHeight]);
  useEffect(() => {
    localStorage.setItem(AGENT_OPEN_KEY, String(agentOpen));
  }, [agentOpen]);
  useEffect(() => {
    localStorage.setItem(AGENT_WIDTH_KEY, String(agentWidth));
  }, [agentWidth]);
  const agent = useAgentSession({ open: agentOpen });
  const { allPapers, setAllPapers, allPapersRef, loadAllPapers } =
    useAllPapers();
  const [trashPapers, setTrashPapers] = useState<Paper[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [trashCount, setTrashCount] = useState(0);
  const [inboxUnreadCount, setInboxUnreadCount] = useState(0);
  /** Bumped whenever inbox rules may have changed (label rename / delete). */
  const [inboxRulesTick, setInboxRulesTick] = useState(0);
  /** Bumped by UI reload to refetch inbox entries. */
  const [inboxEntriesTick, setInboxEntriesTick] = useState(0);
  /** Bumped by manual refresh to reload the sidebar label list. */
  const [labelsRefreshTick, setLabelsRefreshTick] = useState(0);
  const [inboxArchivedCount, setInboxArchivedCount] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialURL.selectedKey,
  );
  const {
    filterLabel,
    setFilterLabel,
    handleFilterLabelChange,
    filterYear,
    setFilterYear,
    filterType,
    setFilterType,
    labelIncludeSub,
    setLabelIncludeSub,
    filterPreset,
    setFilterPreset,
    sortColumn,
    setSortColumn,
    sortDirection,
    setSortDirection,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    fullTextQuery,
    setFullTextQuery,
    debouncedQuery,
    filterParams,
  } = usePaperFilters({
    label: initialURL.filterLabel,
    year: initialURL.filterYear,
    type: initialURL.filterType,
    preset: initialURL.filterPreset,
  });
  const [trashLoading, setTrashLoading] = useState(false);
  const [paperTabHint, setPaperTabHint] = useState<{
    sidebarTab?: string;
  }>({});
  const [uiToast, setUiToast] = useState<{
    message: string;
    level: string;
  } | null>(null);

  useEffect(() => {
    if (!uiToast) return;
    const timer = setTimeout(() => setUiToast(null), 4000);
    return () => clearTimeout(timer);
  }, [uiToast]);
  const {
    sidebarWidth,
    setSidebarWidth,
    paperSidebarWidth,
    setPaperSidebarWidth,
    paperSidebarOpen,
    openPaperSidebar,
    closePaperSidebar,
    togglePaperSidebar,
  } = useSidebarWidths();
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [pdfImporting, setPdfImporting] = useState(false);
  const [pdfImportError, setPdfImportError] = useState("");
  const [showLabelManager, setShowLabelManager] = useState(false);
  const [showCreateLabel, setShowCreateLabel] = useState(false);
  const [showBatchLabel, setShowBatchLabel] = useState(false);
  const [inboxLabelKey, setInboxLabelKey] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [batchActiveKeys, setBatchActiveKeys] = useState<Set<string>>(
    new Set(),
  );
  const [batchPendingKeys, setBatchPendingKeys] = useState<Set<string>>(
    new Set(),
  );
  const [showBatchDownload, setShowBatchDownload] = useState(false);
  const [libraryShowCalendar, setLibraryShowCalendar] = useState(false);
  const [inboxShowCalendar, setInboxShowCalendar] = useState(false);
  const [calendarYear, setCalendarYear] = useState(() =>
    new Date().getFullYear(),
  );
  const [pageInput, setPageInput] = useState<string | null>(null);
  const {
    progress: reindexProgress,
    setProgress: setReindexProgress,
    start: startReindexPolling,
    stop: stopReindexPolling,
  } = useReindexPolling(() => {
    loadPapers();
    loadAllPapers();
    loadStats();
  });

  // Check once on mount; only continue if a rebuild is already in progress.
  useEffect(() => {
    startReindexPolling();
  }, [startReindexPolling]);
  const {
    progress: citationProgress,
    setProgress: setCitationProgress,
    start: startCitationPolling,
    stop: stopCitationPolling,
  } = useCitationPolling();
  // Label colours: badge/dot palette and paper-list row-text palette.
  const { labelColors, labelTextColors, refreshLabelStyles } =
    useLabelStyles();
  const [showGearMenu, setShowGearMenu] = useState(false);
  const [showSettingsSubmenu, setShowSettingsSubmenu] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [showReindexDialog, setShowReindexDialog] = useState(false);
  const [showDuplicateView, setShowDuplicateView] = useState(false);
  const [showCitationDialog, setShowCitationDialog] = useState(false);
  const [showAboutDialog, setShowAboutDialog] = useState(false);
  const [showExtensionDialog, setShowExtensionDialog] = useState(false);
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false);
  const [showLocateDialog, setShowLocateDialog] = useState(false);
  const [showRulesDialog, setShowRulesDialog] = useState(false);
  const [theme, setTheme] = useTheme();
  const {
    pos: previewPanelPos,
    setPos: setPreviewPanelPos,
    visible: previewVisible,
    setVisible: setPreviewVisible,
    size: previewPanelSize,
    setSize: setPreviewPanelSize,
  } = usePreviewPanelPrefs();
  const [previewPaper, setPreviewPaper] = useState<Paper | null>(null);
  const [showLabelSearch, setShowLabelSearch] = useState(false);
  const [expandLabelPath, setExpandLabelPath] = useState<string | null>(null);

  const [previewEditing, setPreviewEditing] = useState(false);
  const [previewEditFields, setPreviewEditFields] = useState<
    Record<string, string>
  >({});
  const [previewEditAuthors, setPreviewEditAuthors] = useState<AuthorName[]>([]);
  const [previewEditSaving, setPreviewEditSaving] = useState(false);
  const [previewEditError, setPreviewEditError] = useState("");
  // Key of the paper whose fields are currently held in the editor.  Guards
  // against saving a draft onto a different paper after the selection moves.
  const [previewEditKey, setPreviewEditKey] = useState<string | null>(null);
  const pendingAppGKeyRef = useRef(createLeaderKey());
  const [pageSize, setPageSize] = usePageSize(10);
  const gearMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const splitMenuRef = useRef<HTMLDivElement>(null);
  const toolbarLeftRef = useRef<HTMLDivElement>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showSplitMenu, setShowSplitMenu] = useState(false);
  const [toolbarWidth, setToolbarWidth] = useState(0);


  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());

  const {
    changeView: handleViewChange,
    selectDateRange: handleDateSelect,
    selectYear: handleCalendarYearSelect,
    clearDateRange,
    calendarFilters,
  } = useCalendarNavigation({
    filters: {
      filterLabel,
      setFilterLabel,
      filterYear,
      setFilterYear,
      filterType,
      setFilterType,
      filterPreset,
      setFilterPreset,
      labelIncludeSub,
      dateFrom,
      setDateFrom,
      dateTo,
      setDateTo,
      setFullTextQuery,
      debouncedQuery,
    },
    setView,
    setSelectedKey,
    setCheckedKeys,
    setLibraryShowCalendar,
    setInboxShowCalendar,
  });

  const manualRefreshInFlightRef = useRef(false);
  const uiReloadInFlightRef = useRef(false);
  const manualRefreshPageRef = useRef<Paper[] | null>(null);
  const manualRefreshTrashRef = useRef<Paper[] | null>(null);
  const manualPreservedSelectionRef = useRef<{
    key: string;
    papers: Paper[];
  } | null>(null);

  // Reset calendar views when the top-level view changes
  const prevViewRef = useRef(view);
  useEffect(() => {
    if (prevViewRef.current !== view) {
      prevViewRef.current = view;
      setLibraryShowCalendar(false);
      setInboxShowCalendar(false);
    }
  }, [view]);


  // Surface a backend crash instead of leaving the UI silently broken.
  useEffect(() => {
    if (!window.electronAPI?.onBackendExited) return;
    return window.electronAPI.onBackendExited(() => {
      window.alert(
        "The local backend stopped. Restart Paper Vault to continue.",
      );
    });
  }, []);


  // Reset the inline preview editor whenever the displayed paper changes.
  // Without this, switching selection mid-edit would save the previous
  // paper's fields onto the new one.
  useEffect(() => {
    setPreviewEditing(false);
    setPreviewEditFields({});
    setPreviewEditAuthors([]);
    setPreviewEditError("");
    setPreviewEditKey(null);
  }, [previewPaper?.key]);

  /* ── Tab management ───────────────────────────────────────────── */
  const { openTabs, setOpenTabs, activeTabId, setActiveTabId, openTabsRef } =
    useTabs(initialURL.selectedKey);

  /**
   * Re-fetch the full paper data for an open tab (GET /papers/{key}), which
   * includes the complete file list. The list API only returns a lightweight
   * `files` placeholder (first PDF or "(files)"), so without this the Files
   * tab would show a single placeholder and appear to lose uploaded files.
   */
  const refreshTabPaper = useCallback(
    async (key: string): Promise<Paper | null | undefined> => {
      try {
        const p = await fetchPaper(key);
        if (!p) return null;
        setOpenTabs((prev) =>
          prev.map((tab) =>
            tab.key === key
              ? { ...tab, title: p.title || tab.title, paper: p }
              : tab,
          ),
        );
        return p;
      } catch {
        // Keep the existing tab data if the fetch fails
        return undefined;
      }
    },
    [],
  );


  const restoreSelectedRef = useRef(false);


  /* ── Tab context menu (right-click on the tab bar) ────────────── */
  const [tabContextMenu, setTabContextMenu] = useState<{
    x: number;
    y: number;
    /** Paper key, or null when opened on the home tab. */
    tabKey: string | null;
  } | null>(null);
  /** Paper key awaiting "locate in library" (page jump + selection). */
  const [pendingLocateKey, setPendingLocateKey] = useState<string | null>(
    null,
  );
  /** Remember whether a full-text search was active when locating, so the
   *  locate jump can wait out the search-debounce reload. */
  const hadActiveSearchRef = useRef(false);

  // Close the tab context menu on outside click / Escape / resize
  useEffect(() => {
    if (!tabContextMenu) return;
    const close = () => setTabContextMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", close);
    };
  }, [tabContextMenu]);

  // ── Toolbar responsive width tracking ───────────────────────────
  useEffect(() => {
    const el = toolbarLeftRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setToolbarWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ── Close the toolbar menus on outside click ────────────────
  useClickOutside(moreMenuRef, showMoreMenu, () => setShowMoreMenu(false));
  useClickOutside(splitMenuRef, showSplitMenu, () =>
    setShowSplitMenu(false),
  );

  // ── Load active papers (filtered for library) ────────────────


  const {
    papers,
    setPapers,
    paperTotal,
    currentPage,
    setCurrentPage,
    loading,
    papersRef,
    loadGuardRef,
    goToPage,
    loadPapers,
  } = usePaperList(filterParams, pageSize, setSelectedKey);

  const goToPageRef = useRef(goToPage);
  goToPageRef.current = goToPage;

  // Latest `loadPapers`, for effects that must not re-run on filter changes.
  const loadPapersRef = useRef(loadPapers);
  loadPapersRef.current = loadPapers;

  const currentPageRef = useRef(currentPage);
  currentPageRef.current = currentPage;
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;

  // Drop any outstanding fetch when the app unmounts.
  useEffect(() => () => loadGuardRef.current.invalidate(), []);
  useEffect(() => () => pendingAppGKeyRef.current.dispose(), []);


  // Locate a paper in the library: clear filters/sort, jump to the page
  // containing the paper, then select it.
  useEffect(() => {
    if (!pendingLocateKey) return;
    if (loading) return; // let any view-switch reload settle first
    const key = pendingLocateKey;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const jumpToPosition = (position: number) => {
      const page = Math.floor(position / pageSize);
      // If a search was active, clearing it fires the debounced page-0 reload
      // (300ms); wait it out so it cannot clobber the page jump.
      const delay = hadActiveSearchRef.current ? 350 : 0;
      hadActiveSearchRef.current = false;
      timer = setTimeout(() => {
        setPendingLocateKey(null);
        goToPageRef.current(page).then(() => setSelectedKey(key));
      }, delay);
    };

    const cached = allPapersRef.current.findIndex((p) => p.key === key);
    if (cached >= 0) {
      jumpToPosition(cached);
    } else {
      // The 2000-item cache does not hold this paper; ask the index for its
      // true position so locating works across the whole library.
      fetchPaperPosition(key, sortColumn, sortDirection).then((position) => {
        if (cancelled) return;
        if (position === null) {
          setPendingLocateKey(null);
          return;
        }
        jumpToPosition(position);
      });
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pendingLocateKey, loading, pageSize, sortColumn, sortDirection]);


  // Reset to page 0 when filters change
  useEffect(() => {
    setCurrentPage(0);
    // A new result set invalidates any selection from the previous one.
    setCheckedKeys(new Set());
  }, [
    debouncedQuery,
    filterLabel,
    filterYear,
    filterType,
    labelIncludeSub,
    sortColumn,
    sortDirection,
    filterPreset,
    dateFrom,
    dateTo,
  ]);

  // ── Load trashed papers ─────────────────────────────────────────

  const loadTrash = useCallback(async (): Promise<Paper[] | null> => {
    setTrashLoading(true);
    try {
      const data = await fetchTrashedPapers();
      setTrashPapers(data);
      return data;
    } catch (e) {
      console.error("Failed to load trash:", e);
      setTrashPapers([]);
      return null;
    } finally {
      setTrashLoading(false);
    }
  }, []);

  // ── Load stats ──────────────────────────────────────────────────

  const loadStats = useCallback(async () => {
    try {
      const [s, t, inboxStats] = await Promise.all([
        fetchStats(),
        fetchTrashStats(),
        fetchInboxStats().catch(() => ({
          total: 0,
          unread: 0,
          inbox_total: 0,
          archived_total: 0,
        })),
      ]);
      setStats(s);
      setTrashCount(t.total);
      setInboxUnreadCount(inboxStats.unread);
      setInboxArchivedCount(inboxStats.archived_total);
    } catch {
      // ignore
    }
  }, []);

  // Refresh only the inbox sidebar counts (lighter than loadStats).
  const refreshInboxStats = useCallback(async () => {
    try {
      const s = await fetchInboxStats();
      setInboxUnreadCount(s.unread);
      setInboxArchivedCount(s.archived_total);
    } catch {
      // ignore
    }
  }, []);

  // Shared post-add flow: label the new paper if a label filter is active,
  // reload the list without the search filter, and select the new paper.
  const handlePaperAdded = useCallback(
    async (key: string) => {
      if (filterLabel.length > 0) {
        try {
          await addPaperLabel(key, filterLabel[0]);
        } catch {}
      }
      await goToPage(0, undefined, true);
      await loadAllPapers();
      await loadStats();
      setSelectedKey(key);
    },
    [filterLabel, addPaperLabel, goToPage, loadAllPapers, loadStats],
  );

  const handlePdfImport = useCallback(
    async (file: File) => {
      setPdfImporting(true);
      setPdfImportError("");
      try {
        const paper = await importPdfFile(file);
        await handlePaperAdded(paper.key);
      } catch (e) {
        setPdfImportError(
          e instanceof Error ? e.message : "Failed to import PDF",
        );
      } finally {
        setPdfImporting(false);
      }
    },
    [handlePaperAdded],
  );

  // Global drag-and-drop: importing a PDF by dropping it anywhere in the app.
  // Skipped while the Add Paper dialog (which has its own drop zone) is open.
  const pdfDragActive = useFileDrop(handlePdfImport, {
    disabled: showAddDialog,
  });

  // ── Initial loads ───────────────────────────────────────────────

  // Mount-only: load the view-independent data once. The filtered library
  // list is fetched by the query effect below, so it is not loaded twice.
  useEffect(() => {
    loadAllPapers();
    loadStats();
    // Refresh restored tabs so their Files lists show the current state
    // (the list API only returns a placeholder file list).
    for (const t of openTabsRef.current) {
      refreshTabPaper(t.key);
    }
  }, [loadAllPapers, loadStats, refreshTabPaper]);

  // Single owner of the filtered-paper fetch: reloads on mount and whenever
  // the query (filters, sort, search term) or page size changes. This is the
  // effect that used to drag the whole initial load along on every filter
  // change, so a filter change now fires exactly one reload.
  useEffect(() => {
    void loadPapers();
  }, [loadPapers]);

  // Refresh data when switching views. Keyed on the previous view so it does
  // not re-run on mount (the mount-only effect above already loaded).
  const prevViewForLoadRef = useRef(view);
  useEffect(() => {
    if (prevViewForLoadRef.current === view) return;
    prevViewForLoadRef.current = view;
    if (view === "inbox" || view === "inbox-archived") {
      refreshInboxStats();
    } else if (view === "library") {
      loadPapersRef.current();
      loadAllPapers();
      loadStats();
    }
  }, [view, loadAllPapers, loadStats, refreshInboxStats]);

  useEffect(() => {
    fetchConfig()
      .then((cfg) => setAppVersion(cfg.version))
      .catch(() => {});
    // Check if a rebuild was left in progress from a previous session
    fetchReindexProgress()
      .then((progress) => {
        if (progress.status === "building" || progress.status === "error") {
          setReindexProgress(progress);
          setShowReindexDialog(true);
          startReindexPolling();
        }
      })
      .catch(() => {});
  }, []);


  const saveZoom = useZoomPersistence(LS_KEY_ZOOM);

  // Close the gear menu on outside click
  useClickOutside(gearMenuRef, showGearMenu, () => {
    setShowGearMenu(false);
    setShowSettingsSubmenu(false);
  });



  // Reattach to a citation refresh still running in the backend process.
  useEffect(() => {
    fetchCitationRefreshProgress()
      .then((progress) => {
        if (progress.status === "building" || progress.status === "error") {
          setCitationProgress(progress);
          setShowCitationDialog(true);
          startCitationPolling(true);
        }
      })
      .catch(() => {});
  }, [startCitationPolling]);

  const openCitationDialog = useCallback(() => {
    setShowCitationDialog(true);
    fetchCitationRefreshProgress()
      .then(setCitationProgress)
      .catch(() => setCitationProgress(null));
    startCitationPolling();
  }, [startCitationPolling]);

  const handleStartCitationRefresh = useCallback(
    (force: boolean) => {
      // Show a starting state immediately; the first poll replaces it.
      setCitationProgress({
        status: "building",
        total: 0,
        current: 0,
        percent: 0,
        phase: "Starting...",
        error: null,
        elapsed: 0,
        updated: 0,
        skipped: 0,
        failed: 0,
        last_error: null,
      });
      startCitationRefresh(force).catch(() => {});
      startCitationPolling(true);
    },
    [startCitationPolling],
  );

  const handleCancelCitationRefresh = useCallback(() => {
    cancelCitationRefresh().catch(() => {});
  }, []);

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
    const allKeys = Array.from(checkedKeys);
    if (allKeys.length === 0) return;

    // Build maps from current paper state: key -> title, key -> existing translation
    const titleMap: Record<string, string> = {};
    const existingTranslations: Record<string, string> = {};
    const addPaperToMaps = (p: {
      key: string;
      title?: string;
      translated_title?: string | null;
    }) => {
      titleMap[p.key] = p.title || "";
      if (p.translated_title) {
        existingTranslations[p.key] = p.translated_title;
      }
    };
    for (const p of papers) addPaperToMaps(p);
    for (const p of allPapers) {
      if (!titleMap[p.key]) addPaperToMaps(p);
    }

    // Skip papers that already have a translated title
    const keys = allKeys.filter((k) => !existingTranslations[k]);
    if (keys.length === 0) {
      alert("All selected papers already have translations.");
      return;
    }

    setTranslating(true);
    // Pending = keys that need translation; active will be moved per-chunk
    setBatchPendingKeys(new Set(keys));
    setBatchActiveKeys(new Set());
    const CHUNK = 3;
    let errors = 0;
    for (let i = 0; i < keys.length; i += CHUNK) {
      const chunk = keys.slice(i, i + CHUNK);
      // Move chunk from pending to active
      setBatchActiveKeys(new Set(chunk));
      setBatchPendingKeys((prev) => {
        const next = new Set(prev);
        for (const k of chunk) next.delete(k);
        return next;
      });
      const results = await Promise.allSettled(
        chunk.map((key) =>
          translatePaper({
            key,
            title: titleMap[key] || "",
            abstract: "",
            target_lang: "zh",
          }),
        ),
      );
      // Update local state with translations
      setPapers((prev) =>
        prev.map((p) => {
          const idx = chunk.indexOf(p.key);
          if (idx === -1) return p;
          const r = results[idx];
          if (r.status === "fulfilled" && r.value.title) {
            return { ...p, translated_title: r.value.title };
          }
          return p;
        }),
      );
      setAllPapers((prev) =>
        prev.map((p) => {
          const idx = chunk.indexOf(p.key);
          if (idx === -1) return p;
          const r = results[idx];
          if (r.status === "fulfilled" && r.value.title) {
            return { ...p, translated_title: r.value.title };
          }
          return p;
        }),
      );
      for (const r of results) {
        if (r.status === "rejected") errors++;
      }
      // Remove completed chunk from active keys
      setBatchActiveKeys((prev) => {
        const next = new Set(prev);
        for (const k of chunk) next.delete(k);
        return next;
      });
    }
    setBatchActiveKeys(new Set());
    setBatchPendingKeys(new Set());
    // Translations are already applied locally; do a lightweight refresh
    // without cascading through goToPage (which would cause a fetch storm).
    try {
      const allResult = await fetchPapers({ limit: 2000, offset: 0 });
      setAllPapers(allResult.items);
    } catch (e) {
      console.error("Failed to refresh all papers after translation:", e);
    }
    if (errors > 0) {
      alert(
        `Translation completed with ${errors} error(s). Inline buttons show details.`,
      );
    }
    setTranslating(false);
  }, [checkedKeys, papers, allPapers]);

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
    // Batch downloads add PDFs, so refresh open tabs' full file lists too.
    for (const t of openTabsRef.current) {
      refreshTabPaper(t.key);
    }
  }, [view, loadPapers, loadTrash, loadAllPapers, loadStats, refreshTabPaper]);

  const handleBatchStar = useCallback(
    async (keys: string[], star: string | null) => {
      try {
        if (star) {
          await Promise.allSettled(keys.map((k) => setStar(k, star)));
        } else {
          await Promise.allSettled(keys.map((k) => removeStar(k)));
        }
        // Update local state optimistically
        const previous = new Map<string, string | null>();
        for (const p of [...papersRef.current, ...allPapersRef.current]) {
          previous.set(p.key, p.star ?? null);
        }
        let delta = 0;
        for (const k of keys) {
          const was = previous.get(k) ?? null;
          if (was === null && star) delta += 1;
          if (was !== null && !star) delta -= 1;
        }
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
    setPaperSidebarWidth((w) => clampPaperSidebarWidth(w - delta));
  }, [setPaperSidebarWidth]);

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

  // Also clear selection when view changes if paper not found. Manual refresh
  // validates the selection against the backend and may keep a paper that
  // moved off the current page.
  useEffect(() => {
    const currentPapers = view === "trash" ? trashPapers : papers;
    if (currentPapers.length === 0) return;
    if (!selectedKey) return;
    if (currentPapers.find((p) => p.key === selectedKey)) {
      if (manualPreservedSelectionRef.current?.key === selectedKey) {
        manualPreservedSelectionRef.current = null;
      }
      return;
    }
    const preserved = manualPreservedSelectionRef.current;
    if (
      preserved &&
      preserved.key === selectedKey &&
      preserved.papers === currentPapers
    ) {
      manualPreservedSelectionRef.current = null;
      return;
    }
    if (manualRefreshInFlightRef.current || uiReloadInFlightRef.current) return;
    setSelectedKey(null);
  }, [view, papers, trashPapers, selectedKey]);

  // Sync selectedKey / checkedKeys to previewPaper when the preview panel is visible
  useEffect(() => {
    if (previewVisible && view !== "trash") {
      // When exactly 1 paper is checked, preview that paper regardless of selectedKey
      const key = checkedKeys.size === 1 ? [...checkedKeys][0] : selectedKey;
      if (key) {
        const paper =
          allPapers.find((p) => p.key === key) ||
          papers.find((p) => p.key === key);
        if (paper) {
          setPreviewPaper(paper);
        }
      } else {
        setPreviewPaper(null);
      }
    } else if (!selectedKey && checkedKeys.size !== 1) {
      setPreviewPaper(null);
    }
  }, [view, selectedKey, checkedKeys, allPapers, papers, previewVisible]);


  // ── Sync URL hash and state (back/forward + user actions) ─────
  useCalendarHashSync({
    view,
    filterYear,
    filterType,
    filterLabel,
    filterPreset,
    selectedKey,
    setView,
    setFilterYear,
    setFilterType,
    setFilterPreset,
    setSelectedKey,
    setFilterLabel,
    setFullTextQuery,
    setDateFrom,
    setDateTo,
  });

  // ── Actions ─────────────────────────────────────────────────────

  const handleStarChange = useCallback(
    (key: string, newStar: string | null) => {
      // Compute delta from allPapers BEFORE queuing state updaters.
      // React's setState(fn) does NOT call fn synchronously, so computing
      // delta inside a setPapers updater would leave it at 0 when the
      // setStats guard below runs.
      const oldAllPaper = allPapersRef.current.find((p) => p.key === key);
      const delta = oldAllPaper
        ? (newStar ? 1 : 0) - (oldAllPaper.star ? 1 : 0)
        : 0;
      setPapers((prev) =>
        prev.map((p) => (p.key === key ? { ...p, star: newStar } : p)),
      );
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
    // Label edits land here, and a rename or delete also rewrites the label
    // target of the inbox rules.  The rules editor loads them once on mount,
    // so it needs this nudge to show the new label names.
    setInboxRulesTick((t) => t + 1);
    // Re-fetch the full data for open tabs so their Files lists stay
    // accurate after uploads/deletes/renames (the list API only returns
    // a placeholder file list).
    for (const t of openTabsRef.current) {
      refreshTabPaper(t.key);
    }
    // Label edits can change a label's badge or row-text colour.
    refreshLabelStyles();
  }, [
    view,
    loadPapers,
    loadTrash,
    loadAllPapers,
    loadStats,
    refreshTabPaper,
    refreshLabelStyles,
  ]);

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
        setStats((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            total: prev.total - 1,
            by_year: byYear,
            by_type: byType,
            starred: prev.starred - (trashed.star ? 1 : 0),
          };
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

  // A metadata edit can re-key a paper (author/year/title change). Re-point
  // any open tab and the active tab so the UI keeps tracking the same record.
  const handlePaperKeyChange = useCallback(
    (oldKey: string, newKey: string, paper?: Paper) => {
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.key === oldKey
            ? { ...t, key: newKey, title: paper?.title || newKey, paper: paper || t.paper }
            : t,
        ),
      );
      if (activeTabId === oldKey) {
        setActiveTabId(newKey);
      }
      setSelectedKey((prev) => (prev === oldKey ? newKey : prev));
    },
    [activeTabId],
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
      prev.filter((t) => !trashPapers.some((p) => p.key === t.key)),
    );
    await handleRefreshAll();
    setCheckedKeys(new Set());
  }, [handleRefreshAll, trashPapers, setCheckedKeys]);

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

  const handleLibToggleDetail = useCallback(() => {
    setPreviewVisible((v) => !v);
  }, []);

  // ── Tab handlers ────────────────────────────────────────────────

  const handleOpenPaper = useCallback(
    (paper: Paper, tab?: string) => {
      setOpenTabs((prev) => {
        if (prev.find((t) => t.key === paper.key)) return prev;
        return [
          ...prev,
          { key: paper.key, title: paper.title || paper.key, paper },
        ];
      });
      setActiveTabId(paper.key);
      touchPaper(paper.key).catch(() => {});
      setPaperTabHint(tab === "notes" ? { sidebarTab: "notes" } : {});
      // Ensure the Files tab shows the full file list, not the list-API
      // placeholder from `paper`.
      refreshTabPaper(paper.key);
    },
    [refreshTabPaper],
  );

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

  const refreshOpenTabs = useCallback(async () => {
    await refreshOpenPaperTabs(
      openTabsRef.current.map((t) => t.key),
      refreshTabPaper,
      handleCloseTab,
    );
  }, [refreshTabPaper, handleCloseTab]);

  const { refreshing: manualRefreshing, refresh: runManualRefresh } =
    useManualRefresh({
      view,
      currentPage,
      selectedKey,
      checkedKeys,
      onSelectionChange: (nextSelectedKey, nextCheckedKeys) => {
        setSelectedKey(nextSelectedKey);
        setCheckedKeys(nextCheckedKeys);
        if (nextSelectedKey !== null) {
          const refreshedPapers =
            view === "trash"
              ? manualRefreshTrashRef.current
              : manualRefreshPageRef.current;
          if (
            refreshedPapers &&
            !refreshedPapers.some((p) => p.key === nextSelectedKey)
          ) {
            manualPreservedSelectionRef.current = {
              key: nextSelectedKey,
              papers: refreshedPapers,
            };
            return;
          }
        }
        manualPreservedSelectionRef.current = null;
      },
      reloadPage: async (page) => {
        const result = await goToPage(page);
        if (result) manualRefreshPageRef.current = result.items;
        return result;
      },
      reloadTrash: async () => {
        const result = await loadTrash();
        if (result) manualRefreshTrashRef.current = result;
        return result;
      },
      reloadAllPapers: () => loadAllPapers(),
      reloadStats: () => loadStats(),
      refreshLabelStyles: () => refreshLabelStyles(),
      refreshLabels: () => {
        setLabelsRefreshTick((t) => t + 1);
      },
      refreshOpenTabs: () => refreshOpenTabs(),
      paperExists: (key) => paperExists(key),
    });

  const handleManualRefresh = useCallback(async () => {
    manualRefreshPageRef.current = null;
    manualRefreshTrashRef.current = null;
    manualPreservedSelectionRef.current = null;
    manualRefreshInFlightRef.current = true;
    try {
      await runManualRefresh();
    } finally {
      manualRefreshInFlightRef.current = false;
    }
  }, [runManualRefresh]);

  const handleCloseAllTabs = useCallback(() => {
    setOpenTabs([]);
    setActiveTabId("library");
  }, []);

  const handleCloseOtherTabs = useCallback((key: string) => {
    setOpenTabs((prev) => {
      const keep = prev.filter((t) => t.key === key);
      setActiveTabId((prevActive) =>
        prevActive === key || prevActive === "library" ? prevActive : key,
      );
      return keep;
    });
  }, []);

  const handleCloseTabsToRight = useCallback((key: string) => {
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.key === key);
      if (idx === -1) return prev;
      const keep = prev.slice(0, idx + 1);
      setActiveTabId((prevActive) => {
        if (prevActive === "library") return "library";
        return keep.some((t) => t.key === prevActive) ? prevActive : key;
      });
      return keep;
    });
  }, []);

  // Switch to the unfiltered library list and reveal the paper. Resetting the
  // sort to the default keeps the page math consistent with the cached
  // allPapers list (fetched with the server's default sort).
  const handleLocateInLibrary = useCallback(
    (key: string) => {
      setTabContextMenu(null);
      hadActiveSearchRef.current = fullTextQuery !== "";
      handleViewChange("library");
      setActiveTabId("library");
      setSortColumn("added_at");
      setSortDirection("desc");
      setPendingLocateKey(key);
    },
    [handleViewChange, fullTextQuery],
  );

  // Open a paper by key (e.g. from the citation panel), reusing the cached
  // allPapers entry; fall back to locating it in the library list.
  const handleOpenPaperByKey = useCallback(
    (key: string) => {
      const paper = allPapers.find((p) => p.key === key);
      if (paper) {
        handleOpenPaper(paper);
      } else {
        handleLocateInLibrary(key);
      }
    },
    [allPapers, handleOpenPaper, handleLocateInLibrary],
  );

  // ── UI presentation channel (agent control) ─────────────────────

  const uiSnapshot = useMemo<UiSnapshot>(
    () => ({
      view,
      filters: {
        labels: filterLabel,
        year: filterYear,
        type: filterType,
        preset: filterPreset,
        query: fullTextQuery,
        date_from: dateFrom,
        date_to: dateTo,
        label_include_sub: labelIncludeSub,
      },
      sort: { by: sortColumn, dir: sortDirection },
      selected_key: selectedKey,
      checked_keys: Array.from(checkedKeys),
      open_tabs: openTabs.map((tab) => ({
        key: tab.key,
        title: tab.title,
      })),
      active_tab: activeTabId,
      preview: { visible: previewVisible, position: previewPanelPos },
      theme,
      dialogs: [
        showAddDialog ? "add-paper" : null,
        showLabelManager ? "label-manager" : null,
        showCreateLabel ? "label-create" : null,
        showBatchLabel ? "batch-label" : null,
        showBatchDownload ? "batch-download" : null,
        showAboutDialog ? "about" : null,
        showExtensionDialog ? "browser-extension" : null,
        showShortcutsHelp ? "shortcuts" : null,
        showLocateDialog ? "locate" : null,
        showCitationDialog ? "citation-refresh" : null,
        showReindexDialog ? "reindex" : null,
        showDuplicateView ? "duplicates" : null,
      ].filter((name): name is string => name !== null),
      counts: {
        papers_total: stats?.total ?? 0,
        trash: trashCount,
        inbox_unread: inboxUnreadCount,
        inbox_archived: inboxArchivedCount,
      },
    }),
    [
      view,
      filterLabel,
      filterYear,
      filterType,
      filterPreset,
      fullTextQuery,
      dateFrom,
      dateTo,
      labelIncludeSub,
      sortColumn,
      sortDirection,
      selectedKey,
      checkedKeys,
      openTabs,
      activeTabId,
      previewVisible,
      previewPanelPos,
      theme,
      showAddDialog,
      showLabelManager,
      showCreateLabel,
      showBatchLabel,
      showBatchDownload,
      showAboutDialog,
      showExtensionDialog,
      showShortcutsHelp,
      showLocateDialog,
      showCitationDialog,
      showReindexDialog,
      showDuplicateView,
      stats,
      trashCount,
      inboxUnreadCount,
      inboxArchivedCount,
    ],
  );

  const uiActions: UiCommandActions = {
    navigate: (nextView, filters, nextSelectedKey) => {
      handleViewChange(nextView as View);
      if (filters.labels !== undefined) setFilterLabel(filters.labels);
      if (filters.year !== undefined) setFilterYear(filters.year);
      if (filters.type !== undefined) setFilterType(filters.type);
      if (filters.preset !== undefined) setFilterPreset(filters.preset);
      if (filters.query !== undefined) setFullTextQuery(filters.query);
      if (filters.date_from !== undefined) setDateFrom(filters.date_from);
      if (filters.date_to !== undefined) setDateTo(filters.date_to);
      if (filters.sort_by !== undefined) setSortColumn(filters.sort_by);
      if (filters.sort_dir !== undefined) setSortDirection(filters.sort_dir);
      if (filters.label_include_sub !== undefined) {
        setLabelIncludeSub(filters.label_include_sub);
      }
      if (nextSelectedKey !== undefined) setSelectedKey(nextSelectedKey);
    },

    openPaper: (key, sidebarTab) => {
      handleOpenPaperByKey(key);
      if (sidebarTab) setPaperTabHint({ sidebarTab });
    },

    activateTab: (key) => setActiveTabId(key),

    closeTabs: (mode, key) => {
      if (mode === "all") handleCloseAllTabs();
      else if (mode === "others") handleCloseOtherTabs(key);
      else if (mode === "right") handleCloseTabsToRight(key);
      else if (mode === "one") handleCloseTab(key);
    },

    setFilter: (filters) => {
      if (filters.labels !== undefined) setFilterLabel(filters.labels);
      if (filters.year !== undefined) setFilterYear(filters.year);
      if (filters.type !== undefined) setFilterType(filters.type);
      if (filters.preset !== undefined) setFilterPreset(filters.preset);
      if (filters.query !== undefined) setFullTextQuery(filters.query);
      if (filters.date_from !== undefined) setDateFrom(filters.date_from);
      if (filters.date_to !== undefined) setDateTo(filters.date_to);
      if (filters.sort_by !== undefined) setSortColumn(filters.sort_by);
      if (filters.sort_dir !== undefined) setSortDirection(filters.sort_dir);
      if (filters.label_include_sub !== undefined) {
        setLabelIncludeSub(filters.label_include_sub);
      }
    },

    setSelection: (keys) => setCheckedKeys(new Set(keys)),

    setPreview: (visible, position) => {
      if (visible !== undefined) setPreviewVisible(visible);
      if (position !== undefined) setPreviewPanelPos(position);
    },

    setTheme: (next) => setTheme(next as Theme),

    showDialog: (name) => {
      switch (name) {
        case "add-paper":
          setShowAddDialog(true);
          break;
        case "label-manager":
          setShowLabelManager(true);
          break;
        case "label-create":
          setShowCreateLabel(true);
          break;
        case "batch-label":
          setShowBatchLabel(true);
          break;
        case "batch-download":
          setShowBatchDownload(true);
          break;
        case "about":
          setShowAboutDialog(true);
          break;
        case "browser-extension":
          setShowExtensionDialog(true);
          break;
        case "shortcuts":
          setShowShortcutsHelp(true);
          break;
        case "locate":
          setShowLocateDialog(true);
          break;
        case "citation-refresh":
          setShowCitationDialog(true);
          break;
        case "reindex":
          setShowReindexDialog(true);
          break;
        case "duplicates":
          setShowDuplicateView(true);
          break;
      }
    },

    toast: (message, level) => setUiToast({ message, level }),

    reload: (scope) => {
      uiReloadInFlightRef.current = true;
      void runUiReload(scope, currentPageRef.current, {
        reloadPage: async (page) => {
          const result = await goToPageRef.current(page);
          if (result) {
            const preserved = selectionToPreserve(
              selectedKeyRef.current,
              result.items,
            );
            if (preserved) manualPreservedSelectionRef.current = preserved;
          }
          return result;
        },
        reloadTrash: async () => {
          const result = await loadTrash();
          const preserved = selectionToPreserve(
            selectedKeyRef.current,
            result,
          );
          if (preserved) manualPreservedSelectionRef.current = preserved;
          return result;
        },
        reloadStats: () => loadStats(),
        reloadInbox: () => refreshInboxStats(),
        reloadInboxRules: () => setInboxRulesTick((t) => t + 1),
        reloadInboxEntries: () => setInboxEntriesTick((t) => t + 1),
        refreshLabels: () => setLabelsRefreshTick((t) => t + 1),
        refreshLabelStyles: () => refreshLabelStyles(),
        refreshOpenTabs: () => refreshOpenTabs(),
      }).finally(() => {
        uiReloadInFlightRef.current = false;
      });
    },

    capture: async () => {
      const api = window.electronAPI;
      if (!api?.captureWindow) {
        throw new Error("Screenshot is only available in the desktop app");
      }
      return await api.captureWindow();
    },

    focusWindow: async () => {
      await window.electronAPI?.focusWindow?.();
    },
  };

  const uiDispatch = (command: UiCommand) =>
    dispatchUiCommand(command, uiActions);

  useUiCommandChannel({ snapshot: uiSnapshot, dispatch: uiDispatch });

  // ── Keyboard shortcuts ──────────────────────────────────────────

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const target = e.target as HTMLElement;
      const inInput = target?.closest?.("input, textarea, [contenteditable]");

      // Escape blurs the active input/textarea so the user can then use
      // single-key shortcuts (e.g. ? for help) without interference.
      if (e.key === "Escape" && inInput) {
        (target as HTMLElement).blur();
        return;
      }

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

        // Ctrl+J → show/hide the agent panel
        if (e.key === "j") {
          e.preventDefault();
          setAgentOpen((open) => !open);
          return;
        }

        // Ctrl+1 → Paper Vault home (first tab)
        if (e.key === "1") {
          e.preventDefault();
          setActiveTabId("library");
          setView("library");
          return;
        }
        // Ctrl+2..8 → open paper tabs (2nd through 8th tab positions)
        const num = Number(e.key);
        if (num >= 2 && num <= 8) {
          e.preventDefault();
          const tabIndex = num - 2; // Ctrl+2 → openTabs[0], Ctrl+3 → openTabs[1], ...
          const tab = openTabs[tabIndex];
          if (tab) {
            setActiveTabId(tab.key);
            setView("library");
          }
          return;
        }
        // Ctrl+= or Ctrl++ → zoom in via CSS zoom
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          const z = parseFloat(document.body.style.zoom) || 1;
          saveZoom(Math.min(z + 0.1, 2.0));
          return;
        }
        // Ctrl+- → zoom out via CSS zoom
        if (e.key === "-") {
          e.preventDefault();
          const z = parseFloat(document.body.style.zoom) || 1;
          saveZoom(Math.max(z - 0.1, 0.3));
          return;
        }
        // Ctrl+0 → reset zoom via CSS zoom
        if (e.key === "0") {
          e.preventDefault();
          saveZoom(1.0);
          return;
        }

        return;
      }

      // Non-Ctrl shortcuts: skip when editing in an input/textarea
      if (inInput) return;

      // ? opens keyboard shortcuts help (only when not editing in an input)
      if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setShowShortcutsHelp(true);
        return;
      }

      // Handle g+n / g+p style leader key sequences
      if (pendingAppGKeyRef.current.isArmed()) {
        pendingAppGKeyRef.current.disarm();
        if (e.key === "i") {
          e.preventDefault();
          setView(viewForInboxArchivedView("inbox"));
          setActiveTabId("library");
          return;
        }
        if (e.key === "a") {
          e.preventDefault();
          handleViewChange("library");
          return;
        }
        if (e.key === "s") {
          e.preventDefault();
          handleViewChange("library");
          setFilterPreset("starred");
          return;
        }
        if (e.key === "r") {
          e.preventDefault();
          handleViewChange("library");
          setFilterPreset("recent_added");
          return;
        }
        if (e.key === "d") {
          e.preventDefault();
          handleViewChange("library");
          setFilterPreset("recent_read");
          return;
        }
        if (e.key === "e") {
          e.preventDefault();
          // Focus the notes textarea (if present) and request the
          // PaperDetail to switch to the Notes sidebar tab.
          const textarea = document.getElementById(
            "notes-editor-textarea",
          ) as HTMLTextAreaElement | null;
          if (textarea) {
            textarea.focus();
          }
          window.dispatchEvent(new CustomEvent("focus-notes"));
          return;
        }
        if (e.key === "c") {
          e.preventDefault();
          handleViewChange("calendar");
          return;
        }
        if (e.key === "u") {
          e.preventDefault();
          handleViewChange("library");
          setFilterPreset("unlabeled");
          return;
        }
        if (e.key === "t") {
          e.preventDefault();
          handleViewChange("trash");
          return;
        }
        if (e.key === "h") {
          e.preventDefault();
          setView(viewForInboxArchivedView("archived"));
          setActiveTabId("library");
          return;
        }
        if (e.key === "l") {
          e.preventDefault();
          setShowLabelSearch(true);
          return;
        }
        if (e.key === "n") {
          e.preventDefault();
          const totalPages = Math.max(1, Math.ceil(paperTotal / pageSize));
          if (currentPage < totalPages - 1) {
            goToPage(currentPage + 1, "first");
          }
          return;
        }
        if (e.key === "p") {
          e.preventDefault();
          if (currentPage > 0) {
            goToPage(currentPage - 1, "first");
          }
          return;
        }
      }

      if (e.key === "g" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        pendingAppGKeyRef.current.arm();
        return;
      }

      if (
        e.key === "s" &&
        view !== "trash" &&
        view !== "calendar" &&
        selectedKey
      ) {
        e.preventDefault();
        const paper = allPapers.find((p) => p.key === selectedKey);
        if (paper) {
          if (paper.star) {
            removeStar(paper.key)
              .then(() => handleStarChange(paper.key, null))
              .catch(() => {});
          } else {
            setStar(paper.key, "yellow")
              .then(() => handleStarChange(paper.key, "yellow"))
              .catch(() => {});
          }
        }
        return;
      }

      if (e.key === "r") {
        e.preventDefault();
        void handleManualRefresh();
        return;
      }

      if (e.key === "c" && view !== "trash") {
        e.preventDefault();
        setShowAddDialog(true);
        return;
      }

      if (e.key === "v" && view !== "trash") {
        e.preventDefault();
        setPreviewVisible((v) => !v);
        return;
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
    setShowShortcutsHelp,
    setPreviewVisible,
    handleViewChange,
    setFilterPreset,
    goToPage,
    currentPage,
    pageSize,
    saveZoom,
    paperTotal,
    selectedKey,
    allPapers,
    handleStarChange,
    handleManualRefresh,
  ]);

  // Electron main process intercepts Ctrl+W at the webContents level (see
  // electron/main.ts) so it works even when focus is inside the pdf.js
  // iframe, where keydown events never reach this handler. Same guard as
  // the renderer shortcut: never close the library tab.
  useEffect(() => {
    const electronAPI = (window as any).electronAPI;
    const unsubscribe = electronAPI?.onCloseActiveTab?.(() => {
      if (activeTabId !== "library") {
        handleCloseTab(activeTabId);
      }
    });
    return () => unsubscribe?.();
  }, [activeTabId, handleCloseTab]);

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
        if (!p) return tab;
        // The list API returns only a placeholder `files` array (first PDF
        // name or "(files)"). Keep the tab's full file list — fetched via
        // GET /papers/{key} — so the Files tab doesn't appear to lose
        // uploaded files after a list refresh.
        const files =
          tab.paper && tab.paper.files && tab.paper.files.length > 0
            ? tab.paper.files
            : p.files;
        return {
          ...tab,
          title: p.title || tab.title,
          paper: tab.paper ? { ...tab.paper, ...p, files } : p,
        };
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

  /* ── Agent panel context ────────────────────────────────────── */
  // What the next prompt is told about the interface. The agent can read
  // everything else through tools; this covers "what the user is looking at".
  const agentContext = {
    view: activeTabId === "library" ? view : "paper",
    paperKey: activeTabId !== "library" ? activeTabId : selectedKey,
    label: filterLabel.length > 0 ? filterLabel.join(", ") : null,
    selectedCount: checkedKeys.size,
  };
  const agentContextLabel = buildPromptContext(agentContext);

  /* ── Drag-and-drop reorder state ────────────────────────────── */
  const dragIndexRef = useRef<number | null>(null);

  return (
    <div className="app">
      {/* ── Tab bar at the top of the window ──────────────────── */}
      <nav className="app-tab-bar">
        <div className="app-tab-bar-scroll">
          <div
            className={`app-tab-wrap app-tab-home ${activeTabId === "library" ? "active" : ""}`}
            title="Library"
            onDragOver={(e) => {
              // Reject drops — home tab stays first
              e.dataTransfer.dropEffect = "none";
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setTabContextMenu({ x: e.clientX, y: e.clientY, tabKey: null });
            }}
          >
            <button
              className="app-tab app-tab-home-btn"
              onClick={() => {
                setActiveTabId("library");
                setView("library");
              }}
            >
              <svg
                className="app-logo-icon"
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 512 512"
              >
                <defs>
                  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#475569" />
                    <stop offset="100%" stopColor="#334155" />
                  </linearGradient>
                  <linearGradient id="vault" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#64748b" />
                    <stop offset="100%" stopColor="#475569" />
                  </linearGradient>
                  <linearGradient id="paper" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f8fafc" />
                    <stop offset="100%" stopColor="#e2e8f0" />
                  </linearGradient>
                  <linearGradient id="text" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#94a3b8" />
                    <stop offset="100%" stopColor="#64748b" />
                  </linearGradient>
                </defs>
                <circle cx="256" cy="256" r="240" fill="url(#bg)" />
                <rect
                  x="116"
                  y="156"
                  width="280"
                  height="240"
                  rx="24"
                  ry="24"
                  fill="url(#vault)"
                  stroke="#334155"
                  strokeWidth="3"
                />
                <circle cx="140" cy="216" r="8" fill="#334155" />
                <circle cx="140" cy="336" r="8" fill="#334155" />
                <rect
                  x="156"
                  y="186"
                  width="200"
                  height="240"
                  rx="8"
                  ry="8"
                  fill="url(#paper)"
                  stroke="#cbd5e1"
                  strokeWidth="2"
                />
                <path
                  d="M356 186 L356 206 L336 206 L336 186 Z"
                  fill="#f1f5f9"
                  stroke="#cbd5e1"
                  strokeWidth="1"
                />
                <path
                  d="M336 186 L356 186 L356 206"
                  fill="none"
                  stroke="#cbd5e1"
                  strokeWidth="1.5"
                />
                <rect
                  x="180"
                  y="216"
                  width="120"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <rect
                  x="180"
                  y="240"
                  width="152"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <rect
                  x="180"
                  y="264"
                  width="140"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <rect
                  x="180"
                  y="288"
                  width="100"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <rect
                  x="180"
                  y="312"
                  width="152"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <rect
                  x="180"
                  y="336"
                  width="130"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <rect
                  x="180"
                  y="360"
                  width="110"
                  height="10"
                  rx="5"
                  fill="url(#text)"
                />
                <circle
                  cx="316"
                  cy="276"
                  r="36"
                  fill="#334155"
                  stroke="#1e293b"
                  strokeWidth="3"
                />
                <circle
                  cx="316"
                  cy="276"
                  r="28"
                  fill="#475569"
                  stroke="#1e293b"
                  strokeWidth="2"
                />
                <circle cx="316" cy="276" r="6" fill="#1e293b" />
                <path
                  d="M316 248 L316 256"
                  stroke="#94a3b8"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <path
                  d="M338 262 L332 268"
                  stroke="#94a3b8"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <path
                  d="M344 276 L336 276"
                  stroke="#94a3b8"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <path
                  d="M338 290 L332 284"
                  stroke="#94a3b8"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <rect
                  x="296"
                  y="372"
                  width="40"
                  height="8"
                  rx="4"
                  fill="#1e293b"
                />
              </svg>
              <span className="app-tab-home-title">Paper Vault</span>
            </button>
          </div>
          <InboxNavButton
            active={
              activeTabId === "library" &&
              (view === "inbox" || view === "inbox-archived")
            }
            unreadCount={inboxUnreadCount}
            onClick={() => {
              setActiveTabId("library");
              handleViewChange("inbox");
            }}
          />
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
              onContextMenu={(e) => {
                e.preventDefault();
                setTabContextMenu({ x: e.clientX, y: e.clientY, tabKey: tab.key });
              }}
            >
              <button
                className="app-tab"
                onClick={() => {
                  setActiveTabId(tab.key);
                  setView("library");
                }}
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
          <RefreshButton
            onRefresh={handleManualRefresh}
            refreshing={manualRefreshing}
            className="app-tab-refresh"
            title="Refresh from backend (r)"
          />
          <div className="gear-menu-wrap" ref={gearMenuRef}>
            <button
              className="gear-btn"
              onClick={() => {
                setShowGearMenu((v) => !v);
                setShowSettingsSubmenu(false);
              }}
              title="Menu"
              aria-label="Menu"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
            {showGearMenu && !showSettingsSubmenu && (
              <div className="gear-menu-popup">
                <button
                  className="gear-menu-item"
                  onClick={() => setShowSettingsSubmenu(true)}
                >
                  Settings
                </button>
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    setShowRulesDialog(true);
                  }}
                >
                  Manage Rules
                </button>
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    setShowLocateDialog(true);
                  }}
                >
                  Locate by PMID / DOI
                </button>
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    setShowDuplicateView(true);
                  }}
                >
                  Find duplicates
                </button>
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    setShowExtensionDialog(true);
                  }}
                >
                  Browser extension…
                </button>
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    setShowAboutDialog(true);
                  }}
                >
                  About{appVersion ? ` (${appVersion})` : ""}
                </button>
                <div className="gear-menu-divider" />
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    setShowReindexDialog(true);
                    setReindexProgress({
                      status: "building",
                      total: 0,
                      current: 0,
                      percent: 0,
                      phase: "Starting...",
                      error: null,
                      elapsed: 0,
                    });
                    startReindex().catch(() => {});
                    startReindexPolling(true);
                  }}
                >
                  Rebuild index
                </button>
                <button
                  className="gear-menu-item"
                  onClick={() => {
                    setShowGearMenu(false);
                    openCitationDialog();
                  }}
                >
                  Refresh citations
                </button>
              </div>
            )}
            {showGearMenu && showSettingsSubmenu && (
              <div className="gear-menu-popup gear-menu-popup--sub">
                <button
                  className="gear-menu-item gear-menu-back"
                  onClick={() => setShowSettingsSubmenu(false)}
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
                    <polyline points="15 18 9 12 15 6" />
                  </svg>
                  Back
                </button>
                <div className="gear-menu-divider" />
                <label className="gear-menu-item gear-menu-checkbox-label">
                  <input
                    type="checkbox"
                    checked={labelIncludeSub}
                    onChange={(e) => setLabelIncludeSub(e.target.checked)}
                  />
                  <span>Show sub-label papers recursively</span>
                </label>
                <div className="gear-menu-divider" />
                <button
                  className={`gear-menu-item ${agentOpen ? "gear-menu-item--active" : ""}`}
                  onClick={() => {
                    setShowGearMenu(false);
                    setAgentOpen((open) => !open);
                  }}
                >
                  Agent panel (Ctrl+J)
                </button>
                {(["right", "bottom"] as const).map((side) => (
                  <button
                    key={side}
                    className={`gear-menu-item ${agentDock === side ? "gear-menu-item--active" : ""}`}
                    onClick={() => {
                      setShowGearMenu(false);
                      setAgentDock(side);
                      setAgentExpanded(false);
                      setAgentOpen(true);
                    }}
                  >
                    Agent panel at the {side}
                  </button>
                ))}
                <div className="gear-menu-divider" />
                <div className="gear-menu-section-title">Preview panel</div>
                {(["right", "bottom"] as const).map((pos) => (
                  <button
                    key={pos}
                    className={`gear-menu-item ${pos === previewPanelPos ? "gear-menu-item--active" : ""}`}
                    onClick={() => setPreviewPanelPos(pos)}
                  >
                    {pos === "right" ? "Right side" : "Bottom side"}
                  </button>
                ))}
                <div className="gear-menu-divider" />
                <div className="gear-menu-section-title">Theme</div>
                {THEME_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    className={`gear-menu-item ${opt === theme ? "gear-menu-item--active" : ""}`}
                    onClick={() => setTheme(opt)}
                  >
                    {THEME_LABELS[opt]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </nav>

      {tabContextMenu && (
        <TabContextMenu
          x={tabContextMenu.x}
          y={tabContextMenu.y}
          isHome={tabContextMenu.tabKey === null}
          isLastTab={
            tabContextMenu.tabKey === null
              ? openTabs.length === 0
              : openTabs[openTabs.length - 1]?.key === tabContextMenu.tabKey
          }
          onCloseTab={() => {
            if (tabContextMenu.tabKey) handleCloseTab(tabContextMenu.tabKey);
            setTabContextMenu(null);
          }}
          onCloseOthers={() => {
            if (tabContextMenu.tabKey)
              handleCloseOtherTabs(tabContextMenu.tabKey);
            setTabContextMenu(null);
          }}
          onCloseToRight={() => {
            if (tabContextMenu.tabKey)
              handleCloseTabsToRight(tabContextMenu.tabKey);
            setTabContextMenu(null);
          }}
          onCloseAll={() => {
            handleCloseAllTabs();
            setTabContextMenu(null);
          }}
          onLocateInLibrary={() => {
            if (tabContextMenu.tabKey) handleLocateInLibrary(tabContextMenu.tabKey);
            else setTabContextMenu(null);
          }}
        />
      )}

      {/* ── Content area ──────────────────────────────────────── */}
      <div
        className={`app-body${agentDock === "bottom" && agentOpen ? " app-body--bottom" : ""}`}
      >
        <div
          className="app-body-main"
          style={agentOpen && agentExpanded ? { display: "none" } : undefined}
        >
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
              onFilterLabel={handleFilterLabelChange}
              onFilterPreset={setFilterPreset}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              onCreateLabel={() => setShowCreateLabel(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onRefreshPapers={handleRefreshAll}
              onRefreshAll={handleRefreshAll}
              labelsRefreshKey={labelsRefreshTick}
              style={{ width: sidebarWidth }}
              expandLabelPath={expandLabelPath}
              onExpandLabelPath={() => setExpandLabelPath(null)}
            />
            <CalendarView
              onDateSelect={handleDateSelect}
              onYearSelect={handleCalendarYearSelect}
              onViewPapers={() => {
                setView("library");
                setSelectedKey(null);
              }}
              initialYear={calendarYear}
              onYearChange={setCalendarYear}
              filters={calendarFilters}
            />
          </>
        ) : view === "inbox" || view === "inbox-archived" ? (
          /* 📥📥📥📥📥 Inbox view 📥📥📥📥📥 */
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
              onFilterLabel={handleFilterLabelChange}
              onFilterPreset={setFilterPreset}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              onCreateLabel={() => setShowCreateLabel(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onRefreshPapers={handleRefreshAll}
              onRefreshAll={handleRefreshAll}
              labelsRefreshKey={labelsRefreshTick}
              style={{ width: sidebarWidth }}
              expandLabelPath={expandLabelPath}
              onExpandLabelPath={() => setExpandLabelPath(null)}
            />
            <ResizableHandle
              onResize={(delta) =>
                setSidebarWidth((w) =>
                  Math.max(MIN_SIDEBAR, Math.min(MAX_SIDEBAR, w + delta)),
                )
              }
            />
            {inboxShowCalendar ? (
              <CalendarView
                source={inboxArchivedViewFor(view)}
                onDateSelect={handleDateSelect}
                onYearSelect={handleCalendarYearSelect}
                onViewPapers={() => {
                  setInboxShowCalendar(false);
                  setSelectedKey(null);
                }}
                initialYear={calendarYear}
                onYearChange={setCalendarYear}
              />
            ) : (
              <div className="library-main-area">
                <Inbox
                  detailVisible={previewVisible}
                  onToggleDetail={() => setPreviewVisible((v) => !v)}
                  archivedView={inboxArchivedViewFor(view)}
                  onArchivedViewChange={(v) =>
                    handleViewChange(viewForInboxArchivedView(v))
                  }
                  unreadCount={inboxUnreadCount}
                  archivedCount={inboxArchivedCount}
                  onLocateInLibrary={(key) => {
                    setView("library");
                    setSelectedKey(key);
                    setActiveTabId("library");
                  }}
                  previewPanelPos={previewPanelPos}
                  previewPanelSize={previewPanelSize}
                  onPreviewPanelSizeChange={setPreviewPanelSize}
                  onPreviewPanelPosChange={setPreviewPanelPos}
                  pageSize={pageSize}
                  onPageSizeChange={setPageSize}
                  showRulesDialog={showRulesDialog}
                  onCloseRulesDialog={() => setShowRulesDialog(false)}
                  onLabelsClick={(key) => setInboxLabelKey(key)}
                  onAddToLibrary={loadStats}
                  onStatsChanged={refreshInboxStats}
                  rulesRefreshKey={inboxRulesTick}
                  entriesRefreshKey={inboxEntriesTick}
                  showCalendar={inboxShowCalendar}
                  onCalendarToggle={() => setInboxShowCalendar((v) => !v)}
                />
              </div>
            )}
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
              onFilterLabel={handleFilterLabelChange}
              onFilterPreset={setFilterPreset}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              onCreateLabel={() => setShowCreateLabel(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onRefreshPapers={handleRefreshAll}
              onRefreshAll={handleRefreshAll}
              labelsRefreshKey={labelsRefreshTick}
              style={{ width: sidebarWidth }}
              expandLabelPath={expandLabelPath}
              onExpandLabelPath={() => setExpandLabelPath(null)}
            />
            <ResizableHandle
              onResize={(delta) =>
                setSidebarWidth((w) =>
                  Math.max(MIN_SIDEBAR, Math.min(MAX_SIDEBAR, w + delta)),
                )
              }
            />
            {libraryShowCalendar ? (
              <CalendarView
                onDateSelect={handleDateSelect}
                onYearSelect={handleCalendarYearSelect}
                onViewPapers={() => {
                  setLibraryShowCalendar(false);
                  setSelectedKey(null);
                }}
                initialYear={calendarYear}
                onYearChange={setCalendarYear}
                filters={calendarFilters}
              />
            ) : (
              <div className="library-main-area">
                {/* ── Top toolbar (outside SplitDetailLayout) ── */}
                <div className="library-top-bar" style={{ flexShrink: 0 }}>
                  <div className="library-top-bar-left" ref={toolbarLeftRef}>
                    <button
                      className="btn btn-secondary"
                      onClick={handleManualRefresh}
                      disabled={manualRefreshing}
                      title="Reload papers, labels, and label styles from the backend"
                    >
                      Refresh
                    </button>
                    {view !== "trash" && (
                      <>
                        <button
                          className="btn btn-primary"
                          onClick={() => setShowAddDialog(true)}
                        >
                          + Add
                        </button>
                      </>
                    )}
                    {view !== "trash" && checkedKeys.size > 0 && (
                      <>
                        {/* ── Primary batch actions ───────────── */}
                        {toolbarWidth >= 380 && (
                          <button
                            className="btn btn-secondary"
                            onClick={handleBatchDownload}
                          >
                            Fetch Full Text ({checkedKeys.size})
                          </button>
                        )}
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
                                    allPapers.find((p) => p.key === k)
                                      ?.labels ?? [],
                                  ]),
                                )
                              }
                              onDone={() => {
                                console.log(
                                  "[BatchLabel] onDone called, calling handleRefreshAll",
                                );
                                setShowBatchLabel(false);
                                setCheckedKeys(new Set());
                                handleRefreshAll();
                              }}
                              onClose={() => setShowBatchLabel(false)}
                            />
                          )}
                        </div>

                        {/* ── More menu ─── */}
                        <div className="more-menu-wrap" ref={moreMenuRef}>
                          <button
                            className="btn btn-secondary"
                            onClick={() => setShowMoreMenu((v) => !v)}
                            title="More actions"
                            aria-label="More actions"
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
                              <circle cx="12" cy="12" r="1" />
                              <circle cx="12" cy="5" r="1" />
                              <circle cx="12" cy="19" r="1" />
                            </svg>
                          </button>
                          {showMoreMenu && (
                            <div className="more-menu-popup">
                              {/* Collapsed items when width is narrow */}
                              {toolbarWidth < 380 && (
                                <button
                                  className="more-menu-item"
                                  onClick={() => {
                                    handleBatchDownload();
                                    setShowMoreMenu(false);
                                  }}
                                >
                                  Fetch Full Text ({checkedKeys.size})
                                </button>
                              )}
                              {/* Translate (always in More) */}
                              <button
                                className="more-menu-item"
                                disabled={translating}
                                onClick={() => {
                                  handleBatchTranslate();
                                  setShowMoreMenu(false);
                                }}
                              >
                                {translating ? "Translating..." : "Translate"}
                              </button>
                              <div className="more-menu-divider" />
                              {/* ── Move to Trash (always in More) ── */}
                              <button
                                className="more-menu-item more-menu-item--danger"
                                onClick={() => {
                                  handleBatchTrash();
                                  setShowMoreMenu(false);
                                }}
                              >
                                Move to Trash ({checkedKeys.size})
                              </button>
                            </div>
                          )}
                        </div>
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
                              Delete forever ({checkedKeys.size})
                            </button>
                          </>
                        )}
                        <button
                          className="btn trash-empty-btn"
                          onClick={handleEmptyTrash}
                          disabled={!loading && currentPapers.length === 0}
                        >
                          Empty trash
                        </button>
                      </>
                    )}
                  </div>
                  <div className="library-top-bar-spacer" />
                  {view !== "trash" && (
                    <div className="library-top-bar-right">
                      <form
                        className="library-search-form"
                        onSubmit={(e) => e.preventDefault()}
                      >
                        <div className="library-search-bar">
                          <input
                            type="search"
                            placeholder="Search all papers..."
                            value={fullTextQuery}
                            onChange={(e) => setFullTextQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                setFullTextQuery("");
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                          />
                        </div>
                      </form>
                    </div>
                  )}
                </div>
                {/* ── Active filter chips ────────────────────── */}
                {view !== "trash" &&
                  (filterLabel.length > 0 ||
                    filterYear ||
                    filterType ||
                    dateFrom ||
                    dateTo) && (
                    <div className="library-active-filters">
                      {filterLabel.length > 0 &&
                        filterLabel.map((lbl) => (
                          <FilterChip
                            key={lbl}
                            label={`Label: ${lbl}`}
                            onRemove={() =>
                              setFilterLabel((prev) =>
                                prev.filter((l) => l !== lbl),
                              )
                            }
                          />
                        ))}
                      {filterYear && (
                        <FilterChip
                          label={`Year: ${filterYear}`}
                          onRemove={() => setFilterYear(null)}
                        />
                      )}
                      {filterType && (
                        <FilterChip
                          label={`Type: ${filterType}`}
                          onRemove={() => setFilterType(null)}
                        />
                      )}
                      {(dateFrom || dateTo) && (
                        <FilterChip
                          label={`Date: ${dateFrom} ~ ${dateTo}`}
                          onRemove={() => clearDateRange()}
                        />
                      )}
                      <button
                        className="btn btn-small library-clear-all"
                        onClick={() => {
                          setFilterLabel([]);
                          setFilterYear(null);
                          setFilterType(null);
                          setFilterPreset(null);
                          setDateFrom(null);
                          setDateTo(null);
                        }}
                      >
                        Clear all
                      </button>
                    </div>
                  )}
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
                        setLibraryShowCalendar(true);
                      }}
                      title="Back to Calendar"
                    >
                      Back to Calendar
                    </button>
                  </div>
                )}
                {/* ── Pagination bar (fixed, does NOT scroll) ── */}
                {!loading && view !== "trash" && (
                  <div className="library-table-pagination-bar">
                    <div className="inbox-page-size-selector">
                      <span className="inbox-page-size-label">Show</span>
                      <select
                        className="form-input inbox-page-size-select"
                        value={String(pageSize)}
                        onChange={(e) => {
                          const newSize = Number(e.target.value);
                          setPageSize(newSize);
                          goToPage(0, "first", false, newSize);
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
                    {paperTotal > 0 && (
                      <span className="library-table-status-count">
                        {currentPage * pageSize + 1}–
                        {Math.min((currentPage + 1) * pageSize, paperTotal)} of{" "}
                        {paperTotal}
                      </span>
                    )}
                    <div className="pagination-right-group">
                      {paperTotal > 0 && (
                        <div className="library-table-pagination">
                          <button
                            className="btn btn-small"
                            disabled={currentPage <= 0}
                            onClick={() => goToPage(currentPage - 1, "first")}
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
                                const totalPages = Math.max(
                                  1,
                                  Math.ceil(paperTotal / pageSize),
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
                              onClick={() =>
                                setPageInput(String(currentPage + 1))
                              }
                              title="Click to jump to page"
                            >
                              {currentPage + 1}
                            </span>
                          )}
                          <span className="library-table-page-info">
                            / {Math.max(1, Math.ceil(paperTotal / pageSize))}
                          </span>
                          <button
                            className="btn btn-small"
                            disabled={
                              currentPage >=
                              Math.ceil(paperTotal / pageSize) - 1
                            }
                            onClick={() => goToPage(currentPage + 1, "first")}
                          >
                            &gt;
                          </button>
                        </div>
                      )}
                      <div className="preview-toggle-group" ref={splitMenuRef}>
                        <button
                          className="btn btn-small preview-toggle-btn"
                          onClick={() => setPreviewVisible((v) => !v)}
                          title={
                            previewVisible
                              ? "Hide preview panel"
                              : "Show preview panel"
                          }
                          style={
                            previewVisible
                              ? { background: "var(--accent)", color: "#fff" }
                              : undefined
                          }
                        >
                          {previewPanelPos === "right" ? (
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
                              <rect x="3" y="3" width="7" height="18" rx="2" />
                              <rect x="14" y="3" width="7" height="18" rx="2" />
                            </svg>
                          ) : (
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
                              <rect x="3" y="3" width="18" height="7" rx="2" />
                              <rect x="3" y="14" width="18" height="7" rx="2" />
                            </svg>
                          )}
                        </button>
                        <div className="preview-toggle-arrow-wrap">
                          <button
                            className="btn btn-small preview-toggle-arrow"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowSplitMenu((v) => !v);
                            }}
                            title="Split mode"
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              width="8"
                              height="8"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="3"
                              strokeLinecap="round"
                              strokeLinejoin="round"
                            >
                              <polyline points="6 9 12 15 18 9" />
                            </svg>
                          </button>
                          {showSplitMenu && (
                            <div className="preview-split-menu">
                              <div
                                className={`context-menu-item ${!previewVisible ? "context-menu-item-active" : ""}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (previewVisible) setPreviewVisible(false);
                                  setShowSplitMenu(false);
                                }}
                              >
                                No split
                              </div>
                              <div
                                className={`context-menu-item ${previewVisible && previewPanelPos === "right" ? "context-menu-item-active" : ""}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPreviewPanelPos("right");
                                  if (!previewVisible) setPreviewVisible(true);
                                  setShowSplitMenu(false);
                                }}
                              >
                                Vertical split
                              </div>
                              <div
                                className={`context-menu-item ${previewVisible && previewPanelPos === "bottom" ? "context-menu-item-active" : ""}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPreviewPanelPos("bottom");
                                  if (!previewVisible) setPreviewVisible(true);
                                  setShowSplitMenu(false);
                                }}
                              >
                                Horizontal split
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                      <button
                        className={`btn btn-small preview-toggle-btn ${libraryShowCalendar ? "active" : ""}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setLibraryShowCalendar((v) => !v);
                        }}
                        title="Calendar view"
                        style={
                          libraryShowCalendar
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
                          <rect
                            x="3"
                            y="4"
                            width="18"
                            height="18"
                            rx="2"
                            ry="2"
                          />
                          <line x1="16" y1="2" x2="16" y2="6" />
                          <line x1="8" y1="2" x2="8" y2="6" />
                          <line x1="3" y1="10" x2="21" y2="10" />
                        </svg>
                      </button>
                    </div>
                  </div>
                )}
                {/* ── Split layout: paper list + preview panel ── */}
                <SplitDetailLayout
                  panelPos={previewPanelPos}
                  panelSize={previewPanelSize}
                  onPanelSizeChange={setPreviewPanelSize}
                  detailVisible={previewVisible}
                  onToggleDetail={handleLibToggleDetail}
                  list={
                    <>
                      <div
                        style={{
                          flex: 1,
                          display: "flex",
                          flexDirection: "column",
                          overflow: "hidden",
                        }}
                      >
                        <PaperList
                          papers={currentPapers}
                          total={
                            view === "trash" ? currentPapers.length : paperTotal
                          }
                          selectedKey={selectedKey}
                          onSelect={setSelectedKey}
                          onOpenPaper={handleOpenPaper}
                          onRestore={
                            view === "trash" ? handleRestore : undefined
                          }
                          onDeleteForever={
                            view === "trash" ? handleDeleteForever : undefined
                          }
                          onEmptyTrash={
                            view === "trash" ? handleEmptyTrash : undefined
                          }
                          onStarToggle={handleStarChange}
                          loading={view === "trash" ? trashLoading : loading}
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
                          onBatchStar={
                            view !== "trash" ? handleBatchStar : undefined
                          }
                          onBatchTranslate={
                            view !== "trash" ? handleBatchTranslate : undefined
                          }
                          onBatchTrash={
                            view !== "trash" ? handleBatchTrash : undefined
                          }
                          onBatchDeleteForever={
                            view === "trash"
                              ? handleBatchDeleteForever
                              : undefined
                          }
                          onFilesAttached={handleRefreshAll}
                          onOpen={handleOpenPaper}
                          onPreview={(paper) => {
                            setPreviewPaper(paper);
                            setPreviewVisible(true);
                          }}
                          openTabKeys={new Set(openTabs.map((t) => t.key))}
                          page={currentPage}
                          pageSize={pageSize}
                          onPageChange={view !== "trash" ? goToPage : undefined}
                          sortColumn={sortColumn}
                          sortDirection={sortDirection}
                          onSortChange={(col, dir) => {
                            setSortColumn(col);
                            setSortDirection(dir);
                          }}
                          onLabelClick={
                            view !== "trash"
                              ? (label, e) => {
                                  if (e?.ctrlKey || e?.metaKey) {
                                    setFilterLabel((prev) =>
                                      prev.includes(label)
                                        ? prev.filter((l) => l !== label)
                                        : [...prev, label],
                                    );
                                  } else {
                                    setFilterLabel((prev) =>
                                      prev.length === 1 && prev[0] === label
                                        ? []
                                        : [label],
                                    );
                                  }
                                  setLabelIncludeSub(true);
                                  setExpandLabelPath(label);
                                }
                              : undefined
                          }
                          activeLabelFilter={filterLabel}
                          labelColors={labelColors}
                          labelTextColors={labelTextColors}
                          batchActiveKeys={batchActiveKeys}
                          batchPendingKeys={batchPendingKeys}
                        />
                      </div>
                    </>
                  }
                  detail={(() => {
                    const isMulti = view !== "trash" && checkedKeys.size > 1;

                    // Compute multi-select stats
                    let checkedPapers: Paper[] = [];
                    let pdfCount = 0;
                    let notesCount = 0;
                    let starCount = 0;
                    let years: number[] = [];
                    const typeCount: Record<string, number> = {};
                    if (isMulti) {
                      // Compute stats from papers we have in memory
                      checkedPapers = [...allPapers, ...papers].filter(
                        (cp, i, arr) =>
                          checkedKeys.has(cp.key) && arr.indexOf(cp) === i,
                      );
                      pdfCount = checkedPapers.filter((cp) =>
                        cp.files.some((f) =>
                          f.name.toLowerCase().endsWith(".pdf"),
                        ),
                      ).length;
                      notesCount = checkedPapers.filter(
                        (cp) => cp.has_notes,
                      ).length;
                      starCount = checkedPapers.filter((cp) => cp.star).length;
                      years = checkedPapers
                        .map((cp) => (cp.year ? parseInt(cp.year) : NaN))
                        .filter((y) => !isNaN(y));
                      for (const cp of checkedPapers) {
                        typeCount[cp.entry_type] =
                          (typeCount[cp.entry_type] || 0) + 1;
                      }
                    }

                    // Prefer the single checked paper if exactly 1 is checked,
                    // otherwise fall back to selectedKey-driven previewPaper
                    const singleCheckedKey =
                      checkedKeys.size === 1 ? [...checkedKeys][0] : null;
                    const displayPaper = singleCheckedKey
                      ? allPapers.find((ap) => ap.key === singleCheckedKey) ||
                        papers.find((pp) => pp.key === singleCheckedKey) ||
                        previewPaper
                      : previewPaper;
                    const p = isMulti ? null : displayPaper;

                    return (
                      <div
                        className="inbox-detail-content"
                        style={{ position: "relative" }}
                      >
                        {isMulti ? (
                          <div className="multi-select-summary">
                            <h3 className="multi-select-title">
                              {checkedKeys.size} papers selected
                            </h3>
                            <div className="multi-select-stats-row">
                              <span className="multi-select-stat">
                                PDF: {pdfCount}/{checkedPapers.length}
                              </span>
                              <span className="multi-select-stat-sep">|</span>
                              <span className="multi-select-stat">
                                Notes: {notesCount}/{checkedPapers.length}
                              </span>
                              <span className="multi-select-stat-sep">|</span>
                              <span className="multi-select-stat">
                                Starred: {starCount}/{checkedPapers.length}
                              </span>
                            </div>
                            {years.length > 0 && (
                              <div className="multi-select-year-range">
                                Year range: {Math.min(...years)}–
                                {Math.max(...years)}
                              </div>
                            )}
                            {Object.keys(typeCount).length > 0 && (
                              <div className="multi-select-types">
                                {Object.entries(typeCount)
                                  .sort((a, b) => b[1] - a[1])
                                  .map(([type, count]) => (
                                    <span
                                      key={type}
                                      className="multi-select-type-badge"
                                    >
                                      {type}: {count}
                                    </span>
                                  ))}
                              </div>
                            )}
                            <p className="multi-select-hint">
                              Batch actions available in the toolbar above
                              (label, download, star, translate)
                            </p>
                          </div>
                        ) : null}

                        {!isMulti &&
                          (p ? (
                            <>
                              {/* Edit button at top-right */}
                              {!previewEditing && (
                                <div
                                  style={{
                                    textAlign: "right",
                                    marginBottom: "0.5rem",
                                  }}
                                >
                                  <button
                                    className="btn btn-small"
                                    onClick={() => {
                                      const fields: Record<string, string> = {};
                                      const keyNames = [
                                        "title",
                                        "year",
                                        "journal",
                                        "doi",
                                        "url",
                                        "volume",
                                        "number",
                                        "pages",
                                        "publisher",
                                        "abstract",
                                      ];
                                      for (const k of keyNames) {
                                        const v = (p as any)[k];
                                        if (v) fields[k] = String(v);
                                      }
                                      setPreviewEditFields(fields);
                                      setPreviewEditAuthors(paperAuthors(p));
                                      setPreviewEditError("");
                                      setPreviewEditKey(p.key);
                                      setPreviewEditing(true);
                                    }}
                                  >
                                    Edit
                                  </button>
                                </div>
                              )}

                              {previewEditing ? (
                                <div className="inbox-detail-edit-form">
                                  {previewEditError && (
                                    <div
                                      className="dialog-error"
                                      style={{ marginBottom: "0.5rem" }}
                                    >
                                      {previewEditError}
                                    </div>
                                  )}
                                  {[
                                    ["title", "Title"],
                                    ["year", "Year"],
                                    ["journal", "Journal"],
                                    ["doi", "DOI"],
                                    ["url", "URL"],
                                    ["volume", "Volume"],
                                    ["number", "Number"],
                                    ["pages", "Pages"],
                                    ["publisher", "Publisher"],
                                  ].map(([field, label]) => (
                                    <div className="detail-field" key={field}>
                                      <span className="field-label">
                                        {label}
                                      </span>
                                      <input
                                        className="dialog-input"
                                        type="text"
                                        value={previewEditFields[field] || ""}
                                        onChange={(e) =>
                                          setPreviewEditFields((prev) => ({
                                            ...prev,
                                            [field]: e.target.value,
                                          }))
                                        }
                                        disabled={previewEditSaving}
                                        style={{ width: "100%" }}
                                      />
                                    </div>
                                  ))}
                                  <div className="detail-field">
                                    <span className="field-label">
                                      Authors
                                    </span>
                                    <AuthorEditor
                                      authors={previewEditAuthors}
                                      onChange={setPreviewEditAuthors}
                                      disabled={previewEditSaving}
                                    />
                                  </div>
                                  <div className="detail-field" key="abstract">
                                    <span className="field-label">
                                      Abstract
                                    </span>
                                    <textarea
                                      className="dialog-input"
                                      value={
                                        previewEditFields["abstract"] || ""
                                      }
                                      onChange={(e) =>
                                        setPreviewEditFields((prev) => ({
                                          ...prev,
                                          abstract: e.target.value,
                                        }))
                                      }
                                      disabled={previewEditSaving}
                                      style={{
                                        width: "100%",
                                        minHeight: "80px",
                                        resize: "vertical",
                                      }}
                                    />
                                  </div>
                                  <div
                                    style={{
                                      display: "flex",
                                      gap: "8px",
                                      marginTop: "0.75rem",
                                    }}
                                  >
                                    <button
                                      className="btn btn-primary"
                                      onClick={async () => {
                                        if (previewEditKey !== p.key) {
                                          setPreviewEditError(
                                            "Selection changed; reopen the editor.",
                                          );
                                          return;
                                        }
                                        setPreviewEditSaving(true);
                                        setPreviewEditError("");
                                        try {
                                          const updated = await updatePaper(
                                            p.key,
                                            {
                                              fields: previewEditFields,
                                              authors: previewEditAuthors,
                                            },
                                          );
                                          setPreviewPaper(updated);
                                          setPreviewEditing(false);
                                          // The backend re-keys the paper when
                                          // author/year/title change.
                                          const oldKey = updated?.previous_key ?? p.key;
                                          setAllPapers((prev) =>
                                            prev.map((pp) =>
                                              pp.key === oldKey ? updated : pp,
                                            ),
                                          );
                                          setPapers((prev) =>
                                            prev.map((pp) =>
                                              pp.key === oldKey ? updated : pp,
                                            ),
                                          );
                                          if (oldKey !== updated.key) {
                                            handlePaperKeyChange(
                                              oldKey,
                                              updated.key,
                                              updated,
                                            );
                                          }
                                        } catch (e: unknown) {
                                          setPreviewEditError(
                                            e instanceof Error
                                              ? e.message
                                              : "Failed to save",
                                          );
                                        } finally {
                                          setPreviewEditSaving(false);
                                        }
                                      }}
                                      disabled={
                                        previewEditSaving ||
                                        previewEditKey !== p.key
                                      }
                                      style={{ flex: 1 }}
                                    >
                                      {previewEditSaving && (
                                        <span className="spinner" />
                                      )}
                                      {previewEditSaving ? "Saving..." : "Save"}
                                    </button>
                                    <button
                                      className="btn"
                                      onClick={() => {
                                        setPreviewEditing(false);
                                        setPreviewEditError("");
                                      }}
                                      disabled={previewEditSaving}
                                      style={{ flex: 1 }}
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <PaperAbstract paper={p} />
                              )}
                            </>
                          ) : (
                            <div
                              style={{
                                padding: "1rem",
                                color: "var(--text-muted)",
                                fontSize: "13px",
                              }}
                            >
                              Select a paper to preview
                            </div>
                          ))}
                      </div>
                    );
                  })()}
                />
              </div>
            )}
          </>
        ) : (
          /* ⭐⭐⭐⭐⭐ Paper tab content: full-width detail ⭐⭐⭐⭐⭐ */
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
                  active={activeTabId === tab.key}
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
                  onPaperKeyChange={handlePaperKeyChange}
                  onOpenPaper={handleOpenPaperByKey}
                  onClose={() => handleCloseTab(tab.key)}
                  initialSidebarTab={paperTabHint.sidebarTab}
                  {...(activeTabId === tab.key
                    ? {
                        sidebarOpen: paperSidebarOpen,
                        sidebarWidth: paperSidebarWidth,
                        onSidebarResize: handlePaperSidebarResize,
                        onSidebarOpen: openPaperSidebar,
                        onSidebarClose: closePaperSidebar,
                        onSidebarToggle: togglePaperSidebar,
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

        {/* ── Agent panel: docked beside or below the content ──── */}
        {agentOpen && (
          <AgentDock
            dock={agentDock}
            items={agent.items}
            status={agent.status}
            available={agent.available}
            width={agentWidth}
            height={agentHeight}
            expanded={agentExpanded}
            contextLabel={agentContextLabel}
            approval={agent.approval}
            sessions={agent.sessions}
            onSend={(text) => agent.send(text, agentContext)}
            onOpenPaper={(key) => handleOpenPaperByKey(key)}
            onOpenSession={agent.openSession}
            onRespondApproval={agent.respondApproval}
            onToggleExpand={() => setAgentExpanded((wide) => !wide)}
            onAbort={agent.abort}
            onNewSession={agent.newSession}
            onClose={() => setAgentOpen(false)}
            onResize={(delta) =>
              agentDock === "bottom"
                ? setAgentHeight((height) =>
                    Math.max(
                      MIN_AGENT_HEIGHT,
                      Math.min(MAX_AGENT_HEIGHT, height - delta),
                    ),
                  )
                : setAgentWidth((width) =>
                    Math.max(
                      MIN_AGENT_WIDTH,
                      Math.min(MAX_AGENT_WIDTH, width - delta),
                    ),
                  )
            }
          />
        )}
      </div>

      {/* ── Dialogs (rendered at top level) ───────────────────── */}
      {showAddDialog && (
        <AddPaperDialog
          onClose={() => setShowAddDialog(false)}
          onAdded={(key: string) => {
            setShowAddDialog(false);
            void handlePaperAdded(key);
          }}
        />
      )}

      {showCreateLabel && (
        <LabelFormDialog
          mode="create"
          onClose={() => setShowCreateLabel(false)}
          onSaved={() => {
            handleRefreshAll();
          }}
        />
      )}

      {showLabelManager && (
        <LabelManagerDialog
          onClose={() => setShowLabelManager(false)}
          onChanged={() => {
            handleRefreshAll();
            if (filterLabel.length > 0) {
              fetchLabels()
                .then((data) => {
                  const existing = new Set(data.map((l) => l.name));
                  const stillValid = filterLabel.filter((l) => existing.has(l));
                  if (stillValid.length !== filterLabel.length) {
                    setFilterLabel(stillValid);
                  }
                })
                .catch(() => {});
            }
          }}
        />
      )}

      {showReindexDialog && (
        <RebuildIndexDialog
          progress={reindexProgress}
          onClose={() => {
            setShowReindexDialog(false);
            setReindexProgress(null);
            stopReindexPolling();
          }}
        />
      )}

      {showCitationDialog && (
        <CitationRefreshDialog
          progress={citationProgress}
          onStart={handleStartCitationRefresh}
          onCancel={handleCancelCitationRefresh}
          onClose={() => {
            setShowCitationDialog(false);
            setCitationProgress(null);
            stopCitationPolling();
          }}
        />
      )}

      {showExtensionDialog && (
        <BrowserExtensionDialog
          onClose={() => setShowExtensionDialog(false)}
        />
      )}

      {showAboutDialog && (
        <AboutDialog
          version={appVersion}
          onClose={() => setShowAboutDialog(false)}
        />
      )}

      {showDuplicateView && (
        <DuplicateView
          onClose={() => setShowDuplicateView(false)}
          onChanged={handleRefreshAll}
        />
      )}

      {showShortcutsHelp && (
        <KeyboardShortcutsDialog onClose={() => setShowShortcutsHelp(false)} />
      )}

      {showLocateDialog && (
        <LocateDialog
          onClose={() => setShowLocateDialog(false)}
          onFound={(paper) => {
            setShowLocateDialog(false);
            handleOpenPaper(paper);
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

      {showLabelSearch && (
        <LabelSearchDialog
          onSelect={(label: string) => {
            setShowLabelSearch(false);
            handleViewChange("library");
            setFilterLabel([label]);
            setFullTextQuery("");
            setExpandLabelPath(label);
          }}
          onClose={() => setShowLabelSearch(false)}
        />
      )}

      {inboxLabelKey && (
        <BatchLabelDialog
          paperKeys={[inboxLabelKey]}
          currentLabels={
            new Map(
              [inboxLabelKey].map((k) => [
                k,
                allPapers.find((p) => p.key === k)?.labels ?? [],
              ]),
            )
          }
          onDone={() => {
            setInboxLabelKey(null);
            handleRefreshAll();
          }}
          onClose={() => setInboxLabelKey(null)}
        />
      )}

      {/* ── PDF drag-and-drop import overlay ─────────────────── */}
      {pdfDragActive && (
        <div className="pdf-drag-overlay">
          <div className="pdf-drag-overlay-inner">
            <p>Drop PDF to add a new paper</p>
          </div>
        </div>
      )}
      {pdfImporting && (
        <div className="pdf-import-status">
          <span className="spinner" />
          Importing PDF...
        </div>
      )}
      {pdfImportError && (
        <div
          className="pdf-import-error-toast"
          title="Click to dismiss"
          onClick={() => setPdfImportError("")}
        >
          {pdfImportError}
        </div>
      )}
      {uiToast && (
        <div
          className={`ui-toast ui-toast-${uiToast.level}`}
          title="Click to dismiss"
          onClick={() => setUiToast(null)}
        >
          {uiToast.message}
        </div>
      )}
    </div>
  );
}
