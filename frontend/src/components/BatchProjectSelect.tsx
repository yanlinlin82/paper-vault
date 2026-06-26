import { useState, useEffect } from "react";
import type { ProjectInfo } from "../types";
import { fetchProjects, addPaperProject } from "../api";

interface Props {
  paperKeys: string[];
  onDone: () => void;
  onClose: () => void;
}

export default function BatchProjectSelect({
  paperKeys,
  onDone,
  onClose,
}: Props) {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchProjects()
      .then(setProjects)
      .catch(() => {});
  }, []);

  const handleSelect = async (project: string) => {
    setLoading(true);
    try {
      for (const key of paperKeys) {
        await addPaperProject(key, project);
      }
      onDone();
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  };

  const dropdownStyle: React.CSSProperties = {
    position: "absolute",
    top: "100%",
    right: 0,
    zIndex: 100,
    background: "var(--bg-primary)",
    border: "1px solid var(--border-color)",
    borderRadius: 6,
    boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
    minWidth: 160,
    maxHeight: 240,
    overflowY: "auto",
    padding: "4px 0",
  };

  const itemStyle: React.CSSProperties = {
    padding: "6px 12px",
    cursor: "pointer",
    fontSize: 12,
    color: "var(--text-primary)",
    display: "flex",
    alignItems: "center",
    gap: 6,
    border: "none",
    background: "none",
    width: "100%",
    textAlign: "left",
  };

  return (
    <div style={dropdownStyle}>
      <div
        style={{
          padding: "6px 12px",
          fontSize: 10,
          fontWeight: 600,
          color: "var(--text-muted)",
          textTransform: "uppercase",
          letterSpacing: "0.5px",
        }}
      >
        Add to project ({paperKeys.length} papers)
      </div>
      {projects.length === 0 && (
        <div
          style={{
            padding: "12px",
            fontSize: 11,
            color: "var(--text-muted)",
            textAlign: "center",
          }}
        >
          No projects yet
        </div>
      )}
      {projects.map((proj) => (
        <button
          key={proj.name}
          style={itemStyle}
          onClick={() => handleSelect(proj.name)}
          disabled={loading}
          onMouseEnter={(e) => {
            (e.currentTarget as HTMLElement).style.background =
              "var(--bg-hover)";
          }}
          onMouseLeave={(e) => {
            (e.currentTarget as HTMLElement).style.background = "none";
          }}
        >
          <span
            style={{
              display: "inline-block",
              width: 6,
              height: 6,
              borderRadius: 1,
              background: "var(--accent)",
              opacity: 0.7,
            }}
          />
          {proj.name}
          <span style={{ marginLeft: "auto", fontSize: 10, color: "var(--text-muted)" }}>
            {proj.count}
          </span>
        </button>
      ))}
      <div style={{ borderTop: "1px solid var(--border-color)", margin: "4px 0" }} />
      <button
        style={{ ...itemStyle, color: "var(--danger)" }}
        onClick={onClose}
      >
        Cancel
      </button>
    </div>
  );
}
