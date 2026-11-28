/**
 * Tests for the region-capture gesture: overlay lifecycle, cancellation, and
 * cropping a drag rectangle out of the rendered page canvas.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PDFCapture } from "../src/capture";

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

interface RectSpec {
  left: number;
  top: number;
  width: number;
  height: number;
}

const DEFAULT_PAGE_RECT: RectSpec = {
  left: 50,
  top: 50,
  width: 600,
  height: 800,
};

function addPage(
  pageNumber: number,
  canvasWidth = 1200,
  canvasHeight = 1600,
  rect: RectSpec = DEFAULT_PAGE_RECT,
): { page: HTMLDivElement; canvas: HTMLCanvasElement } {
  const page = document.createElement("div");
  page.className = "page";
  page.setAttribute("data-page-number", String(pageNumber));
  page.getBoundingClientRect = () =>
    makeRect(rect.left, rect.top, rect.width, rect.height);

  const wrapper = document.createElement("div");
  wrapper.className = "canvasWrapper";
  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;
  canvas.getBoundingClientRect = () =>
    makeRect(rect.left, rect.top, rect.width, rect.height);
  wrapper.appendChild(canvas);
  page.appendChild(wrapper);
  document.body.appendChild(page);

  return { page, canvas };
}

function drag(
  overlay: Element,
  from: [number, number],
  to: [number, number],
): void {
  overlay.dispatchEvent(
    new MouseEvent("mousedown", {
      button: 0,
      clientX: from[0],
      clientY: from[1],
      bubbles: true,
      cancelable: true,
    }),
  );
  window.dispatchEvent(
    new MouseEvent("mousemove", { clientX: to[0], clientY: to[1] }),
  );
  window.dispatchEvent(
    new MouseEvent("mouseup", {
      button: 0,
      clientX: to[0],
      clientY: to[1],
    }),
  );
}

describe("PDFCapture", () => {
  let capture: PDFCapture;
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    document.body.innerHTML = "";
    postMessage = mockParent();
    capture = new PDFCapture();
    capture.init();
  });

  afterEach(() => {
    capture.destroy();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("shows the overlay and signals the parent when a capture starts", () => {
    capture.start();

    expect(document.querySelector(".pv-capture-overlay")).not.toBeNull();
    expect(capture.isActive()).toBe(true);
    expect(messagesOfType(postMessage, "CAPTURE_STARTED")).toHaveLength(1);
  });

  it("cancels on Escape", () => {
    capture.start();

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(document.querySelector(".pv-capture-overlay")).toBeNull();
    expect(capture.isActive()).toBe(false);
    expect(messagesOfType(postMessage, "CAPTURE_CANCELLED")).toHaveLength(1);
  });

  it("crops the dragged region out of the page canvas", () => {
    const { canvas } = addPage(7);
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,RESULT",
    );

    capture.start();
    drag(document.querySelector(".pv-capture-overlay")!, [100, 100], [200, 220]);

    const results = messagesOfType(postMessage, "CAPTURE_RESULT");
    expect(results).toHaveLength(1);
    expect(results[0].data).toMatchObject({
      pageNumber: 7,
      dataUrl: "data:image/png;base64,RESULT",
      width: 200,
      height: 240,
    });
    expect(drawImage).toHaveBeenCalledWith(
      canvas,
      100,
      100,
      200,
      240,
      0,
      0,
      200,
      240,
    );
    expect(capture.isActive()).toBe(false);
  });

  it("treats a click-sized drag as a cancellation", () => {
    addPage(1);
    capture.start();

    drag(document.querySelector(".pv-capture-overlay")!, [100, 100], [101, 101]);

    expect(messagesOfType(postMessage, "CAPTURE_RESULT")).toHaveLength(0);
    expect(messagesOfType(postMessage, "CAPTURE_CANCELLED")).toHaveLength(1);
  });

  it("uses the page that the selection overlaps", () => {
    addPage(1);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,EDGE",
    );

    capture.start();
    drag(document.querySelector(".pv-capture-overlay")!, [10, 10], [200, 200]);

    const results = messagesOfType(postMessage, "CAPTURE_RESULT");
    expect(results).toHaveLength(1);
    expect(results[0].data.pageNumber).toBe(1);
  });

  it("reports a selection that misses every page", () => {
    addPage(1);
    capture.start();

    drag(document.querySelector(".pv-capture-overlay")!, [0, 0], [20, 20]);

    const errors = messagesOfType(postMessage, "CAPTURE_ERROR");
    expect(errors).toHaveLength(1);
    expect(errors[0].data.message).toMatch(/page/i);
  });

  it("picks the page with the largest overlap", () => {
    addPage(1, 1200, 1600, { left: 0, top: 0, width: 600, height: 800 });
    addPage(2, 1200, 1600, { left: 600, top: 0, width: 600, height: 800 });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
      "data:image/png;base64,EDGE",
    );

    capture.start();
    drag(document.querySelector(".pv-capture-overlay")!, [550, 100], [700, 200]);

    const results = messagesOfType(postMessage, "CAPTURE_RESULT");
    expect(results).toHaveLength(1);
    expect(results[0].data.pageNumber).toBe(2);
  });

  it("reports an unavailable canvas context", () => {
    addPage(1);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);

    capture.start();
    drag(document.querySelector(".pv-capture-overlay")!, [100, 100], [200, 220]);

    const errors = messagesOfType(postMessage, "CAPTURE_ERROR");
    expect(errors).toHaveLength(1);
    expect(errors[0].data.message).toMatch(/canvas/i);
  });
});
