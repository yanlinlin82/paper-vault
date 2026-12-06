import { describe, it, expect } from "vitest";
import {
  arxivUrl,
  doiUrl,
  normalizeArxivId,
  normalizePmcid,
  paperLinks,
  pmcUrl,
  pubmedUrl,
} from "../paperLinks";

describe("paperLinks", () => {
  it("builds one URL per identifier", () => {
    expect(doiUrl("10.1234/AbC")).toBe("https://doi.org/10.1234/AbC");
    expect(pubmedUrl("12345678")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/12345678/",
    );
    expect(pmcUrl("PMC1234567")).toBe(
      "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1234567/",
    );
    expect(arxivUrl("2301.12345")).toBe("https://arxiv.org/abs/2301.12345");
  });

  it("trims identifiers before building URLs", () => {
    expect(doiUrl("  10.1234/abc ")).toBe("https://doi.org/10.1234/abc");
    expect(pubmedUrl(" 12345678 ")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/12345678/",
    );
  });

  it("normalizes bare and prefixed PMCIDs", () => {
    expect(normalizePmcid("1234567")).toBe("PMC1234567");
    expect(normalizePmcid("PMC1234567")).toBe("PMC1234567");
    expect(normalizePmcid("pmc1234567")).toBe("pmc1234567");
    expect(normalizePmcid("  ")).toBeUndefined();
    expect(normalizePmcid(undefined)).toBeUndefined();
    expect(pmcUrl("1234567")).toBe(
      "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1234567/",
    );
    expect(pmcUrl("pmc1234567")).toBe(
      "https://www.ncbi.nlm.nih.gov/pmc/articles/PMC1234567/",
    );
  });

  it("only treats eprint as arXiv when the archive prefix says so", () => {
    expect(normalizeArxivId("2301.12345", "arXiv")).toBe("2301.12345");
    expect(normalizeArxivId("2301.12345", "arxiv")).toBe("2301.12345");
    expect(normalizeArxivId("2301.12345", "bioRxiv")).toBeUndefined();
    expect(normalizeArxivId("", "arXiv")).toBeUndefined();
  });

  it("returns only the links the paper can reach, in preference order", () => {
    expect(paperLinks({})).toEqual([]);
    expect(paperLinks({ pmid: "12345678" })).toEqual([
      { label: "Open PubMed page", url: "https://pubmed.ncbi.nlm.nih.gov/12345678/" },
    ]);
    expect(
      paperLinks({
        doi: "10.1234/example",
        pmid: "12345678",
        pmc: "1234567",
        eprint: "2301.12345",
        archiveprefix: "arXiv",
      }).map((l) => l.label),
    ).toEqual([
      "Open DOI webpage",
      "Open PubMed page",
      "Open PMC full text",
      "Open arXiv abstract",
    ]);
  });
});
