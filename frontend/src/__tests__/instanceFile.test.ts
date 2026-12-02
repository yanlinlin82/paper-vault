import { describe, expect, it } from "vitest";

import {
  removeInstanceFile,
  writeInstanceFile,
} from "../../../shared/instanceFile";
import type {
  InstanceFileSystem,
  InstancePayload,
} from "../../../shared/instanceFile";

const payload: InstancePayload = {
  schema: 1,
  app: "paper-vault",
  version: "1.0.0",
  pid: 123,
  api_url: "http://127.0.0.1:1",
  api_token: "token",
  data_dir: "/data",
  started_at: "2026-12-02T00:00:00Z",
};

function fakeFs(overrides: Partial<InstanceFileSystem> = {}) {
  const calls: string[][] = [];
  const fs: InstanceFileSystem = {
    mkdirSync: (path, options) => {
      calls.push(["mkdir", path, JSON.stringify(options)]);
    },
    writeFileSync: (path, data, options) => {
      calls.push(["write", path, data, JSON.stringify(options)]);
    },
    renameSync: (from, to) => {
      calls.push(["rename", from, to]);
    },
    chmodSync: (path, mode) => {
      calls.push(["chmod", path, String(mode)]);
    },
    unlinkSync: (path) => {
      calls.push(["unlink", path]);
    },
    ...overrides,
  };
  return { calls, fs };
}

describe("writeInstanceFile", () => {
  it("writes atomically with owner-only permissions", () => {
    const { calls, fs } = fakeFs();

    writeInstanceFile("/state/instance.json", "/state", payload, fs);

    expect(calls).toEqual([
      ["mkdir", "/state", JSON.stringify({ recursive: true, mode: 0o700 })],
      [
        "write",
        "/state/instance.json.123.tmp",
        JSON.stringify(payload, null, 2) + "\n",
        JSON.stringify({ mode: 0o600 }),
      ],
      ["rename", "/state/instance.json.123.tmp", "/state/instance.json"],
      ["chmod", "/state/instance.json", String(0o600)],
    ]);
  });
});

describe("removeInstanceFile", () => {
  it("unlinks the discovery file", () => {
    const { calls, fs } = fakeFs();

    removeInstanceFile("/state/instance.json", fs);

    expect(calls).toEqual([["unlink", "/state/instance.json"]]);
  });

  it("ignores a missing file", () => {
    const { fs } = fakeFs({
      unlinkSync: () => {
        throw new Error("ENOENT");
      },
    });

    expect(() => removeInstanceFile("/state/instance.json", fs)).not.toThrow();
  });
});
