import { useState, useMemo } from "react";
import { renameLabel, updateLabelColor, updateLabelTextColor } from "../api";
import { LABEL_COLOR_NAMES } from "../labelColors";
import RowTextColorPicker from "./RowTextColorPicker";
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
  // Separate from the badge colour: paints the paper-list row text of the
  // papers carrying this label (see labelColors.ts / .row-accent-* in App.css).
  const [textColor, setTextColor] = useState(label.text_color || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const prefix = label.name + "/";
  const candidates = useMemo(() => {
    // Collect all ancestor paths from existing labels
    const ancestorSet = new Set<string>();
    for (const l of allLabels) {
      const parts = l.name.split("/");
      for (let i = 1; i < parts.length; i++) {
        ancestorSet.add(parts.slice(0, i).join("/"));
      }
    }
    // Merge ancestors with existing labels, excluding self and descendants
    const result = new Set<string>();
    for (const name of ancestorSet) {
      if (name !== label.name && !name.startsWith(prefix)) {
        result.add(name);
      }
    }
    for (const l of allLabels) {
      if (l.name !== label.name && !l.name.startsWith(prefix)) {
        result.add(l.name);
      }
    }
    return [...result].sort((a, b) => {
      const aParts = a.split("/");
      const bParts = b.split("/");
      for (let i = 0; i < Math.min(aParts.length, bParts.length); i++) {
        const cmp = aParts[i].localeCompare(bParts[i]);
        if (cmp !== 0) return cmp;
      }
      return aParts.length - bParts.length;
    });
  }, [allLabels, label.name, prefix]);

  const handleSave = async () => {
    const trimmed = leaf.trim();
    if (!trimmed) return;

    const newName = parent ? `${parent}/${trimmed}` : trimmed;

    // Local conflict check: the new name (and any sub-label renames) must
    // not collide with an existing label that is NOT being renamed.
    if (newName !== label.name) {
      const oldPrefix = label.name + "/";
      const existingNames = new Set(allLabels.map((l) => l.name));
      const newNames = new Set<string>();
      newNames.add(newName);
      for (const l of allLabels) {
        if (l.name.startsWith(oldPrefix)) {
          const suffix = l.name.slice(oldPrefix.length);
          newNames.add(`${newName}/${suffix}`);
        }
      }
      for (const n of newNames) {
        if (
          n !== label.name &&
          !n.startsWith(oldPrefix) &&
          existingNames.has(n)
        ) {
          setError(`A label with the name "${n}" already exists.`);
          return;
        }
      }
    }

    setSaving(true);
    setError("");
    try {
      if (newName !== label.name) {
        await renameLabel(label.name, newName);
      }
      const newColor = color || null;
      if (newColor !== (label.color || null)) {
        await updateLabelColor(newName, newColor);
      }
      const newTextColor = textColor || null;
      if (newTextColor !== (label.text_color || null)) {
        await updateLabelTextColor(newName, newTextColor);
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
                <option key={c} value={c}>
                  {c}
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

          <div style={{ marginBottom: "0.75rem" }}>
            <label
              style={{
                display: "block",
                fontSize: "0.8rem",
                marginBottom: "0.25rem",
                color: "var(--text-secondary)",
              }}
            >
              Row text color
            </label>
            <RowTextColorPicker value={textColor} onChange={setTextColor} />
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
