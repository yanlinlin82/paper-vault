import { useState, useEffect, useCallback } from "react";
import type { Paper, Stats } from "./types";
import { fetchPapers, fetchStats } from "./api";
import Sidebar from "./components/Sidebar";
import PaperList from "./components/PaperList";
import PaperDetail from "./components/PaperDetail";
import SearchBar from "./components/SearchBar";
import ResizableHandle from "./components/ResizableHandle";
import "./App.css";

const MIN_SIDEBAR = 140;
const MAX_SIDEBAR = 400;
const MIN_LIST = 200;
const MAX_LIST = 600;

export default function App() {
  const [papers, setPapers] = useState<Paper[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterYear, setFilterYear] = useState<string | null>(null);
  const [filterType, setFilterType] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(220);
  const [listWidth, setListWidth] = useState(380);

  const loadPapers = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (searchQuery) params.query = searchQuery;
      if (filterYear) params.year = filterYear;
      if (filterType) params.author = ""; // we use different filter
      const data = await fetchPapers(
        searchQuery ? { query: searchQuery } : undefined,
      );
      // Apply client-side year/type filter after fetching
      let filtered = data;
      if (filterYear) {
        filtered = filtered.filter((p) => p.year === filterYear);
      }
      if (filterType) {
        filtered = filtered.filter((p) => p.entry_type === filterType);
      }
      setPapers(filtered);
    } catch (e) {
      console.error("Failed to load papers:", e);
      setPapers([]);
    } finally {
      setLoading(false);
    }
  }, [searchQuery, filterYear, filterType]);

  useEffect(() => {
    loadPapers();
  }, [loadPapers]);

  useEffect(() => {
    fetchStats()
      .then(setStats)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedKey && !papers.find((p) => p.key === selectedKey)) {
      setSelectedKey(null);
    }
  }, [papers, selectedKey]);

  const selectedPaper = papers.find((p) => p.key === selectedKey) ?? null;

  return (
    <div className="app">
      <header className="app-header">
        <h1>Paper Vault</h1>
        <SearchBar value={searchQuery} onChange={setSearchQuery} />
      </header>
      <div className="app-body">
        <Sidebar
          stats={stats}
          filterYear={filterYear}
          filterType={filterType}
          onFilterYear={setFilterYear}
          onFilterType={setFilterType}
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
          papers={papers}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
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
          onRefresh={() => {
            loadPapers();
            fetchStats()
              .then(setStats)
              .catch(() => {});
          }}
        />
      </div>
    </div>
  );
}
