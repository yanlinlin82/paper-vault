import { describe, it, expect } from "vitest";

import { formatInboxDate, splitHighlight } from "../inboxUtils";

describe("splitHighlight", () => {
  it("returns the whole text as a single plain part without a query", () => {
    expect(splitHighlight("Hello", "")).toEqual([{ text: "Hello", match: false }]);
    expect(splitHighlight("", "x")).toEqual([{ text: "", match: false }]);
  });

  it("marks every case-insensitive occurrence", () => {
    const parts = splitHighlight("Cancer and cancer", "cancer");

    expect(parts.filter((p) => p.match).map((p) => p.text)).toEqual([
      "Cancer",
      "cancer",
    ]);
    expect(parts.map((p) => p.text).join("")).toBe("Cancer and cancer");
  });

  it("treats the query as a literal, not a pattern", () => {
    const parts = splitHighlight("a.b axb", "a.b");

    expect(parts.filter((p) => p.match)).toHaveLength(1);
    expect(parts.filter((p) => p.match)[0].text).toBe("a.b");
  });

  it("keeps the surrounding text intact", () => {
    const parts = splitHighlight("prefix MATCH suffix", "match");

    expect(parts.map((p) => p.text)).toEqual(["prefix ", "MATCH", " suffix"]);
  });
});

describe("formatInboxDate", () => {
  it("formats a timestamp in local time", () => {
    const iso = new Date(2024, 0, 2, 3, 4, 5).toISOString();

    expect(formatInboxDate(iso)).toBe("2024-01-02 03:04:05");
  });

  it("returns an empty string for a missing value", () => {
    expect(formatInboxDate(null)).toBe("");
    expect(formatInboxDate("")).toBe("");
  });

  it("returns unparsable input unchanged instead of NaN", () => {
    expect(formatInboxDate("not a date")).toBe("not a date");
  });
});
