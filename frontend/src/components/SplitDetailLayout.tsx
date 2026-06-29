import type { ReactNode } from "react";
import ResizableHandle from "./ResizableHandle";

interface SplitDetailLayoutProps {
  panelPos: "right" | "bottom";
  panelSize: number;
  onPanelSizeChange: (size: number) => void;
  detailVisible: boolean;
  onToggleDetail: () => void;
  list: ReactNode;
  detail: ReactNode;
}

export default function SplitDetailLayout({
  panelPos,
  panelSize,
  onPanelSizeChange,
  detailVisible,
  onToggleDetail,
  list,
  detail,
}: SplitDetailLayoutProps) {
  return (
    <div
      className={`inbox-split-layout inbox-split-${panelPos}`}
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        overflow: "hidden",
      }}
    >
      <div
        className="inbox-list-panel"
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        {list}
      </div>
      <ResizableHandle
        orientation={panelPos === "right" ? "vertical" : "horizontal"}
        onResize={(delta) => {
          const container =
            panelPos === "right" ? window.innerWidth : window.innerHeight;
          const pctDelta = (-delta / container) * 100;
          onPanelSizeChange(Math.max(20, Math.min(80, panelSize + pctDelta)));
        }}
        onDblClick={onToggleDetail}
      />
      {detailVisible && (
        <div
          className="inbox-detail-panel"
          style={{
            flex: `0 0 ${panelSize}%`,
            [panelPos === "bottom" ? "minHeight" : "minWidth"]: 200,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            position: "relative",
          }}
        >
          <button
            className="inbox-detail-close-btn"
            onClick={onToggleDetail}
            title="Close panel"
          >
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
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
          <div style={{ flex: 1, overflow: "auto", minHeight: 0 }}>
            {detail}
          </div>
        </div>
      )}
    </div>
  );
}
