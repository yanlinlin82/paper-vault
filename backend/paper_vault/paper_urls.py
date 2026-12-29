"""Helpers for a paper's associated URL list.

``meta.bib`` keeps its single ``url`` field as the record's primary URL (venue
inference, PDF download and BibTeX export keep reading one value).  Further
URLs live in ``meta.json`` under ``urls`` as a list of extras, and the API
exposes the combined, deduplicated list as ``urls``.
"""

from __future__ import annotations

from collections.abc import Iterable


def normalize_urls(values: object) -> list[str]:
    """Return trimmed, non-empty URLs in first-seen order without duplicates."""
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, Iterable):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for value in values:
        if not isinstance(value, str):
            continue
        url = value.strip()
        if url and url not in seen:
            seen.add(url)
            out.append(url)
    return out


def urls_from_fields_and_meta(fields: dict | None, meta: dict | None) -> list[str]:
    """Combine the BibTeX ``url`` field with the extra URLs from ``meta.json``."""
    primary = ""
    if isinstance(fields, dict) and isinstance(fields.get("url"), str):
        primary = fields["url"]
    raw = meta.get("urls") if isinstance(meta, dict) else None
    extras = raw if isinstance(raw, list) else []
    return normalize_urls([primary, *extras])


def split_urls(urls: object) -> tuple[str, list[str]]:
    """Split a canonical URL list into ``(primary, extra_urls)``."""
    normalized = normalize_urls(urls)
    if not normalized:
        return "", []
    return normalized[0], normalized[1:]
