import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  EXTENSION_PORT_CANDIDATES,
  PAIRING_FILE,
  stageExtension,
} from "../../../shared/extension";
import type {
  ExtensionFileSystem,
  PairingPayload,
} from "../../../shared/extension";

const pairing: PairingPayload = {
  api_url: "http://127.0.0.1:47821",
  token: "token",
  ports: EXTENSION_PORT_CANDIDATES,
};

const options = {
  source: "/app/resources/chrome-extension",
  sourceManifest: "/app/resources/chrome-extension/manifest.json",
  target: "/data/chrome-extension",
  pairingPath: `/data/chrome-extension/${PAIRING_FILE}`,
  pairing,
};

function fakeFs(overrides: Partial<ExtensionFileSystem> = {}) {
  const calls: string[][] = [];
  const fs: ExtensionFileSystem = {
    exists: (path) => {
      calls.push(["exists", path]);
      return true;
    },
    mkdir: async (path, opts) => {
      calls.push(["mkdir", path, JSON.stringify(opts)]);
    },
    cp: async (from, to, cpOptions) => {
      calls.push(["cp", from, to, JSON.stringify(cpOptions)]);
    },
    writeFile: async (path, data, writeOptions) => {
      calls.push(["write", path, data, JSON.stringify(writeOptions)]);
    },
    ...overrides,
  };
  return { fs, calls };
}

describe("stageExtension", () => {
  it("copies the extension and writes the pairing file", async () => {
    const { fs, calls } = fakeFs();

    const result = await stageExtension(fs, options);

    expect(result).toEqual({ ok: true, path: "/data/chrome-extension" });
    expect(calls[0]).toEqual(["exists", options.sourceManifest]);
    expect(calls[1][0]).toBe("mkdir");
    expect(calls[1][2]).toBe(JSON.stringify({ recursive: true, mode: 0o700 }));
    expect(calls[2]).toEqual([
      "cp",
      options.source,
      options.target,
      JSON.stringify({ recursive: true }),
    ]);
    expect(calls[3][0]).toBe("write");
    expect(calls[3][1]).toBe(options.pairingPath);
    // owner-only: the staged copy carries the extension token
    expect(calls[3][3]).toBe(JSON.stringify({ mode: 0o600 }));
    expect(JSON.parse(calls[3][2])).toEqual(pairing);
    expect(calls[3][2].endsWith("\n")).toBe(true);
  });

  it("never removes the install directory first", async () => {
    // Chrome tracks a loaded extension by path; recreating the directory
    // would disable the copy the user already installed.
    const { fs, calls } = fakeFs();

    await stageExtension(fs, options);

    expect(calls.map((call) => call[0])).toEqual([
      "exists",
      "mkdir",
      "cp",
      "write",
    ]);
  });

  it("fails cleanly when the bundled extension is missing", async () => {
    const cp = vi.fn();
    const { fs } = fakeFs({ exists: () => false, cp });

    const result = await stageExtension(fs, options);

    expect(result.ok).toBe(false);
    expect(result.error).toContain(options.source);
    expect(cp).not.toHaveBeenCalled();
  });

  it("reports a copy failure instead of claiming success", async () => {
    const { fs } = fakeFs({
      cp: vi.fn().mockRejectedValue(new Error("disk full")),
    });

    const result = await stageExtension(fs, options);

    expect(result).toEqual({
      ok: false,
      path: "/data/chrome-extension",
      error: "disk full",
    });
  });
});

describe("extension port candidates", () => {
  it("stays inside the documented five-port range", () => {
    expect(EXTENSION_PORT_CANDIDATES).toEqual([
      47821, 47822, 47823, 47824, 47825,
    ]);
  });
});

// The extension itself has no test harness (no browser in CI), so these checks
// cover the two failure modes that only show up at runtime: a missing packaged
// file, and an element toggled through `.hidden` whose `display` rule wins.
const EXT_DIR = join(__dirname, "..", "..", "..", "chrome-extension");
const readExt = (name: string) => readFileSync(join(EXT_DIR, name), "utf-8");

describe("chrome-extension package", () => {
  const manifest = JSON.parse(readExt("manifest.json"));

  it("is a manifest v3 extension with localhost-only host access", () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.host_permissions).toEqual([
      "http://127.0.0.1/*",
      "http://localhost/*",
    ]);
    // No <all_urls>: the page reader runs under activeTab instead.
    expect(manifest.permissions).not.toContain("<all_urls>");
    expect(manifest.permissions).toEqual(
      expect.arrayContaining(["activeTab", "scripting", "storage"]),
    );
  });

  it("ships every file the manifest references", () => {
    const referenced = [
      manifest.action.default_popup,
      ...Object.values(manifest.icons ?? {}),
      ...Object.values(manifest.action.default_icon ?? {}),
    ] as string[];
    expect(referenced.length).toBeGreaterThan(0);
    for (const file of referenced) {
      expect(existsSync(join(EXT_DIR, file)), file).toBe(true);
    }
  });

  it("keeps `hidden` stronger than the layout rules", () => {
    // Without this rule the pairing-token field stayed visible after the
    // happy path, because `.field { display: grid }` overrides the UA
    // `[hidden] { display: none }`.
    expect(readExt("popup.css")).toMatch(/\[hidden\]\s*{\s*display:\s*none\s*!important;/);
  });

  it("binds every element id the popup script looks up", () => {
    const html = readExt("popup.html");
    const js = readExt("popup.js");
    const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    const used = [...js.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((id) => !ids.has(id))).toEqual([]);
  });
});
