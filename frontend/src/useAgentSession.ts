import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyAgentRecord,
  appendNotice,
  appendUserItem,
  buildPromptContext,
  initialTranscript,
  transcriptFromMessages,
  type AgentContextSummary,
  type AgentItem,
  type TranscriptState,
} from "./agentTranscript";

/** Mirrors `AgentSessionSummary` in `shared/agentProtocol.ts`. */
export interface AgentSessionSummary {
  path: string;
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}

/** Mirrors `AgentStatus` in `shared/agentProtocol.ts`. */
export interface AgentStatus {
  state: "stopped" | "starting" | "idle" | "running" | "error";
  sessionFile?: string;
  sessionId?: string;
  model?: string;
  thinkingLevel?: string;
  error?: string;
}

/** A destructive tool call waiting for the user's answer. */
export interface PendingApproval {
  id: string;
  title: string;
  message: string;
}

export interface AgentSession {
  /** True when the Electron shell exposes the agent bridge. */
  available: boolean;
  status: AgentStatus;
  items: AgentItem[];
  /** Set while the agent waits for permission to run a destructive call. */
  approval: PendingApproval | null;
  /** Send a prompt with the current UI context attached. */
  send: (text: string, context?: AgentContextSummary) => void;
  /** Interrupt the running turn. */
  abort: () => void;
  /** Start over with a fresh session. */
  newSession: () => void;
  /** Answer the pending confirmation. */
  respondApproval: (confirmed: boolean) => void;
  /** Past sessions, newest first. */
  sessions: AgentSessionSummary[];
  /** Re-read the session list. */
  refreshSessions: () => void;
  /** Load an existing session into the panel. */
  openSession: (sessionPath: string) => void;
}

const STOPPED: AgentStatus = { state: "stopped" };

/**
 * Subscribes to the agent panel's IPC channel.
 *
 * The hook is mounted for the lifetime of the app so records keep flowing
 * while the dock is collapsed; the child process starts on first open and then
 * stays alive, which is what makes collapsing the panel cheap.
 */
export function useAgentSession(options: { open: boolean }): AgentSession {
  const bridge = window.electronAPI?.agent;
  const available = Boolean(bridge);
  const [transcript, setTranscript] = useState<TranscriptState>(initialTranscript);
  const [status, setStatus] = useState<AgentStatus>(STOPPED);
  const [approval, setApproval] = useState<PendingApproval | null>(null);
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const started = useRef(false);

  // A restart resumes Pi's session but not the panel's view of it: rebuild the
  // transcript from the stored messages instead of showing an empty panel.
  const restoreTranscript = useCallback(() => {
    if (!bridge) return;
    void bridge.messages().then((messages) => {
      if (!Array.isArray(messages) || messages.length === 0) return;
      setTranscript((current) =>
        current.items.length > 0 ? current : transcriptFromMessages(messages),
      );
    });
  }, [bridge]);

  const refreshSessions = useCallback(() => {
    if (!bridge) return;
    void bridge.sessions().then((list) => {
      if (Array.isArray(list)) setSessions(list);
    });
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    const offRecord = bridge.onRecord((record) => {
      // A destructive call asks first; the answer card is the only dialog the
      // panel renders, so it is kept out of the transcript reducer.
      if (
        record.type === "extension_ui_request" &&
        record.method === "confirm" &&
        typeof record.id === "string"
      ) {
        setApproval({
          id: record.id,
          title: typeof record.title === "string" ? record.title : "Confirm",
          message: typeof record.message === "string" ? record.message : "",
        });
        return;
      }
      if (record.type === "agent_settled") {
        // The run ended without an answer (abort, timeout): drop the card.
        setApproval(null);
      }
      setTranscript((current) =>
        applyAgentRecord(current, record, new Date().toISOString()),
      );
    });
    const offStatus = bridge.onStatus((next) => setStatus(next));
    return () => {
      offRecord();
      offStatus();
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge || !options.open || started.current) return;
    started.current = true;
    void bridge
      .start()
      .then((next) => {
        if (next) setStatus(next);
        if (next?.state !== "error") restoreTranscript();
        if (next?.state === "error" && next.error) {
          setTranscript((current) =>
            appendNotice(
              current,
              `The agent could not start: ${next.error}`,
              "error",
              new Date().toISOString(),
            ),
          );
        }
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        setTranscript((current) =>
          appendNotice(
            current,
            `The agent could not start: ${message}`,
            "error",
            new Date().toISOString(),
          ),
        );
      });
  }, [bridge, options.open, restoreTranscript]);

  // The session list grows as turns are written; refresh it whenever the agent
  // goes idle so the history panel never implies a stale file.
  useEffect(() => {
    if (!options.open || status.state !== "idle") return;
    refreshSessions();
  }, [options.open, status.state, refreshSessions]);

  const send = useCallback(
    (text: string, context: AgentContextSummary = {}) => {
      const trimmed = text.trim();
      if (!trimmed || !bridge) return;
      const prefix = buildPromptContext(context);
      const at = new Date().toISOString();
      setTranscript((current) =>
        appendUserItem(current, trimmed, at, prefix || undefined),
      );
      void bridge.prompt(prefix ? `${prefix}\n${trimmed}` : trimmed);
    },
    [bridge],
  );

  const abort = useCallback(() => {
    void bridge?.abort();
  }, [bridge]);

  const newSession = useCallback(() => {
    setTranscript(initialTranscript());
    setApproval(null);
    void bridge?.newSession();
  }, [bridge]);

  const openSession = useCallback(
    (sessionPath: string) => {
      if (!bridge) return;
      void bridge
        .openSession(sessionPath)
        .then((result) => {
          if (!result) return;
          if ("error" in result) {
            setTranscript((current) =>
              appendNotice(
                current,
                `Could not open the session: ${result.error}`,
                "error",
                new Date().toISOString(),
              ),
            );
            return;
          }
          setApproval(null);
          setTranscript(transcriptFromMessages(result.messages));
          refreshSessions();
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          setTranscript((current) =>
            appendNotice(
              current,
              `Could not open the session: ${message}`,
              "error",
              new Date().toISOString(),
            ),
          );
        });
    },
    [bridge, refreshSessions],
  );

  const respondApproval = useCallback(
    (confirmed: boolean) => {
      const pending = approval;
      if (!pending || !bridge) return;
      setApproval(null);
      setTranscript((current) =>
        appendNotice(
          current,
          confirmed ? `Allowed: ${pending.title}` : `Refused: ${pending.title}`,
          confirmed ? "info" : "warning",
          new Date().toISOString(),
        ),
      );
      void bridge.respondApproval(pending.id, confirmed);
    },
    [approval, bridge],
  );

  return {
    available,
    status,
    items: transcript.items,
    approval,
    sessions,
    send,
    abort,
    newSession,
    respondApproval,
    refreshSessions,
    openSession,
  };
}
