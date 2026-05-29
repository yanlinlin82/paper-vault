import { useState, useEffect, useRef, type FormEvent } from "react";
import { marked } from "marked";
import type { Paper } from "../types";
import {
  fetchAiConfig,
  fetchAiData,
  summarizePaper,
  chatAboutPaper,
} from "../api";

function md(text: string): { __html: string } {
  return { __html: marked.parse(text, { async: false }) as string };
}

function MdBlock({ text }: { text: string }) {
  return <div className="ai-md" dangerouslySetInnerHTML={md(text)} />;
}

interface Props {
  paper: Paper;
}

/* ── Summary & Chat ──────────────────────────────────────────── */

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function SummaryChatTab({
  paper,
  persistedData,
  onDataChange,
}: {
  paper: Paper;
  persistedData: Record<string, unknown>;
  onDataChange: () => void;
}) {
  const cachedSummary = persistedData.summary as { result: string } | undefined;
  const cachedChat = persistedData.chat as
    | { messages: ChatMessage[] }
    | undefined;

  const [summary, setSummary] = useState<string | null>(
    cachedSummary?.result ?? null,
  );
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState("");

  const [messages, setMessages] = useState<ChatMessage[]>(
    cachedChat?.messages ?? [],
  );
  const [question, setQuestion] = useState("");
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState("");

  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSummarize = async () => {
    setSummaryLoading(true);
    setSummaryError("");
    try {
      const data = await summarizePaper({
        key: paper.key,
        title: paper.title || "",
        abstract: paper.abstract || "",
      });
      setSummary(data.summary);
      onDataChange();
    } catch (e: unknown) {
      setSummaryError(e instanceof Error ? e.message : "Summarization failed");
    } finally {
      setSummaryLoading(false);
    }
  };

  const handleSendQuestion = async (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q || chatLoading) return;

    setQuestion("");
    setChatError("");
    const userMsg: ChatMessage = { role: "user", content: q };
    setMessages((prev) => [...prev, userMsg]);
    setChatLoading(true);

    try {
      const history = messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
      const data = await chatAboutPaper({
        key: paper.key,
        title: paper.title || "",
        abstract: paper.abstract || "",
        history,
        question: q,
      });
      const assistantMsg: ChatMessage = {
        role: "assistant",
        content: data.answer,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      onDataChange();
    } catch (e: unknown) {
      setChatError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setChatLoading(false);
    }
  };

  return (
    <div className="ai-panel-section">
      {/* Summary */}
      <div className="ai-summary-card">
        <h3 className="ai-summary-title">Summary</h3>
        {!summary && !summaryLoading && (
          <button className="btn btn-primary" onClick={handleSummarize}>
            Generate Summary
          </button>
        )}
        {summaryLoading && (
          <p className="ai-panel-muted">
            <span className="spinner" /> Generating summary...
          </p>
        )}
        {summaryError && <div className="ai-panel-error">{summaryError}</div>}
        {summary && (
          <>
            <div className="ai-summary-content">
              <MdBlock text={summary} />
            </div>
            <button
              className="btn btn-secondary"
              onClick={handleSummarize}
              disabled={summaryLoading}
              style={{ marginTop: "8px" }}
            >
              {summaryLoading && <span className="spinner" />}
              {summaryLoading ? "Generating..." : "Re-generate"}
            </button>
          </>
        )}
      </div>

      {/* Chat */}
      <div className="ai-chat-section">
        <h3 className="ai-chat-title">Ask Questions</h3>
        <p className="ai-panel-desc">
          Ask follow-up questions about this paper. Conversation history is
          preserved.
        </p>

        {messages.length === 0 && !chatError && (
          <p className="ai-panel-muted">No questions yet.</p>
        )}

        {messages.length > 0 && (
          <div className="ai-chat-messages">
            {messages.map((msg, i) => (
              <div key={i} className={`ai-chat-msg ai-chat-msg--${msg.role}`}>
                <div className="ai-chat-msg-label">
                  {msg.role === "user" ? "You" : "AI"}
                </div>
                <div className="ai-chat-msg-content">
                  <MdBlock text={msg.content} />
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>
        )}

        {chatError && <div className="ai-panel-error">{chatError}</div>}

        <form className="ai-chat-input-row" onSubmit={handleSendQuestion}>
          <input
            className="ai-chat-input"
            type="text"
            placeholder="Type your question..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            disabled={chatLoading}
          />
          <button
            className="btn btn-primary"
            type="submit"
            disabled={chatLoading || !question.trim()}
          >
            {chatLoading && <span className="spinner" />}
            {chatLoading ? "Sending..." : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
}

/* ── Main AiPanel ────────────────────────────────────────────── */

export default function AiPanel({ paper }: Props) {
  const [config, setConfig] = useState<{
    configured: boolean;
    source: string | null;
    error?: string;
  } | null>(null);

  const [persistedData, setPersistedData] = useState<Record<string, unknown>>(
    {},
  );
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    fetchAiConfig()
      .then(setConfig)
      .catch(() => setConfig({ configured: false, source: null }));
  }, []);

  useEffect(() => {
    fetchAiData(paper.key)
      .then(setPersistedData)
      .catch(() => setPersistedData({}));
  }, [paper.key, dataVersion]);

  const handleDataChange = () => {
    setDataVersion((v) => v + 1);
  };

  if (config === null) {
    return (
      <div className="ai-panel-section">
        <p className="ai-panel-muted">Checking AI configuration...</p>
      </div>
    );
  }

  if (!config.configured) {
    return (
      <div className="ai-panel-section">
        <div className="ai-panel-warning">
          <strong>DeepSeek API not configured.</strong>
          {config.error && <div className="ai-panel-error">{config.error}</div>}
          <p>
            Create <code>config.json</code> (project root) with:
          </p>
          <pre className="ai-panel-code">
            {JSON.stringify(
              { deepseek: { api_key: "sk-your-key-here" } },
              null,
              2,
            )}
          </pre>
          <p>
            Or use <code>api_key_command</code> (e.g.,{" "}
            <code>pass show api/deepseek</code>). Note: command-based keys only
            work in Electron mode, not Docker.
          </p>
        </div>
      </div>
    );
  }

  return (
    <SummaryChatTab
      paper={paper}
      persistedData={persistedData}
      onDataChange={handleDataChange}
    />
  );
}
