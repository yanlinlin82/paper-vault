"""Library-wide duplicate detection and merging.

The inbox scanner already stops duplicate *new* entries, but papers that reach
the library through different sources (imported BibTeX, PDF import, a manual
entry and later a lookup) can still end up as two directories for the same
work.  This module finds those groups and merges them.

Identity is decided by three keys, strongest first:

- ``pmid`` — exact match of a *valid* PMID (1-9 digits; sentinels such as
  ``0`` or ten-digit placeholders seen in imported libraries are ignored);
- ``doi``  — normalized (prefix/whitespace/trailing dot stripped, lowercased);
- ``title + year`` — normalized title (case, markup, punctuation and
  whitespace removed), only when the normalized title is long enough to be
  distinctive.  This is a *weak* key: it groups papers the user reviews by
  hand but never merges automatically.

Groups are built with union-find over these keys, so transitive matches
(A shares a PMID with B, B shares a DOI with C) end up in one group.  A group
joined by a PMID or DOI is ``high`` confidence only when its members' titles
corroborate the identifier; when they do not (a wrong identifier is a common
import defect) the group is downgraded to ``low`` and carries a warning.

Merging creates a **new** paper (fields chosen/edited by the user), copies the
selected files and AI data into it, and only then moves every source paper to
the trash.
"""

from __future__ import annotations

import json
import logging
import re
from collections import Counter
from datetime import UTC, datetime

from .authors import format_authors, from_payload, parse_authors
from .citations import normalize_doi
from .dedup_dismiss import group_signature
from .file_manager import FileConflictError
from .paper_urls import normalize_urls
from .repository import build_key, finalize_key, surname_of, year_of

logger = logging.getLogger(__name__)

# A title shorter than this (after normalization) is too generic to identify a
# work on its own: "editorial", "introduction", "letter to the editor" and
# similar would otherwise collapse unrelated papers into one group.
_MIN_WEAK_TITLE_LEN = 20

# PubMed IDs are positive integers of at most nine digits.  Imported libraries
# carry sentinels such as "0" or "1000000221" (and free text); treating those as
# identifiers would link unrelated papers as a "strong" match.
_PMID_RE = re.compile(r"^[1-9][0-9]{0,8}$")

# A shared PMID/DOI is suspicious when the linked titles have almost no words
# in common: the identifier is probably wrong on one of the records.
_MIN_TITLE_SIMILARITY = 0.3

_STRONG_TYPES = ("pmid", "doi")
_TYPE_ORDER = {"pmid": 0, "doi": 1, "title": 2}

# Fields whose values are exact identifiers/dates: keep the first non-empty
# value rather than the longest one.
_EXACT_FIELDS = {
    "doi",
    "pmid",
    "pmcid",
    "eprint",
    "archiveprefix",
    "year",
    "date",
    "url",
    "isbn",
    "issn",
}

# Display order for the merge editor; unknown fields follow alphabetically.
_FIELD_ORDER = [
    "title",
    "author",
    "year",
    "date",
    "journal",
    "booktitle",
    "volume",
    "number",
    "pages",
    "publisher",
    "doi",
    "pmid",
    "pmcid",
    "eprint",
    "archiveprefix",
    "abstract",
    "keywords",
    "url",
    "school",
    "institution",
    "note",
]

_FIELD_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]*$")


class DuplicateMergeError(ValueError):
    """Raised when a requested merge is invalid or unsafe."""


# ── Identity keys ────────────────────────────────────────────────


def normalize_title(title: str | None) -> str:
    """Return a comparison form of *title* (lowercase, alphanumeric words).

    Removes BibTeX braces, HTML tags and punctuation so that
    ``"Deep {Learning} for X."`` and ``"deep learning for x"`` compare equal.
    """
    text = (title or "").lower()
    text = re.sub(r"<[^>]+>", " ", text)
    text = text.replace("{", "").replace("}", "")
    text = re.sub(r"[^0-9a-z]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def clean_pmid(value: str | None) -> str:
    """Return a usable PMID, or ``""`` for a sentinel/invalid value.

    Accepts a leading ``PMID:`` label, then requires 1-9 digits with no leading
    zero.  Values such as ``0`` or ten-digit placeholders occur in imported
    libraries and must not behave as identifiers.
    """
    text = (value or "").strip()
    if text[:5].lower() == "pmid:":
        text = text[5:].strip()
    return text if _PMID_RE.match(text) else ""


def identity_tokens(row: dict) -> list[tuple[str, str]]:
    """Return the ``(type, value)`` identity keys for one index row."""
    tokens: list[tuple[str, str]] = []

    pmid = clean_pmid(row.get("pmid"))
    if pmid:
        tokens.append(("pmid", pmid))

    doi = normalize_doi(row.get("doi"))
    if doi:
        tokens.append(("doi", doi))

    norm_title = normalize_title(row.get("title"))
    year = (row.get("year") or "").strip()
    if norm_title and year and len(norm_title) >= _MIN_WEAK_TITLE_LEN:
        tokens.append(("title", f"{norm_title}|{year}"))

    return tokens


def _title_similarity(left: str, right: str) -> float:
    """Jaccard similarity of two normalized titles; 1.0 when either is empty."""
    left_words = set(left.split())
    right_words = set(right.split())
    if not left_words or not right_words:
        return 1.0
    return len(left_words & right_words) / len(left_words | right_words)


def _titles_consistent(titles: list[str]) -> bool:
    """True when one member's title is close to every other member's title.

    A medoid (rather than a strict all-pairs check) still tolerates a
    transitive chain such as a preprint and its published version.
    """
    normalized = [normalize_title(title) for title in titles]
    comparable = [title for title in normalized if title]
    if len(comparable) < 2:
        return True
    return any(
        all(
            _title_similarity(anchor, other) >= _MIN_TITLE_SIMILARITY
            for other in comparable
        )
        for anchor in comparable
    )


def _group_confidence(reasons: list[dict], members: list[dict]) -> tuple[bool, list[str]]:
    """Return ``(is_high, warnings)`` for a duplicate group.

    A PMID/DOI link normally means high confidence.  When the linked titles
    have almost nothing in common the identifier is probably wrong (a common
    import defect), so the group is downgraded and carries a warning.
    """
    if not any(reason["type"] in _STRONG_TYPES for reason in reasons):
        return False, []

    if _titles_consistent([member.get("title", "") for member in members]):
        return True, []

    shared = ", ".join(
        f"{reason['type']} {reason['value']}"
        for reason in reasons
        if reason["type"] in _STRONG_TYPES
    )
    return False, [
        f"Shared {shared} but the member titles do not match; verify the identifier."
    ]


# ── Row loading ──────────────────────────────────────────────────


def _rows_from_filesystem(repo) -> list[dict]:
    """Build identity rows by reading every paper (index-not-ready fallback)."""
    rows: list[dict] = []
    for rec in repo.iter_records():
        fields = rec.fields
        files = repo.list_files(rec.key)
        rows.append(
            {
                "key": rec.key,
                "title": fields.get("title", ""),
                "author": fields.get("author", ""),
                "year": fields.get("year", ""),
                "journal": fields.get("journal", ""),
                "pmid": (fields.get("pmid") or "").strip(),
                "doi": normalize_doi(fields.get("doi")),
                "star": rec.star,
                "added_at": rec.added_at,
                "has_pdf": any(f["name"].lower().endswith(".pdf") for f in files),
                "file_count": len(files),
            }
        )
    return rows


def _identity_rows(repo) -> list[dict]:
    """Return one row per paper, from the SQLite index when it is ready."""
    if repo.db_index.is_ready():
        return repo.db_index.dedup_rows()
    return _rows_from_filesystem(repo)


def _paper_labels(repo) -> dict[str, list[str]]:
    """Load the key→labels map, degrading to empty on a corrupt labels.json."""
    try:
        return repo.labels.paper_labels_map()
    except RuntimeError:
        logger.warning("duplicate scan: labels.json unreadable; labels omitted")
        return {}


# ── Grouping ─────────────────────────────────────────────────────


def _dismissed_signatures(repo) -> set[str]:
    """Return dismissed group signatures, degrading to empty on I/O errors."""
    store = getattr(repo, "dismissed", None)
    if store is None:
        return set()
    try:
        return store.signatures()
    except OSError as exc:  # pragma: no cover - defensive
        logger.warning("duplicate scan: dismissed store unreadable; ignoring: %s", exc)
        return set()


def find_duplicate_groups(repo, *, include_dismissed: bool = False) -> list[dict]:
    """Return groups of library papers that refer to the same work.

    Each group is ``{id, signature, confidence, reasons, warnings, dismissed,
    members}``.  ``confidence`` is ``"high"`` when a PMID or DOI joins the
    members and the member titles corroborate it, ``"low"`` when only
    title+year does or when a shared identifier is contradicted by unrelated
    titles.  ``reasons`` lists the shared keys, ``warnings`` the suspicious
    ones, and ``members`` are display summaries used by the review UI.

    A group the user marked "not a duplicate" is left out unless
    ``include_dismissed`` is true (the review UI's dismissed view), in which
    case it is returned with ``dismissed: True`` so it can be restored.
    """
    rows = _identity_rows(repo)
    if len(rows) < 2:
        return []

    # token → keys of the papers carrying it
    token_members: dict[tuple[str, str], set[str]] = {}
    for row in rows:
        for token in identity_tokens(row):
            token_members.setdefault(token, set()).add(row["key"])

    parent: dict[str, str] = {row["key"]: row["key"] for row in rows}

    def find(key: str) -> str:
        while parent[key] != key:
            parent[key] = parent[parent[key]]
            key = parent[key]
        return key

    def union(a: str, b: str) -> None:
        root_a, root_b = find(a), find(b)
        if root_a != root_b:
            parent[root_b] = root_a

    for members in token_members.values():
        if len(members) < 2:
            continue
        first, *rest = members
        for other in rest:
            union(first, other)

    # Reason tokens per component (tokens with ≥2 members always share a root
    # because we unioned their members above).
    reasons_by_root: dict[str, list[dict]] = {}
    for (kind, value), members in token_members.items():
        if len(members) < 2:
            continue
        root = find(next(iter(members)))
        reasons_by_root.setdefault(root, []).append({"type": kind, "value": value})

    components: dict[str, list[str]] = {}
    for row in rows:
        components.setdefault(find(row["key"]), []).append(row["key"])

    by_key = {row["key"]: row for row in rows}
    labels_map = _paper_labels(repo)
    dismissed = _dismissed_signatures(repo)

    groups: list[dict] = []
    for root, keys in components.items():
        if len(keys) < 2:
            continue
        reasons = reasons_by_root.get(root, [])
        if not reasons:
            continue
        reasons.sort(key=lambda r: (_TYPE_ORDER.get(r["type"], 9), r["value"]))

        keys_sorted = sorted(keys)
        signature = group_signature(keys_sorted)
        is_dismissed = signature in dismissed
        if is_dismissed and not include_dismissed:
            continue

        members = []
        for key in keys_sorted:
            row = by_key[key]
            members.append(
                {
                    "key": key,
                    "title": row.get("title", ""),
                    "author": row.get("author", ""),
                    "year": row.get("year", ""),
                    "journal": row.get("journal", ""),
                    "pmid": row.get("pmid", ""),
                    "doi": row.get("doi", ""),
                    "star": row.get("star"),
                    "added_at": row.get("added_at"),
                    "has_pdf": bool(row.get("has_pdf")),
                    "file_count": row.get("file_count", 0),
                    "labels": labels_map.get(key, []),
                }
            )

        is_high, warnings = _group_confidence(reasons, members)

        groups.append(
            {
                "id": "+".join(keys_sorted),
                "signature": signature,
                "dismissed": is_dismissed,
                "confidence": "high" if is_high else "low",
                "reasons": reasons,
                "warnings": warnings,
                "members": members,
            }
        )

    groups.sort(
        key=lambda g: (g["dismissed"], g["confidence"] != "high", g["members"][0]["key"])
    )
    return groups


def _find_group_for(repo, key: str) -> dict | None:
    for group in find_duplicate_groups(repo):
        if any(member["key"] == key for member in group["members"]):
            return group
    return None


def dismiss_group(repo, keys) -> dict:
    """Mark the duplicate group containing *keys* as "not a duplicate".

    The keys may be a subset of a detected group; the whole group's signature
    is stored so the dismissal matches what the scan reports next time.  The
    keys must currently form (or belong to) a detected group, so dismissing
    an unrelated pair is a caller error rather than a silent no-op.
    """
    key_list = _normalise_keys(keys, min_count=1)
    wanted = set(key_list)
    for group in find_duplicate_groups(repo, include_dismissed=True):
        group_keys = {member["key"] for member in group["members"]}
        if wanted <= group_keys:
            return repo.dismissed.dismiss(sorted(group_keys))
    raise DuplicateMergeError("Not a duplicate group: " + ", ".join(key_list))


# ── Merge preview ────────────────────────────────────────────────


def _normalise_keys(keys, min_count: int = 2) -> list[str]:
    ordered: list[str] = []
    for raw in keys or []:
        if not isinstance(raw, str):
            continue
        key = raw.strip()
        if key and key not in ordered:
            ordered.append(key)
    if len(ordered) < min_count:
        raise DuplicateMergeError(
            f"Select at least {min_count} paper{'s' if min_count != 1 else ''} to merge"
        )
    return ordered


def _ai_summary(ai: dict) -> dict:
    """Return what AI data a paper has, for the merge editor's checkboxes."""
    chat = ai.get("chat") or {}
    return {
        "translate": bool((ai.get("translate") or {}).get("result")),
        "summary": bool((ai.get("summarize") or {}).get("result")),
        "chat": len(chat.get("messages") or []),
        "interpret": bool(ai.get("interpret")),
        "annotations": len(ai.get("annotations") or {}),
        "pdf_notes": len(ai.get("pdfNotes") or []),
    }


def _suggest_entry_type(sources: list[dict]) -> str:
    counts = Counter(source["entry_type"] for source in sources if source["entry_type"])
    return counts.most_common(1)[0][0] if counts else "article"


def _suggest_fields(sources: list[dict]) -> dict[str, str]:
    """Pick a smart default value for every field across the sources.

    Exact identifiers/dates take the first non-empty value; free-text fields
    take the longest value, which is usually the least truncated copy.
    """
    names = list(_FIELD_ORDER)
    for source in sources:
        for name in source["fields"]:
            if name not in names:
                names.append(name)

    suggested: dict[str, str] = {}
    for name in names:
        values = [
            (source["fields"].get(name) or "").strip()
            for source in sources
            if (source["fields"].get(name) or "").strip()
        ]
        if not values:
            continue
        suggested[name] = values[0] if name.lower() in _EXACT_FIELDS else max(values, key=len)
    return suggested


def _suggest_key(fields: dict[str, str]) -> str:
    return (
        build_key(
            surname_of(fields.get("author", "")),
            year_of(fields),
            fields.get("title", ""),
        )
        or "merged"
    )


def build_merge_preview(repo, keys) -> dict:
    """Return every source needed to build a merge, plus a smart suggestion.

    Each source carries its full BibTeX fields, structured authors, files,
    labels, star, note flag and an AI-data summary.  ``suggested`` is the
    pre-filled result of a merge (key, entry type, per-field best value).
    """
    key_list = _normalise_keys(keys, min_count=1)
    labels_map = _paper_labels(repo)
    sources: list[dict] = []

    for key in key_list:
        rec = repo.load(key, labels=labels_map.get(key, []))
        if rec is None:
            raise DuplicateMergeError(f"Paper not found: {key}")
        ai = repo.load_ai_data(key) or {}
        fields = dict(rec.fields)
        sources.append(
            {
                "key": key,
                "entry_type": rec.entry_type,
                "fields": fields,
                "authors": [a.to_dict() for a in parse_authors(fields.get("author", ""))],
                "files": repo.list_files(key),
                "labels": labels_map.get(key, []),
                "star": rec.star,
                "has_notes": repo.notes_file(key).exists(),
                "added_at": rec.added_at,
                "ai": _ai_summary(ai),
            }
        )

    suggested_fields = _suggest_fields(sources)
    suggested = {
        "key": _suggest_key(suggested_fields),
        "entry_type": _suggest_entry_type(sources),
        "fields": suggested_fields,
        "authors": [
            a.to_dict() for a in parse_authors(suggested_fields.get("author", ""))
        ],
    }
    return {"sources": sources, "suggested": suggested}


# ── Merging ──────────────────────────────────────────────────────


def _clean_fields(fields: dict) -> dict[str, str]:
    out: dict[str, str] = {}
    for name, value in (fields or {}).items():
        if not isinstance(name, str) or not _FIELD_NAME_RE.match(name.strip()):
            continue
        text = "" if value is None else str(value)
        text = text.strip()
        if text:
            out[name.strip().lower()] = text
    return out


def _ensure_same_group(repo, keys: list[str]) -> None:
    group = _find_group_for(repo, keys[0])
    group_keys = {member["key"] for member in group["members"]} if group else set()
    stray = [key for key in keys if key not in group_keys]
    if stray:
        raise DuplicateMergeError(
            "Not in the same duplicate group: " + ", ".join(stray)
        )


def merge_papers(
    repo,
    keys,
    entry_type: str,
    fields: dict,
    *,
    authors=None,
    desired_key: str | None = None,
    files=None,
    ai_options: dict | None = None,
) -> dict:
    """Create a new merged paper, copy data into it, then trash the sources.

    ``fields`` is the merge result chosen in the UI (already combined from the
    sources).  When ``authors`` is given it overrides ``fields['author']``.
    ``files`` is a list of ``{key, name}`` selections; ``None`` copies every
    file from every source and ``[]`` copies none.  ``ai_options`` toggles the
    AI categories (``translate``/``summary``/``chat``/``interpret``/
    ``annotations``/``pdf_notes``), all on by default.

    Copies happen before trashing, so a failure leaves the sources intact and
    the merge can be re-run.
    """
    key_list = _normalise_keys(keys)
    for key in key_list:
        if not repo.exists(key):
            raise DuplicateMergeError(f"Paper not found: {key}")
    _ensure_same_group(repo, key_list)

    clean = _clean_fields(fields)
    if authors is not None:
        clean["author"] = format_authors(from_payload(authors))

    if not (entry_type or "").strip():
        entry_type = _dominant_entry_type(repo, key_list)
    entry_type = (entry_type or "article").strip()

    base_key = (desired_key or "").strip()
    base = (
        finalize_key(base_key)
        if base_key
        else build_key(surname_of(clean.get("author", "")), year_of(clean), clean.get("title", ""))
    )
    new_key = repo.resolve_unique_paper_key(base or "merged")
    # Resolve the file selection before creating anything, so a stale selection
    # cannot leave an empty merged paper behind.
    available, chosen = _resolve_file_selection(repo, key_list, files)
    if not repo.save_fields(new_key, entry_type, clean, overwrite=False):
        raise DuplicateMergeError(f"Could not create merged paper: {new_key}")

    # Carry every source's associated URLs onto the merged record, keeping the
    # URL chosen in the editor as the primary one.
    source_urls: list[str] = [clean.get("url") or ""]
    for key in key_list:
        rec = repo.load(key)
        if rec is not None:
            source_urls.extend(rec.urls)
    merged_urls = normalize_urls(source_urls)
    if merged_urls:
        repo.set_urls(new_key, merged_urls)

    errors: list[str] = []
    file_stats, file_map = _copy_files(repo, new_key, chosen, available, errors)
    notes_merged = _merge_notes(repo, key_list, new_key, errors)
    merged_labels = _merge_labels(repo, key_list, new_key, errors)
    _merge_meta(repo, key_list, new_key, errors)
    ai_counts = _merge_ai(repo, key_list, new_key, file_map, ai_options, errors)

    trashed: list[dict] = []
    for key in key_list:
        try:
            trash_key = repo.trash.trash_paper(key)
        except OSError as exc:
            errors.append(f"{key}: could not trash ({exc})")
            continue
        if trash_key:
            trashed.append({"key": key, "trash_key": trash_key})

    return {
        "key": new_key,
        "entry_type": entry_type,
        "fields": clean,
        "trashed": trashed,
        "files": file_stats,
        "ai": ai_counts,
        "labels": merged_labels,
        "notes_merged": notes_merged,
        "errors": errors,
    }


def _ensure_auto_mergeable(repo, keys: list[str]) -> None:
    """Reject groups that must be reviewed before an automatic merge.

    A group is safe to merge without a per-field review when the scan did not
    flag it: a ``warnings`` entry means a shared identifier is contradicted by
    the member titles.  Low-confidence title+year groups without warnings are
    accepted.
    """
    group = _find_group_for(repo, keys[0])
    if group is None:
        raise DuplicateMergeError("Not a duplicate group: " + ", ".join(keys))

    group_keys = {member["key"] for member in group["members"]}
    stray = [key for key in keys if key not in group_keys]
    if stray:
        raise DuplicateMergeError("Not in the same duplicate group: " + ", ".join(stray))
    if group.get("warnings"):
        raise DuplicateMergeError(
            "This group needs review before merging: " + " ".join(group["warnings"])
        )


def merge_suggested_groups(repo, key_lists: list[list[str]]) -> list[dict]:
    """Merge several groups that need no review using their suggested values.

    Each group is validated first, then merged with the editor's defaults
    (every file, every AI category).  A failing group is reported and does not
    stop the others; its sources stay in place.
    """
    results: list[dict] = []
    for raw_keys in key_lists:
        try:
            keys = _normalise_keys(raw_keys)
            _ensure_auto_mergeable(repo, keys)
            suggested = build_merge_preview(repo, keys)["suggested"]
            merged = merge_papers(
                repo,
                keys,
                suggested["entry_type"],
                suggested["fields"],
            )
            results.append(
                {
                    "keys": keys,
                    "key": merged["key"],
                    "trashed": merged["trashed"],
                    "files": merged["files"],
                    "ai": merged["ai"],
                    "errors": merged["errors"],
                }
            )
        except DuplicateMergeError as exc:
            results.append({"keys": list(raw_keys), "error": str(exc)})
    return results


def _dominant_entry_type(repo, keys: list[str]) -> str:
    counts: Counter[str] = Counter()
    for key in keys:
        rec = repo.load(key)
        if rec and rec.entry_type:
            counts[rec.entry_type] += 1
    return counts.most_common(1)[0][0] if counts else "article"


def _resolve_file_selection(repo, keys, selection) -> tuple[dict, list[tuple[str, str]]]:
    """Validate the requested files and return ``(available, chosen)``.

    Raises :class:`DuplicateMergeError` for a source that is not part of the
    merge or a file that does not exist, before anything is written.
    """
    available = {key: {f["name"]: f for f in repo.list_files(key)} for key in keys}

    if selection is None:
        return available, [(key, name) for key in keys for name in available[key]]

    chosen: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in selection:
        if not isinstance(item, dict):
            raise DuplicateMergeError("files entries must be {key, name} objects")
        source_key = (item.get("key") or "").strip()
        name = (item.get("name") or "").strip()
        if source_key not in available:
            raise DuplicateMergeError(f"File source is not in the merge: {source_key}")
        if name not in available[source_key]:
            raise DuplicateMergeError(f"File not found: {source_key}/{name}")
        if (source_key, name) in seen:
            continue
        seen.add((source_key, name))
        chosen.append((source_key, name))
    return available, chosen


def _copy_files(repo, new_key, chosen, available, errors) -> tuple[dict, dict]:
    """Copy the resolved selection into *new_key*.

    Returns ``(stats, file_map)`` where ``file_map`` maps
    ``(source_key, source_name)`` to the target filename (so annotations can
    follow a file that was renamed or deduplicated by content).
    """
    stats = {"copied": 0, "skipped": 0}
    file_map: dict[tuple[str, str], str] = {}

    for source_key, name in chosen:
        info = available[source_key][name]
        source = repo.files_dir(source_key) / name
        if not source.is_file():
            continue
        try:
            with source.open("rb") as handle:
                result = repo.files.save_stream(
                    new_key,
                    name,
                    handle,
                    display_name=info.get("display_name") or name,
                    description=info.get("description") or None,
                )
        except FileConflictError as exc:
            file_map[(source_key, name)] = exc.existing_file
            stats["skipped"] += 1
        except (OSError, ValueError) as exc:
            errors.append(f"{source_key}/{name}: {exc}")
        else:
            file_map[(source_key, name)] = result["name"]
            stats["copied"] += 1

    return stats, file_map


def _merge_notes(repo, keys, new_key, errors) -> bool:
    combined = ""
    for key in keys:
        path = repo.notes_file(key)
        if not path.exists():
            continue
        text = path.read_text(encoding="utf-8").strip()
        if not text or text in combined:
            continue
        combined = f"{combined.rstrip()}\n\n{text}" if combined else text
    if not combined:
        return False
    try:
        repo.save_notes(new_key, combined + "\n")
        return True
    except OSError as exc:
        errors.append(f"notes: {exc}")
        return False


def _merge_labels(repo, keys, new_key, errors) -> list[str]:
    existing: set[str] = set()
    merged: list[str] = []
    for key in keys:
        for label in repo.get_paper_labels(key):
            if label in existing:
                continue
            try:
                if repo.add_paper_label(new_key, label):
                    existing.add(label)
                    merged.append(label)
                elif label not in repo.get_paper_labels(new_key):
                    errors.append(
                        f"label {label!r}: not in the library's label list"
                    )
            except (OSError, RuntimeError) as exc:
                errors.append(f"label {label!r}: {exc}")
    return merged


def _merge_meta(repo, keys, new_key, errors) -> None:
    stars: list[str] = []
    added: list[str] = []
    read: list[str] = []
    for key in keys:
        rec = repo.load(key)
        if rec is None:
            continue
        if rec.star:
            stars.append(rec.star)
        if rec.added_at:
            added.append(rec.added_at)
        if rec.last_read_at:
            read.append(rec.last_read_at)

    meta: dict[str, str] = {}
    if added:
        meta["added_at"] = min(added)
    if read:
        meta["last_read_at"] = max(read)
    if meta:
        try:
            repo.update_meta(new_key, meta)
        except OSError as exc:
            errors.append(f"meta: {exc}")
    if stars:
        try:
            repo.set_star(new_key, stars[0])
        except OSError as exc:
            errors.append(f"star: {exc}")


def _merge_annotation_blobs(first, second):
    """Union two ``{formatVersion, annotations: [...]}`` blobs."""
    if not first:
        return second
    if not second:
        return first

    merged = list(first.get("annotations") or [])
    seen = {_dedupe_signature(item) for item in merged}
    for item in second.get("annotations") or []:
        signature = _dedupe_signature(item)
        if signature in seen:
            continue
        seen.add(signature)
        merged.append(item)

    out = dict(first)
    out.setdefault("formatVersion", second.get("formatVersion", 1))
    out["annotations"] = merged
    return out


def _dedupe_signature(item) -> str:
    if isinstance(item, dict) and item.get("id"):
        return str(item["id"])
    return json.dumps(item, sort_keys=True, ensure_ascii=False, default=str)


def _merge_ai(repo, keys, new_key, file_map, options, errors) -> dict:
    options = options or {}

    def enabled(name: str) -> bool:
        return bool(options.get(name, True))

    sources: list[tuple[str, dict]] = []
    for key in keys:
        try:
            sources.append((key, repo.load_ai_data(key) or {}))
        except (OSError, ValueError):
            sources.append((key, {}))

    merged: dict = {}

    if enabled("translate"):
        for _, ai in sources:
            result = (ai.get("translate") or {}).get("result")
            if result:
                merged["translate"] = {"result": result}
                break

    if enabled("summary"):
        for _, ai in sources:
            result = (ai.get("summarize") or {}).get("result")
            if result:
                merged["summarize"] = {"result": result}
                break

    if enabled("interpret"):
        for _, ai in sources:
            result = ai.get("interpret")
            if result:
                merged["interpret"] = result
                break

    if enabled("chat"):
        messages: list = []
        seen: set[str] = set()
        strict = False
        for _, ai in sources:
            chat = ai.get("chat") or {}
            if chat.get("strict"):
                strict = True
            for message in chat.get("messages") or []:
                signature = _dedupe_signature(message)
                if signature in seen:
                    continue
                seen.add(signature)
                messages.append(message)
        if messages:
            merged["chat"] = {
                "messages": messages,
                "strict": strict,
                "updated_at": datetime.now(UTC).isoformat(),
            }

    if enabled("annotations"):
        annotations: dict = {}
        for key, ai in sources:
            for filename, blob in (ai.get("annotations") or {}).items():
                target = file_map.get((key, filename))
                if not target:
                    continue  # the file was not selected, so the notes have nothing to attach to
                annotations[target] = _merge_annotation_blobs(annotations.get(target), blob)
        if annotations:
            merged["annotations"] = annotations

    if enabled("pdf_notes"):
        notes: list = []
        seen: set[str] = set()
        for _, ai in sources:
            for note in ai.get("pdfNotes") or []:
                signature = _dedupe_signature(note)
                if signature in seen:
                    continue
                seen.add(signature)
                notes.append(note)
        if notes:
            merged["pdfNotes"] = notes

    if merged:
        try:
            repo.save_ai_data(new_key, merged)
        except (OSError, FileNotFoundError) as exc:
            errors.append(f"ai: {exc}")

    return {
        "translate": "translate" in merged,
        "summary": "summary" in merged,
        "interpret": "interpret" in merged,
        "chat": len(merged.get("chat", {}).get("messages") or []),
        "annotations": len(merged.get("annotations") or {}),
        "pdf_notes": len(merged.get("pdfNotes") or []),
    }
