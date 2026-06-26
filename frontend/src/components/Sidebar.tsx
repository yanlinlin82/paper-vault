import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import type { CSSProperties } from "react";
import type { LabelInfo, Stats } from "../types";
import {
  fetchLabels,
  createLabel,
  renameLabel,
  updateLabelColor,
  deleteLabel,
} from "../api";
import { labelColorClass } from "../labelColors";
import LabelContextMenu from "./LabelContextMenu";

interface Props {
  stats: Stats | null;
  view: "library" | "trash" | "calendar" | "inbox";
  inboxUnreadCount: number;
  trashCount: number;
  filterYear: string | null;
  filterType: string | null;
  filterLabel: string | null;
  filterPreset: string | null;
  onFilterYear: (year: string | null) => void;
  onFilterType: (type: string | null) => void;
  onFilterLabel: (label: string | null) => void;
  onFilterPreset: (preset: string | null) => void;
  onViewChange: (view: "library" | "trash" | "calendar" | "inbox") => void;
  onManageLabels?: () => void;
  labelIncludeSub?: boolean;
  onLabelIncludeSubChange?: (v: boolean) => void;
  expandLabelPath?: string | null;
  onExpandLabelPath?: () => void;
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
  // Normalise: strip whitespace from each path segment and deduplicate.
  // This handles both trailing spaces AND spaces around `/` separators.
  const seen = new Set<string>();
  const cleanLabels: LabelInfo[] = [];
  for (const li of labels) {
    const normalised = li.name
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
      .join("/");
    if (!seen.has(normalised)) {
      seen.add(normalised);
      cleanLabels.push({ ...li, name: normalised });
    }
  }

  // Build a name→LabelInfo lookup
  const labelMap = new Map<string, LabelInfo>();
  for (const li of cleanLabels) {
    labelMap.set(li.name, li);
  }

  // Node storage: fullName → TreeNode (guarantees uniqueness)
  const nodeMap = new Map<string, TreeNode>();
  const rootChildren: TreeNode[] = [];

  // First pass: create all nodes
  for (const li of cleanLabels) {
    const parts = li.name.split("/");
    for (let i = 0; i < parts.length; i++) {
      const fullName = parts.slice(0, i + 1).join("/");
      if (!nodeMap.has(fullName)) {
        const exactLi = labelMap.get(fullName);
        const node: TreeNode = {
          name: fullName,
          label: parts[i],
          directCount: 0,
          count: 0,
          color: exactLi?.color,
          children: [],
        };
        nodeMap.set(fullName, node);
      }
    }
  }

  // Second pass: set count for nodes that have a direct label entry.
  // Use count_with_sub from the backend (unique papers for label + all
  // sub-labels) to correctly account for papers that have both a parent
  // and a child label without double-counting.
  const directLabelNames = new Set(cleanLabels.map((li) => li.name));
  for (const li of cleanLabels) {
    const node = nodeMap.get(li.name);
    if (node) {
      node.count = li.count_with_sub ?? li.count;
    }
  }

  // Build parent→child relationships (must happen BEFORE the
  // intermediate-node summation pass below).
  for (const li of cleanLabels) {
    const parts = li.name.split("/");
    for (let i = 0; i < parts.length; i++) {
      const fullName = parts.slice(0, i + 1).join("/");
      const node = nodeMap.get(fullName)!;
      if (i === 0) {
        // Root-level node: add to root array if not already there
        if (!rootChildren.find((n) => n.name === fullName)) {
          rootChildren.push(node);
        }
      } else {
        // Child node: add to parent's children if not already there
        const parentName = parts.slice(0, i).join("/");
        const parent = nodeMap.get(parentName)!;
        if (!parent.children.find((n) => n.name === fullName)) {
          parent.children.push(node);
        }
      }
    }
  }

  // Third pass: for intermediate nodes (created for hierarchy but without
  // a direct label entry), sum their children's counts upward.
  // Process deepest nodes first so parents accumulate correctly.
  const allNodes = [...nodeMap.values()].sort(
    (a, b) => b.name.split("/").length - a.name.split("/").length,
  );
  for (const node of allNodes) {
    if (node.children.length > 0) {
      const childSum = node.children.reduce((s, c) => s + c.count, 0);
      // Only update if this node doesn't have its own direct label entry
      // (which already includes children via count_with_sub).
      if (!directLabelNames.has(node.name)) {
        node.count = childSum;
      }
    }
  }

  // Fourth pass: set directCount from exact LabelInfo
  for (const li of cleanLabels) {
    const node = nodeMap.get(li.name);
    if (node) {
      node.directCount = li.count;
    }
  }

  return rootChildren;
}

export default function Sidebar({
  stats,
  view,
  inboxUnreadCount,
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
  expandLabelPath,
  onExpandLabelPath,
  style,
}: Props) {
  const [labels, setLabels] = useState<LabelInfo[]>([]);

  // Deduplicate labels by name before setting state
  const handleLabelsFetched = (fetched: LabelInfo[]) => {
    const seen = new Set<string>();
    const deduped: LabelInfo[] = [];
    for (const li of fetched) {
      const trimmed = li.name.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        deduped.push({ ...li, name: trimmed });
      }
    }
    setLabels(deduped);
  };
  const [showCreateInput, setShowCreateInput] = useState(false);
  const [newLabelName, setNewLabelName] = useState("");
  const [labelCreateError, setLabelCreateError] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const collapsedRestored = useRef(false);
  const collapsedSaved = useRef(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: TreeNode;
  } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  // Restore collapsed state from Electron IPC or localStorage
  useEffect(() => {
    const key = "sidebar-collapsed";
    const restore = async () => {
      const api = (window as any).electronAPI;
      if (api?.loadUiState) {
        try {
          const data = await api.loadUiState(key);
          if (data) {
            setCollapsed(new Set(data));
            collapsedRestored.current = true;
            return;
          }
        } catch {
          /* fall through */
        }
      }
      try {
        const saved = localStorage.getItem("paper-vault:" + key);
        if (saved) {
          setCollapsed(new Set(JSON.parse(saved)));
        }
      } catch {
        /* ignore */
      }
      collapsedRestored.current = true;
    };
    restore();
  }, []);
  useEffect(() => {
    fetchLabels()
      .then(handleLabelsFetched)
      .catch(() => {});
  }, [stats, refreshTick]);

  const years =
    stats && stats.by_year
      ? Object.entries(stats.by_year).sort(([a], [b]) => Number(b) - Number(a))
      : [];
  const types =
    stats && stats.by_type
      ? Object.entries(stats.by_type).sort(([, a], [, b]) => b - a)
      : [];

  const tree = useMemo(() => buildTree(labels), [labels]);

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

  /* ── Context menu handlers ───────────────────────────────── */

  const handleLabelContextMenu = useCallback(
    (e: React.MouseEvent, node: TreeNode) => {
      e.preventDefault();
      setContextMenu({ x: e.clientX, y: e.clientY, node });
    },
    [],
  );

  // Close context menu on click outside / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", close);
    };
  }, [contextMenu]);

  const refreshLabels = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const handleContextRename = useCallback(
    async (oldName: string, newName: string) => {
      try {
        await renameLabel(oldName, newName);
        refreshLabels();
      } catch {
        /* ignore */
      }
    },
    [refreshLabels],
  );

  const handleContextColorChange = useCallback(
    async (name: string, color: string | null) => {
      try {
        await updateLabelColor(name, color);
        refreshLabels();
      } catch {
        /* ignore */
      }
    },
    [refreshLabels],
  );

  const handleContextCreateSubLabel = useCallback((parentPath: string) => {
    setNewLabelName(parentPath + "/");
    setShowCreateInput(true);
  }, []);

  const handleContextDuplicate = useCallback(
    async (name: string) => {
      try {
        // Duplicate by creating the same label; papers with the original
        // label won't auto-assign, but the label will appear in the list.
        await createLabel(name + " (copy)");
        refreshLabels();
      } catch {
        /* ignore */
      }
    },
    [refreshLabels],
  );

  const handleContextDelete = useCallback(
    async (name: string) => {
      try {
        await deleteLabel(name);
        refreshLabels();
      } catch {
        /* ignore */
      }
    },
    [refreshLabels],
  );

  /* ── End context menu handlers ───────────────────────────── */

  // Scroll active label into view
  useEffect(() => {
    if (!filterLabel) return;
    const el = document.querySelector(
      `.sidebar-tree-item.active .sidebar-tree-label`,
    );
    if (el) {
      el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [filterLabel]);

  // Auto-expand label path when jumping to a label
  useEffect(() => {
    if (!expandLabelPath) return;
    const parts = expandLabelPath.split("/");
    const ancestors: string[] = [];
    for (let i = 1; i <= parts.length; i++) {
      ancestors.push(parts.slice(0, i).join("/"));
    }
    setCollapsed((prev) => {
      const next = new Set(prev);
      for (const a of ancestors) {
        next.delete(a);
      }
      return next;
    });
    onExpandLabelPath?.();
  }, [expandLabelPath, onExpandLabelPath]);

  const toggleCollapse = (name: string) => {
    console.log("toggleCollapse called with:", name);
    setCollapsed((prev) => {
      const next = new Set(prev);
      const wasCollapsed = prev.has(name);
      console.log("wasCollapsed:", wasCollapsed, "next size:", next.size);
      if (wasCollapsed) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  // Persist collapsed state to localStorage / Electron IPC (skip initial mount)
  useEffect(() => {
    if (!collapsedRestored.current) return;
    // Skip saving the initial empty set before restore's re-render takes effect.
    if (!collapsedSaved.current) {
      collapsedSaved.current = true;
      return;
    }
    const key = "sidebar-collapsed";
    const data = Array.from(collapsed);
    const api = (window as any).electronAPI;
    if (api?.saveUiState) {
      api.saveUiState(key, data).catch(() => {});
    }
    try {
      localStorage.setItem("paper-vault:" + key, JSON.stringify(data));
    } catch {
      /* ignore */
    }
  }, [collapsed]);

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
            onContextMenu={(e) => handleLabelContextMenu(e, node)}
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
      {/* Inbox */}
      <div className="sidebar-section">
        <button
          className={`sidebar-item ${view === "inbox" ? "active" : ""}`}
          onClick={() => onViewChange("inbox")}
        >
          <span>Inbox</span>
          {inboxUnreadCount > 0 && (
            <span className="count">{inboxUnreadCount}</span>
          )}
        </button>
      </div>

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
      </div>

      {/* Calendar */}
      <div className="sidebar-section">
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
            <button
              className="btn-icon"
              title="Expand all"
              onClick={() => setCollapsed(new Set())}
              style={{ fontSize: "0.65rem" }}
            >
              &#x25B6;&#x25BC;
            </button>
            <button
              className="btn-icon"
              title="Collapse all"
              onClick={() => {
                // Collect all label names that have children (i.e. are expandable)
                const collectExpandable = (nodes: TreeNode[]): string[] =>
                  nodes.flatMap((n) =>
                    n.children.length > 0
                      ? [n.name, ...collectExpandable(n.children)]
                      : collectExpandable(n.children),
                  );
                setCollapsed(new Set(collectExpandable(tree)));
              }}
              style={{ fontSize: "0.65rem" }}
            >
              &#x25B2;&#x25BC;
            </button>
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
        <button
          className={`sidebar-tree-item ${filterPreset === "unlabeled" ? "active" : ""}`}
          onClick={() => {
            onViewChange("library");
            onFilterYear(null);
            onFilterType(null);
            onFilterLabel(null);
            onFilterPreset(filterPreset === "unlabeled" ? null : "unlabeled");
          }}
          style={{ paddingLeft: 8 }}
        >
          <span className="sidebar-tree-arrow sidebar-tree-arrow--spacer" />
          <span className="sidebar-tree-label">
            <span className="sidebar-label-dot sidebar-label-dot--unlabeled" />
            <span className="sidebar-label-name">Unlabeled</span>
            {stats && stats.unlabeled != null && stats.unlabeled > 0 && (
              <span className="count">{stats.unlabeled}</span>
            )}
          </span>
        </button>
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

      {contextMenu && (
        <LabelContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          node={contextMenu.node}
          onClose={() => setContextMenu(null)}
          onRename={handleContextRename}
          onColorChange={handleContextColorChange}
          onCreateSubLabel={handleContextCreateSubLabel}
          onDuplicate={handleContextDuplicate}
          onDelete={handleContextDelete}
        />
      )}
    </aside>
  );
}
