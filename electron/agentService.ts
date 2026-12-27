/**
 * Owns the in-app agent child process (Pi in RPC mode).
 *
 * Responsibilities, in order of importance:
 *
 * 1. Spawn `pi --mode rpc` with an app-private workspace and session directory.
 * 2. Own the JSONL framing: commands out on stdin, records in from stdout.
 * 3. Forward every record to the renderer and keep a small status snapshot.
 * 4. Persist the session file so the panel can resume after a restart.
 *
 * No agent logic lives here. Tool calls go to the Paper Vault MCP server, so the
 * shell never touches the library's data files. See `docs/embedded-agent.md`.
 */

import fs from "fs";
import os from "os";
import path from "path";
import { spawn, type ChildProcess } from "child_process";

import {
  AGENT_EXTENSION_COMMAND,
  AGENT_WORKSPACE_FILES,
  agentExtensionPath,
  agentPaths,
  appendAndSplitLines,
  buildAuditEntry,
  buildMcpConfig,
  buildPiArgs,
  buildWorkspaceInstructions,
  mcpServerNames,
  summarizeSessionFile,
  resolveMcpServerCommand,
  resolvePiCommand,
  userPiAgentDir,
  type AgentSessionSummary,
  type AgentStatus,
} from "../shared/agentProtocol";

/** Resolved runtime settings, read from `config.json` by the caller. */
export interface AgentConfig {
  /** Path or name of the `pi` executable; empty means "pi" from PATH. */
  piCli?: string | null;
  /** Model pattern handed to `--model`. */
  model?: string | null;
  /** Thinking level handed to `--thinking`. */
  thinkingLevel?: string | null;
}

export interface AgentServiceOptions {
  dataDir: string;
  projectRoot: string;
  platform?: string;
  config?: AgentConfig;
  exists?: (candidate: string) => boolean;
  /** Called for every record Pi writes to stdout. */
  onRecord: (record: Record<string, unknown>) => void;
  /** Called whenever the status snapshot changes. */
  onStatus: (status: AgentStatus) => void;
  /**
   * Whether a renderer can answer confirmation dialogs. Without one, Pi would
   * wait for a reply that never comes, so such requests are refused at once.
   */
  hasRenderer?: () => boolean;
}

/** Commands the shell may send; everything else is a programming error. */
type AgentCommand = Record<string, unknown> & { type: string };

type AgentPaths = ReturnType<typeof agentPaths>;

export class AgentService {
  private readonly paths: AgentPaths;
  private readonly config: AgentConfig;
  private child: ChildProcess | null = null;
  private pending: Uint8Array = new Uint8Array(0);
  private commandId = 0;
  private starting: Promise<AgentStatus> | null = null;
  private status: AgentStatus = { state: "stopped" };
  /** `toolCallId` → arguments, kept until the call finishes so it can be audited. */
  private readonly toolArgs = new Map<string, unknown>();
  /** Command id → resolver for `request()`. */
  private readonly pendingRequests = new Map<
    string,
    (record: Record<string, unknown>) => void
  >();

  constructor(private readonly options: AgentServiceOptions) {
    this.paths = agentPaths(
      options.dataDir,
      options.platform ?? (process.platform === "win32" ? "win32" : "linux"),
    );
    this.config = options.config ?? {};
  }

  getStatus(): AgentStatus {
    return { ...this.status };
  }

  /** Start the child process; resolves once Pi is running. Idempotent. */
  async start(options: { resume?: boolean } = {}): Promise<AgentStatus> {
    if (this.child) return this.getStatus();
    if (this.starting) return this.starting;

    this.starting = this.bootstrap(options.resume ?? true).finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async bootstrap(resume: boolean): Promise<AgentStatus> {
    this.setStatus({ state: "starting" });
    try {
      await this.prepareWorkspace();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus({ state: "error", error: `workspace: ${message}` });
      return this.getStatus();
    }

    const piCmd = resolvePiCommand({
      config: this.config.piCli,
      env: process.env.PAPER_VAULT_PI_CLI ?? null,
    });
    const sessionId = resume ? this.readSessionId() : null;
    const platform = this.options.platform ?? process.platform;
    const extensionPath = agentExtensionPath(this.options.projectRoot, platform);
    if (!fs.existsSync(extensionPath)) {
      // Fail closed: without the extension there is no confirmation gate.
      this.setStatus({
        state: "error",
        error: `The agent extension is missing: ${extensionPath}`,
      });
      return this.getStatus();
    }
    const args = buildPiArgs({
      sessionDir: this.paths.sessions,
      sessionId,
      extensionPaths: [extensionPath],
      model: this.config.model,
      thinkingLevel: this.config.thinkingLevel,
    });

    const child = spawn(piCmd, args, {
      cwd: this.paths.workspace,
      env: { ...process.env, PI_CODING_AGENT_SESSION_DIR: this.paths.sessions },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.pending = new Uint8Array(0);

    child.stdout?.on("data", (chunk: Buffer) => this.handleChunk(chunk));
    child.stderr?.on("data", (chunk: Buffer) => this.appendStderr(chunk));
    child.on("error", (error: Error) => {
      if (this.child !== child) return;
      this.setStatus({
        state: "error",
        error: `cannot start ${piCmd}: ${error.message}`,
      });
      this.child = null;
    });
    child.on("exit", (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.status.state === "error") return;
      this.setStatus({
        state: "stopped",
        ...(code ? { error: `pi exited with code ${code}` } : {}),
        ...(signal ? { error: `pi exited on ${signal}` } : {}),
      });
    });

    // Ask for the session identity so a resumed panel can show it, and for the
    // command list that proves the approval-gate extension loaded.
    this.send({ type: "get_state" });
    this.send({ type: "get_commands" });
    this.setStatus({ state: "idle", error: undefined });
    return this.getStatus();
  }

  /** Send a user prompt. Steers the current run when the agent is busy. */
  prompt(
    text: string,
    options: { behavior?: "steer" | "followUp" } = {},
  ): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const child = this.child;
    if (!child?.stdin || child.stdin.destroyed) return false;
    const streaming = this.status.state === "running";
    const command: AgentCommand = { type: "prompt", message: trimmed };
    if (streaming) {
      command.streamingBehavior = options.behavior ?? "steer";
    }
    this.setStatus({ state: "running" });
    this.send(command);
    return true;
  }

  /** Abort the active run; Pi stays available for the next prompt. */
  abort(): void {
    if (!this.child) return;
    this.send({ type: "abort" });
  }

  /** Start a fresh session and forget the resumed one. */
  newSession(): void {
    if (!this.child) return;
    this.send({ type: "new_session" });
    this.writeState({ sessionId: null, sessionFile: null });
    this.setStatus({ sessionFile: undefined, sessionId: undefined });
  }

  /**
   * Past sessions, newest first.
   *
   * Read from the session directory rather than from Pi, so the list is
   * available before a child process exists.
   */
  listSessions(limit = 50): AgentSessionSummary[] {
    let names: string[];
    try {
      names = fs.readdirSync(this.paths.sessions);
    } catch {
      return [];
    }
    const sessions: AgentSessionSummary[] = [];
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(this.paths.sessions, name);
      let text: string;
      let updatedAt: string | undefined;
      try {
        const stat = fs.statSync(file);
        updatedAt = stat.mtime.toISOString();
        // A long session can be large; the first megabyte carries the header,
        // the first user message, and the message count in practice.
        const handle = fs.openSync(file, "r");
        try {
          const buffer = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
          const read = fs.readSync(handle, buffer, 0, buffer.length, 0);
          text = buffer.subarray(0, read).toString("utf8");
        } finally {
          fs.closeSync(handle);
        }
      } catch {
        continue;
      }
      const summary = summarizeSessionFile(file, text, updatedAt);
      if (summary) sessions.push(summary);
    }
    sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return sessions.slice(0, limit);
  }

  /** Messages of the current session, used to restore the transcript. */
  async getMessages(): Promise<unknown[]> {
    if (!this.child) return [];
    const response = await this.request({ type: "get_messages" });
    const data = response.data as { messages?: unknown } | undefined;
    return Array.isArray(data?.messages) ? data.messages : [];
  }

  /** Switch Pi to another session file and return its messages. */
  async openSession(sessionPath: string): Promise<{
    messages: unknown[];
    sessionId?: string;
  }> {
    if (!this.child) throw new Error("The agent is not running");
    const allowedRoot = `${path.resolve(this.paths.sessions)}${path.sep}`;
    if (!path.resolve(sessionPath).startsWith(allowedRoot)) {
      throw new Error("Refusing to open a session outside the agent session directory");
    }
    const switched = await this.request({
      type: "switch_session",
      sessionPath,
    });
    const data = switched.data as { cancelled?: unknown } | undefined;
    if (data?.cancelled === true) throw new Error("The session switch was cancelled");
    const state = await this.request({ type: "get_state" });
    const stateData = state.data as { sessionId?: unknown } | undefined;
    const messages = await this.request({ type: "get_messages" });
    const messageData = messages.data as { messages?: unknown } | undefined;
    return {
      messages: Array.isArray(messageData?.messages) ? messageData.messages : [],
      ...(typeof stateData?.sessionId === "string"
        ? { sessionId: stateData.sessionId }
        : {}),
    };
  }

  /** Stop the child process (app shutdown, or an explicit "stop"). */
  stop(): void {
    const child = this.child;
    this.child = null;
    if (!child) return;
    try {
      child.stdin?.end();
    } catch {
      // The pipe may already be closed; killing below is the fallback.
    }
    const timer = setTimeout(() => {
      if (!child.killed) child.kill();
    }, 3000);
    timer.unref?.();
    this.setStatus({ state: "stopped" });
  }

  private async prepareWorkspace(): Promise<void> {
    await fs.promises.mkdir(this.paths.sessions, { recursive: true });
    await fs.promises.mkdir(path.join(this.paths.workspace, ".pi"), {
      recursive: true,
    });

    const exists = this.options.exists ?? ((candidate: string) => fs.existsSync(candidate));
    const mcpCommand = resolveMcpServerCommand(
      this.options.projectRoot,
      this.options.platform ?? process.platform,
      exists,
    );
    const mcpConfig = buildMcpConfig(mcpCommand, {
      cwd: this.paths.workspace,
      projectRoot: this.options.projectRoot,
      disabledServers: this.userMcpServerNames(),
    });
    await this.writeIfChanged(
      path.join(this.paths.workspace, AGENT_WORKSPACE_FILES.mcpConfig),
      mcpConfig,
    );

    // App-owned: rewritten on every start so an upgrade's instructions take
    // effect (it states the tool boundary, which changes between releases).
    await this.writeIfChanged(
      path.join(this.paths.workspace, AGENT_WORKSPACE_FILES.instructions),
      buildWorkspaceInstructions({
        appName: "Paper Vault",
        dataDir: this.options.dataDir,
      }),
    );
  }

  /**
   * Names of the user's own MCP servers.
   *
   * They are disabled in the generated project config so the panel starts only
   * the library server; unrelated flatpak/network servers would otherwise be
   * launched on every agent start.
   */
  private userMcpServerNames(): string[] {
    const agentDir = userPiAgentDir({
      env: process.env.PI_CODING_AGENT_DIR ?? null,
      home: os.homedir(),
      platform: this.options.platform ?? process.platform,
    });
    try {
      return mcpServerNames(
        fs.readFileSync(path.join(agentDir, "mcp.json"), "utf8"),
      );
    } catch {
      return [];
    }
  }

  private async writeIfChanged(file: string, content: string): Promise<void> {    try {
      const current = await fs.promises.readFile(file, "utf8");
      if (current === content) return;
    } catch {
      // Missing file: fall through and write it.
    }
    await fs.promises.writeFile(file, content, "utf8");
  }

  private handleChunk(chunk: Buffer): void {
    const { lines, pending } = appendAndSplitLines(
      new Uint8Array(this.pending),
      new Uint8Array(chunk),
    );
    this.pending = pending;
    for (const line of lines) {
      if (!line.trim()) continue;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        this.appendStderr(Buffer.from(`unparsed record: ${line.slice(0, 200)}\n`));
        continue;
      }
      this.handleRecord(record);
    }
  }

  private handleRecord(record: Record<string, unknown>): void {
    if (record.type === "tool_execution_start") {
      const id = record.toolCallId;
      if (typeof id === "string") this.toolArgs.set(id, record.args);
    }
    if (record.type === "response" && typeof record.id === "string") {
      const resolvePending = this.pendingRequests.get(record.id);
      if (resolvePending) {
        this.pendingRequests.delete(record.id);
        resolvePending(record);
      }
    }
    this.trackState(record);
    this.appendAudit(record);
    if (record.type === "extension_ui_request") {
      this.answerExtensionDialog(record);
    }
    this.options.onRecord(record);
  }

  /**
   * Route extension dialogs.
   *
   * Only `confirm` has a renderer surface (the approval card); it is forwarded
   * and the answer arrives through `answerDialog`. Every other dialog method is
   * refused at once so an extension cannot stall the run, and fire-and-forget
   * requests (`notify`, `setStatus`, …) expect no reply at all.
   */
  private answerExtensionDialog(record: Record<string, unknown>): void {
    const method = record.method;
    if (
      method !== "select" &&
      method !== "confirm" &&
      method !== "input" &&
      method !== "editor"
    ) {
      return;
    }
    const id = record.id;
    if (typeof id !== "string") return;
    if (method === "confirm" && (this.options.hasRenderer?.() ?? true)) return;
    this.answerDialog(id, false);
  }

  /** Answer a forwarded `confirm` request. */
  answerDialog(id: string, confirmed: boolean): void {
    this.send({ type: "extension_ui_response", id, confirmed });
  }

  private trackState(record: Record<string, unknown>): void {
    switch (record.type) {
      case "agent_start":
        this.setStatus({ state: "running" });
        break;
      case "agent_settled":
        this.setStatus({ state: "idle" });
        break;
      case "thinking_level_changed": {
        const level = record.level;
        if (typeof level === "string") this.setStatus({ thinkingLevel: level });
        break;
      }
      case "response": {
        if (record.command === "get_commands" && record.success === true) {
          this.verifyExtension(record.data);
          break;
        }
        if (record.command === "prompt" && record.success === false) {
          // The prompt never started a run, so no `agent_settled` will arrive.
          this.setStatus({ state: "idle" });
          break;
        }
        if (record.command !== "get_state" || record.success !== true) break;
        const data = record.data as
          | { sessionFile?: unknown; sessionId?: unknown; model?: unknown; thinkingLevel?: unknown }
          | undefined;
        if (!data) break;
        const sessionFile = typeof data.sessionFile === "string" ? data.sessionFile : undefined;
        const sessionId = typeof data.sessionId === "string" ? data.sessionId : undefined;
        const model = describeModel(data.model);
        const thinkingLevel =
          typeof data.thinkingLevel === "string" ? data.thinkingLevel : undefined;
        this.setStatus({
          ...(sessionFile ? { sessionFile } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(model ? { model } : {}),
          ...(thinkingLevel ? { thinkingLevel } : {}),
        });
        if (sessionId) {
          this.writeState({ sessionId, sessionFile: sessionFile ?? null });
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * Fail closed when the approval-gate extension is missing.
   *
   * The gate is what stops an unconfirmed delete; an agent without it must not
   * run at all rather than silently lose the confirmation step.
   */
  private verifyExtension(data: unknown): void {
    const commands =
      (data as { commands?: { name?: unknown }[] } | undefined)?.commands ?? [];
    const loaded = commands.some(
      (command) => command.name === AGENT_EXTENSION_COMMAND,
    );
    if (loaded) return;
    this.setStatus({
      state: "error",
      error: `The agent extension is missing (no /${AGENT_EXTENSION_COMMAND} command); refusing to run without the confirmation gate`,
    });
    this.stop();
  }

  private send(command: AgentCommand): void {
    const child = this.child;
    if (!child?.stdin || child.stdin.destroyed) return;
    this.commandId += 1;
    const payload = { id: `pv-${this.commandId}`, ...command };
    try {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.appendStderr(Buffer.from(`write failed: ${message}\n`));
    }
  }

  /**
   * Send one command and wait for its response.
   *
   * RPC responses carry the command id; matching on it is what makes
   * `openSession` (switch → get_state → get_messages) reliable.
   */
  private request(
    command: AgentCommand,
    timeoutMs = 20_000,
  ): Promise<Record<string, unknown>> {
    if (!this.child) return Promise.reject(new Error("The agent is not running"));
    this.commandId += 1;
    const id = `pv-${this.commandId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`No response to ${command.type} within ${timeoutMs} ms`));
      }, timeoutMs);
      timer.unref?.();
      this.pendingRequests.set(id, (record) => {
        clearTimeout(timer);
        resolve(record);
      });
      this.send({ ...command, id });
    });
  }

  private setStatus(patch: Partial<AgentStatus>): void {
    const next: AgentStatus = { ...this.status, ...patch };
    const changed = (Object.keys(next) as (keyof AgentStatus)[]).some(
      (key) => next[key] !== this.status[key],
    );
    if (!changed) return;
    this.status = next;
    this.options.onStatus({ ...next });
  }

  /** Record writes the agent performed, one JSON line per tool call. */
  private appendAudit(record: Record<string, unknown>): void {
    if (record.type !== "tool_execution_end") return;
    const callId = typeof record.toolCallId === "string" ? record.toolCallId : "";
    const args = callId ? this.toolArgs.get(callId) : undefined;
    if (callId) this.toolArgs.delete(callId);
    const entry = buildAuditEntry(record, new Date().toISOString(), {
      sessionId: this.status.sessionId,
      args,
    });
    if (!entry) return;
    try {
      fs.appendFileSync(this.paths.auditFile, `${JSON.stringify(entry)}\n`);
    } catch {
      // Auditing must never break the run it observes.
    }
  }

  private appendStderr(chunk: Buffer): void {
    try {
      fs.appendFileSync(this.paths.logFile, chunk);
    } catch {
      // Diagnostics are best-effort; never fail a run over a log write.
    }
  }

  private readSessionId(): string | null {
    try {
      const raw = JSON.parse(fs.readFileSync(this.paths.stateFile, "utf8")) as {
        sessionId?: unknown;
      };
      return typeof raw.sessionId === "string" && raw.sessionId ? raw.sessionId : null;
    } catch {
      return null;
    }
  }

  private writeState(state: {
    sessionId: string | null;
    sessionFile: string | null;
  }): void {
    try {
      fs.mkdirSync(this.paths.agentDir, { recursive: true });
      fs.writeFileSync(
        this.paths.stateFile,
        `${JSON.stringify(state, null, 2)}\n`,
        "utf8",
      );
    } catch {
      // Losing the resume pointer only costs one extra session, not data.
    }
  }
}

/** `{provider, id, name}` → `"provider/id"`, falling back to a name. */
function describeModel(model: unknown): string | undefined {
  if (!model || typeof model !== "object") return undefined;
  const record = model as { provider?: unknown; id?: unknown; name?: unknown };
  const id = typeof record.id === "string" ? record.id : undefined;
  const provider = typeof record.provider === "string" ? record.provider : undefined;
  if (provider && id) return `${provider}/${id}`;
  if (id) return id;
  return typeof record.name === "string" ? record.name : undefined;
}
