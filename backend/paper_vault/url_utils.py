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

import ipaddress
import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .bibtex import BibEntry
from .lookup import lookup_id

logger = logging.getLogger(__name__)

# Cap the amount of HTML downloaded for metadata extraction. Publisher pages
# are large but bounded; this keeps a hostile or broken URL from exhausting
# memory (and matches the downloader's size discipline).
MAX_HTML_BYTES = 5 * 1024 * 1024


def validate_fetch_url(url: str) -> str:
    """Reject URLs that must never be fetched server-side.

    Only ``http``/``https`` are accepted, and loopback or private IP literals
    (including the cloud metadata address 169.254.169.254) are refused.  This
    blocks the obvious SSRF and local-file vectors on the URL-lookup path.

    Hostnames are not resolved here: doing so would add a DNS dependency to
    every metadata lookup.  A redirect to a private address is therefore the
    remaining gap; callers should treat fetched content as untrusted.
    """
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise ValueError(f"Unsupported URL scheme: {parsed.scheme or '(none)'}")

    host = (parsed.hostname or "").strip()
    if not host:
        raise ValueError("URL has no host")
    if host.lower() == "localhost" or host.lower().endswith(".localhost"):
        raise ValueError("Refusing to fetch a loopback host")

    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return url

    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    ):
        raise ValueError(f"Refusing to fetch private address {host}")
    return url

# ── Default pattern file path ─────────────────────────────────────

_PATTERNS_FILE = Path(__file__).resolve().parent / "url_patterns.json"

# ── HTML meta-tag / text patterns ─────────────────────────────────

# Meta tag patterns for metadata extraction (used by fetch_page_metadata)
META_TITLE_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.title|citation_title|og:title|twitter:title)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_DESCRIPTION_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.description|citation_abstract|og:description|twitter:description|description)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_AUTHOR_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.creator|citation_author(?:\[?\d*\]?)?)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_DATE_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.date|citation_date|citation_publication_date|date)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_JOURNAL_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:citation_journal_title|dc\.source|prism\.publicationName)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_KEYWORDS_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:citation_keywords|dc\.subject|keywords)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_PUBLISHER_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.publisher|citation_publisher|prism\.copyright)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_LANGUAGE_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.language|citation_language)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_TYPE_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:dc\.type|citation_type|prism\.section)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_IMAGE_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:og:image|twitter:image)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

META_ROBOTS_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?name\s*=\s*["\']robots["\'][^>]*?content\s*=\s*["\']\s*(.+?)\s*["\']',
    re.IGNORECASE,
)

# JSON-LD script block pattern
JSONLD_PATTERN = re.compile(
    r'<script\s+[^>]*?type\s*=\s*["\']application/ld\+json["\'][^>]*?>'
    r"\s*(.*?)\s*</script>",
    re.IGNORECASE | re.DOTALL,
)

META_DOI_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?(?:name|property)\s*=\s*["\']'
    r"(?:citation_doi|DC\.Identifier|bepress_citation_doi"
    r"|og:doi|article:doi)"
    r'["\'][^>]*?content\s*=\s*["\']\s*(10\.[^\s"\'<>]+)\s*["\']',
    re.IGNORECASE,
)

META_ARXIV_PATTERN = re.compile(
    r'<\s*meta\s+[^>]*?name\s*=\s*["\']citation_arxiv_id["\'][^>]*?'
    r'content\s*=\s*["\']\s*((?:\d{4}\.\d{4,5}|[a-z-]+/\d{7})(?:v\d+)?)\s*["\']',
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

TEXT_ARXIV_PATTERN = re.compile(r"\b(?:(\d{4}\.\d{4,5}(?:v\d+)?)|([a-z-]+/\d{7}(?:v\d+)?))\b")

TEXT_PMCID_PATTERN = re.compile(r"\b(PMC\d+)\b", re.IGNORECASE)

USER_AGENT = "PaperVault/0.1.0 (mailto:paper-vault@example.com)"

# ── CAPTCHA / bot-detection patterns ─────────────────────────────

# HTTP status codes that typically indicate bot blocking
CAPTCHA_STATUS_CODES = {403, 503}

# HTML body patterns that suggest a CAPTCHA / challenge page
CAPTCHA_BODY_PATTERNS = [
    re.compile(r"captcha", re.IGNORECASE),
    re.compile(r"cf-challenge", re.IGNORECASE),
    re.compile(r"challenge-platform", re.IGNORECASE),
    re.compile(r"Just a moment", re.IGNORECASE),
    re.compile(r"checking your browser", re.IGNORECASE),
    re.compile(r"verifying you are human", re.IGNORECASE),
    re.compile(r"__cf_chl_f_tk", re.IGNORECASE),
    re.compile(r"attention.*required", re.IGNORECASE),
    re.compile(r"blocked.*(?:request|access)", re.IGNORECASE),
    re.compile(r"access.*denied", re.IGNORECASE),
]

CAPTCHA_TITLE_PATTERNS = [
    re.compile(r"Just a moment", re.IGNORECASE),
    re.compile(r"Please wait", re.IGNORECASE),
    re.compile(r"Attention Required", re.IGNORECASE),
    re.compile(r"Access Denied", re.IGNORECASE),
    re.compile(r"Bot Detection", re.IGNORECASE),
    # Cloudflare challenge / site-served pages that return the site
    # branding instead of the actual article content.
    re.compile(r"^(?:bioRxiv|medRxiv|Research Square)$", re.IGNORECASE),
]

# ── DOI → article URL helpers ────────────────────────────────────

# Known publisher URL patterns for resolving DOIs to article pages
_PUBLISHER_URL_PATTERNS: dict[str, str] = {
    "nature.com": "https://www.nature.com/articles/{suffix}",
}

# DOI prefixes for preprint servers → article page URL template.
# Some prefixes (e.g. 10.64898/) are used by both bioRxiv and medRxiv,
# so we list all candidate URLs for each prefix.
_DOI_PREFIX_URLS: dict[str, list[str]] = {
    "10.1101/": [
        "https://www.biorxiv.org/content/{doi}",
        "https://www.biorxiv.org/cgi/content/abstract/{suffix}",
    ],
    "10.64898/": [
        "https://www.biorxiv.org/content/{doi}",
        "https://www.biorxiv.org/cgi/content/abstract/{suffix}",
        "https://www.medrxiv.org/content/{doi}",
        "https://www.medrxiv.org/cgi/content/abstract/{suffix}",
    ],
}


def doi_to_article_url(doi: str) -> str | None:
    """Resolve a DOI to a publisher article page URL.

    Checks known publisher domain patterns first, then falls back to
    well-known DOI prefixes (bioRxiv, medRxiv, etc.).

    Returns the first matching URL, or ``None`` if no pattern matches.
    If multiple candidates exist (e.g. ``10.64898/`` used by both
    bioRxiv and medRxiv), only the first is returned.  Use
    :func:`doi_to_article_urls` to get all candidates.
    """
    urls = doi_to_article_urls(doi)
    return urls[0] if urls else None


def doi_to_article_urls(doi: str) -> list[str]:
    """Resolve a DOI to all possible publisher article page URLs.

    Returns a list of candidate URLs (e.g. bioRxiv + medRxiv for
    ``10.64898/`` DOIs), or an empty list if no pattern matches.
    """
    doi = doi.strip()
    for domain, template in _PUBLISHER_URL_PATTERNS.items():
        if domain in doi:
            suffix = doi.split("/", 1)[-1]
            return [template.format(suffix=urllib.request.quote(suffix, safe=""))]
    for prefix, templates in _DOI_PREFIX_URLS.items():
        if doi.startswith(prefix):
            suffix = doi.split("/", 1)[-1]
            return [t.format(doi=doi, suffix=suffix) for t in templates]
    return []


def _is_captcha_body(html: str) -> bool:
    """Check if the HTML body indicates a CAPTCHA / challenge page."""
    if any(p.search(html) for p in CAPTCHA_BODY_PATTERNS):
        return True
    m = re.search(r"<title>\s*(.+?)\s*</title>", html, re.IGNORECASE | re.DOTALL)
    if m:
        title = m.group(1).strip()
        if any(p.search(title) for p in CAPTCHA_TITLE_PATTERNS):
            return True
    return False


def _check_captcha(
    url: str,
    status_code: int = 200,
    html: str = "",
) -> bool:
    """Detect if a response indicates a CAPTCHA / browser challenge."""
    if status_code in CAPTCHA_STATUS_CODES:
        return True
    if html and _is_captcha_body(html):
        return True
    return False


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
                "doi_prefix": entry.get("doi_prefix", ""),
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
                doi_prefix = pat.get("doi_prefix", "")
                if doi_prefix:
                    clean_id = f"{doi_prefix}{clean_id}"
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
            clean_id = (m.group(1) or m.group(2)).strip()
            if not clean_id:
                continue
            # Avoid matching DOI suffixes like "10.1234/1234.56789" (new-style only)
            context_before = html[max(0, m.start() - 20) : m.start()]
            if "10." in context_before:
                continue
            if clean_id not in seen:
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


# ── Article metadata extraction (from HTML pages) ────────────────


@dataclass(slots=True)
class ArticleMetadata:
    """Rich metadata extracted from an article HTML page.

    Fields are optional (empty string / empty list) when not found.
    """

    title: str = ""
    description: str = ""
    authors: list[str] = field(default_factory=list)
    date_published: str = ""
    journal: str = ""
    doi: str = ""
    url: str = ""
    keywords: list[str] = field(default_factory=list)
    publisher: str = ""
    language: str = ""
    article_type: str = ""
    image: str = ""
    is_open_access: bool | None = None
    fetch_error: str = ""  # Set when fetching the page failed (e.g. HTTP 403)


def _parse_jsonld(html: str) -> list[dict[str, Any]]:
    """Parse all JSON-LD blocks from HTML and return as a list of dicts."""
    results: list[dict[str, Any]] = []
    for m in JSONLD_PATTERN.finditer(html):
        raw = m.group(1).strip()
        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            continue
        # Handle both single objects and arrays
        if isinstance(data, list):
            results.extend(data)
        else:
            results.append(data)
    return results


def _jsonld_find(
    data: list[dict[str, Any]],
    *type_names: str,
) -> dict[str, Any] | None:
    """Find the first JSON-LD block matching one of *type_names (e.g. "NewsArticle").

    When a matching block has a ``mainEntity`` key (Nature-style), the nested
    object is returned instead.  Falls back to any article-like type, then the
    first block.
    """

    def _unwrap(obj: dict[str, Any]) -> dict[str, Any]:
        """Unwrap mainEntity if present."""
        main = obj.get("mainEntity")
        if isinstance(main, dict):
            return main
        return obj

    # Exact match first
    for entry in data:
        entry_type = entry.get("@type", "")
        if isinstance(entry_type, str) and entry_type in type_names:
            return _unwrap(entry)
        if isinstance(entry_type, list):
            for t in entry_type:
                if t in type_names:
                    return _unwrap(entry)

    # Fallback: any type that looks like an article
    article_like = {"Article", "WebPage", "ScholarlyArticle", "SocialMediaPosting"}
    for entry in data:
        entry_type = entry.get("@type", "")
        if isinstance(entry_type, str) and entry_type in article_like:
            return _unwrap(entry)
        if isinstance(entry_type, list):
            for t in entry_type:
                if t in article_like:
                    return _unwrap(entry)

    # Last resort: first entry
    return _unwrap(data[0]) if data else None


def _jsonld_get_text(obj: dict[str, Any], *keys: str) -> str:
    """Get the first string value from obj following *keys in order."""
    for key in keys:
        val = obj.get(key)
        if isinstance(val, str):
            return val.strip()
        if isinstance(val, list) and val and isinstance(val[0], str):
            return val[0].strip()
        if isinstance(val, dict):
            nested = val.get("@value")
            if isinstance(nested, str):
                return nested.strip()
    return ""


def _jsonld_get_authors(obj: dict[str, Any]) -> list[str]:
    """Extract author names from a JSON-LD object."""
    authors: list[str] = []
    for author in obj.get("author", []):
        if isinstance(author, dict):
            name = author.get("name", "")
            if name:
                authors.append(str(name).strip())
    return authors


def _jsonld_get_keywords(obj: dict[str, Any]) -> list[str]:
    """Extract keywords from a JSON-LD object."""
    keywords: list[str] = []
    raw = obj.get("keywords", "")
    if isinstance(raw, str):
        keywords = [k.strip() for k in raw.split(",") if k.strip()]
    elif isinstance(raw, list):
        keywords = [str(k).strip() for k in raw if k]
    return keywords


def _jsonld_get_images(obj: dict[str, Any]) -> list[str]:
    """Extract image URLs from a JSON-LD object."""
    images: list[str] = []
    raw = obj.get("image", [])
    if isinstance(raw, str):
        images.append(raw.strip())
    elif isinstance(raw, list):
        for item in raw:
            if isinstance(item, str):
                images.append(item.strip())
            elif isinstance(item, dict):
                url = item.get("url", "")
                if url:
                    images.append(str(url).strip())
    return images


def extract_metadata_from_html(html: str, source_url: str = "") -> ArticleMetadata:
    """Parse HTML content and extract rich article metadata.

    Sources (in priority order for each field):
    * ``<script type="application/ld+json">`` (JSON-LD structured data)
    * HTML ``<meta>`` tags (``dc.*``, ``citation_*``, ``og:*``, ``twitter:*``)
    * ``<title>`` tag (fallback for title)

    Parameters
    ----------
    html:
        Raw HTML content of the page.
    source_url:
        Optional source URL, stored in the result for provenance.

    Returns
    -------
    ArticleMetadata
        Populated with whatever metadata could be extracted.
    """
    meta = ArticleMetadata(url=source_url)

    # ── 1. JSON-LD (richest source) ───────────────────────────
    jsonld = _parse_jsonld(html)
    ld = _jsonld_find(
        jsonld,
        "NewsArticle",
        "ScholarlyArticle",
        "Article",
        "SocialMediaPosting",
        "WebPage",
    )
    if ld is not None:
        if not meta.title:
            meta.title = _jsonld_get_text(ld, "headline", "name", "title", "alternativeHeadline")
        if not meta.description:
            meta.description = _jsonld_get_text(ld, "description", "abstract")
        if not meta.authors:
            meta.authors = _jsonld_get_authors(ld)
        if not meta.date_published:
            meta.date_published = _jsonld_get_text(
                ld, "datePublished", "dateCreated", "dateModified"
            )
        if not meta.journal:
            # journal name may be nested in isPartOf
            part_of = ld.get("isPartOf", {})
            if isinstance(part_of, dict):
                meta.journal = _jsonld_get_text(part_of, "name", "headline")
            elif isinstance(part_of, list) and part_of:
                meta.journal = _jsonld_get_text(part_of[0], "name", "headline")
        if not meta.doi:
            # Some JSON-LD uses sameAs for DOI URLs
            same_as = ld.get("sameAs", "")
            if isinstance(same_as, str) and "doi.org/" in same_as:
                _, _, raw_doi = same_as.rpartition("doi.org/")
                if raw_doi:
                    meta.doi = raw_doi.strip()
        if not meta.keywords:
            meta.keywords = _jsonld_get_keywords(ld)
        if not meta.publisher:
            pub = ld.get("publisher", {})
            if isinstance(pub, dict):
                meta.publisher = _jsonld_get_text(pub, "name")
        if not meta.language:
            meta.language = _jsonld_get_text(ld, "inLanguage")
        if not meta.article_type:
            entry_type = ld.get("@type", "")
            if isinstance(entry_type, str):
                meta.article_type = entry_type
            elif isinstance(entry_type, list):
                meta.article_type = ", ".join(entry_type)
        if not meta.image:
            images = _jsonld_get_images(ld)
            if images:
                meta.image = images[0]
        if meta.is_open_access is None:
            oa = ld.get("isAccessibleForFree")
            if isinstance(oa, bool):
                meta.is_open_access = oa
            elif isinstance(oa, str):
                meta.is_open_access = oa.lower() in ("true", "1")

    # ── 2. HTML meta tags (fallback / supplement) ──────────────

    def _first_match(pattern: re.Pattern[str]) -> str:
        m = pattern.search(html)
        return m.group(1).strip() if m else ""

    def _all_matches(pattern: re.Pattern[str]) -> list[str]:
        return [m.group(1).strip() for m in pattern.finditer(html)]

    if not meta.title:
        meta.title = _first_match(META_TITLE_PATTERN)
        # Fallback: <title> tag
        if not meta.title:
            m = re.search(r"<title>\s*(.+?)\s*</title>", html, re.IGNORECASE | re.DOTALL)
            if m:
                meta.title = m.group(1).strip()

    if not meta.description:
        meta.description = _first_match(META_DESCRIPTION_PATTERN)

    if not meta.authors:
        meta.authors = _all_matches(META_AUTHOR_PATTERN)

    if not meta.date_published:
        meta.date_published = _first_match(META_DATE_PATTERN)

    if not meta.journal:
        meta.journal = _first_match(META_JOURNAL_PATTERN)

    if not meta.doi:
        doi_matches = [d["clean_id"] for d in extract_ids_from_html(html) if d["id_type"] == "doi"]
        if doi_matches:
            meta.doi = doi_matches[0]

    if not meta.keywords:
        kw = _first_match(META_KEYWORDS_PATTERN)
        if kw:
            meta.keywords = [k.strip() for k in kw.split(",") if k.strip()]

    if not meta.publisher:
        meta.publisher = _first_match(META_PUBLISHER_PATTERN)
        # Prism copyright often holds "2026 Springer Nature Limited" - strip year prefix
        if meta.publisher:
            m2 = re.match(r"\d{4}\s+(.+)", meta.publisher)
            if m2:
                meta.publisher = m2.group(1).strip()

    if not meta.language:
        meta.language = _first_match(META_LANGUAGE_PATTERN)
        if not meta.language:
            m = re.search(r'<html\s+[^>]*?lang\s*=\s*["\']([\w-]+)["\']', html, re.IGNORECASE)
            if m:
                meta.language = m.group(1).strip()

    if not meta.article_type:
        meta.article_type = _first_match(META_TYPE_PATTERN)

    if not meta.image:
        meta.image = _first_match(META_IMAGE_PATTERN)

    # ── 3. Title tag as last resort ────────────────────────────
    if not meta.title:
        m = re.search(r"<title>\s*(.+?)\s*</title>", html, re.IGNORECASE | re.DOTALL)
        if m:
            meta.title = m.group(1).strip()

    return meta


def _is_generic_site_page(meta: ArticleMetadata) -> bool:
    """Check if extracted metadata looks like a generic site page (not a real paper).

    Cloudflare challenge pages and site-branding pages often return
    HTML with just the site title (e.g. "medRxiv", "bioRxiv") and a
    generic description, but no paper-specific fields like DOI, authors,
    or journal.
    """
    # If the page has no DOI, no authors, and no journal, and the title
    # is very short (just a site name), it's likely not a real paper.
    if meta.doi or meta.authors or meta.journal:
        return False
    title = (meta.title or "").strip()
    if not title:
        return True
    # Titles like "medRxiv", "bioRxiv", "Research Square" are site pages
    site_pattern = re.compile(r"^(?:bioRxiv|medRxiv|Research\s*Square)$", re.IGNORECASE)
    if site_pattern.match(title):
        return True
    # Very short titles (< 10 chars) with no paper metadata are suspect
    if len(title) < 10 and not meta.description:
        return True
    return False


def fetch_page_metadata(url: str, timeout: int = 30) -> ArticleMetadata:
    """Fetch an article URL and extract rich metadata from its HTML.

    This function retrieves the HTML page and parses:
    * JSON-LD structured data (``<script type="application/ld+json">``)
    * HTML ``<meta>`` tags (Dublin Core, Highwire, Open Graph, Twitter Card)
    * ``<title>`` tag

    Parameters
    ----------
    url:
        The URL of the article page to fetch.
    timeout:
        Request timeout in seconds.

    Returns
    -------
    ArticleMetadata
        Populated with whatever metadata could be extracted.
        Returns an empty metadata object if the page cannot be fetched
        or if the response is a CAPTCHA / site-branding page.

    Examples
    --------
    >>> meta = fetch_page_metadata(
    ...     "https://www.nature.com/articles/d41586-026-01706-2"
    ... )
    >>> meta.title
    'Science sleuths uncover more than 100 suspicious images in Thermo Fisher antibody catalogue'
    >>> meta.authors
    ['Dan Garisto']
    >>> meta.doi
    '10.1038/d41586-026-01706-2'
    >>> meta.is_open_access
    True
    """
    fetch_result = _fetch_with_captcha_check(url, timeout=timeout)
    if fetch_result.captcha_detected:
        return ArticleMetadata(fetch_error=fetch_result.http_error)
    meta = extract_metadata_from_html(fetch_result.html, source_url=url)
    # Only apply the generic-site heuristic when we actually got
    # HTML content (network errors leave html empty and should
    # preserve whatever metadata the parser extracted).
    if fetch_result.html and _is_generic_site_page(meta):
        return ArticleMetadata(fetch_error=fetch_result.http_error)
    if not fetch_result.html and fetch_result.http_error:
        meta.fetch_error = fetch_result.http_error
    return meta


def fetch_page_metadata_detailed(url: str, timeout: int = 30) -> tuple[ArticleMetadata, bool]:
    """Fetch article metadata with CAPTCHA detection.

    Like :func:`fetch_page_metadata`, but also returns whether the
    page triggered a CAPTCHA / browser challenge.

    Returns
    -------
    (ArticleMetadata, captcha_detected)
        Returns empty metadata if the page is a CAPTCHA or generic
        site-branding page.
    """
    fetch_result = _fetch_with_captcha_check(url, timeout=timeout)
    if fetch_result.captcha_detected:
        return ArticleMetadata(fetch_error=fetch_result.http_error), True
    meta = extract_metadata_from_html(fetch_result.html, source_url=url)
    if fetch_result.html and _is_generic_site_page(meta):
        return ArticleMetadata(fetch_error=fetch_result.http_error), True
    if not fetch_result.html and fetch_result.http_error:
        meta.fetch_error = fetch_result.http_error
    return meta, False


# ── CAPTCHA-aware fetching ───────────────────────────────────────


@dataclass(slots=True)
class FetchResult:
    """Result of fetching a page, including CAPTCHA detection."""

    html: str = ""
    captcha_detected: bool = False
    article_url: str = ""  # URL that triggered the challenge
    http_error: str = ""  # Human-readable HTTP error, e.g. "403 Forbidden"


def _fetch_with_captcha_check(url: str, timeout: int = 30) -> FetchResult:
    """Fetch a URL and check for CAPTCHA/challenge pages.

    Returns a ``FetchResult`` with the HTML content (empty on failure)
    and ``captcha_detected`` flag.
    """
    result = FetchResult(article_url=url)
    try:
        validate_fetch_url(url)
        req = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml",
            },
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read(MAX_HTML_BYTES)
            try:
                result.html = raw.decode("utf-8")
            except UnicodeDecodeError:
                result.html = raw.decode("latin-1")
            status = getattr(resp, "status", 200)
            if not result.captcha_detected:
                result.captcha_detected = _check_captcha(url, status, result.html)
    except urllib.error.HTTPError as exc:
        status = exc.code
        result.http_error = f"{status} {exc.reason}"
        if not result.captcha_detected:
            result.captcha_detected = _check_captcha(url, status)
        logger.warning("HTTP error fetching %s: %d %s", url, status, exc.reason)
    except Exception as exc:
        result.http_error = str(exc)
        logger.warning("Failed to fetch %s: %s", url, exc)

    return result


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
    fetch_result = _fetch_with_captcha_check(url, timeout=timeout)
    if fetch_result.captcha_detected:
        logger.info("CAPTCHA detected when fetching %s", url)
    return extract_ids_from_html(fetch_result.html, source_url=url)


def extract_id_from_url_or_fetch(url: str, timeout: int = 30) -> tuple[str, str] | None:
    """Extract a paper ID from *url*, falling back to HTML scraping.

    Attempts URL pattern matching first (no network).  If no pattern
    matches and the input looks like a URL, fetches the page and
    extracts IDs from HTML ``<meta>`` tags / free text.

    When multiple IDs are found via scraping, the best candidate is
    auto-selected (DOI first, then the first found).

    Parameters
    ----------
    url:
        The URL or raw ID to extract from.
    timeout:
        Request timeout in seconds (only used when fetching).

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

    # 2. Only fetch if input looks like a URL
    if not url.startswith(("http://", "https://")):
        return None

    ids = fetch_page_ids(url, timeout=timeout)
    if not ids:
        return None

    # Auto-pick DOI if present (most reliable identifier)
    for entry in ids:
        if entry["id_type"] == "doi":
            return ("doi", entry["clean_id"])

    # Otherwise return the first found
    return (ids[0]["id_type"], ids[0]["clean_id"])
