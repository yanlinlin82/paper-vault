import { useCallback, useEffect, useRef, useState } from "react";
import type { InboxEntry, InboxRule } from "../types";
import {
  addInboxEntryToLibrary,
  fetchConfig,
  fetchInboxEntries,
  fetchInboxRules,
  inboxLoadProgress,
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
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const [actionLoading, setActionLoading] = useState<number | null>(null);
  const [addingToLibraryId, setAddingToLibraryId] = useState<number | null>(
    null,
  );

  // Search
  const [searchQuery, setSearchQuery] = useState("");
  const [searchInput, setSearchInput] = useState("");

  // Data loading progress (backend is warming up the 820 MB JSON)
  const [storeLoaded, setStoreLoaded] = useState(false);
  const [storeWarmingUp, setStoreWarmingUp] = useState(true);

  // Pagination
  const PAGE_SIZE = 25;
  const [currentPage, setCurrentPage] = useState(0);
  const [pageInput, setPageInput] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const entriesListRef = useRef<HTMLDivElement>(null);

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

  // Detail view
  const [detailEntry, setDetailEntry] = useState<InboxEntry | null>(null);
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

  // Debounce: sync searchInput to searchQuery as the user types
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput);
      setCurrentPage(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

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

  // ESC to close detail dialog
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape" && detailEntry) {
        setDetailEntry(null);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [detailEntry]);

  // Keyboard navigation: j/k/u2191/u2193 to move focus, Enter/o to open detail
  const handleListKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (
        (e.target as HTMLElement)?.closest?.(
          "input, textarea, [contenteditable]",
        )
      )
        return;

      const isUp = e.key === "k" || e.key === "ArrowUp";
      const isDown = e.key === "j" || e.key === "ArrowDown";
      const isOpen = e.key === "Enter" || e.key === "o";

      if (isUp || isDown) {
        e.preventDefault();
        const currentIdx = focusedId
          ? entries.findIndex((en) => en.id === focusedId)
          : -1;

        if (isUp) {
          if (currentIdx > 0) {
            const target = entries[currentIdx - 1];
            setFocusedId(target.id);
            scrollToEntryId(target.id);
          } else if (currentIdx === -1 && entries.length > 0) {
            const target = entries[entries.length - 1];
            setFocusedId(target.id);
            scrollToEntryId(target.id);
          }
        } else if (isDown) {
          if (currentIdx >= 0 && currentIdx < entries.length - 1) {
            const target = entries[currentIdx + 1];
            setFocusedId(target.id);
            scrollToEntryId(target.id);
          } else if (currentIdx === -1 && entries.length > 0) {
            const target = entries[0];
            setFocusedId(target.id);
            scrollToEntryId(target.id);
          }
        }
        return;
      }

      if (isOpen && focusedId) {
        const entry = entries.find((en) => en.id === focusedId);
        if (entry) {
          e.preventDefault();
          if (!entry.is_read) {
            markInboxEntryRead(entry.id).catch(() => {});
          }
          setDetailEntry(entry);
          setDetailTab("en");
        }
        return;
      }

      if (e.key === "/" && !detailEntry) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    },
    [focusedId, entries, detailEntry],
  );

  useEffect(() => {
    document.addEventListener("keydown", handleListKeyDown);
    return () => document.removeEventListener("keydown", handleListKeyDown);
  }, [handleListKeyDown]);

  // Load rules on mount
  useEffect(() => {
    loadRules();
  }, [loadRules]);

  // Poll for inbox store load progress (backend may be warming up large JSON)
  useEffect(() => {
    let mounted = true;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const poll = async () => {
      try {
        const p = await inboxLoadProgress();
        if (!mounted) return;
        setStoreLoaded(p.loaded);
        setStoreWarmingUp(p.warming_up);
        if (p.loaded && pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      } catch {
        // server not ready yet
      }
    };

    poll();
    pollTimer = setInterval(poll, 500);

    return () => {
      mounted = false;
      if (pollTimer) clearInterval(pollTimer);
    };
  }, []);

  if (page === "rules") {
    return <RulesEditor onBack={() => setPage("inbox")} />;
  }

  const handleStatusChange = (s: StatusFilter) => {
    setStatusFilter(s);
    setCurrentPage(0);
  };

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
    setAddingToLibraryId(id);
    try {
      const result = await addInboxEntryToLibrary(id);
      setRefreshTick((t) => t + 1);
    } catch (err) {
      alert(err instanceof Error ? err.message : "Failed to add to library");
    } finally {
      setAddingToLibraryId(null);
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
      return `${y}-${mo}-${da} ${h}:${mi}`;
    } catch {
      return dateStr;
    }
  };

  const scrollToEntryId = useCallback((id: number) => {
    if (!entriesListRef.current) return;
    const row = entriesListRef.current.querySelector(
      `tr[data-entry-id="${id}"]`,
    ) as HTMLElement | null;
    if (row) {
      row.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, []);

  const renderDetailView = () => {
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

    // Find index of current entry in the entries list for prev/next
    const currentIdx = entries.findIndex((entry) => entry.id === e.id);
    const hasPrev = currentIdx > 0;
    const hasNext = currentIdx < entries.length - 1;

    const navToEntry = (idx: number) => {
      if (idx >= 0 && idx < entries.length) {
        const target = entries[idx];
        setDetailEntry(target);
        setDetailTab("en");
        // Highlight the row in the list (focus only, not checked)
        setFocusedId(target.id);
        // Paginate to the page containing this entry
        const targetPage = Math.floor(idx / PAGE_SIZE);
        setCurrentPage(targetPage);
        // Scroll after the DOM has updated (wait for re-render + fetch)
        setTimeout(() => scrollToEntryId(target.id), 100);
      }
    };

    return (
      <div
        className="inbox-detail-overlay"
        onClick={() => setDetailEntry(null)}
      >
        <div className="inbox-detail" onClick={(ev) => ev.stopPropagation()}>
          {/* Navigation + actions toolbar */}
          <div className="inbox-detail-toolbar">
            <div className="inbox-detail-nav">
              <button
                className="btn btn-small"
                disabled={!hasPrev}
                onClick={() => navToEntry(currentIdx - 1)}
                title="Previous paper"
              >
                &larr; Prev
              </button>
              <span className="inbox-detail-position">
                {currentIdx + 1} / {entries.length}
              </span>
              <button
                className="btn btn-small"
                disabled={!hasNext}
                onClick={() => navToEntry(currentIdx + 1)}
                title="Next paper"
              >
                Next &rarr;
              </button>
            </div>
            <div className="inbox-detail-actions">
              <span
                className="inbox-detail-lib-action"
                style={{
                  display: "inline-block",
                  minWidth: "100px",
                  textAlign: "center",
                }}
              >
                {e.added_to_library ? (
                  <span
                    className="entry-library-badge"
                    style={{
                      fontSize: "11px",
                      padding: "4px 8px",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: "100%",
                      boxSizing: "border-box",
                      lineHeight: "1.4",
                    }}
                  >
                    In Library
                  </span>
                ) : (
                  <button
                    className="btn btn-sm btn-primary"
                    style={{
                      width: "100%",
                      boxSizing: "border-box",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      padding: "4px 8px",
                      fontSize: "11px",
                      lineHeight: "1.4",
                    }}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      handleAddToLibrary(e.id);
                    }}
                    disabled={addingToLibraryId === e.id}
                  >
                    {addingToLibraryId === e.id ? (
                      <>
                        <span className="inbox-add-spinner" />
                        Adding...
                      </>
                    ) : (
                      "+ Library"
                    )}
                  </button>
                )}
              </span>
              <button
                className="inbox-detail-close-btn"
                onClick={() => setDetailEntry(null)}
                title="Close"
              >
                &times;
              </button>
            </div>
          </div>
          <div className="inbox-detail-content">
            {/* Title with inline translate */}
            <div className="inbox-detail-title-section">
              <h2 className="inbox-detail-title">{e.title || "Untitled"}</h2>
              {(() => {
                const isTranslating = translatingIds.has(e.id);
                const transError = translatingError[e.id];
                if (!e.translated_title && !isTranslating && !transError) {
                  return (
                    <button
                      className="inbox-detail-translate-btn"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        handleTranslateTitle(e);
                      }}
                    >
                      Translate
                    </button>
                  );
                }
                return null;
              })()}
              {(() => {
                const isTranslating = translatingIds.has(e.id);
                const transError = translatingError[e.id];
                return (
                  <>
                    {isTranslating && (
                      <div className="inbox-detail-translate-status">
                        <span className="inbox-translate-spinner" />
                        <span className="inbox-translate-label">
                          Translating...
                        </span>
                      </div>
                    )}
                    {transError && !isTranslating && (
                      <div className="inbox-detail-translate-status inbox-translate-error">
                        <span className="inbox-translate-label">
                          {transError}
                        </span>
                        <button
                          className="inbox-translate-retry-btn"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleTranslateTitle(e);
                          }}
                        >
                          Retry
                        </button>
                        <button
                          className="inbox-translate-dismiss-btn"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleDismissTranslateError(e.id);
                          }}
                        >
                          &times;
                        </button>
                      </div>
                    )}
                    {e.translated_title && !isTranslating && (
                      <div className="inbox-detail-translate-status">
                        <span className="inbox-detail-translated-title">
                          {e.translated_title}
                        </span>
                        <button
                          className="inbox-detail-translate-btn"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            handleReTranslate(e);
                          }}
                        >
                          Re-translate
                        </button>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
            {e.authors && (
              <p className="inbox-detail-authors">
                {e.authors.replace(/\n/g, "; ")}
              </p>
            )}
            <div className="inbox-detail-meta">
              {e.journal && <span>{e.journal}</span>}
              {e.pub_year && <span>({e.pub_year})</span>}
              {e.doi && (
                <a
                  href={`https://doi.org/${e.doi}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inbox-detail-link"
                >
                  DOI: {e.doi}
                </a>
              )}
              {e.pmid && (
                <a
                  href={`https://pubmed.ncbi.nlm.nih.gov/${e.pmid}/`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inbox-detail-link"
                >
                  PMID: {e.pmid}
                </a>
              )}
            </div>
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
      </div>
    );
  };

  const allSelected = entries.length > 0 && selectedIds.size === entries.length;
  const someSelected =
    selectedIds.size > 0 && selectedIds.size < entries.length;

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
        <div className="inbox-toolbar-right">
          {selectedIds.size > 0 && (
            <span className="inbox-selected-count">
              {selectedIds.size} selected
            </span>
          )}
          {selectedIds.size > 0 && (
            <button
              className="btn btn-outline"
              onClick={async () => {
                const toTranslate = entries.filter(
                  (e) => selectedIds.has(e.id) && !e.translated_title,
                );
                if (toTranslate.length === 0) return;
                // Mark all as pending immediately
                setPendingTranslateIds(new Set(toTranslate.map((e) => e.id)));
                // Process in chunks of 3 to limit concurrency
                const CHUNK = 3;
                for (let i = 0; i < toTranslate.length; i += CHUNK) {
                  const chunk = toTranslate.slice(i, i + CHUNK);
                  // Remove this chunk from pending (they become actively translating)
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

      {/* Loading state: show animated spinner while waiting */}
      {(loading || !storeLoaded) && (
        <div className="inbox-loading-container">
          <div className="inbox-loading-animation">
            <div className="inbox-loading-spinner">
              <div className="inbox-spinner-ring" />
            </div>
            <div className="inbox-loading-text">
              {!storeLoaded && storeWarmingUp
                ? "Loading inbox data..."
                : "Loading entries..."}
            </div>
            <div className="inbox-loading-bar-track">
              <div
                className={`inbox-loading-bar-fill ${storeLoaded ? "inbox-loading-done" : "inbox-loading-pulse"}`}
                style={{ width: storeLoaded ? "100%" : "60%" }}
              />
            </div>
            <div className="inbox-loading-hint">
              {!storeLoaded
                ? "Loading " +
                  (370000).toLocaleString() +
                  " entries from disk..."
                : "Loading entries..."}
            </div>
          </div>
        </div>
      )}

      {/* Entries list */}
      {!loading && (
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
                  <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>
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
                  <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                    Define rules and click "Fetch" to scan PubMed
                  </p>
                </>
              )}
            </div>
          ) : (
            <table className="library-table inbox-table">
              <thead>
                <tr>
                  <th className="library-table-th-check">
                    <input
                      type="checkbox"
                      className="table-checkbox"
                      checked={allSelected}
                      ref={(el) => {
                        if (el) el.indeterminate = someSelected;
                      }}
                      onChange={toggleSelectAll}
                    />
                  </th>
                  <th className="library-table-th-title">Title</th>
                  <th className="library-table-th">Authors</th>
                  <th className="library-table-th">Journal</th>
                  <th className="library-table-th-numeric">Year</th>
                  <th className="library-table-th-labels">Labels</th>
                  <th className="library-table-th-numeric">Scanned</th>
                  <th className="library-table-th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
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
                    <tr
                      key={entry.id}
                      data-entry-id={entry.id}
                      className={`library-table-row ${isSelected ? "checked" : ""} ${focusedId === entry.id ? "inbox-row-focused" : ""}`}
                      onClick={() => {
                        if (!entry.is_read) {
                          handleMarkRead(entry.id);
                        }
                        setDetailEntry(entry);
                        setFocusedId(entry.id);
                        setDetailTab("en");
                      }}
                    >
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
                          onClick={(e) => e.stopPropagation()}
                        />
                      </td>

                      {/* Title */}
                      <td className="library-table-td-title">
                        <span className="inbox-title-row">
                          {isUnread && (
                            <span className="inbox-title-dot" title="Unread">
                              ●
                            </span>
                          )}
                          <span
                            className={`library-table-title-text ${isUnread ? "inbox-title-unread" : ""}`}
                          >
                            {highlightMatch(
                              entry.title || "Untitled",
                              searchQuery,
                            )}
                          </span>
                          {!entry.translated_title &&
                            !isTranslating &&
                            !isPending &&
                            !transError && (
                              <button
                                className="inbox-title-translate-btn"
                                title="Translate title"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleTranslateTitle(entry);
                                }}
                              >
                                Translate
                              </button>
                            )}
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
                            <button
                              className="inbox-title-translate-btn"
                              title="Re-translate title"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleReTranslate(entry);
                              }}
                            >
                              Re-translate
                            </button>
                          </span>
                        )}
                      </td>

                      {/* Authors */}
                      <td className="library-table-td">
                        {entry.authors
                          ? highlightMatch(
                              entry.authors.split("\n")[0],
                              searchQuery,
                            )
                          : ""}
                      </td>

                      {/* Journal */}
                      <td className="library-table-td">
                        {entry.journal
                          ? highlightMatch(entry.journal, searchQuery)
                          : ""}
                      </td>

                      {/* Year */}
                      <td className="library-table-td library-table-td-numeric">
                        {entry.pub_year || ""}
                      </td>

                      {/* Labels */}
                      <td className="library-table-td-labels">
                        {matchedLabels.slice(0, 3).map((lb) => (
                          <span key={lb} className="item-label-badge">
                            {lb}
                          </span>
                        ))}
                      </td>

                      {/* Scanned time */}
                      <td className="library-table-td library-table-td-numeric">
                        {formatDate(entry.created_at)}
                      </td>

                      {/* Actions */}
                      <td
                        className="library-table-td-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {entry.is_read ? (
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() => handleRestore(entry.id)}
                            disabled={isActLoading}
                            title="Mark as unread"
                          >
                            Unread
                          </button>
                        ) : (
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() => handleMarkRead(entry.id)}
                            disabled={isActLoading}
                            title="Mark as read"
                          >
                            Read
                          </button>
                        )}
                        {!entry.added_to_library ? (
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() => handleAddToLibrary(entry.id)}
                            disabled={addingToLibraryId === entry.id}
                            title="Add to library"
                          >
                            {addingToLibraryId === entry.id ? (
                              <>
                                {" "}
                                <span className="inbox-add-spinner" /> Adding
                              </>
                            ) : (
                              "+ Library"
                            )}
                          </button>
                        ) : (
                          <button
                            className="btn btn-sm btn-outline"
                            onClick={() => {
                              if (onLocateInLibrary && entry.library_key) {
                                onLocateInLibrary(entry.library_key);
                              }
                            }}
                            title="Locate in library"
                          >
                            Locate
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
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
