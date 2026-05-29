"""URL-based paper ID extraction and metadata lookup.

Provides two complementary strategies for extracting academic paper
identifiers from URLs:

1. **Known URL patterns** -- defined in ``url_patterns.json`` (or a custom
   JSON file).  Rules match URL structure with a regex and extract the ID
   from a capture group (e.g. ``arxiv.org/abs/1234.56789`` → arXiv ID).

2. **HTML page scraping** -- for unrecognised URL formats, the page is
   fetched and its HTML is parsed for ``<meta>`` tags, Open Graph
   properties, and free-text DOI / arXiv patterns.  When multiple IDs are
   found they are returned as a list so the caller can present choices.

Usage
-----
    from paper_vault.url_utils import extract_id_from_url, fetch_page_ids

    # Direct extraction
    result = extract_id_from_url("https://arxiv.org/abs/2510.04950")
    # -> ("arxiv", "2510.04950")

    # Full lookup (extract + API call)
    entry = lookup_from_url("https://doi.org/10.1016/s0140-6736(26)00519-2")
    # -> BibEntry

    # Scrape unrecognised URL for multiple IDs
    ids = fetch_page_ids("https://example.com/some-paper")
    # -> [{"id_type": "doi", "clean_id": "10.xxxx/...", "source": "meta_tag"}, ...]
"""

from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .bibtex import BibEntry
from .lookup import lookup_id

logger = logging.getLogger(__name__)

# ── Default pattern file path ─────────────────────────────────────

_PATTERNS_FILE = Path(__file__).resolve().parent / "url_patterns.json"

# ── HTML meta-tag / text patterns ─────────────────────────────────

META_DOI_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:citation_doi|DC\.Identifier|bepress_citation_doi"
    r"|og:doi|article:doi)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(10\.[^\s"\'<>]+)\s*["\']',
    re.IGNORECASE,
)

META_ARXIV_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?name\s*=\s*["\']citation_arxiv_id["\'][^>]*?'
    r'content\s*=\s*["\']\s*(\d{4}\.\d{4,5}(?:v\d+)?)\s*["\']',
    re.IGNORECASE,
)

META_PMID_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?name\s*=\s*["\']citation_pmid["\'][^>]*?'
    r'content\s*=\s*["\']\s*(\d{6,})\s*["\']',
    re.IGNORECASE,
)

META_PMCID_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?name\s*=\s*["\']citation_pmcid["\'][^>]*?'
    r'content\s*=\s*["\']\s*(PMC\d+)\s*["\']',
    re.IGNORECASE,
)

# Free-text DOI pattern (looser than the strict detect, used for text mining)
TEXT_DOI_PATTERN = re.compile(r"\b(10\.\d{4,}/[^\s\"'<>()]+)")

TEXT_ARXIV_PATTERN = re.compile(r"\b(\d{4}\.\d{4,5}(?:v\d+)?)\b")

TEXT_PMCID_PATTERN = re.compile(r"\b(PMC\d+)\b", re.IGNORECASE)

USER_AGENT = "PaperVault/0.1.0 (mailto:paper-vault@example.com)"


# ── Pattern loading ───────────────────────────────────────────────


def load_patterns(patterns_path: str | Path | None = None) -> list[dict[str, Any]]:
    """Load URL-to-ID extraction rules from a JSON file.

    Parameters
    ----------
    patterns_path:
        Path to a JSON file containing a list of pattern objects.
        If ``None``, the bundled ``url_patterns.json`` is used.

    Returns
    -------
    list[dict]
        Each dict has keys ``name``, ``url_pattern``, ``id_type``, ``id_group``,
        and optionally ``extract_func`` and ``description``.
    """
    path = Path(patterns_path) if patterns_path else _PATTERNS_FILE
    if not path.exists():
        raise FileNotFoundError(f"URL patterns file not found: {path}")

    with open(path, encoding="utf-8") as f:
        patterns = json.load(f)

    # Validate and pre-compile regexes
    validated: list[dict[str, Any]] = []
    for entry in patterns:
        name = entry.get("name", "<unnamed>")
        raw = entry.get("url_pattern")
        if not raw:
            logger.warning("Pattern %r has no url_pattern, skipping", name)
            continue
        try:
            compiled = re.compile(raw)
        except re.error as exc:
            logger.warning("Pattern %r has invalid regex: %s", name, exc)
            continue
        validated.append(
            {
                "name": name,
                "regex": compiled,
                "id_type": entry["id_type"],
                "id_group": entry.get("id_group", 1),
                "extract_func": entry.get("extract_func"),
                "description": entry.get("description", ""),
            }
        )

    return validated


# ── URL matching ──────────────────────────────────────────────────


def match_url(
    url: str,
    patterns: list[dict[str, Any]] | None = None,
) -> tuple[str, str] | None:
    """Match a URL against known patterns and extract a paper ID.

    Parameters
    ----------
    url:
        The URL to examine.
    patterns:
        A list of compiled pattern dicts (from :func:`load_patterns`).
        If ``None``, the default bundled patterns are loaded automatically.

    Returns
    -------
    (id_type, clean_id) or ``None`` if no pattern matched.

    Examples
    --------
    >>> match_url("https://arxiv.org/abs/2510.04950")
    ("arxiv", "2510.04950")
    >>> match_url("https://doi.org/10.1016/s0140-6736(26)00519-2")
    ("doi", "10.1016/s0140-6736(26)00519-2")
    """
    if patterns is None:
        patterns = load_patterns()

    url = url.strip()
    for pat in patterns:
        m = pat["regex"].match(url)
        if not m:
            continue

        id_group = pat["id_group"]
        extract_func = pat.get("extract_func")

        if extract_func:
            # Pattern requires special extraction (e.g. fetch page meta tags).
            # Return None here so the caller falls through to fetch_page_ids().
            return None

        if id_group > 0 and id_group <= m.lastindex:
            clean_id = m.group(id_group).strip()
            if clean_id:
                return (pat["id_type"], clean_id)

    return None


# ── High-level lookup ─────────────────────────────────────────────


def extract_id_from_url(
    url: str,
    patterns: list[dict[str, Any]] | None = None,
) -> tuple[str, str] | None:
    """Extract a paper ID from a URL via known patterns only (no network).

    This is a convenience wrapper around :func:`match_url`.
    """
    return match_url(url, patterns)


def lookup_from_url(
    url: str,
    patterns: list[dict[str, Any]] | None = None,
) -> BibEntry:
    """Extract a paper ID from *url* and look up its full metadata.

    This combines :func:`extract_id_from_url` with ``lookup.lookup_id()``.

    Raises
    ------
    ValueError
        If the URL does not match any known pattern, or if the metadata
        lookup fails.
    """
    result = extract_id_from_url(url, patterns)
    if result is None:
        raise ValueError(
            f"URL does not match any known paper ID pattern: {url}\n"
            "Try fetch_page_ids() to scrape the page for embedded IDs."
        )
    id_type, clean_id = result
    return lookup_id(clean_id)


# ── HTML page scraping (fallback) ─────────────────────────────────


def extract_ids_from_html(html: str, source_url: str = "") -> list[dict[str, str]]:
    """Parse HTML content and extract academic paper IDs.

    Scans for IDs in the following order (earlier = more reliable):

    1. ``<meta>`` tags for ``citation_doi``, ``citation_arxiv_id``,
       ``citation_pmid``, ``citation_pmcid``, ``DC.Identifier``,
       ``og:doi``, ``article:doi``.
    2. Free-text DOI pattern (``10.xxxx/...``).
    3. Free-text arXiv ID pattern (``YYYY.NNNNN``).
    4. Free-text PMCID pattern (``PMC123456``).

    PubMed IDs are **not** scanned from free text to avoid false positives
    (any 6+ digit number can be a PMID).

    Parameters
    ----------
    html:
        The raw HTML content of the page.
    source_url:
        Optional URL of the page, included in result entries for context.

    Returns
    -------
    list[dict]
        Each entry has keys ``id_type``, ``clean_id``, and ``source``.

        * ``source`` indicates where the ID was found: ``meta_tag``,
          ``free_text``, or the specific meta tag attribute name.
    """
    found: list[dict[str, str]] = []
    seen: set[str] = set()

    # 1. Meta tag extraction
    for pattern, id_type, source_label in [
        (META_DOI_PATTERN, "doi", "meta_tag"),
        (META_ARXIV_PATTERN, "arxiv", "meta_tag"),
        (META_PMID_PATTERN, "pmid", "meta_tag"),
        (META_PMCID_PATTERN, "pmcid", "meta_tag"),
    ]:
        for m in pattern.finditer(html):
            clean_id = m.group(1).strip()
            if clean_id and clean_id not in seen:
                seen.add(clean_id)
                found.append(
                    {
                        "id_type": id_type,
                        "clean_id": clean_id,
                        "source": source_label,
                    }
                )

    # 2. Free-text DOI (skip if a DOI was already found via meta tag)
    already_has_doi = any(f["id_type"] == "doi" for f in found)
    if not already_has_doi:
        for m in TEXT_DOI_PATTERN.finditer(html):
            clean_id = _clean_doi(m.group(1))
            if clean_id and clean_id not in seen:
                seen.add(clean_id)
                found.append(
                    {
                        "id_type": "doi",
                        "clean_id": clean_id,
                        "source": "free_text",
                    }
                )

    # 3. Free-text arXiv
    already_has_arxiv = any(f["id_type"] == "arxiv" for f in found)
    if not already_has_arxiv:
        for m in TEXT_ARXIV_PATTERN.finditer(html):
            clean_id = m.group(1).strip()
            # Avoid matching DOI suffixes like "10.1234/1234.56789"
            context_before = html[max(0, m.start() - 20) : m.start()]
            if "10." in context_before:
                continue
            if clean_id and clean_id not in seen:
                seen.add(clean_id)
                found.append(
                    {
                        "id_type": "arxiv",
                        "clean_id": clean_id,
                        "source": "free_text",
                    }
                )

    # 4. Free-text PMCID
    already_has_pmcid = any(f["id_type"] == "pmcid" for f in found)
    if not already_has_pmcid:
        for m in TEXT_PMCID_PATTERN.finditer(html):
            clean_id = m.group(1).strip().upper()
            if clean_id and clean_id not in seen:
                seen.add(clean_id)
                found.append(
                    {
                        "id_type": "pmcid",
                        "clean_id": clean_id,
                        "source": "free_text",
                    }
                )

    return found


def _clean_doi(raw: str) -> str:
    """Strip trailing punctuation from a DOI string."""
    raw = raw.strip().rstrip(".,;:)!?")
    # Truncate at common HTML leftovers
    for marker in ('"', "'", "<", ">", "&"):
        idx = raw.find(marker)
        if idx > 0:
            raw = raw[:idx]
    return raw.strip()


def fetch_page_ids(url: str, timeout: int = 30) -> list[dict[str, str]]:
    """Fetch a URL and extract paper IDs from its HTML content.

    This is the fallback strategy for URLs that do not match any known
    pattern in the rules file.

    Parameters
    ----------
    url:
        The URL to fetch.
    timeout:
        Request timeout in seconds.

    Returns
    -------
    list[dict]
        Each entry has keys ``id_type``, ``clean_id``, and ``source``.
        The list is empty if the page could not be fetched or no IDs
        were found.

    Examples
    --------
    >>> ids = fetch_page_ids("https://www.nature.com/articles/s41586-024-07123-4")
    >>> ids[0]["id_type"]
    'doi'
    """
    try:
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            # Try UTF-8 first, fall back to latin-1
            try:
                html = raw.decode("utf-8")
            except UnicodeDecodeError:
                html = raw.decode("latin-1")
    except Exception as exc:
        logger.warning("Failed to fetch %s: %s", url, exc)
        return []

    return extract_ids_from_html(html, source_url=url)


def extract_id_from_url_or_fetch(url: str, timeout: int = 30) -> tuple[str, str] | None:
    """Extract a paper ID from *url*, falling back to HTML scraping.

    Attempts URL pattern matching first (no network).  If no pattern
    matches, fetches the page and extracts IDs from HTML ``<meta>``
    tags / free text.

    When multiple IDs are found via scraping, the best candidate is
    auto-selected (DOI first, then the first found).

    Returns
    -------
    (id_type, clean_id) or ``None`` if nothing could be extracted.

    Examples
    --------
    >>> extract_id_from_url_or_fetch(
    ...     "https://www.thelancet.com/journals/lancet/article/.../abstract"
    ... )
    ("doi", "10.1016/s0140-6736(26)00519-2")
    """
    # 1. Try URL patterns (no network)
    result = match_url(url)
    if result:
        return result

    # 2. Fall back to HTML scraping
    ids = fetch_page_ids(url, timeout=timeout)
    if not ids:
        return None

    # Auto-pick DOI if present (most reliable identifier)
    for entry in ids:
        if entry["id_type"] == "doi":
            return ("doi", entry["clean_id"])

    # Otherwise return the first found
    return (ids[0]["id_type"], ids[0]["clean_id"])
