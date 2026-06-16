import { useState, useRef, useEffect, useMemo } from "react";
import { LABEL_COLOR_NAMES } from "../labelColors";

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
  onClose: () => void;
  onRename: (oldName: string, newName: string) => void;
  onColorChange: (name: string, color: string | null) => void;
  onCreateSubLabel: (parentPath: string) => void;
  onDelete: (name: string) => void;
  onDuplicate: (name: string) => void;
}

export default function LabelContextMenu({
  x,
  y,
  node,
  onClose,
  onRename,
  onColorChange,
  onCreateSubLabel,
  onDelete,
  onDuplicate,
}: Props) {
  const [showRename, setShowRename] = useState(false);
  const [renameValue, setRenameValue] = useState(node.label);
  const [showColorPicker, setShowColorPicker] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Flip menu to appear above the cursor when there isn't enough
  // room below, so the menu always stays fully visible.
  const positionStyle = useMemo(() => {
    const menuHeight = 200; // generous estimate for the main menu
    const left = Math.min(x, Math.max(0, window.innerWidth - 220));
    const top =
      y + menuHeight > window.innerHeight ? Math.max(0, y - menuHeight) : y;
    return { left, top };
  }, [x, y]);

  // Focus rename input when it appears
  useEffect(() => {
    if (showRename && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [showRename]);

  const handleRenameSubmit = () => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== node.name) {
      onRename(node.name, trimmed);
    }
    setShowRename(false);
    onClose();
  };

  const handleColorSelect = (color: string | null) => {
    onColorChange(node.name, color);
    setShowColorPicker(false);
    onClose();
  };

  const handleDuplicate = () => {
    onDuplicate(node.name);
    onClose();
  };

  const handleCreateSub = () => {
    onCreateSubLabel(node.name);
    onClose();
  };

  const handleDelete = () => {
    const hasChildren = node.children.length > 0;
    const msg = hasChildren
      ? `Delete label "${node.name}" and ALL its sub-labels?

This will remove the label${
          node.children.length > 0
            ? ` and its ${node.children.length} sub-label${node.children.length > 1 ? "s" : ""}`
            : ""
        } from all papers.
The papers themselves will NOT be deleted.

This action CANNOT be undone.`
      : `Delete label "${node.name}"?

This will remove this label from all papers.
The papers themselves will NOT be deleted.

This action CANNOT be undone.`;
    if (window.confirm(msg)) {
      onDelete(node.name);
    }
    onClose();
  };

  // Prevent menu from closing when interacting with color picker
  const handleColorPickerClick = (e: React.MouseEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      ref={menuRef}
      className="context-menu"
      style={positionStyle}
      onClick={(e) => e.stopPropagation()}
    >
      {showRename ? (
        <div style={{ padding: "6px 10px" }}>
          <input
            ref={renameInputRef}
            type="text"
            className="dialog-input"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleRenameSubmit();
              if (e.key === "Escape") {
                setShowRename(false);
                onClose();
              }
            }}
            onBlur={handleRenameSubmit}
            style={{
              width: "100%",
              padding: "0.3rem 0.4rem",
              fontSize: "0.85rem",
            }}
          />
        </div>
      ) : showColorPicker ? (
        <div
          className="label-context-color-picker"
          onClick={handleColorPickerClick}
          style={{
            padding: "8px 10px",
            display: "flex",
            flexWrap: "wrap",
            gap: "5px",
            maxWidth: "180px",
          }}
        >
          {LABEL_COLOR_NAMES.map((color) => (
            <span
              key={color}
              className={`label-context-color-swatch label-color-${color}`}
              onClick={() => handleColorSelect(color)}
              title={color}
              style={{
                width: "22px",
                height: "22px",
                borderRadius: "50%",
                cursor: "pointer",
                border:
                  node.color === color
                    ? "2px solid var(--text-primary)"
                    : "2px solid transparent",
              }}
            />
          ))}
          <span
            className="label-context-color-swatch label-context-color-swatch--none"
            onClick={() => handleColorSelect(null)}
            title="Auto (hash-based)"
            style={{
              width: "22px",
              height: "22px",
              borderRadius: "50%",
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "10px",
              border: !node.color
                ? "2px solid var(--text-primary)"
                : "2px solid var(--border-color)",
              background: "var(--bg-tertiary)",
              color: "var(--text-muted)",
            }}
          >
            A
          </span>
        </div>
      ) : (
        <>
          <div
            className="context-menu-item"
            onClick={() => {
              setRenameValue(node.label);
              setShowRename(true);
            }}
          >
            <span className="context-menu-icon">&#9998;</span>
            Rename
          </div>

          <div
            className="context-menu-item"
            onClick={() => setShowColorPicker(true)}
          >
            <span className="context-menu-icon">&#9679;</span>
            Change color
            <span
              className={`sidebar-label-dot label-color-${node.color || "blue"}`}
              style={{ marginLeft: "auto" }}
            />
          </div>

          <div className="context-menu-item" onClick={handleCreateSub}>
            <span className="context-menu-icon">&#43;</span>
            Create sub-label
          </div>

          <div className="context-menu-item" onClick={handleDuplicate}>
            <span className="context-menu-icon">&#128203;</span>
            Duplicate
          </div>

          <div className="context-menu-divider" />

          <div
            className="context-menu-item"
            onClick={handleDelete}
            style={{ color: "var(--danger)" }}
          >
            <span className="context-menu-icon">&times;</span>
            Delete
          </div>
        </>
      )}
    </div>
  );
}
