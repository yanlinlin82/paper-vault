import { useState, useRef, type ReactNode, useCallback } from "react";

interface Tab {
  id: string;
  label: string;
  content: ReactNode;
  closable?: boolean;
}

interface Props {
  tabs: Tab[];
  activeTab?: string;
  onTabChange?: (id: string) => void;
  onClose?: (id: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  /**
   * When true, all tab contents stay mounted (hidden with CSS)
   * instead of being unmounted when inactive. This avoids
   * aborting async operations (e.g. PDF.js worker tasks).
   *
   * Hidden panes use `visibility: hidden` + `position: absolute`
   * instead of `display: none`, ensuring child components (e.g.
   * PDF viewer canvas elements) retain their dimensions and never
   * trigger resize-triggered re-renders. This also preserves
   * scroll positions across tab switches.
   */
  keepMounted?: boolean;
}

export default function Tabs({
  tabs,
  activeTab: controlledActiveTab,
  onTabChange,
  onClose,
  onReorder,
  keepMounted,
}: Props) {
  const [internalActiveId, setInternalActiveId] = useState(tabs[0]?.id || "");

  const isControlled = controlledActiveTab !== undefined;
  const activeId = isControlled ? controlledActiveTab : internalActiveId;

  const handleTabClick = useCallback(
    (id: string) => {
      if (isControlled) {
        onTabChange?.(id);
      } else {
        setInternalActiveId(id);
      }
    },
    [isControlled, onTabChange],
  );

  /* ── Drag-and-drop reorder ─────────────────────────────────── */
  const dragIndexRef = useRef<number | null>(null);

  const handleDragStart = useCallback((e: React.DragEvent, index: number) => {
    dragIndexRef.current = index;
    e.dataTransfer.effectAllowed = "move";
    // Needed for Firefox
    e.dataTransfer.setData("text/plain", String(index));
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, toIndex: number) => {
      e.preventDefault();
      const fromIndex = dragIndexRef.current;
      if (fromIndex !== null && fromIndex !== toIndex && onReorder) {
        onReorder(fromIndex, toIndex);
      }
      dragIndexRef.current = null;
    },
    [onReorder],
  );

  const handleDragEnd = useCallback(() => {
    dragIndexRef.current = null;
  }, []);

  return (
    <div className="tabs">
      <nav className="tabs-nav">
        {tabs.map((tab, index) => (
          <div
            key={tab.id}
            className={`tabs-tab-wrap ${activeId === tab.id ? "active" : ""}`}
            draggable={!!onReorder}
            onDragStart={(e) => handleDragStart(e, index)}
            onDragOver={handleDragOver}
            onDrop={(e) => handleDrop(e, index)}
            onDragEnd={handleDragEnd}
          >
            <button
              className={`tabs-tab ${activeId === tab.id ? "active" : ""}`}
              onClick={() => handleTabClick(tab.id)}
            >
              {tab.label}
            </button>
            {tab.closable && onClose && (
              <button
                className="tabs-tab-close"
                title="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(tab.id);
                }}
              >
                &times;
              </button>
            )}
          </div>
        ))}
      </nav>
      <div className="tabs-content">
        {keepMounted
          ? tabs.map((tab) => (
              <div
                key={tab.id}
                className={
                  activeId === tab.id
                    ? "tab-pane tab-pane--active"
                    : "tab-pane tab-pane--hidden"
                }
              >
                {tab.content}
              </div>
            ))
          : tabs.find((t) => t.id === activeId)?.content}
      </div>
    </div>
  );
}
