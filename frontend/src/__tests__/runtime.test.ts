import { describe, expect, it } from "vitest";

import {
  PROBE_TOTAL_MS,
  attachmentWithinLimits,
  isPathWithinDir,
  isUiStateKey,
  joinForPlatform,
  probeDelay,
  probeTimedOut,
  resolvePythonCommand,
  shouldRetryBackendStart,
} from "../../../shared/runtime";

describe("resolvePythonCommand", () => {
  it("prefers the POSIX venv when it exists", () => {
    const exists = (candidate: string) => candidate === "/app/.venv/bin/python3";

    expect(resolvePythonCommand("/app", "linux", exists)).toEqual({
      cmd: "/app/.venv/bin/python3",
      args: ["-m", "uvicorn"],
    });
  });

  it("uses the Windows venv layout when it exists", () => {
    const exists = (candidate: string) =>
      candidate === "C:\\app\\.venv\\Scripts\\python.exe";

    expect(resolvePythonCommand("C:\\app", "win32", exists)).toEqual({
      cmd: "C:\\app\\.venv\\Scripts\\python.exe",
      args: ["-m", "uvicorn"],
    });
  });

  it("falls back to uv on POSIX", () => {
    expect(resolvePythonCommand("/app", "linux", () => false)).toEqual({
      cmd: "uv",
      args: ["run", "--extra", "server", "python", "-m", "uvicorn"],
    });
  });

  it("falls back to uv.cmd on Windows", () => {
    expect(resolvePythonCommand("C:\\app", "win32", () => false)).toEqual({
      cmd: "uv.cmd",
      args: ["run", "--extra", "server", "python", "-m", "uvicorn"],
    });
  });
});

describe("joinForPlatform", () => {
  it("joins with forward slashes on POSIX", () => {
    expect(joinForPlatform("linux", "/app", "sub", "file")).toBe("/app/sub/file");
  });

  it("joins with backslashes on Windows", () => {
    expect(joinForPlatform("win32", "C:\\app", "sub", "file")).toBe(
      "C:\\app\\sub\\file",
    );
  });
});

describe("readiness probe schedule", () => {
  it("polls quickly at first, then backs off", () => {
    expect(probeDelay(0)).toBe(500);
    expect(probeDelay(9_999)).toBe(500);
    expect(probeDelay(10_000)).toBe(1000);
    expect(probeDelay(59_999)).toBe(1000);
    expect(probeDelay(60_000)).toBe(2000);
  });

  it("does not give up before the multi-minute budget", () => {
    expect(probeTimedOut(29_000)).toBe(false);
    expect(probeTimedOut(PROBE_TOTAL_MS - 1)).toBe(false);
    expect(probeTimedOut(PROBE_TOTAL_MS)).toBe(true);
  });
});

describe("shouldRetryBackendStart", () => {
  it("retries an early exit while attempts remain", () => {
    expect(shouldRetryBackendStart(true, 1, 3)).toBe(true);
  });

  it("stops after the last attempt", () => {
    expect(shouldRetryBackendStart(true, 3, 3)).toBe(false);
  });

  it("never retries a readiness timeout", () => {
    expect(shouldRetryBackendStart(false, 1, 3)).toBe(false);
  });
});

describe("attachmentWithinLimits", () => {
  it("accepts a normal file", () => {
    expect(attachmentWithinLimits(1024, 0)).toBe(true);
  });

  it("rejects a file over the per-file budget", () => {
    expect(attachmentWithinLimits(201 * 1024 * 1024, 0)).toBe(false);
  });

  it("rejects a cumulative overrun", () => {
    expect(attachmentWithinLimits(200 * 1024 * 1024, 400 * 1024 * 1024)).toBe(
      false,
    );
  });

  it("rejects a negative size", () => {
    expect(attachmentWithinLimits(-1, 0)).toBe(false);
  });
});

describe("isUiStateKey", () => {
  it("accepts every key the renderer persists", () => {
    for (const key of [
      "preview-panel-pos",
      "preview-panel-size",
      "preview-visible",
      "sidebar-collapsed",
      "open-tabs",
      "active-tab-id",
      "pdf-dark-mode",
      "pdfjs-history",
      "theme",
      "zoom",
      "sidebar-width",
      "paper-sidebar-width",
      "paper-sidebar-open",
      "last-paper-sidebar-width",
      "page-size",
      "agent-open",
      "agent-width",
      "agent-height",
      "agent-expanded",
      "agent-dock",
      "inbox-entry-stars",
      "inbox-col-widths",
      "attach-file-dir",
    ]) {
      expect(isUiStateKey(key)).toBe(true);
    }
  });

  it("accepts per-document prefixed keys", () => {
    expect(isUiStateKey("pdf-zoom:paper1:a.pdf")).toBe(true);
    expect(isUiStateKey("pdf-pinned:paper1:a.pdf")).toBe(true);
    expect(isUiStateKey("pdf-zoom:")).toBe(false);
    expect(isUiStateKey("pdf-pinned:")).toBe(false);
    expect(isUiStateKey("pdf-zoom:a".padEnd(600, "x"))).toBe(false);
  });

  it("accepts open-tabs and active-tab-id as UI state keys", () => {
    expect(isUiStateKey("open-tabs")).toBe(true);
    expect(isUiStateKey("active-tab-id")).toBe(true);
  });

  it("rejects unknown and prototype-pollution keys", () => {
    expect(isUiStateKey("__proto__")).toBe(false);
    expect(isUiStateKey("constructor")).toBe(false);
    expect(isUiStateKey("other")).toBe(false);
    expect(isUiStateKey(null)).toBe(false);
  });
});

describe("isPathWithinDir", () => {
  it("accepts a POSIX child and the directory itself", () => {
    expect(isPathWithinDir("/app/renderer/index.html", "/app/renderer")).toBe(true);
    expect(isPathWithinDir("/app/renderer", "/app/renderer/")).toBe(true);
  });

  it("rejects a sibling with a shared prefix", () => {
    expect(isPathWithinDir("/app/renderer-evil/x", "/app/renderer")).toBe(false);
  });

  it("compares Windows paths from a file URL", () => {
    expect(
      isPathWithinDir("/C:/app/renderer/index.html", "C:\\app\\renderer"),
    ).toBe(true);
  });
});
