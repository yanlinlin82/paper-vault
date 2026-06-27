import { describe, it, expect } from "vitest";
import {
  STAR_COLORS,
  getStarDef,
  nextStarColor,
  starChar,
} from "../starColors";

describe("STAR_COLORS", () => {
  it("has 6 colors in the correct order", () => {
    expect(STAR_COLORS).toHaveLength(6);
    expect(STAR_COLORS[0].key).toBe("yellow");
    expect(STAR_COLORS[1].key).toBe("orange");
    expect(STAR_COLORS[2].key).toBe("red");
    expect(STAR_COLORS[3].key).toBe("purple");
    expect(STAR_COLORS[4].key).toBe("blue");
    expect(STAR_COLORS[5].key).toBe("green");
  });

  it("each color has key, label, color, hoverColor", () => {
    for (const s of STAR_COLORS) {
      expect(s.key).toBeTruthy();
      expect(s.label).toBeTruthy();
      expect(s.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(s.hoverColor).toMatch(/^#[0-9a-f]{6}$/);
    }
  });
});

describe("getStarDef", () => {
  it("returns the correct StarDef for a known key", () => {
    const def = getStarDef("red");
    expect(def.key).toBe("red");
    expect(def.color).toBe("#c0392b");
  });

  it("returns yellow (first) for unknown key", () => {
    const def = getStarDef("hotpink");
    expect(def.key).toBe("yellow");
  });

  it("returns yellow (first) for empty string", () => {
    const def = getStarDef("");
    expect(def.key).toBe("yellow");
  });
});

describe("nextStarColor", () => {
  it("returns yellow for null/undefined", () => {
    expect(nextStarColor(null)).toBe("yellow");
    expect(nextStarColor(undefined)).toBe("yellow");
  });

  it("returns yellow for empty string", () => {
    expect(nextStarColor("")).toBe("yellow");
  });

  it("cycles from yellow to orange", () => {
    expect(nextStarColor("yellow")).toBe("orange");
  });

  it("cycles from orange to red", () => {
    expect(nextStarColor("orange")).toBe("red");
  });

  it("cycles from green back to yellow (wraps around)", () => {
    expect(nextStarColor("green")).toBe("yellow");
  });

  it("returns yellow for unknown color", () => {
    expect(nextStarColor("unknown")).toBe("yellow");
  });
});

describe("starChar", () => {
  it("returns filled star for non-empty string", () => {
    expect(starChar("yellow")).toBe("\u2605");
    expect(starChar("red")).toBe("\u2605");
  });

  it("returns empty star for null", () => {
    expect(starChar(null)).toBe("\u2606");
  });

  it("returns empty star for undefined", () => {
    expect(starChar(undefined)).toBe("\u2606");
  });

  it("returns empty star for empty string", () => {
    expect(starChar("")).toBe("\u2606");
  });
});
