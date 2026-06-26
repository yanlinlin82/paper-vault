import { useState, useMemo } from "react";
import { renameLabel, updateLabelColor } from "../api";
import { labelColorClass, LABEL_COLOR_NAMES } from "../labelColors";
import type { LabelInfo } from "../types";

interface Props {
  label: LabelInfo;
  allLabels: LabelInfo[];
  onSave: () => void;
  onClose: () => void;
}

export default function EditLabelDialog({
  label,
  allLabels,
  onSave,
  onClose,
}: Props) {
  const idx = label.name.lastIndexOf("/");
  const initialParent = idx === -1 ? "" : label.name.slice(0, idx);
  const initialLeaf = idx === -1 ? label.name : label.name.slice(idx + 1);

  const [leaf, setLeaf] = useState(initialLeaf);
  const [parent, setParent] = useState(initialParent);
  const [color, setColor] = useState(label.color || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const prefix = label.name + "/";
  const candidates = useMemo(
    () =>
      allLabels.filter(
        (l) => l.name !== label.name && !l.name.startsWith(prefix),
      ),
    [allLabels, label.name, prefix],
  );

  const handleSave = async () => {
    const trimmed = leaf.trim();
    if (!trimmed) return;
    setSaving(true);
    setError("");
    try {
      const newName = parent ? `${parent}/${trimmed}` : trimmed;
      if (newName !== label.name) {
        await renameLabel(label.name, newName);
      }
      const newColor = color || null;
      if (newColor !== (label.color || null)) {
        await updateLabelColor(newName, newColor);
      }
      onSave();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "380px" }}
      >
        <div className="dialog-header">
          <h2>Edit Label</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          {error && <div className="dialog-error">{error}</div>}

          <div style={{ marginBottom: "0.75rem" }}>
            <label
              style={{
                display: "block",
                fontSize: "0.8rem",
                marginBottom: "0.25rem",
                color: "var(--text-secondary)",
              }}
            >
              Name
            </label>
            <input
              type="text"
              className="dialog-input"
              value={leaf}
              onChange={(e) => setLeaf(e.target.value)}
              autoFocus
              style={{
                width: "100%",
                padding: "0.35rem 0.4rem",
                fontSize: "0.85rem",
                boxSizing: "border-box",
              }}
            />
          </div>

          <div style={{ marginBottom: "0.75rem" }}>
            <label
              style={{
                display: "block",
                fontSize: "0.8rem",
                marginBottom: "0.25rem",
                color: "var(--text-secondary)",
              }}
            >
              Parent label
            </label>
            <select
              className="dialog-input"
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              style={{
                width: "100%",
                padding: "0.35rem 0.4rem",
                fontSize: "0.85rem",
              }}
            >
              <option value="">(top-level)</option>
              {candidates.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div style={{ marginBottom: "0.75rem" }}>
            <label
              style={{
                display: "block",
                fontSize: "0.8rem",
                marginBottom: "0.25rem",
                color: "var(--text-secondary)",
              }}
            >
              Color
            </label>
            <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
              {LABEL_COLOR_NAMES.map((c) => (
                <span
                  key={c}
                  className={`sidebar-label-dot label-color-${c}`}
                  style={{
                    width: "22px",
                    height: "22px",
                    borderRadius: "50%",
                    cursor: "pointer",
                    border:
                      color === c
                        ? "2px solid var(--text-primary)"
                        : "2px solid transparent",
                  }}
                  onClick={() => setColor(c)}
                  title={c}
                />
              ))}
              <span
                className="sidebar-label-dot"
                style={{
                  width: "22px",
                  height: "22px",
                  borderRadius: "50%",
                  cursor: "pointer",
                  border: !color
                    ? "2px solid var(--text-primary)"
                    : "2px solid var(--border-color)",
                  background: "var(--bg-tertiary)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "10px",
                  color: "var(--text-muted)",
                }}
                onClick={() => setColor("")}
                title="Default (blue)"
              >
                A
              </span>
            </div>
          </div>

          <div className="dialog-actions">
            <button className="btn btn-small btn-cancel" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn btn-small btn-primary"
              onClick={handleSave}
              disabled={saving || !leaf.trim()}
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
