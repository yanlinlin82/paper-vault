import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import type { CSSProperties } from "react";
import type { LabelInfo, ProjectInfo, Stats } from "../types";
import {
  fetchLabels,
  createLabel,
  renameLabel,
  updateLabelColor,
  deleteLabel,
  fetchProjects,
  addPaperProject,
  addPaperLabel,
} from "../api";
import { labelColorClass, projectColorClass } from "../labelColors";
import LabelContextMenu from "./LabelContextMenu";
import LabelFormDialog from "./LabelFormDialog";
import ProjectChatDialog from "./ProjectChatDialog";

interface Props {
  stats: Stats | null;
  view: "library" | "trash" | "calendar" | "inbox";
  inboxUnreadCount: number;
  trashCount: number;
  filterYear: string | null;
  filterType: string | null;
  filterLabel: string[];
  filterPreset: string | null;
  onFilterYear: (year: string | null) => void;
  onFilterType: (type: string | null) => void;
  onFilterLabel: (label: string | null) => void;
  onFilterPreset: (preset: string | null) => void;
  onViewChange: (view: "library" | "trash" | "calendar" | "inbox") => void;
  onManageLabels?: () => void;
  onCreateLabel?: () => void;
  onCreateProject?: () => void;
  onManageProjects?: () => void;
  filterProject?: string | null;
  onFilterProject?: (project: string | null) => void;
  labelIncludeSub?: boolean;
  onLabelIncludeSubChange?: (v: boolean) => void;
  onRefreshPapers?: () => void;
  expandLabelPath?: string | null;
  onExpandLabelPath?: () => void;
  onRefreshAll?: () => void;
  /** List of selected paper keys for drag operations */
  draggedKeys?: Set<string> | null;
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
  onCreateLabel,
  onCreateProject,
  onManageProjects,
  filterProject,
  onFilterProject,
  labelIncludeSub = true,
  onLabelIncludeSubChange,
  onRefreshPapers,
  onRefreshAll,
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
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const collapsedRestored = useRef(false);
  const collapsedSaved = useRef(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: TreeNode;
  } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [editContextLabel, setEditContextLabel] = useState<TreeNode | null>(
    null,
  );
  const [createLabelParent, setCreateLabelParent] = useState<string | null>(
    null,
  );

  /* ── Projects state ───────────────────────────────────────────── */
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectsCollapsed, setProjectsCollapsed] = useState(false);
  const [labelsCollapsed, setLabelsCollapsed] = useState(false);

  const [showProjectChat, setShowProjectChat] = useState<string | null>(null);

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

  useEffect(() => {
    fetchProjects()
      .then(setProjects)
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

  const [projectHover, setProjectHover] = useState<string | null>(null);
  const [labelHover, setLabelHover] = useState<string | null>(null);

  const tree = useMemo(() => buildTree(labels), [labels]);

  const handleCreateLabel = async () => {
    setShowCreateInput(false);
  };

  const handleLabelClick = (label: string) => {
    console.log(
      "[Sidebar] handleLabelClick",
      label,
      "current filterLabel:",
      filterLabel,
    );
    if (filterLabel.length === 1 && filterLabel[0] === label) {
      console.log("[Sidebar] label already active, refreshing");
      onRefreshPapers?.();
      return;
    }
    console.log("[Sidebar] calling onViewChange('library') and onFilterLabel");
    onViewChange("library");
    onFilterYear(null);
    onFilterType(null);
    onFilterPreset(null);
    onFilterLabel(label);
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

  const handleContextEdit = useCallback(
    (name: string) => {
      const node = contextMenu?.node;
      if (node) setEditContextLabel(node);
    },
    [contextMenu],
  );

  const handleContextDelete = useCallback(
    async (name: string) => {
      try {
        await deleteLabel(name);
        if (filterLabel.includes(name)) {
          onFilterLabel(null);
        }
        refreshLabels();
        onRefreshPapers?.();
      } catch {
        /* ignore */
      }
    },
    [refreshLabels, filterLabel, onFilterLabel, onRefreshPapers],
  );

  const handleContextCreateSubLabel = useCallback((parent: string) => {
    setCreateLabelParent(parent);
  }, []);

  const handleLabelsAreaContextMenu = useCallback(
    (e: React.MouseEvent) => {
      // Only handle right-click on the labels section background,
      // not on a specific label item (those have their own handler).
      if ((e.target as HTMLElement).closest(".sidebar-tree-item")) return;
      e.preventDefault();
      setCreateLabelParent(null);
      onCreateLabel?.();
    },
    [onCreateLabel],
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
    filterLabel.length === 0 &&
    !filterPreset &&
    !filterProject;

  const isPresetActive = (preset: string) =>
    view === "library" &&
    filterPreset === preset &&
    !filterYear &&
    !filterType &&
    filterLabel.length === 0;

  /* ---- Render tree node ---- */
  const showCount = (node: TreeNode) =>
    labelIncludeSub ? node.count : node.directCount;

  const labelDropRef = useRef<string | null>(null);

  const renderTree = (nodes: TreeNode[], depth: number): React.ReactNode[] => {
    return nodes
      .sort((a, b) => a.label.localeCompare(b.label))
      .flatMap((node) => {
        const isCollapsed = collapsed.has(node.name);
        const hasChildren = node.children.length > 0;
        const isActive = filterLabel.includes(node.name);
        const isDropTarget = labelDropRef.current === node.name;

        const items: React.ReactNode[] = [];

        items.push(
          <div
            key={node.name}
            className={`sidebar-tree-item ${isActive ? "active" : ""} ${isDropTarget ? "sidebar-tree-item--drop-target" : ""}`}
            style={{ paddingLeft: 8 + depth * 16 }}
            onContextMenu={(e) => handleLabelContextMenu(e, node)}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              labelDropRef.current = node.name;
            }}
            onDragLeave={() => {
              labelDropRef.current = null;
            }}
            onDrop={async (e) => {
              e.preventDefault();
              labelDropRef.current = null;
              const data = e.dataTransfer.getData("text/plain");
              if (data) {
                try {
                  const keys = JSON.parse(data);
                  if (Array.isArray(keys)) {
                    for (const key of keys) {
                      await addPaperLabel(key, node.name);
                    }
                    onRefreshPapers?.();
                    onRefreshAll?.();
                  }
                } catch {}
              }
            }}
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
    onFilterProject?.(null);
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
          {stats && stats.recent_added != null && stats.recent_added > 0 && (
            <span className="count">{stats.recent_added}</span>
          )}
        </button>
        <button
          className={`sidebar-item ${isPresetActive("recent_read") ? "active" : ""}`}
          onClick={() => handlePresetClick("recent_read")}
        >
          <span>Recent Read</span>
          {stats && stats.recent_read != null && stats.recent_read > 0 && (
            <span className="count">{stats.recent_read}</span>
          )}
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

      {/* Labels (collapsible) */}
      <div className="sidebar-section">
        <div
          className="sidebar-section-title sidebar-section-title--clickable"
          onClick={() => setLabelsCollapsed((v) => !v)}
          title={labelsCollapsed ? "Expand Labels" : "Collapse Labels"}
        >
          <span>
            <span style={{ fontSize: "9px", marginRight: 4 }}>
              {labelsCollapsed ? "\u25B6" : "\u25BC"}
            </span>
            Labels
          </span>
          <div style={{ display: "flex", gap: "0.15rem" }}>
            <button
              className="btn-icon"
              title="Collapse all"
              onClick={(e) => {
                e.stopPropagation();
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
                onClick={(e) => {
                  e.stopPropagation();
                  onManageLabels();
                }}
                style={{ fontSize: "0.7rem" }}
              >
                &#x2699;
              </button>
            )}
            <button
              className="btn-icon"
              title="Create label"
              onClick={(e) => {
                e.stopPropagation();
                onCreateLabel?.();
              }}
            >
              +
            </button>
          </div>
        </div>
        {!labelsCollapsed && (
          <div onContextMenu={handleLabelsAreaContextMenu}>
            <button
              className={`sidebar-tree-item ${filterPreset === "unlabeled" ? "active" : ""}`}
              onClick={() => {
                onViewChange("library");
                onFilterYear(null);
                onFilterType(null);
                onFilterLabel(null);
                onFilterPreset(
                  filterPreset === "unlabeled" ? null : "unlabeled",
                );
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
            {labels.length === 0 && (
              <div className="sidebar-empty-hint">No labels yet</div>
            )}
            {labels.length > 0 && (
              <div className="sidebar-tree">{renderTree(tree, 0)}</div>
            )}
          </div>
        )}
      </div>

      {/* Projects (collapsible) */}
      <div className="sidebar-section">
        <div
          className="sidebar-section-title sidebar-section-title--clickable"
          onClick={() => setProjectsCollapsed((v) => !v)}
          title={projectsCollapsed ? "Expand Projects" : "Collapse Projects"}
        >
          <span>
            <span style={{ fontSize: "9px", marginRight: 4 }}>
              {projectsCollapsed ? "\u25B6" : "\u25BC"}
            </span>
            Projects
          </span>
          <div style={{ display: "flex", gap: "0.15rem" }}>
            {onManageProjects && (
              <button
                className="btn-icon"
                title="Manage projects"
                onClick={(e) => {
                  e.stopPropagation();
                  onManageProjects();
                }}
                style={{ fontSize: "0.7rem" }}
              >
                &#x2699;
              </button>
            )}
            <button
              className="btn-icon"
              title="Create project"
              onClick={(e) => {
                e.stopPropagation();
                onCreateProject?.();
              }}
            >
              +
            </button>
          </div>
        </div>
        {!projectsCollapsed && (
          <>
            {projects.length === 0 && (
              <div className="sidebar-empty-hint">No projects yet</div>
            )}
            {projects.map((proj) => (
              <div key={proj.name}>
                <div
                  className={`sidebar-tree-item ${projectHover === proj.name ? "sidebar-tree-item--drop-target" : ""}`}
                  style={{ paddingLeft: 8 }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    setProjectHover(proj.name);
                  }}
                  onDragLeave={() => setProjectHover(null)}
                  onDrop={async (e) => {
                    e.preventDefault();
                    setProjectHover(null);
                    const data = e.dataTransfer.getData("text/plain");
                    if (data) {
                      try {
                        const keys = JSON.parse(data);
                        if (Array.isArray(keys)) {
                          for (const key of keys) {
                            await addPaperProject(key, proj.name);
                          }
                          onRefreshPapers?.();
                          onRefreshAll?.();
                        }
                      } catch {}
                    }
                  }}
                >
                  <span className="sidebar-tree-arrow sidebar-tree-arrow--spacer" />
                  <button
                    className={`sidebar-tree-label ${filterProject === proj.name ? "active" : ""}`}
                    onClick={() => {
                      if (filterProject === proj.name) {
                        // Already selected — refresh instead of deselect
                        onRefreshPapers?.();
                        return;
                      }
                      onViewChange("library");
                      onFilterYear(null);
                      onFilterType(null);
                      onFilterPreset(null);
                      onFilterLabel(null);
                      onFilterProject?.(proj.name);
                    }}
                  >
                    <span
                      className={`sidebar-label-dot sidebar-label-dot--project ${projectColorClass(proj.color)}`}
                    />
                    <span className="sidebar-label-name">{proj.name}</span>
                    <span className="count">{proj.count}</span>
                  </button>
                  <div style={{ display: "flex", gap: 2, marginRight: 4 }}>
                    <button
                      className="btn-icon"
                      title="Chat about project"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowProjectChat(proj.name);
                      }}
                      style={{ fontSize: "0.6rem", opacity: 0.6 }}
                    >
                      &#x1F4AC;
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {contextMenu && (
        <LabelContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          node={contextMenu.node}
          labelIncludeSub={labelIncludeSub}
          onClose={() => setContextMenu(null)}
          onEdit={handleContextEdit}
          onDelete={handleContextDelete}
          onCreateSubLabel={handleContextCreateSubLabel}
          onLabelIncludeSubChange={onLabelIncludeSubChange}
        />
      )}

      {editContextLabel && (
        <LabelFormDialog
          mode="edit"
          label={{
            name: editContextLabel.name,
            count: editContextLabel.count,
            color: editContextLabel.color,
          }}
          allLabels={labels.map((l) => ({
            name: l.name,
            count: l.count,
            color: l.color,
          }))}
          onSaved={() => {
            refreshLabels();
          }}
          onClose={() => setEditContextLabel(null)}
        />
      )}

      {createLabelParent !== null && (
        <LabelFormDialog
          mode="create"
          initialParent={createLabelParent}
          onClose={() => setCreateLabelParent(null)}
          onSaved={() => {
            setCreateLabelParent(null);
            refreshLabels();
            onRefreshPapers?.();
          }}
        />
      )}

      {showProjectChat && (
        <ProjectChatDialog
          project={showProjectChat}
          onClose={() => {
            setShowProjectChat(null);
            refreshLabels();
          }}
        />
      )}
    </aside>
  );
}
