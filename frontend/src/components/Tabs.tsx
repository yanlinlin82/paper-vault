import { useState, type ReactNode } from "react";

interface Tab {
  id: string;
  label: string;
  content: ReactNode;
}

interface Props {
  tabs: Tab[];
  defaultTab?: string;
}

export default function Tabs({ tabs, defaultTab }: Props) {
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
        {tabs.find((t) => t.id === activeId)?.content}
      </div>
    </div>
  );
}
