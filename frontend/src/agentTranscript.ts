/**
 * Transcript reducer for the in-app agent panel.
 *
 * Turns the raw Pi RPC record stream into the list of things a person reads:
 * user messages, streaming assistant text, collapsible tool cards, and short
 * notices. Kept pure (no React, no IPC) so it can be unit-tested against
 * recorded event sequences.
 *
 * The wire contract is documented in `docs/embedded-agent.md`; Pi's own
 * reference is `docs/json.md` in the `@earendil-works/pi-coding-agent` package.
 */

export type AgentItemKind = "user" | "assistant" | "thinking" | "tool" | "notice";

export interface AgentUserItem {
  kind: "user";
  id: string;
  text: string;
  at: string;
  /** Short description of what the agent was shown, e.g. "paper key". */
  context?: string;
}

interface AgentTextBase {
  id: string;
  text: string;
  at: string;
}

/** Streaming answer text. */
export interface AgentAssistantItem extends AgentTextBase {
  kind: "assistant";
}

/** Reasoning block (models that expose thinking). */
export interface AgentThinkingItem extends AgentTextBase {
  kind: "thinking";
}

/** Locally generated status line: retries, compaction, failures. */
export interface AgentNoticeItem extends AgentTextBase {
  kind: "notice";
  level: "info" | "warning" | "error";
}

export interface AgentToolItem {
  kind: "tool";
  id: string;
  /** Tool name without the `mcp__paper_vault__` prefix. */
  name: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error";
  result?: string;
  durationMs?: number;
  at: string;
}

/** Tool the panel turns into a result card instead of a tool card. */
export const ARTIFACT_TOOL_NAME = "show_artifact";

export type ArtifactKind = "papers" | "table" | "markdown";

/** Payload the agent asked the panel to render (`agent/pv-agent.ts`). */
export interface ArtifactPayload {
  kind: ArtifactKind;
  title: string;
  papers?: { key: string; title?: string; note?: string }[];
  columns?: string[];
  rows?: string[][];
  text?: string;
}

export interface AgentArtifactItem {
  kind: "artifact";
  id: string;
  at: string;
  artifact: ArtifactPayload;
}

export type AgentItem =
  | AgentUserItem
  | AgentAssistantItem
  | AgentThinkingItem
  | AgentNoticeItem
  | AgentToolItem
  | AgentArtifactItem;

export interface TranscriptState {
  items: AgentItem[];
  /** Monotonic counter behind item ids. */
  seq: number;
  /** Assistant message currently receiving text deltas. */
  activeAssistantId: string | null;
  /** Thinking block currently receiving deltas. */
  activeThinkingId: string | null;
  /** `toolCallId` → tool card item id. */
  toolIndex: Record<string, string>;
}

/** Longest tool result kept in the card; the rest stays out of the UI. */
export const TOOL_RESULT_MAX_CHARS = 1200;

export function initialTranscript(): TranscriptState {
  return {
    items: [],
    seq: 0,
    activeAssistantId: null,
    activeThinkingId: null,
    toolIndex: {},
  };
}

function nextId(state: TranscriptState, prefix: string): string {
  return `${prefix}-${state.seq + 1}`;
}

/** Append the message the user just sent (Pi echoes it back; we skip that). */
export function appendUserItem(
  state: TranscriptState,
  text: string,
  at: string,
  context?: string,
): TranscriptState {
  const item: AgentUserItem = {
    kind: "user",
    id: nextId(state, "user"),
    text,
    at,
    ...(context ? { context } : {}),
  };
  return { ...state, items: [...state.items, item], seq: state.seq + 1 };
}

/** Append a locally generated notice (startup failure, unsupported host). */
export function appendNotice(
  state: TranscriptState,
  text: string,
  level: "info" | "warning" | "error",
  at: string,
): TranscriptState {
  const item: AgentNoticeItem = {
    kind: "notice",
    id: nextId(state, "notice"),
    text,
    at,
    level,
  };
  return { ...state, items: [...state.items, item], seq: state.seq + 1 };
}

/** Extract the plain text of a Pi message (`content` string or block array). */
export function messageText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  return parts.join("\n\n");
}

/** Tool result → short display text. */
export function toolResultText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === "text" && typeof record.text === "string") {
      parts.push(record.text);
    }
  }
  const text = parts.join("\n\n");
  return text.length > TOOL_RESULT_MAX_CHARS
    ? `${text.slice(0, TOOL_RESULT_MAX_CHARS)}…`
    : text;
}

/** `mcp__paper_vault__search_papers` → `search_papers`. */
export function displayToolName(name: string): string {
  const match = /^mcp__[A-Za-z0-9_]+?__(.+)$/.exec(name);
  return match ? match[1] : name;
}

/**
 * Validate a `show_artifact` payload.
 *
 * The model writes these arguments, so nothing about the shape is trusted: a
 * malformed payload falls back to a plain tool card instead of a blank card.
 */
export function parseArtifact(args: Record<string, unknown>): ArtifactPayload | null {
  const kind = args.kind;
  const title = typeof args.title === "string" ? args.title.trim() : "";
  if (!title) return null;

  if (kind === "papers") {
    if (!Array.isArray(args.papers)) return null;
    const papers: ArtifactPayload["papers"] = [];
    for (const entry of args.papers) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as { key?: unknown; title?: unknown; note?: unknown };
      if (typeof record.key !== "string" || !record.key) continue;
      papers.push({
        key: record.key,
        ...(typeof record.title === "string" ? { title: record.title } : {}),
        ...(typeof record.note === "string" ? { note: record.note } : {}),
      });
    }
    return papers.length > 0 ? { kind: "papers", title, papers } : null;
  }

  if (kind === "table") {
    if (!Array.isArray(args.columns) || !Array.isArray(args.rows)) return null;
    const columns = args.columns.filter(
      (column): column is string => typeof column === "string",
    );
    const rows: string[][] = [];
    for (const row of args.rows) {
      if (!Array.isArray(row)) continue;
      rows.push(row.map((cell) => (typeof cell === "string" ? cell : String(cell ?? ""))));
    }
    if (columns.length === 0 || rows.length === 0) return null;
    return { kind: "table", title, columns, rows };
  }

  if (kind === "markdown") {
    if (typeof args.text !== "string" || args.text.trim() === "") return null;
    return { kind: "markdown", title, text: args.text };
  }

  return null;
}

/** One-line argument summary for a collapsed tool card. */
export function describeToolArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "string") {
      const short = value.length > 60 ? `${value.slice(0, 60)}…` : value;
      parts.push(`${key}=${short}`);
    } else if (typeof value === "number" || typeof value === "boolean") {
      parts.push(`${key}=${String(value)}`);
    } else if (Array.isArray(value)) {
      parts.push(`${key}[${value.length}]`);
    } else {
      parts.push(key);
    }
    if (parts.length >= 4) break;
  }
  return parts.join(" · ");
}

function updateItem(
  state: TranscriptState,
  id: string,
  update: (item: AgentItem) => AgentItem,
): TranscriptState {
  return {
    ...state,
    items: state.items.map((item) => (item.id === id ? update(item) : item)),
  };
}

function appendAssistantDelta(
  state: TranscriptState,
  delta: string,
  at: string,
): TranscriptState {
  if (state.activeAssistantId) {
    return updateItem(state, state.activeAssistantId, (item) =>
      item.kind === "assistant" ? { ...item, text: item.text + delta } : item,
    );
  }
  const item: AgentAssistantItem = {
    kind: "assistant",
    id: nextId(state, "assistant"),
    text: delta,
    at,
  };
  return {
    ...state,
    items: [...state.items, item],
    seq: state.seq + 1,
    activeAssistantId: item.id,
  };
}

function appendThinkingDelta(
  state: TranscriptState,
  delta: string,
  at: string,
): TranscriptState {
  if (state.activeThinkingId) {
    return updateItem(state, state.activeThinkingId, (item) =>
      item.kind === "thinking" ? { ...item, text: item.text + delta } : item,
    );
  }
  const item: AgentThinkingItem = {
    kind: "thinking",
    id: nextId(state, "thinking"),
    text: delta,
    at,
  };
  return {
    ...state,
    items: [...state.items, item],
    seq: state.seq + 1,
    activeThinkingId: item.id,
  };
}

/**
 * Apply one Pi RPC record.
 *
 * Unknown record types are ignored on purpose: Pi emits far more events than
 * the panel renders, and a new Pi version must not break an older panel.
 */
export function applyAgentRecord(
  state: TranscriptState,
  record: Record<string, unknown>,
  at: string,
): TranscriptState {
  switch (record.type) {
    case "message_start":
      return applyMessageStart(state, record, at);
    case "message_update":
      return applyMessageUpdate(state, record, at);
    case "message_end":
      return applyMessageEnd(state, record);
    case "tool_execution_start":
      return applyToolStart(state, record, at);
    case "tool_execution_end":
      return applyToolEnd(state, record);
    case "agent_settled":
      return settleRunningTools(state, record.aborted === true);
    case "compaction_start":
      return appendNotice(state, "Compacting the conversation context…", "info", at);
    case "compaction_end":
      return applyCompactionEnd(state, record, at);
    case "auto_retry_start": {
      const attempt = record.attempt;
      const maxAttempts = record.maxAttempts;
      return appendNotice(
        state,
        `Retrying the model call (${String(attempt)}/${String(maxAttempts)})…`,
        "warning",
        at,
      );
    }
    case "auto_retry_end":
      return record.success === true
        ? state
        : appendNotice(
            state,
            `Model call failed: ${String(record.finalError ?? "unknown error")}`,
            "error",
            at,
          );
    case "extension_error":
      return appendNotice(
        state,
        `Extension error: ${String(record.error ?? "unknown")}`,
        "warning",
        at,
      );
    case "response":
      return record.success === true
        ? state
        : appendNotice(
            state,
            `${String(record.command ?? "command")} failed: ${String(
              record.error ?? "unknown error",
            )}`,
            "error",
            at,
          );
    default:
      return state;
  }
}

function applyMessageStart(
  state: TranscriptState,
  record: Record<string, unknown>,
  at: string,
): TranscriptState {
  const message = record.message as { role?: unknown } | undefined;
  // The user message is added when it is sent; Pi's echo would duplicate it.
  if (message?.role !== "assistant") return state;
  const item: AgentAssistantItem = {
    kind: "assistant",
    id: nextId(state, "assistant"),
    text: "",
    at,
  };
  return {
    ...state,
    items: [...state.items, item],
    seq: state.seq + 1,
    activeAssistantId: item.id,
    activeThinkingId: null,
  };
}

function applyMessageUpdate(
  state: TranscriptState,
  record: Record<string, unknown>,
  at: string,
): TranscriptState {
  const event = record.assistantMessageEvent as
    | { type?: unknown; delta?: unknown; error?: unknown; reason?: unknown }
    | undefined;
  if (!event) return state;
  switch (event.type) {
    case "text_delta":
      return typeof event.delta === "string"
        ? appendAssistantDelta(state, event.delta, at)
        : state;
    case "thinking_delta":
      return typeof event.delta === "string"
        ? appendThinkingDelta(state, event.delta, at)
        : state;
    case "error":
      return appendNotice(
        state,
        `Model error: ${String(event.error ?? event.reason ?? "unknown")}`,
        "error",
        at,
      );
    default:
      return state;
  }
}

function applyMessageEnd(
  state: TranscriptState,
  record: Record<string, unknown>,
): TranscriptState {
  const message = record.message as { role?: unknown } | undefined;
  if (message?.role !== "assistant") return state;
  const authoritative = messageText(message);
  const activeId = state.activeAssistantId;
  let next: TranscriptState = { ...state, activeAssistantId: null, activeThinkingId: null };
  if (!activeId) return next;

  const current = next.items.find((item) => item.id === activeId);
  const text = authoritative || (current && current.kind === "assistant" ? current.text : "");
  if (!text) {
    // A turn that only called tools leaves no bubble behind.
    return { ...next, items: next.items.filter((item) => item.id !== activeId) };
  }
  next = updateItem(next, activeId, (item) =>
    item.kind === "assistant" ? { ...item, text } : item,
  );
  return next;
}

function applyToolStart(
  state: TranscriptState,
  record: Record<string, unknown>,
  at: string,
): TranscriptState {
  const toolCallId = typeof record.toolCallId === "string" ? record.toolCallId : "";
  if (!toolCallId) return state;
  const args =
    record.args && typeof record.args === "object"
      ? (record.args as Record<string, unknown>)
      : {};
  const rawName = typeof record.toolName === "string" ? record.toolName : "tool";

  // A rendered card is the interesting artefact; the call itself is not shown
  // and its end record is dropped (no index entry).
  if (displayToolName(rawName) === ARTIFACT_TOOL_NAME) {
    const artifact = parseArtifact(args);
    if (artifact) {
      const card: AgentArtifactItem = {
        kind: "artifact",
        id: nextId(state, "artifact"),
        at,
        artifact,
      };
      return { ...state, items: [...state.items, card], seq: state.seq + 1 };
    }
  }
  const item: AgentToolItem = {
    kind: "tool",
    id: nextId(state, "tool"),
    name: displayToolName(rawName),
    args,
    status: "running",
    at,
  };
  return {
    ...state,
    items: [...state.items, item],
    seq: state.seq + 1,
    toolIndex: { ...state.toolIndex, [toolCallId]: item.id },
  };
}

function applyToolEnd(
  state: TranscriptState,
  record: Record<string, unknown>,
): TranscriptState {
  const toolCallId = typeof record.toolCallId === "string" ? record.toolCallId : "";
  const id = state.toolIndex[toolCallId];
  if (!id) return state;
  const durationMs =
    typeof record.durationMs === "number" ? record.durationMs : undefined;
  const result = toolResultText(record.result);
  return updateItem(state, id, (item) =>
    item.kind === "tool"
      ? {
          ...item,
          status: record.isError === true ? "error" : "ok",
          ...(result ? { result } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
        }
      : item,
  );
}

/** A tool card still spinning after the run settled will never finish. */
function settleRunningTools(state: TranscriptState, aborted: boolean): TranscriptState {
  if (!state.items.some((item) => item.kind === "tool" && item.status === "running")) {
    return state;
  }
  return {
    ...state,
    items: state.items.map((item) =>
      item.kind === "tool" && item.status === "running"
        ? {
            ...item,
            status: "error",
            result: aborted ? "Interrupted" : "No result was reported",
          }
        : item,
    ),
  };
}

function applyCompactionEnd(
  state: TranscriptState,
  record: Record<string, unknown>,
  at: string,
): TranscriptState {
  if (record.aborted === true) {
    return appendNotice(state, "Compaction cancelled.", "warning", at);
  }
  if (typeof record.errorMessage === "string") {
    return appendNotice(state, `Compaction failed: ${record.errorMessage}`, "error", at);
  }
  const result = record.result as
    | { tokensBefore?: unknown; estimatedTokensAfter?: unknown }
    | undefined;
  const before = result?.tokensBefore;
  const after = result?.estimatedTokensAfter;
  const detail =
    typeof before === "number" && typeof after === "number"
      ? ` (${before} → ${after} tokens)`
      : "";
  return appendNotice(state, `Context compacted${detail}.`, "info", at);
}

export interface AgentContextSummary {
  view?: string;
  paperKey?: string | null;
  label?: string | null;
  selectedCount?: number;
}

/**
 * Describe the current UI state for the agent.
 *
 * The agent can read everything through tools, but it cannot see what the user
 * is looking at. This one-line prefix answers that, and is rendered in the user
 * bubble so the user can see exactly what was disclosed.
 */
export function buildPromptContext(context: AgentContextSummary): string {
  const parts: string[] = [];
  if (context.view) parts.push(`view=${context.view}`);
  if (context.label) parts.push(`label=${context.label}`);
  if (context.paperKey) parts.push(`paper=${context.paperKey}`);
  if (context.selectedCount && context.selectedCount > 0) {
    parts.push(`selected=${context.selectedCount}`);
  }
  return parts.length > 0 ? `(context: ${parts.join(", ")})` : "";
}

/**
 * Rebuild a transcript from a session's stored messages.
 *
 * `get_messages` returns the `AgentMessage` list, not the event stream, so the
 * history view is assembled from roles and content blocks. Tool cards are
 * matched to their results through `toolCallId`; the artifact tool becomes the
 * same card it produced live.
 */
export function transcriptFromMessages(messages: unknown[]): TranscriptState {
  let state: TranscriptState = initialTranscript();
  const toolItemIdByCall = new Map<string, string>();
  const addItem = (item: AgentItem): void => {
    state = { ...state, items: [...state.items, item], seq: state.seq + 1 };
  };

  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const message = raw as {
      role?: unknown;
      content?: unknown;
      timestamp?: unknown;
      toolCallId?: unknown;
      toolName?: unknown;
      isError?: unknown;
    };
    const at =
      typeof message.timestamp === "number"
        ? new Date(message.timestamp).toISOString()
        : new Date().toISOString();

    if (message.role === "user") {
      const { context, text } = splitPromptContext(messageText(message));
      if (!text) continue;
      addItem({
        kind: "user",
        id: `user-${state.seq + 1}`,
        text,
        at,
        ...(context ? { context } : {}),
      });
      continue;
    }

    if (message.role === "assistant") {
      const blocks = Array.isArray(message.content) ? message.content : [];
      for (const block of blocks) {
        if (!block || typeof block !== "object") continue;
        const record = block as {
          type?: unknown;
          text?: unknown;
          id?: unknown;
          name?: unknown;
          arguments?: unknown;
        };
        if (record.type === "text" && typeof record.text === "string" && record.text.trim()) {
          addItem({
            kind: "assistant",
            id: `assistant-${state.seq + 1}`,
            text: record.text,
            at,
          });
          continue;
        }
        if (record.type === "thinking" && typeof record.text === "string" && record.text.trim()) {
          addItem({
            kind: "thinking",
            id: `thinking-${state.seq + 1}`,
            text: record.text,
            at,
          });
          continue;
        }
        if (record.type === "toolCall") {
          const callId = typeof record.id === "string" ? record.id : "";
          const name = typeof record.name === "string" ? record.name : "tool";
          const args =
            record.arguments && typeof record.arguments === "object"
              ? (record.arguments as Record<string, unknown>)
              : {};
          if (displayToolName(name) === ARTIFACT_TOOL_NAME) {
            const artifact = parseArtifact(args);
            if (artifact) {
              addItem({
                kind: "artifact",
                id: `artifact-${state.seq + 1}`,
                at,
                artifact,
              });
              continue;
            }
          }
          const item: AgentToolItem = {
            kind: "tool",
            id: `tool-${state.seq + 1}`,
            name: displayToolName(name),
            args,
            status: "ok",
            at,
          };
          addItem(item);
          if (callId) toolItemIdByCall.set(callId, item.id);
        }
      }
      continue;
    }

    if (message.role === "toolResult") {
      const callId = typeof message.toolCallId === "string" ? message.toolCallId : "";
      const itemId = callId ? toolItemIdByCall.get(callId) : undefined;
      if (!itemId) continue;
      const result = toolResultText({ content: message.content });
      state = updateItem(state, itemId, (item) =>
        item.kind === "tool"
          ? {
              ...item,
              status: message.isError === true ? "error" : "ok",
              ...(result ? { result } : {}),
            }
          : item,
      );
    }
  }

  return state;
}

/**
 * Split the context prefix the panel prepends to a prompt.
 *
 * Stored prompts look like `(context: view=library, …)\n<question>`; the
 * history view shows the question as the bubble and the prefix as its caption.
 */
export function splitPromptContext(text: string): {
  context?: string;
  text: string;
} {
  const match = /^\((context: [^)\n]*)\)\n([\s\S]*)$/.exec(text);
  if (!match) return { text: text.trim() };
  return { context: `(${match[1]})`, text: match[2].trim() };
}

/** "just now" / "12 min ago" / "2026-12-05 14:02" for the history list. */
export function formatWhen(iso: string, now = Date.now()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(time).toISOString().slice(0, 16).replace("T", " ");
}
