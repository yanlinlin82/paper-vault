interface Props {
  onExpandAll: () => void;
  onCollapseAll: () => void;
  onManageLabels?: () => void;
  onCreateLabel?: () => void;
}

const svgProps = {
  xmlns: "http://www.w3.org/2000/svg",
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": "true" as const,
  focusable: "false" as const,
};

export default function LabelsHeaderActions({
  onExpandAll,
  onCollapseAll,
  onManageLabels,
  onCreateLabel,
}: Props) {
  return (
    <div className="labels-header-actions">
      <button
        type="button"
        className="btn-icon"
        title="Expand all"
        aria-label="Expand all"
        onClick={(e) => {
          e.stopPropagation();
          onExpandAll();
        }}
      >
        <svg {...svgProps}>
          <polyline points="15 3 21 3 21 9" />
          <polyline points="9 21 3 21 3 15" />
          <line x1="21" y1="3" x2="14" y2="10" />
          <line x1="3" y1="21" x2="10" y2="14" />
        </svg>
      </button>
      <button
        type="button"
        className="btn-icon"
        title="Collapse all"
        aria-label="Collapse all"
        onClick={(e) => {
          e.stopPropagation();
          onCollapseAll();
        }}
      >
        <svg {...svgProps}>
          <polyline points="4 14 10 14 10 20" />
          <polyline points="20 10 14 10 14 4" />
          <line x1="14" y1="10" x2="21" y2="3" />
          <line x1="3" y1="21" x2="10" y2="14" />
        </svg>
      </button>
      {onManageLabels && (
        <button
          type="button"
          className="btn-icon"
          title="Manage labels"
          aria-label="Manage labels"
          onClick={(e) => {
            e.stopPropagation();
            onManageLabels();
          }}
        >
          <svg {...svgProps}>
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="btn-icon"
        title="Create label"
        aria-label="Create label"
        onClick={(e) => {
          e.stopPropagation();
          onCreateLabel?.();
        }}
      >
        <svg {...svgProps}>
          <line x1="12" y1="5" x2="12" y2="19" />
          <line x1="5" y1="12" x2="19" y2="12" />
        </svg>
      </button>
    </div>
  );
}
