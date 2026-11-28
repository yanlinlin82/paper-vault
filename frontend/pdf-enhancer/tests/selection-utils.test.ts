import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getElementPageNumber,
  getPageContentRect,
  getSelectionPageNumber,
  getSelectionRects,
} from "../src/selection-utils";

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

function makePage(pageNumber: number): HTMLDivElement {
  const page = document.createElement("div");
  page.className = "page";
  page.setAttribute("data-page-number", String(pageNumber));
  document.body.appendChild(page);
  return page;
}

/** jsdom's Range has no getClientRects; install a fixed one for the test. */
function stubClientRects(rect: DOMRect): void {
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    writable: true,
    value: () => [rect],
  });
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("getPageContentRect", () => {
  it("excludes the transparent page border", () => {
    const page = makePage(1);
    // pdf.js declares the page border with the `border` shorthand. jsdom 31's
    // getComputedStyle resolves the shorthand but not longhand-only widths.
    page.style.border = "9px solid transparent";
    page.getBoundingClientRect = () => makeRect(100, 200, 618, 818);

    expect(getPageContentRect(page)).toEqual({
      left: 109,
      top: 209,
      width: 600,
      height: 800,
    });
  });
});

describe("getElementPageNumber", () => {
  it("finds the nearest page ancestor", () => {
    const page = makePage(3);
    const layer = document.createElement("div");
    const text = document.createElement("span");
    layer.appendChild(text);
    page.appendChild(layer);

    expect(getElementPageNumber(text)).toBe(3);
    expect(getElementPageNumber(page)).toBe(3);
    expect(getElementPageNumber(document.body)).toBeNull();
  });
});

describe("selection helpers", () => {
  it("reports the page and page-relative rects of a selection", () => {
    const page = makePage(2);
    page.getBoundingClientRect = () => makeRect(100, 50, 600, 800);
    const layer = document.createElement("div");
    layer.className = "textLayer";
    layer.textContent = "selected passage";
    page.appendChild(layer);

    const range = document.createRange();
    range.selectNodeContents(layer);
    stubClientRects(makeRect(160, 90, 120, 10));

    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    expect(getSelectionPageNumber(sel)).toBe(2);
    expect(getSelectionRects(sel, 2)).toEqual([
      { left: 60 / 600, top: 40 / 800, width: 120 / 600, height: 10 / 800 },
    ]);
  });

  it("returns no rects when the page is missing", () => {
    const range = document.createRange();
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    expect(getSelectionRects(sel, 99)).toEqual([]);
  });
});
