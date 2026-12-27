import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("child_process", () => ({ spawn: vi.fn() }));

import { spawn } from "child_process";
import { AgentService } from "../../../electron/agentService";
import type { AgentStatus } from "../../../shared/agentProtocol";

class FakeStdin extends EventEmitter {
  destroyed = false;
  written: string[] = [];

  write(chunk: string): boolean {
    this.written.push(chunk);
    return true;
  }

  end(): void {
    this.destroyed = true;
  }
}

class FakeChild extends EventEmitter {
  stdin = new FakeStdin();
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

let tmpRoot: string;
let dataDir: string;
let projectRoot: string;
let previousPiAgentDir: string | undefined;

function writeExtension(): void {
  const extensionDir = path.join(projectRoot, "agent");
  fs.mkdirSync(extensionDir, { recursive: true });
  fs.writeFileSync(path.join(extensionDir, "pv-agent.ts"), "// stub\n");
}

function makeService(): { service: AgentService; statuses: AgentStatus[] } {
  const statuses: AgentStatus[] = [];
  const service = new AgentService({
    dataDir,
    projectRoot,
    platform: "linux",
    config: { piCli: "pi" },
    onRecord: () => {},
    onStatus: (status) => statuses.push(status),
  });
  return { service, statuses };
}

function spawnedChild(spawnMock: ReturnType<typeof vi.mocked<typeof spawn>>, index: number): FakeChild {
  return spawnMock.mock.results[index].value as FakeChild;
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pv-agent-service-"));
  dataDir = path.join(tmpRoot, "data");
  projectRoot = path.join(tmpRoot, "project");
  fs.mkdirSync(projectRoot, { recursive: true });
  previousPiAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = path.join(tmpRoot, "pi-agent");

  const spawnMock = vi.mocked(spawn);
  spawnMock.mockReset();
  spawnMock.mockImplementation(
    () => new FakeChild() as unknown as ChildProcess,
  );
});

afterEach(() => {
  if (previousPiAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousPiAgentDir;
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("AgentService child lifecycle", () => {
  it("ignores a stale child's exit after stop() and start()", async () => {
    writeExtension();
    const { service } = makeService();
    const spawnMock = vi.mocked(spawn);

    await service.start();
    const firstChild = spawnedChild(spawnMock, 0);
    expect(service.getStatus().state).toBe("idle");

    service.stop();
    expect(service.getStatus().state).toBe("stopped");

    await service.start();
    const secondChild = spawnedChild(spawnMock, 1);
    expect(secondChild).not.toBe(firstChild);
    expect(service.getStatus().state).toBe("idle");

    expect(service.prompt("hello")).toBe(true);
    const beforeStaleExit = service.getStatus();
    expect(beforeStaleExit.state).toBe("running");

    firstChild.emit("exit", 1, null);
    firstChild.emit("error", new Error("stale"));

    expect(service.getStatus()).toEqual(beforeStaleExit);
    service.abort();
    expect(
      secondChild.stdin.written.some((line) => line.includes('"abort"')),
    ).toBe(true);
  });

  it("keeps the status unchanged when prompt() has no child", async () => {
    const { service } = makeService();

    expect(service.getStatus().state).toBe("stopped");
    expect(service.prompt("hello")).toBe(false);
    expect(service.getStatus().state).toBe("stopped");

    const failed = await service.start();
    expect(failed.state).toBe("error");
    expect(service.prompt("hello")).toBe(false);
    expect(service.getStatus().state).toBe("error");
  });

  it("clears a stale error after a later successful start", async () => {
    const { service } = makeService();

    const failed = await service.start();
    expect(failed.state).toBe("error");
    expect(failed.error).toContain("agent extension is missing");

    writeExtension();
    const restarted = await service.start();
    expect(restarted.state).toBe("idle");
    expect(restarted.error).toBeUndefined();
    expect(service.getStatus().state).toBe("idle");
    expect(service.getStatus().error).toBeUndefined();
  });
});
