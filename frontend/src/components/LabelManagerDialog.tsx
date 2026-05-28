import { useState, useEffect, useCallback } from "react";
import { fetchLabels, renameLabel, deleteLabel } from "../api";
import { labelColorClass } from "../labelColors";
import type { LabelInfo } from "../types";

interface Props {
  onClose: () => void;
  onChanged: () => void;
}

export default function LabelManagerDialog({ onClose, onChanged }: Props) {
  const [labels, setLabels] = useState<LabelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [checked, setChecked] = useState<Set<string>>(new Set());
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
      setChecked((prev) => {
        const next = new Set(prev);
        next.delete(name);
        return next;
      });
      await load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const handleDeleteSelected = async () => {
    if (checked.size === 0) return;
    const confirmed = window.confirm(
      `Delete ${checked.size} label${checked.size > 1 ? "s" : ""}?\n\n` +
        "Labels will be removed from all papers. The papers themselves will not be deleted.",
    );
    if (!confirmed) return;

    for (const name of checked) {
      try {
        await deleteLabel(name);
      } catch (e: unknown) {
        setError(
          e instanceof Error ? e.message : `Failed to delete "${name}"`,
        );
      }
    }
    setChecked(new Set());
    await load();
    onChanged();
  };

  const handleCheck = (name: string, isChecked: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (isChecked) next.add(name);
      else next.delete(name);
      return next;
    });
  };

  const handleCheckAll = (isChecked: boolean) => {
    if (isChecked) {
      setChecked(new Set(labels.map((l) => l.name)));
    } else {
      setChecked(new Set());
    }
  };

  const allChecked =
    labels.length > 0 && checked.size === labels.length;

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "550px" }}>
        <div className="dialog-header">
          <h2>Manage Labels</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          {error && <div className="dialog-error">{error}</div>}

          {loading ? (
            <div style={{ padding: "1rem", textAlign: "center", color: "var(--text-muted)" }}>
              Loading...
            </div>
          ) : labels.length === 0 ? (
            <div style={{ padding: "1rem", textAlign: "center", color: "var(--text-muted)" }}>
              No labels yet.
            </div>
          ) : (
            <>
              {/* Toolbar */}
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: "0.5rem",
                }}
              >
                <label
                  style={{
                    fontSize: "0.8rem",
                    display: "flex",
                    alignItems: "center",
                    gap: "0.3rem",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => handleCheckAll(e.target.checked)}
                  />
                  Select all ({labels.length})
                </label>
                {checked.size > 0 && (
                  <button
                    className="btn btn-small btn-danger"
                    onClick={handleDeleteSelected}
                  >
                    Delete ({checked.size})
                  </button>
                )}
              </div>

              {/* Label list */}
              <div
                style={{
                  maxHeight: "350px",
                  overflowY: "auto",
                  border: "1px solid var(--border)",
                  borderRadius: "4px",
                }}
              >
                {labels.map((li) => {
                  const isEditing = editing === li.name;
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
                      {/* Checkbox */}
                      <input
                        type="checkbox"
                        checked={checked.has(li.name)}
                        onChange={(e) => handleCheck(li.name, e.target.checked)}
                      />

                      {/* Color dot */}
                      <span
                        className={`sidebar-label-dot ${labelColorClass(li.name)}`}
                        style={{ flexShrink: 0 }}
                      />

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
                          style={{ flex: 1, padding: "0.2rem 0.4rem", fontSize: "0.85rem" }}
                        />
                      ) : (
                        <span
                          style={{ flex: 1, cursor: "pointer" }}
                          onDoubleClick={() => {
                            setEditing(li.name);
                            setEditValue(li.name);
                          }}
                          title="Double-click to rename"
                        >
                          {li.name}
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
                          style={{ fontSize: "0.75rem", padding: "0.1rem 0.4rem" }}
                        >
                          &times;
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
