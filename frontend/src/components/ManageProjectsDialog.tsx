import { useState, useEffect } from "react";
import { fetchProjects, renameProject, deleteProject } from "../api";
import type { ProjectInfo } from "../types";

interface Props {
  onClose: () => void;
  onChanged: () => void;
}

export default function ManageProjectsDialog({ onClose, onChanged }: Props) {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filterText, setFilterText] = useState("");
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");

  const load = () => {
    setLoading(true);
    setError("");
    fetchProjects()
      .then((data) => {
        setProjects(data);
      })
      .catch((err) => {
        console.error("ManageProjects: failed to fetch projects", err);
        setError("Failed to load projects");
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
      await deleteProject(name);
      load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const handleRename = async (oldName: string, newName: string) => {
    if (!newName.trim() || newName.trim() === oldName) {
      setEditingName(null);
      return;
    }
    try {
      await renameProject(oldName, newName.trim());
      setEditingName(null);
      load();
      onChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Rename failed");
    }
  };

  const sorted = [...projects]
    .filter(
      (p) =>
        !filterText || p.name.toLowerCase().includes(filterText.toLowerCase()),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  if (error) {
    return (
      <div className="dialog-overlay" onClick={onClose}>
        <div
          className="dialog"
          onClick={(e) => e.stopPropagation()}
          style={{ maxWidth: "500px" }}
        >
          <div className="dialog-header">
            <h2>Manage Projects</h2>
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
          <h2>Manage Projects</h2>
          <button className="dialog-close" onClick={onClose}>
            &times;
          </button>
        </div>
        <div className="dialog-body">
          {!loading && (
            <input
              type="search"
              placeholder="Filter projects..."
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
          ) : projects.length === 0 ? (
            <div
              style={{
                padding: "1rem",
                textAlign: "center",
                color: "var(--text-muted)",
              }}
            >
              No projects yet.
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
              {sorted.map((proj) => (
                <div
                  key={proj.name}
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
                    style={{
                      display: "inline-block",
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: "var(--accent)",
                      opacity: 0.7,
                      flexShrink: 0,
                    }}
                  />

                  {editingName === proj.name ? (
                    <input
                      type="text"
                      value={editValue}
                      onChange={(e) => setEditValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          handleRename(proj.name, editValue);
                        }
                        if (e.key === "Escape") {
                          setEditingName(null);
                        }
                      }}
                      autoFocus
                      style={{
                        flex: 1,
                        padding: "0.15rem 0.3rem",
                        fontSize: "0.85rem",
                        border: "1px solid var(--border-color)",
                        borderRadius: "3px",
                        background: "var(--input-bg)",
                        color: "var(--text-primary)",
                        outline: "none",
                      }}
                    />
                  ) : (
                    <span
                      style={{
                        flex: 1,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {proj.name}
                      {proj.description && (
                        <span
                          style={{
                            color: "var(--text-muted)",
                            fontSize: "0.78rem",
                            marginLeft: "0.5rem",
                          }}
                        >
                          &mdash; {proj.description}
                        </span>
                      )}
                    </span>
                  )}

                  <span
                    style={{
                      color: "var(--text-muted)",
                      fontSize: "0.78rem",
                      whiteSpace: "nowrap",
                      minWidth: "2rem",
                      textAlign: "right",
                    }}
                  >
                    {proj.count}
                  </span>

                  <button
                    className="btn btn-small"
                    onClick={() => {
                      setEditingName(proj.name);
                      setEditValue(proj.name);
                    }}
                    title="Rename project"
                    style={{ fontSize: "0.75rem", padding: "0.1rem 0.4rem" }}
                  >
                    &#9998;
                  </button>

                  <button
                    className="btn btn-small item-action-btn item-action-btn--danger"
                    onClick={() => {
                      if (
                        window.confirm(
                          `Delete project "${proj.name}"?\n\nIt will be removed from all papers. Papers will not be deleted.`,
                        )
                      ) {
                        handleDelete(proj.name);
                      }
                    }}
                    title="Delete project"
                    style={{ fontSize: "0.75rem", padding: "0.1rem 0.4rem" }}
                  >
                    &times;
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
