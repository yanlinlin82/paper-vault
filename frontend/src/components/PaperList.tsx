import { useRef } from "react";
import type { CSSProperties } from "react";
import type { Paper } from "../types";
import { labelColorClass } from "../labelColors";
import { setStar, removeStar } from "../api";
import { getStarDef, nextStarColor, starChar } from "../starColors";

interface Props {
  papers: Paper[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onRestore?: (key: string) => void;
  onDeleteForever?: (key: string) => void;
  onEmptyTrash?: () => void;
  onStarToggle?: (key: string, star: string | null) => void;
  loading: boolean;
  style?: CSSProperties;
}

/** Rapid-click window for cycling star colors (ms). */
const STAR_CYCLE_WINDOW = 1000;

export default function PaperList({
  papers,
  selectedKey,
  onSelect,
  onRestore,
  onDeleteForever,
  onEmptyTrash,
  onStarToggle,
  loading,
  style,
}: Props) {
  const lastStarClickRef = useRef<Record<string, number>>({});

  if (loading) {
    return (
      <div className="paper-list" style={style}>
        <div className="paper-list-loading">Loading...</div>
      </div>
    );
  }

  if (papers.length === 0) {
    return (
      <div className="paper-list" style={style}>
        <div className="paper-list-empty">
          {onEmptyTrash ? "Trash is empty" : "No papers found"}
        </div>
      </div>
    );
  }

  return (
    <div className="paper-list" style={style}>
      <div className="paper-list-header">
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
      {papers.map((paper) => {
        const isStarred = !!paper.star;
        const starDef = paper.star ? getStarDef(paper.star) : null;
        const hasBodyPdf = paper.attachments.some(
          (a) => a.is_body || a.name.toLowerCase().endsWith(".pdf"),
        );
        const hasOtherAttachments = paper.attachments.length > 0 && !hasBodyPdf;
        let attachmentIcon = null;
        if (hasBodyPdf) {
          attachmentIcon = (
            <span
              className="item-attachment-icon has-pdf"
              title="Has full text"
            >
              PDF
            </span>
          );
        } else if (hasOtherAttachments) {
          attachmentIcon = (
            <span className="item-attachment-icon" title="Has attachments">
              ATT
            </span>
          );
        }
        return (
          <div
            key={paper.key}
            className={`paper-list-item ${selectedKey === paper.key ? "selected" : ""}`}
            onClick={() => onSelect(paper.key)}
          >
            <div className="item-title-row">
              {attachmentIcon}
              <div className="item-title">{paper.title || paper.key}</div>
              {!onRestore && !onDeleteForever && (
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
                        // Not starred → star it yellow
                        await setStar(paper.key, "yellow");
                        newStar = "yellow";
                      } else {
                        const lastClick =
                          lastStarClickRef.current[paper.key] || 0;
                        if (now - lastClick < STAR_CYCLE_WINDOW) {
                          // Rapid follow-up click → cycle to next color
                          const next = nextStarColor(paper.star);
                          await setStar(paper.key, next);
                          newStar = next;
                        } else {
                          // Normal click → unstar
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
              )}
            </div>
            <div className="item-meta">
              {paper.year && <span className="item-year">{paper.year}</span>}
              {paper.author && <span>{truncateAuthors(paper.author, 40)}</span>}
              <span className="item-type-badge">{paper.entry_type}</span>
              {paper.added_at && (
                <span className="item-added-at">
                  {formatDate(paper.added_at)}
                </span>
              )}
            </div>
            {paper.labels.length > 0 && (
              <div className="item-labels">
                {paper.labels
                  .filter((lbl) => lbl !== "starred")
                  .map((lbl) => (
                    <span
                      key={lbl}
                      className={`item-label-badge ${labelColorClass(lbl)}`}
                    >
                      {lbl}
                    </span>
                  ))}
              </div>
            )}
            {(onRestore || onDeleteForever) && (
              <div
                className="item-actions"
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
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function truncateAuthors(author: string, maxLen: number): string {
  if (author.length <= maxLen) return author;
  return author.slice(0, maxLen) + "...";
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
