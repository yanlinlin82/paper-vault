import { useState, useEffect, useRef } from "react";
import { fetchProjects, fetchProjectIndexStats, indexProject, chatProject } from "../api";
import type { ProjectInfo } from "../types";

interface Props {
  project: string;
}

export default function ProjectPanel({ project }: Props) {
  const [info, setInfo] = useState<ProjectInfo | null>(null);
  const [indexStats, setIndexStats] = useState<{ chunks: number; papers: number; indexed: boolean } | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [indexResult, setIndexResult] = useState<string | null>(null);
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchProjects().then((data) => {
      const found = data.find((p) => p.name === project);
      if (found) setInfo(found);
    }).catch(() => {});
    loadStats();
  }, [project]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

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

  const handleSend = async () => {
    const question = input.trim();
    if (!question || loading) return;
    setInput("");
    setMessages((prev) => [...prev, { role: "user", content: question }]);
    setLoading(true);
    try {
      const answer = await chatProject(project, question);
      setMessages((prev) => [...prev, { role: "assistant", content: answer }]);
    } catch (e: unknown) {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: `Error: ${e instanceof Error ? e.message : "Unknown error"}` },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div
      className="inbox-detail-content"
      style={{ display: "flex", flexDirection: "column", height: "100%" }}
    >
      {/* Project info header */}
      <div style={{ padding: "0 0 0.75rem", borderBottom: "1px solid var(--border-color)" }}>
        <h3 style={{ margin: 0, fontSize: "1rem", display: "flex", alignItems: "center", gap: "0.4rem" }}>
          <span style={{
            display: "inline-block", width: 10, height: 10, borderRadius: 2,
            background: "var(--accent)", opacity: 0.7, flexShrink: 0,
          }} />
          {info?.name || project}
        </h3>
        {info?.description && (
          <p style={{ margin: "0.25rem 0 0", fontSize: "0.8rem", color: "var(--text-muted)" }}>
            {info.description}
          </p>
        )}
        <div style={{ marginTop: "0.4rem", display: "flex", gap: "0.4rem", alignItems: "center" }}>
          {indexStats && (
            <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
              {indexStats.indexed
                ? `${indexStats.papers} papers, ${indexStats.chunks} chunks`
                : "Not indexed"}
            </span>
          )}
          <button
            className="btn btn-small"
            onClick={handleIndex}
            disabled={indexing}
            style={{ fontSize: "0.7rem" }}
          >
            {indexing ? "Indexing..." : "Index"}
          </button>
        </div>
        {indexResult && (
          <div style={{ marginTop: "0.3rem", fontSize: "0.75rem", color: "var(--text-secondary)" }}>
            {indexResult}
          </div>
        )}
      </div>

      {/* Chat messages */}
      <div style={{ flex: 1, overflowY: "auto", padding: "0.5rem 0", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
        {messages.length === 0 && !loading && (
          <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", textAlign: "center", padding: "1rem" }}>
            Ask a question about the papers in this project.
            {indexStats && !indexStats.indexed && ' Click "Index" first to build the knowledge base.'}
          </div>
        )}
        {messages.map((msg, i) => (
          <div
            key={i}
            style={{
              maxWidth: "85%",
              padding: "0.4rem 0.6rem",
              borderRadius: 6,
              fontSize: "0.8rem",
              lineHeight: 1.4,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              background: msg.role === "user" ? "var(--accent)" : "var(--bg-tertiary)",
              color: msg.role === "user" ? "#fff" : "var(--text-primary)",
              alignSelf: msg.role === "user" ? "flex-end" : "flex-start",
            }}
          >
            {msg.content}
          </div>
        ))}
        {loading && (
          <div style={{
            maxWidth: "85%", padding: "0.4rem 0.6rem", borderRadius: 6,
            fontSize: "0.8rem", background: "var(--bg-tertiary)",
            color: "var(--text-primary)", alignSelf: "flex-start", opacity: 0.6,
          }}>
            Thinking...
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Chat input */}
      <div style={{ display: "flex", gap: "0.4rem", paddingTop: "0.4rem", borderTop: "1px solid var(--border-color)" }}>
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask about this project..."
          disabled={loading}
          style={{
            flex: 1,
            padding: "0.3rem 0.5rem",
            fontSize: "0.8rem",
            border: "1px solid var(--border-color)",
            borderRadius: 4,
            background: "var(--input-bg)",
            color: "var(--text-primary)",
            outline: "none",
          }}
        />
        <button
          className="btn btn-small btn-primary"
          onClick={handleSend}
          disabled={loading || !input.trim()}
          style={{ fontSize: "0.75rem" }}
        >
          Send
        </button>
      </div>
    </div>
  );
}
