import { useState, useEffect, useCallback } from "react";
import { fetchLabels, createLabel, updateLabelColor } from "../api";
import { LABEL_COLOR_NAMES } from "../labelColors";
import type { LabelInfo } from "../types";

interface Props {
  onClose: () => void;
  onCreated: () => void;
  /** Pre-select this parent label. */
  initialParent?: string;
}

export default function CreateLabelDialog({
  onClose,
  onCreated,
  initialParent,
}: Props) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState(initialParent || "");
  const [color, setColor] = useState("blue");
  const [labels, setLabels] = useState<LabelInfo[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchLabels()
      .then((data) => setLabels(data))
      .catch(() => {});
  }, []);

  const handleCreate = useCallback(async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    setError("");
    try {
      const fullName = parent ? `${parent}/${trimmed}` : trimmed;
      await createLabel(fullName);
      if (color) {
        await updateLabelColor(fullName, color);
      }
      onCreated();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to create label");
    } finally {
      setSaving(false);
    }
  }, [name, parent, color, onCreated, onClose]);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "400px" }}
      >
        <div className="dialog-header">
          <h2>Create Label</h2>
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
              Parent label (optional)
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
              <option value="">(none — top-level label)</option>
              {labels.map((l) => (
                <option key={l.name} value={l.name}>
                  {l.name}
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
              Label name
            </label>
            <input
              type="text"
              className="dialog-input"
              placeholder="e.g. deep-learning"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
                if (e.key === "Escape") onClose();
              }}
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
              onClick={handleCreate}
              disabled={saving || !name.trim()}
            >
              {saving ? "Creating..." : "Create"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
