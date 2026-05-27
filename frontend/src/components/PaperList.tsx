import { useState, useMemo, useRef } from "react";
import type { CSSProperties } from "react";
import type { Paper } from "../types";
import { labelColorClass } from "../labelColors";
import { setStar, removeStar } from "../api";
import { getStarDef, nextStarColor, starChar } from "../starColors";

type SortColumn =
  | "title"
  | "author"
  | "year"
  | "entry_type"
  | "journal"
  | "added_at";

interface SortConfig {
  column: SortColumn;
  direction: "asc" | "desc";
}

interface Props {
  papers: Paper[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onOpenPaper: (paper: Paper) => void;
  onRestore?: (key: string) => void;
  onDeleteForever?: (key: string) => void;
  onEmptyTrash?: () => void;
  onStarToggle?: (key: string, star: string | null) => void;
  loading: boolean;
  style?: CSSProperties;
  showTrashActions?: boolean;
}

/** Rapid-click window for cycling star colors (ms). */
const STAR_CYCLE_WINDOW = 1000;

const COLUMNS: { key: SortColumn; label: string; sortable: boolean }[] = [
  { key: "title", label: "Title", sortable: true },
  { key: "author", label: "Authors", sortable: true },
  { key: "year", label: "Year", sortable: true },
  { key: "entry_type", label: "Type", sortable: true },
  { key: "journal", label: "Journal", sortable: true },
  { key: "added_at", label: "Added", sortable: true },
];

function sortPapers(
  papers: Paper[],
  column: SortColumn,
  direction: "asc" | "desc",
): Paper[] {
  return [...papers].sort((a, b) => {
    const getVal = (p: Paper): string => {
      switch (column) {
        case "title":
          return p.title || "";
        case "author":
          return p.author || "";
        case "year":
          return p.year || "";
        case "entry_type":
          return p.entry_type;
        case "journal":
          return p.journal || "";
        case "added_at":
          return p.added_at || "";
      }
    };
    const aVal = getVal(a);
    const bVal = getVal(b);
    const cmp = aVal.localeCompare(bVal);
    return direction === "asc" ? cmp : -cmp;
  });
}

export default function PaperList({
  papers,
  selectedKey,
  onSelect,
  onOpenPaper,
  onRestore,
  onDeleteForever,
  onEmptyTrash,
  onStarToggle,
  loading,
  style,
  showTrashActions,
}: Props) {
  const [sortConfig, setSortConfig] = useState<SortConfig>({
    column: "added_at",
    direction: "desc",
  });
  const lastStarClickRef = useRef<Record<string, number>>({});

  const handleHeaderClick = (column: SortColumn) => {
    setSortConfig((prev) => {
      if (prev.column === column) {
        return {
          column,
          direction: prev.direction === "asc" ? "desc" : "asc",
        };
      }
      return { column, direction: "asc" };
    });
  };

  const sortedPapers = useMemo(
    () => sortPapers(papers, sortConfig.column, sortConfig.direction),
    [papers, sortConfig],
  );

  if (loading) {
    return (
      <div className="library-table-wrapper" style={style}>
        <div className="paper-list-loading">Loading...</div>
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

  return (
    <div className="library-table-wrapper" style={style}>
      <div className="library-table-header">
        <span>
          {papers.length} paper{papers.length !== 1 ? "s" : ""}
        </span>
        {onEmptyTrash && (
          <button
            className="btn btn-small trash-empty-btn"
            onClick={onEmptyTrash}
            title="Empty trash"
          >
            Empty trash
          </button>
        )}
      </div>
      <table className="library-table">
        <thead>
          <tr>
            <th className="library-table-th-star" aria-label="Star" />
            {COLUMNS.map((col) => (
              <th
                key={col.key}
                className={
                  col.sortable
                    ? `library-table-th-sortable ${sortConfig.column === col.key ? (sortConfig.direction === "asc" ? "sorted-asc" : "sorted-desc") : ""}`
                    : ""
                }
                onClick={() => col.sortable && handleHeaderClick(col.key)}
              >
                {col.label}
              </th>
            ))}
            <th className="library-table-th-labels" aria-label="Labels" />
            {showTrashActions && <th aria-label="Actions" />}
          </tr>
        </thead>
        <tbody>
          {sortedPapers.map((paper) => {
            const isStarred = !!paper.star;
            const starDef = paper.star ? getStarDef(paper.star) : null;
            const hasPdf = paper.attachments.some(
              (a) => a.is_body || a.name.toLowerCase().endsWith(".pdf"),
            );

            return (
              <tr
                key={paper.key}
                className={`library-table-row ${selectedKey === paper.key ? "selected" : ""}`}
                onClick={() => onSelect(paper.key)}
                onDoubleClick={() => onOpenPaper(paper)}
              >
                {/* Star column */}
                <td className="library-table-td-star">
                  <button
                    className={`star-btn ${isStarred ? "starred" : ""}`}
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
                  {hasPdf && (
                    <span
                      className="item-attachment-icon has-pdf"
                      title="Has full text"
                    >
                      PDF
                    </span>
                  )}
                  <span className="library-table-title-text">
                    {paper.title || paper.key}
                  </span>
                </td>
                <td className="library-table-td">
                  {paper.author ? truncateText(paper.author, 50) : ""}
                </td>
                <td className="library-table-td library-table-td-numeric">
                  {paper.year || ""}
                </td>
                <td className="library-table-td">
                  <span className="item-type-badge">{paper.entry_type}</span>
                </td>
                <td className="library-table-td">
                  {paper.journal ? truncateText(paper.journal, 40) : ""}
                </td>
                <td className="library-table-td library-table-td-numeric">
                  {paper.added_at ? formatDate(paper.added_at) : ""}
                </td>

                {/* Labels */}
                <td className="library-table-td-labels">
                  {paper.labels
                    .filter((lbl) => lbl !== "starred")
                    .slice(0, 3)
                    .map((lbl) => (
                      <span
                        key={lbl}
                        className={`item-label-badge ${labelColorClass(lbl)}`}
                      >
                        {truncateText(lbl, 12)}
                      </span>
                    ))}
                </td>

                {/* Trash actions */}
                {(onRestore || onDeleteForever) && (
                  <td
                    className="library-table-td-actions"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {onRestore && (
                      <button
                        className="btn btn-small item-action-btn"
                        onClick={() => onRestore(paper.key)}
                        title="Restore from trash"
                      >
                        Restore
                      </button>
                    )}
                    {onDeleteForever && (
                      <button
                        className="btn btn-small item-action-btn item-action-btn--danger"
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
  );
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + "...";
}

function formatDate(iso: string): string {
  try {
    const d = new Date(iso);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays === 0) return "Today";
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays}d ago`;
    if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`;
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  } catch {
    return iso;
  }
}
