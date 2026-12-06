import { useMemo } from "react";

interface TreeNode {
  name: string;
  label: string;
  directCount: number;
  count: number;
  color?: string | null;
  children: TreeNode[];
}

interface Props {
  x: number;
  y: number;
  node: TreeNode;
  labelIncludeSub?: boolean;
  onClose: () => void;
  onEdit: (name: string) => void;
  onDelete: (name: string) => void;
  onCreateSubLabel: (parent: string) => void;
  onLabelIncludeSubChange?: (v: boolean) => void;
  /** Collapse this node together with its whole subtree */
  onCollapseSubtree?: (name: string) => void;
  /** Expand this node together with its whole subtree */
  onExpandSubtree?: (name: string) => void;
}

export default function LabelContextMenu({
  x,
  y,
  node,
  labelIncludeSub,
  onClose,
  onEdit,
  onDelete,
  onCreateSubLabel,
  onLabelIncludeSubChange,
  onCollapseSubtree,
  onExpandSubtree,
}: Props) {
  const positionStyle = useMemo(() => {
    const menuHeight = 260;
    const left = Math.min(x, Math.max(0, window.innerWidth - 220));
    const top =
      y + menuHeight > window.innerHeight ? Math.max(0, y - menuHeight) : y;
    return { left, top };
  }, [x, y]);

  const hasChildren = node.children.length > 0;

  const handleDelete = () => {
    const msg = hasChildren
      ? `Delete label "${node.name}" and ALL its sub-labels?\n\nThis will remove the label${
          node.children.length > 0
            ? ` and its ${node.children.length} sub-label${node.children.length > 1 ? "s" : ""}`
            : ""
        } from all papers.\nThe papers themselves will NOT be deleted.\n\nThis action CANNOT be undone.`
      : `Delete label "${node.name}"?\n\nThis will remove this label from all papers.\nThe papers themselves will NOT be deleted.\n\nThis action CANNOT be undone.`;
    if (window.confirm(msg)) {
      onDelete(node.name);
    }
    onClose();
  };

  return (
    <div
      className="context-menu"
      style={positionStyle}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="context-menu-item"
        onClick={() => {
          onCreateSubLabel(node.name);
          onClose();
        }}
      >
        <span className="context-menu-icon">+</span>
        Create sub-label
      </div>

      <div
        className="context-menu-item"
        onClick={() => {
          onEdit(node.name);
          onClose();
        }}
      >
        <span className="context-menu-icon">&#9998;</span>
        Edit
      </div>

      <div className="context-menu-divider" />

      {hasChildren && onCollapseSubtree && (
        <div
          className="context-menu-item"
          onClick={() => {
            onCollapseSubtree(node.name);
            onClose();
          }}
        >
          <span className="context-menu-icon">&#x229F;</span>
          Collapse all below
        </div>
      )}

      {hasChildren && onExpandSubtree && (
        <div
          className="context-menu-item"
          onClick={() => {
            onExpandSubtree(node.name);
            onClose();
          }}
        >
          <span className="context-menu-icon">&#x229E;</span>
          Expand all below
        </div>
      )}

      {hasChildren && (onCollapseSubtree || onExpandSubtree) && (
        <div className="context-menu-divider" />
      )}

      {onLabelIncludeSubChange !== undefined && (
        <div
          className="context-menu-item"
          onClick={() => {
            onLabelIncludeSubChange(!labelIncludeSub);
            onClose();
          }}
        >
          <span className="context-menu-icon">
            {labelIncludeSub ? "\u2611" : "\u2610"}
          </span>
          Include sub-label papers
        </div>
      )}

      <div className="context-menu-divider" />

      <div
        className="context-menu-item"
        onClick={handleDelete}
        style={{ color: "var(--danger)" }}
      >
        <span className="context-menu-icon">&times;</span>
        Delete
      </div>
    </div>
  );
}
