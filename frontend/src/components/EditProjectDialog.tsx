import { useState, useCallback } from "react";
import { updateProject } from "../api";
import { LABEL_COLOR_NAMES } from "../labelColors";

interface Props {
  project: { name: string; description: string; color?: string };
  onClose: () => void;
  onSaved: () => void;
}

const PROJECT_COLORS = [...LABEL_COLOR_NAMES];

export default function EditProjectDialog({ project, onClose, onSaved }: Props) {
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [color, setColor] = useState(project.color || "orange");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = useCallback(async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    setError("");
    try {
      await updateProject(project.name, {
        new_name: trimmed !== project.name ? trimmed : undefined,
        description: description !== project.description ? description : undefined,
        color: color !== (project.color || "orange") ? color : undefined,
      });
      onSaved();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to update project");
    } finally {
      setSaving(false);
    }
  }, [name, description, color, project, onSaved, onClose]);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "420px" }}
      >
        <div className="dialog-header">
          <h2>Edit Project</h2>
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
              Project name <span style={{ color: "var(--danger)" }}>*</span>
            </label>
            <input
              type="text"
              className="dialog-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave();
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
            <div
              className="label-color-picker"
              style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}
            >
              {PROJECT_COLORS.map((c) => (
                <button
                  key={c}
                  className={`label-color-swatch label-color-${c} ${color === c ? "label-color-swatch-selected" : ""}`}
                  onClick={() => setColor(c)}
                  title={c}
                  style={{
                    width: "22px",
                    height: "22px",
                    borderRadius: "50%",
                    border:
                      color === c
                        ? "2px solid var(--text)"
                        : "2px solid transparent",
                    cursor: "pointer",
                    padding: 0,
                  }}
                />
              ))}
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
              Description (optional)
            </label>
            <textarea
              className="dialog-input"
              placeholder="Brief description of this research project..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              style={{
                width: "100%",
                padding: "0.35rem 0.4rem",
                fontSize: "0.85rem",
                boxSizing: "border-box",
                resize: "vertical",
                fontFamily: "inherit",
              }}
            />
          </div>

          <div className="dialog-actions">
            <button className="btn btn-small btn-cancel" onClick={onClose}>
              Cancel
            </button>
            <button
              className="btn btn-small btn-primary"
              onClick={handleSave}
              disabled={saving || !name.trim()}
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
