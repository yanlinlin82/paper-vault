import { useState, type ReactNode } from "react";

interface Tab {
  id: string;
  label: string;
  content: ReactNode;
}

interface Props {
  tabs: Tab[];
  defaultTab?: string;
  /**
   * When true, all tab contents stay mounted (hidden with CSS)
   * instead of being unmounted when inactive. This avoids
   * aborting async operations (e.g. PDF.js worker tasks).
   *
   * Hidden panes use `visibility: hidden` + `position: absolute`
   * instead of `display: none`, ensuring child components (e.g.
   * react-pdf canvas elements) retain their dimensions and never
   * trigger resize-triggered re-renders. This also preserves
   * scroll positions across tab switches.
   */
  keepMounted?: boolean;
}

export default function Tabs({ tabs, defaultTab, keepMounted }: Props) {
  const [activeId, setActiveId] = useState(defaultTab || tabs[0]?.id || "");

  return (
    <div className="tabs">
      <nav className="tabs-nav">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            className={`tabs-tab ${activeId === tab.id ? "active" : ""}`}
            onClick={() => setActiveId(tab.id)}
          >
            {tab.label}
          </button>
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
