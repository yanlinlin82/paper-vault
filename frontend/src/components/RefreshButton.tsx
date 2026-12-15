interface RefreshButtonProps {
  onRefresh: () => void;
  refreshing?: boolean;
  className?: string;
  title?: string;
}

const DEFAULT_TITLE = "Reload papers, labels, and label styles from the backend";

export default function RefreshButton({
  onRefresh,
  refreshing = false,
  className,
  title = DEFAULT_TITLE,
}: RefreshButtonProps) {
  const classes = ["btn", "btn-secondary", "refresh-btn", className]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={classes}
      onClick={onRefresh}
      disabled={refreshing}
      aria-busy={refreshing}
      aria-label="Refresh"
      title={title}
    >
      <svg
        className={`refresh-btn-icon${refreshing ? " refreshing" : ""}`}
        xmlns="http://www.w3.org/2000/svg"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline points="23 4 23 10 17 10" />
        <polyline points="1 20 1 14 7 14" />
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
      </svg>
      <span>Refresh</span>
    </button>
  );
}
