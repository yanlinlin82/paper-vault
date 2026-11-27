import { describe, expect, it } from "vitest";

import {
  intersectRect,
  normalizeRect,
  toCanvasCrop,
} from "../src/capture-geometry";

describe("normalizeRect", () => {
  it("normalises a bottom-right drag", () => {
    expect(normalizeRect(10, 20, 110, 140)).toEqual({
      left: 10,
      top: 20,
      width: 100,
      height: 120,
    });
  });

  it("normalises a top-left drag", () => {
    expect(normalizeRect(110, 140, 10, 20)).toEqual({
      left: 10,
      top: 20,
      width: 100,
      height: 120,
    });
  });
});

describe("intersectRect", () => {
  it("returns the overlap", () => {
    expect(
      intersectRect(
        { left: 0, top: 0, width: 100, height: 100 },
        { left: 50, top: 50, width: 100, height: 100 },
      ),
    ).toEqual({ left: 50, top: 50, width: 50, height: 50 });
  });

  it("returns null for disjoint rects", () => {
    expect(
      intersectRect(
        { left: 0, top: 0, width: 10, height: 10 },
        { left: 20, top: 20, width: 10, height: 10 },
      ),
    ).toBeNull();
  });

  it("returns null for edge-touching rects", () => {
    expect(
      intersectRect(
        { left: 0, top: 0, width: 10, height: 10 },
        { left: 10, top: 0, width: 10, height: 10 },
      ),
    ).toBeNull();
  });
});

describe("toCanvasCrop", () => {
  const canvasRect = { left: 50, top: 50, width: 600, height: 800 };

  it("scales a client selection into bitmap pixels", () => {
    expect(
      toCanvasCrop(
        { left: 100, top: 100, width: 100, height: 120 },
        canvasRect,
        1200,
        1600,
      ),
    ).toEqual({ sx: 100, sy: 100, sw: 200, sh: 240 });
  });

  it("clamps rounding at the canvas edges", () => {
    expect(
      toCanvasCrop(
        { left: 640, top: 840, width: 20, height: 20 },
        canvasRect,
        1200,
        1600,
      ),
    ).toEqual({ sx: 1180, sy: 1580, sw: 20, sh: 20 });
  });

  it("returns null for degenerate canvases", () => {
    expect(
      toCanvasCrop({ left: 0, top: 0, width: 10, height: 10 }, canvasRect, 0, 1600),
    ).toBeNull();
    expect(
      toCanvasCrop(
        { left: 0, top: 0, width: 10, height: 10 },
        { left: 0, top: 0, width: 0, height: 0 },
        1200,
        1600,
      ),
    ).toBeNull();
  });

  it("returns null when the selection maps to zero pixels", () => {
    expect(
      toCanvasCrop(
        { left: 50, top: 50, width: 0.1, height: 0.1 },
        canvasRect,
        600,
        800,
      ),
    ).toBeNull();
  });
});
