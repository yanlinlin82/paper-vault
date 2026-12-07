import { describe, it, expect } from "vitest";
import {
  labelColorClass,
  colorIndex,
  labelRowAccentClass,
  paperRowAccentClass,
} from "../labelColors";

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

describe("labelRowAccentClass", () => {
  it("maps a palette name to the row-accent class", () => {
    expect(labelRowAccentClass("red")).toBe("row-accent row-accent-red");
    expect(labelRowAccentClass("teal")).toBe("row-accent row-accent-teal");
  });

  it("returns an empty class when no colour is set", () => {
    expect(labelRowAccentClass(null)).toBe("");
    expect(labelRowAccentClass(undefined)).toBe("");
    expect(labelRowAccentClass("")).toBe("");
  });

  it("ignores an unknown colour instead of inventing a class", () => {
    expect(labelRowAccentClass("hotpink")).toBe("");
    expect(labelRowAccentClass("#ff0000")).toBe("");
  });
});

describe("paperRowAccentClass", () => {
  const textColors = { paid: "red", review: "teal" };

  it("takes the first label that has a text colour", () => {
    expect(paperRowAccentClass(["topic/x", "review", "paid"], textColors)).toBe(
      "row-accent row-accent-teal",
    );
    expect(paperRowAccentClass(["paid", "review"], textColors)).toBe(
      "row-accent row-accent-red",
    );
  });

  it("returns an empty class for uncoloured or missing labels", () => {
    expect(paperRowAccentClass(["topic/x"], textColors)).toBe("");
    expect(paperRowAccentClass([], textColors)).toBe("");
    expect(paperRowAccentClass(null, textColors)).toBe("");
    expect(paperRowAccentClass(["paid"], null)).toBe("");
    expect(paperRowAccentClass(["paid"], {})).toBe("");
  });
});
