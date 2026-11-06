/**
 * Tests for PDF document-load error reporting.
 *
 * Regression: pdf.js 6 dispatches `documenterror` but renders no error UI of
 * its own, and no `.textLayer` is ever created for a corrupt/truncated file.
 * The parent therefore never received `PDF_VIEWER_READY` and stayed on
 * "Loading PDF..." forever instead of showing a failure.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFCore } from "../src/core";

function parentSpy(): ReturnType<typeof vi.fn> {
  const postMessage = vi.fn();
  Object.defineProperty(window, "parent", {
    configurable: true,
    value: { postMessage },
  });
  return postMessage;
}

function messagesOf(postMessage: ReturnType<typeof vi.fn>, type: string): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === type);
}

function installApp(overrides: Record<string, any> = {}): void {
  (window as any).PDFViewerApplication = {
    initialized: true,
    pdfDocument: null,
    pagesCount: 0,
    page: 1,
    pdfViewer: {},
    ...overrides,
  };
}

describe("PDFCore load error reporting", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    (window as any).PDFViewerApplication = undefined;
  });

  it("surfaces a rejected loading task as PDF_VIEWER_ERROR", async () => {
    const postMessage = parentSpy();
    vi.spyOn(document, "querySelectorAll").mockReturnValue([] as any);
    installApp({
      pdfLoadingTask: {
        promise: Promise.reject(new Error("Invalid PDF structure.")),
      },
    });

    const core = new PDFCore();
    core.init();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const errors = messagesOf(postMessage, "PDF_VIEWER_ERROR");
    expect(errors).toHaveLength(1);
    expect(errors[0].data.message).toContain("Invalid PDF structure.");

    core.destroy();
  });

  it("forwards the pdf.js documenterror event to the parent", () => {
    const postMessage = parentSpy();
    vi.spyOn(document, "querySelectorAll").mockReturnValue([] as any);
    const handlers: Record<string, (event: any) => void> = {};
    installApp({
      eventBus: {
        on: (type: string, handler: (event: any) => void) => {
          handlers[type] = handler;
        },
      },
    });

    const core = new PDFCore();
    core.init();
    handlers.documenterror({
      message: "Invalid or corrupted PDF file.",
      reason: "Invalid PDF structure.",
    });

    const errors = messagesOf(postMessage, "PDF_VIEWER_ERROR");
    expect(errors).toHaveLength(1);
    expect(errors[0].data.message).toBe(
      "Invalid or corrupted PDF file. — Invalid PDF structure.",
    );

    core.destroy();
  });

  it("reports a failure only once when both signals fire", async () => {
    const postMessage = parentSpy();
    vi.spyOn(document, "querySelectorAll").mockReturnValue([] as any);
    const handlers: Record<string, (event: any) => void> = {};
    installApp({
      eventBus: {
        on: (type: string, handler: (event: any) => void) => {
          handlers[type] = handler;
        },
      },
      pdfLoadingTask: {
        promise: Promise.reject(new Error("Invalid PDF structure.")),
      },
    });

    const core = new PDFCore();
    core.init();
    handlers.documenterror({ message: "Invalid or corrupted PDF file." });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(messagesOf(postMessage, "PDF_VIEWER_ERROR")).toHaveLength(1);

    core.destroy();
  });

  it("stops waiting for readiness after a load failure", () => {
    vi.useFakeTimers();
    const postMessage = parentSpy();
    vi.spyOn(document, "querySelectorAll").mockReturnValue([] as any);
    const handlers: Record<string, (event: any) => void> = {};
    installApp({
      eventBus: {
        on: (type: string, handler: (event: any) => void) => {
          handlers[type] = handler;
        },
      },
    });

    const core = new PDFCore();
    core.init();
    handlers.documenterror({ message: "Invalid or corrupted PDF file." });

    // Even if the viewer later appeared to render, no ready signal is sent
    // for a document that already failed to load.
    vi.mocked(document.querySelectorAll).mockReturnValue([
      document.createElement("div"),
    ] as any);
    (window as any).PDFViewerApplication.pdfDocument = {};
    vi.advanceTimersByTime(5_000);

    expect(messagesOf(postMessage, "PDF_VIEWER_READY")).toHaveLength(0);
    expect(messagesOf(postMessage, "PDF_VIEWER_ERROR")).toHaveLength(1);

    core.destroy();
  });
});
