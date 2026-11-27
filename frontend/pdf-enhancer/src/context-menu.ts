/**
 * PDF Context Menu module.
 *
 * Detects right-clicks inside the pdf.js viewer and forwards them to the
 * parent app, which owns the actual menu UI (the iframe must not render its
 * own DOM chrome). This module only classifies what was clicked; the parent
 * decides which actions to offer.
 *
 * Recognised targets, in priority order:
 *   link annotation > text selection > page image (canvas)
 */

import { pdfCore } from "./core";
import {
  getElementPageNumber,
  getSelectionPageNumber,
  getSelectionRects,
  type SelectionRect,
} from "./selection-utils";

/** A right-clicked pdf.js link annotation. */
interface LinkHit {
  anchor: HTMLAnchorElement;
  /** Absolute URL (resolved by the DOM), or the raw `#fragment` for internal links. */
  url: string;
  /** True for in-document destinations (jump-to-page) rather than web URLs. */
  internal: boolean;
  /** Visible link text / overlaid description, when the PDF provides one. */
  text: string;
}

/** A right-click inside a non-empty text selection. */
interface TextHit {
  text: string;
  pageNumber: number;
  rects: SelectionRect[];
}

declare global {
  interface Window {
    pdfContextMenu?: PDFContextMenu;
  }
}

export class PDFContextMenu {
  /** Link clicked last, so `OPEN_LINK` can activate it after the parent decides. */
  private linkElement: HTMLAnchorElement | null = null;
  /** Page whose canvas was right-clicked, used for the image menu actions. */
  private imagePageNumber: number | null = null;
  private contextHandler: ((event: MouseEvent) => void) | null = null;

  init(): void {
    this.registerMessageHandlers();
    this.contextHandler = (event) => this.onContextMenu(event);
    // Capture phase: run before any pdf.js handler and before the browser's
    // default menu, so preventDefault() is effective.
    document.addEventListener("contextmenu", this.contextHandler, true);
  }

  destroy(): void {
    if (this.contextHandler) {
      document.removeEventListener("contextmenu", this.contextHandler, true);
      this.contextHandler = null;
    }
    pdfCore.unregisterMessageHandler("OPEN_LINK");
    pdfCore.unregisterMessageHandler("GET_PAGE_IMAGE");
    this.linkElement = null;
    this.imagePageNumber = null;
  }

  /**
   * Activate the link that was right-clicked last.
   *
   * Clicking (rather than reading `href`) lets pdf.js run its own handler,
   * which is what makes internal jump links work without the parent knowing
   * the viewer's destination format.
   */
  openStoredLink(): void {
    const anchor = this.linkElement;
    this.linkElement = null;
    anchor?.click();
  }

  /**
   * PNG data URL of a rendered page, or null when the canvas is missing or
   * unreadable (a cross-origin PDF taints the canvas).
   */
  getPageImageDataUrl(pageNumber: number): string | null {
    if (!Number.isInteger(pageNumber) || pageNumber <= 0) return null;
    const canvas = document.querySelector(
      `.page[data-page-number="${pageNumber}"] .canvasWrapper canvas`,
    ) as HTMLCanvasElement | null;
    if (!canvas) return null;

    try {
      return canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  private onContextMenu(event: MouseEvent): void {
    const target = event.target as Element | null;

    // Our own annotation overlays carry their own right-click handler; let it
    // run instead of opening a page-image menu underneath. The capture overlay
    // is excluded too so right-clicking mid-capture does not open a menu.
    if (
      target?.closest?.(
        ".pv-highlight-overlay, .pv-free-marker, .pv-capture-overlay",
      )
    ) {
      return;
    }

    const link = this.findLink(target);
    if (link) {
      event.preventDefault();
      this.linkElement = link.anchor;
      pdfCore.notifyParent("PDF_LINK_CONTEXT_MENU", {
        url: link.url,
        internal: link.internal,
        text: link.text,
        clientX: event.clientX,
        clientY: event.clientY,
      });
      return;
    }

    const text = this.findTextSelection(target);
    if (text) {
      event.preventDefault();
      pdfCore.notifyParent("PDF_TEXT_CONTEXT_MENU", {
        text: text.text,
        pageNumber: text.pageNumber,
        rects: text.rects,
        clientX: event.clientX,
        clientY: event.clientY,
      });
      return;
    }

    const imagePage = this.findPageImage(target, event);
    if (imagePage !== null) {
      event.preventDefault();
      this.imagePageNumber = imagePage;
      pdfCore.notifyParent("PDF_IMAGE_CONTEXT_MENU", {
        pageNumber: imagePage,
        clientX: event.clientX,
        clientY: event.clientY,
      });
    }
  }

  private findLink(target: Element | null): LinkHit | null {
    const anchor = target?.closest?.("a") as HTMLAnchorElement | null;
    if (!anchor) return null;

    // Only pdf.js link annotations, not unrelated anchors in the viewer UI.
    const container = anchor.closest(".linkAnnotation");
    if (!container) return null;

    const href = anchor.getAttribute("href");
    if (!href) return null;

    return {
      anchor,
      url: anchor.href,
      internal: container.hasAttribute("data-internal-link"),
      text: (anchor.title || anchor.textContent || "").trim(),
    };
  }

  private findTextSelection(target: Element | null): TextHit | null {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return null;

    const text = sel.toString().trim();
    if (!text) return null;

    // Both the click and the selection must belong to a page, otherwise a
    // lingering selection would hijack right-clicks on the toolbar.
    if (getElementPageNumber(target) === null) return null;

    const pageNumber = getSelectionPageNumber(sel);
    if (pageNumber === null) return null;

    return {
      text,
      pageNumber,
      rects: getSelectionRects(sel, pageNumber),
    };
  }

  private findPageImage(target: Element | null, event: MouseEvent): number | null {
    // The text layer covers the whole page, so `event.target` is often the
    // layer rather than the canvas under it. Look through the element stack at
    // the cursor first, and fall back to the event target for engines without
    // elementsFromPoint (jsdom in tests).
    let canvas = this.canvasAtPoint(event.clientX, event.clientY);
    if (!canvas) {
      canvas = target?.closest?.("canvas") as HTMLCanvasElement | null;
    }
    if (!canvas || !canvas.closest(".canvasWrapper")) return null;

    // Form fields and other interactive annotations should not fall through
    // to the page image.
    if (target?.closest?.(".annotationLayer")) return null;

    return getElementPageNumber(canvas);
  }

  private canvasAtPoint(x: number, y: number): HTMLCanvasElement | null {
    if (typeof document.elementsFromPoint !== "function") return null;
    try {
      const stack = document.elementsFromPoint(x, y);
      return (
        (stack.find(
          (el): el is HTMLCanvasElement =>
            el instanceof HTMLCanvasElement &&
            el.closest(".canvasWrapper") !== null,
        ) as HTMLCanvasElement | undefined) ?? null
      );
    } catch {
      return null;
    }
  }

  sendPageImage(data: any): void {
    const pageNumber =
      Number(data?.pageNumber) || this.imagePageNumber || 0;
    const purpose = data?.purpose === "save" ? "save" : "copy";
    const dataUrl = this.getPageImageDataUrl(pageNumber);

    if (!dataUrl) {
      pdfCore.notifyParent("PAGE_IMAGE_ERROR", {
        purpose,
        pageNumber,
        message: "Could not read the page image.",
      });
      return;
    }
    pdfCore.notifyParent("PAGE_IMAGE_DATA", { purpose, pageNumber, dataUrl });
  }

  private registerMessageHandlers(): void {
    pdfCore.registerMessageHandler("OPEN_LINK", () => this.openStoredLink());
    pdfCore.registerMessageHandler("GET_PAGE_IMAGE", (data) =>
      this.sendPageImage(data),
    );
  }
}

export const pdfContextMenu = new PDFContextMenu();
