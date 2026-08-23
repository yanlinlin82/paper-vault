/**
 * Tests for PDF readiness signaling.
 *
 * Regression: the original `PDFCore.waitForPdfApp()` used a *bounded* poll that
 * gave up permanently after a 30s timeout. If the PDF's initial render was
 * throttled while the window/tab was backgrounded (or hidden behind an inactive
 * paper tab), the poller timed out and never reported `PDF_VIEWER_READY`, so the
 * parent app stayed stuck on "Loading PDF..." forever. The fix polls unbounded
 * and re-arms on `visibilitychange`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { PDFCore } from "../src/core";

function readyMessages(postMessage: ReturnType<typeof vi.fn>): any[] {
  return postMessage.mock.calls
    .map(([msg]: any[]) => msg)
    .filter((msg: any) => msg?.type === "PDF_VIEWER_READY");
}

function makeAppReady(): void {
  (window as any).PDFViewerApplication = {
    initialized: true,
    pdfDocument: {},
    pagesCount: 5,
    page: 1,
    pdfViewer: {},
  };
  vi.mocked(document.querySelectorAll).mockReturnValue([
    document.createElement("div"),
  ] as any);
}

describe("PDFCore readiness recovery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("reports ready as soon as the viewer renders, even without a fresh init", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: { postMessage },
    });
    vi.spyOn(document, "querySelectorAll").mockReturnValue([] as any);
    (window as any).PDFViewerApplication = undefined;

    const core = new PDFCore();
    core.init();

    // PDF stays unrendered for a while (simulating a throttled background load).
    vi.advanceTimersByTime(31_000);
    let messages = readyMessages(postMessage);
    expect(messages).toHaveLength(0);

    // The viewer finally renders.
    makeAppReady();
    vi.advanceTimersByTime(500);

    messages = readyMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({ numPages: 5 });

    core.destroy();
  });

  it("re-checks on visibilitychange when the window becomes visible again", () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    Object.defineProperty(window, "parent", {
      configurable: true,
      value: { postMessage },
    });
    vi.spyOn(document, "querySelectorAll").mockReturnValue([] as any);
    (window as any).PDFViewerApplication = undefined;

    const core = new PDFCore();
    core.init();

    // The PDF completes rendering while the window is still being considered
    // hidden/backgrounded, but no timer tick has detected it yet.
    makeAppReady();
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    // Returning to the window fires visibilitychange -> immediate re-check.
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
    document.dispatchEvent(new Event("visibilitychange"));

    const messages = readyMessages(postMessage);
    expect(messages).toHaveLength(1);
    expect(messages[0].data).toMatchObject({ numPages: 5 });

    core.destroy();
  });
});
