import { describe, expect, it } from "vitest";
import {
  formatAuthors,
  formatAuthorsDisplay,
  formatOneAuthorDisplay,
  parseAuthors,
  paperAuthors,
  splitAuthorList,
} from "../authorNames";
import type { Paper } from "../types";

describe("parseAuthors", () => {
  it("parses BibTeX family-given lists", () => {
    const out = parseAuthors("Hu, Huiqian and Zhao, Juan");
    expect(out).toEqual([
      { family: "Hu", given: "Huiqian" },
      { family: "Zhao", given: "Juan" },
    ]);
  });

  it("parses natural order given-family", () => {
    const out = parseAuthors("Huiqian Hu");
    expect(out).toEqual([{ family: "Hu", given: "Huiqian" }]);
  });

  it("parses braced corporate names", () => {
    expect(parseAuthors("{World Health Organization}")).toEqual([
      { name: "World Health Organization" },
    ]);
  });

  it("detaches a suffix from the given name", () => {
    const out = parseAuthors("Smith, John Jr.");
    expect(out[0]).toMatchObject({ family: "Smith", given: "John", suffix: "Jr." });
  });

  it("handles empty strings", () => {
    expect(parseAuthors("")).toEqual([]);
  });
});

describe("formatAuthors", () => {
  it("serializes back to BibTeX and-joined string", () => {
    const out = formatAuthors([
      { family: "Hu", given: "Huiqian" },
      { family: "Zhao", given: "Juan" },
    ]);
    expect(out).toBe("Hu, Huiqian and Zhao, Juan");
  });

  it("keeps corporate names braced", () => {
    expect(formatAuthors([{ name: "WHO" }])).toBe("{WHO}");
  });
});

describe("formatAuthorsDisplay", () => {
  it("truncates with et al.", () => {
    const out = formatAuthorsDisplay([
      { family: "A", given: "One" },
      { family: "B", given: "Two" },
      { family: "C", given: "Three" },
      { family: "D", given: "Four" },
    ]);
    expect(out).toBe("A, One; B, Two; C, Three et al.");
  });

  it("uses semicolon separation to avoid ambiguity", () => {
    const out = formatAuthorsDisplay([
      { family: "Hu", given: "Huiqian" },
      { family: "Zhao", given: "Juan" },
    ]);
    expect(out).toBe("Hu, Huiqian; Zhao, Juan");
  });
});

describe("paperAuthors", () => {
  const base = { entry_type: "article", raw_bib: "", files: [], labels: [] };

  it("prefers the structured authors field", () => {
    const paper = {
      ...base,
      author: "A, One and B, Two",
      authors: [{ family: "Hu", given: "Huiqian" }],
    } as unknown as Paper;
    expect(paperAuthors(paper)).toEqual([{ family: "Hu", given: "Huiqian" }]);
  });

  it("falls back to parsing the author string", () => {
    const paper = { ...base, author: "Hu, Huiqian" } as unknown as Paper;
    expect(paperAuthors(paper)).toEqual([{ family: "Hu", given: "Huiqian" }]);
  });
});

describe("author name edge cases", () => {
  it("keeps a suffix inside a single author", () => {
    expect(splitAuthorList("Smith, Jr., John")).toEqual(["Smith, Jr., John"]);
  });

  it("renders a family-only author without undefined", () => {
    expect(formatOneAuthorDisplay({ family: "Smith" })).toBe("Smith");
  });
});
