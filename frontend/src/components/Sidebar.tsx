import type { CSSProperties } from "react";
import type { Stats } from "../types";

interface Props {
  stats: Stats | null;
  view: "library" | "trash";
  trashCount: number;
  filterYear: string | null;
  filterType: string | null;
  onFilterYear: (year: string | null) => void;
  onFilterType: (type: string | null) => void;
  onViewChange: (view: "library" | "trash") => void;
  style?: CSSProperties;
}

export default function Sidebar({
  stats,
  view,
  trashCount,
  filterYear,
  filterType,
  onFilterYear,
  onFilterType,
  onViewChange,
  style,
}: Props) {
  const years = stats
    ? Object.entries(stats.by_year).sort(([a], [b]) => Number(b) - Number(a))
    : [];
  const types = stats
    ? Object.entries(stats.by_type).sort(([, a], [, b]) => b - a)
    : [];

  return (
    <aside className="sidebar" style={style}>
      {/* My Library */}
      <div className="sidebar-section">
        <div className="sidebar-section-title">Library</div>
        <button
          className={`sidebar-item ${view === "library" && !filterYear && !filterType ? "active" : ""}`}
          onClick={() => {
            onViewChange("library");
            onFilterYear(null);
            onFilterType(null);
          }}
        >
          <span>All Papers</span>
          {stats && <span className="count">{stats.total}</span>}
        </button>
      </div>

      {/* By Year */}
      {view === "library" && years.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-title">Year</div>
          {years.map(([year, count]) => (
            <button
              key={year}
              className={`sidebar-item ${filterYear === year ? "active" : ""}`}
              onClick={() => {
                onViewChange("library");
                onFilterYear(filterYear === year ? null : year);
              }}
            >
              <span>{year}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* By Type */}
      {view === "library" && types.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-title">Type</div>
          {types.map(([type, count]) => (
            <button
              key={type}
              className={`sidebar-item ${filterType === type ? "active" : ""}`}
              onClick={() => {
                onViewChange("library");
                onFilterType(filterType === type ? null : type);
              }}
            >
              <span>{type}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Divider */}
      <div className="sidebar-divider" />

      {/* Trash */}
      <div className="sidebar-section">
        <div className="sidebar-section-title">Trash</div>
        <button
          className={`sidebar-item ${view === "trash" ? "active" : ""}`}
          onClick={() => onViewChange("trash")}
        >
          <span>Trash</span>
          {trashCount > 0 && <span className="count">{trashCount}</span>}
        </button>
      </div>
    </aside>
  );
}
