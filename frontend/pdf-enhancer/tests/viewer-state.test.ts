/**
 * Tests for the pdf.js view-history bridge.
 *
 * pdf.js keeps per-document view history (page/zoom/scroll) in the iframe
 * origin's localStorage, which differs between dev and packaged runs; the
 * parent persists it in ui-state.json and hydrates the iframe before the
 * document loads.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PDFJS_HISTORY_KEY,
  hydratePdfHistory,
  installHistorySync,
} from "../src/viewer-state";

beforeEach(() => {
  localStorage.clear();
});

describe("hydratePdfHistory", () => {
  it("replaces pdf.js history with the app-provided value", () => {
    expect(hydratePdfHistory('{"files":[]}')).toBe(true);
    expect(localStorage.getItem(PDFJS_HISTORY_KEY)).toBe('{"files":[]}');
  });

  it("ignores non-string and empty values", () => {
    localStorage.setItem(PDFJS_HISTORY_KEY, "keep");

    expect(hydratePdfHistory(null)).toBe(false);
    expect(hydratePdfHistory("")).toBe(false);
    expect(localStorage.getItem(PDFJS_HISTORY_KEY)).toBe("keep");
  });
});

describe("installHistorySync", () => {
  it("reports writes to pdfjs.history only", () => {
    const report = vi.fn();
    installHistorySync(report);

    localStorage.setItem(PDFJS_HISTORY_KEY, '{"files":[1]}');
    localStorage.setItem("other-key", "x");

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('{"files":[1]}');
  });

  it("uses the latest reporter on re-install", () => {
    const first = vi.fn();
    const second = vi.fn();
    installHistorySync(first);
    installHistorySync(second);

    localStorage.setItem(PDFJS_HISTORY_KEY, "{}");

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith("{}");
  });
});
