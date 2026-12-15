import { describe, expect, it, vi } from "vitest";
import { mergeTabPaper, resolveOpenPaper } from "../openTabs";
import type { OpenTabInfo, Paper } from "../types";

function paper(key: string, overrides: Partial<Paper> = {}): Paper {
  return {
    key,
    entry_type: "article",
    raw_bib: "",
    files: [],
    labels: [],
    ...overrides,
  };
}

const placeholderFiles = [{ name: "(files)", size: 0 }];

describe("mergeTabPaper", () => {
  it("replaces cached placeholder files when all papers refresh", () => {
    const listFile = { name: "full.pdf", size: 1234 };
    const staleTab: OpenTabInfo = {
      key: "old-key",
      title: "Old Title",
      paper: paper("old-key", {
        title: "Old Title",
        files: placeholderFiles,
        abstract: "cached abstract",
      }),
    };
    const listPaper = paper("old-key", {
      title: "New Title",
      files: [listFile],
      year: "2024",
    });

    const replaced = mergeTabPaper(staleTab, listPaper);
    expect(replaced.title).toBe("New Title");
    expect(replaced.paper?.files).toEqual([listFile]);
    expect(replaced.paper?.abstract).toBe("cached abstract");
    expect(replaced.paper?.year).toBe("2024");

    const realFile = { name: "real.pdf", size: 88 };
    const realTab: OpenTabInfo = {
      key: "real-key",
      title: "Keep Title",
      paper: paper("real-key", { title: "Keep Title", files: [realFile] }),
    };
    const refreshedList = paper("real-key", {
      title: "",
      files: placeholderFiles,
    });

    const preserved = mergeTabPaper(realTab, refreshedList);
    expect(preserved.title).toBe("Keep Title");
    expect(preserved.paper?.files).toEqual([realFile]);
  });
});

describe("resolveOpenPaper", () => {
  it("fetches a paper missing from the cache when opening it", async () => {
    const cached = paper("cached");
    const fetched = paper("missing");
    const fetchPaperFn = vi.fn(async (key: string) =>
      key === "missing" ? fetched : null,
    );

    await expect(
      resolveOpenPaper("cached", cached, fetchPaperFn),
    ).resolves.toBe(cached);
    expect(fetchPaperFn).not.toHaveBeenCalled();

    await expect(
      resolveOpenPaper("missing", undefined, fetchPaperFn),
    ).resolves.toBe(fetched);
    expect(fetchPaperFn).toHaveBeenCalledWith("missing");
  });

  it("returns null when a missing paper is a 404 or the fetch fails", async () => {
    const notFound = vi.fn(async () => null);
    await expect(resolveOpenPaper("gone", undefined, notFound)).resolves.toBeNull();

    const failure = vi.fn(async () => {
      throw new Error("network down");
    });
    await expect(resolveOpenPaper("gone", undefined, failure)).resolves.toBeNull();
  });
});
