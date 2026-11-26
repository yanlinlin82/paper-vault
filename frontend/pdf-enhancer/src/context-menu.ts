/**
 * PDF Context Menu module.
 *
 * Detects right-clicks inside the pdf.js viewer and forwards them to the
 * parent app, which owns the actual menu UI (the iframe must not render its
 * own DOM chrome). This module only classifies what was clicked; the parent
 * decides which actions to offer.
 *
 * Currently recognises link annotations (`.linkAnnotation > a`). Text
 * selections and page images are handled by the same module in later steps.
 */

import { pdfCore } from "./core";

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

declare global {
  interface Window {
    pdfContextMenu?: PDFContextMenu;
  }
}

export class PDFContextMenu {
  /** Link clicked last, so `OPEN_LINK` can activate it after the parent decides. */
  private linkElement: HTMLAnchorElement | null = null;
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
    this.linkElement = null;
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

  private onContextMenu(event: MouseEvent): void {
    const link = this.findLink(event.target as Element | null);
    if (!link) return;

    event.preventDefault();
    this.linkElement = link.anchor;
    pdfCore.notifyParent("PDF_LINK_CONTEXT_MENU", {
      url: link.url,
      internal: link.internal,
      text: link.text,
      clientX: event.clientX,
      clientY: event.clientY,
    });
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

  private registerMessageHandlers(): void {
    pdfCore.registerMessageHandler("OPEN_LINK", () => this.openStoredLink());
  }
}

export const pdfContextMenu = new PDFContextMenu();
