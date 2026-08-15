/**
 * Tests for keydown forwarding from the pdf.js iframe to the parent app.
 *
 * The parent app handles Ctrl+W (close active paper tab) on its own
 * window/document, but keydown events inside the pdf.js iframe never
 * propagate there. PDFCore must forward the keys the parent owns.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFCore } from "../src/core";

function mockParent(): ReturnType<typeof vi.fn> {
  const postMessage = vi.fn();
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: { postMessage },
  });
  return postMessage;
}

function makeAppReady(): void {
  (window as any).PDFViewerApplication = {
    initialized: true,
    pdfDocument: {},
    pagesCount: 3,
    page: 1,
    pdfViewer: {},
  };
  vi.spyOn(document, "querySelectorAll").mockReturnValue([
    document.createElement("div"),
  ] as any);
}

function keydownMessages(postMessage: ReturnType<typeof vi.fn>): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === "KEYDOWN");
}

describe("PDFCore keydown forwarding", () => {
  let core: PDFCore;

  beforeEach(() => {
    makeAppReady();
    core = new PDFCore();
    core.init();
  });

  afterEach(() => {
    core.destroy();
    vi.restoreAllMocks();
  });

  it("forwards Ctrl+W to the parent and prevents the default action", () => {
    const postMessage = mockParent();

    const evt = new KeyboardEvent("keydown", {
      key: "w",
      ctrlKey: true,
      cancelable: true,
    });
    expect(document.dispatchEvent(evt)).toBe(false); // preventDefault() called

    const messages = keydownMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({
      key: "w",
      ctrlKey: true,
      metaKey: false,
    });
  });

  it("does not forward non-Ctrl+W keys", () => {
    const postMessage = mockParent();

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "a", ctrlKey: true }),
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "w" }));

    expect(keydownMessages(postMessage)).toHaveLength(0);
  });
});
