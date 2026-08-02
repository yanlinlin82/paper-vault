/**
 * PDF Highlighter Module
 * Manages text annotations (highlights) inside the PDF.js iframe.
 * Communicates with parent via postMessage for annotation CRUD.
 */

import { pdfCore } from "./core";

interface AnnotationRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface TextHighlight {
  id: string;
  type: "highlight";
  pageNumber: number;
  rects: AnnotationRect[];
  text: string;
  color: string;
  note?: string;
  created: string;
  updated: string;
}

interface FreeAnnotation {
  id: string;
  type: "free";
  pageNumber: number;
  x: number;
  y: number;
  text: string;
  color: string;
  created: string;
  updated: string;
}

type Annotation = TextHighlight | FreeAnnotation;

interface AnnotationStore {
  formatVersion: number;
  annotations: Annotation[];
}

declare global {
  interface Window {
    pdfHighlighter?: PDFHighlighter;
  }
}

export class PDFHighlighter {
  private store: AnnotationStore = { formatVersion: 1, annotations: [] };
  private searchMatches: Map<number, HTMLElement[]> = new Map();
  private currentSearchMatch: HTMLElement | null = null;
  private searchMatchIndex: number = 0;
  private domObserver: MutationObserver | null = null;

  init(): void {
    this.registerMessageHandlers();
    this.setupSelectionListener();
    this.injectHighlightStyles();
    this.setupDomObserver();
  }

  /** Watch for new page elements added to the DOM and re-render annotations. */
  private setupDomObserver(): void {
    const viewer = document.getElementById("viewer");
    if (!viewer) {
      setTimeout(() => this.setupDomObserver(), 200);
      return;
    }
    this.domObserver = new MutationObserver(() => {
      this.renderAllAnnotations();
    });
    this.domObserver.observe(viewer, { childList: true, subtree: true });
  }

  /**
   * Suspend/resume the DOM observer around our own DOM mutations.
   * Without this, re-rendering annotations removes and re-adds overlay
   * elements inside #viewer, which the observer sees and triggers another
   * renderAllAnnotations(), causing an infinite render loop.
   */
  private suspendDomObserver(): void {
    this.domObserver?.disconnect();
  }

  private resumeDomObserver(): void {
    const viewer = document.getElementById("viewer");
    if (this.domObserver && viewer) {
      this.domObserver.observe(viewer, { childList: true, subtree: true });
    }
  }

  private injectHighlightStyles(): void {
    const styleId = "pv-highlight-styles";
    if (document.getElementById(styleId)) return;

    const style = document.createElement("style");
    style.id = styleId;
    style.textContent = `
      .pv-highlight-overlay {
        position: absolute;
        pointer-events: auto;
        cursor: pointer;
        border-radius: 1px;
        mix-blend-mode: multiply;
        opacity: 0.85;
      }
      .pv-highlight-overlay:hover {
        opacity: 1;
      }
      .pv-free-marker {
        position: absolute;
        transform: translate(-50%, -100%);
        pointer-events: auto;
        cursor: pointer;
        z-index: 10;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 2px;
      }
      .pv-free-marker-icon {
        width: 20px;
        height: 20px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        font-weight: bold;
        color: #fff;
      }
      .pv-free-marker-label {
        font-size: 11px;
        background: #fff;
        border: 1px solid #ddd;
        border-radius: 4px;
        padding: 2px 6px;
        max-width: 160px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      }
      .pv-search-highlight {
        background-color: rgba(255, 150, 0, 0.5);
        border-radius: 2px;
      }
      .pv-search-highlight-current {
        background-color: rgba(255, 80, 0, 0.7);
        border-radius: 2px;
        outline: 2px solid #f44;
      }
    `;
    document.head.appendChild(style);
  }

  private registerMessageHandlers(): void {
    pdfCore.registerMessageHandler(
      "SET_ANNOTATIONS",
      (data: AnnotationStore) => {
        console.log(
          "[highlighter] SET_ANNOTATIONS received, count:",
          data.annotations?.length,
        );
        this.store = data;
        this.renderAllAnnotations();
      },
    );

    pdfCore.registerMessageHandler("ADD_ANNOTATION", (ann: Annotation) => {
      this.store.annotations.push(ann);
      this.suspendDomObserver();
      this.renderAnnotation(ann);
      this.resumeDomObserver();
      pdfCore.notifyParent("ANNOTATIONS_CHANGED", this.store);
    });

    pdfCore.registerMessageHandler(
      "UPDATE_ANNOTATION",
      (data: { id: string; patch: Partial<Annotation> }) => {
        const idx = this.store.annotations.findIndex((a) => a.id === data.id);
        if (idx >= 0) {
          this.store.annotations[idx] = {
            ...this.store.annotations[idx],
            ...data.patch,
            updated: new Date().toISOString(),
          } as Annotation;
          this.renderAllAnnotations();
          pdfCore.notifyParent("ANNOTATIONS_CHANGED", this.store);
        }
      },
    );

    pdfCore.registerMessageHandler(
      "DELETE_ANNOTATION",
      (data: { id: string }) => {
        this.store.annotations = this.store.annotations.filter(
          (a) => a.id !== data.id,
        );
        this.renderAllAnnotations();
        pdfCore.notifyParent("ANNOTATIONS_CHANGED", this.store);
      },
    );

    pdfCore.registerMessageHandler("ANNOTATION_CREATED", (ann: Annotation) => {
      this.store.annotations.push(ann);
      pdfCore.notifyParent("ANNOTATIONS_CHANGED", this.store);
    });

    // Search commands
    pdfCore.registerMessageHandler("SEARCH", (data: { query: string }) => {
      this.performSearch(data.query);
    });

    pdfCore.registerMessageHandler("SEARCH_NEXT", () => {
      this.navigateSearch("next");
    });

    pdfCore.registerMessageHandler("SEARCH_PREV", () => {
      this.navigateSearch("prev");
    });

    pdfCore.registerMessageHandler("CLEAR_SEARCH", () => {
      this.clearSearch();
    });
  }

  private setupSelectionListener(): void {
    document.addEventListener("mouseup", () => {
      setTimeout(() => {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !sel.toString().trim()) return;
        const text = sel.toString().trim();
        const pageNumber = this.getSelectionPageNumber(sel);
        if (pageNumber === null) return;

        const rects = this.getSelectionRects(sel, pageNumber);
        pdfCore.notifyParent("SELECTION_MADE", {
          text,
          pageNumber,
          rects,
        });
      }, 50);
    });

    document.addEventListener("dblclick", (e) => {
      const pageNumber = this.getElementPageNumber(e.target as HTMLElement);
      if (pageNumber === null) return;
      const pageEl = document.querySelector(
        `.page[data-page-number="${pageNumber}"]`,
      );
      if (!pageEl) return;
      const pc = this.getPageContentRect(pageEl);
      pdfCore.notifyParent("DOUBLE_CLICK", {
        pageNumber,
        x: e.clientX,
        y: e.clientY,
        relX: (e.clientX - pc.left) / pc.width,
        relY: (e.clientY - pc.top) / pc.height,
      });
    });
  }

  private getSelectionPageNumber(sel: Selection): number | null {
    if (sel.rangeCount === 0) return null;
    let node: Node | null = sel.getRangeAt(0).startContainer;
    while (node) {
      if (node instanceof HTMLElement) {
        const pn = node.getAttribute("data-page-number");
        if (pn) return Number(pn);
      }
      node = node.parentNode;
    }
    return null;
  }

  private getElementPageNumber(el: HTMLElement): number | null {
    let node: HTMLElement | null = el;
    while (node) {
      const pn = node.getAttribute("data-page-number");
      if (pn) return Number(pn);
      node = node.parentElement;
    }
    return null;
  }

  /**
   * Content-box rect of a page element. pdf.js `.page` elements carry a
   * transparent border (--page-border: 9px solid transparent), so
   * getBoundingClientRect() includes it while the text layer and our
   * highlight overlays live inside the content box. All annotation
   * coordinates must be computed against this rect to avoid a right/down
   * offset of one border width.
   */
  private getPageContentRect(pageEl: Element): {
    left: number;
    top: number;
    width: number;
    height: number;
  } {
    const pp = pageEl.getBoundingClientRect();
    const cs = getComputedStyle(pageEl);
    const bLeft = parseFloat(cs.borderLeftWidth) || 0;
    const bTop = parseFloat(cs.borderTopWidth) || 0;
    const bRight = parseFloat(cs.borderRightWidth) || 0;
    const bBottom = parseFloat(cs.borderBottomWidth) || 0;
    return {
      left: pp.left + bLeft,
      top: pp.top + bTop,
      width: pp.width - bLeft - bRight,
      height: pp.height - bTop - bBottom,
    };
  }

  private getSelectionRects(
    sel: Selection,
    pageNumber: number,
  ): AnnotationRect[] {
    const pageEl = document.querySelector(
      `.page[data-page-number="${pageNumber}"]`,
    );
    if (!pageEl) return [];
    const pc = this.getPageContentRect(pageEl);

    const rawRects: AnnotationRect[] = [];
    for (let i = 0; i < sel.rangeCount; i++) {
      const crs = sel.getRangeAt(i).getClientRects();
      for (let j = 0; j < crs.length; j++) {
        rawRects.push({
          left: (crs[j].left - pc.left) / pc.width,
          top: (crs[j].top - pc.top) / pc.height,
          width: crs[j].width / pc.width,
          height: crs[j].height / pc.height,
        });
      }
    }
    return rawRects;
  }

  /* ---- Render annotations ---- */

  private renderAllAnnotations(): void {
    this.suspendDomObserver();
    this.clearAllOverlays();
    for (const ann of this.store.annotations) {
      this.renderAnnotation(ann);
    }
    this.resumeDomObserver();
  }

  private clearAllOverlays(): void {
    document
      .querySelectorAll(".pv-highlight-overlay, .pv-free-marker")
      .forEach((el) => el.remove());
  }

  private renderAnnotation(ann: Annotation): void {
    if (ann.type === "highlight") {
      this.renderHighlight(ann);
    } else if (ann.type === "free") {
      this.renderFreeAnnotation(ann);
    }
  }

  private renderHighlight(h: TextHighlight): void {
    const pageEl = document.querySelector(
      `.page[data-page-number="${h.pageNumber}"]`,
    );
    if (!pageEl) {
      console.log(
        "[highlighter] renderHighlight: page not found:",
        h.pageNumber,
      );
      return;
    }
    console.log(
      "[highlighter] renderHighlight: page:",
      h.pageNumber,
      "rects:",
      h.rects?.length,
    );
    const pc = this.getPageContentRect(pageEl);

    const container = document.createElement("div");
    container.className = "pv-highlight-container";
    container.style.position = "absolute";
    container.style.inset = "0";
    container.style.pointerEvents = "none";

    for (const r of h.rects) {
      const overlay = document.createElement("div");
      overlay.className = "pv-highlight-overlay";
      overlay.dataset.annotationId = h.id;
      overlay.style.left = `${r.left * pc.width}px`;
      overlay.style.top = `${r.top * pc.height}px`;
      overlay.style.width = `${r.width * pc.width}px`;
      overlay.style.height = `${r.height * pc.height}px`;
      overlay.style.backgroundColor = h.color;
      overlay.title = h.note ? `${h.text.slice(0, 80)} — ${h.note}` : h.text;

      overlay.addEventListener("click", (e) => {
        e.stopPropagation();
        pdfCore.notifyParent("HIGHLIGHT_CLICKED", {
          id: h.id,
          text: h.text,
          color: h.color,
          note: h.note,
          pageNumber: h.pageNumber,
          clientX: e.clientX,
          clientY: e.clientY,
        });
      });

      overlay.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        pdfCore.notifyParent("HIGHLIGHT_CONTEXT_MENU", {
          id: h.id,
          text: h.text,
          color: h.color,
          note: h.note,
          pageNumber: h.pageNumber,
          clientX: e.clientX,
          clientY: e.clientY,
        });
      });

      container.appendChild(overlay);
    }
    pageEl.appendChild(container);
  }

  private renderFreeAnnotation(f: FreeAnnotation): void {
    const pageEl = document.querySelector(
      `.page[data-page-number="${f.pageNumber}"]`,
    );
    if (!pageEl) return;

    const marker = document.createElement("div");
    marker.className = "pv-free-marker";
    marker.dataset.annotationId = f.id;
    marker.style.left = `${f.x * 100}%`;
    marker.style.top = `${f.y * 100}%`;

    const icon = document.createElement("div");
    icon.className = "pv-free-marker-icon";
    icon.style.backgroundColor = f.color;
    icon.textContent = "i";
    marker.appendChild(icon);

    const label = document.createElement("div");
    label.className = "pv-free-marker-label";
    label.textContent = f.text;
    marker.appendChild(label);

    marker.addEventListener("click", (e) => {
      e.stopPropagation();
      pdfCore.notifyParent("FREE_ANNOTATION_CLICKED", {
        id: f.id,
        text: f.text,
        color: f.color,
        pageNumber: f.pageNumber,
        clientX: e.clientX,
        clientY: e.clientY,
      });
    });

    pageEl.appendChild(marker);
  }

  /* ---- Search ---- */

  private performSearch(query: string): void {
    this.clearSearch();
    if (!query.trim()) return;

    const allMatches: Map<number, HTMLElement[]> = new Map();
    const textLayers = document.querySelectorAll(".textLayer");
    const lowerQuery = query.toLowerCase();

    textLayers.forEach((layer) => {
      const pageEl = layer.closest(".page");
      if (!pageEl) return;
      const pageNumber = Number(pageEl.getAttribute("data-page-number"));
      if (!pageNumber) return;

      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
      const textNodes: Text[] = [];
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (node.nodeType === Node.TEXT_NODE && node.textContent) {
          textNodes.push(node as Text);
        }
      }

      let fullText = "";
      const offsets: number[] = [];
      for (const tn of textNodes) {
        offsets.push(fullText.length);
        fullText += tn.textContent || "";
      }
      const lowerText = fullText.toLowerCase();

      let searchPos = 0;
      const pageMatches: HTMLElement[] = [];

      while (searchPos < lowerText.length) {
        const idx = lowerText.indexOf(lowerQuery, searchPos);
        if (idx === -1) break;

        const startNodeIdx = offsets.findIndex((o, i) => {
          const next = offsets[i + 1] ?? fullText.length;
          return idx >= o && idx < next;
        });
        if (startNodeIdx < 0) {
          searchPos = idx + 1;
          continue;
        }

        const startOffset = idx - offsets[startNodeIdx];
        const endIdx = idx + lowerQuery.length;
        const endNodeIdx = offsets.findIndex((o, i) => {
          const next = offsets[i + 1] ?? fullText.length;
          return endIdx > o && endIdx <= next;
        });
        if (endNodeIdx < 0) {
          searchPos = idx + 1;
          continue;
        }

        const range = document.createRange();
        range.setStart(textNodes[startNodeIdx], startOffset);
        const endOffset = endIdx - offsets[endNodeIdx];
        range.setEnd(textNodes[endNodeIdx], endOffset);

        const span = document.createElement("span");
        span.className = "pv-search-highlight";
        range.surroundContents(span);
        pageMatches.push(span);

        searchPos = idx + 1;
      }

      if (pageMatches.length > 0) {
        allMatches.set(pageNumber, pageMatches);
      }
    });

    this.searchMatches = allMatches;
    const totalMatches = Array.from(allMatches.values()).reduce(
      (s, m) => s + m.length,
      0,
    );
    this.searchMatchIndex = 0;
    this.currentSearchMatch = null;

    pdfCore.notifyParent("SEARCH_RESULTS", {
      totalMatches,
      matchPages: Array.from(allMatches.keys()),
    });

    if (totalMatches > 0) {
      this.navigateSearch("next");
    }
  }

  private navigateSearch(direction: "next" | "prev"): void {
    const allMatches: HTMLElement[] = [];
    const pageMap: number[] = [];
    for (const [pn, matches] of this.searchMatches) {
      for (const m of matches) {
        allMatches.push(m);
        pageMap.push(pn);
      }
    }
    if (allMatches.length === 0) return;

    if (this.currentSearchMatch) {
      this.currentSearchMatch.className = "pv-search-highlight";
    }

    if (direction === "next") {
      this.searchMatchIndex = (this.searchMatchIndex + 1) % allMatches.length;
    } else {
      this.searchMatchIndex =
        (this.searchMatchIndex - 1 + allMatches.length) % allMatches.length;
    }

    this.currentSearchMatch = allMatches[this.searchMatchIndex];
    this.currentSearchMatch.className = "pv-search-highlight-current";
    this.currentSearchMatch.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });

    pdfCore.notifyParent("SEARCH_NAVIGATED", {
      index: this.searchMatchIndex,
      total: allMatches.length,
      pageNumber: pageMap[this.searchMatchIndex],
    });
  }

  private clearSearch(): void {
    document
      .querySelectorAll(".pv-search-highlight, .pv-search-highlight-current")
      .forEach((el) => {
        const parent = el.parentNode;
        if (parent) {
          while (el.firstChild) {
            parent.insertBefore(el.firstChild, el);
          }
          parent.removeChild(el);
          parent.normalize();
        }
      });
    this.searchMatches.clear();
    this.currentSearchMatch = null;
    this.searchMatchIndex = 0;
    pdfCore.notifyParent("SEARCH_CLEARED", {});
  }
}

export const pdfHighlighter = new PDFHighlighter();
