import { describe, it, expect } from "vitest";
import {
  hasPdfFile,
  hasNotes,
  firstLabel,
  sortPapers,
  truncateText,
  formatDate,
  COLUMNS,
  STAR_CYCLE_WINDOW,
  type Paper,
} from "../paperListUtils";

function makePaper(overrides: Partial<Paper> = {}): Paper {
  return {
    key: "test-key",
    entry_type: "article",
    files: [],
    labels: [],
    projects: [],
    raw_bib: "",
    ...overrides,
  };
}

// --------------------------------------------------------------------------
// hasPdfFile
// --------------------------------------------------------------------------

describe("hasPdfFile", () => {
  it("returns true when a file ends with .pdf", () => {
    const p = makePaper({
      files: [
        { name: "paper.pdf", size: 100 },
        { name: "notes.txt", size: 50 },
      ],
    });
    expect(hasPdfFile(p)).toBe(true);
  });

  it("returns true case-insensitively for .PDF", () => {
    const p = makePaper({
      files: [{ name: "PAPER.PDF", size: 100 }],
    });
    expect(hasPdfFile(p)).toBe(true);
  });

  it("returns false when no file ends with .pdf", () => {
    const p = makePaper({
      files: [
        { name: "paper.txt", size: 100 },
        { name: "notes.md", size: 50 },
      ],
    });
    expect(hasPdfFile(p)).toBe(false);
  });

  it("returns false for empty files array", () => {
    const p = makePaper({ files: [] });
    expect(hasPdfFile(p)).toBe(false);
  });

  it("returns false when .pdf appears mid-name rather than extension", () => {
    const p = makePaper({
      files: [{ name: "pdf_notes.txt", size: 10 }],
    });
    expect(hasPdfFile(p)).toBe(false);
  });
});

// --------------------------------------------------------------------------
// hasNotes
// --------------------------------------------------------------------------

describe("hasNotes", () => {
  it("returns true when has_notes is true", () => {
    const p = makePaper({ has_notes: true });
    expect(hasNotes(p)).toBe(true);
  });

  it("returns false when has_notes is false", () => {
    const p = makePaper({ has_notes: false });
    expect(hasNotes(p)).toBe(false);
  });

  it("returns false when has_notes is undefined", () => {
    const p = makePaper({ has_notes: undefined });
    expect(hasNotes(p)).toBe(false);
  });
});

// --------------------------------------------------------------------------
// firstLabel
// --------------------------------------------------------------------------

describe("firstLabel", () => {
  it("returns the first non-starred label", () => {
    const p = makePaper({ labels: ["starred", "methodology", "review"] });
    expect(firstLabel(p)).toBe("methodology");
  });

  it("returns empty string when all labels are starred", () => {
    const p = makePaper({ labels: ["starred", "starred"] });
    expect(firstLabel(p)).toBe("");
  });

  it("returns empty string for empty labels", () => {
    const p = makePaper({ labels: [] });
    expect(firstLabel(p)).toBe("");
  });

  it("returns the first label when none is starred", () => {
    const p = makePaper({ labels: ["methods", "results"] });
    expect(firstLabel(p)).toBe("methods");
  });
});

// --------------------------------------------------------------------------
// sortPapers
// --------------------------------------------------------------------------

describe("sortPapers", () => {
  const paperA = makePaper({
    key: "a",
    title: "Alpha",
    author: "Zebra",
    year: "2020",
  });
  const paperB = makePaper({
    key: "b",
    title: "Beta",
    author: "Apple",
    year: "2021",
  });
  const paperC = makePaper({
    key: "c",
    title: "Gamma",
    author: "Mango",
    year: "2019",
  });

  it("sorts by title ascending", () => {
    const result = sortPapers([paperB, paperA, paperC], "title", "asc");
    expect(result.map((p) => p.key)).toEqual(["a", "b", "c"]);
  });

  it("sorts by title descending", () => {
    const result = sortPapers([paperB, paperA, paperC], "title", "desc");
    expect(result.map((p) => p.key)).toEqual(["c", "b", "a"]);
  });

  it("sorts by author ascending", () => {
    const result = sortPapers([paperA, paperB], "author", "asc");
    expect(result[0].key).toBe("b"); // Apple < Zebra
  });

  it("sorts by author descending", () => {
    const result = sortPapers([paperA, paperB], "author", "desc");
    expect(result[0].key).toBe("a"); // Zebra > Apple
  });

  it("sorts by year ascending", () => {
    const result = sortPapers([paperA, paperC], "year", "asc");
    expect(result.map((p) => p.key)).toEqual(["c", "a"]); // 2019, 2020
  });

  it("handles an empty list", () => {
    expect(sortPapers([], "title", "asc")).toEqual([]);
  });

  it("does not mutate the original array", () => {
    const original = [paperB, paperA, paperC];
    const originalKeys = original.map((p) => p.key);
    const result = sortPapers(original, "title", "asc");
    expect(original.map((p) => p.key)).toEqual(originalKeys);
    expect(result).not.toBe(original);
  });

  it("stably sorts papers with equal sort values", () => {
    // Two papers with the same title should keep relative order
    const p1 = makePaper({ key: "1", title: "Same Title" });
    const p2 = makePaper({ key: "2", title: "Same Title" });
    const result = sortPapers([p1, p2], "title", "asc");
    expect(result.map((p) => p.key)).toEqual(["1", "2"]);
  });

  it("sorts by journal using empty string fallback", () => {
    const p1 = makePaper({ key: "1", journal: "Nature" });
    const p2 = makePaper({ key: "2", journal: "" });
    const result = sortPapers([p1, p2], "journal", "asc");
    expect(result.map((p) => p.key)).toEqual(["2", "1"]); // "" < "Nature"
  });

  it("sorts by star using localeCompare on string values", () => {
    const p1 = makePaper({ key: "1", star: "2" });
    const p2 = makePaper({ key: "2", star: "10" });
    const result = sortPapers([p1, p2], "star", "asc");
    // localeCompare: "10" < "2" because "1" < "2"
    expect(result.map((p) => p.key)).toEqual(["2", "1"]);
  });

  it("sorts by pdf column (hasPdfFile)", () => {
    const pNoPdf = makePaper({
      key: "no",
      files: [{ name: "readme.txt", size: 10 }],
    });
    const pHasPdf = makePaper({
      key: "yes",
      files: [{ name: "paper.pdf", size: 100 }],
    });
    const result = sortPapers([pHasPdf, pNoPdf], "pdf", "asc");
    // "0" < "1", so no-pdf first
    expect(result.map((p) => p.key)).toEqual(["no", "yes"]);
  });

  it("sorts by notes column (hasNotes)", () => {
    const pNoNotes = makePaper({ key: "no", has_notes: false });
    const pHasNotes = makePaper({ key: "yes", has_notes: true });
    const result = sortPapers([pHasNotes, pNoNotes], "notes", "asc");
    expect(result.map((p) => p.key)).toEqual(["no", "yes"]);
  });

  it("sorts by labels column (firstLabel)", () => {
    const p1 = makePaper({ key: "a", labels: ["review"] });
    const p2 = makePaper({ key: "b", labels: ["methodology"] });
    const result = sortPapers([p2, p1], "labels", "asc");
    expect(result.map((p) => p.key)).toEqual(["b", "a"]); // "methodology" < "review"
  });
});

// --------------------------------------------------------------------------
// truncateText
// --------------------------------------------------------------------------

describe("truncateText", () => {
  it("returns the text unchanged when shorter than maxLen", () => {
    expect(truncateText("hello", 10)).toBe("hello");
  });

  it("returns the text unchanged when equal to maxLen", () => {
    expect(truncateText("hello", 5)).toBe("hello");
  });

  it("truncates and appends ellipsis when longer than maxLen", () => {
    const result = truncateText("a very long string indeed", 10);
    expect(result).toBe("a very lon...");
  });

  it("handles empty string", () => {
    expect(truncateText("", 5)).toBe("");
  });

  it("handles maxLen of 0", () => {
    expect(truncateText("hello", 0)).toBe("...");
  });
});

// --------------------------------------------------------------------------
// formatDate
// --------------------------------------------------------------------------

describe("formatDate", () => {
  it("formats a valid ISO date string", () => {
    const result = formatDate("2024-03-15T14:30:00Z");
    // The exact output depends on the time zone of the test runner;
    // for UTC dates we expect 2024-03-15 14:30.
    expect(result).toMatch(/^2024-03-15 \d{2}:30$/);
  });

  it("formats a date-only ISO string", () => {
    // new Date("2024-03-15") creates midnight UTC -> may shift to previous day in non-UTC timezones
    // So we just check the format pattern
    const result = formatDate("2024-03-15");
    expect(result).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it("returns NaN-padded string for an invalid date", () => {
    // new Date("not-a-date") creates an Invalid Date without throwing,
    // so the catch block never fires and the function formats NaN values.
    expect(formatDate("not-a-date")).toBe("NaN-NaN-NaN NaN:NaN");
  });

  it("returns NaN-padded string for empty string", () => {
    expect(formatDate("")).toBe("NaN-NaN-NaN NaN:NaN");
  });

  it("pads single-digit month and day", () => {
    // Use a date-only string so the result is local-timezone independent
    // "2024-03-05T12:00:00" (no Z) is parsed as local time
    const resultWithoutTz = formatDate("2024-03-05T12:00:00");
    expect(resultWithoutTz).toMatch(/^2024-03-05 12:00$/);
  });
});

// --------------------------------------------------------------------------
// Constants
// --------------------------------------------------------------------------

describe("constants", () => {
  it("COLUMNS has 5 entries", () => {
    expect(COLUMNS).toHaveLength(5);
  });

  it("COLUMNS entries have expected shape", () => {
    for (const col of COLUMNS) {
      expect(col).toHaveProperty("key");
      expect(col).toHaveProperty("label");
      expect(col).toHaveProperty("sortable");
    }
  });

  it("STAR_CYCLE_WINDOW is 1000", () => {
    expect(STAR_CYCLE_WINDOW).toBe(1000);
  });
});
