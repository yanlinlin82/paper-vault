import type { CSSProperties } from "react";
import type { Paper } from "../types";

interface Props {
  papers: Paper[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  loading: boolean;
  style?: CSSProperties;
}

export default function PaperList({
  papers,
  selectedKey,
  onSelect,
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
        <div className="paper-list-empty">No papers found</div>
      </div>
    );
  }

  return (
    <div className="paper-list" style={style}>
      <div className="paper-list-header">
        <span>
          {papers.length} paper{papers.length !== 1 ? "s" : ""}
        </span>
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
        </div>
      ))}
    </div>
  );
}

function truncateAuthors(author: string, maxLen: number): string {
  if (author.length <= maxLen) return author;
  return author.slice(0, maxLen) + "...";
}
