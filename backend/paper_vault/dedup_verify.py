"""Check a duplicate group's identifiers against their external records.

A group is often linked by a shared PMID or DOI that is wrong on one of the
records — a common import defect.  Merging such a group destroys the correct
record, so the reviewer needs to know *which* field is wrong before deciding.

This module resolves every identifier a member carries, compares the resolved
title with the member's own title, and turns the result into:

- a per-identifier verdict (``match`` / ``mismatch`` / ``unresolved``);
- a note when an identifier resolves to a *different* member's paper, which is
  the signature of a wrong shared identifier (the group is not a duplicate);
- a correction for the field: clear a provably wrong identifier, or set the
  canonical PMID/DOI/PMCID that the member's own (corroborated) record gives.

Network calls are isolated in :class:`IdentifierResolver` so tests can inject
a fake resolver and stay offline.
"""

from __future__ import annotations

import logging
import re
import urllib.parse
from dataclasses import dataclass

from .citations import normalize_doi
from .dedup import (
    DuplicateMergeError,
    _normalise_keys,
    _title_similarity,
    clean_pmid,
    normalize_title,
)

logger = logging.getLogger(__name__)

# A resolved title counts as corroborating the member only when it shares most
# of its words.  Lower than the scan's own-titles threshold: external titles
# tend to differ in punctuation and markup, and a wrong identifier usually
# points at an entirely different paper.
_MATCH_THRESHOLD = 0.5

# Fields a correction may touch: exactly the identifiers that can link papers.
_CORRECTABLE_FIELDS = ("pmid", "doi", "pmcid")

_PMCID_RE = re.compile(r"^(?:PMC)?(\d+)$", re.IGNORECASE)

# NCBI's ID converter cross-walks a DOI, PMID or PMCID to all three, which is
# how a matching DOI reveals the canonical PubMed ID of a record.
_IDCONV_URL = (
    "https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/v1.0/"
    "?ids={identifier}&format=json&tool=papervault&email=paper-vault%40example.com"
)


@dataclass
class Resolved:
    """One external record: its title and canonical identifiers."""

    title: str = ""
    doi: str = ""
    pmid: str = ""
    pmcid: str = ""


class IdentifierResolver:
    """Resolve a PMID/DOI/PMCID to its title and cross-walked identifiers.

    ``resolve`` returns ``None`` for an identifier that cannot be resolved
    (unknown ID, network failure, or an empty record).  Results are cached for
    the duration of one verification, so a shared identifier is fetched once.
    """

    def __init__(self) -> None:
        self._cache: dict[str, Resolved | None] = {}

    def resolve(self, identifier: str) -> Resolved | None:
        if identifier in self._cache:
            return self._cache[identifier]
        resolved = self._resolve_uncached(identifier)
        self._cache[identifier] = resolved
        return resolved

    def _resolve_uncached(self, identifier: str) -> Resolved | None:
        from .lookup import detect_id_type, lookup_id

        detected = detect_id_type(identifier)
        if detected is None:
            return None
        _, clean_id = detected
        try:
            entry = lookup_id(clean_id)
        except (OSError, ValueError) as exc:
            logger.info("could not resolve identifier %s: %s", identifier, exc)
            return None

        fields = entry.fields
        title = (fields.get("title") or "").strip()
        if not title:
            return None

        # The lookup fills the queried ID; NCBI's converter adds the rest, so
        # a matching DOI also reveals the canonical PMID.
        crosswalk = self._crosswalk(identifier)
        return Resolved(
            title=title,
            doi=(fields.get("doi") or "").strip() or crosswalk.get("doi", ""),
            pmid=(fields.get("pmid") or "").strip() or crosswalk.get("pmid", ""),
            pmcid=(fields.get("pmcid") or "").strip() or crosswalk.get("pmcid", ""),
        )

    def _crosswalk(self, identifier: str) -> dict[str, str]:
        from .http_client import fetch_json

        try:
            url = _IDCONV_URL.format(
                identifier=urllib.parse.quote(identifier, safe="/")
            )
            data = fetch_json(url)
        except (OSError, ValueError) as exc:
            logger.info("identifier cross-walk failed for %s: %s", identifier, exc)
            return {}

        records = data.get("records") if isinstance(data, dict) else None
        if not records or not isinstance(records[0], dict):
            return {}
        record = records[0]
        return {
            "pmid": str(record.get("pmid") or "").strip(),
            "doi": str(record.get("doi") or "").strip(),
            "pmcid": str(record.get("pmcid") or "").strip(),
        }


# ── Identifier normalisation ─────────────────────────────────────


def _pmcid_digits(value: str | None) -> str:
    match = _PMCID_RE.match((value or "").strip())
    return match.group(1) if match else ""


def _normalise_identifier(value: str | None, field: str) -> str:
    """Return a comparison form of an identifier value."""
    if field == "pmid":
        return clean_pmid(value)
    if field == "pmcid":
        return _pmcid_digits(value)
    return normalize_doi(value)


def _display_identifier(resolved: Resolved, field: str) -> str:
    """Return the canonical identifier in the form stored in a bib entry."""
    if field == "pmid":
        return clean_pmid(resolved.pmid)
    if field == "pmcid":
        digits = _pmcid_digits(resolved.pmcid)
        return f"PMC{digits}" if digits else ""
    return (resolved.doi or "").strip()


# ── Per-member checks ────────────────────────────────────────────


def _identifier_pairs(member: dict) -> list[tuple[str, str]]:
    """Return the ``(field, value)`` identifiers a member can be checked on."""
    pairs: list[tuple[str, str]] = []
    pmid = clean_pmid(member.get("pmid"))
    if pmid:
        pairs.append(("pmid", pmid))
    doi = normalize_doi(member.get("doi"))
    if doi:
        pairs.append(("doi", doi))
    pmcid = _pmcid_digits(member.get("pmcid"))
    if pmcid:
        pairs.append(("pmcid", f"PMC{pmcid}"))
    return pairs


def _other_member_for(
    resolved_title: str, key: str, norm_titles: dict[str, str]
) -> str | None:
    """Return the member key whose title matches *resolved_title*, if any."""
    norm = normalize_title(resolved_title)
    if not norm:
        return None

    best_key: str | None = None
    best = 0.0
    for other_key, other_title in norm_titles.items():
        if other_key == key or not other_title:
            continue
        similarity = _title_similarity(norm, other_title)
        if similarity > best:
            best = similarity
            best_key = other_key
    return best_key if best >= _MATCH_THRESHOLD else None


def _check_member(member: dict, resolver: IdentifierResolver) -> tuple[list, dict]:
    """Resolve each identifier and return ``(checks, matched_by_field)``."""
    norm_title = normalize_title(member.get("title"))
    checks: list[dict] = []
    matched_by: dict[str, Resolved] = {}

    for field, value in _identifier_pairs(member):
        resolved = resolver.resolve(value)
        check: dict = {"field": field, "value": value}

        if resolved is None:
            check["status"] = "unresolved"
            checks.append(check)
            continue

        if not norm_title:
            check["status"] = "no_title"
        else:
            similarity = _title_similarity(
                norm_title, normalize_title(resolved.title)
            )
            check["status"] = "match" if similarity >= _MATCH_THRESHOLD else "mismatch"
            check["similarity"] = round(similarity, 2)

        check.update(
            {
                "resolved_title": resolved.title,
                "resolved_doi": resolved.doi,
                "resolved_pmid": resolved.pmid,
                "resolved_pmcid": resolved.pmcid,
            }
        )
        if check["status"] == "match":
            matched_by[field] = resolved
        checks.append(check)

    return checks, matched_by


def _suggestions(member: dict, checks: list[dict], own: Resolved | None) -> list[dict]:
    """Turn the checks into field corrections, strongest evidence winning."""
    suggestions: dict[str, dict] = {}

    # A mismatch proves the identifier wrong; clearing it is the safe fix.
    for check in checks:
        if check["status"] == "mismatch":
            suggestions[check["field"]] = {
                "field": check["field"],
                "action": "clear",
                "value": "",
                "reason": check.get("message", ""),
            }

    # A resolved record that matches this title supplies canonical values;
    # when one differs from what is stored, propose it instead of a clear.
    if own is not None:
        for field in _CORRECTABLE_FIELDS:
            canonical = _display_identifier(own, field)
            canonical_norm = _normalise_identifier(canonical, field)
            stored_norm = _normalise_identifier(member.get(field), field)
            if not canonical_norm or canonical_norm == stored_norm:
                continue
            suggestions[field] = {
                "field": field,
                "action": "set",
                "value": canonical,
                "reason": (
                    "The record matching this title gives "
                    f"{field.upper()} {canonical}."
                ),
            }

    return list(suggestions.values())


def _summary_text(
    mismatch_count: int, unverified_count: int, belongs_to: list[dict]
) -> str:
    if belongs_to:
        parts = "; ".join(
            f"{item['field'].upper()} {item['value']} on {item['key']} belongs to "
            f"{item['other']}"
            for item in belongs_to
        )
        return (
            f"These look like different papers ({parts}). This group is not a "
            "duplicate: correct the identifier or mark the group as not a duplicate."
        )
    if mismatch_count:
        return (
            f"{mismatch_count} record(s) have an identifier that does not resolve "
            "to their title; apply the suggested correction before merging."
        )
    if unverified_count:
        return (
            "Some identifiers could not be resolved (no network access, or the "
            "record is not indexed); nothing conclusive."
        )
    return "Every provided identifier resolves to its record's title."


# ── Public API ───────────────────────────────────────────────────


def verify_group(
    repo, keys, *, resolver: IdentifierResolver | None = None
) -> dict:
    """Verify each member's identifiers and propose field corrections.

    Returns ``{members, mismatch_count, unverified_count, belongs_to,
    likely_not_duplicates, summary}``.  ``resolver`` lets tests run offline.
    """
    key_list = _normalise_keys(keys)
    resolver = resolver or IdentifierResolver()

    members: list[dict] = []
    for key in key_list:
        record = repo.load(key)
        if record is None:
            raise DuplicateMergeError(f"Paper not found: {key}")
        fields = record.fields
        members.append(
            {
                "key": key,
                "title": fields.get("title", ""),
                "pmid": fields.get("pmid", ""),
                "doi": fields.get("doi", ""),
                "pmcid": fields.get("pmcid", ""),
            }
        )

    norm_titles = {member["key"]: normalize_title(member["title"]) for member in members}

    results: list[dict] = []
    mismatch_count = 0
    unverified_count = 0
    belongs_to: list[dict] = []

    for member in members:
        checks, matched_by = _check_member(member, resolver)

        for check in checks:
            if check["status"] == "mismatch":
                other = _other_member_for(
                    check.get("resolved_title", ""), member["key"], norm_titles
                )
                if other:
                    check["matches_member"] = other
                    check["message"] = (
                        f"{check['field'].upper()} {check['value']} resolves to "
                        f"another member's paper ({other}), not this record."
                    )
                    belongs_to.append(
                        {
                            "key": member["key"],
                            "field": check["field"],
                            "value": check["value"],
                            "other": other,
                        }
                    )
                else:
                    check["message"] = (
                        f"{check['field'].upper()} {check['value']} does not resolve "
                        "to this record."
                    )
            elif check["status"] == "match":
                check["message"] = (
                    f"{check['field'].upper()} {check['value']} matches this record."
                )
            elif check["status"] == "unresolved":
                check["message"] = (
                    f"Could not resolve {check['field'].upper()} {check['value']}."
                )

        own = matched_by.get("doi") or matched_by.get("pmid") or matched_by.get("pmcid")
        suggestions = _suggestions(member, checks, own)

        if any(check["status"] == "mismatch" for check in checks):
            verdict = "suspect"
            mismatch_count += 1
        elif any(check["status"] == "match" for check in checks):
            verdict = "ok"
        else:
            verdict = "unverified"
            unverified_count += 1

        results.append(
            {
                "key": member["key"],
                "title": member["title"],
                "verdict": verdict,
                "checks": checks,
                "suggestions": suggestions,
            }
        )

    return {
        "members": results,
        "mismatch_count": mismatch_count,
        "unverified_count": unverified_count,
        "belongs_to": belongs_to,
        "likely_not_duplicates": bool(belongs_to),
        "summary": _summary_text(mismatch_count, unverified_count, belongs_to),
    }


def apply_correction(repo, key: str, field: str, value: str) -> dict:
    """Set or clear one identifier on a paper, keeping its key unchanged.

    The paper is written in place (``save_fields``, not ``save_fields_auto_key``)
    so a typo fix in ``pmid`` does not silently rename the directory.  An empty
    *value* removes the field.  The SQLite index is synced by ``save_fields``.
    """
    field = (field or "").strip().lower()
    if field not in _CORRECTABLE_FIELDS:
        raise DuplicateMergeError(f"Unsupported identifier field: {field}")

    record = repo.load(key)
    if record is None:
        raise DuplicateMergeError(f"Paper not found: {key}")

    fields = dict(record.fields)
    text = (value or "").strip()
    if text:
        fields[field] = text
    else:
        fields.pop(field, None)

    entry_type = record.entry_type or "article"
    if not repo.save_fields(key, entry_type, fields, overwrite=True):
        raise DuplicateMergeError(f"Could not update {key}")

    updated = repo.load(key)
    return {
        "key": key,
        "field": field,
        "value": text,
        "fields": dict(updated.fields) if updated is not None else fields,
    }
