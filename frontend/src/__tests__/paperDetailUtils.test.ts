import { describe, it, expect } from "vitest";
import {
  formatDate,
  formatSize,
  getBodyFile,
  getFileType,
  md,
} from "../paperDetailUtils";
import type { FileInfo } from "../types";

const file = (name: string): FileInfo => ({ name, size: 0 });

describe("md", () => {
  it("renders markdown to sanitized HTML", () => {
    expect(md("**bold**").__html).toContain("<strong>bold</strong>");
  });

  it("treats empty input as an empty string", () => {
    expect(md(null).__html).toBe("");
    expect(md(undefined).__html).toBe("");
  });
});

describe("getBodyFile", () => {
  it("returns undefined for a missing list", () => {
    expect(getBodyFile(undefined)).toBeUndefined();
    expect(getBodyFile([])).toBeUndefined();
  });

  it("returns the first PDF regardless of case", () => {
    const pdf = file("Paper.PDF");
    expect(getBodyFile([file("notes.txt"), pdf])).toBe(pdf);
  });
});

describe("getFileType", () => {
  it("classifies pdf, image, text and other", () => {
    expect(getFileType("a.pdf")).toBe("pdf");
    expect(getFileType("a.PNG")).toBe("image");
    expect(getFileType("a.txt")).toBe("text");
    expect(getFileType("a.bin")).toBe("other");
  });
});

describe("formatDate", () => {
  it("returns undefined for an empty value", () => {
    expect(formatDate(undefined)).toBeUndefined();
    expect(formatDate("")).toBeUndefined();
  });

  it("formats a local timestamp", () => {
    expect(formatDate("2024-03-05T14:30:00")).toBe("2024-03-05 14:30");
  });
});

describe("formatSize", () => {
  it("formats bytes, kilobytes and megabytes", () => {
    expect(formatSize(500)).toBe("500 B");
    expect(formatSize(2048)).toBe("2.0 KB");
    expect(formatSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
