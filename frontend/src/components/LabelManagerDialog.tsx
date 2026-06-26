import { useState, useEffect } from "react";
import { fetchLabels, deleteLabel } from "../api";
import { labelColorClass } from "../labelColors";
import type { LabelInfo } from "../types";
import EditLabelDialog from "./EditLabelDialog";

interface Props {
  onClose: () => void;
  onChanged: () => void;
}

export default function LabelManagerDialog({ onClose, onChanged }: Props) {
  const [labels, setLabels] = useState<LabelInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editTarget, setEditTarget] = useState<LabelInfo | null>(null);
  const [filterText, setFilterText] = useState("");

  const load = () => {
    setLoading(true);
    setError("");
    fetchLabels()
      .then((data) => {
        setLabels(data);
      })
      .catch((err) => {
        console.error("LabelManager: failed to fetch labels", err);
        setError("Failed to load labels");
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    load();
  }, []);

  const handleDelete = async (name: string) => {
    try {
      await deleteLabel(name);
      load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const handleEditSave = async () => {
    load();
    onChanged();
  };

  const sorted = [...labels]
    .filter(
      (l) =>
        !filterText || l.name.toLowerCase().includes(filterText.toLowerCase()),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  if (error) {
    return (
      <div className="dialog-overlay" onClick={onClose}>
        <div
          className="dialog"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: "400px" }}
        >
          <div className="dialog-header">
            <h2>Manage Labels</h2>
            <button className="dialog-close" onClick={onClose}>
              &times;
            </button>
          </div>
          <div className="dialog-body">
            <div className="dialog-error">{error}</div>
            <div className="dialog-actions">
              <button className="btn btn-small" onClick={load}>
                Retry
              </button>
              <button className="btn btn-small btn-cancel" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div
        className="dialog"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: "500px" }}
      >
        <div className="dialog-header">
          <h2>Manage Labels</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          {!loading && (
            <input
              type="search"
              placeholder="Filter labels..."
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              style={{
                width: "100%",
                padding: "0.35rem 0.4rem",
                fontSize: "0.85rem",
                border: "1px solid var(--border-color)",
                borderRadius: "4px",
                background: "var(--bg-primary)",
                color: "var(--text-primary)",
                outline: "none",
                boxSizing: "border-box",
                marginBottom: "0.5rem",
              }}
            />
          )}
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
                const idx = li.name.lastIndexOf("/");
                const leaf = idx === -1 ? li.name : li.name.slice(idx + 1);
                const parentPath = idx === -1 ? "" : li.name.slice(0, idx);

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
                    <span
                      className={`sidebar-label-dot ${labelColorClass(li.name, li.color)}`}
                      style={{ flexShrink: 0 }}
                    />

                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {parentPath && (
                        <span
                          style={{
                            color: "var(--text-muted)",
                            fontSize: "0.78rem",
                          }}
                        >
                          {parentPath}/
                        </span>
                      )}
                      <span>{leaf}</span>
                    </span>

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

                    <button
                      className="btn btn-small"
                      onClick={() => setEditTarget(li)}
                      title="Edit label"
                      style={{ fontSize: "0.75rem", padding: "0.1rem 0.4rem" }}
                    >
                      &#9998;
                    </button>

                    <button
                      className="btn btn-small item-action-btn item-action-btn--danger"
                      onClick={() => {
                        if (
                          window.confirm(
                            `Delete label "${li.name}" and all its sub-labels?\n\nThey will be removed from all papers. Papers will not be deleted.`,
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
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {editTarget && (
        <EditLabelDialog
          label={editTarget}
          allLabels={labels}
          onSave={handleEditSave}
          onClose={() => setEditTarget(null)}
        />
      )}
    </div>
  );
}
