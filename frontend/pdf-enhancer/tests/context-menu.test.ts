/**
 * Tests for right-click detection inside the pdf.js viewer.
 *
 * The enhancer runs inside the iframe and forwards classified right-clicks to
 * the parent app, which renders the actual menu. These tests cover link
 * annotations, text selections, and page images.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PDFContextMenu } from "../src/context-menu";

function mockParent(): ReturnType<typeof vi.fn> {
  const postMessage = vi.fn();
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: { postMessage },
  });
  return postMessage;
}

function messagesOfType(
  postMessage: ReturnType<typeof vi.fn>,
  type: string,
): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === type);
}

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
  page.getBoundingClientRect = () => makeRect(0, 0, 600, 800);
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

function contextMenuOn(target: Element): MouseEvent {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 12,
    clientY: 34,
  });
  target.dispatchEvent(event);
  return event;
}

describe("PDFContextMenu link annotations", () => {
  let menu: PDFContextMenu;
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    window.getSelection()?.removeAllRanges();
    postMessage = mockParent();
    menu = new PDFContextMenu();
    menu.init();
  });

  afterEach(() => {
    menu.destroy();
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  it("forwards an external link right-click and suppresses the default menu", () => {
    document.body.innerHTML = `
      <div class="linkAnnotation">
        <a href="https://example.org/paper.pdf" title="example.org/paper.pdf">Paper</a>
      </div>`;
    const anchor = document.querySelector("a")!;

    const event = contextMenuOn(anchor);

    expect(event.defaultPrevented).toBe(true);
    const messages = messagesOfType(postMessage, "PDF_LINK_CONTEXT_MENU");
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({
      url: "https://example.org/paper.pdf",
      internal: false,
      clientX: 12,
      clientY: 34,
    });
  });

  it("marks an in-document destination as internal", () => {
    document.body.innerHTML = `
      <div class="linkAnnotation" data-internal-link>
        <a href="#page=7">Section 2</a>
      </div>`;

    contextMenuOn(document.querySelector("a")!);

    const messages = messagesOfType(postMessage, "PDF_LINK_CONTEXT_MENU");
    expect(messages).toHaveLength(1);
    expect(messages[0].data.internal).toBe(true);
    expect(messages[0].data.url).toMatch(/#page=7$/);
  });

  it("ignores anchors outside a link annotation", () => {
    document.body.innerHTML = `<p><a href="https://example.org">plain</a></p>`;

    const event = contextMenuOn(document.querySelector("a")!);

    expect(event.defaultPrevented).toBe(false);
    expect(messagesOfType(postMessage, "PDF_LINK_CONTEXT_MENU")).toHaveLength(0);
  });

  it("ignores link annotations without an href", () => {
    document.body.innerHTML = `<div class="linkAnnotation"><a>no href</a></div>`;

    const event = contextMenuOn(document.querySelector("a")!);

    expect(event.defaultPrevented).toBe(false);
    expect(messagesOfType(postMessage, "PDF_LINK_CONTEXT_MENU")).toHaveLength(0);
  });

  it("activates the stored link once when the parent asks to open it", () => {
    document.body.innerHTML = `
      <div class="linkAnnotation" data-internal-link><a href="#target">x</a></div>`;
    const anchor = document.querySelector("a")!;
    const click = vi.spyOn(anchor, "click");

    contextMenuOn(anchor);
    menu.openStoredLink();

    expect(click).toHaveBeenCalledTimes(1);

    // The stored target is cleared; a second request must not re-activate it.
    menu.openStoredLink();
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe("PDFContextMenu text selections", () => {
  let menu: PDFContextMenu;
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    window.getSelection()?.removeAllRanges();
    postMessage = mockParent();
    menu = new PDFContextMenu();
    menu.init();
  });

  afterEach(() => {
    menu.destroy();
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });

  it("forwards a right-click inside a text selection", () => {
    const page = makePage(1);
    const layer = document.createElement("div");
    layer.className = "textLayer";
    layer.textContent = "selected passage";
    page.appendChild(layer);

    const range = document.createRange();
    range.selectNodeContents(layer);
    stubClientRects(makeRect(10, 20, 100, 12));
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const event = contextMenuOn(layer);

    expect(event.defaultPrevented).toBe(true);
    const messages = messagesOfType(postMessage, "PDF_TEXT_CONTEXT_MENU");
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({
      text: "selected passage",
      pageNumber: 1,
    });
    expect(messages[0].data.rects).toHaveLength(1);
  });

  it("ignores a collapsed selection", () => {
    const page = makePage(1);
    const layer = document.createElement("div");
    layer.className = "textLayer";
    layer.textContent = "text";
    page.appendChild(layer);

    const event = contextMenuOn(layer);

    expect(event.defaultPrevented).toBe(false);
    expect(messagesOfType(postMessage, "PDF_TEXT_CONTEXT_MENU")).toHaveLength(0);
  });
});

describe("PDFContextMenu page images", () => {
  let menu: PDFContextMenu;
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    window.getSelection()?.removeAllRanges();
    postMessage = mockParent();
    menu = new PDFContextMenu();
    menu.init();
  });

  afterEach(() => {
    menu.destroy();
    window.getSelection()?.removeAllRanges();
    delete (document as unknown as { elementsFromPoint?: unknown })
      .elementsFromPoint;
    vi.restoreAllMocks();
  });

  function addCanvas(pageNumber: number): HTMLCanvasElement {
    const page = makePage(pageNumber);
    const wrapper = document.createElement("div");
    wrapper.className = "canvasWrapper";
    const canvas = document.createElement("canvas");
    wrapper.appendChild(canvas);
    page.appendChild(wrapper);
    return canvas;
  }

  it("forwards a right-click on a page canvas", () => {
    const canvas = addCanvas(4);

    const event = contextMenuOn(canvas);

    expect(event.defaultPrevented).toBe(true);
    const messages = messagesOfType(postMessage, "PDF_IMAGE_CONTEXT_MENU");
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({ pageNumber: 4 });
  });

  it("ignores canvases outside a canvas wrapper", () => {
    const page = makePage(5);
    const canvas = document.createElement("canvas");
    page.appendChild(canvas);

    const event = contextMenuOn(canvas);

    expect(event.defaultPrevented).toBe(false);
    expect(messagesOfType(postMessage, "PDF_IMAGE_CONTEXT_MENU")).toHaveLength(
      0,
    );
  });

  it("finds the canvas beneath the covering text layer", () => {
    const canvas = addCanvas(6);
    const layer = document.createElement("div");
    layer.className = "textLayer";
    canvas.closest(".page")!.appendChild(layer);

    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => [layer, canvas],
    });

    const event = contextMenuOn(layer);

    expect(event.defaultPrevented).toBe(true);
    const messages = messagesOfType(postMessage, "PDF_IMAGE_CONTEXT_MENU");
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({ pageNumber: 6 });
  });

  it("reads a page image and reports unreadable canvases", () => {
    const canvas = addCanvas(4);
    vi.spyOn(canvas, "toDataURL").mockReturnValue("data:image/png;base64,AAAA");

    menu.sendPageImage({ pageNumber: 4, purpose: "save" });

    const ok = messagesOfType(postMessage, "PAGE_IMAGE_DATA");
    expect(ok).toHaveLength(1);
    expect(ok[0].data).toMatchObject({
      purpose: "save",
      pageNumber: 4,
      dataUrl: "data:image/png;base64,AAAA",
    });

    vi.spyOn(canvas, "toDataURL").mockImplementation(() => {
      throw new Error("tainted canvas");
    });

    menu.sendPageImage({ pageNumber: 4, purpose: "copy" });

    const failed = messagesOfType(postMessage, "PAGE_IMAGE_ERROR");
    expect(failed).toHaveLength(1);
    expect(failed[0].data).toMatchObject({ purpose: "copy", pageNumber: 4 });
  });

  it("reports an image error when the page has no canvas", () => {
    menu.sendPageImage({ pageNumber: 9, purpose: "copy" });

    expect(messagesOfType(postMessage, "PAGE_IMAGE_ERROR")).toHaveLength(1);
    expect(messagesOfType(postMessage, "PAGE_IMAGE_DATA")).toHaveLength(0);
  });
});
