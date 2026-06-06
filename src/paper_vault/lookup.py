from __future__ import annotations

import json
import logging
import re
import time
import urllib.error
import urllib.request
from typing import Any
from xml.etree import ElementTree

from paper_vault.bibtex import BibEntry, build_entry_text

logger = logging.getLogger(__name__)

USER_AGENT = "PaperVault/0.1.0 (mailto:paper-vault@example.com)"

# ── ID pattern detection ──────────────────────────────────────────

DOI_PATTERN = re.compile(r"^(10\.\d{4,}/.+)$")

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


def _fetch_json(url: str) -> dict[str, Any]:
    return _fetch_with_retry(url, parser="json")


def _fetch_xml(url: str) -> str:
    return _fetch_with_retry(url, parser="xml")


_RETRY_DELAYS = [1, 2, 4, 8]  # seconds, for 429 responses


def _fetch_with_retry(
    url: str,
    parser: str = "json",
) -> dict[str, Any] | str:
    """Fetch *url* with automatic retry on 429 (rate limit).

    Uses exponential backoff (1s, 2s, 4s, 8s).  If the response includes a
    ``Retry-After`` header, that value is used instead (capped at 15s).
    """
    last_exc: Exception | None = None
    for attempt, delay in enumerate(_RETRY_DELAYS):
        if attempt > 0:
            time.sleep(delay)

        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read().decode("utf-8")
                if parser == "xml":
                    return data
                return json.loads(data)
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code == 429:
                # Use Retry-After header if present, but cap at 15s
                retry_after = exc.headers.get("Retry-After")
                if retry_after:
                    try:
                        wait = min(int(retry_after), 15)
                    except ValueError:
                        wait = delay
                else:
                    wait = delay
                logger.info(
                    "Rate limited (429) on %s, retrying in %ds (attempt %d/%d)",
                    url.split("?")[0],
                    wait,
                    attempt + 1,
                    len(_RETRY_DELAYS),
                )
                time.sleep(wait - delay)  # sleep additional time on top of base delay
                continue
            # Non-429 HTTP error: propagate immediately
            raise
        except (urllib.error.URLError, OSError) as exc:
            last_exc = exc
            logger.info(
                "Network error on %s, retrying in %ds (attempt %d/%d): %s",
                url.split("?")[0],
                delay,
                attempt + 1,
                len(_RETRY_DELAYS),
                exc,
            )
            continue

    # All retries exhausted
    raise urllib.error.HTTPError(
        url=url,
        code=429,
        msg="Rate limited after all retries"
        if isinstance(last_exc, urllib.error.HTTPError) and last_exc.code == 429
        else "Request failed",
        hdrs={},
        fp=None,  # type: ignore[arg-type]
    ) from last_exc


def _crossref_message_to_entry(message: dict[str, Any]) -> BibEntry:
    """Convert a CrossRef message dict to a BibEntry."""
    key = _generate_key(message)
    entry_type = _map_crossref_type(message.get("type", ""))
    fields: dict[str, str] = {}

    # Title
    titles = message.get("title", [])
    if titles:
        fields["title"] = _clean_text(titles[0])

    # Authors
    authors = message.get("author", [])
    author_parts: list[str] = []
    for author in authors:
        given = author.get("given", "")
        family = author.get("family", "")
        if family:
            author_parts.append(f"{family}, {given}" if given else family)
    if author_parts:
        fields["author"] = " and ".join(author_parts)

    # Year
    date_parts = (
        message.get("published-print", {}).get("date-parts")
        or message.get("published-online", {}).get("date-parts")
        or message.get("issued", {}).get("date-parts")
        or message.get("created", {}).get("date-parts")
        or []
    )
    if date_parts and date_parts[0]:
        fields["year"] = str(date_parts[0][0])

    # Journal / container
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

    last_name = ""
    if authors:
        last_name = authors[0].get("family", "").lower()
        last_name = re.sub(r"[^a-z]", "", last_name)

    if last_name and year:
        return f"{last_name}{year}"

    doi = message.get("DOI", "")
    suffix = doi.split("/")[-1] if "/" in doi else doi
    suffix = re.sub(r"[^a-zA-Z0-9]", "", suffix)[:20]
    return suffix or "unknown"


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
    """Look up a DOI via CrossRef and return a BibEntry."""
    url = CROSSREF_API.format(doi=urllib.request.quote(doi, safe=""))
    data = _fetch_json(url)
    message = data.get("message", {})
    return _crossref_message_to_entry(message)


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

    key = _arxiv_generate_key(author_parts, year, arxiv_id)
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
        xml_text = _fetch_xml(url)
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

    key = _arxiv_generate_key(author_parts, year, arxiv_id)
    raw = build_entry_text(entry_type, key, fields)
    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


def _arxiv_generate_key(author_parts: list[str], year: str, arxiv_id: str) -> str:
    if author_parts:
        first = author_parts[0].split(",")[0].strip().lower()
        first = re.sub(r"[^a-z]", "", first)
        if first and year:
            return f"{first}{year}"
    # Fallback: arxivYYYY
    clean = arxiv_id.replace(".", "").replace("/", "_")
    return f"arxiv{clean}"


# ── NCBI E-utilities (PMID / PMCID) ───────────────────────────────

NCBI_SUMMARY = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi"


def _ncbi_fetch_summary(db: str, id_: str) -> dict[str, Any]:
    url = f"{NCBI_SUMMARY}?db={db}&id={id_}&retmode=json"
    data = _fetch_json(url)
    result = data.get("result", {})
    items = result.get(id_, result.get("uids", []))
    if isinstance(items, dict):
        return items
    return {}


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
        return lookup_doi(doi)

    # Fallback: build entry from NCBI summary directly
    fields: dict[str, str] = {}
    title = summary.get("title", "")
    if title:
        fields["title"] = title
    authors = summary.get("authors", [])
    author_parts: list[str] = []
    for a in authors:
        name = a.get("name", "")
        if name:
            parts = name.strip().rsplit(" ", 1)
            if len(parts) == 2:
                author_parts.append(f"{parts[1]}, {parts[0]}")
            else:
                author_parts.append(name)
    if author_parts:
        fields["author"] = " and ".join(author_parts)
    pubdate = summary.get("pubdate", "")
    if pubdate:
        fields["year"] = pubdate[:4]
    source = summary.get("source", "")
    if source:
        fields["journal"] = source
    volume = summary.get("volume", "")
    if volume:
        fields["volume"] = str(volume)
    issue = summary.get("issue", "")
    if issue:
        fields["number"] = str(issue)
    pages = summary.get("pages", "")
    if pages:
        fields["pages"] = str(pages)
    doi_fallback = summary.get("doi", "")
    if doi_fallback:
        fields["doi"] = doi_fallback
    fields["pmid"] = pmid

    year = fields.get("year", "")
    key = _arxiv_generate_key(author_parts, year, pmid)
    entry_type = "article"
    raw = build_entry_text(entry_type, key, fields)
    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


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
        return lookup_doi(doi)
    # Fallback using PMID
    pmid = ""
    for item in summary.get("articleids", []):
        if item.get("idtype") == "pubmed":
            pmid = item.get("value", "")
            break
    if pmid:
        return lookup_pmid(pmid)

    fields: dict[str, str] = {}
    title = summary.get("title", "")
    if title:
        fields["title"] = title
    authors = summary.get("authors", [])
    author_parts: list[str] = []
    for a in authors:
        name = a.get("name", "")
        if name:
            parts = name.strip().rsplit(" ", 1)
            if len(parts) == 2:
                author_parts.append(f"{parts[1]}, {parts[0]}")
            else:
                author_parts.append(name)
    if author_parts:
        fields["author"] = " and ".join(author_parts)
    pubdate = summary.get("pubdate", "")
    if pubdate:
        fields["year"] = pubdate[:4]
    source = summary.get("source", "")
    if source:
        fields["journal"] = source
    fields["pmcid"] = pmcid

    year = fields.get("year", "")
    key = _arxiv_generate_key(author_parts, year, clean)
    entry_type = "article"
    raw = build_entry_text(entry_type, key, fields)
    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


# ── Public API ────────────────────────────────────────────────────


def lookup_id(raw: str) -> BibEntry:
    """Detect the ID type, fetch metadata, and return a BibEntry.

    Raises ``ValueError`` if the ID is unrecognised or the lookup fails.
    """
    detected = detect_id_type(raw)
    if detected is None:
        raise ValueError("Unrecognised ID format. Supported: DOI, arXiv ID, PMID, PMCID.")

    id_type, clean_id = detected

    if id_type == "doi":
        return lookup_doi(clean_id)
    elif id_type == "arxiv":
        return lookup_arxiv(clean_id)
    elif id_type == "pmid":
        return lookup_pmid(clean_id)
    elif id_type == "pmcid":
        return lookup_pmcid(clean_id)
    else:
        raise ValueError(f"Unsupported ID type: {id_type}")
