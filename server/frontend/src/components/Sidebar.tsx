import type { CSSProperties } from "react";
import type { Stats } from "../types";

interface Props {
  stats: Stats | null;
  filterYear: string | null;
  filterType: string | null;
  onFilterYear: (year: string | null) => void;
  onFilterType: (type: string | null) => void;
  style?: CSSProperties;
}

export default function Sidebar({
  stats,
  filterYear,
  filterType,
  onFilterYear,
  onFilterType,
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
          className={`sidebar-item ${!filterYear && !filterType ? "active" : ""}`}
          onClick={() => {
            onFilterYear(null);
            onFilterType(null);
          }}
        >
          <span>All Papers</span>
          {stats && <span className="count">{stats.total}</span>}
        </button>
      </div>

      {/* By Year */}
      {years.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-title">Year</div>
          {years.map(([year, count]) => (
            <button
              key={year}
              className={`sidebar-item ${filterYear === year ? "active" : ""}`}
              onClick={() => onFilterYear(filterYear === year ? null : year)}
            >
              <span>{year}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* By Type */}
      {types.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-title">Type</div>
          {types.map(([type, count]) => (
            <button
              key={type}
              className={`sidebar-item ${filterType === type ? "active" : ""}`}
              onClick={() => onFilterType(filterType === type ? null : type)}
            >
              <span>{type}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
