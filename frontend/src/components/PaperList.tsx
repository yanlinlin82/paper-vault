import type { CSSProperties } from "react";
import type { Paper } from "../types";
import { labelColorClass } from "../labelColors";

interface Props {
  papers: Paper[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onTrash?: (key: string) => void;
  onRestore?: (key: string) => void;
  onDeleteForever?: (key: string) => void;
  onEmptyTrash?: () => void;
  loading: boolean;
  style?: CSSProperties;
}

export default function PaperList({
  papers,
  selectedKey,
  onSelect,
  onTrash,
  onRestore,
  onDeleteForever,
  onEmptyTrash,
  loading,
  style,
}: Props) {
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
      {papers.map((paper) => (
        <div
          key={paper.key}
          className={`paper-list-item ${selectedKey === paper.key ? "selected" : ""}`}
          onClick={() => onSelect(paper.key)}
        >
          <div className="item-title">{paper.title || paper.key}</div>
          <div className="item-meta">
            {paper.year && <span className="item-year">{paper.year}</span>}
            {paper.author && <span>{truncateAuthors(paper.author, 40)}</span>}
            <span className="item-type">{paper.entry_type}</span>
          </div>
          {paper.labels.length > 0 && (
            <div className="item-labels">
              {paper.labels.map((lbl) => (
                <span
                  key={lbl}
                  className={`item-label-badge ${labelColorClass(lbl)}`}
                >
                  {lbl}
                </span>
              ))}
            </div>
          )}
          {(onTrash || onRestore || onDeleteForever) && (
            <div className="item-actions" onClick={(e) => e.stopPropagation()}>
              {onTrash && (
                <button
                  className="btn btn-small item-action-btn"
                  onClick={() => onTrash(paper.key)}
                  title="Move to trash"
                >
                  Trash
                </button>
              )}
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
      ))}
    </div>
  );
}

function truncateAuthors(author: string, maxLen: number): string {
  if (author.length <= maxLen) return author;
  return author.slice(0, maxLen) + "...";
}
