/**
 * Tests for right-click detection on pdf.js link annotations.
 *
 * The enhancer runs inside the pdf.js iframe and forwards link right-clicks to
 * the parent app, which renders the actual menu. These tests cover only the
 * classification and forwarding; the parent-side menu is tested separately.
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

function linkMessages(postMessage: ReturnType<typeof vi.fn>): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === "PDF_LINK_CONTEXT_MENU");
}

describe("PDFContextMenu link annotations", () => {
  let menu: PDFContextMenu;
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    postMessage = mockParent();
    menu = new PDFContextMenu();
    menu.init();
  });

  afterEach(() => {
    menu.destroy();
    vi.restoreAllMocks();
  });

  it("forwards an external link right-click and suppresses the default menu", () => {
    document.body.innerHTML = `
      <div class="linkAnnotation">
        <a href="https://example.org/paper.pdf" title="example.org/paper.pdf">Paper</a>
      </div>`;
    const anchor = document.querySelector("a")!;

    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 50,
    });
    anchor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    const messages = linkMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({
      url: "https://example.org/paper.pdf",
      internal: false,
      clientX: 40,
      clientY: 50,
    });
  });

  it("marks an in-document destination as internal", () => {
    document.body.innerHTML = `
      <div class="linkAnnotation" data-internal-link>
        <a href="#page=7">Section 2</a>
      </div>`;
    const anchor = document.querySelector("a")!;

    anchor.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );

    const messages = linkMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data.internal).toBe(true);
    expect(messages[0].data.url).toMatch(/#page=7$/);
  });

  it("ignores anchors outside a link annotation", () => {
    document.body.innerHTML = `<p><a href="https://example.org">plain</a></p>`;
    const anchor = document.querySelector("a")!;

    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    anchor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(linkMessages(postMessage)).toHaveLength(0);
  });

  it("ignores link annotations without an href", () => {
    document.body.innerHTML = `<div class="linkAnnotation"><a>no href</a></div>`;
    const anchor = document.querySelector("a")!;

    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    anchor.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(linkMessages(postMessage)).toHaveLength(0);
  });

  it("activates the stored link once when the parent asks to open it", () => {
    document.body.innerHTML = `
      <div class="linkAnnotation" data-internal-link><a href="#target">x</a></div>`;
    const anchor = document.querySelector("a")!;
    const click = vi.spyOn(anchor, "click");

    anchor.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    menu.openStoredLink();

    expect(click).toHaveBeenCalledTimes(1);

    // The stored target is cleared; a second request must not re-activate it.
    menu.openStoredLink();
    expect(click).toHaveBeenCalledTimes(1);
  });
});
