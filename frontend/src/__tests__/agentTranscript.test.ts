import { describe, expect, it } from "vitest";

import {
  ARTIFACT_TOOL_NAME,
  applyAgentRecord,
  appendNotice,
  appendUserItem,
  buildPromptContext,
  describeToolArgs,
  displayToolName,
  initialTranscript,
  formatWhen,
  messageText,
  parseArtifact,
  splitPromptContext,
  toolResultText,
  transcriptFromMessages,
  type AgentItem,
  type TranscriptState,
} from "../agentTranscript";

const AT = "2026-12-02T08:00:00.000Z";

function run(
  records: Record<string, unknown>[],
  state: TranscriptState = initialTranscript(),
): TranscriptState {
  return records.reduce(
    (current, record) => applyAgentRecord(current, record, AT),
    state,
  );
}

function items(state: TranscriptState): AgentItem[] {
  return state.items;
}

describe("messageText", () => {
  it("reads a string content", () => {
    expect(messageText({ content: "hi" })).toBe("hi");
  });

  it("joins text blocks and ignores tool calls", () => {
    expect(
      messageText({
        content: [
          { type: "text", text: "a" },
          { type: "toolCall", id: "1" },
          { type: "text", text: "b" },
        ],
      }),
    ).toBe("a\n\nb");
  });
});

describe("displayToolName", () => {
  it("strips the MCP server prefix", () => {
    expect(displayToolName("mcp__paper_vault__search_papers")).toBe(
      "search_papers",
    );
    expect(displayToolName("bash")).toBe("bash");
  });
});

describe("describeToolArgs", () => {
  it("summarizes scalars, arrays, and long strings", () => {
    const summary = describeToolArgs({
      key: "li_2023_nature",
      limit: 20,
      labels: ["a", "b"],
      empty: "",
      long: "x".repeat(200),
    });
    expect(summary).toContain("key=li_2023_nature");
    expect(summary).toContain("limit=20");
    expect(summary).toContain("labels[2]");
    expect(summary).not.toContain("empty=");
    expect(summary).toContain("…");
  });

  it("caps the number of shown arguments", () => {
    const summary = describeToolArgs({ a: 1, b: 2, c: 3, d: 4, e: 5 });
    expect(summary.split(" · ")).toHaveLength(4);
  });
});

describe("toolResultText", () => {
  it("joins text blocks and truncates long results", () => {
    const result = {
      content: [{ type: "text", text: "x".repeat(5000) }],
    };
    expect(toolResultText(result).length).toBeLessThan(1300);
    expect(toolResultText(result).endsWith("…")).toBe(true);
  });

  it("returns an empty string for a result without text", () => {
    expect(toolResultText({ content: [] })).toBe("");
    expect(toolResultText(null)).toBe("");
  });
});

describe("streaming an answer", () => {
  it("appends deltas into one bubble and replaces it with the final text", () => {
    const state = run([
      { type: "message_start", message: { role: "assistant", content: [] } },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "Hello " },
      },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "world" },
      },
    ]);
    expect(items(state)).toHaveLength(1);
    expect(items(state)[0]).toMatchObject({
      kind: "assistant",
      text: "Hello world",
    });

    const finished = applyAgentRecord(
      state,
      {
        type: "message_end",
        message: { role: "assistant", content: [{ type: "text", text: "Hello!" }] },
      },
      AT,
    );
    expect(items(finished)[0]).toMatchObject({ kind: "assistant", text: "Hello!" });
    expect(finished.activeAssistantId).toBeNull();
  });

  it("ignores the echo of the user message", () => {
    const state = run([
      { type: "message_start", message: { role: "user", content: "hi" } },
      { type: "message_end", message: { role: "user", content: "hi" } },
    ]);
    expect(items(state)).toHaveLength(0);
  });

  it("drops a bubble for a turn that only called tools", () => {
    const state = run([
      { type: "message_start", message: { role: "assistant", content: [] } },
      { type: "message_end", message: { role: "assistant", content: [] } },
    ]);
    expect(items(state)).toHaveLength(0);
  });

  it("keeps thinking in its own collapsing block", () => {
    const state = run([
      { type: "message_start", message: { role: "assistant", content: [] } },
      {
        type: "message_update",
        assistantMessageEvent: { type: "thinking_delta", delta: "hmm" },
      },
      {
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "answer" },
      },
    ]);
    expect(items(state).map((item) => item.kind)).toEqual([
      "assistant",
      "thinking",
    ]);
  });

  it("reports a model error as a notice", () => {
    const state = run([
      {
        type: "message_update",
        assistantMessageEvent: { type: "error", error: "rate limited" },
      },
    ]);
    expect(items(state)[0]).toMatchObject({
      kind: "notice",
      level: "error",
    });
    expect((items(state)[0] as { text: string }).text).toContain("rate limited");
  });
});

describe("tool cards", () => {
  const start = {
    type: "tool_execution_start",
    toolCallId: "call-1",
    toolName: "mcp__paper_vault__search_papers",
    args: { query: "crispr" },
  };

  it("shows a running card, then the result and duration", () => {
    const running = run([start]);
    expect(items(running)[0]).toMatchObject({
      kind: "tool",
      name: "search_papers",
      status: "running",
    });

    const done = applyAgentRecord(
      running,
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        result: { content: [{ type: "text", text: '{"total":3}' }] },
        isError: false,
        durationMs: 42,
      },
      AT,
    );
    expect(items(done)[0]).toMatchObject({
      status: "ok",
      result: '{"total":3}',
      durationMs: 42,
    });
  });

  it("marks a failing tool call", () => {
    const state = run([
      start,
      {
        type: "tool_execution_end",
        toolCallId: "call-1",
        result: { content: [{ type: "text", text: "not found" }] },
        isError: true,
      },
    ]);
    expect(items(state)[0]).toMatchObject({ status: "error" });
  });

  it("settles a card that never reported a result", () => {
    const state = run([start, { type: "agent_settled", aborted: true }]);
    expect(items(state)[0]).toMatchObject({
      status: "error",
      result: "Interrupted",
    });
  });

  it("ignores an end record for an unknown tool call", () => {
    const state = run([
      { type: "tool_execution_end", toolCallId: "nope", isError: false },
    ]);
    expect(items(state)).toHaveLength(0);
  });
});

describe("artifact cards", () => {
  const start = (args: Record<string, unknown>) => ({
    type: "tool_execution_start",
    toolCallId: "call-a",
    toolName: `mcp__paper_vault__${ARTIFACT_TOOL_NAME}`,
    args,
  });

  it("renders a paper list as a card instead of a tool card", () => {
    const state = run([
      start({
        kind: "papers",
        title: "必读 5 篇",
        papers: [
          { key: "li_2023_x", title: "Paper X", note: "方法最接近" },
          { key: "wang_2024_y" },
        ],
      }),
    ]);
    expect(items(state)).toHaveLength(1);
    expect(items(state)[0]).toMatchObject({
      kind: "artifact",
      artifact: {
        kind: "papers",
        title: "必读 5 篇",
        papers: [
          { key: "li_2023_x", title: "Paper X", note: "方法最接近" },
          { key: "wang_2024_y" },
        ],
      },
    });
  });

  it("falls back to a tool card when the payload cannot be rendered", () => {
    const state = run([start({ kind: "papers", title: "空的" })]);
    expect(items(state)[0]).toMatchObject({ kind: "tool", name: ARTIFACT_TOOL_NAME });
  });

  it("ignores the end record of a rendered card", () => {
    const state = run([
      start({ kind: "markdown", title: "Note", text: "hello" }),
      {
        type: "tool_execution_end",
        toolCallId: "call-a",
        result: { content: [{ type: "text", text: "Rendered" }] },
        isError: false,
      },
    ]);
    expect(items(state)).toHaveLength(1);
    expect(items(state)[0].kind).toBe("artifact");
  });
});

describe("parseArtifact", () => {
  it("requires a title", () => {
    expect(parseArtifact({ kind: "markdown", text: "x" })).toBeNull();
  });

  it("drops paper entries without a key", () => {
    expect(
      parseArtifact({
        kind: "papers",
        title: "t",
        papers: [{ title: "no key" }, { key: "k" }],
      }),
    ).toEqual({ kind: "papers", title: "t", papers: [{ key: "k" }] });
  });

  it("stringifies non-string table cells", () => {
    expect(
      parseArtifact({
        kind: "table",
        title: "t",
        columns: ["a", "b"],
        rows: [["1", 2]],
      }),
    ).toEqual({ kind: "table", title: "t", columns: ["a", "b"], rows: [["1", "2"]] });
  });

  it("rejects empty tables and blank markdown", () => {
    expect(
      parseArtifact({ kind: "table", title: "t", columns: [], rows: [] }),
    ).toBeNull();
    expect(parseArtifact({ kind: "markdown", title: "t", text: "   " })).toBeNull();
  });

  it("rejects unknown kinds", () => {
    expect(parseArtifact({ kind: "chart", title: "t" })).toBeNull();
  });
});

describe("notices", () => {
  it("reports compaction with the token delta", () => {
    const state = run([
      { type: "compaction_start", reason: "threshold" },
      {
        type: "compaction_end",
        result: { tokensBefore: 9000, estimatedTokensAfter: 3000 },
      },
    ]);
    const texts = items(state).map((item) =>
      item.kind === "notice" ? item.text : "",
    );
    expect(texts[0]).toContain("Compacting");
    expect(texts[1]).toContain("9000 → 3000");
  });

  it("reports a failed command response", () => {
    const state = run([
      { type: "response", command: "set_model", success: false, error: "nope" },
    ]);
    expect(items(state)[0]).toMatchObject({ kind: "notice", level: "error" });
  });

  it("reports an aborted compaction", () => {
    const state = run([{ type: "compaction_end", aborted: true }]);
    expect(items(state)[0]).toMatchObject({ level: "warning" });
  });

  it("ignores unknown record types", () => {
    const state = run([{ type: "queue_update", steering: [], followUp: [] }]);
    expect(items(state)).toHaveLength(0);
  });
});

describe("local items", () => {
  it("adds the user's message with the disclosed context", () => {
    const state = appendUserItem(
      initialTranscript(),
      "summarize",
      AT,
      "(context: view=library)",
    );
    expect(items(state)[0]).toMatchObject({
      kind: "user",
      text: "summarize",
      context: "(context: view=library)",
    });
  });

  it("adds notices with a level", () => {
    const state = appendNotice(initialTranscript(), "boom", "error", AT);
    expect(items(state)[0]).toMatchObject({ kind: "notice", level: "error" });
  });

  it("keeps item ids unique across kinds", () => {
    const state = run(
      [
        { type: "message_start", message: { role: "assistant", content: [] } },
        {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: "x" },
        },
      ],
      appendUserItem(initialTranscript(), "q", AT),
    );
    const ids = items(state).map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("transcriptFromMessages", () => {
  const TS = 1765000000000;

  it("rebuilds the question, the caption, and the answer", () => {
    const state = transcriptFromMessages([
      {
        role: "user",
        content: "(context: view=library, paper=li_2023_x)\n这篇讲了什么？",
        timestamp: TS,
      },
      {
        role: "assistant",
        content: [
          { type: "thinking", text: "先读摘要" },
          { type: "text", text: "它讲了……" },
        ],
        timestamp: TS + 1000,
      },
    ]);
    expect(items(state).map((item) => item.kind)).toEqual([
      "user",
      "thinking",
      "assistant",
    ]);
    expect(items(state)[0]).toMatchObject({
      kind: "user",
      text: "这篇讲了什么？",
      context: "(context: view=library, paper=li_2023_x)",
    });
  });

  it("pairs tool calls with their results by id", () => {
    const state = transcriptFromMessages([
      {
        role: "assistant",
        content: [
          { type: "toolCall", id: "call-1", name: "mcp__paper_vault__search_papers", arguments: { query: "x" } },
          { type: "toolCall", id: "call-2", name: "mcp__paper_vault__delete_papers", arguments: { keys: ["k"] } },
        ],
        timestamp: TS,
      },
      {
        role: "toolResult",
        toolCallId: "call-1",
        toolName: "mcp__paper_vault__search_papers",
        content: [{ type: "text", text: '{"total":2}' }],
        isError: false,
        timestamp: TS,
      },
      {
        role: "toolResult",
        toolCallId: "call-2",
        toolName: "mcp__paper_vault__delete_papers",
        content: [{ type: "text", text: "blocked" }],
        isError: true,
        timestamp: TS,
      },
    ]);
    expect(items(state)).toHaveLength(2);
    expect(items(state)[0]).toMatchObject({
      kind: "tool",
      name: "search_papers",
      status: "ok",
      result: '{"total":2}',
    });
    expect(items(state)[1]).toMatchObject({ status: "error", result: "blocked" });
  });

  it("renders a stored artifact call as a card", () => {
    const state = transcriptFromMessages([
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "call-a",
            name: `mcp__paper_vault__${ARTIFACT_TOOL_NAME}`,
            arguments: { kind: "markdown", title: "Note", text: "hello" },
          },
        ],
        timestamp: TS,
      },
      {
        role: "toolResult",
        toolCallId: "call-a",
        content: [{ type: "text", text: "Rendered" }],
        isError: false,
        timestamp: TS,
      },
    ]);
    expect(items(state)).toHaveLength(1);
    expect(items(state)[0]).toMatchObject({ kind: "artifact" });
  });

  it("skips system messages and unknown roles", () => {
    const state = transcriptFromMessages([
      { role: "system", content: "" },
      { role: "bashExecution", command: "ls" },
      { role: "user", content: "hello", timestamp: TS },
    ]);
    expect(items(state)).toHaveLength(1);
  });
});

describe("splitPromptContext", () => {
  it("splits the panel's context prefix from the question", () => {
    expect(
      splitPromptContext("(context: view=paper, selected=2)\n把这两篇对比一下"),
    ).toEqual({
      context: "(context: view=paper, selected=2)",
      text: "把这两篇对比一下",
    });
  });

  it("leaves a plain prompt alone", () => {
    expect(splitPromptContext("  hello  ")).toEqual({ text: "hello" });
  });
});

describe("formatWhen", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");

  it("describes recent times coarsely", () => {
    expect(formatWhen("2026-12-06T11:59:50.000Z", now)).toBe("just now");
    expect(formatWhen("2026-12-06T11:30:00.000Z", now)).toBe("30 min ago");
    expect(formatWhen("2026-12-06T08:00:00.000Z", now)).toBe("4 h ago");
    expect(formatWhen("2026-12-04T12:00:00.000Z", now)).toBe("2 d ago");
  });

  it("shows a timestamp for old sessions and nothing for garbage", () => {
    expect(formatWhen("2026-11-01T09:30:00.000Z", now)).toBe("2026-11-01 09:30");
    expect(formatWhen("not a date", now)).toBe("");
  });
});

describe("buildPromptContext", () => {
  it("describes the visible view", () => {
    expect(
      buildPromptContext({
        view: "library",
        label: "topic/rna",
        paperKey: "li_2023_x",
        selectedCount: 2,
      }),
    ).toBe("(context: view=library, label=topic/rna, paper=li_2023_x, selected=2)");
  });

  it("returns an empty string when there is nothing to say", () => {
    expect(buildPromptContext({})).toBe("");
    expect(buildPromptContext({ selectedCount: 0 })).toBe("");
  });
});
