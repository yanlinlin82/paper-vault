import { useState, useEffect, useCallback, useRef } from "react";
import type { Paper, Stats } from "./types";
import {
  fetchLabels,
  fetchPapers,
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
  fetchConfig,
  fetchInboxStats,
  addPaperLabel,
  fetchProjects,
  setPaperProjects,
} from "./api";
import type { ReindexProgress } from "./api";
import { parseHash, buildHash } from "./urlState";
import type { View } from "./urlState";
import Sidebar from "./components/Sidebar";
import CalendarView from "./components/CalendarView";
import PaperList from "./components/PaperList";
import PaperDetail from "./components/PaperDetail";

import AddPaperDialog from "./components/AddPaperDialog";
import BatchLabelDialog from "./components/BatchLabelDialog";
import BatchDownloadDialog from "./components/BatchDownloadDialog";
import LabelManagerDialog from "./components/LabelManagerDialog";
import CreateLabelDialog from "./components/CreateLabelDialog";
import CreateProjectDialog from "./components/CreateProjectDialog";
import ManageProjectsDialog from "./components/ManageProjectsDialog";
import ResizableHandle from "./components/ResizableHandle";
import SplitDetailLayout from "./components/SplitDetailLayout";
import RebuildIndexDialog from "./components/RebuildIndexDialog";
import AboutDialog from "./components/AboutDialog";
import Inbox from "./components/Inbox";
import LabelSearchDialog from "./components/LabelSearchDialog";
import BatchProjectSelect from "./components/BatchProjectSelect";
import ProjectBanner from "./components/ProjectBanner";
import ProjectChatPanel from "./components/ProjectChatPanel";
import "./App.css";

/* ── Active filter chip component ───────────────────────────── */

interface FilterChipProps {
  label: string;
  onRemove: () => void;
}

function FilterChip({ label, onRemove }: FilterChipProps) {
  return (
    <span className="filter-chip">
      <span>{label}</span>
      <button
        className="filter-chip-remove"
        onClick={onRemove}
        title={`Remove filter: ${label}`}
      >
        &times;
      </button>
    </span>
  );
}

const MIN_SIDEBAR = 140;
const MAX_SIDEBAR = 400;

const LS_KEY_SIDEBAR = "paper-vault:sidebarWidth";
const LS_KEY_OPEN_TABS = "paper-vault:openTabs";
const LS_KEY_THEME = "paper-vault:theme";

/* ── Theme helpers ──────────────────────────────────────────────── */
type Theme = "light" | "dark" | "system";

function loadTheme(): Theme {
  try {
    const v = localStorage.getItem(LS_KEY_THEME);
    if (v === "light" || v === "dark" || v === "system") return v;
  } catch {}
  return "system";
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === "dark") {
    root.setAttribute("data-theme", "dark");
  } else if (theme === "light") {
    root.setAttribute("data-theme", "light");
  } else {
    const prefersDark = window.matchMedia(
      "(prefers-color-scheme: dark)",
    ).matches;
    root.setAttribute("data-theme", prefersDark ? "dark" : "light");
  }
}

const THEME_LABELS: Record<Theme, string> = {
  system: "System theme",
  light: "Light mode",
  dark: "Dark mode",
};

const THEME_ICONS: Record<Theme, string> = {
  system:
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  light:
    '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>',
  dark: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
};

const THEME_OPTIONS: Theme[] = ["system", "light", "dark"];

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
  const [inboxUnreadCount, setInboxUnreadCount] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    initialURL.selectedKey,
  );
  const [filterLabel, setFilterLabel] = useState<string[]>(
    initialURL.filterLabel ? [initialURL.filterLabel] : [],
  );
  const [fullTextQuery, setFullTextQuery] = useState("");

  const handleFilterLabelChange = useCallback(
    (label: string | string[] | null) => {
      if (label === null) {
        setFilterLabel([]);
      } else if (typeof label === "string") {
        setFilterLabel([label]);
      } else {
        setFilterLabel(label);
      }
      setLabelIncludeSub(true);
      setFilterProject(null);
    },
    [],
  );
  const [filterYear, setFilterYear] = useState<string | null>(
    initialURL.filterYear,
  );
  const [filterType, setFilterType] = useState<string | null>(
    initialURL.filterType,
  );

  const [labelIncludeSub, setLabelIncludeSub] = useState(true);
  const [filterPreset, setFilterPreset] = useState<string | null>(
    initialURL.filterPreset ?? null,
  );
  const [filterProject, setFilterProject] = useState<string | null>(null);
  const [sortColumn, setSortColumn] = useState("added_at");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [dateFrom, setDateFrom] = useState<string | null>(null);
  const [dateTo, setDateTo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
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
  const [showCreateLabel, setShowCreateLabel] = useState(false);
  const [showCreateProject, setShowCreateProject] = useState(false);
  const [showManageProjects, setShowManageProjects] = useState(false);
  const [showBatchLabel, setShowBatchLabel] = useState(false);
  const [showBatchProject, setShowBatchProject] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [batchActiveKeys, setBatchActiveKeys] = useState<Set<string>>(
    new Set(),
  );
  const [batchPendingKeys, setBatchPendingKeys] = useState<Set<string>>(
    new Set(),
  );
  const [showBatchDownload, setShowBatchDownload] = useState(false);
  const [calendarYear, setCalendarYear] = useState(() =>
    new Date().getFullYear(),
  );
  const [pageInput, setPageInput] = useState<string | null>(null);
  const [reindexProgress, setReindexProgress] =
    useState<ReindexProgress | null>(null);
  const [showGearMenu, setShowGearMenu] = useState(false);
  const [showSettingsSubmenu, setShowSettingsSubmenu] = useState(false);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [showReindexDialog, setShowReindexDialog] = useState(false);
  const [showAboutDialog, setShowAboutDialog] = useState(false);
  const [showRulesDialog, setShowRulesDialog] = useState(false);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [previewPanelPos, setPreviewPanelPos] = useState<"right" | "bottom">(
    () => {
      const saved = localStorage.getItem("preview-panel-pos");
      if (saved === "right" || saved === "bottom") return saved;
      return "right";
    },
  );
  const [previewPaper, setPreviewPaper] = useState<Paper | null>(null);
  const [previewShowAllAuthors, setPreviewShowAllAuthors] = useState(false);
  const [showLabelSearch, setShowLabelSearch] = useState(false);
  const [expandLabelPath, setExpandLabelPath] = useState<string | null>(null);
  const [previewAbstractZh, setPreviewAbstractZh] = useState<string | null>(
    null,
  );
  const [previewAbstractTab, setPreviewAbstractTab] = useState<"en" | "zh">(
    "en",
  );
  const [previewTitleLoading, setPreviewTitleLoading] = useState(false);
  const [previewTitleError, setPreviewTitleError] = useState<string | null>(
    null,
  );
  const [previewAbstractLoading, setPreviewAbstractLoading] = useState(false);
  const [previewAbstractError, setPreviewAbstractError] = useState<
    string | null
  >(null);
  const [previewPanelSize, setPreviewPanelSize] = useState(() => {
    const saved = localStorage.getItem("preview-panel-size");
    const n = Number(saved);
    return n >= 20 && n <= 80 ? n : 50;
  });
  const [previewEditing, setPreviewEditing] = useState(false);
  const [previewEditFields, setPreviewEditFields] = useState<
    Record<string, string>
  >({});
  const [previewEditSaving, setPreviewEditSaving] = useState(false);
  const [previewEditError, setPreviewEditError] = useState("");
  const pendingAppGKeyRef = useRef(false);
  const previewDismissedRef = useRef(false);
  const PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
  type PageSize = (typeof PAGE_SIZE_OPTIONS)[number];
  const [pageSize, setPageSize] = useState<PageSize>(() => {
    const saved = localStorage.getItem("page-size");
    const n = Number(saved);
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(n)
      ? (n as PageSize)
      : 10;
  });
  const gearMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const toolbarLeftRef = useRef<HTMLDivElement>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [toolbarWidth, setToolbarWidth] = useState(0);
  const stopReindexPollRef = useRef<(() => void) | null>(null);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(new Set());
  const allPapersRef = useRef(allPapers);
  useEffect(() => {
    allPapersRef.current = allPapers;
  }, [allPapers]);

  // Restore preview panel position from Electron persistent storage
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.loadUiState("preview-panel-pos").then((saved) => {
      if (saved === "right" || saved === "bottom") {
        setPreviewPanelPos(saved);
        localStorage.setItem("preview-panel-pos", saved);
      }
    });
  }, []);

  // Restore preview panel size from Electron persistent storage
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.loadUiState("preview-panel-size").then((saved) => {
      const n = Number(saved);
      if (n >= 20 && n <= 80) {
        setPreviewPanelSize(n);
        localStorage.setItem("preview-panel-size", String(n));
      }
    });
  }, []);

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

  // ── Close More menu on outside click ───────────────────────────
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

  // ── Load active papers (filtered for library) ────────────────

  const getFilterParams = useCallback((): Record<
    string,
    string | number | boolean
  > => {
    const params: Record<string, string | number | boolean> = {};
    if (fullTextQuery) params.query = fullTextQuery;
    if (filterLabel.length > 0) {
      params.label = filterLabel.join(",");
      if (labelIncludeSub) params.label_include_sub = true;
    }
    if (filterYear) params.year = filterYear;
    if (filterType) params.type = filterType;
    params.sort_by = sortColumn;
    params.sort_dir = sortDirection;
    if (filterPreset) params.preset = filterPreset;
    if (filterProject) params.project = filterProject;
    if (dateFrom) params.date_from = dateFrom;
    if (dateTo) params.date_to = dateTo;
    return params;
  }, [
    fullTextQuery,
    filterLabel,
    filterYear,
    filterType,
    filterProject,
    labelIncludeSub,
    sortColumn,
    sortDirection,
    filterPreset,
    dateFrom,
    dateTo,
  ]);

  const goToPage = useCallback(
    async (
      page: number,
      autoSelect?: "first" | "last",
      skipSearch?: boolean,
      overridePageSize?: number,
    ) => {
      if (page < 0) return;
      const effectivePageSize = overridePageSize ?? pageSize;
      setCurrentPage(page);
      setLoading(true);
      try {
        const offset = page * effectivePageSize;
        const filterParams = getFilterParams();
        if (skipSearch) {
          delete filterParams.query;
        }
        const params = { ...filterParams, limit: effectivePageSize, offset };
        const result = await fetchPapers(params);
        setPapers(result.items);
        setPaperTotal(result.total);
        if (autoSelect === "first" && result.items.length > 0) {
          setSelectedKey(result.items[0].key);
        } else if (autoSelect === "last" && result.items.length > 0) {
          setSelectedKey(result.items[result.items.length - 1].key);
        }
      } catch (e) {
        console.error("Failed to load papers:", e);
        // Keep last known good state instead of showing empty list
      } finally {
        setLoading(false);
      }
    },
    [getFilterParams, pageSize],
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

  // ── Debounced search: auto-search when fullTextQuery changes ──
  const goToPageRef = useRef(goToPage);
  goToPageRef.current = goToPage;

  useEffect(() => {
    const timer = setTimeout(() => {
      goToPageRef.current(0);
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullTextQuery]);

  // Reset labelIncludeSub to default (true) when switching to a different label
  useEffect(() => {
    setLabelIncludeSub(true);
  }, [filterLabel]);

  // Reset to page 0 when filters change
  useEffect(() => {
    setCurrentPage(0);
  }, [
    fullTextQuery,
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
      const [s, t, inboxStats] = await Promise.all([
        fetchStats(),
        fetchTrashStats(),
        fetchInboxStats().catch(() => ({ total: 0, unread: 0 })),
      ]);
      setStats(s);
      setTrashCount(t.total);
      setInboxUnreadCount(inboxStats.unread);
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

  // Refresh data when switching views
  useEffect(() => {
    if (view === "inbox") {
      fetchInboxStats()
        .then((s) => setInboxUnreadCount(s.unread))
        .catch(() => {});
    } else if (view === "library") {
      loadPapers();
      loadAllPapers();
      loadStats();
    }
  }, [view, loadPapers, loadAllPapers, loadStats]);

  // Reload papers when filterProject changes
  useEffect(() => {
    if (view === "library") {
      loadPapers();
      loadAllPapers();
      loadStats();
    }
  }, [filterProject, view, loadPapers, loadAllPapers, loadStats]);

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

  // ── Apply theme ────────────────────────────────────────────────
  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(LS_KEY_THEME, theme);
    } catch {}
  }, [theme]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (e: MediaQueryListEvent) => {
      if (theme === "system") {
        document.documentElement.setAttribute(
          "data-theme",
          e.matches ? "dark" : "light",
        );
      }
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [theme]);

  // Close gear menu on outside click
  useEffect(() => {
    if (!showGearMenu) return;
    const handleClick = (e: MouseEvent) => {
      if (
        gearMenuRef.current &&
        !gearMenuRef.current.contains(e.target as Node)
      ) {
        setShowGearMenu(false);
        setShowSettingsSubmenu(false);
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showGearMenu]);

  // ── Reindex progress polling (on-demand, no idle polling) ────

  const startReindexPolling = useCallback(
    (keepOnIdle = false) => {
      // Stop any previous polling loop
      if (stopReindexPollRef.current) {
        stopReindexPollRef.current();
        stopReindexPollRef.current = null;
      }

      let mounted = true;
      let pollTimer: ReturnType<typeof setTimeout>;

      const poll = async () => {
        try {
          const progress = await fetchReindexProgress();
          if (!mounted) return;
          if (progress.status !== "idle") {
            setReindexProgress(progress);
          }
          if (progress.status === "building") {
            pollTimer = setTimeout(poll, 1000);
          } else if (progress.status === "ready") {
            // Index is ready: refresh data
            loadPapers();
            loadAllPapers();
            loadStats();
          } else if (progress.status === "error") {
            // Keep dialog open to show error
          } else if (keepOnIdle) {
            // idle but a rebuild was just initiated — keep polling
            pollTimer = setTimeout(poll, 1000);
          }
          // idle → stop (unless keepOnIdle is true)
        } catch {
          // Network error, stop polling
        }
      };

      poll();

      const cleanup = () => {
        mounted = false;
        clearTimeout(pollTimer);
      };
      stopReindexPollRef.current = cleanup;
      return cleanup;
    },
    [loadPapers, loadAllPapers, loadStats],
  );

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

  // Sync selectedKey to previewPaper for the library preview panel
  useEffect(() => {
    if (view !== "trash" && selectedKey) {
      // Clicking a paper always restores the preview panel
      previewDismissedRef.current = false;
      const paper =
        allPapers.find((p) => p.key === selectedKey) ||
        papers.find((p) => p.key === selectedKey);
      if (paper) {
        setPreviewPaper(paper);
        setPreviewShowAllAuthors(false);
        setPreviewAbstractZh(paper.translated_abstract || null);
        setPreviewAbstractTab(paper.translated_abstract ? "zh" : "en");
        setPreviewTitleLoading(false);
        setPreviewTitleError(null);
        setPreviewAbstractLoading(false);
        setPreviewAbstractError(null);
      }
    } else if (!selectedKey) {
      setPreviewPaper(null);
    }
  }, [view, selectedKey, allPapers, papers]);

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

  // Persist preview panel size
  useEffect(() => {
    const val = String(previewPanelSize);
    localStorage.setItem("preview-panel-size", val);
    window.electronAPI?.saveUiState("preview-panel-size", previewPanelSize);
  }, [previewPanelSize]);

  // ── Sync URL hash → state (browser back/forward) ───────────────

  useEffect(() => {
    const onHashChange = () => {
      syncingFromHash.current = true;
      const u = parseHash();
      setView(u.view);
      setFilterYear(u.filterYear);
      setFilterType(u.filterType);
      setFilterPreset(u.filterPreset);
      setSelectedKey(u.selectedKey);
      // Only clear non-hash state on real browser navigation (back/forward),
      // not when the app itself changes the hash (e.g. selectedKey during pagination).
      if (!appChangedHash.current) {
        setFilterLabel(u.filterLabel ? [u.filterLabel] : []);
        setFullTextQuery("");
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
      filterLabel: filterLabel[0] || null,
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

  const handleLibToggleDetail = useCallback(() => {
    if (previewPaper) {
      previewDismissedRef.current = true;
      setPreviewPaper(null);
    } else {
      previewDismissedRef.current = false;
      const key = selectedKey;
      if (key) {
        const paper = allPapers.find((p) => p.key === key);
        if (paper) setPreviewPaper(paper);
      }
    }
  }, [previewPaper, selectedKey, allPapers]);

  const handleViewChange = useCallback((v: View) => {
    setView(v);
    setSelectedKey(null);
    setCheckedKeys(new Set());
    setFilterLabel([]);
    setFullTextQuery("");
    setFilterYear(null);
    setFilterType(null);
    setFilterPreset(null);
    setFilterProject(null);
    setDateFrom(null);
    setDateTo(null);
  }, []);

  const handleDateSelect = useCallback((from: string, to: string) => {
    setDateFrom(from);
    setDateTo(to);
    setView("library");
    setSelectedKey(null);
    setCheckedKeys(new Set());
    setFilterLabel([]);
    setFullTextQuery("");
    setFilterYear(null);
    setFilterType(null);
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
          document.body.style.zoom = String(Math.min(z + 0.1, 2.0));
          return;
        }
        // Ctrl+- → zoom out via CSS zoom
        if (e.key === "-") {
          e.preventDefault();
          const z = parseFloat(document.body.style.zoom) || 1;
          document.body.style.zoom = String(Math.max(z - 0.1, 0.3));
          return;
        }
        // Ctrl+0 → reset zoom via CSS zoom
        if (e.key === "0") {
          e.preventDefault();
          document.body.style.zoom = "1";
          return;
        }

        return;
      }

      // Non-Ctrl shortcuts
      if (inInput) return;

      // Handle g+n / g+p style leader key sequences
      if (pendingAppGKeyRef.current) {
        pendingAppGKeyRef.current = false;
        if (e.key === "i") {
          e.preventDefault();
          setView("inbox");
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
        pendingAppGKeyRef.current = true;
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

      if (e.key === "r" && view !== "trash") {
        e.preventDefault();
        goToPage(currentPage);
        return;
      }

      if (e.key === "c" && view !== "trash") {
        e.preventDefault();
        setShowAddDialog(true);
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
    handleViewChange,
    setFilterPreset,
    goToPage,
    currentPage,
    pageSize,
    paperTotal,
    selectedKey,
    allPapers,
    handleStarChange,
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
            className={`app-tab-wrap app-tab-home ${activeTabId === "library" ? "active" : ""}`}
            title="Library"
            onDragOver={(e) => {
              // Reject drops — home tab stays first
              e.dataTransfer.dropEffect = "none";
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
                <div className="gear-menu-section-title">Preview panel</div>
                {(["right", "bottom"] as const).map((pos) => (
                  <button
                    key={pos}
                    className={`gear-menu-item ${pos === previewPanelPos ? "gear-menu-item--active" : ""}`}
                    onClick={() => {
                      setPreviewPanelPos(pos);
                      localStorage.setItem("preview-panel-pos", pos);
                      window.electronAPI?.saveUiState("preview-panel-pos", pos);
                    }}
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

      {/* ── Content area ──────────────────────────────────────── */}
      <div className="app-body">
        {activeTabId === "library" && view === "calendar" ? (
          /* ⭐⭐⭐⭐⭐ Calendar view ⭐⭐⭐⭐⭐ */
          <>
            <Sidebar
              stats={stats}
              view={view}
              inboxUnreadCount={inboxUnreadCount}
              trashCount={trashCount}
              filterYear={filterYear}
              filterType={filterType}
              filterLabel={filterLabel}
              filterPreset={filterPreset}
              onFilterYear={setFilterYear}
              onFilterType={setFilterType}
              onFilterLabel={handleFilterLabelChange}
              onFilterPreset={setFilterPreset}
              filterProject={filterProject}
              onFilterProject={setFilterProject}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              onCreateLabel={() => setShowCreateLabel(true)}
              onCreateProject={() => setShowCreateProject(true)}
              onManageProjects={() => setShowManageProjects(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onRefreshPapers={handleRefreshAll}
              onRefreshAll={handleRefreshAll}
              style={{ width: sidebarWidth }}
              expandLabelPath={expandLabelPath}
              onExpandLabelPath={() => setExpandLabelPath(null)}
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
        ) : view === "inbox" ? (
          /* 📥📥📥📥📥 Inbox view 📥📥📥📥📥 */
          <>
            <Sidebar
              stats={stats}
              view={view}
              inboxUnreadCount={inboxUnreadCount}
              trashCount={trashCount}
              filterYear={filterYear}
              filterType={filterType}
              filterLabel={filterLabel}
              filterPreset={filterPreset}
              onFilterYear={setFilterYear}
              onFilterType={setFilterType}
              onFilterLabel={handleFilterLabelChange}
              onFilterPreset={setFilterPreset}
              filterProject={filterProject}
              onFilterProject={setFilterProject}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              onCreateLabel={() => setShowCreateLabel(true)}
              onCreateProject={() => setShowCreateProject(true)}
              onManageProjects={() => setShowManageProjects(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onRefreshPapers={handleRefreshAll}
              onRefreshAll={handleRefreshAll}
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
            <div className="library-main-area">
              <Inbox
                onLocateInLibrary={(key) => {
                  setView("library");
                  setSelectedKey(key);
                  setActiveTabId("library");
                }}
                previewPanelPos={previewPanelPos}
                previewPanelSize={previewPanelSize}
                onPreviewPanelSizeChange={setPreviewPanelSize}
                pageSize={pageSize}
                onPageSizeChange={(s: number) => {
                  setPageSize(s as PageSize);
                  localStorage.setItem("page-size", String(s));
                }}
                showRulesDialog={showRulesDialog}
                onCloseRulesDialog={() => setShowRulesDialog(false)}
              />
            </div>
          </>
        ) : activeTabId === "library" ? (
          /* ⭐⭐⭐⭐⭐ Library layout: sidebar + content ⭐⭐⭐⭐⭐ */
          <>
            <Sidebar
              stats={stats}
              view={view}
              inboxUnreadCount={inboxUnreadCount}
              trashCount={trashCount}
              filterYear={filterYear}
              filterType={filterType}
              filterLabel={filterLabel}
              filterPreset={filterPreset}
              onFilterYear={setFilterYear}
              onFilterType={setFilterType}
              onFilterLabel={handleFilterLabelChange}
              onFilterPreset={setFilterPreset}
              filterProject={filterProject}
              onFilterProject={setFilterProject}
              onViewChange={handleViewChange}
              onManageLabels={() => setShowLabelManager(true)}
              onCreateLabel={() => setShowCreateLabel(true)}
              onCreateProject={() => setShowCreateProject(true)}
              onManageProjects={() => setShowManageProjects(true)}
              labelIncludeSub={labelIncludeSub}
              onLabelIncludeSubChange={setLabelIncludeSub}
              onRefreshPapers={handleRefreshAll}
              onRefreshAll={handleRefreshAll}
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
            <div className="library-main-area">
              <SplitDetailLayout
                panelPos={previewPanelPos}
                panelSize={previewPanelSize}
                onPanelSizeChange={setPreviewPanelSize}
                detailVisible={
                  !!filterProject || !!previewPaper || checkedKeys.size > 1
                }
                onToggleDetail={handleLibToggleDetail}
                list={
                  <>
                    {filterProject && (
                      <div
                        style={{
                          flex: "1 1 50%",
                          overflow: "auto",
                          borderBottom: "1px solid var(--border-color)",
                        }}
                      >
                        <ProjectBanner project={filterProject} />
                      </div>
                    )}
                    <div
                      style={
                        filterProject
                          ? {
                              flex: "1 1 50%",
                              display: "flex",
                              flexDirection: "column",
                              overflow: "hidden",
                            }
                          : {
                              flex: 1,
                              display: "flex",
                              flexDirection: "column",
                              overflow: "hidden",
                            }
                      }
                    >
                      <div className="library-top-bar">
                        <div
                          className="library-top-bar-left"
                          ref={toolbarLeftRef}
                        >
                          {view !== "trash" && (
                            <>
                              <button
                                className="btn btn-secondary"
                                onClick={() => goToPage(currentPage)}
                                title="Refresh the current list"
                              >
                                Refresh
                              </button>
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
                                      setShowBatchLabel(false);
                                      setCheckedKeys(new Set());
                                      handleRefreshAll();
                                    }}
                                    onClose={() => setShowBatchLabel(false)}
                                  />
                                )}
                              </div>

                              <div
                                style={{
                                  position: "relative",
                                  display: "inline-block",
                                }}
                              >
                                <button
                                  className="btn btn-secondary"
                                  onClick={() => setShowBatchProject((v) => !v)}
                                  onMouseDown={(e) => e.stopPropagation()}
                                >
                                  Projects
                                </button>
                                {showBatchProject && (
                                  <BatchProjectSelect
                                    paperKeys={Array.from(checkedKeys)}
                                    onDone={() => {
                                      setShowBatchProject(false);
                                      setCheckedKeys(new Set());
                                      handleRefreshAll();
                                    }}
                                    onClose={() => setShowBatchProject(false)}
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
                                      {translating
                                        ? "Translating..."
                                        : "Translate"}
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
                                disabled={
                                  !loading && currentPapers.length === 0
                                }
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
                                  onChange={(e) =>
                                    setFullTextQuery(e.target.value)
                                  }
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
                          filterType) && (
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
                      {(dateFrom || dateTo || filterYear) &&
                        view !== "trash" && (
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
                      {!loading && view !== "trash" && paperTotal > 0 && (
                        <div className="library-table-pagination-bar">
                          <div className="inbox-page-size-selector">
                            <span className="inbox-page-size-label">Show</span>
                            <select
                              className="form-input inbox-page-size-select"
                              value={String(pageSize)}
                              onChange={(e) => {
                                const newSize = Number(
                                  e.target.value,
                                ) as PageSize;
                                setPageSize(newSize);
                                localStorage.setItem(
                                  "page-size",
                                  String(newSize),
                                );
                                goToPage(0, "first", false, newSize);
                              }}
                            >
                              {PAGE_SIZE_OPTIONS.map((n) => (
                                <option key={n} value={n}>
                                  {n}
                                </option>
                              ))}
                            </select>
                          </div>
                          <span className="library-table-status-count">
                            {currentPage * pageSize + 1}–
                            {Math.min((currentPage + 1) * pageSize, paperTotal)}{" "}
                            of {paperTotal}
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
                              Next &rarr;
                            </button>
                          </div>
                        </div>
                      )}
                      <PaperList
                        papers={currentPapers}
                        total={
                          view === "trash" ? currentPapers.length : paperTotal
                        }
                        selectedKey={selectedKey}
                        onSelect={setSelectedKey}
                        onOpenPaper={handleOpenPaper}
                        onRestore={view === "trash" ? handleRestore : undefined}
                        onDeleteForever={
                          view === "trash" ? handleDeleteForever : undefined
                        }
                        onEmptyTrash={
                          view === "trash" ? handleEmptyTrash : undefined
                        }
                        onStarToggle={handleStarChange}
                        loading={loading}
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
                        onFilesAttached={handleRefreshAll}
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
                        batchActiveKeys={batchActiveKeys}
                        batchPendingKeys={batchPendingKeys}
                      />
                    </div>
                  </>
                }
                detail={(() => {
                  if (filterProject && !previewPaper && checkedKeys.size <= 1) {
                    return <ProjectChatPanel project={filterProject} />;
                  }
                  const isMulti = view !== "trash" && checkedKeys.size > 1;

                  // Compute multi-select stats
                  let checkedPapers: Paper[] = [];
                  let pdfCount = 0;
                  let notesCount = 0;
                  let starCount = 0;
                  let years: number[] = [];
                  const typeCount: Record<string, number> = {};
                  if (isMulti) {
                    const checkedCount = checkedKeys.size;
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

                  const p = isMulti ? null : previewPaper!;
                  const formatAuthorName = (name: string): string => {
                    const idx = name.indexOf(",");
                    if (idx !== -1) {
                      const last = name.slice(0, idx).trim();
                      const first = name.slice(idx + 1).trim();
                      return first ? `${first} ${last}` : last;
                    }
                    return name;
                  };
                  const authorList = (p?.author || "")
                    .split(" and ")
                    .map((a) => formatAuthorName(a.trim()))
                    .filter(Boolean);

                  const metaParts: string[] = [];
                  if (p?.journal) metaParts.push(p.journal);
                  if (p?.year) metaParts.push(`(${p.year})`);
                  if (p?.volume) metaParts.push(`Vol. ${p.volume}`);
                  if (p?.number) metaParts.push(`No. ${p.number}`);
                  if (p?.pages) metaParts.push(`pp. ${p.pages}`);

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
                            Batch actions available in the toolbar above (label,
                            download, star, translate)
                          </p>
                        </div>
                      ) : null}

                      {!isMulti && p && (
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
                                    "author",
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
                                  setPreviewEditError("");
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
                                ["author", "Author"],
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
                                  <span className="field-label">{label}</span>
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
                              <div className="detail-field" key="abstract">
                                <span className="field-label">Abstract</span>
                                <textarea
                                  className="dialog-input"
                                  value={previewEditFields["abstract"] || ""}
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
                                    setPreviewEditSaving(true);
                                    setPreviewEditError("");
                                    try {
                                      const updated = await updatePaper(p.key, {
                                        fields: previewEditFields,
                                      });
                                      setPreviewPaper(updated);
                                      setPreviewEditing(false);
                                      setAllPapers((prev) =>
                                        prev.map((pp) =>
                                          pp.key === p.key ? updated : pp,
                                        ),
                                      );
                                      setPapers((prev) =>
                                        prev.map((pp) =>
                                          pp.key === p.key ? updated : pp,
                                        ),
                                      );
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
                                  disabled={previewEditSaving}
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
                            <>
                              {/* Meta info at top */}
                              <div
                                className="inbox-detail-meta"
                                style={{ marginBottom: "0.75rem" }}
                              >
                                {metaParts.join(", ")}
                                {p.doi && (
                                  <>
                                    ,{" "}
                                    <a
                                      href={`https://doi.org/${p.doi}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="inbox-detail-link"
                                    >
                                      DOI: {p.doi}
                                    </a>
                                  </>
                                )}
                              </div>

                              {/* Title with inline translate */}
                              <div className="inbox-detail-title-section">
                                <h2 className="inbox-detail-title">
                                  {p.title || "Untitled"}
                                </h2>
                                {!p.translated_title &&
                                  !previewTitleLoading &&
                                  !previewTitleError && (
                                    <button
                                      className="inbox-detail-translate-btn"
                                      onClick={async () => {
                                        setPreviewTitleLoading(true);
                                        setPreviewTitleError(null);
                                        try {
                                          const result = await translatePaper({
                                            key: p.key,
                                            title: p.title || "",
                                            abstract: "",
                                            target_lang: "zh",
                                          });
                                          setPreviewPaper({
                                            ...p,
                                            translated_title: result.title,
                                          });
                                          setAllPapers((prev) =>
                                            prev.map((pp) =>
                                              pp.key === p.key
                                                ? {
                                                    ...pp,
                                                    translated_title:
                                                      result.title,
                                                  }
                                                : pp,
                                            ),
                                          );
                                        } catch (err) {
                                          setPreviewTitleError(
                                            err instanceof Error
                                              ? err.message
                                              : "Translation failed",
                                          );
                                        }
                                        setPreviewTitleLoading(false);
                                      }}
                                    >
                                      Translate
                                    </button>
                                  )}
                                {previewTitleLoading && (
                                  <div className="inbox-detail-translate-status">
                                    <span className="inbox-translate-spinner" />
                                    <span className="inbox-translate-label">
                                      Translating...
                                    </span>
                                  </div>
                                )}
                                {previewTitleError && !previewTitleLoading && (
                                  <div className="inbox-detail-translate-status inbox-translate-error">
                                    <span className="inbox-translate-label">
                                      {previewTitleError}
                                    </span>
                                    <button
                                      className="inbox-translate-retry-btn"
                                      onClick={() => {
                                        setPreviewTitleError(null);
                                        setPreviewTitleLoading(true);
                                        (async () => {
                                          try {
                                            const result = await translatePaper(
                                              {
                                                key: p.key,
                                                title: p.title || "",
                                                abstract: "",
                                                target_lang: "zh",
                                              },
                                            );
                                            setPreviewPaper({
                                              ...p,
                                              translated_title: result.title,
                                            });
                                            setAllPapers((prev) =>
                                              prev.map((pp) =>
                                                pp.key === p.key
                                                  ? {
                                                      ...pp,
                                                      translated_title:
                                                        result.title,
                                                    }
                                                  : pp,
                                              ),
                                            );
                                          } catch (err) {
                                            setPreviewTitleError(
                                              err instanceof Error
                                                ? err.message
                                                : "Translation failed",
                                            );
                                          }
                                          setPreviewTitleLoading(false);
                                        })();
                                      }}
                                    >
                                      Retry
                                    </button>
                                  </div>
                                )}
                                {p.translated_title && !previewTitleLoading && (
                                  <div className="inbox-detail-translate-status">
                                    <span className="inbox-detail-translated-title">
                                      {p.translated_title}
                                    </span>
                                    <button
                                      className="inbox-detail-translate-btn"
                                      onClick={async () => {
                                        setPreviewTitleLoading(true);
                                        setPreviewTitleError(null);
                                        try {
                                          const result = await translatePaper({
                                            key: p.key,
                                            title: p.title || "",
                                            abstract: "",
                                            target_lang: "zh",
                                          });
                                          setPreviewPaper({
                                            ...p,
                                            translated_title: result.title,
                                          });
                                          setAllPapers((prev) =>
                                            prev.map((pp) =>
                                              pp.key === p.key
                                                ? {
                                                    ...pp,
                                                    translated_title:
                                                      result.title,
                                                  }
                                                : pp,
                                            ),
                                          );
                                        } catch (err) {
                                          setPreviewTitleError(
                                            err instanceof Error
                                              ? err.message
                                              : "Translation failed",
                                          );
                                        }
                                        setPreviewTitleLoading(false);
                                      }}
                                    >
                                      Re-translate
                                    </button>
                                  </div>
                                )}
                              </div>

                              {/* Authors */}
                              {authorList.length > 0 && (
                                <p
                                  className="inbox-detail-authors"
                                  style={{
                                    marginBottom: "0.5rem",
                                    marginTop: "0.5rem",
                                  }}
                                >
                                  {(previewShowAllAuthors
                                    ? authorList
                                    : authorList.slice(0, 10)
                                  ).join(", ")}
                                  {authorList.length > 10 &&
                                    !previewShowAllAuthors && (
                                      <button
                                        className="inbox-detail-translate-btn"
                                        onClick={() =>
                                          setPreviewShowAllAuthors(true)
                                        }
                                        style={{ marginLeft: "0.3rem" }}
                                      >
                                        +{authorList.length - 10} more
                                      </button>
                                    )}
                                  {authorList.length > 10 &&
                                    previewShowAllAuthors && (
                                      <button
                                        className="inbox-detail-translate-btn"
                                        onClick={() =>
                                          setPreviewShowAllAuthors(false)
                                        }
                                        style={{ marginLeft: "0.3rem" }}
                                      >
                                        Show less
                                      </button>
                                    )}
                                </p>
                              )}

                              {/* Abstract with tabs */}
                              {p.abstract && (
                                <div
                                  className="inbox-detail-abstract"
                                  style={{ marginTop: "0.75rem" }}
                                >
                                  <div className="inbox-detail-abstract-header">
                                    <h3>Abstract</h3>
                                    {!previewAbstractZh &&
                                      !previewAbstractLoading && (
                                        <button
                                          className="inbox-detail-translate-btn"
                                          onClick={async () => {
                                            setPreviewAbstractLoading(true);
                                            try {
                                              const result =
                                                await translatePaper({
                                                  key: p.key,
                                                  title: p.title || "",
                                                  abstract: p.abstract || "",
                                                  target_lang: "zh",
                                                });
                                              setPreviewAbstractZh(
                                                result.abstract,
                                              );
                                              setPreviewAbstractTab("zh");
                                            } catch (err) {
                                              console.error(
                                                "Abstract translation failed",
                                                err,
                                              );
                                            }
                                            setPreviewAbstractLoading(false);
                                          }}
                                        >
                                          Translate
                                        </button>
                                      )}
                                    {previewAbstractZh && (
                                      <button
                                        className="inbox-detail-translate-btn"
                                        onClick={async () => {
                                          setPreviewAbstractLoading(true);
                                          try {
                                            const result = await translatePaper(
                                              {
                                                key: p.key,
                                                title: p.title || "",
                                                abstract: p.abstract || "",
                                                target_lang: "zh",
                                              },
                                            );
                                            setPreviewAbstractZh(
                                              result.abstract,
                                            );
                                          } catch (err) {
                                            console.error(
                                              "Abstract translation failed",
                                              err,
                                            );
                                          }
                                          setPreviewAbstractLoading(false);
                                        }}
                                      >
                                        Re-translate
                                      </button>
                                    )}
                                  </div>
                                  <div className="inbox-detail-abstract-tabs">
                                    <button
                                      className={`inbox-detail-tab ${previewAbstractTab === "en" ? "inbox-detail-tab-active" : ""}`}
                                      onClick={() =>
                                        setPreviewAbstractTab("en")
                                      }
                                    >
                                      English
                                    </button>
                                    <button
                                      className={`inbox-detail-tab ${previewAbstractTab === "zh" ? "inbox-detail-tab-active" : ""}`}
                                      onClick={() => {
                                        setPreviewAbstractTab("zh");
                                        if (
                                          !previewAbstractZh &&
                                          !previewAbstractLoading
                                        ) {
                                          setPreviewAbstractLoading(true);
                                          setPreviewAbstractError(null);
                                          (async () => {
                                            try {
                                              const result =
                                                await translatePaper({
                                                  key: p.key,
                                                  title: p.title || "",
                                                  abstract: p.abstract || "",
                                                  target_lang: "zh",
                                                });
                                              setPreviewAbstractZh(
                                                result.abstract,
                                              );
                                              setAllPapers((prev) =>
                                                prev.map((pp) =>
                                                  pp.key === p.key
                                                    ? {
                                                        ...pp,
                                                        translated_abstract:
                                                          result.abstract,
                                                      }
                                                    : pp,
                                                ),
                                              );
                                            } catch (err) {
                                              setPreviewAbstractError(
                                                err instanceof Error
                                                  ? err.message
                                                  : "Translation failed",
                                              );
                                            }
                                            setPreviewAbstractLoading(false);
                                          })();
                                        }
                                      }}
                                    >
                                      Chinese
                                    </button>
                                  </div>
                                  <div className="inbox-detail-abstract-content">
                                    {previewAbstractTab === "zh" &&
                                      previewAbstractLoading && (
                                        <div className="inbox-detail-translate-status">
                                          <span className="inbox-translate-spinner" />
                                          <span className="inbox-translate-label">
                                            Translating...
                                          </span>
                                        </div>
                                      )}
                                    {previewAbstractTab === "zh" &&
                                      previewAbstractError &&
                                      !previewAbstractLoading && (
                                        <div className="inbox-detail-translate-status inbox-translate-error">
                                          <span className="inbox-translate-label">
                                            {previewAbstractError}
                                          </span>
                                          <button
                                            className="inbox-translate-retry-btn"
                                            onClick={() => {
                                              setPreviewAbstractError(null);
                                              setPreviewAbstractLoading(true);
                                              (async () => {
                                                try {
                                                  const result =
                                                    await translatePaper({
                                                      key: p.key,
                                                      title: p.title || "",
                                                      abstract:
                                                        p.abstract || "",
                                                      target_lang: "zh",
                                                    });
                                                  setPreviewAbstractZh(
                                                    result.abstract,
                                                  );
                                                } catch (err) {
                                                  setPreviewAbstractError(
                                                    err instanceof Error
                                                      ? err.message
                                                      : "Translation failed",
                                                  );
                                                }
                                                setPreviewAbstractLoading(
                                                  false,
                                                );
                                              })();
                                            }}
                                          >
                                            Retry
                                          </button>
                                        </div>
                                      )}
                                    {previewAbstractTab === "zh" &&
                                      previewAbstractZh &&
                                      !previewAbstractLoading && (
                                        <p>{previewAbstractZh}</p>
                                      )}
                                    {previewAbstractTab === "en" && (
                                      <p>{p.abstract}</p>
                                    )}
                                  </div>
                                </div>
                              )}
                            </>
                          )}
                        </>
                      )}
                    </div>
                  );
                })()}
              />
            </div>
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
            if (filterLabel.length > 0) {
              try {
                await addPaperLabel(key, filterLabel[0]);
              } catch {}
            }
            // Reload without search filter, then select the new paper
            await goToPage(0, undefined, true);
            await loadAllPapers();
            await loadStats();
            setSelectedKey(key);
          }}
        />
      )}

      {showCreateLabel && (
        <CreateLabelDialog
          onClose={() => setShowCreateLabel(false)}
          onCreated={() => {
            handleRefreshAll();
          }}
        />
      )}

      {showCreateProject && (
        <CreateProjectDialog
          onClose={() => setShowCreateProject(false)}
          onCreated={() => {
            handleRefreshAll();
          }}
        />
      )}

      {showManageProjects && (
        <ManageProjectsDialog
          onClose={() => setShowManageProjects(false)}
          onChanged={() => {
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
            if (stopReindexPollRef.current) {
              stopReindexPollRef.current();
              stopReindexPollRef.current = null;
            }
          }}
        />
      )}

      {showAboutDialog && (
        <AboutDialog
          version={appVersion}
          onClose={() => setShowAboutDialog(false)}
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
    </div>
  );
}
