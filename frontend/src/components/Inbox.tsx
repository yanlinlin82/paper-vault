import { useCallback, useEffect, useState } from "react";
import type { InboxEntry, InboxRule } from "../types";
import {
  addInboxEntryToLibrary,
  fetchConfig,
  fetchInboxEntries,
  fetchInboxRules,
  markInboxEntryRead,
  restoreInboxEntry,
  translateInboxTitle,
  translateInboxAbstract,
} from "../api";
import FetchDialog from "./FetchDialog";
import RulesEditor from "./RulesEditor";
import "./Inbox.css";

type StatusFilter = "all" | "unread" | "read";

type InboxPage = "inbox" | "rules";

interface InboxProps {
  onLocateInLibrary?: (libraryKey: string) => void;
}

export default function Inbox({ onLocateInLibrary }: InboxProps = {}) {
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [loading, setLoading] = useState(true);

  // Selected entries and hovered for mark-read
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [hoveredId, setHoveredId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<number | null>(null);

  // Search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchInput, setSearchInput] = useState("");

  // Pagination
  const PAGE_SIZE = 25;
  const [currentPage, setCurrentPage] = useState(0);
  const [pageInput, setPageInput] = useState<string | null>(null);

  // Detail view
  const [detailEntry, setDetailEntry] = useState<InboxEntry | null>(null);
  const [detailTab, setDetailTab] = useState<"en" | "zh">("en");

  // Refresh trigger (increment to force reload)
  const [refreshTick, setRefreshTick] = useState(0);

  // Translation toggle
  const [showTranslation, setShowTranslation] = useState(true);
  const [translatingId, setTranslatingId] = useState<number | null>(null);

  // Fetch dialog
  const [showFetchDialog, setShowFetchDialog] = useState(false);
  const [pubmedDataDir, setPubmedDataDirState] = useState("");

  // Load pubmed data dir from config
  useEffect(() => {
    fetchConfig()
      .then((cfg) => setPubmedDataDirState(cfg.pubmedDataDir || ""))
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

  // Load entries on mount and when filters/search/page change.
  useEffect(() => {
    const doLoad = async () => {
      setLoading(true);
      try {
        const data = await fetchInboxEntries({
          status: statusFilter,
          query: searchQuery || undefined,
          limit: PAGE_SIZE,
          offset: currentPage * PAGE_SIZE,
        });
        setEntries(data.items);
        setTotal(data.total);
        setAllTotal(data.all_total);
        setUnreadTotal(data.unread_total);
        setReadTotal(data.read_total);
        setSelectedIds(new Set());
      } catch {
        setEntries([]);
      } finally {
        setLoading(false);
      }
    };
    doLoad();
  }, [statusFilter, searchQuery, currentPage, refreshTick]);

  // Load rules on mount
  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const handleStatusChange = (s: StatusFilter) => {
    setStatusFilter(s);
    setCurrentPage(0);
  };

  const handleOpenRules = () => {
    setPage("rules");
  };

  const handleTranslateTitle = async (entry: InboxEntry) => {
    if (entry.translated_title) return;
    setTranslatingId(entry.id);
    try {
      const result = await translateInboxTitle(entry.id, entry.title);
      setEntries((prev) =>
        prev.map((e) =>
          e.id === entry.id
            ? { ...e, translated_title: result.translated_title }
            : e,
        ),
      );
    } catch {
      // ignore
    } finally {
      setTranslatingId(null);
    }
  };

  const handleTranslateAbstract = async (entry: InboxEntry) => {
    if (entry.translated_abstract) return;
    setTranslatingId(entry.id);
    try {
      const result = await translateInboxAbstract(entry.id, entry.abstract);
      setEntries((prev) =>
        prev.map((e) =>
          e.id === entry.id
            ? { ...e, translated_abstract: result.translated_abstract }
            : e,
        ),
      );
    } catch {
      // ignore
    } finally {
      setTranslatingId(null);
    }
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

  const handleMarkRead = async (id: number) => {
    setActionLoading(id);
    try {
      await markInboxEntryRead(id);
      setRefreshTick((t) => t + 1);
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
      setRefreshTick((t) => t + 1);
    } catch {
      // ignore
    } finally {
      setActionLoading(null);
    }
  };

  const handleAddToLibrary = async (id: number) => {
    setActionLoading(id);
    try {
      const result = await addInboxEntryToLibrary(id);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to add to library");
    } finally {
      setActionLoading(null);
    }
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

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "";
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays === 0) {
      return date.toLocaleTimeString("en-US", {
        hour: "2-digit",
        minute: "2-digit",
      });
    } else if (diffDays === 1) {
      return "Yesterday";
    } else if (diffDays < 7) {
      return date.toLocaleDateString("en-US", { weekday: "short" });
    } else {
      return date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
      });
    }
  };

  const renderDetailView = () => {
    if (!detailEntry) return null;
    const e = detailEntry;
    return (
      <div
        className="inbox-detail-overlay"
        onClick={() => setDetailEntry(null)}
      >
        <div className="inbox-detail" onClick={(ev) => ev.stopPropagation()}>
          <button
            className="inbox-detail-close"
            onClick={() => setDetailEntry(null)}
          >
            &times;
          </button>
          <h2 className="inbox-detail-title">{e.title || "Untitled"}</h2>
          {e.authors && (
            <p className="inbox-detail-authors">
              {e.authors.replace(/\n/g, "; ")}
            </p>
          )}
          <div className="inbox-detail-meta">
            {e.journal && <span>{e.journal}</span>}
            {e.pub_year && <span>({e.pub_year})</span>}
            {e.doi && <span>DOI: {e.doi}</span>}
            {e.pmid && <span>PMID: {e.pmid}</span>}
          </div>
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
              <div className="inbox-detail-tabs">
                <button
                  className={`inbox-detail-tab ${detailTab === "en" ? "inbox-detail-tab-active" : ""}`}
                  onClick={() => {
                    setDetailTab("en");
                  }}
                >
                  English
                </button>
                <button
                  className={`inbox-detail-tab ${detailTab === "zh" ? "inbox-detail-tab-active" : ""}`}
                  onClick={() => {
                    handleTranslateAbstract(e);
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
                  ) : translatingId === e.id ? (
                    <p className="inbox-detail-translating">Translating...</p>
                  ) : (
                    <p className="inbox-detail-translating">
                      Click the Chinese tab to translate
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
          {e.urls && (
            <div className="inbox-detail-urls">
              {e.urls.split("\n").map((url) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {url}
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  const allSelected = entries.length > 0 && selectedIds.size === entries.length;
  const someSelected =
    selectedIds.size > 0 && selectedIds.size < entries.length;

  if (page === "rules") {
    return <RulesEditor onBack={() => setPage("inbox")} />;
  }

  return (
    <div className="inbox-page">
      {/* Toolbar */}
      <div className="inbox-toolbar">
        <div className="inbox-toolbar-left">
          <label className="select-all-checkbox">
            <input
              type="checkbox"
              checked={allSelected}
              ref={(el) => {
                if (el) el.indeterminate = someSelected;
              }}
              onChange={toggleSelectAll}
            />
            <span className="checkbox-custom" />
          </label>
          <div className="status-filter-group">
            {(["all", "unread", "read"] as StatusFilter[]).map((s) => (
              <button
                key={s}
                className={`status-chip ${statusFilter === s ? "status-chip-active" : ""}`}
                onClick={() => handleStatusChange(s)}
              >
                {s === "all" ? "All" : s.charAt(0).toUpperCase() + s.slice(1)}
                <span className="status-count">
                  {s === "all"
                    ? allTotal
                    : s === "unread"
                      ? unreadTotal
                      : readTotal}
                </span>
              </button>
            ))}
          </div>
        </div>
        <form
          className="inbox-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            setSearchQuery(searchInput);
            setCurrentPage(0);
          }}
        >
          <input
            type="text"
            className="inbox-search-input"
            placeholder="Search inbox..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </form>
        <div className="inbox-toolbar-right">
          {selectedIds.size > 0 && (
            <span className="inbox-selected-count">
              {selectedIds.size} selected
            </span>
          )}
          <button className="btn btn-primary" onClick={handleOpenFetchDialog}>
            Fetch
          </button>
          <button
            className={`btn btn-outline ${showTranslation ? "active" : ""}`}
            onClick={() => setShowTranslation((v) => !v)}
            title="Toggle translation display"
          >
            CN
          </button>
          <button className="btn btn-outline" onClick={handleOpenRules}>
            Manage Rules
          </button>
        </div>
      </div>

      {/* Pagination (top) */}
      {!loading && total > 0 && (
        <div className="inbox-pagination-bar">
          <span className="inbox-status-count">
            {currentPage * PAGE_SIZE + 1}–
            {Math.min((currentPage + 1) * PAGE_SIZE, total)} of {total}
          </span>
          <div className="inbox-pagination">
            <button
              className="btn btn-small"
              disabled={currentPage <= 0}
              onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}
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
                  const p = parseInt(e.target.value, 10);
                  const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
                  if (!isNaN(p) && p >= 1 && p <= maxPage) {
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
              / {Math.max(1, Math.ceil(total / PAGE_SIZE))}
            </span>
            <button
              className="btn btn-small"
              disabled={currentPage >= Math.ceil(total / PAGE_SIZE) - 1}
              onClick={() => setCurrentPage((p) => p + 1)}
            >
              Next &rarr;
            </button>
          </div>
        </div>
      )}

      {/* Loading */}
      {loading && <div className="loading">Loading inbox...</div>}

      {/* Entries list */}
      {!loading && (
        <div className="inbox-entries-list">
          {entries.length === 0 ? (
            <div className="empty-state">
              <div
                className="empty-icon"
                style={{ fontSize: "2rem", opacity: 0.4 }}
              >
                [Inbox]
              </div>
              <p>No papers in inbox</p>
              <p className="empty-hint">
                Define rules and click "Fetch" to scan PubMed
              </p>
            </div>
          ) : (
            entries.map((entry) => {
              const isUnread = !entry.is_read;
              const isSelected = selectedIds.has(entry.id);
              const isActLoading = actionLoading === entry.id;

              // Resolve matched rule labels
              let matchedRules: InboxRule[] = [];
              try {
                const ids: number[] = JSON.parse(
                  entry.matched_rule_ids || "[]",
                );
                matchedRules = rules.filter((r) => ids.includes(r.id));
              } catch {
                // ignore
              }
              const matchedLabels = [
                ...new Set(
                  matchedRules.map((r) => r.label_name).filter(Boolean),
                ),
              ];

              return (
                <div
                  key={entry.id}
                  className={`inbox-entry-row ${isUnread ? "entry-unread" : "entry-read"} ${isSelected ? "entry-selected" : ""}`}
                  onMouseEnter={() => setHoveredId(entry.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => {
                    if (!entry.is_read) {
                      handleMarkRead(entry.id);
                    }
                    setDetailEntry(entry);
                    setDetailTab("en");
                  }}
                >
                  <label
                    className="entry-checkbox"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggleSelect(entry.id)}
                    />
                    <span className="checkbox-custom" />
                  </label>

                  <span
                    className={`entry-dot ${isUnread ? "dot-unread" : "dot-read"}`}
                  >
                    {isUnread ? "\u25CF" : ""}
                  </span>

                  <div className="entry-content">
                    <span
                      className={`entry-title ${isUnread ? "title-unread" : ""}`}
                    >
                      {entry.title || "Untitled"}
                    </span>
                    {showTranslation && entry.translated_title && (
                      <span className="entry-translated-title">
                        {entry.translated_title}
                      </span>
                    )}
                    {showTranslation &&
                      !entry.translated_title &&
                      entry.title && (
                        <button
                          className="entry-translate-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTranslateTitle(entry);
                          }}
                          disabled={translatingId === entry.id}
                        >
                          {translatingId === entry.id
                            ? "Translating..."
                            : "Translate"}
                        </button>
                      )}
                    <span className="entry-preview">
                      {entry.authors && (
                        <span className="entry-authors">
                          {entry.authors.split("\n")[0]}
                        </span>
                      )}
                      {entry.journal && (
                        <span className="entry-journal"> {entry.journal}</span>
                      )}
                      {entry.pub_year && (
                        <span className="entry-year"> ({entry.pub_year})</span>
                      )}
                    </span>
                    {matchedLabels.length > 0 && (
                      <span className="entry-matched-labels">
                        {matchedLabels.map((lb) => (
                          <span key={lb} className="entry-matched-label">
                            {lb}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>

                  <div className="entry-right">
                    <span
                      className="entry-date"
                      title={new Date(entry.created_at).toLocaleString()}
                    >
                      {formatDate(entry.created_at)}
                    </span>
                    <div className="entry-actions">
                      {entry.is_read ? (
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRestore(entry.id);
                          }}
                          disabled={isActLoading}
                          title="Mark as unread"
                        >
                          Unread
                        </button>
                      ) : (
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMarkRead(entry.id);
                          }}
                          disabled={isActLoading}
                          title="Mark as read"
                        >
                          Read
                        </button>
                      )}
                      {!entry.added_to_library && (
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAddToLibrary(entry.id);
                          }}
                          disabled={isActLoading}
                          title="Add to library"
                        >
                          + Library
                        </button>
                      )}
                      {entry.added_to_library && (
                        <button
                          className="btn btn-sm btn-outline"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (onLocateInLibrary && entry.library_key) {
                              onLocateInLibrary(entry.library_key);
                            }
                          }}
                          title="Locate in library"
                        >
                          Locate
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {detailEntry && renderDetailView()}

      {showFetchDialog && (
        <FetchDialog
          rules={rules}
          pubmedDataDir={pubmedDataDir}
          onClose={() => setShowFetchDialog(false)}
          onDone={() => handleFetchDialogDone()}
        />
      )}
    </div>
  );
}
