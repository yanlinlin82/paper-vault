import { useState, useRef, useEffect, useCallback } from "react";

interface Props {
  detailVisible: boolean;
  panelPos: "right" | "bottom";
  onToggle: () => void;
  onPanelPosChange: (pos: "right" | "bottom") => void;
}

export default function PreviewToggle({
  detailVisible,
  panelPos,
  onToggle,
  onPanelPosChange,
}: Props) {
  const [showMenu, setShowMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const onToggleRef = useRef(onToggle);
  const onPanelPosChangeRef = useRef(onPanelPosChange);
  onToggleRef.current = onToggle;
  onPanelPosChangeRef.current = onPanelPosChange;

  useEffect(() => {
    if (!showMenu) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setShowMenu(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [showMenu]);

  const handleMainClick = useCallback(() => {
    setShowMenu(false);
    onToggleRef.current();
  }, []);

  const handleNoSplit = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (detailVisible) onToggleRef.current();
      setShowMenu(false);
    },
    [detailVisible],
  );

  const handleVerticalSplit = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onPanelPosChangeRef.current("right");
      if (!detailVisible) onToggleRef.current();
      setShowMenu(false);
    },
    [detailVisible],
  );

  const handleHorizontalSplit = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      onPanelPosChangeRef.current("bottom");
      if (!detailVisible) onToggleRef.current();
      setShowMenu(false);
    },
    [detailVisible],
  );

  return (
    <div className="preview-toggle-group" ref={ref}>
      <button
        className="btn btn-small preview-toggle-btn"
        onClick={handleMainClick}
        title={detailVisible ? "Hide panel" : "Show panel"}
        style={
          detailVisible
            ? { background: "var(--accent)", color: "#fff" }
            : undefined
        }
      >
        {panelPos === "right" ? (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="3" width="7" height="18" rx="2" />
            <rect x="14" y="3" width="7" height="18" rx="2" />
          </svg>
        ) : (
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="3" y="3" width="18" height="7" rx="2" />
            <rect x="3" y="14" width="18" height="7" rx="2" />
          </svg>
        )}
      </button>
      <div className="preview-toggle-arrow-wrap">
        <button
          className="btn btn-small preview-toggle-arrow"
          onClick={(e) => {
            e.stopPropagation();
            setShowMenu((v) => !v);
          }}
          title="Split mode"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="8"
            height="8"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        {showMenu && (
          <div className="preview-split-menu">
            <div
              className={`context-menu-item ${!detailVisible ? "context-menu-item-active" : ""}`}
              onClick={handleNoSplit}
            >
              No split
            </div>
            <div
              className={`context-menu-item ${detailVisible && panelPos === "right" ? "context-menu-item-active" : ""}`}
              onClick={handleVerticalSplit}
            >
              Vertical split
            </div>
            <div
              className={`context-menu-item ${detailVisible && panelPos === "bottom" ? "context-menu-item-active" : ""}`}
              onClick={handleHorizontalSplit}
            >
              Horizontal split
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
