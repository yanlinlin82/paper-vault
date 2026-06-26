import { useState, useEffect, useCallback } from "react";
import {
  fetchLabels,
  renameLabel,
  updateLabelColor,
  deleteLabel,
} from "../api";
import { labelColorClass, LABEL_COLOR_NAMES } from "../labelColors";
import type { LabelInfo } from "../types";

interface Props {
  onClose: () => void;
  onChanged: () => void;
}

export default function LabelManagerDialog({ onClose, onChanged }: Props) {
  const [labels, setLabels] = useState<LabelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchLabels();
      setLabels(data);
    } catch {
      setError("Failed to load labels");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleRename = async (oldName: string) => {
    const newName = editValue.trim();
    if (!newName || newName === oldName) {
      setEditing(null);
      return;
    }
    try {
      await renameLabel(oldName, newName);
      setEditing(null);
      await load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Rename failed");
    }
  };

  const handleDelete = async (name: string) => {
    try {
      await deleteLabel(name);
      await load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const handleColorChange = async (
    name: string,
    currentColor: string | null | undefined,
  ) => {
    const idx = currentColor
      ? LABEL_COLOR_NAMES.indexOf(currentColor as any)
      : -1;
    const nextIdx = (idx + 1) % LABEL_COLOR_NAMES.length;
    const nextColor = LABEL_COLOR_NAMES[nextIdx];
    try {
      await updateLabelColor(name, nextColor);
      await load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to update color");
    }
  };

  // Parse label name into parent path and leaf name
  const parseLabel = (fullName: string) => {
    const idx = fullName.lastIndexOf("/");
    if (idx === -1) return { parent: "", leaf: fullName };
    return { parent: fullName.slice(0, idx), leaf: fullName.slice(idx + 1) };
  };

  // Collect available parent candidates (all labels except self and its descendants)
  const getParentCandidates = (fullName: string): LabelInfo[] => {
    const prefix = fullName + "/";
    return labels.filter(
      (l) => l.name !== fullName && !l.name.startsWith(prefix),
    );
  };

  const handleParentChange = async (fullName: string, newParent: string) => {
    const { leaf } = parseLabel(fullName);
    const newName = newParent ? `${newParent}/${leaf}` : leaf;
    if (newName === fullName) return;
    try {
      await renameLabel(fullName, newName);
      await load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to change parent");
    }
  };

  // Sort labels: top-level first, then hierarchy
  const sorted = [...labels].sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "550px" }}
      >
        <div className="dialog-header">
          <h2>Manage Labels</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          {error && <div className="dialog-error">{error}</div>}

          {loading ? (
            <div
              style={{
                padding: "1rem",
                textAlign: "center",
                color: "var(--text-muted)",
              }}
            >
              Loading...
            </div>
          ) : labels.length === 0 ? (
            <div
              style={{
                padding: "1rem",
                textAlign: "center",
                color: "var(--text-muted)",
              }}
            >
              No labels yet.
            </div>
          ) : (
            <div
              style={{
                maxHeight: "400px",
                overflowY: "auto",
                border: "1px solid var(--border)",
                borderRadius: "4px",
              }}
            >
              {sorted.map((li) => {
                const isEditing = editing === li.name;
                const { parent, leaf } = parseLabel(li.name);
                const candidates = getParentCandidates(li.name);

                return (
                  <div
                    key={li.name}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.4rem",
                      padding: "0.4rem 0.5rem",
                      borderBottom: "1px solid var(--border)",
                      fontSize: "0.85rem",
                    }}
                  >
                    {/* Color dot — click to cycle */}
                    <span
                      className={`sidebar-label-dot ${labelColorClass(li.name, li.color)}`}
                      style={{ flexShrink: 0, cursor: "pointer" }}
                      onClick={() => handleColorChange(li.name, li.color)}
                      title="Click to change color"
                    />

                    {/* Parent dropdown */}
                    <select
                      value={parent}
                      onChange={(e) =>
                        handleParentChange(li.name, e.target.value)
                      }
                      style={{
                        fontSize: "0.78rem",
                        padding: "0.1rem 0.2rem",
                        maxWidth: "120px",
                        border: "1px solid var(--border)",
                        borderRadius: "3px",
                        background: "var(--bg-primary)",
                        color: "var(--text-secondary)",
                      }}
                      title="Change parent label"
                    >
                      <option value="">(top-level)</option>
                      {candidates.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>

                    {/* Name (inline editable) */}
                    {isEditing ? (
                      <input
                        type="text"
                        className="dialog-input"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleRename(li.name);
                          if (e.key === "Escape") setEditing(null);
                        }}
                        onBlur={() => handleRename(li.name)}
                        autoFocus
                        style={{
                          flex: 1,
                          padding: "0.2rem 0.4rem",
                          fontSize: "0.85rem",
                        }}
                      />
                    ) : (
                      <span
                        style={{ flex: 1, cursor: "pointer" }}
                        onClick={() => {
                          setEditing(li.name);
                          setEditValue(leaf);
                        }}
                        title="Click to rename"
                      >
                        {leaf}
                      </span>
                    )}

                    {/* Count */}
                    <span
                      style={{
                        color: "var(--text-muted)",
                        fontSize: "0.78rem",
                        whiteSpace: "nowrap",
                        minWidth: "2rem",
                        textAlign: "right",
                      }}
                    >
                      {li.count}
                    </span>

                    {/* Single delete */}
                    {!isEditing && (
                      <button
                        className="btn btn-small item-action-btn item-action-btn--danger"
                        onClick={() => {
                          if (
                            window.confirm(
                              `Delete label "${li.name}"?\n\nIt will be removed from all papers. Papers will not be deleted.`,
                            )
                          ) {
                            handleDelete(li.name);
                          }
                        }}
                        title="Delete label"
                        style={{
                          fontSize: "0.75rem",
                          padding: "0.1rem 0.4rem",
                        }}
                      >
                        &times;
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
