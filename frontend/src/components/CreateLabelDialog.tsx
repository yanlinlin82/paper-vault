import { useState, useEffect, useCallback } from "react";
import { fetchLabels, createLabel } from "../api";
import type { LabelInfo } from "../types";

interface Props {
  onClose: () => void;
  onCreated: () => void;
}

export default function CreateLabelDialog({ onClose, onCreated }: Props) {
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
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
      onCreated();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to create label");
    } finally {
      setSaving(false);
    }
  }, [name, parent, onCreated, onClose]);

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "400px" }}>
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
              style={{ width: "100%", padding: "0.35rem 0.4rem", fontSize: "0.85rem" }}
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
              style={{ width: "100%", padding: "0.35rem 0.4rem", fontSize: "0.85rem", boxSizing: "border-box" }}
            />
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
