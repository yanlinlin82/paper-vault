import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  describeToolArgs,
  formatWhen,
  type AgentItem,
  type ArtifactPayload,
} from "../agentTranscript";
import { renderMarkdown } from "../markdown";
import type {
  AgentSessionSummary,
  AgentStatus,
  PendingApproval,
} from "../useAgentSession";
import { useClickOutside } from "../useClickOutside";
import ResizableHandle from "./ResizableHandle";

interface Props {
  items: AgentItem[];
  status: AgentStatus;
  available: boolean;
  /** Which edge the panel is docked to. */
  dock: "right" | "bottom";
  /** Panel width in pixels (right dock); ignored while expanded. */
  width: number;
  /** Panel height in pixels (bottom dock); ignored while expanded. */
  height: number;
  /** Expanded panels take the whole content area; the divider disappears. */
  expanded: boolean;
  /** What the next prompt will be told about the UI, as one display line. */
  contextLabel: string;
  /** Destructive call waiting for an answer, if any. */
  approval: PendingApproval | null;
  /** Past sessions shown in the history drop-down. */
  sessions: AgentSessionSummary[];
  onSend: (text: string) => void;
  onOpenSession: (sessionPath: string) => void;
  onToggleExpand: () => void;
  onOpenPaper: (key: string) => void;
  onRespondApproval: (confirmed: boolean) => void;
  onAbort: () => void;
  onNewSession: () => void;
  onClose: () => void;
  onResize: (delta: number) => void;
}

const STATE_LABEL: Record<AgentStatus["state"], string> = {
  stopped: "Not running",
  starting: "Starting…",
  idle: "Ready",
  running: "Working…",
  error: "Failed",
};

const EXAMPLE_PROMPTS = [
  "这篇论文的方法部分讲了什么？",
  "把这个标签下的论文按年份整理成一张表",
  "收件箱里有哪些值得加入文库的条目？",
];

/**
 * The agent panel: a docked chat surface that drives the whole app.
 *
 * It renders only what `agentTranscript.ts` produced — no agent logic, no
 * library access. Tool calls are shown as cards so the user can see which
 * parts of the library the answer came from.
 */
export default function AgentDock({
  items,
  status,
  available,
  dock,
  width,
  height,
  expanded,
  contextLabel,
  approval,
  sessions,
  onSend,
  onOpenSession,
  onToggleExpand,
  onOpenPaper,
  onRespondApproval,
  onAbort,
  onNewSession,
  onClose,
  onResize,
}: Props) {
  const [draft, setDraft] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyRef = useRef<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  useClickOutside(historyRef, historyOpen, () => setHistoryOpen(false));
  const stickToBottom = useRef(true);
  const busy = status.state === "running" || status.state === "starting";
  const side = dock === "right";

  useEffect(() => {
    const element = timelineRef.current;
    if (!element || !stickToBottom.current) return;
    element.scrollTop = element.scrollHeight;
  }, [items]);

  /** Expanding a card grows the content; keep the view pinned when it was. */
  function handleDetailsToggle() {
    const element = timelineRef.current;
    if (!element || !stickToBottom.current) return;
    element.scrollTop = element.scrollHeight;
  }

  function handleScroll() {
    const element = timelineRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    stickToBottom.current = distance < 48;
  }

  function submit() {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
    stickToBottom.current = true;
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  const canSend = available && draft.trim().length > 0 && status.state !== "starting";

  return (
    <>
      {!expanded && (
        <ResizableHandle
          orientation={side ? "vertical" : "horizontal"}
          onResize={onResize}
          onDblClick={onToggleExpand}
        />
      )}
      <aside
        className={`agent-dock agent-dock--${dock}${expanded ? " agent-dock--full" : ""}`}
        style={expanded ? undefined : side ? { width } : { height }}
        aria-label="Agent panel"
      >
        <div className="agent-dock-top" ref={historyRef}>
          <header className="agent-dock-header">
          <span className={`agent-dot agent-dot--${status.state}`} />
          <span className="agent-dock-title">Agent</span>
          <span className="agent-dock-status">
            {STATE_LABEL[status.state] ?? status.state}
            {status.model ? ` · ${status.model}` : ""}
          </span>
          <div className="agent-dock-actions">
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              title="Past sessions"
              aria-expanded={historyOpen}
            >
              History
            </button>
            <button
              type="button"
              onClick={onToggleExpand}
              title={
                expanded
                  ? "Back to the docked panel (double-click the divider also works)"
                  : "Fill the whole window below the tab bar"
              }
            >
              {expanded ? "Restore" : "Full screen"}
            </button>
            {busy && (
              <button type="button" onClick={onAbort} title="Stop the current turn">
                Stop
              </button>
            )}
            <button
              type="button"
              onClick={onNewSession}
              title="Start a new session"
              disabled={!available}
            >
              New
            </button>
            <button type="button" onClick={onClose} title="Hide the panel (Ctrl+J)">
              ×
            </button>
          </div>
        </header>

        {historyOpen && (
          <div className="agent-history" role="menu">
            {sessions.length === 0 ? (
              <p className="agent-history-empty">
                No past sessions yet. Collapsing the panel keeps this one alive;
                restarting the app resumes it.
              </p>
            ) : (
              sessions.map((session) => (
                <button
                  key={session.path}
                  type="button"
                  role="menuitem"
                  className={`agent-history-row ${
                    status.sessionFile === session.path ? "agent-history-row--current" : ""
                  }`}
                  onClick={() => {
                    setHistoryOpen(false);
                    onOpenSession(session.path);
                  }}
                  title={session.path}
                >
                  <span className="agent-history-title">{session.title}</span>
                  <span className="agent-history-meta">
                    {formatWhen(session.updatedAt)} · {session.messageCount} messages
                  </span>
                </button>
              ))
            )}
          </div>
        )}
        </div>

        {contextLabel && (
          <div className="agent-dock-context" title={contextLabel}>
            {contextLabel}
          </div>
        )}

        <div className="agent-timeline" ref={timelineRef} onScroll={handleScroll}>
          {!available && (
            <p className="agent-notice agent-notice--warning">
              The agent needs the desktop app; it is not available in the browser
              preview.
            </p>
          )}

          {available && items.length === 0 && (
            <div className="agent-empty">
              <p>
                Ask about anything in the library. The agent can search papers,
                read PDFs, edit notes and labels, and move the UI to what it
                describes.
              </p>
              <div className="agent-examples">
                {EXAMPLE_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => setDraft(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
              {status.error && (
                <p className="agent-notice agent-notice--error">{status.error}</p>
              )}
            </div>
          )}

          {items.map((item) => (
            <AgentItemView
              key={item.id}
              item={item}
              onOpenPaper={onOpenPaper}
              onToggle={handleDetailsToggle}
            />
          ))}
        </div>

        {approval && (
          <div className="agent-approval" role="alertdialog" aria-live="assertive">
            <div className="agent-approval-title">{approval.title}</div>
            {approval.message && (
              <pre className="agent-approval-message">{approval.message}</pre>
            )}
            <div className="agent-approval-actions">
              <span className="agent-hint">Nothing runs until you choose.</span>
              <button
                type="button"
                className="btn"
                onClick={() => onRespondApproval(false)}
              >
                Deny
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => onRespondApproval(true)}
              >
                Allow
              </button>
            </div>
          </div>
        )}

        <form className="agent-composer" onSubmit={handleSubmit}>
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              available
                ? "Ask, or describe a task…"
                : "Agent unavailable in this environment"
            }
            rows={3}
            disabled={!available}
            aria-label="Message the agent"
          />
          <div className="agent-composer-actions">
            <span className="agent-hint">
              {contextLabel || "Enter to send · Shift+Enter for a new line"}
            </span>
            <button type="submit" className="btn btn-primary" disabled={!canSend}>
              Send
            </button>
          </div>
        </form>
      </aside>
    </>
  );
}

function AgentItemView({
  item,
  onOpenPaper,
  onToggle,
}: {
  item: AgentItem;
  onOpenPaper: (key: string) => void;
  onToggle: () => void;
}) {
  if (item.kind === "user") {
    return (
      <div className="agent-msg agent-msg--user">
        <div className="agent-bubble">{item.text}</div>
        {item.context && <div className="agent-msg-context">{item.context}</div>}
      </div>
    );
  }

  if (item.kind === "assistant") {
    return (
      <div className="agent-msg agent-msg--assistant">
        <div
          className="agent-bubble ai-md"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(item.text) }}
        />
      </div>
    );
  }

  if (item.kind === "thinking") {
    return (
      <details className="agent-thinking" onToggle={onToggle}>
        <summary>Thinking</summary>
        <div className="agent-thinking-body">{item.text}</div>
      </details>
    );
  }

  if (item.kind === "artifact") {
    return <ArtifactCard artifact={item.artifact} onOpenPaper={onOpenPaper} />;
  }

  if (item.kind === "notice") {
    return (
      <p className={`agent-notice agent-notice--${item.level ?? "info"}`}>
        {item.text}
      </p>
    );
  }

  const summary = describeToolArgs(item.args);
  const stateLabel =
    item.status === "running" ? "running" : item.status === "ok" ? "done" : "failed";
  return (
    <details className={`agent-tool agent-tool--${item.status}`} onToggle={onToggle}>
      <summary>
        <span className="agent-tool-name">{item.name}</span>
        {summary && <span className="agent-tool-args">{summary}</span>}
        <span className="agent-tool-state">
          {stateLabel}
          {item.durationMs !== undefined
            ? ` · ${formatDuration(item.durationMs)}`
            : ""}
        </span>
      </summary>
      {item.result && <pre className="agent-tool-result">{item.result}</pre>}
    </details>
  );
}

function ArtifactCard({
  artifact,
  onOpenPaper,
}: {
  artifact: ArtifactPayload;
  onOpenPaper: (key: string) => void;
}) {
  return (
    <section className="agent-artifact">
      <header className="agent-artifact-title">{artifact.title}</header>

      {artifact.kind === "papers" && artifact.papers && (
        <ul className="agent-artifact-papers">
          {artifact.papers.map((paper) => (
            <li key={paper.key}>
              <button
                type="button"
                className="agent-artifact-paper"
                onClick={() => onOpenPaper(paper.key)}
                title={paper.key}
              >
                <span className="agent-artifact-paper-title">
                  {paper.title || paper.key}
                </span>
                {paper.note && (
                  <span className="agent-artifact-paper-note">{paper.note}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      {artifact.kind === "table" && artifact.columns && artifact.rows && (
        <div className="agent-artifact-table-wrap">
          <table className="agent-artifact-table">
            <thead>
              <tr>
                {artifact.columns.map((column, index) => (
                  <th key={`${column}-${index}`}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {artifact.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {artifact.kind === "markdown" && artifact.text && (
        <div
          className="agent-artifact-markdown ai-md"
          dangerouslySetInnerHTML={{ __html: renderMarkdown(artifact.text) }}
        />
      )}
    </section>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}
