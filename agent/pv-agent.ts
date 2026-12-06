/**
 * Paper Vault agent extension.
 *
 * Loaded into the panel's own `pi` process with `-e <repo>/agent/pv-agent.ts`
 * (see `docs/embedded-agent.md`). It does two things:
 *
 * 1. Confirmation gate: a destructive MCP tool call asks the panel first. The
 *    question travels as an `extension_ui_request`, which the renderer shows as
 *    an approval card; the answer comes back as `extension_ui_response`.
 * 2. `show_artifact` tool: lets the agent render a result card (clickable paper
 *    list, comparison table, Markdown block) instead of a long table in prose.
 *
 * The extension must not read library data: it only decides about calls and
 * produces UI payloads. Everything the panel shows comes back as tool args.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

/** How long the panel has to answer a destructive call before it is refused. */
const CONFIRM_TIMEOUT_MS = 5 * 60 * 1000;

/** Longest argument snapshot shown in the confirmation card. */
const ARG_PREVIEW_MAX_CHARS = 400;

/** `mcp__paper_vault__delete_papers` → `delete_papers`. */
function shortName(toolName: string): string {
  const match = /^mcp__[A-Za-z0-9_]+?__(.+)$/.exec(toolName);
  return match ? match[1] : toolName;
}

function previewArgs(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  let text: string;
  try {
    text = JSON.stringify(input);
  } catch {
    return "";
  }
  return text.length > ARG_PREVIEW_MAX_CHARS
    ? `${text.slice(0, ARG_PREVIEW_MAX_CHARS)}…`
    : text;
}

export default function (pi: ExtensionAPI) {
  // The app checks `get_commands` for this name after startup and refuses to
  // run the agent when it is missing (fail closed: no gate, no agent).
  pi.registerCommand("pv-agent", {
    description: "Paper Vault agent extension (confirmation gate + result cards)",
    handler: async (_args, ctx) => {
      ctx.ui.notify("Paper Vault agent extension is active", "info");
    },
  });

  pi.on("tool_call", async (event, ctx) => {
    if (!event.toolName.startsWith("mcp__")) return;

    // The MCP server declares `destructiveHint` for deletes, merges and
    // trash-emptying (backend/paper_vault/mcp_server.py), so the gate needs no
    // name list of its own and cannot drift from the server.
    const tool = pi.getAllTools().find((candidate) => candidate.name === event.toolName);
    if (tool?.annotations?.destructiveHint !== true) return;

    if (!ctx.hasUI) {
      return { block: true, reason: "A destructive call needs confirmation, but no UI is attached" };
    }

    const args = previewArgs(event.input);
    const allowed = await ctx.ui.confirm(
      `Allow ${shortName(event.toolName)}?`,
      `This cannot be undone.${args ? `\n${args}` : ""}`,
      { timeout: CONFIRM_TIMEOUT_MS },
    );
    if (!allowed) {
      return { block: true, reason: "The user did not allow this destructive call" };
    }
  });

  pi.registerTool({
    name: "show_artifact",
    label: "Show artifact",
    description:
      "Render a result card in the user's panel instead of writing a long table in prose. " +
      "Use `papers` for a clickable list (keys let the user open each paper), `table` for a " +
      "comparison, and `markdown` for a short write-up. The card is presentation only: keep " +
      "your own answer short and do not repeat the card's content.",
    parameters: Type.Object({
      kind: Type.Union([
        Type.Literal("papers"),
        Type.Literal("table"),
        Type.Literal("markdown"),
      ]),
      title: Type.String({ description: "Card heading, a few words" }),
      papers: Type.Optional(
        Type.Array(
          Type.Object({
            key: Type.String({ description: "Paper key from search_papers/get_paper" }),
            title: Type.Optional(Type.String({ description: "Title as returned by the library" })),
            note: Type.Optional(Type.String({ description: "One-line reason it is listed" })),
          }),
        ),
      ),
      columns: Type.Optional(Type.Array(Type.String())),
      rows: Type.Optional(Type.Array(Type.Array(Type.String()))),
      text: Type.Optional(Type.String({ description: "Markdown body for kind=markdown" })),
    }),
    async execute(_toolCallId, params) {
      const counts = describePayload(params);
      if (!counts) {
        return {
          content: [
            {
              type: "text",
              text: "Artifact rejected: provide `papers` for kind=papers, `columns`+`rows` for kind=table, or `text` for kind=markdown.",
            },
          ],
          isError: true,
        };
      }
      return {
        content: [
          { type: "text", text: `Rendered ${params.kind} card "${params.title}" ${counts}.` },
        ],
      };
    },
  });
}

/** Validate the payload for the requested kind; `null` means "cannot render". */
function describePayload(params: {
  kind: "papers" | "table" | "markdown";
  papers?: unknown[];
  columns?: string[];
  rows?: string[][];
  text?: string;
}): string | null {
  if (params.kind === "papers") {
    if (!Array.isArray(params.papers) || params.papers.length === 0) return null;
    return `(${params.papers.length} papers)`;
  }
  if (params.kind === "table") {
    if (!Array.isArray(params.columns) || !Array.isArray(params.rows)) return null;
    return `(${params.rows.length} rows)`;
  }
  if (typeof params.text !== "string" || params.text.trim() === "") return null;
  return `(${params.text.length} chars)`;
}
