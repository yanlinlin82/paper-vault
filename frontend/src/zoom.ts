export const DEFAULT_ZOOM = 1.0;
export const ZOOM_STEP = 0.1;
export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 2.0;

export function zoomIn(current: number): number {
  return Math.min(current + ZOOM_STEP, MAX_ZOOM);
}

export function zoomOut(current: number): number {
  return Math.max(current - ZOOM_STEP, MIN_ZOOM);
}

export function resetZoom(): number {
  return DEFAULT_ZOOM;
}

export function zoomForShortcut(key: string, current: number): number | null {
  if (key === "=" || key === "+") return zoomIn(current);
  if (key === "-") return zoomOut(current);
  if (key === "0") return resetZoom();
  return null;
}
