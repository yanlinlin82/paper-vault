import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  AGENT_ARTIFACT_TOOL,
  AGENT_AUDIT_TOOLS,
  AGENT_EXTENSION_COMMAND,
  AGENT_MCP_SERVER,
  appendAndSplitLines,
  agentExtensionPath,
  agentPaths,
  buildAuditEntry,
  buildMcpConfig,
  buildPiArgs,
  buildWorkspaceInstructions,
  resolveMcpServerCommand,
  resolvePiCommand,
  shortToolName,
  summarizeSessionFile,
} from "../../../shared/agentProtocol";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("buildPiArgs", () => {
  const base = { sessionDir: "/data/agent/sessions" };

  it("starts Pi in RPC mode inside the trusted workspace", () => {
    const args = buildPiArgs(base);
    expect(args.slice(0, 2)).toEqual(["--mode", "rpc"]);
    expect(args).toContain("--approve");
    expect(args[args.indexOf("--session-dir") + 1]).toBe(base.sessionDir);
  });

  it("keeps the user's terminal extensions out but keeps MCP support", () => {
    const args = buildPiArgs(base);
    expect(args).toContain("--no-extensions");
    expect(args[args.indexOf("--extension") + 1]).toBe("builtin:mcp");
  });

  it("declares the library tools plus the artifact tool", () => {
    const args = buildPiArgs(base);
    expect(args[args.indexOf("--tools") + 1]).toBe(
      `mcp__${AGENT_MCP_SERVER}__*,${AGENT_ARTIFACT_TOOL}`,
    );
  });

  it("loads the app's own extension", () => {
    const args = buildPiArgs({ ...base, extensionPaths: ["/app/agent/pv-agent.ts"] });
    expect(args.filter((arg) => arg === "--extension")).toHaveLength(2);
    expect(args[args.lastIndexOf("--extension") + 1]).toBe("/app/agent/pv-agent.ts");
  });

  it("keeps modal dialogs away from the agent", () => {
    // A dialog blocks the window the agent is driving and it cannot operate it,
    // so the whole command is withheld rather than gated.
    const args = buildPiArgs(base);
    const excluded = args[args.indexOf("--exclude-tools") + 1].split(",");
    expect(excluded).toEqual([`mcp__${AGENT_MCP_SERVER}__ui_show_dialog`]);
    // Destructive calls stay declared; the extension gates them.
    for (const tool of ["delete_papers", "empty_trash"]) {
      expect(args[args.indexOf("--tools") + 1]).toContain(`mcp__${AGENT_MCP_SERVER}__*`);
      expect(excluded).not.toContain(`mcp__${AGENT_MCP_SERVER}__${tool}`);
    }
  });

  it("passes model, thinking level, and a session id to resume", () => {
    const args = buildPiArgs({
      ...base,
      model: "deepseek/deepseek-chat",
      thinkingLevel: "high",
      sessionId: "01a24a03-2828-76ca-9f7d-20c1e2a31962",
    });
    expect(args[args.indexOf("--model") + 1]).toBe("deepseek/deepseek-chat");
    expect(args[args.indexOf("--thinking") + 1]).toBe("high");
    expect(args[args.indexOf("--session-id") + 1]).toBe(
      "01a24a03-2828-76ca-9f7d-20c1e2a31962",
    );
  });

  it("omits optional flags rather than passing empty values", () => {
    const args = buildPiArgs({ ...base, model: null, thinkingLevel: null });
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--thinking");
    expect(args).not.toContain("--session-id");
  });
});

describe("resolveMcpServerCommand", () => {
  it("uses the project virtualenv when it exists", () => {
    const command = resolveMcpServerCommand("/app", "linux", () => true);
    expect(command).toEqual({
      cmd: "/app/.venv/bin/python3",
      args: ["-m", "paper_vault.mcp_server"],
    });
  });

  it("falls back to uv run with the agent extra", () => {
    const command = resolveMcpServerCommand("/app", "linux", () => false);
    expect(command.cmd).toBe("uv");
    expect(command.args).toEqual([
      "run",
      "--project",
      "/app",
      "--extra",
      "agent",
      "python",
      "-m",
      "paper_vault.mcp_server",
    ]);
  });
});

describe("resolvePiCommand", () => {
  it("prefers config, then the environment, then PATH", () => {
    expect(resolvePiCommand({ config: "/opt/pi", env: "/env/pi" })).toBe(
      "/opt/pi",
    );
    expect(resolvePiCommand({ config: "", env: "/env/pi" })).toBe("/env/pi");
    expect(resolvePiCommand({})).toBe("pi");
  });
});

describe("buildMcpConfig", () => {
  it("registers one stdio server running the Paper Vault MCP server", () => {
    const config = JSON.parse(
      buildMcpConfig(
        { cmd: "/app/.venv/bin/python3", args: ["-m", "paper_vault.mcp_server"] },
        { cwd: "/data/agent/workspace", projectRoot: "/app" },
      ),
    );
    const server = config.mcpServers[AGENT_MCP_SERVER];
    expect(server.command).toBe("/app/.venv/bin/python3");
    expect(server.cwd).toBe("/data/agent/workspace");
    expect(server.exposure).toBe("direct");
    expect(server.description).toContain("Paper Vault");
  });
});

describe("buildWorkspaceInstructions", () => {
  it("states the tool boundary and the no-destruction rule", () => {
    const text = buildWorkspaceInstructions({
      appName: "Paper Vault",
      dataDir: "/data",
    });
    expect(text).toContain("no filesystem access");
    expect(text).toContain("Destructive operations");
    expect(text).toContain("/data");
  });
});

describe("appendAndSplitLines", () => {
  it("returns complete lines and keeps the remainder", () => {
    const first = appendAndSplitLines(new Uint8Array(0), encode('{"a":1}\n{"b"'));
    expect(first.lines).toEqual(['{"a":1}']);
    expect(new TextDecoder().decode(first.pending)).toBe('{"b"');

    const second = appendAndSplitLines(first.pending, encode(':2}\n'));
    expect(second.lines).toEqual(['{"b":2}']);
    expect(second.pending).toHaveLength(0);
  });

  it("splits several records in one chunk", () => {
    const result = appendAndSplitLines(new Uint8Array(0), encode("a\nb\nc\n"));
    expect(result.lines).toEqual(["a", "b", "c"]);
  });

  it("accepts CRLF", () => {
    const result = appendAndSplitLines(new Uint8Array(0), encode("a\r\nb\r\n"));
    expect(result.lines).toEqual(["a", "b"]);
  });

  it("survives a multi-byte character split across chunks", () => {
    const bytes = encode("题\n");
    const first = appendAndSplitLines(new Uint8Array(0), bytes.subarray(0, 1));
    expect(first.lines).toEqual([]);
    const second = appendAndSplitLines(first.pending, bytes.subarray(1));
    expect(second.lines).toEqual(["题"]);
  });

  it("does not treat a Unicode line separator as a record boundary", () => {
    const result = appendAndSplitLines(new Uint8Array(0), encode('{"t":"a\u2028b"}\n'));
    expect(result.lines).toEqual(['{"t":"a\u2028b"}']);
  });
});

describe("agentExtensionPath", () => {
  it("points at the extension shipped with the app", () => {
    expect(agentExtensionPath("/app", "linux")).toBe("/app/agent/pv-agent.ts");
  });
});

describe("shortToolName", () => {
  it("strips the MCP prefix and leaves other names alone", () => {
    expect(shortToolName("mcp__paper_vault__delete_papers")).toBe("delete_papers");
    expect(shortToolName("show_artifact")).toBe("show_artifact");
  });
});

describe("buildAuditEntry", () => {
  const end = {
    type: "tool_execution_end",
    toolCallId: "call-1",
    toolName: "mcp__paper_vault__label_papers",
    isError: false,
    durationMs: 12,
  };

  it("records writes with their arguments and session", () => {
    const entry = buildAuditEntry(end, "2026-12-06T00:00:00.000Z", {
      sessionId: "s-1",
      args: { keys: ["k1"], labels: ["topic/rna"], action: "add" },
    });
    expect(entry).toMatchObject({
      at: "2026-12-06T00:00:00.000Z",
      tool: "label_papers",
      isError: false,
      durationMs: 12,
      sessionId: "s-1",
    });
    expect(entry?.args).toContain("topic/rna");
  });

  it("ignores reads, UI commands, and the artifact tool", () => {
    for (const toolName of [
      "mcp__paper_vault__search_papers",
      "mcp__paper_vault__ui_open_paper",
      "show_artifact",
    ]) {
      expect(buildAuditEntry({ ...end, toolName }, "at")).toBeNull();
    }
  });

  it("ignores records that are not finished tool calls", () => {
    expect(buildAuditEntry({ type: "tool_execution_start" }, "at")).toBeNull();
  });

  it("truncates a huge argument snapshot", () => {
    const entry = buildAuditEntry(end, "at", {
      args: { content: "x".repeat(5000) },
    });
    expect(entry?.args.endsWith("…")).toBe(true);
    expect(entry?.args.length).toBeLessThan(500);
  });

  it("covers every tool the audit list names", () => {
    for (const tool of AGENT_AUDIT_TOOLS) {
      const entry = buildAuditEntry(
        { ...end, toolName: `mcp__${AGENT_MCP_SERVER}__${tool}` },
        "at",
      );
      expect(entry?.tool).toBe(tool);
    }
  });
});

describe("summarizeSessionFile", () => {
  const header = {
    type: "session",
    version: 3,
    id: "01a24a03-2828-76ca-9f7d-20c1e2a31962",
    timestamp: "2026-12-06T06:20:50.000Z",
    cwd: "/data/agent/workspace",
  };
  const user = (text: string) => ({
    type: "message",
    id: "e1",
    parentId: null,
    timestamp: "2026-12-06T06:21:00.000Z",
    message: { role: "user", content: text, timestamp: 1765000000000 },
  });
  const assistant = {
    type: "message",
    id: "e2",
    parentId: "e1",
    timestamp: "2026-12-06T06:21:05.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "answer" }],
      timestamp: 1765000005000,
    },
  };
  const toText = (...entries: unknown[]) =>
    entries.map((entry) => JSON.stringify(entry)).join("\n");

  it("reads id, first question, newest timestamp and message count", () => {
    const summary = summarizeSessionFile(
      "/data/agent/sessions/a.jsonl",
      toText(header, user("库里有多少篇论文？"), assistant),
    );
    expect(summary).toEqual({
      path: "/data/agent/sessions/a.jsonl",
      id: "01a24a03-2828-76ca-9f7d-20c1e2a31962",
      title: "库里有多少篇论文？",
      updatedAt: "2026-12-06T06:21:05.000Z",
      messageCount: 2,
    });
  });

  it("ignores the panel's context prefix when titling", () => {
    // Every stored prompt starts with the panel's own context line; using it
    // verbatim makes every history row look identical.
    const summary = summarizeSessionFile(
      "/a.jsonl",
      toText(
        header,
        user("(context: view=library, label=topic/rna)\n把这批论文整理成表格"),
      ),
    );
    expect(summary?.title).toBe("把这批论文整理成表格");
  });

  it("prefers the session name set with /name", () => {
    const summary = summarizeSessionFile(
      "/a.jsonl",
      toText(header, user("question"), {
        type: "session_info",
        id: "k1",
        parentId: "e2",
        timestamp: "2026-12-06T06:30:00.000Z",
        name: "收件箱分诊",
      }),
    );
    expect(summary?.title).toBe("收件箱分诊");
  });

  it("truncates a long first message and collapses whitespace", () => {
    const summary = summarizeSessionFile(
      "/a.jsonl",
      toText(header, user(`${"很长的提问 ".repeat(30)}\n\n第二段`)),
    );
    expect(summary?.title.endsWith("…")).toBe(true);
    expect(summary?.title.length).toBeLessThanOrEqual(81);
  });

  it("falls back to the file's mtime when entries carry no timestamp", () => {
    const summary = summarizeSessionFile(
      "/a.jsonl",
      toText({ type: "message", message: { role: "user", content: "hi" } }),
      "2026-12-06T07:00:00.000Z",
    );
    expect(summary?.updatedAt).toBe("2026-12-06T07:00:00.000Z");
  });

  it("returns null for a file that is not a session", () => {
    expect(summarizeSessionFile("/a.jsonl", "not json")).toBeNull();
    expect(summarizeSessionFile("/a.jsonl", "")).toBeNull();
  });
});

describe("the shipped extension", () => {
  // The extension is loaded into Pi at runtime, so nothing type-checks it
  // against the app. These assertions catch the failure that matters: a gate
  // that silently disappeared while the file still loads.
  const source = readFileSync(
    path.resolve(__dirname, "../../../agent/pv-agent.ts"),
    "utf8",
  );

  it("registers the liveness command the app probes for", () => {
    expect(source).toContain(`"${AGENT_EXTENSION_COMMAND}"`);
  });

  it("gates destructive calls on the server's annotation", () => {
    expect(source).toContain('pi.on("tool_call"');
    expect(source).toContain("destructiveHint");
    expect(source).toContain("ctx.ui.confirm");
    expect(source).toContain("block: true");
  });

  it("registers the artifact tool with a bounded confirmation timeout", () => {
    expect(source).toContain(`name: "${AGENT_ARTIFACT_TOOL}"`);
    expect(source).toMatch(/CONFIRM_TIMEOUT_MS = \d+ \* 60 \* 1000/);
  });
});

describe("agentPaths", () => {
  it("keeps every agent artefact under the data directory", () => {
    const paths = agentPaths("/data", "linux");
    expect(paths.agentDir).toBe("/data/agent");
    expect(paths.workspace).toBe("/data/agent/workspace");
    expect(paths.sessions).toBe("/data/agent/sessions");
    expect(paths.stateFile).toBe("/data/agent/state.json");
    expect(paths.auditFile).toBe("/data/agent/audit.jsonl");
  });
});
