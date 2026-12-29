from __future__ import annotations

import logging
import re
import urllib.error
import urllib.request
from typing import Any
from xml.etree import ElementTree

from paper_vault.abstract_sources import fetch_abstract
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.constants import USER_AGENT
from paper_vault.http_client import fetch_json, fetch_xml
from paper_vault.repository import build_key

logger = logging.getLogger(__name__)

# ── ID pattern detection ──────────────────────────────────────────

DOI_PATTERN = re.compile(r"^(10\.\d{4,}/.+)$")

# arXiv DOI prefix — CrossRef does not index 10.48550/ DOIs
# (see https://www.crossref.org/blog/arxiv-now-generates-dois/)
# Detect these early so they are routed to the arXiv API instead.
ARXIV_DOI_PATTERN = re.compile(
    r"^10\.48550/arXiv\.(.+)$",
    re.IGNORECASE,
)

# arXiv ID patterns (see https://info.arxiv.org/help/api/user-manual.html)
# New-style: YYYY.NNNNN (e.g. 2105.12345)
# Old-style: archive/YYMMNNN (e.g. physics/0004057, astro-ph/9901001)
ARXIV_PATTERN = re.compile(
    r"^(?:arXiv:)?(?:(\d{4}\.\d{4,5})|([a-z-]+/\d{7}))(?:v\d+)?$",
    re.IGNORECASE,
)
PMID_PATTERN = re.compile(r"^(\d+)$")
PMCID_PATTERN = re.compile(r"^PMC(\d+)$", re.IGNORECASE)


def detect_id_type(raw: str) -> tuple[str, str] | None:
    """Detect the ID type and return (type, clean_id) or None.

    Types: ``doi``, ``arxiv``, ``pmid``, ``pmcid``.
    """
    s = raw.strip()

    # Check arXiv DOI (10.48550/arXiv.XXXXX) before generic DOI,
    # because CrossRef does not index 10.48550/ DOIs.
    m = ARXIV_DOI_PATTERN.match(s)
    if m:
        return ("arxiv", m.group(1))

    m = DOI_PATTERN.match(s)
    if m:
        return ("doi", m.group(1))

    m = ARXIV_PATTERN.match(s)
    if m:
        return ("arxiv", m.group(1) or m.group(2))

    m = PMCID_PATTERN.match(s)
    if m:
        return ("pmcid", f"PMC{m.group(1)}")

    m = PMID_PATTERN.match(s)
    if m and len(m.group(1)) >= 6:
        return ("pmid", m.group(1))

    return None


# ── CrossRef (DOI) ────────────────────────────────────────────────

CROSSREF_API = "https://api.crossref.org/works/{doi}"


def _crossref_message_to_entry(message: dict[str, Any]) -> BibEntry:
    """Convert a CrossRef message dict to a BibEntry."""
    key = _generate_key(message)
    entry_type = _map_crossref_type(message.get("type", ""))
    fields: dict[str, str] = {}

    titles = message.get("title", [])
    if titles:
        fields["title"] = _clean_text(titles[0])

    authors = message.get("author", [])
    author_parts: list[str] = []
    for author in authors:
        given = author.get("given", "")
        family = author.get("family", "")
        if family:
            author_parts.append(f"{family}, {given}" if given else family)
    if author_parts:
        fields["author"] = " and ".join(author_parts)

    date_parts = (
        message.get("published-print", {}).get("date-parts")
        or message.get("published-online", {}).get("date-parts")
        or message.get("issued", {}).get("date-parts")
        or message.get("created", {}).get("date-parts")
        or []
    )
    if date_parts and date_parts[0]:
        fields["year"] = str(date_parts[0][0])

    containers = message.get("container-title", [])
    if containers:
        fields["journal"] = containers[0]

    doi = message.get("DOI", "")
    if doi:
        fields["doi"] = doi
    url = message.get("URL", "")
    if url:
        fields["url"] = url
    if message.get("volume"):
        fields["volume"] = str(message["volume"])
    if message.get("issue"):
        fields["number"] = str(message["issue"])
    if message.get("page"):
        fields["pages"] = str(message["page"])
    if message.get("publisher"):
        fields["publisher"] = str(message["publisher"])
    abstract = message.get("abstract", "")
    if abstract:
        fields["abstract"] = _clean_text(abstract)

    raw = build_entry_text(entry_type, key, fields)
    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


def _generate_key(message: dict[str, Any]) -> str:
    """Build a key per the frozen conventions (surname_year_titlewords)."""
    authors = message.get("author", [])
    year = ""

    date_parts = (
        message.get("published-print", {}).get("date-parts")
        or message.get("published-online", {}).get("date-parts")
        or message.get("issued", {}).get("date-parts")
        or []
    )
    if date_parts and date_parts[0]:
        year = str(date_parts[0][0])

    surname = authors[0].get("family", "") if authors else ""
    titles = message.get("title", [])
    title = titles[0] if titles else ""
    return build_key(surname, year, title)


def _map_crossref_type(cr_type: str) -> str:
    mapping: dict[str, str] = {
        "journal-article": "article",
        "book-chapter": "incollection",
        "book": "book",
        "proceedings-article": "inproceedings",
        "proceedings": "proceedings",
        "report": "techreport",
        "thesis": "phdthesis",
        "dissertation": "phdthesis",
        "posted-content": "article",
        "reference-book": "book",
        "monograph": "book",
    }
    return mapping.get(cr_type, "article")


def _clean_text(text: str) -> str:
    """Remove HTML tags from abstract text."""
    text = re.sub(r"<[^>]+>", "", text)
    text = text.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    return text.strip()


def lookup_doi(doi: str) -> BibEntry:
    """Look up a DOI via CrossRef and return a BibEntry.

    If the DOI has a version suffix (e.g. ``v1``, ``v2``) and the
    lookup fails, automatically retry without the version suffix.
    This handles cases where CrossRef indexes the base DOI but not
    the versioned one.
    """
    last_error: Exception | None = None
    for attempt_doi in _doi_without_version(doi):
        try:
            url = CROSSREF_API.format(doi=urllib.request.quote(attempt_doi, safe=""))
            data = fetch_json(url)
            message = data.get("message", {})
            return _crossref_message_to_entry(message)
        except urllib.error.HTTPError as exc:
            last_error = exc
            continue
    raise last_error  # type: ignore[misc]


def _doi_without_version(doi: str) -> list[str]:
    """Return a list of DOI variants without version suffix.

    ``10.64898/2026.05.30.728980v2`` → ``["10.64898/2026.05.30.728980v2",
    "10.64898/2026.05.30.728980"]``
    """
    m = re.match(r"^(10\.\d{4,}/.+?)(v\d+)$", doi)
    if m:
        return [doi, m.group(1)]
    return [doi]


# ── arXiv ─────────────────────────────────────────────────────────

ARXIV_API = "https://export.arxiv.org/api/query?id_list={id}"


def _arxiv_type_to_bib(arxiv_type: str) -> str:
    mapping = {
        "article": "article",
        "book": "book",
        "report": "techreport",
        "thesis": "phdthesis",
    }
    return mapping.get(arxiv_type.lower(), "article")


def _arxiv_lookup_via_abs_page(arxiv_id: str) -> BibEntry:
    """Scrape the arXiv abstract page HTML for metadata.

    Used as a fallback when the OAI-PMH API is unavailable.  Fetches
    ``https://arxiv.org/abs/{arxiv_id}`` and extracts metadata from
    ``<meta name="citation_*">`` tags.
    """
    url = f"https://arxiv.org/abs/{arxiv_id}"
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        html = resp.read().decode("utf-8", errors="replace")

    def _meta(name: str) -> str:
        m = re.search(
            rf'<\s*meta\s+[^>]*?name\s*=\s*["\']{re.escape(name)}["\'][^>]*?'
            rf'content\s*=\s*["\']\s*(.+?)\s*["\']',
            html,
            re.IGNORECASE | re.DOTALL,
        )
        return m.group(1).strip() if m else ""

    def _all_meta(name: str) -> list[str]:
        return [
            m.group(1).strip()
            for m in re.finditer(
                rf'<\s*meta\s+[^>]*?name\s*=\s*["\']{re.escape(name)}["\'][^>]*?'
                rf'content\s*=\s*["\']\s*(.+?)\s*["\']',
                html,
                re.IGNORECASE | re.DOTALL,
            )
        ]

    title = _meta("citation_title")
    title = re.sub(r"\s+", " ", title)

    raw_authors = _all_meta("citation_author")
    author_parts: list[str] = [a for a in raw_authors if a]
    author_str = " and ".join(author_parts)

    raw_date = _meta("citation_date")
    year = raw_date[:4] if raw_date else ""

    abstract = _meta("citation_abstract")
    abstract = re.sub(r"\s+", " ", abstract)
    abstract = abstract.replace("&#39;", "'").replace("&quot;", '"')

    fields: dict[str, str] = {}
    if title:
        fields["title"] = title
    if author_str:
        fields["author"] = author_str
    if year:
        fields["year"] = year
    if abstract:
        fields["abstract"] = abstract
    fields["eprint"] = arxiv_id
    fields["archiveprefix"] = "arXiv"
    fields["url"] = f"https://arxiv.org/abs/{arxiv_id}"

    key = _arxiv_generate_key(author_parts, year, fields.get("title", ""))
    raw = build_entry_text("article", key, fields)
    return BibEntry(entry_type="article", key=key, fields=fields, raw=raw)


def lookup_arxiv(arxiv_id: str) -> BibEntry:
    """Look up an arXiv ID and return a BibEntry.

    Tries the arXiv OAI-PMH API first.  If that fails (network error,
    rate limit, server error) falls back to scraping the HTML abstract
    page at ``https://arxiv.org/abs/{arxiv_id}``.
    """
    try:
        url = ARXIV_API.format(id=arxiv_id)
        xml_text = fetch_xml(url)
    except Exception:
        logger.info("arXiv API unavailable for %s, falling back to HTML scraping", arxiv_id)
        return _arxiv_lookup_via_abs_page(arxiv_id)

    root = ElementTree.fromstring(xml_text)
    ns = {
        "atom": "http://www.w3.org/2005/Atom",
        "arxiv": "http://arxiv.org/schemas/atom",
    }

    entry_el = root.find("atom:entry", ns)
    if entry_el is None:
        raise ValueError(f"arXiv entry not found: {arxiv_id}")

    title_el = entry_el.find("atom:title", ns)
    title = "".join(title_el.itertext()).strip() if title_el is not None else ""
    title = re.sub(r"\s+", " ", title)

    # Authors
    author_parts: list[str] = []
    for author_el in entry_el.findall("atom:author", ns):
        name_el = author_el.find("atom:name", ns)
        if name_el is not None:
            name = name_el.text or ""
            # arXiv gives "First Last" — convert to "Last, First"
            parts = name.strip().rsplit(" ", 1)
            if len(parts) == 2:
                author_parts.append(f"{parts[1]}, {parts[0]}")
            else:
                author_parts.append(name)
    author_str = " and ".join(author_parts)

    # Year from published date
    published_el = entry_el.find("atom:published", ns)
    year = ""
    if published_el is not None and published_el.text:
        year = published_el.text[:4]

    # Journal reference (if published)
    journal_ref_el = entry_el.find("arxiv:journal_ref", ns)
    journal = (
        journal_ref_el.text.strip() if journal_ref_el is not None and journal_ref_el.text else ""
    )

    # DOI (if the arXiv paper has been published)
    doi = ""
    for link_el in entry_el.findall("atom:link", ns):
        if link_el.get("title") == "doi":
            doi = link_el.get("href", "").replace("https://doi.org/", "")
            break

    # Abstract
    summary_el = entry_el.find("atom:summary", ns)
    abstract = "".join(summary_el.itertext()).strip() if summary_el is not None else ""
    abstract = re.sub(r"\s+", " ", abstract)

    # Entry type
    entry_type = "article"

    fields: dict[str, str] = {}
    if title:
        fields["title"] = title
    if author_str:
        fields["author"] = author_str
    if year:
        fields["year"] = year
    if journal:
        fields["journal"] = journal
    if doi:
        fields["doi"] = doi
    if abstract:
        fields["abstract"] = abstract
    fields["eprint"] = arxiv_id
    fields["archiveprefix"] = "arXiv"
    fields["url"] = f"https://arxiv.org/abs/{arxiv_id}"

    key = _arxiv_generate_key(author_parts, year, fields.get("title", ""))
    raw = build_entry_text(entry_type, key, fields)
    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


def _arxiv_generate_key(author_parts: list[str], year: str, title: str) -> str:
    surname = author_parts[0].split(",")[0].strip() if author_parts else ""
    return build_key(surname, year, title)


# ── NCBI E-utilities (PMID / PMCID) ───────────────────────────────

NCBI_SUMMARY = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi"


def _ncbi_fetch_summary(db: str, id_: str) -> dict[str, Any]:
    url = f"{NCBI_SUMMARY}?db={db}&id={id_}&retmode=json"
    data = fetch_json(url)
    result = data.get("result", {})
    if result.get("error"):
        return {}
    items = result.get(id_, result.get("uids", []))
    if isinstance(items, dict):
        # NCBI reports unknown/invalid IDs as HTTP 200 with an error object.
        if items.get("error"):
            return {}
        return items
    return {}


def _summary_authors(summary: dict[str, Any]) -> list[str]:
    """Convert NCBI ``author.name`` values ("Given Family") to BibTeX order."""
    parts: list[str] = []
    for author in summary.get("authors", []):
        name = (author.get("name") or "").strip()
        if not name:
            continue
        given, _, family = name.rpartition(" ")
        parts.append(f"{family}, {given}" if family and given else name)
    return parts


def _summary_to_entry(
    summary: dict[str, Any], *, pmid: str = "", pmcid: str = ""
) -> BibEntry:
    """Build a BibEntry from an NCBI esummary record (CrossRef fallback)."""
    fields: dict[str, str] = {}
    title = summary.get("title", "")
    if title:
        fields["title"] = title
    author_parts = _summary_authors(summary)
    if author_parts:
        fields["author"] = " and ".join(author_parts)
    pubdate = summary.get("pubdate", "")
    if pubdate:
        fields["year"] = pubdate[:4]
    source = summary.get("source", "")
    if source:
        fields["journal"] = source
    for source_key, field_name in (
        ("volume", "volume"),
        ("issue", "number"),
        ("pages", "pages"),
        ("doi", "doi"),
    ):
        value = summary.get(source_key, "")
        if value:
            fields[field_name] = str(value)
    if pmid:
        fields["pmid"] = pmid
    if pmcid:
        fields["pmcid"] = pmcid

    key = _arxiv_generate_key(author_parts, fields.get("year", ""), fields.get("title", ""))
    raw = build_entry_text("article", key, fields)
    return BibEntry(entry_type="article", key=key, fields=fields, raw=raw)


def lookup_pmid(pmid: str) -> BibEntry:
    """Look up a PMID, resolve to DOI via NCBI, then fetch from CrossRef."""
    summary = _ncbi_fetch_summary("pubmed", pmid)
    doi = (summary.get("elocationid") or "").replace("doi: ", "").strip()
    if not doi:
        # Try articleids
        for item in summary.get("articleids", []):
            if item.get("idtype") == "doi":
                doi = item.get("value", "")
                break
    if doi:
        try:
            entry = lookup_doi(doi)
            # Keep the identifier the user queried: CrossRef does not return it,
            # and the downloader/citation graph need it later.
            entry.fields.setdefault("pmid", pmid)
            return entry
        except urllib.error.HTTPError:
            logger.warning(
                "CrossRef lookup failed for DOI %s from PMID %s, falling back to NCBI summary",
                doi,
                pmid,
            )

    # An empty summary (unknown/invalid PMID) must not become a titleless
    # library record.
    if not summary or not summary.get("title"):
        raise ValueError(f"No PubMed record found for PMID {pmid}")

    # Fallback: build entry from NCBI summary directly
    return _summary_to_entry(summary, pmid=pmid)


def lookup_pmcid(pmcid: str) -> BibEntry:
    """Look up a PMCID (PMC123456), resolve to DOI, then fetch from CrossRef."""
    clean = pmcid.replace("PMC", "")
    summary = _ncbi_fetch_summary("pmc", clean)
    doi = ""
    for item in summary.get("articleids", []):
        if item.get("idtype") == "doi":
            doi = item.get("value", "")
            break
    if doi:
        try:
            entry = lookup_doi(doi)
            entry.fields.setdefault("pmcid", pmcid)
            return entry
        except urllib.error.HTTPError:
            logger.warning(
                "CrossRef lookup failed for DOI %s from PMCID %s, falling back to NCBI summary",
                doi,
                pmcid,
            )
    # Fallback using PMID
    pmid = ""
    for item in summary.get("articleids", []):
        if item.get("idtype") == "pubmed":
            pmid = item.get("value", "")
            break
    if pmid:
        return lookup_pmid(pmid)

    if not summary or not summary.get("title"):
        raise ValueError(f"No PMC record found for PMCID {pmcid}")

    return _summary_to_entry(summary, pmcid=pmcid)


def _backfill_abstract(entry: BibEntry) -> BibEntry:
    """Fill a missing abstract from the free abstract sources.

    Crossref (for Elsevier journals) and the PubMed summary carry no
    abstract, so the entry built from them has no ``abstract`` field.  The
    BibTeX text is rebuilt when an abstract is found because ``raw`` is what
    gets written to ``meta.bib``.
    """
    if entry.fields.get("abstract"):
        return entry
    doi = entry.fields.get("doi", "")
    pmid = entry.fields.get("pmid", "")
    if not doi and not pmid:
        return entry
    abstract = fetch_abstract(doi=doi, pmid=pmid)
    if abstract:
        entry.fields["abstract"] = abstract
        entry.raw = build_entry_text(entry.entry_type, entry.key, entry.fields)
    return entry


# ── Public API ────────────────────────────────────────────────────


def lookup_id(raw: str) -> BibEntry:
    """Detect the ID type, fetch metadata, and return a BibEntry.

    A missing abstract is backfilled from Europe PMC or PubMed before the
    entry is returned (see :mod:`paper_vault.abstract_sources`).  Raises
    ``ValueError`` if the ID is unrecognised or the lookup fails.
    """
    detected = detect_id_type(raw)
    if detected is None:
        raise ValueError("Unrecognised ID format. Supported: DOI, arXiv ID, PMID, PMCID.")

    id_type, clean_id = detected

    if id_type == "arxiv":
        return lookup_arxiv(clean_id)
    elif id_type == "doi":
        entry = lookup_doi(clean_id)
    elif id_type == "pmid":
        entry = lookup_pmid(clean_id)
    elif id_type == "pmcid":
        entry = lookup_pmcid(clean_id)
    else:
        raise ValueError(f"Unsupported ID type: {id_type}")
    return _backfill_abstract(entry)
