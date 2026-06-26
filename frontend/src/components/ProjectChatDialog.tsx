import { useState, useRef, useEffect } from "react";
import { chatProject, indexProject, fetchProjectIndexStats } from "../api";

interface Message {
  role: "user" | "assistant";
  content: string;
}

interface Props {
  project: string;
  onClose: () => void;
}

export default function ProjectChatDialog({ project, onClose }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [indexStats, setIndexStats] = useState<{ chunks: number; papers: number; indexed: boolean } | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [indexResult, setIndexResult] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    loadStats();
    inputRef.current?.focus();
  }, []);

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
      setIndexResult(
        `Indexed ${result.papers_indexed} papers, ${result.chunks_created} chunks created.`
      );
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
    if (e.key === "Escape") {
      onClose();
    }
  };

  const containerStyle: React.CSSProperties = {
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    background: "rgba(0,0,0,0.4)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    zIndex: 1000,
  };

  const dialogStyle: React.CSSProperties = {
    background: "var(--bg-primary)",
    border: "1px solid var(--border-color)",
    borderRadius: 8,
    width: 600,
    maxWidth: "90vw",
    maxHeight: "80vh",
    display: "flex",
    flexDirection: "column",
    boxShadow: "0 8px 32px rgba(0,0,0,0.3)",
  };

  const headerStyle: React.CSSProperties = {
    padding: "12px 16px",
    borderBottom: "1px solid var(--border-color)",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    fontWeight: 600,
    fontSize: 14,
  };

  const messagesStyle: React.CSSProperties = {
    flex: 1,
    overflowY: "auto",
    padding: 12,
    display: "flex",
    flexDirection: "column",
    gap: 8,
    minHeight: 200,
  };

  const bubbleStyle = (role: "user" | "assistant"): React.CSSProperties => ({
    maxWidth: "80%",
    padding: "8px 12px",
    borderRadius: 8,
    fontSize: 13,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
    background: role === "user" ? "var(--accent)" : "var(--bg-tertiary)",
    color: role === "user" ? "#fff" : "var(--text-primary)",
    alignSelf: role === "user" ? "flex-end" : "flex-start",
  });

  const inputContainerStyle: React.CSSProperties = {
    display: "flex",
    gap: 8,
    padding: "8px 12px",
    borderTop: "1px solid var(--border-color)",
  };

  const inputStyle: React.CSSProperties = {
    flex: 1,
    padding: "6px 10px",
    borderRadius: 4,
    border: "1px solid var(--border-color)",
    background: "var(--input-bg)",
    color: "var(--text-primary)",
    fontSize: 13,
    outline: "none",
  };

  const btnStyle: React.CSSProperties = {
    padding: "6px 14px",
    borderRadius: 4,
    border: "none",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 600,
  };

  return (
    <div style={containerStyle} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div style={dialogStyle}>
        <div style={headerStyle}>
          <span>Project: {project}</span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {indexStats && (
              <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                {indexStats.indexed
                  ? `${indexStats.papers} papers indexed`
                  : "Not indexed"}
              </span>
            )}
            <button
              style={{ ...btnStyle, background: "var(--bg-tertiary)", color: "var(--text-primary)" }}
              onClick={handleIndex}
              disabled={indexing}
            >
              {indexing ? "Indexing..." : "Index"}
            </button>
            <button
              style={{ ...btnStyle, background: "transparent", color: "var(--text-secondary)", fontSize: 16, lineHeight: 1 }}
              onClick={onClose}
            >
              &times;
            </button>
          </div>
        </div>

        {indexResult && (
          <div style={{ padding: "6px 12px", fontSize: 12, color: "var(--text-secondary)", background: "var(--bg-tertiary)", borderBottom: "1px solid var(--border-color)" }}>
            {indexResult}
          </div>
        )}

        <div style={messagesStyle}>
          {messages.length === 0 && !loading && (
            <div style={{ color: "var(--text-muted)", fontSize: 12, textAlign: "center", padding: 20 }}>
              Ask a question about the papers in this project.
              {indexStats && !indexStats.indexed && ' Click "Index" first to build the knowledge base.'}
            </div>
          )}
          {messages.map((msg, i) => (
            <div key={i} style={bubbleStyle(msg.role)}>
              {msg.content}
            </div>
          ))}
          {loading && (
            <div style={{ ...bubbleStyle("assistant"), opacity: 0.6 }}>
              Thinking...
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        <div style={inputContainerStyle}>
          <input
            ref={inputRef}
            style={inputStyle}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question about this project..."
            disabled={loading}
          />
          <button
            style={{ ...btnStyle, background: "var(--accent)", color: "#fff" }}
            onClick={handleSend}
            disabled={loading || !input.trim()}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
