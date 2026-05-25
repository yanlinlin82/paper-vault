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
} from "./api";
import { parseHash, buildHash } from "./urlState";
import type { View } from "./urlState";
import Sidebar from "./components/Sidebar";
import PaperList from "./components/PaperList";
import PaperDetail from "./components/PaperDetail";
import SearchBar from "./components/SearchBar";
import AddPaperDialog from "./components/AddPaperDialog";
import ThemeToggle from "./components/ThemeToggle";
import ResizableHandle from "./components/ResizableHandle";
import "./App.css";

const MIN_SIDEBAR = 140;
const MAX_SIDEBAR = 400;
const MIN_LIST = 200;
const MAX_LIST = 600;

const LS_KEY_SIDEBAR = "paper-vault:sidebarWidth";
const LS_KEY_LIST = "paper-vault:listWidth";

function loadNumber(key: string, fallback: number): number {
  try {
    const v = localStorage.getItem(key);
    return v !== null ? Number(v) : fallback;
  } catch {
    return fallback;
  }
}

/* ── Initialise state from URL hash ─────────────────────────────── */

const initialURL = parseHash();

export default function App() {
  const [view, setView] = useState<View>(initialURL.view);
  const [papers, setPapers] = useState<Paper[]>([]);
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
  const [filterPreset, setFilterPreset] = useState<string | null>(
    initialURL.filterPreset ?? null,
  );
  const [loading, setLoading] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    loadNumber(LS_KEY_SIDEBAR, 220),
  );
  const [listWidth, setListWidth] = useState(() =>
    loadNumber(LS_KEY_LIST, 380),
  );
  const [showAddDialog, setShowAddDialog] = useState(false);

  /* ── Guard against re-entrant hash updates ─────────────────────── */
  const syncingFromHash = useRef(false);

  const restoreSelectedRef = useRef(false);

  // ── Load active papers ──────────────────────────────────────────

  const loadPapers = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (searchQuery) params.query = searchQuery;
      if (filterLabel) params.label = filterLabel;
      if (filterPreset) params.preset = filterPreset;
      const data = await fetchPapers(params);
      let filtered = data;
      if (filterYear) {
        filtered = filtered.filter((p) => p.year === filterYear);
      }
      if (filterType) {
        filtered = filtered.filter((p) => p.entry_type === filterType);
      }
      filtered.sort((a, b) =>
        (b.added_at || "").localeCompare(a.added_at || ""),
      );
      setPapers(filtered);
    } catch (e) {
      console.error("Failed to load papers:", e);
      setPapers([]);
    } finally {
      setLoading(false);
    }
  }, [searchQuery, filterYear, filterType, filterLabel, filterPreset]);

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
    loadStats();
  }, [loadPapers, loadStats]);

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
    localStorage.setItem(LS_KEY_LIST, String(listWidth));
  }, [listWidth]);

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
      // Clear search when navigating back/forward
      setSearchQuery("");
      syncingFromHash.current = false;
    };

    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // ── Sync state → URL hash (user clicks) ────────────────────────

  useEffect(() => {
    if (syncingFromHash.current) return; // don't echo back
    const hash = buildHash({
      view,
      filterYear,
      filterType,
      filterLabel,
      filterPreset,
      selectedKey,
    });
    if (window.location.hash !== hash) {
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
    await loadStats();
  }, [view, loadPapers, loadTrash, loadStats]);

  const handleTrash = useCallback(
    async (key: string) => {
      await trashPaper(key);
      // Optimistic local update: avoid full reload with loading spinner
      const trashed = papers.find((p) => p.key === key);
      setPapers((prev) => prev.filter((p) => p.key !== key));
      setTrashCount((prev) => prev + 1);
      setSelectedKey(null);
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
    [papers, stats],
  );

  const handleRestore = useCallback(
    async (key: string) => {
      await restorePaper(key);
      await handleRefreshAll();
    },
    [handleRefreshAll],
  );

  const handleDeleteForever = useCallback(
    async (key: string) => {
      await deletePaperPermanently(key);
      await handleRefreshAll();
    },
    [handleRefreshAll],
  );

  const handleEmptyTrash = useCallback(async () => {
    await emptyTrash();
    await handleRefreshAll();
  }, [handleRefreshAll]);

  const handleViewChange = useCallback((v: View) => {
    setView(v);
    setSelectedKey(null);
    setSearchQuery("");
    setFilterYear(null);
    setFilterType(null);
    setFilterLabel(null);
    setFilterPreset(null);
  }, []);

  // ── Touch (mark as read) when a paper is selected ──────────────

  useEffect(() => {
    if (selectedKey && view === "library") {
      touchPaper(selectedKey).catch(() => {});
    }
  }, [selectedKey, view]);

  // ── Derived state ───────────────────────────────────────────────

  const currentPapers = view === "trash" ? trashPapers : papers;
  const selectedPaper =
    currentPapers.find((p) => p.key === selectedKey) ?? null;

  return (
    <div className="app">
      <header className="app-header">
        <h1>Paper Vault</h1>
        <SearchBar value={searchQuery} onChange={setSearchQuery} />
        <ThemeToggle />
        <button
          className="btn btn-primary"
          onClick={() => setShowAddDialog(true)}
        >
          + Add
        </button>
      </header>
      {showAddDialog && (
        <AddPaperDialog
          onClose={() => setShowAddDialog(false)}
          onAdded={(key: string) => {
            setShowAddDialog(false);
            setSelectedKey(key);
            handleRefreshAll();
          }}
        />
      )}
      <div className="app-body">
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
          style={{ width: sidebarWidth }}
        />
        <ResizableHandle
          onResize={(delta) =>
            setSidebarWidth((w) =>
              Math.max(MIN_SIDEBAR, Math.min(MAX_SIDEBAR, w + delta)),
            )
          }
        />
        <PaperList
          papers={currentPapers}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
          onRestore={view === "trash" ? handleRestore : undefined}
          onDeleteForever={view === "trash" ? handleDeleteForever : undefined}
          onEmptyTrash={view === "trash" ? handleEmptyTrash : undefined}
          onStarToggle={handleStarChange}
          loading={loading}
          style={{ width: listWidth }}
        />
        <ResizableHandle
          onResize={(delta) =>
            setListWidth((w) =>
              Math.max(MIN_LIST, Math.min(MAX_LIST, w + delta)),
            )
          }
        />
        <PaperDetail
          paper={selectedPaper}
          view={view}
          onTrash={
            view === "library" && selectedKey
              ? () => handleTrash(selectedKey)
              : undefined
          }
          onRestore={
            view === "trash" && selectedKey
              ? () => handleRestore(selectedKey)
              : undefined
          }
          onDeleteForever={
            view === "trash" && selectedKey
              ? () => handleDeleteForever(selectedKey)
              : undefined
          }
          onStarChange={handleStarChange}
          onRefresh={handleRefreshAll}
        />
      </div>
    </div>
  );
}
