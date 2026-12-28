import { useState, useRef, useEffect, useLayoutEffect, useCallback } from "react";
import type { CSSProperties, MutableRefObject } from "react";
import type { Paper } from "../types";
import { paperAuthors, formatAuthorsDisplay as formatAuthorDisplay } from "../authorNames";
import PaperListContextMenu from "./PaperListContextMenu";
import { labelColorClass, paperRowAccentClass } from "../labelColors";
import { copyText } from "../appUtils";
import { loadUiStateValue, saveUiStateValue } from "../uiStatePrefs";
import {
  setStar,
  removeStar,
  fetchConfig,
  uploadFile,
  translatePaper,
  UploadConflictError,
} from "../api";
import { getStarDef, nextStarColor, starChar } from "../starColors";
import { computeListNavAction } from "../listNav";
import {
  hasPdfFile,
  hasNotes,
  truncateText,
  paperVenue,
  formatDate,
  COLUMNS,
  STAR_CYCLE_WINDOW,
} from "../paperListUtils";
import type { SortColumn } from "../paperListUtils";
import { computePaperListColumnWidths } from "../paperListLayout";
import type { PaperListColumnKey } from "../paperListLayout";

/**
 * Remembers each list's scroll position across remounts (switching to a paper
 * tab and back, or loading refreshes that temporarily swap the table out).
 * Keyed by list identity ("library" vs "trash").
 */
const listScrollMemory = new Map<string, { top: number; left: number }>();

/** Deterministic width used before the wrapper has been measured (e.g. jsdom). */
const FALLBACK_TABLE_WIDTH = 600;

interface Props {
  papers: Paper[];
  total?: number;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onOpenPaper: (paper: Paper, tab?: string) => void;
  onRestore?: (key: string, trashKey?: string) => void;
  onDeleteForever?: (key: string) => void;
  onEmptyTrash?: () => void;
  onStarToggle?: (key: string, star: string | null) => void;
  onBatchLabel?: () => void;
  onBatchDownload?: () => void;
  onBatchStar?: (keys: string[], star: string | null) => void;
  /** Batch translate the selected papers */
  onBatchTranslate?: () => void;
  /** Move the selected papers to trash (library view) */
  onBatchTrash?: () => void;
  /** Permanently delete the selected papers (trash view) */
  onBatchDeleteForever?: () => void;
  onFilesAttached?: () => void;
  onOpen?: (paper: Paper) => void;
  onPreview?: (paper: Paper) => void;
  /** Keys of papers that currently have an open tab (shown as a row indicator) */
  openTabKeys?: Set<string>;
  loading: boolean;
  style?: CSSProperties;
  showTrashActions?: boolean;
  checkedKeys?: Set<string>;
  onCheckChange?: (keys: Set<string>) => void;
  page?: number;
  pageSize?: number;
  onPageChange?: (page: number, autoSelect?: "first" | "last") => void;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSortChange?: (column: string, direction: "asc" | "desc") => void;
  /** Set of paper keys currently being translated (active chunk) */
  batchActiveKeys?: Set<string>;
  /** Set of paper keys waiting in the batch translate queue */
  batchPendingKeys?: Set<string>;
  /** Callback when a label badge is clicked */
  onLabelClick?: (label: string, e?: React.MouseEvent) => void;
  /** Current active label filter — hide these labels from badges */
  activeLabelFilter?: string[];
  /**
   * Label name → row-text colour palette name. A paper carrying such a label
   * renders its row text in that colour (see `.row-accent-*` in App.css).
   */
  labelTextColors?: Record<string, string>;
  /** Label name → badge colour palette name (persisted badge colours). */
  labelColors?: Record<string, string>;
}

export default function PaperList({
  papers,
  total,
  selectedKey,
  onSelect,
  onOpenPaper,
  onRestore,
  onDeleteForever,
  onEmptyTrash,
  onStarToggle,
  onBatchLabel,
  onBatchDownload,
  onBatchStar,
  onBatchTranslate,
  onBatchTrash,
  onBatchDeleteForever,
  onFilesAttached,
  onOpen,
  onPreview,
  openTabKeys,
  loading,
  style,
  showTrashActions,
  checkedKeys,
  onCheckChange,
  page = 0,
  pageSize = 50,
  onPageChange,
  sortColumn = "added_at",
  sortDirection = "desc",
  onSortChange,
  batchActiveKeys,
  batchPendingKeys,
  onLabelClick,
  activeLabelFilter,
  labelTextColors,
  labelColors,
}: Props) {
  const lastStarClickRef = useRef<Record<string, number>>({});
  // useRef<HTMLDivElement>(null) is a readonly RefObject in React 18 typings,
  // but the ref callback below must write to it, hence the cast.
  const tableRef = useRef<HTMLDivElement>(null) as MutableRefObject<
    HTMLDivElement | null
  >;
  // Whether the currently mounted table has already performed its initial
  // scroll-to-selected. False again whenever the table element is recreated
  // (after loading, or after returning from a paper tab).
  const initialScrollDoneRef = useRef(false);
  const pendingStarKeyRef = useRef(false);
  const [wrapperWidth, setWrapperWidth] = useState(FALLBACK_TABLE_WIDTH);
  const [showHelp, setShowHelp] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    paperKeys: string[];
  } | null>(null);

  // ── Title translation state ────────────────────────────────
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(new Set());
  const [pendingTranslateIds] = useState<Set<string>>(new Set());
  const [translatingError, setTranslatingError] = useState<
    Record<string, string>
  >({});
  const [localTranslatedTitles, setLocalTranslatedTitles] = useState<
    Record<string, string>
  >({});

  const handleTranslateTitle = useCallback(async (paper: Paper) => {
    if (!paper.title) return;
    setTranslatingIds((prev) => new Set(prev).add(paper.key));
    setTranslatingError((prev) => {
      const next = { ...prev };
      delete next[paper.key];
      return next;
    });
    try {
      const result = await translatePaper({
        key: paper.key,
        title: paper.title,
        abstract: "",
        target_lang: "zh",
      });
      if (result.title) {
        setLocalTranslatedTitles((prev) => ({
          ...prev,
          [paper.key]: result.title,
        }));
      }
    } catch (err) {
      setTranslatingError((prev) => ({
        ...prev,
        [paper.key]: err instanceof Error ? err.message : "Translation failed",
      }));
    } finally {
      setTranslatingIds((prev) => {
        const next = new Set(prev);
        next.delete(paper.key);
        return next;
      });
    }
  }, []);

  const handleDismissTranslateError = useCallback((key: string) => {
    setTranslatingError((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }, []);

  // Save/restore the scroll position when the table element is swapped out
  // (loading) or the whole component unmounts (switching to a paper tab), so
  // the list does not jump back to the top after a refresh or tab switch.
  const listKey = showTrashActions ? "trash" : "library";
  const showCheckbox = Boolean(onCheckChange);
  const showDeleted = Boolean(showTrashActions);
  const showActions = Boolean(
    showTrashActions || onRestore || onDeleteForever,
  );
  const columnWidths = computePaperListColumnWidths(wrapperWidth, {
    showCheckbox,
    showDeleted,
    showActions,
  });
  // Content columns the allocator dropped because the table is too narrow to
  // show them clearly; the rows below must skip the matching cells too.
  const visibleColumns = new Set(columnWidths.map((column) => column.key));
  const showColumn = (key: PaperListColumnKey) => visibleColumns.has(key);
  const COLUMN_KEY_BY_SORT: Partial<Record<SortColumn, PaperListColumnKey>> = {
    title: "title",
    author: "author",
    year: "year",
    journal: "journal",
    added_at: "added",
  };

  const setTableWrapperRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) {
        tableRef.current = el;
        // Fresh table element: the next scroll-to-selected is an initial
        // scroll and must snap instantly instead of animating from the top.
        initialScrollDoneRef.current = false;
        const saved = listScrollMemory.get(listKey);
        if (saved) {
          el.scrollTop = saved.top;
          el.scrollLeft = saved.left;
        }
      } else {
        const prev = tableRef.current;
        if (prev) {
          listScrollMemory.set(listKey, {
            top: prev.scrollTop,
            left: prev.scrollLeft,
          });
        }
        tableRef.current = null;
      }
    },
    [listKey],
  );

  // Measure the table wrapper so the fixed-layout columns can be sized to
  // the available width and recomputed whenever the panel is resized.
  useLayoutEffect(() => {
    if (loading || papers.length === 0) return;
    const el = tableRef.current;
    if (!el) return;
    const updateWidth = () => {
      const measured = Math.floor(el.clientWidth);
      setWrapperWidth(measured > 0 ? measured : FALLBACK_TABLE_WIDTH);
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [loading, papers.length, listKey]);

  // Scroll selected row into view when it changes or when the container
  // resizes (e.g. the preview detail panel appears/disappears). The first
  // scroll after a (re)mount restores the previous viewport instantly — no
  // smooth animation from the top — while later selection changes (j/k or
  // click) scroll smoothly.
  useLayoutEffect(() => {
    if (!selectedKey || !tableRef.current) return;
    const el = tableRef.current;
    const scrollSelected = () => {
      const row = el.querySelector(
        `tr[data-key="${selectedKey.replace(/["\\]/g, "")}"]`,
      ) as HTMLElement | null;
      if (!row) return;
      row.scrollIntoView({
        block: "nearest",
        behavior: initialScrollDoneRef.current ? "smooth" : "auto",
      });
      initialScrollDoneRef.current = true;
    };
    // Initial scroll when selectedKey changes
    scrollSelected();
    // Re-scroll if the container size changes (detail panel appears/resizes)
    const observer = new ResizeObserver(scrollSelected);
    observer.observe(el);
    return () => observer.disconnect();
  }, [selectedKey]);

  const handleHeaderClick = (column: SortColumn) => {
    if (!onSortChange) return;
    const dateColumns = new Set(["added_at", "deleted_at", "year"]);
    if (sortColumn === column) {
      // Same column: toggle
      const dir = sortDirection === "asc" ? "desc" : "asc";
      onSortChange(column, dir);
    } else {
      // New column: date columns default to desc, strings default to asc
      const dir = dateColumns.has(column) ? "desc" : "asc";
      onSortChange(column, dir);
    }
  };

  const handleCheck = (key: string, checked: boolean) => {
    if (!onCheckChange) return;
    const next = new Set(checkedKeys ?? []);
    if (checked) next.add(key);
    else next.delete(key);
    onCheckChange(next);
  };

  const handleCheckAll = (checked: boolean) => {
    if (!onCheckChange) return;
    if (checked) {
      onCheckChange(new Set(sortedPapers.map((p) => p.key)));
    } else {
      onCheckChange(new Set());
    }
  };

  const handleContextCopyId = (value: string) => {
    setContextMenu(null);
    void copyText(value);
  };

  /* ── Context menu ────────────────────────────────────────── */

  const handleContextMenu = (e: React.MouseEvent, paper: Paper) => {
    e.preventDefault();
    if (checkedKeys && checkedKeys.has(paper.key)) {
      // Already checked — keep multi-selection intact, operate on full selection
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        paperKeys: Array.from(checkedKeys),
      });
    } else {
      // Not checked — focus it, check it alone, uncheck others, then show menu for this single paper
      onSelect(paper.key);
      if (onCheckChange) {
        onCheckChange(new Set([paper.key]));
      }
      setContextMenu({ x: e.clientX, y: e.clientY, paperKeys: [paper.key] });
    }
  };

  // Close context menu on outside click
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    document.addEventListener("click", close);
    return () => document.removeEventListener("click", close);
  }, [contextMenu]);

  // Close context menu on Escape / resize
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", close);
    };
  }, [contextMenu]);

  const handleContextStar = async (starColor: string | null) => {
    setContextMenu(null);
    const keys = contextMenu?.paperKeys;
    if (!keys || keys.length === 0) return;
    if (onBatchStar) {
      onBatchStar(keys, starColor);
    }
  };

  const handleContextDownload = () => {
    setContextMenu(null);
    onBatchDownload?.();
  };

  const handleContextTranslate = () => {
    setContextMenu(null);
    onBatchTranslate?.();
  };

  const handleContextTrash = () => {
    setContextMenu(null);
    onBatchTrash?.();
  };

  const handleContextDeleteForever = () => {
    setContextMenu(null);
    onBatchDeleteForever?.();
  };

  const handleContextOpenUrl = (url: string) => {
    setContextMenu(null);
    // Electron routes window.open of external URLs to the system browser
    // (setWindowOpenHandler → shell.openExternal); browser dev opens a tab.
    window.open(url, "_blank");
  };

  const handleContextOpenPdf = async () => {
    setContextMenu(null);
    const keys = contextMenu?.paperKeys;
    if (!keys || keys.length !== 1) return;
    const paper = sortedPapers.find((p) => p.key === keys[0]);
    if (!paper) return;
    const pdfFile = paper.files.find((f) =>
      f.name.toLowerCase().endsWith(".pdf"),
    );
    if (!pdfFile) return;
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.openFile) {
      const config = await fetchConfig();
      const filePath = `${config.localDataDir}/papers/${paper.key}/files/${pdfFile.name}`;
      electronAPI.openFile(filePath);
    }
  };

  const handleContextShowInFolder = async () => {
    setContextMenu(null);
    const keys = contextMenu?.paperKeys;
    if (!keys || keys.length !== 1) return;
    const paper = sortedPapers.find((p) => p.key === keys[0]);
    if (!paper) return;
    const pdfFile = paper.files.find((f) =>
      f.name.toLowerCase().endsWith(".pdf"),
    );
    if (!pdfFile) return;
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.showItemInFolder) {
      const config = await fetchConfig();
      const filePath = `${config.localDataDir}/papers/${paper.key}/files/${pdfFile.name}`;
      electronAPI.showItemInFolder(filePath);
    }
  };

  /* ── Attach files ─────────────────────────────────────────── */

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachTargetKey, setAttachTargetKey] = useState<string | null>(null);
  const [attachFiles, setAttachFiles] = useState<
    { file: File; displayName: string }[]
  >([]);
  const [uploading, setUploading] = useState(false);

  const handleContextOpen = () => {
    setContextMenu(null);
    const keys = contextMenu?.paperKeys;
    if (!keys || keys.length !== 1) return;
    const paper = sortedPapers.find((p) => p.key === keys[0]);
    if (!paper) return;
    onOpen?.(paper);
  };

  const handleContextPreview = () => {
    setContextMenu(null);
    const keys = contextMenu?.paperKeys;
    if (!keys || keys.length !== 1) return;
    const paper = sortedPapers.find((p) => p.key === keys[0]);
    if (!paper) return;
    onPreview?.(paper);
  };

  const handleContextAttachFiles = async () => {
    setContextMenu(null);
    const keys = contextMenu?.paperKeys;
    if (!keys || keys.length !== 1) return;
    const paperKey = keys[0];
    setAttachTargetKey(paperKey);
    const electronAPI = (window as any).electronAPI;
    if (electronAPI?.openFileDialog) {
      // Electron native dialog with directory persistence (shared UI state
      // wins over the localStorage fallback)
      const uiLastDir = await loadUiStateValue("attach-file-dir");
      const lastDir =
        (typeof uiLastDir === "string" && uiLastDir) ||
        localStorage.getItem("attach-file-dir") ||
        undefined;
      const paths = await electronAPI.openFileDialog(lastDir);
      if (!paths || paths.length === 0) {
        setAttachTargetKey(null);
        return;
      }
      // Save the directory for next time
      try {
        localStorage.setItem("attach-file-dir", paths[0].dir);
      } catch {
        /* ignore quota / disabled storage */
      }
      saveUiStateValue("attach-file-dir", paths[0].dir);

      // Convert base64 data to File objects
      const files: File[] = paths.map(
        (p: { name: string; data: string; dir: string }) => {
          const binaryStr = atob(p.data);
          const bytes = new Uint8Array(binaryStr.length);
          for (let i = 0; i < binaryStr.length; i++) {
            bytes[i] = binaryStr.charCodeAt(i);
          }
          return new File([bytes], p.name);
        },
      );
      if (files.length === 0) {
        setAttachTargetKey(null);
        return;
      }
      setAttachFiles(
        files.map((f) => ({
          file: f,
          displayName: f.name.toLowerCase().endsWith(".pdf")
            ? "Full Text"
            : f.name,
        })),
      );
    } else {
      // Browser fallback — trigger hidden input
      setTimeout(() => fileInputRef.current?.click(), 0);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setAttachFiles(
      files.map((f) => ({
        file: f,
        displayName: f.name.toLowerCase().endsWith(".pdf")
          ? "Full Text"
          : f.name,
      })),
    );
    // Reset so onChange fires again if user picks the same files
    e.target.value = "";
  };

  const handleAttachUpload = async () => {
    if (!attachTargetKey || attachFiles.length === 0) return;
    setUploading(true);
    const errors: string[] = [];
    for (const af of attachFiles) {
      try {
        await uploadFile(attachTargetKey, af.file, af.displayName);
      } catch (err: unknown) {
        if (err instanceof UploadConflictError) {
          errors.push(
            `'${af.file.name}' — duplicate of '${err.existing_file}'`,
          );
        } else {
          errors.push(
            `'${af.file.name}' — ${err instanceof Error ? err.message : "Unknown error"}`,
          );
        }
      }
    }
    if (errors.length > 0) {
      alert(`Upload completed with errors:\n${errors.join("\n")}`);
    }
    setAttachFiles([]);
    setAttachTargetKey(null);
    onFilesAttached?.();
    setUploading(false);
  };

  const handleAttachCancel = () => {
    setAttachFiles([]);
    setAttachTargetKey(null);
  };

  // Papers are already sorted by the server
  // Apply client-side local filter (case-insensitive title match)
  const sortedPapers = papers;

  // Keyboard navigation: j/k, ? , Enter/o
  const handleListKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (
        (e.target as HTMLElement)?.closest?.(
          "input, textarea, [contenteditable]",
        )
      )
        return;

      if (e.key === "Escape" && showHelp) {
        setShowHelp(false);
        return;
      }

      if (showHelp) return;

      // Handle * leader key for selection (Gmail-style: *a = select all, *n = none)
      if (pendingStarKeyRef.current) {
        pendingStarKeyRef.current = false;
        if (e.key === "a") {
          e.preventDefault();
          if (onCheckChange) {
            onCheckChange(new Set(sortedPapers.map((p) => p.key)));
          }
          return;
        }
        if (e.key === "n") {
          e.preventDefault();
          if (onCheckChange) {
            onCheckChange(new Set());
          }
          return;
        }
        // Any other key after * cancels the leader sequence
      }

      if (e.key === "*" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        pendingStarKeyRef.current = true;
        return;
      }

      if (e.key === "x" && onCheckChange && checkedKeys && selectedKey) {
        e.preventDefault();
        const next = new Set(checkedKeys);
        if (next.has(selectedKey)) {
          next.delete(selectedKey);
        } else {
          next.add(selectedKey);
        }
        onCheckChange(next);
        return;
      }

      if (
        e.key === "l" &&
        onBatchLabel &&
        checkedKeys &&
        checkedKeys.size > 0
      ) {
        e.preventDefault();
        onBatchLabel();
        return;
      }

      if (
        e.key === "d" &&
        onBatchDownload &&
        checkedKeys &&
        checkedKeys.size > 0
      ) {
        e.preventDefault();
        onBatchDownload();
        return;
      }

      if (e.key === "/") {
        e.preventDefault();
        const searchInput =
          document.querySelector<HTMLInputElement>(".search-bar input");
        searchInput?.focus();
        return;
      }

      if (e.key === "?") {
        e.preventDefault();
        setShowHelp((v) => !v);
        return;
      }

      const navAction = computeListNavAction(e, {
        items: sortedPapers,
        getKey: (p) => p.key,
        focusedKey: selectedKey,
        currentPage: page,
        pageSize,
        total: total ?? 0,
      });

      switch (navAction.type) {
        case "same-page":
          e.preventDefault();
          onSelect(navAction.newKey as string);
          break;
        case "page-up":
          e.preventDefault();
          if (onPageChange) onPageChange(page - 1, "last");
          break;
        case "page-down":
          e.preventDefault();
          if (onPageChange) onPageChange(page + 1, "first");
          break;
        case "open":
          e.preventDefault();
          if (navAction.key) {
            const paper = papers.find((p) => p.key === navAction.key);
            if (paper) onOpenPaper(paper);
          }
          break;
      }
    },
    [
      papers,
      selectedKey,
      onSelect,
      onOpenPaper,
      checkedKeys,
      onCheckChange,
      onBatchLabel,
      onBatchDownload,
      showHelp,
      onPageChange,
      page,
      pageSize,
      total,
    ],
  );

  useEffect(() => {
    document.addEventListener("keydown", handleListKeyDown);
    return () => document.removeEventListener("keydown", handleListKeyDown);
  }, [handleListKeyDown]);

  const allChecked =
    checkedKeys &&
    checkedKeys.size > 0 &&
    sortedPapers.every((p) => checkedKeys.has(p.key));

  if (loading) {
    return (
      <div className="library-table-wrapper" style={style}>
        <div className="paper-list-loading">
          <span className="spinner" /> Loading...
        </div>
      </div>
    );
  }

  if (papers.length === 0) {
    return (
      <div className="library-table-wrapper" style={style}>
        <div className="paper-list-empty">
          {showTrashActions ? "Trash is empty" : "No papers found"}
        </div>
      </div>
    );
  }

  const thClass = (col: SortColumn) =>
    `library-table-th-sortable ${sortColumn === col ? (sortDirection === "asc" ? "sorted-asc" : "sorted-desc") : ""}`;

  return (
    <>
      <div className="library-table-wrapper" style={style} ref={setTableWrapperRef}>
        <table className="library-table">
          <colgroup>
            {columnWidths.map((column) => (
              <col key={column.key} style={{ width: `${column.width}px` }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th className="library-table-th-num">#</th>
              {showCheckbox && (
                <th className="library-table-th-check">
                  <input
                    type="checkbox"
                    className="table-checkbox"
                    checked={allChecked ?? false}
                    tabIndex={-1}
                    onChange={(e) => {
                      handleCheckAll(e.target.checked);
                      (e.target as HTMLElement).blur();
                    }}
                  />
                </th>
              )}
              <th
                className={`library-table-th-star ${thClass("star")}`}
                aria-label="Star"
                onClick={() => handleHeaderClick("star")}
              />
              {COLUMNS.filter((col) => {
                const key = COLUMN_KEY_BY_SORT[col.key];
                return key ? showColumn(key) : false;
              }).map((col) => (
                <th
                  key={col.key}
                  className={`library-table-th-sortable ${sortColumn === col.key ? (sortDirection === "asc" ? "sorted-asc" : "sorted-desc") : ""}`}
                  onClick={() => handleHeaderClick(col.key)}
                >
                  {col.label}
                </th>
              ))}
              {showDeleted && showColumn("deleted") && (
                <th
                  className={`library-table-th-sortable ${thClass("deleted_at")}`}
                  onClick={() => handleHeaderClick("deleted_at")}
                >
                  Deleted
                </th>
              )}
              <th
                className={`library-table-th-pdf ${thClass("pdf")}`}
                aria-label="PDF"
                onClick={() => handleHeaderClick("pdf")}
              >
                PDF
              </th>
              <th
                className={`library-table-th-notes ${thClass("notes")}`}
                aria-label="Notes"
                onClick={() => handleHeaderClick("notes")}
              >
                Notes
              </th>
              {showActions && <th aria-label="Actions" />}
            </tr>
          </thead>
          <tbody>
            {sortedPapers.map((paper, index) => {
              const isStarred = !!paper.star;
              const starDef = paper.star ? getStarDef(paper.star) : null;
              const hasPdf = hasPdfFile(paper);
              const paperHasNotes = hasNotes(paper);
              const rowAccent = paperRowAccentClass(paper.labels, labelTextColors);

              return (
                <tr
                  key={paper.key}
                  data-key={paper.key}
                  className={`library-table-row ${selectedKey === paper.key ? "selected" : ""} ${checkedKeys?.has(paper.key) ? "checked" : ""} ${rowAccent}`}
                  draggable
                  onDragStart={(e) => {
                    const keysToDrag =
                      checkedKeys && checkedKeys.size > 0
                        ? Array.from(checkedKeys)
                        : [paper.key];
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData(
                      "text/plain",
                      JSON.stringify(keysToDrag),
                    );
                  }}
                  onContextMenu={(e) => handleContextMenu(e, paper)}
                  onClick={(e) => {
                    if (e.shiftKey) {
                      e.preventDefault();
                      if (onCheckChange && selectedKey) {
                        const currIdx = sortedPapers.findIndex(
                          (p) => p.key === paper.key,
                        );
                        const prevIdx = sortedPapers.findIndex(
                          (p) => p.key === selectedKey,
                        );
                        if (currIdx !== -1 && prevIdx !== -1) {
                          const start = Math.min(currIdx, prevIdx);
                          const end = Math.max(currIdx, prevIdx);
                          const range = sortedPapers
                            .slice(start, end + 1)
                            .map((p) => p.key);
                          onCheckChange(new Set(range));
                        }
                      }
                    } else if (e.ctrlKey || e.metaKey) {
                      e.preventDefault();
                      if (onCheckChange) {
                        const next = new Set(checkedKeys ?? []);
                        if (next.has(paper.key)) {
                          next.delete(paper.key);
                        } else {
                          next.add(paper.key);
                        }
                        onCheckChange(next);
                      }
                    } else {
                      // Plain left click
                      if (
                        selectedKey === paper.key &&
                        checkedKeys?.has(paper.key)
                      ) {
                        // Already focused and checked — deselect
                        onSelect("");
                        if (onCheckChange) {
                          onCheckChange(new Set());
                        }
                        return;
                      }
                      onSelect(paper.key);
                      if (onCheckChange) {
                        onCheckChange(new Set([paper.key]));
                      }
                    }
                  }}
                  onDoubleClick={() => {
                    // The second click of a double-click hits the "already
                    // focused and checked → deselect" branch above and clears
                    // the selection. Restore it here so the row stays focused
                    // when the user returns to the list from the paper tab.
                    onSelect(paper.key);
                    if (onCheckChange) {
                      onCheckChange(new Set([paper.key]));
                    }
                    onOpenPaper(paper);
                  }}
                >
                  {/* Number column */}
                  <td className="library-table-td-num library-table-td-numeric">
                    {(page ?? 0) * (pageSize ?? 50) + index + 1}
                  </td>
                  {/* Checkbox column */}
                  {showCheckbox && (
                    <td className="library-table-td-check">
                      <input
                        type="checkbox"
                        className="table-checkbox"
                        checked={checkedKeys?.has(paper.key) ?? false}
                        tabIndex={-1}
                        onChange={(e) => {
                          e.stopPropagation();
                          handleCheck(paper.key, e.target.checked);
                          (e.target as HTMLElement).blur();
                        }}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </td>
                  )}
                  {/* Star column */}
                  <td className="library-table-td-star">
                    <button
                      className={`star-btn ${isStarred ? "starred" : ""}`}
                      tabIndex={-1}
                      style={starDef ? { color: starDef.color } : undefined}
                      title={
                        isStarred
                          ? starDef
                            ? `${starDef.label} (click to unstar, quick double-click to change)`
                            : "Unstar"
                          : "Star"
                      }
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          const now = Date.now();
                          let newStar: string | null;
                          if (!paper.star) {
                            await setStar(paper.key, "yellow");
                            newStar = "yellow";
                          } else {
                            const lastClick =
                              lastStarClickRef.current[paper.key] || 0;
                            if (now - lastClick < STAR_CYCLE_WINDOW) {
                              const next = nextStarColor(paper.star);
                              await setStar(paper.key, next);
                              newStar = next;
                            } else {
                              await removeStar(paper.key);
                              newStar = null;
                            }
                          }
                          lastStarClickRef.current[paper.key] = now;
                          onStarToggle?.(paper.key, newStar);
                        } catch {}
                      }}
                    >
                      {starChar(paper.star)}
                    </button>
                  </td>

                  {/* Data columns */}
                  <td className="library-table-td-title">
                    <div className="lib-title-line">
                    <span className="lib-title-row">
                      {openTabKeys?.has(paper.key) && (
                        <span className="lib-tab-open-badge" title="Tab open">
                          <svg
                            className="lib-tab-open-icon"
                            xmlns="http://www.w3.org/2000/svg"
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-label="Tab open"
                          >
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                            <polyline points="14 2 14 8 20 8" />
                          </svg>
                        </span>
                      )}
                      <span className="library-table-title-text">
                        {paper.title || paper.key}
                      </span>
                    </span>
                    {(() => {
                      const isTranslating = translatingIds.has(paper.key);
                      const isPending = pendingTranslateIds.has(paper.key);
                      const isBatchActive =
                        batchActiveKeys?.has(paper.key) ?? false;
                      const isBatchPending =
                        batchPendingKeys?.has(paper.key) ?? false;
                      const transError = translatingError[paper.key];
                      const effectiveTranslated =
                        localTranslatedTitles[paper.key] ||
                        paper.translated_title ||
                        "";
                      return (
                        <>
                          {/* Waiting */}
                          {(isPending || isBatchPending) &&
                            !isTranslating &&
                            !isBatchActive && (
                              <div className="inbox-translate-status">
                                <span className="inbox-translate-label inbox-translate-waiting">
                                  Waiting...
                                </span>
                              </div>
                            )}
                          {/* Translating (from inline or batch active) */}
                          {(isTranslating || isBatchActive) && (
                            <div className="inbox-translate-status">
                              <span className="inbox-translate-spinner" />
                              <span className="inbox-translate-label">
                                Translating...
                              </span>
                            </div>
                          )}
                          {/* Error */}
                          {transError && !isTranslating && (
                            <div className="inbox-translate-status inbox-translate-error">
                              <span className="inbox-translate-label">
                                {transError}
                              </span>
                              <button
                                className="inbox-translate-retry-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleTranslateTitle(paper);
                                }}
                              >
                                Retry
                              </button>
                              <button
                                className="inbox-translate-dismiss-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDismissTranslateError(paper.key);
                                }}
                              >
                                &times;
                              </button>
                            </div>
                          )}
                          {/* Result */}
                          {effectiveTranslated && !isTranslating && (
                            <span className="lib-translated-row">
                              <span className="lib-translated-text">
                                <span className="library-table-title-translated">
                                  {effectiveTranslated}
                                </span>
                              </span>
                            </span>
                          )}
                        </>
                      );
                    })()}
                    {/* Labels row inside title cell */}
                    {paper.labels &&
                      paper.labels.filter(
                        (l) =>
                          l !== "starred" && !activeLabelFilter?.includes(l),
                      ).length > 0 && (
                        <span className="lib-labels-row">
                          {paper.labels
                            .filter(
                              (lbl) =>
                                lbl !== "starred" &&
                                !activeLabelFilter?.includes(lbl),
                            )
                            .map((lbl) => (
                              <span
                                key={lbl}
                                className={`item-label-badge ${labelColorClass(lbl, labelColors?.[lbl])}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onLabelClick?.(lbl, e);
                                }}
                                title={`Filter by label: ${lbl}`}
                                style={{ cursor: "pointer" }}
                              >
                                {lbl}
                              </span>
                            ))}
                        </span>
                      )}
                    </div>
                  </td>
                  {showColumn("author") && (
                    <td className="library-table-td">
                      {paperAuthors(paper).length
                        ? truncateText(
                            formatAuthorDisplay(paperAuthors(paper)),
                            50,
                          )
                        : ""}
                    </td>
                  )}
                  {showColumn("year") && (
                    <td className="library-table-td library-table-td-numeric">
                      {paper.year || ""}
                    </td>
                  )}

                  {showColumn("journal") && (
                    <td className="library-table-td">
                      {truncateText(paperVenue(paper), 40)}
                    </td>
                  )}
                  {showColumn("added") && (
                    <td className="library-table-td library-table-td-numeric">
                      {paper.added_at ? formatDate(paper.added_at) : ""}
                    </td>
                  )}

                  {showDeleted && showColumn("deleted") && (
                    <td className="library-table-td library-table-td-numeric">
                      {paper.deleted_at ? formatDate(paper.deleted_at) : ""}
                    </td>
                  )}

                  {/* PDF column */}
                  <td className="library-table-td-pdf">
                    {hasPdf && (
                      <span
                        className="item-file-icon has-pdf"
                        title="Open full text"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenPaper(paper, "fulltext");
                        }}
                      >
                        PDF
                      </span>
                    )}
                  </td>

                  {/* Notes column */}
                  <td className="library-table-td-notes">
                    {paperHasNotes && (
                      <span
                        className="item-notes-indicator"
                        title="Open notes"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenPaper(paper, "notes");
                        }}
                      >
                        Notes
                      </span>
                    )}
                  </td>

                  {/* Trash actions */}
                  {showActions && (
                    <td
                      className="library-table-td-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onRestore && (
                        <button
                          className="btn btn-small item-action-btn"
                          tabIndex={-1}
                          onClick={() => onRestore(paper.key, paper.trash_key)}
                          title="Restore from trash"
                        >
                          Restore
                        </button>
                      )}
                      {onDeleteForever && (
                        <button
                          className="btn btn-small item-action-btn item-action-btn--danger"
                          tabIndex={-1}
                          onClick={() => onDeleteForever(paper.key)}
                          title="Delete permanently"
                        >
                          Delete
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {showHelp && (
        <div className="dialog-overlay" onClick={() => setShowHelp(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialog-header">
              <h2>Keyboard shortcuts</h2>
              <button
                className="dialog-close"
                onClick={() => setShowHelp(false)}
              >
                &times;
              </button>
            </div>
            <div className="dialog-body">
              <table className="shortcuts-table">
                <tbody>
                  <tr>
                    <td>
                      <kbd>j</kbd> or <kbd>&darr;</kbd>
                    </td>
                    <td>Move selection down</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>k</kbd> or <kbd>&uarr;</kbd>
                    </td>
                    <td>Move selection up</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>Enter</kbd> or <kbd>o</kbd>
                    </td>
                    <td>Open selected paper</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>/</kbd>
                    </td>
                    <td>Focus search box</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>?</kbd>
                    </td>
                    <td>Toggle this help</td>
                  </tr>
                  <tr className="shortcuts-section-row">
                    <td colSpan={2} className="shortcuts-section">
                      Multi-select
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>Shift</kbd>+click
                    </td>
                    <td>Select range from previous selection</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>Ctrl</kbd>+click
                    </td>
                    <td>Toggle individual item selection</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>x</kbd>
                    </td>
                    <td>Toggle current item checked state</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>d</kbd>
                    </td>
                    <td>Fetch full text for selected papers</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>l</kbd>
                    </td>
                    <td>Open batch label dialog</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>Ctrl</kbd>+<kbd>w</kbd>
                    </td>
                    <td>Close active tab</td>
                  </tr>
                  <tr className="shortcuts-section-row">
                    <td colSpan={2} className="shortcuts-section">
                      Selection
                    </td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>*</kbd> then <kbd>a</kbd>
                    </td>
                    <td>Select all</td>
                  </tr>
                  <tr>
                    <td>
                      <kbd>*</kbd> then <kbd>n</kbd>
                    </td>
                    <td>Deselect all</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Hidden file input for attach files */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={handleFileInputChange}
      />

      {/* Attach files naming dialog */}
      {attachFiles.length > 0 && attachTargetKey && (
        <div className="dialog-overlay" onClick={handleAttachCancel}>
          <div
            className="dialog attach-files-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dialog-header">
              <h2>Attach files</h2>
              <button className="dialog-close" onClick={handleAttachCancel}>
                &times;
              </button>
            </div>
            <div className="dialog-body">
              <div className="attach-files-list">
                {attachFiles.map((af, i) => (
                  <div key={i} className="attach-files-row">
                    <span className="attach-files-filename">
                      {af.file.name}
                    </span>
                    <input
                      type="text"
                      className="attach-files-input"
                      value={af.displayName}
                      placeholder="Display name"
                      onChange={(e) => {
                        setAttachFiles((prev) => {
                          const next = [...prev];
                          next[i] = { ...next[i], displayName: e.target.value };
                          return next;
                        });
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
            <div className="dialog-actions">
              <button
                className="btn btn-small btn-cancel"
                onClick={handleAttachCancel}
              >
                Cancel
              </button>
              <button
                className="btn btn-small btn-primary"
                disabled={uploading}
                onClick={handleAttachUpload}
              >
                {uploading ? "Uploading..." : "Upload"}
              </button>
            </div>
          </div>
        </div>
      )}

      {contextMenu && (
        <PaperListContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          paperKeys={contextMenu.paperKeys}
          papers={sortedPapers}
          onStar={handleContextStar}
          onDownload={handleContextDownload}
          onTranslate={onBatchTranslate ? handleContextTranslate : undefined}
          onMoveToTrash={onBatchTrash ? handleContextTrash : undefined}
          onDeleteForever={
            onBatchDeleteForever ? handleContextDeleteForever : undefined
          }
          onOpenUrl={handleContextOpenUrl}
          onOpenPdf={handleContextOpenPdf}
          onShowInFolder={handleContextShowInFolder}
          onOpen={handleContextOpen}
          onPreview={handleContextPreview}
          onAttachFiles={handleContextAttachFiles}
          onCopyId={handleContextCopyId}
          onOpenSciHub={handleContextOpenUrl}
        />
      )}
    </>
  );
}
