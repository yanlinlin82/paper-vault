import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  loadUiStateKey,
  saveUiStateKey,
  writeFileAtomic,
} from "../../../shared/uiState";

let tmpDir: string;
let stateFile: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pv-ui-state-"));
  stateFile = path.join(tmpDir, "ui-state.json");
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("shared/uiState", () => {
  it("persists both keys when two saves run concurrently", async () => {
    const [first, second] = await Promise.all([
      saveUiStateKey(stateFile, "sidebar-collapsed", true),
      saveUiStateKey(stateFile, "preview-visible", false),
    ]);

    expect(first).toBe(true);
    expect(second).toBe(true);
    const state = JSON.parse(fs.readFileSync(stateFile, "utf-8")) as Record<
      string,
      unknown
    >;
    expect(state["sidebar-collapsed"]).toBe(true);
    expect(state["preview-visible"]).toBe(false);
    expect(await loadUiStateKey(stateFile, "sidebar-collapsed")).toBe(true);
    expect(await loadUiStateKey(stateFile, "preview-visible")).toBe(false);
  });

  it("keeps the file intact when many atomic writes race", async () => {
    const contents = Array.from(
      { length: 30 },
      (_, index) => `{"revision":${index}}\n`,
    );

    await Promise.all(
      contents.map((content) => writeFileAtomic(stateFile, content)),
    );

    const finalContent = fs.readFileSync(stateFile, "utf-8");
    expect(contents).toContain(finalContent);
    expect(JSON.parse(finalContent)).toEqual({
      revision: contents.indexOf(finalContent),
    });
    expect(fs.readdirSync(tmpDir)).toEqual(["ui-state.json"]);
  });

  it("does not overwrite an existing corrupt state file", async () => {
    const corrupt = "{not valid json";
    fs.writeFileSync(stateFile, corrupt, "utf-8");

    const saved = await saveUiStateKey(stateFile, "sidebar-collapsed", true);

    expect(saved).toBe(false);
    expect(fs.readFileSync(stateFile, "utf-8")).toBe(corrupt);
    expect(fs.readdirSync(tmpDir)).toEqual(["ui-state.json"]);
  });
});
