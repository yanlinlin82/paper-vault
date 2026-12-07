import { useState, useEffect, useMemo } from "react";
import {
  createLabel,
  renameLabel,
  updateLabelColor,
  updateLabelTextColor,
  fetchLabels,
} from "../api";
import { LABEL_COLOR_NAMES } from "../labelColors";
import RowTextColorPicker from "./RowTextColorPicker";
import type { LabelInfo } from "../types";

interface Props {
  mode: "create" | "edit";
  /** For edit mode — the label being edited. */
  label?: LabelInfo;
  /** All existing labels (for candidate generation and conflict check). */
  allLabels?: LabelInfo[];
  /** For create mode — pre-select this parent label. */
  initialParent?: string;
  onClose: () => void;
  onSaved: () => void;
}

export default function LabelFormDialog({
  mode,
  label,
  allLabels: allLabelsProp,
  initialParent,
  onClose,
  onSaved,
}: Props) {
  // ── Initial values ────────────────────────────────────────
  const editParent =
    label && label.name.includes("/")
      ? label.name.slice(0, label.name.lastIndexOf("/"))
      : "";
  const editLeaf = label
    ? label.name.slice(label.name.lastIndexOf("/") + 1)
    : "";

  const [parent, setParent] = useState(
    mode === "create" ? initialParent || "" : editParent,
  );
  const [leafName, setLeafName] = useState(mode === "create" ? "" : editLeaf);
  const [color, setColor] = useState(
    mode === "create" ? "blue" : label?.color || "",
  );
  // Row-text colour: paints the paper list rows of the papers carrying this
  // label.  Empty means "badge only" (the default).
  const [textColor, setTextColor] = useState(label?.text_color || "");
  const [fetchedLabels, setFetchedLabels] = useState<LabelInfo[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Fetch labels on mount for create mode
  useEffect(() => {
    if (mode === "create") {
      fetchLabels()
        .then(setFetchedLabels)
        .catch(() => {});
    }
  }, [mode]);

  // All labels for the parent dropdown
  const allLabels =
    mode === "edit" && allLabelsProp ? allLabelsProp : fetchedLabels;

  // ── Candidate computation ─────────────────────────────────
  const candidates: string[] = useMemo(() => {
    // Include both explicit labels and implicit ancestor paths
    const ancestorSet = new Set<string>();
    for (const l of allLabels) {
      const parts = l.name.split("/");
      for (let i = 1; i < parts.length; i++) {
        ancestorSet.add(parts.slice(0, i).join("/"));
      }
    }
    const result = new Set<string>(allLabels.map((l) => l.name));
    for (const n of ancestorSet) {
      result.add(n);
    }

    if (mode === "edit" && label) {
      // Exclude self and descendants
      const editPrefix = label.name + "/";
      for (const n of [...result]) {
        if (n === label.name || n.startsWith(editPrefix)) {
          result.delete(n);
        }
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
  }, [mode, allLabels, label]);

  // ── Save / Create ─────────────────────────────────────────
  const handleSave = async () => {
    const trimmed = leafName.trim();
    if (!trimmed) return;

    const fullName = parent ? `${parent}/${trimmed}` : trimmed;
    setError("");

    if (mode === "edit" && label && fullName !== label.name) {
      // Local conflict check (edit mode only)
      const oldPrefix = label.name + "/";
      const existingNames = new Set(allLabels.map((l) => l.name));
      const newNames = new Set<string>();
      newNames.add(fullName);
      for (const l of allLabels) {
        if (l.name.startsWith(oldPrefix)) {
          const suffix = l.name.slice(oldPrefix.length);
          newNames.add(`${fullName}/${suffix}`);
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
    try {
      if (mode === "create") {
        await createLabel(fullName);
        if (color) {
          await updateLabelColor(fullName, color);
        }
        if (textColor) {
          await updateLabelTextColor(fullName, textColor);
        }
      } else {
        const targetName =
          label && fullName !== label.name
            ? fullName
            : (label?.name ?? trimmed);
        if (label && fullName !== label.name) {
          await renameLabel(label.name, fullName);
        }
        const newColor = color || null;
        if (newColor !== ((label?.color || null) as string | null)) {
          await updateLabelColor(targetName, newColor);
        }
        const newTextColor = textColor || null;
        if (newTextColor !== ((label?.text_color || null) as string | null)) {
          await updateLabelTextColor(targetName, newTextColor);
        }
      }
      onSaved();
      onClose();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") handleSave();
    if (e.key === "Escape") onClose();
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "400px" }}
      >
        <div className="dialog-header">
          <h2>{mode === "create" ? "Create Label" : "Edit Label"}</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          {error && <div className="dialog-error">{error}</div>}

          {/* Parent label — always at top */}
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

          {/* Name */}
          <div style={{ marginBottom: "0.75rem" }}>
            <label
              style={{
                display: "block",
                fontSize: "0.8rem",
                marginBottom: "0.25rem",
                color: "var(--text-secondary)",
              }}
            >
              {mode === "create" ? "Label name" : "Name"}
            </label>
            <input
              type="text"
              className="dialog-input"
              placeholder={mode === "create" ? "e.g. deep-learning" : undefined}
              value={leafName}
              onChange={(e) => setLeafName(e.target.value)}
              onKeyDown={handleKeyDown}
              autoFocus
              style={{
                width: "100%",
                padding: "0.35rem 0.4rem",
                fontSize: "0.85rem",
                boxSizing: "border-box",
              }}
            />
          </div>

          {/* Color */}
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

          {/* Row text color */}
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
              disabled={saving || !leafName.trim()}
            >
              {saving ? "Saving..." : mode === "create" ? "Create" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
