import { describe, it, expect } from "vitest";
import {
  buildMetaFields,
  displayFiles,
  formatDate,
  formatSize,
  getBodyFile,
  getFileType,
  isPlaceholderFileList,
  md,
  paperUrls,
} from "../paperDetailUtils";
import type { FileInfo, Paper } from "../types";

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

describe("displayFiles", () => {
  it("strips the synthetic files placeholder from attachment lists", () => {
    const placeholder = [{ name: "(files)", size: 0 }];
    expect(isPlaceholderFileList(placeholder)).toBe(true);
    expect(displayFiles(placeholder)).toEqual([]);

    const realFiles = [
      { name: "paper.pdf", size: 1234 },
      { name: "notes.txt", size: 56 },
    ];
    expect(isPlaceholderFileList(realFiles)).toBe(false);
    expect(displayFiles(realFiles)).toBe(realFiles);

    expect(displayFiles([])).toEqual([]);
    expect(displayFiles(undefined)).toEqual([]);
    expect(isPlaceholderFileList([])).toBe(false);
    expect(isPlaceholderFileList(undefined)).toBe(false);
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

describe("buildMetaFields", () => {
  const paper = {
    key: "smith2024",
    entry_type: "article",
    raw_bib: "",
    files: [],
    labels: [],
    journal: "Nature",
    doi: "10.1/x",
    added_at: "2024-03-05T14:30:00",
    pmid: "123",
    customfield: "value",
  } as unknown as Paper;

  it("lists standard metadata, dates and extra fields", () => {
    const fields = buildMetaFields(paper);

    expect(fields).toEqual(
      expect.arrayContaining([
        ["Key", "smith2024"],
        ["Type", "article"],
        ["Venue", "Nature"],
        ["DOI", "10.1/x"],
        ["Added", "2024-03-05 14:30"],
        ["PMID", "123"],
        ["Customfield", "value"],
      ]),
    );
  });

  it("buildMetaFields_shows_derived_Venue", () => {
    const journaltitleOnly = buildMetaFields({
      ...paper,
      journal: undefined,
      journaltitle: "J Title",
    } as unknown as Paper);

    expect(journaltitleOnly).toContainEqual(["Venue", "J Title"]);

    const derived = buildMetaFields({
      ...paper,
      journal: undefined,
      eprint: "2401.12345",
      archiveprefix: "arxiv",
    } as unknown as Paper);

    expect(derived).toContainEqual(["Venue", "arXiv:2401.12345"]);
  });
});


describe("paperUrls", () => {
  it("combines urls and the legacy url field without duplicates", () => {
    expect(
      paperUrls({
        url: "https://example.org/a",
        urls: ["https://example.org/a", "https://example.org/b"],
      }),
    ).toEqual(["https://example.org/a", "https://example.org/b"]);
    expect(paperUrls({ url: "https://example.org/a" })).toEqual([
      "https://example.org/a",
    ]);
    expect(paperUrls({})).toEqual([]);
  });

  it("lists every associated URL in the Info tab fields", () => {
    const fields = buildMetaFields({
      key: "k",
      entry_type: "article",
      raw_bib: "",
      files: [],
      labels: [],
      url: "https://example.org/a",
      urls: ["https://example.org/a", "https://example.org/b"],
    } as unknown as Paper);
    expect(fields).toContainEqual([
      "URL",
      ["https://example.org/a", "https://example.org/b"],
    ]);
  });
});
