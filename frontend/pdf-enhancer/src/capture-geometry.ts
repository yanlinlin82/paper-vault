/**
 * Geometry for the region-capture tool. Kept free of DOM access so the math
 * can be unit tested directly.
 */

export interface CaptureRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CanvasCrop {
  /** Source x in canvas pixels. */
  sx: number;
  /** Source y in canvas pixels. */
  sy: number;
  /** Source width in canvas pixels. */
  sw: number;
  /** Source height in canvas pixels. */
  sh: number;
}

/** Normalise a drag (any direction) into a positive-size rect. */
export function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): CaptureRect {
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/** Overlap of two rects, or null when they do not intersect. */
export function intersectRect(
  a: CaptureRect,
  b: CaptureRect,
): CaptureRect | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.left + a.width, b.left + b.width);
  const bottom = Math.min(a.top + a.height, b.top + b.height);

  if (right <= left || bottom <= top) return null;
  return { left, top, width: right - left, height: bottom - top };
}

/**
 * Map a client-space selection onto source-canvas pixels.
 *
 * `canvasRect` is where the canvas is displayed; `canvasWidth/Height` are its
 * intrinsic pixel dimensions. The result is clamped to the canvas so rounding
 * at the edges can never read outside the bitmap.
 */
export function toCanvasCrop(
  selection: CaptureRect,
  canvasRect: CaptureRect,
  canvasWidth: number,
  canvasHeight: number,
): CanvasCrop | null {
  if (
    canvasWidth <= 0 ||
    canvasHeight <= 0 ||
    canvasRect.width <= 0 ||
    canvasRect.height <= 0
  ) {
    return null;
  }

  const scaleX = canvasWidth / canvasRect.width;
  const scaleY = canvasHeight / canvasRect.height;

  const x1 = clamp(
    Math.round((selection.left - canvasRect.left) * scaleX),
    0,
    canvasWidth,
  );
  const y1 = clamp(
    Math.round((selection.top - canvasRect.top) * scaleY),
    0,
    canvasHeight,
  );
  const x2 = clamp(
    Math.round((selection.left + selection.width - canvasRect.left) * scaleX),
    0,
    canvasWidth,
  );
  const y2 = clamp(
    Math.round((selection.top + selection.height - canvasRect.top) * scaleY),
    0,
    canvasHeight,
  );

  const sw = x2 - x1;
  const sh = y2 - y1;
  if (sw <= 0 || sh <= 0) return null;

  return { sx: x1, sy: y1, sw, sh };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
