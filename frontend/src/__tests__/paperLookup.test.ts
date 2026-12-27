import { describe, it, expect } from "vitest";
import { findPaperByKey } from "../paperLookup";
import type { Paper } from "../types";

function makePaper(key: string): Paper {
  return {
    key,
    entry_type: "article",
    raw_bib: "",
    files: [],
    labels: [],
  };
}

describe("findPaperByKey", () => {
  it("finds a selected paper present only in the current page list", () => {
    const allPapers = [makePaper("cached")];
    const papers = [makePaper("page-only")];

    expect(findPaperByKey("page-only", allPapers, papers)?.key).toBe(
      "page-only",
    );
  });

  it("prefers the full cache entry when it is present", () => {
    const cached = { ...makePaper("shared"), title: "From cache" };
    const page = { ...makePaper("shared"), title: "From page" };

    const found = findPaperByKey("shared", [cached], [page]);

    expect(found?.title).toBe("From cache");
  });

  it("returns undefined when the key is in neither list", () => {
    expect(
      findPaperByKey("missing", [makePaper("a")], [makePaper("b")]),
    ).toBeUndefined();
  });
});
