"""
Deprecated: use ``paper_vault.lookup`` instead.

This module is kept for backward compatibility.  All callers should
migrate to ``lookup.lookup_doi()`` and ``downloader.download_paper_pdf()``.

Will be removed in a future version.
"""

from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .bibtex import BibEntry, build_entry_text

CROSSREF_API = "https://api.crossref.org/works/{doi}"

logger = logging.getLogger(__name__)

DOI_PATTERN = re.compile(r"^10\.\d{4,}/.+$")


def is_doi(value: str) -> bool:
    """Check if a string looks like a DOI."""
    return bool(DOI_PATTERN.match(value.strip()))


def _fetch_json(url: str, headers: dict[str, str] | None = None) -> dict[str, Any]:
    req_headers = {
        "User-Agent": "PaperVault/0.1.0 (mailto:paper-vault@example.com)",
    }
    if headers:
        req_headers.update(headers)

    req = urllib.request.Request(url, headers=req_headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def fetch_doi_metadata(doi: str) -> dict[str, Any]:
    """Fetch metadata for a DOI from the CrossRef API.

    Returns the 'message' dict from the CrossRef response.
    """
    url = CROSSREF_API.format(doi=urllib.request.quote(doi, safe=""))
    data = _fetch_json(url)
    return data.get("message", {})


def _generate_key(message: dict[str, Any]) -> str:
    """Generate a bib key from CrossRef message (e.g. 'lastname2025')."""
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

    # Fallback: use sanitised DOI suffix
    doi = message.get("DOI", "")
    suffix = doi.split("/")[-1] if "/" in doi else doi
    suffix = re.sub(r"[^a-zA-Z0-9]", "", suffix)[:20]
    return suffix or "unknown"


def _build_fields(message: dict[str, Any]) -> dict[str, str]:
    """Build BibTeX fields dict from CrossRef message."""
    fields: dict[str, str] = {}

    titles = message.get("title", [])
    if titles:
        fields["title"] = titles[0]

    authors = message.get("author", [])
    author_parts: list[str] = []
    for author in authors:
        given = author.get("given", "")
        family = author.get("family", "")
        if given and family:
            author_parts.append(f"{family}, {given}")
        elif family:
            author_parts.append(family)
    if author_parts:
        fields["author"] = " and ".join(author_parts)

    date_parts = (
        message.get("published-print", {}).get("date-parts")
        or message.get("published-online", {}).get("date-parts")
        or message.get("issued", {}).get("date-parts")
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
        fields["abstract"] = abstract

    return fields


def _get_entry_type(message: dict[str, Any]) -> str:
    """Map CrossRef type to BibTeX entry type."""
    type_map: dict[str, str] = {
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
    cr_type = message.get("type", "")
    return type_map.get(cr_type, "article")


def get_bib_entry_from_doi(doi: str) -> BibEntry:
    """Fetch DOI metadata and return a BibEntry with auto-generated key."""
    message = fetch_doi_metadata(doi)
    key = _generate_key(message)
    entry_type = _get_entry_type(message)
    fields = _build_fields(message)
    raw = build_entry_text(entry_type, key, fields)
    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


def try_download_pdf(doi: str, target_dir: Path) -> Path | None:
    """Try to download a PDF for the given DOI.

    Strategies:
      1. CrossRef link entries with PDF content-type.
      2. Direct request with ``Accept: application/pdf``.
      3. bioRxiv / medRxiv known PDF pattern.

    Returns the path of the downloaded file, or ``None``.
    """
    target_dir.mkdir(parents=True, exist_ok=True)
    attempt_urls: list[str] = []

    # Strategy 1: PDF links from CrossRef metadata
    try:
        message = fetch_doi_metadata(doi)
        for link in message.get("link", []):
            url = link.get("URL", "")
            content_type = link.get("content-type", "")
            if url and "pdf" in content_type.lower():
                attempt_urls.append(url)
    except Exception:
        pass

    # Strategy 2: bioRxiv / medRxiv direct PDF URL
    if doi.startswith("10.1101/") or doi.startswith("10.64898/"):
        attempt_urls.append(f"https://www.biorxiv.org/content/{doi}.pdf")

    # Strategy 3: generic DOI content negotiation
    attempt_urls.append(f"https://doi.org/{doi}")

    seen: set[str] = set()
    pdf_headers = {
        "User-Agent": "PaperVault/0.1.0 (mailto:paper-vault@example.com)",
        "Accept": "application/pdf",
    }

    for url in attempt_urls:
        if url in seen:
            continue
        seen.add(url)

        try:
            req = urllib.request.Request(url, headers=pdf_headers)
            with urllib.request.urlopen(req, timeout=30) as resp:
                content_type = resp.headers.get("Content-Type", "")
                if "pdf" not in content_type.lower():
                    continue

                fname = url.split("/")[-1].split("?")[0]
                if not fname.endswith(".pdf"):
                    fname = f"{doi.replace('/', '_')}.pdf"

                target = target_dir / fname
                with open(target, "wb") as f:
                    f.write(resp.read())

                if target.stat().st_size > 100:
                    return target

                target.unlink(missing_ok=True)
        except Exception:
            continue

    return None
