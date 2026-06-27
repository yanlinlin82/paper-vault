interface Props {
  label: string;
  onRemove: () => void;
}

export default function FilterChip({ label, onRemove }: Props) {
  return (
    <span className="filter-chip">
      <span>{label}</span>
      <button
        className="filter-chip-remove"
        onClick={onRemove}
        title={`Remove filter: ${label}`}
      >
        &times;
      </button>
    </span>
  );
}
