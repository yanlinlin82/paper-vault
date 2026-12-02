import { describe, expect, it, vi } from "vitest";

import {
  captureWindowPayload,
  focusWindow,
} from "../../../shared/windowBridge";
import type {
  CapturableWindowLike,
  FocusableWindowLike,
} from "../../../shared/windowBridge";

function windowWithMinimized(minimized: boolean): FocusableWindowLike {
  return {
    isMinimized: () => minimized,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  };
}

describe("captureWindowPayload", () => {
  it("captures a PNG payload with its size", async () => {
    const window: CapturableWindowLike = {
      webContents: {
        capturePage: async () => ({
          toPNG: () => ({
            toString: (encoding: string) =>
              encoding === "base64" ? "iVBORw0KGgo=" : "",
          }),
          getSize: () => ({ width: 1280, height: 800 }),
        }),
      },
    };

    await expect(captureWindowPayload(window)).resolves.toEqual({
      mime: "image/png",
      data_base64: "iVBORw0KGgo=",
      width: 1280,
      height: 800,
    });
  });

  it("returns null without a window", async () => {
    await expect(captureWindowPayload(null)).resolves.toBeNull();
  });
});

describe("focusWindow", () => {
  it("restores, shows and focuses a minimized window", () => {
    const window = windowWithMinimized(true);

    expect(focusWindow(window)).toBe(true);
    expect(window.restore).toHaveBeenCalledOnce();
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
  });

  it("does not restore a window that is not minimized", () => {
    const window = windowWithMinimized(false);

    expect(focusWindow(window)).toBe(true);
    expect(window.restore).not.toHaveBeenCalled();
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
  });

  it("returns false without a window", () => {
    expect(focusWindow(null)).toBe(false);
  });
});
