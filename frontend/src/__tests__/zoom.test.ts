import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEFAULT_ZOOM,
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  resetZoom,
  zoomForShortcut,
  zoomIn,
  zoomOut,
} from "../zoom";

describe("zoom", () => {
  it("resets Ctrl+0 to the 1.0 default", () => {
    expect(DEFAULT_ZOOM).toBe(1.0);
    expect(resetZoom()).toBe(1.0);
    expect(zoomForShortcut("0", 1.4)).toBe(1.0);
  });

  it("steps zoom by 0.1 and clamps to 0.3-2.0", () => {
    expect(ZOOM_STEP).toBe(0.1);
    expect(zoomForShortcut("=", 1.0)).toBeCloseTo(1.1);
    expect(zoomForShortcut("+", 1.0)).toBeCloseTo(1.1);
    expect(zoomForShortcut("-", 1.0)).toBeCloseTo(0.9);
    expect(zoomForShortcut("=", MAX_ZOOM)).toBe(MAX_ZOOM);
    expect(zoomForShortcut("-", MIN_ZOOM)).toBe(MIN_ZOOM);
    expect(zoomForShortcut("x", 1.0)).toBeNull();
    expect(zoomIn(1.0)).toBeCloseTo(1.1);
    expect(zoomOut(1.0)).toBeCloseTo(0.9);
  });

  it("documents the 1.0 default zoom in dev-workflow", () => {
    const doc = readFileSync(resolve(__dirname, "../../../docs/dev-workflow.md"), "utf8");
    expect(doc).toContain("loadNumber(LS_KEY_ZOOM, 1.0)");
    expect(doc).not.toMatch(/loadNumber\(LS_KEY_ZOOM, 0\.8\)/);
  });

  it("keyboard shortcuts dialog does not mention 100% zoom", () => {
    const dialog = readFileSync(
      resolve(__dirname, "../components/KeyboardShortcutsDialog.tsx"),
      "utf8",
    );
    expect(dialog).toContain("Reset zoom");
    expect(dialog).not.toContain("100%");
  });
});
