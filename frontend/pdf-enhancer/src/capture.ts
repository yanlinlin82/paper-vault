/**
 * Region-capture tool for the pdf.js viewer.
 *
 * The parent asks for a capture; this module dims the viewer, lets the user
 * drag a rectangle, crops that region out of the rendered page canvas, and
 * returns a PNG data URL. Cropping happens inside the iframe because only the
 * iframe can read its own canvas.
 */

import { pdfCore } from "./core";
import {
  intersectRect,
  normalizeRect,
  toCanvasCrop,
  type CaptureRect,
} from "./capture-geometry";

/** Ignore accidental clicks; a real drag is larger than this on both axes. */
const MIN_SELECTION_PX = 4;

declare global {
  interface Window {
    pdfCapture?: PDFCapture;
  }
}

export class PDFCapture {
  private overlay: HTMLDivElement | null = null;
  private selectionEl: HTMLDivElement | null = null;
  private hintEl: HTMLDivElement | null = null;
  private startX = 0;
  private startY = 0;
  private dragging = false;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private moveHandler: ((event: MouseEvent) => void) | null = null;
  private upHandler: ((event: MouseEvent) => void) | null = null;

  init(): void {
    pdfCore.registerMessageHandler("CAPTURE_START", () => this.start());
    pdfCore.registerMessageHandler("CAPTURE_CANCEL", () => this.cancel(true));
  }

  destroy(): void {
    this.cancel(false);
    pdfCore.unregisterMessageHandler("CAPTURE_START");
    pdfCore.unregisterMessageHandler("CAPTURE_CANCEL");
  }

  isActive(): boolean {
    return this.overlay !== null;
  }

  start(): void {
    if (this.overlay) return;

    const overlay = document.createElement("div");
    overlay.className = "pv-capture-overlay";
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.zIndex = "2147483000";
    overlay.style.cursor = "crosshair";
    overlay.style.background = "rgba(0, 0, 0, 0.08)";
    overlay.style.userSelect = "none";

    const hint = document.createElement("div");
    hint.className = "pv-capture-hint";
    hint.textContent = "Drag to select an area, Esc to cancel";
    hint.style.position = "fixed";
    hint.style.top = "12px";
    hint.style.left = "50%";
    hint.style.transform = "translateX(-50%)";
    hint.style.background = "rgba(0, 0, 0, 0.75)";
    hint.style.color = "#fff";
    hint.style.padding = "6px 12px";
    hint.style.borderRadius = "4px";
    hint.style.font = "12px sans-serif";
    hint.style.zIndex = "2147483001";
    hint.style.pointerEvents = "none";

    const selection = document.createElement("div");
    selection.className = "pv-capture-selection";
    selection.style.position = "fixed";
    selection.style.display = "none";
    selection.style.border = "1px solid #ff9800";
    selection.style.boxShadow = "0 0 0 1px rgba(0, 0, 0, 0.4)";
    selection.style.background = "rgba(255, 152, 0, 0.15)";
    selection.style.zIndex = "2147483001";
    selection.style.pointerEvents = "none";

    document.body.appendChild(hint);
    document.body.appendChild(selection);
    document.body.appendChild(overlay);

    this.overlay = overlay;
    this.selectionEl = selection;
    this.hintEl = hint;

    overlay.addEventListener("mousedown", (event) => this.onMouseDown(event));
    overlay.addEventListener("contextmenu", (event) =>
      event.preventDefault(),
    );

    this.moveHandler = (event) => this.onMouseMove(event);
    this.upHandler = (event) => this.onMouseUp(event);
    window.addEventListener("mousemove", this.moveHandler, true);
    window.addEventListener("mouseup", this.upHandler, true);

    this.keyHandler = (event) => {
      if (event.key === "Escape") this.cancel(true);
    };
    document.addEventListener("keydown", this.keyHandler);

    pdfCore.notifyParent("CAPTURE_STARTED", {});
  }

  /** Remove the capture UI. Returns without notifying if no capture is active. */
  cancel(notify = true): void {
    if (!this.overlay) return;

    if (this.moveHandler) {
      window.removeEventListener("mousemove", this.moveHandler, true);
      this.moveHandler = null;
    }
    if (this.upHandler) {
      window.removeEventListener("mouseup", this.upHandler, true);
      this.upHandler = null;
    }
    if (this.keyHandler) {
      document.removeEventListener("keydown", this.keyHandler);
      this.keyHandler = null;
    }

    this.overlay.remove();
    this.selectionEl?.remove();
    this.hintEl?.remove();
    this.overlay = null;
    this.selectionEl = null;
    this.hintEl = null;
    this.dragging = false;

    if (notify) pdfCore.notifyParent("CAPTURE_CANCELLED", {});
  }

  private onMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();

    this.dragging = true;
    this.startX = event.clientX;
    this.startY = event.clientY;
    this.updateSelection(event.clientX, event.clientY);
  }

  private onMouseMove(event: MouseEvent): void {
    if (!this.dragging) return;
    this.updateSelection(event.clientX, event.clientY);
  }

  private onMouseUp(event: MouseEvent): void {
    if (!this.dragging || event.button !== 0) return;
    this.dragging = false;

    const selection = normalizeRect(
      this.startX,
      this.startY,
      event.clientX,
      event.clientY,
    );
    if (
      selection.width < MIN_SELECTION_PX ||
      selection.height < MIN_SELECTION_PX
    ) {
      this.cancel(true);
      return;
    }

    this.finish(selection);
  }

  private updateSelection(x: number, y: number): void {
    if (!this.selectionEl) return;
    const rect = normalizeRect(this.startX, this.startY, x, y);
    this.selectionEl.style.display = "block";
    this.selectionEl.style.left = `${rect.left}px`;
    this.selectionEl.style.top = `${rect.top}px`;
    this.selectionEl.style.width = `${rect.width}px`;
    this.selectionEl.style.height = `${rect.height}px`;
  }

  private finish(selection: CaptureRect): void {
    const page = this.pageForSelection(selection);
    const pageNumber = page
      ? Number(page.getAttribute("data-page-number"))
      : 0;
    const canvas = page?.querySelector(
      ".canvasWrapper canvas",
    ) as HTMLCanvasElement | null;

    // Tear down the overlay before cropping so a failure cannot leave the
    // viewer stuck in capture mode.
    this.cancel(false);

    if (!page || !pageNumber) {
      pdfCore.notifyParent("CAPTURE_ERROR", {
        message: "Select an area over a page.",
      });
      return;
    }
    if (!canvas) {
      pdfCore.notifyParent("CAPTURE_ERROR", {
        message: "This page has no rendered image.",
      });
      return;
    }

    const canvasRect = canvas.getBoundingClientRect();
    const clip = intersectRect(selection, canvasRect);
    if (!clip) {
      pdfCore.notifyParent("CAPTURE_ERROR", {
        message: "The selection is outside the page.",
      });
      return;
    }

    const crop = toCanvasCrop(clip, canvasRect, canvas.width, canvas.height);
    if (!crop) {
      pdfCore.notifyParent("CAPTURE_ERROR", {
        message: "The selection is too small to capture.",
      });
      return;
    }

    try {
      const out = document.createElement("canvas");
      out.width = crop.sw;
      out.height = crop.sh;
      const ctx = out.getContext("2d");
      if (!ctx) {
        pdfCore.notifyParent("CAPTURE_ERROR", {
          message: "Canvas rendering is not available.",
        });
        return;
      }

      ctx.drawImage(
        canvas,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        0,
        0,
        crop.sw,
        crop.sh,
      );
      const dataUrl = out.toDataURL("image/png");
      pdfCore.notifyParent("CAPTURE_RESULT", {
        pageNumber,
        dataUrl,
        width: crop.sw,
        height: crop.sh,
      });
    } catch {
      // A cross-origin PDF taints the canvas and makes drawImage/toDataURL
      // throw; report it instead of failing silently.
      pdfCore.notifyParent("CAPTURE_ERROR", {
        message: "Could not capture the page image.",
      });
    }
  }

  /** Page with the largest overlap with the selection (drags may start in a margin). */
  private pageForSelection(selection: CaptureRect): Element | null {
    let best: Element | null = null;
    let bestArea = 0;

    for (const page of Array.from(document.querySelectorAll(".page"))) {
      const rect = page.getBoundingClientRect();
      const overlap = intersectRect(selection, {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      });
      if (!overlap) continue;

      const area = overlap.width * overlap.height;
      if (area > bestArea) {
        bestArea = area;
        best = page;
      }
    }
    return best;
  }
}

export const pdfCapture = new PDFCapture();
