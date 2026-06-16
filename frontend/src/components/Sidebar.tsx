import { useState, useEffect } from "react";
import type { CSSProperties } from "react";
import type { LabelInfo, Stats } from "../types";
import { fetchLabels, createLabel, fetchConfig } from "../api";
import { labelColorClass } from "../labelColors";

interface Props {
  stats: Stats | null;
  view: "library" | "trash" | "calendar";
  trashCount: number;
  filterYear: string | null;
  filterType: string | null;
  filterLabel: string | null;
  filterPreset: string | null;
  onFilterYear: (year: string | null) => void;
  onFilterType: (type: string | null) => void;
  onFilterLabel: (label: string | null) => void;
  onFilterPreset: (preset: string | null) => void;
  onViewChange: (view: "library" | "trash" | "calendar") => void;
  onManageLabels?: () => void;
  labelIncludeSub?: boolean;
  onLabelIncludeSubChange?: (v: boolean) => void;
  style?: CSSProperties;
}

/* ---- Tree node type ---- */
interface TreeNode {
  name: string; // full path
  label: string; // display name (last segment)
  directCount: number; // papers with this exact label
  count: number; // accumulated count including all sub-labels
  color?: string | null; // persisted colour
  children: TreeNode[];
}

function buildTree(labels: LabelInfo[]): TreeNode[] {
  const root: TreeNode[] = [];

  // Build a map for quick look-up of LabelInfo by name
  const labelMap = new Map<string, LabelInfo>();
  for (const li of labels) {
    labelMap.set(li.name, li);
  }

  for (const li of labels) {
    const parts = li.name.split("/");
    let current = root;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const fullName = parts.slice(0, i + 1).join("/");
      let existing = current.find((n) => n.name === fullName);
      if (!existing) {
        const exactLi = labelMap.get(fullName);
        existing = {
          name: fullName,
          label: part,
          directCount: exactLi ? exactLi.count : 0,
          count: 0,
          color: exactLi?.color,
          children: [],
        };
        current.push(existing);
      }
      // Accumulate count at parent level
      existing.count += li.count;
      current = existing.children;
    }
  }

  return root;
}

export default function Sidebar({
  stats,
  view,
  trashCount,
  filterYear,
  filterType,
  filterLabel,
  filterPreset,
  onFilterYear,
  onFilterType,
  onFilterLabel,
  onFilterPreset,
  onViewChange,
  onManageLabels,
  labelIncludeSub = true,
  onLabelIncludeSubChange,
  style,
}: Props) {
  const [labels, setLabels] = useState<LabelInfo[]>([]);

  // Deduplicate labels by name before setting state
  const handleLabelsFetched = (fetched: LabelInfo[]) => {
    const seen = new Set<string>();
    const deduped: LabelInfo[] = [];
    for (const li of fetched) {
      if (!seen.has(li.name)) {
        seen.add(li.name);
        deduped.push(li);
      }
    }
    setLabels(deduped);
  };
  const [showCreateInput, setShowCreateInput] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [labelCreateError, setLabelCreateError] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [appVersion, setAppVersion] = useState<string | null>(null);

  useEffect(() => {
    fetchLabels()
      .then(handleLabelsFetched)
      .catch(() => {});
    fetchConfig()
      .then((cfg) => setAppVersion(cfg.version))
      .catch(() => {});
  }, [stats]);

  const years =
    stats && stats.by_year
      ? Object.entries(stats.by_year).sort(([a], [b]) => Number(b) - Number(a))
      : [];
  const types =
    stats && stats.by_type
      ? Object.entries(stats.by_type).sort(([, a], [, b]) => b - a)
      : [];

  const tree = buildTree(labels);

  const handleCreateLabel = async () => {
    const name = newLabelName.trim();
    if (!name) return;
    setLabelCreateError("");
    try {
      await createLabel(name);
      const updated = await fetchLabels();
      handleLabelsFetched(updated);
      setNewLabelName("");
      setShowCreateInput(false);
    } catch (e: unknown) {
      setLabelCreateError(
        e instanceof Error ? e.message : "Failed to create label",
      );
    }
  };

  const handleLabelClick = (label: string) => {
    onViewChange("library");
    onFilterYear(null);
    onFilterType(null);
    onFilterPreset(null);
    onFilterLabel(filterLabel === label ? null : label);
  };

  const toggleCollapse = (name: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const isAllActive =
    view === "library" &&
    !filterYear &&
    !filterType &&
    !filterLabel &&
    !filterPreset;

  const isPresetActive = (preset: string) =>
    view === "library" &&
    filterPreset === preset &&
    !filterYear &&
    !filterType &&
    !filterLabel;

  /* ---- Render tree node ---- */
  const showCount = (node: TreeNode) =>
    labelIncludeSub ? node.count : node.directCount;

  const renderTree = (nodes: TreeNode[], depth: number): React.ReactNode[] => {
    return nodes
      .sort((a, b) => a.label.localeCompare(b.label))
      .flatMap((node) => {
        const isCollapsed = collapsed.has(node.name);
        const hasChildren = node.children.length > 0;
        const isActive = filterLabel === node.name;

        const items: React.ReactNode[] = [];

        items.push(
          <div
            key={node.name}
            className={`sidebar-tree-item ${isActive ? "active" : ""}`}
            style={{ paddingLeft: 8 + depth * 16 }}
          >
            {hasChildren ? (
              <span
                className="sidebar-tree-arrow"
                onClick={() => toggleCollapse(node.name)}
              >
                {isCollapsed ? "\u25B6" : "\u25BC"}
              </span>
            ) : (
              <span className="sidebar-tree-arrow sidebar-tree-arrow--spacer" />
            )}
            <button
              className="sidebar-tree-label"
              onClick={() => handleLabelClick(node.name)}
            >
              <span
                className={`sidebar-label-dot ${labelColorClass(node.name, node.color)}`}
              />
              <span className="sidebar-label-name">{node.label}</span>
              <span className="count">{showCount(node)}</span>
            </button>
          </div>,
        );

        if (hasChildren && !isCollapsed) {
          items.push(...renderTree(node.children, depth + 1));
        }

        return items;
      });
  };

  const handlePresetClick = (preset: string) => {
    onViewChange("library");
    onFilterYear(null);
    onFilterType(null);
    onFilterLabel(null);
    onFilterPreset(filterPreset === preset ? null : preset);
  };

  const handleTrashClick = () => {
    onViewChange("trash");
  };

  const handleCalendarClick = () => {
    onViewChange("calendar");
  };

  const handleAllPapersClick = () => {
    onViewChange("library");
    onFilterYear(null);
    onFilterType(null);
    onFilterLabel(null);
    onFilterPreset(null);
  };

  return (
    <aside className="sidebar" style={style}>
      {/* Library */}
      <div className="sidebar-section">
        <button
          className={`sidebar-item ${isAllActive ? "active" : ""}`}
          onClick={handleAllPapersClick}
        >
          <span>All Papers</span>
          {stats && <span className="count">{stats.total}</span>}
        </button>
        <button
          className={`sidebar-item ${isPresetActive("starred") ? "active" : ""}`}
          onClick={() => handlePresetClick("starred")}
        >
          <span>Starred</span>
          {stats && stats.starred > 0 && (
            <span className="count">{stats.starred}</span>
          )}
        </button>
        <button
          className={`sidebar-item ${isPresetActive("recent_added") ? "active" : ""}`}
          onClick={() => handlePresetClick("recent_added")}
        >
          <span>Recent Added</span>
        </button>
        <button
          className={`sidebar-item ${isPresetActive("recent_read") ? "active" : ""}`}
          onClick={() => handlePresetClick("recent_read")}
        >
          <span>Recent Read</span>
        </button>
        <button
          className={`sidebar-item ${view === "trash" ? "active" : ""}`}
          onClick={handleTrashClick}
        >
          <span>Trash</span>
          {trashCount > 0 && <span className="count">{trashCount}</span>}
        </button>
        <div className="sidebar-divider" />
        <button
          className={`sidebar-item ${view === "calendar" ? "active" : ""}`}
          onClick={handleCalendarClick}
        >
          <span>Calendar</span>
        </button>
      </div>

      {/* Labels */}
      <div className="sidebar-section">
        <div className="sidebar-section-title">
          <span>Labels</span>
          <div style={{ display: "flex", gap: "0.15rem" }}>
            {onManageLabels && (
              <button
                className="btn-icon"
                title="Manage labels"
                onClick={onManageLabels}
                style={{ fontSize: "0.7rem" }}
              >
                &#x2699;
              </button>
            )}
            <button
              className="btn-icon"
              title="Create label"
              onClick={() => setShowCreateInput(true)}
            >
              +
            </button>
          </div>
        </div>
        {showCreateInput && (
          <div className="sidebar-create-input">
            <input
              type="text"
              placeholder="Label name (use / for hierarchy)"
              value={newLabelName}
              onChange={(e) => {
                setNewLabelName(e.target.value);
                if (labelCreateError) setLabelCreateError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreateLabel();
                if (e.key === "Escape") {
                  setShowCreateInput(false);
                  setNewLabelName("");
                  setLabelCreateError("");
                }
              }}
              autoFocus
            />
            <button className="btn btn-small" onClick={handleCreateLabel}>
              Add
            </button>
            {labelCreateError && (
              <div className="sidebar-create-error">{labelCreateError}</div>
            )}
          </div>
        )}
        {labels.length === 0 && !showCreateInput && (
          <div className="sidebar-empty-hint">No labels yet</div>
        )}
        {labels.length > 0 && (
          <div className="sidebar-tree">{renderTree(tree, 0)}</div>
        )}
      </div>

      {/* By Year */}
      {years.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-title">Year</div>
          {years.map(([year, count]) => (
            <button
              key={year}
              className={`sidebar-item ${filterYear === year ? "active" : ""}`}
              onClick={() => {
                onViewChange("library");
                onFilterYear(filterYear === year ? null : year);
                onFilterLabel(null);
                onFilterPreset(null);
              }}
            >
              <span>{year}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* By Type */}
      {types.length > 0 && (
        <div className="sidebar-section">
          <div className="sidebar-section-title">Type</div>
          {types.map(([type, count]) => (
            <button
              key={type}
              className={`sidebar-item ${filterType === type ? "active" : ""}`}
              onClick={() => {
                onViewChange("library");
                onFilterType(filterType === type ? null : type);
                onFilterLabel(null);
                onFilterPreset(null);
              }}
            >
              <span>{type}</span>
              <span className="count">{count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Version */}
      {appVersion && <div className="sidebar-version">{appVersion}</div>}
    </aside>
  );
}
