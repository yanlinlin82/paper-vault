/**
 * Tests for zoom reporting from the pdf.js iframe to the parent app.
 *
 * The parent toolbar shows a percentage (`Math.round(zoom * 100)`), but a
 * preset such as "page-width" has no numeric value the parent can derive on
 * its own. Without forwarding pdf.js's `scalechanging` event, clicking "fit
 * width" resizes the page while the toolbar keeps showing the old percentage.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFCore } from "../src/core";

type Listener = (event: any) => void;

function mockParent(): ReturnType<typeof vi.fn> {
  const postMessage = vi.fn();
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: { postMessage },
  });
  return postMessage;
}

function makeAppReady(): { emit: (type: string, payload: any) => void } {
  const listeners = new Map<string, Set<Listener>>();
  const eventBus = {
    on(type: string, handler: Listener): void {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type)!.add(handler);
    },
    off(type: string, handler: Listener): void {
      listeners.get(type)?.delete(handler);
    },
  };
  (window as any).PDFViewerApplication = {
    initialized: true,
    pdfDocument: {},
    pagesCount: 3,
    page: 1,
    pdfViewer: {},
    eventBus,
  };
  vi.spyOn(document, "querySelectorAll").mockReturnValue([
    document.createElement("div"),
  ] as any);

  return {
    emit: (type: string, payload: any) => {
      listeners.get(type)?.forEach((handler) => handler(payload));
    },
  };
}

function zoomMessages(postMessage: ReturnType<typeof vi.fn>): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === "ZOOM_CHANGED");
}

describe("PDFCore zoom reporting", () => {
  let core: PDFCore;
  let emit: (type: string, payload: any) => void;

  beforeEach(() => {
    core = new PDFCore();
    emit = makeAppReady().emit;
    core.init();
  });

  afterEach(() => {
    core.destroy();
    vi.restoreAllMocks();
  });

  it("forwards the effective scale when a zoom preset is applied", () => {
    const postMessage = mockParent();

    emit("scalechanging", { scale: 0.58, presetValue: "page-width" });

    const messages = zoomMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({ scale: 0.58 });
  });

  it("stops forwarding after destroy", () => {
    const postMessage = mockParent();

    core.destroy();
    emit("scalechanging", { scale: 1.5 });

    expect(zoomMessages(postMessage)).toHaveLength(0);
  });
});
