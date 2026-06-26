import { useState, useEffect } from "react";
import { fetchProjects, fetchProjectIndexStats, indexProject } from "../api";
import type { ProjectInfo } from "../types";

interface Props {
  project: string;
}

export default function ProjectBanner({ project }: Props) {
  const [info, setInfo] = useState<ProjectInfo | null>(null);
  const [indexStats, setIndexStats] = useState<{ chunks: number; papers: number; indexed: boolean } | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [indexResult, setIndexResult] = useState<string | null>(null);

  useEffect(() => {
    fetchProjects().then((data) => {
      const found = data.find((p) => p.name === project);
      if (found) setInfo(found);
    }).catch(() => {});
    loadStats();
  }, [project]);

  const loadStats = async () => {
    try {
      const stats = await fetchProjectIndexStats(project);
      setIndexStats(stats);
    } catch {
      setIndexStats(null);
    }
  };

  const handleIndex = async () => {
    setIndexing(true);
    setIndexResult(null);
    try {
      const result = await indexProject(project);
      setIndexResult(`Indexed ${result.papers_indexed} papers, ${result.chunks_created} chunks.`);
      await loadStats();
    } catch (e: unknown) {
      setIndexResult(`Error: ${e instanceof Error ? e.message : "Unknown error"}`);
    } finally {
      setIndexing(false);
    }
  };

  return (
    <div
      style={{
        padding: "0.5rem 1rem",
        borderBottom: "1px solid var(--border-color)",
        background: "var(--bg-secondary)",
        display: "flex",
        alignItems: "center",
        gap: "0.75rem",
        flexShrink: 0,
      }}
    >
      <span
        style={{
          display: "inline-block",
          width: 10,
          height: 10,
          borderRadius: 2,
          background: "var(--accent)",
          opacity: 0.7,
          flexShrink: 0,
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <strong style={{ fontSize: "0.85rem", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {info?.name || project}
          </strong>
          {indexStats && (
            <span style={{ fontSize: "0.7rem", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
              {indexStats.indexed
                ? `${indexStats.papers} papers, ${indexStats.chunks} chunks`
                : "Not indexed"}
            </span>
          )}
          <button
            className="btn btn-small"
            onClick={handleIndex}
            disabled={indexing}
            style={{ fontSize: "0.7rem", whiteSpace: "nowrap" }}
          >
            {indexing ? "Indexing..." : "Index"}
          </button>
        </div>
        {info?.description && (
          <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: "0.15rem" }}>
            {info.description}
          </div>
        )}
        {indexResult && (
          <div style={{ fontSize: "0.7rem", color: "var(--text-secondary)", marginTop: "0.15rem" }}>
            {indexResult}
          </div>
        )}
      </div>
    </div>
  );
}
