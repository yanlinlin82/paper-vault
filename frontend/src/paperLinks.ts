/**
 * Identifier → external page URLs.
 *
 * Papers carry up to four identifiers (DOI, PMID, PMCID, arXiv ID); every
 * surface that links out (context menu, abstract card, inbox detail) builds
 * the same URLs, so keep the templates here.
 */

/** PMC IDs are stored either bare ("1234567") or prefixed ("PMC1234567"). */
export function normalizePmcid(pmc?: string | null): string | undefined {
  const raw = pmc?.trim();
  if (!raw) return undefined;
  return raw.toUpperCase().startsWith("PMC") ? raw : `PMC${raw}`;
}

/** The arXiv ID, only when `eprint` really is an arXiv preprint. */
export function normalizeArxivId(
  eprint?: string | null,
  archiveprefix?: string | null,
): string | undefined {
  const id = eprint?.trim();
  if (!id) return undefined;
  return archiveprefix?.trim().toLowerCase() === "arxiv" ? id : undefined;
}

export function doiUrl(doi: string): string {
  return `https://doi.org/${encodeURI(doi.trim())}`;
}

export function pubmedUrl(pmid: string): string {
  return `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(pmid.trim())}/`;
}

export function pmcUrl(pmcid: string): string {
  const id = normalizePmcid(pmcid) ?? pmcid.trim();
  // NCBI resolves the prefix case-insensitively, but the canonical form is PMC.
  const urlId = id.replace(/^pmc/i, "PMC");
  return `https://www.ncbi.nlm.nih.gov/pmc/articles/${encodeURIComponent(urlId)}/`;
}

export function arxivUrl(arxivId: string): string {
  return `https://arxiv.org/abs/${encodeURI(arxivId.trim())}`;
}

export interface PaperLink {
  /** Menu label / link title, e.g. "Open PubMed page". */
  label: string;
  url: string;
}

/**
 * Outbound pages available for one paper, in preference order. Only the
 * identifiers the paper actually has are returned.
 */
export function paperLinks(paper: {
  doi?: string | null;
  pmid?: string | null;
  pmc?: string | null;
  eprint?: string | null;
  archiveprefix?: string | null;
}): PaperLink[] {
  const links: PaperLink[] = [];
  const doi = paper.doi?.trim();
  if (doi) links.push({ label: "Open DOI webpage", url: doiUrl(doi) });
  const pmid = paper.pmid?.trim();
  if (pmid) links.push({ label: "Open PubMed page", url: pubmedUrl(pmid) });
  const pmcid = normalizePmcid(paper.pmc);
  if (pmcid) links.push({ label: "Open PMC full text", url: pmcUrl(pmcid) });
  const arxivId = normalizeArxivId(paper.eprint, paper.archiveprefix);
  if (arxivId) links.push({ label: "Open arXiv abstract", url: arxivUrl(arxivId) });
  return links;
}
