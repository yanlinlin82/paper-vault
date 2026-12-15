import { describe, it, expect } from "vitest";
import {
  hasPdfFile,
  hasNotes,
  firstLabel,
  truncateText,
  formatDate,
  paperVenue,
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
// paperVenue
// --------------------------------------------------------------------------

describe("paperVenue", () => {
  it("paperVenue_picks_the_first_matching_venue_field", () => {
    const allFields = {
      journal: "  Nature  ",
      journaltitle: "J Title",
      booktitle: "Book",
      eprint: "2401.12345",
      archiveprefix: "arXiv",
      doi: "10.1101/2024.01.01.123456",
      url: "https://www.medrxiv.org/content/1",
      howpublished: "How",
      publisher: "Publisher",
    };

    expect(paperVenue(makePaper(allFields as Partial<Paper>))).toBe("Nature");

    expect(
      paperVenue(
        makePaper({ ...allFields, journal: "   " } as Partial<Paper>),
      ),
    ).toBe("J Title");

    expect(
      paperVenue(
        makePaper({
          ...allFields,
          journal: undefined,
          journaltitle: "",
          booktitle: "  Book Title  ",
        } as Partial<Paper>),
      ),
    ).toBe("Book Title");

    expect(
      paperVenue(
        makePaper({ ...allFields, journal: undefined, journaltitle: "", booktitle: " " } as Partial<Paper>),
      ),
    ).toBe("arXiv:2401.12345");

    expect(
      paperVenue(
        makePaper({
          journal: "",
          eprint: "",
          doi: "10.1101/2024.01.01.123456",
          url: "https://www.medrxiv.org/content/1",
          howpublished: "How",
          publisher: "Publisher",
        } as Partial<Paper>),
      ),
    ).toBe("medRxiv");

    expect(
      paperVenue(
        makePaper({
          journal: "",
          doi: "10.1/other",
          howpublished: "  How Published  ",
          publisher: "Publisher",
        } as Partial<Paper>),
      ),
    ).toBe("How Published");

    expect(
      paperVenue(
        makePaper({
          journal: "",
          howpublished: "   ",
          publisher: "  Publisher  ",
        } as Partial<Paper>),
      ),
    ).toBe("Publisher");

    expect(
      paperVenue(makePaper({ journal: "", howpublished: "", publisher: " " })),
    ).toBe("");

    expect(paperVenue(makePaper())).toBe("");
  });

  it("paperVenue_formats_eprint_with_normalized_prefix", () => {
    expect(
      paperVenue(
        makePaper({ eprint: "2401.12345", archiveprefix: "ARXIV" }),
      ),
    ).toBe("arXiv:2401.12345");
    expect(
      paperVenue(
        makePaper({ eprint: "2401.12345", archiveprefix: "arxiv" }),
      ),
    ).toBe("arXiv:2401.12345");
    expect(
      paperVenue(
        makePaper({
          eprint: "2401.12345",
          archiveprefix: "",
          eprinttype: "ArXiv",
        } as Partial<Paper>),
      ),
    ).toBe("arXiv:2401.12345");
    expect(
      paperVenue(
        makePaper({ eprint: " 2401.12345 ", archiveprefix: "  " }),
      ),
    ).toBe("arXiv:2401.12345");
    expect(
      paperVenue(
        makePaper({ eprint: "12345", archiveprefix: "PubMed" }),
      ),
    ).toBe("PubMed:12345");
  });

  it("paperVenue_maps_preprint_server_dois", () => {
    const base = {
      journal: "",
      eprint: "",
      howpublished: "",
      publisher: "",
    };

    expect(
      paperVenue(
        makePaper({
          ...base,
          doi: "10.1101/2024.01.01.123456",
          url: "https://www.medrxiv.org/content/1",
        }),
      ),
    ).toBe("medRxiv");

    expect(
      paperVenue(
        makePaper({
          ...base,
          doi: "10.1101/2024.01.01.123456",
          url: "https://www.biorxiv.org/content/1",
        }),
      ),
    ).toBe("bioRxiv");

    expect(
      paperVenue(
        makePaper({
          ...base,
          doi: "10.1101/2024.01.01.123456",
          url: "https://example.com/paper",
        }),
      ),
    ).toBe("bioRxiv/medRxiv");

    expect(
      paperVenue(
        makePaper({
          ...base,
          doi: "10.1038/s41586-024-00001",
          url: "https://www.medrxiv.org/content/1",
          howpublished: "How",
          publisher: "Publisher",
        }),
      ),
    ).toBe("How");

    expect(
      paperVenue(
        makePaper({
          ...base,
          doi: "10.1038/s41586-024-00001",
          url: "https://www.medrxiv.org/content/1",
        }),
      ),
    ).toBe("");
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

  it("journal column is labelled Venue", () => {
    expect(COLUMNS.find((col) => col.key === "journal")?.label).toBe("Venue");
  });

  it("STAR_CYCLE_WINDOW is 1000", () => {
    expect(STAR_CYCLE_WINDOW).toBe(1000);
  });
});
