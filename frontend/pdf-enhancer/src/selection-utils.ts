/**
 * Selection geometry helpers shared by the highlighter and the context-menu
 * module. Coordinates are expressed as fractions of a page's content box, so
 * they survive zoom and rotation.
 */

export interface SelectionRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Content-box rect of a page element. pdf.js `.page` elements carry a
 * transparent border (--page-border: 9px solid transparent), so
 * `getBoundingClientRect()` includes it while the text layer and highlight
 * overlays live inside the content box.
 */
export function getPageContentRect(pageEl: Element): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const pageRect = pageEl.getBoundingClientRect();
  const style = getComputedStyle(pageEl);
  const borderLeft = parseFloat(style.borderLeftWidth) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const borderRight = parseFloat(style.borderRightWidth) || 0;
  const borderBottom = parseFloat(style.borderBottomWidth) || 0;
  return {
    left: pageRect.left + borderLeft,
    top: pageRect.top + borderTop,
    width: pageRect.width - borderLeft - borderRight,
    height: pageRect.height - borderTop - borderBottom,
  };
}

/** Nearest ancestor (or self) carrying pdf.js's `data-page-number`. */
export function getElementPageNumber(el: Element | null): number | null {
  let node: Element | null = el;
  while (node) {
    const value = node.getAttribute("data-page-number");
    if (value) return Number(value);
    node = node.parentElement;
  }
  return null;
}

/** Page number where a selection starts. */
export function getSelectionPageNumber(sel: Selection): number | null {
  if (sel.rangeCount === 0) return null;
  const node = sel.getRangeAt(0).startContainer;
  const element =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as Element)
      : node.parentElement;
  return getElementPageNumber(element);
}

/** Page-relative client rects for a selection, as 0-1 fractions. */
export function getSelectionRects(
  sel: Selection,
  pageNumber: number,
): SelectionRect[] {
  const pageEl = document.querySelector(
    `.page[data-page-number="${pageNumber}"]`,
  );
  if (!pageEl) return [];

  const page = getPageContentRect(pageEl);
  if (page.width <= 0 || page.height <= 0) return [];

  const rects: SelectionRect[] = [];
  for (let i = 0; i < sel.rangeCount; i++) {
    const clientRects = sel.getRangeAt(i).getClientRects();
    for (let j = 0; j < clientRects.length; j++) {
      const rect = clientRects[j];
      rects.push({
        left: (rect.left - page.left) / page.width,
        top: (rect.top - page.top) / page.height,
        width: rect.width / page.width,
        height: rect.height / page.height,
      });
    }
  }
  return rects;
}
