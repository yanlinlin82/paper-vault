/** Sidebar panel icon; `collapsed` points the chevron towards the hidden side. */
export default function PanelIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      className="paper-sidebar-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <rect
        x="1.5"
        y="2"
        width="13"
        height="12"
        rx="1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <line
        x1={collapsed ? "6" : "10"}
        y1="2"
        x2={collapsed ? "6" : "10"}
        y2="14"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d={
          collapsed
            ? "M8.5 6 L10.5 8 L8.5 10"
            : "M8.75 6 L6.75 8 L8.75 10"
        }
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
