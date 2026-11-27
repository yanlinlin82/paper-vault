/**
 * Regression test: right-clicking a text selection must not open the
 * annotation popup. `mouseup` fires for every button, so the selection
 * listener has to ignore non-left buttons and leave the gesture to the
 * context-menu module.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { PDFHighlighter } from "../src/highlighter";

function makeRect(
  left: number,
  top: number,
  width: number,
  height: number,
): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function selectionMessages(postMessage: ReturnType<typeof vi.fn>): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === "SELECTION_MADE");
}

describe("PDFHighlighter selection gesture", () => {
  let postMessage: ReturnType<typeof vi.fn>;

  beforeAll(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="viewer"></div>';
    postMessage = vi.fn();
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: { postMessage },
    });

    // One instance: PDFHighlighter has no teardown, so recreating it per test
    // would accumulate document-level listeners.
    new PDFHighlighter().init();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  function selectText(): void {
    const viewer = document.getElementById("viewer")!;
    viewer.innerHTML = "";

    const page = document.createElement("div");
    page.className = "page";
    page.setAttribute("data-page-number", "1");
    page.getBoundingClientRect = () => makeRect(0, 0, 600, 800);

    const layer = document.createElement("div");
    layer.className = "textLayer";
    layer.textContent = "picked text";
    page.appendChild(layer);
    viewer.appendChild(page);

    const range = document.createRange();
    range.selectNodeContents(layer);
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      writable: true,
      value: () => [makeRect(10, 20, 100, 12)],
    });

    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }

  it("ignores a right-button mouseup and reports only the left-button one", () => {
    vi.useFakeTimers();
    selectText();

    document.dispatchEvent(new MouseEvent("mouseup", { button: 2 }));
    vi.advanceTimersByTime(100);
    expect(selectionMessages(postMessage)).toHaveLength(0);

    document.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    vi.advanceTimersByTime(100);

    const messages = selectionMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({
      text: "picked text",
      pageNumber: 1,
    });
  });
});
