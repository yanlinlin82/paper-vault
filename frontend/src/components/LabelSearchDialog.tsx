import { useEffect, useRef, useState } from "react";
import { fetchLabels } from "../api";
import type { LabelInfo } from "../types";

interface Props {
  onSelect: (label: string) => void;
  onClose: () => void;
}

export default function LabelSearchDialog({ onSelect, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [labels, setLabels] = useState<LabelInfo[]>([]);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetchLabels()
      .then((data) => setLabels(data))
      .catch(() => {});
    inputRef.current?.focus();
  }, []);

  // Auto-scroll the highlighted item into view
  useEffect(() => {
    const el = listRef.current?.children[highlightIdx] as
      | HTMLElement
      | undefined;
    el?.scrollIntoView({ block: "nearest" });
  }, [highlightIdx]);

  const filtered = labels.filter((l) =>
    l.name.toLowerCase().includes(query.toLowerCase()),
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && filtered[highlightIdx]) {
      e.preventDefault();
      onSelect(filtered[highlightIdx].name);
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  return (
    <div className="fetch-dialog-overlay" onClick={onClose}>
      <div
        className="fetch-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ width: "400px", height: "auto", maxHeight: "60vh" }}
      >
        <div className="fetch-dialog-header">
          <h2>Jump to Label</h2>
          <button className="fetch-dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="fetch-dialog-body" style={{ gap: "0.5rem" }}>
          <input
            ref={inputRef}
            type="text"
            className="form-input"
            placeholder="Type to filter labels..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightIdx(0);
            }}
            onKeyDown={handleKeyDown}
            style={{ width: "100%", boxSizing: "border-box" }}
          />
          <div
            ref={listRef}
            style={{ flex: 1, overflowY: "auto", minHeight: 0 }}
          >
            {filtered.map((label, i) => (
              <div
                key={label.name}
                style={{
                  background:
                    i === highlightIdx ? "var(--bg-selected)" : "transparent",
                  cursor: "pointer",
                  borderRadius: "4px",
                  display: "flex",
                  alignItems: "center",
                  gap: "0.4rem",
                  padding: "0.25rem 0.5rem",
                  fontSize: "0.8rem",
                }}
                onClick={() => onSelect(label.name)}
                onMouseEnter={() => setHighlightIdx(i)}
              >
                <span>{label.name}</span>
                {label.count != null && (
                  <span
                    style={{
                      marginLeft: "auto",
                      fontSize: "0.75rem",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {label.count}
                  </span>
                )}
              </div>
            ))}
            {filtered.length === 0 && (
              <div
                style={{
                  padding: "1rem",
                  textAlign: "center",
                  color: "var(--text-secondary)",
                  fontSize: "0.85rem",
                }}
              >
                {query ? "No matching labels" : "No labels found"}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
