/**
 * Window capture/focus helpers for the Electron IPC handlers.
 *
 * The window is injected as a minimal interface so the logic can be
 * unit-tested without launching Electron.
 */

export interface NativeImageLike {
  toPNG(): { toString(encoding: string): string };
  getSize(): { width: number; height: number };
}

export interface CapturableWindowLike {
  webContents: {
    capturePage(): Promise<NativeImageLike>;
  };
}

export interface FocusableWindowLike {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

export interface CapturePayload {
  mime: string;
  data_base64: string;
  width: number;
  height: number;
}

/** Capture the window as a PNG payload, or ``null`` when there is no window. */
export async function captureWindowPayload(
  window: CapturableWindowLike | null,
): Promise<CapturePayload | null> {
  if (!window) return null;

  const image = await window.webContents.capturePage();
  const size = image.getSize();
  return {
    mime: "image/png",
    data_base64: image.toPNG().toString("base64"),
    width: size.width,
    height: size.height,
  };
}

/** Restore, show and focus the window; returns false when there is none. */
export function focusWindow(window: FocusableWindowLike | null): boolean {
  if (!window) return false;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  return true;
}
