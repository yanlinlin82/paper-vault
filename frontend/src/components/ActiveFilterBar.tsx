import FilterChip from "./FilterChip";

interface Props {
  filterLabel: string[];
  filterYear: string | null;
  filterType: string | null;
  filterPreset: string | null;
  dateFrom: string | null;
  dateTo: string | null;
  query: string;
  onClearLabel: (label: string) => void;
  onClearYear: () => void;
  onClearType: () => void;
  onClearPreset: () => void;
  onClearDateRange: () => void;
  onClearQuery: () => void;
  onClearAll: () => void;
}

export default function ActiveFilterBar({
  filterLabel,
  filterYear,
  filterType,
  filterPreset,
  dateFrom,
  dateTo,
  query,
  onClearLabel,
  onClearYear,
  onClearType,
  onClearPreset,
  onClearDateRange,
  onClearQuery,
  onClearAll,
}: Props) {
  const hasFilters =
    filterLabel.length > 0 ||
    Boolean(filterYear) ||
    Boolean(filterType) ||
    Boolean(filterPreset) ||
    Boolean(dateFrom || dateTo) ||
    query.length > 0;

  if (!hasFilters) return null;

  return (
    <div className="library-active-filters">
      {filterLabel.map((label) => (
        <FilterChip
          key={label}
          label={`Label: ${label}`}
          onRemove={() => onClearLabel(label)}
        />
      ))}
      {filterYear && (
        <FilterChip
          label={`Year: ${filterYear}`}
          onRemove={onClearYear}
        />
      )}
      {filterType && (
        <FilterChip
          label={`Type: ${filterType}`}
          onRemove={onClearType}
        />
      )}
      {filterPreset && (
        <FilterChip
          label={`Preset: ${filterPreset}`}
          onRemove={onClearPreset}
        />
      )}
      {(dateFrom || dateTo) && (
        <FilterChip
          label={`Date: ${dateFrom ?? ""} ~ ${dateTo ?? ""}`}
          onRemove={onClearDateRange}
        />
      )}
      {query.length > 0 && (
        <FilterChip
          label={`Search: ${query}`}
          onRemove={onClearQuery}
        />
      )}
      <button
        className="btn btn-small library-clear-all"
        onClick={onClearAll}
      >
        Clear all
      </button>
    </div>
  );
}
