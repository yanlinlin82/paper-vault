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
        flexDirection: panelPos === "bottom" ? "column" : "row",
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
          }}
        >
          {detail}
        </div>
      )}
    </div>
  );
}
