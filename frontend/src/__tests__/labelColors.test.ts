import { describe, it, expect } from "vitest";
import { labelColorClass, colorIndex } from "../labelColors";

describe("labelColorClass", () => {
  it("returns label-color-blue when no persisted color given", () => {
    expect(labelColorClass("My Label")).toBe("label-color-blue");
  });

  it("returns label-color-blue when persisted color is null", () => {
    expect(labelColorClass("My Label", null)).toBe("label-color-blue");
  });

  it("returns the persisted color class when valid", () => {
    expect(labelColorClass("My Label", "red")).toBe("label-color-red");
    expect(labelColorClass("My Label", "teal")).toBe("label-color-teal");
    expect(labelColorClass("My Label", "purple")).toBe("label-color-purple");
  });

  it("falls back to blue when persisted color is unknown", () => {
    expect(labelColorClass("My Label", "hotpink")).toBe("label-color-blue");
  });
});

describe("colorIndex", () => {
  it("returns 0 for blue", () => {
    expect(colorIndex("blue")).toBe(0);
  });

  it("returns 1 for red", () => {
    expect(colorIndex("red")).toBe(1);
  });

  it("returns -1 for unknown color", () => {
    expect(colorIndex("hotpink")).toBe(-1);
  });
});
