import { useState, useEffect, useRef } from "react";
import { chatProject, fetchProjectIndexStats } from "../api";

interface Props {
  project: string;
}

export default function ProjectChatPanel({ project }: Props) {
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [indexed, setIndexed] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetchProjectIndexStats(project).then((stats) => {
      setIndexed(stats.indexed);
    }).catch(() => {});
    inputRef.current?.focus();
  }, [project]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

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
      <div style={{ padding: "0.5rem 0.75rem", borderBottom: "1px solid var(--border-color)", fontWeight: 600, fontSize: "0.85rem" }}>
        Chat
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "0.5rem", display: "flex", flexDirection: "column", gap: "0.4rem" }}>
        {messages.length === 0 && !loading && (
          <div style={{ color: "var(--text-muted)", fontSize: "0.75rem", textAlign: "center", padding: "1rem" }}>
            Ask a question about the papers in this project.
            {!indexed && " Click \"Index\" in the project header to build the knowledge base first."}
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

      <div style={{ display: "flex", gap: "0.4rem", padding: "0.5rem", borderTop: "1px solid var(--border-color)" }}>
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
