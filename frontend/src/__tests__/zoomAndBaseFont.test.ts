import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderHook } from "@testing-library/react";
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
import { useZoomPersistence } from "../useZoomPersistence";

const repoRoot = resolve(__dirname, "../../..");

beforeEach(() => {
  localStorage.clear();
  document.body.style.zoom = "";
});

afterEach(() => {
  document.body.style.zoom = "";
});

describe("REQ-017 zoom defaults and 12px base font", () => {
  it("defaultZoomIs1", () => {
    expect(DEFAULT_ZOOM).toBe(1);
    expect(resetZoom()).toBe(1);
    expect(zoomForShortcut("0", 1.4)).toBe(1);
    expect(zoomForShortcut("0", 0.5)).toBe(1);
  });

  it("zoomStepAndRangeUnchanged", () => {
    expect(ZOOM_STEP).toBe(0.1);
    expect(MIN_ZOOM).toBe(0.3);
    expect(MAX_ZOOM).toBe(2.0);
    expect(zoomForShortcut("=", 1.0)).toBeCloseTo(1.1);
    expect(zoomForShortcut("+", 1.0)).toBeCloseTo(1.1);
    expect(zoomForShortcut("-", 1.0)).toBeCloseTo(0.9);
    expect(zoomIn(1.0)).toBeCloseTo(1.1);
    expect(zoomOut(1.0)).toBeCloseTo(0.9);
    expect(zoomForShortcut("=", MAX_ZOOM)).toBe(MAX_ZOOM);
    expect(zoomForShortcut("-", MIN_ZOOM)).toBe(MIN_ZOOM);
    expect(zoomForShortcut("x", 1.0)).toBeNull();
  });

  it("baseFontSizeIs12px", () => {
    const css = readFileSync(resolve(repoRoot, "frontend/src/App.css"), "utf8");
    const baseBlock = css.match(/html\s*,\s*body\s*,\s*#root\s*\{([^}]*)\}/);
    expect(baseBlock).not.toBeNull();
    expect(baseBlock![1]).toMatch(/font-size\s*:\s*12px\s*;/);
    expect(baseBlock![1]).not.toMatch(/font-size\s*:\s*13px\s*;/);
  });

  it("devWorkflowDocuments1_0Default", () => {
    const doc = readFileSync(resolve(repoRoot, "docs/dev-workflow.md"), "utf8");
    expect(doc).toContain("loadNumber(LS_KEY_ZOOM, 1.0)");
    expect(doc).not.toContain("loadNumber(LS_KEY_ZOOM, 0.8)");
    expect(doc).not.toMatch(/default\s+0\.8/i);
    expect(doc).not.toMatch(/resets\s+to\s+0\.8/i);
    expect(doc).not.toMatch(/default\s+zoom[^\n]*0\.8/i);
  });

  it("storedZoomOverridesDefault", () => {
    localStorage.setItem("paper-vault:zoom", "1.5");

    renderHook(() => useZoomPersistence("paper-vault:zoom"));

    expect(document.body.style.zoom).toBe("1.5");
  });

  it("existingTestsSyncedTo1_0", () => {
    const zoomTest = readFileSync(resolve(repoRoot, "frontend/src/__tests__/zoom.test.ts"), "utf8");
    expect(zoomTest).toMatch(/DEFAULT_ZOOM\)\.toBe\(1(?:\.0)?\)/);
    expect(zoomTest).not.toMatch(/toBe\(0\.8\)/);
    expect(zoomTest).toContain("loadNumber(LS_KEY_ZOOM, 1.0)");
    expect(zoomTest).not.toContain("loadNumber(LS_KEY_ZOOM, 0.8)");

    const persistenceTest = readFileSync(
      resolve(repoRoot, "frontend/src/__tests__/useZoomPersistence.test.ts"),
      "utf8",
    );
    expect(persistenceTest).not.toContain('style.zoom).toBe("0.8")');
    expect(persistenceTest).toMatch(/style\.zoom\)\.toBe\("1(?:\.0)?"\)/);
  });
});
