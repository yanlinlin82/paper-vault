"""Library-wide duplicate detection and merge REST endpoints.

The scanner looks at every paper in the library (via the SQLite index when it
is ready) and reports groups that share a PMID, a normalized DOI, or a
distinctive title+year.

Merging is two steps:

- ``POST /api/papers/duplicates/plan`` returns each source's full fields,
  files and AI-data availability, plus a smart suggested result.
- ``POST /api/papers/duplicates/merge`` creates a **new** paper from the
  chosen fields, copies the selected files and AI data into it, then moves
  every source paper to the trash.

Two review aids sit beside merging: a group can be dismissed (“not a
duplicate”) and restored, and its identifiers can be resolved against their
external records to point at a wrong PMID/DOI and propose a correction before
any merge is attempted.

``_get_repo`` is imported lazily inside the handlers so tests can keep patching
``paper_vault.api`` names and so importing this module cannot create a cycle
with ``api.py`` (which includes the router).
"""

from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from paper_vault.dedup import (
    DuplicateMergeError,
    build_merge_preview,
    dismiss_group,
    find_duplicate_groups,
    merge_papers,
    merge_suggested_groups,
)
from paper_vault.dedup_verify import apply_correction, verify_group

dedup_router = APIRouter(prefix="/api", tags=["dedup"])

# Bound one request so a mis-selection cannot start an unbounded batch.
_MAX_BATCH_GROUPS = 200


def _get_repo():
    from paper_vault.api import get_repo

    return get_repo()


def _key_list(value) -> list[str] | None:
    """Return a validated list of key strings, or ``None`` when invalid."""
    if not isinstance(value, list) or not all(isinstance(k, str) for k in value):
        return None
    return value


@dedup_router.get("/papers/duplicates")
def list_duplicate_groups(include_dismissed: bool = False) -> dict:
    """Scan the library and return duplicate groups (high confidence first).

    Groups the user marked "not a duplicate" are hidden unless
    ``include_dismissed`` is true; the review UI uses that mode to restore one.
    """
    repo = _get_repo()
    # One scan; split so the count of dismissed groups is known even when the
    # dismissed ones themselves are not returned.
    scanned = find_duplicate_groups(repo, include_dismissed=True)
    dismissed_count = sum(1 for group in scanned if group.get("dismissed"))
    groups = [
        group
        for group in scanned
        if include_dismissed or not group.get("dismissed")
    ]
    return {
        "groups": groups,
        "group_count": len(groups),
        "paper_count": sum(len(group["members"]) for group in groups),
        "dismissed_count": dismissed_count,
    }


@dedup_router.post("/papers/duplicates/dismiss")
def dismiss_duplicate_group(data: dict) -> dict:
    """Mark a detected group as "not a duplicate" so it stops being listed."""
    keys = _key_list(data.get("keys"))
    if keys is None:
        return JSONResponse({"error": "keys must be a list of paper keys"}, status_code=400)

    repo = _get_repo()
    try:
        entry = dismiss_group(repo, keys)
    except DuplicateMergeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    return {"dismissed": entry}


@dedup_router.post("/papers/duplicates/undismiss")
def undismiss_duplicate_group(data: dict) -> dict:
    """Restore a group that was marked "not a duplicate"."""
    keys = _key_list(data.get("keys"))
    if keys is None:
        return JSONResponse({"error": "keys must be a list of paper keys"}, status_code=400)

    repo = _get_repo()
    return {"undismissed": repo.dismissed.undismiss(keys)}


@dedup_router.post("/papers/duplicates/verify")
def verify_duplicate_group(data: dict) -> dict:
    """Resolve each member's identifiers and propose correction hints."""
    keys = _key_list(data.get("keys"))
    if keys is None:
        return JSONResponse({"error": "keys must be a list of paper keys"}, status_code=400)

    repo = _get_repo()
    try:
        return verify_group(repo, keys)
    except DuplicateMergeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


@dedup_router.post("/papers/duplicates/verify/apply")
def apply_duplicate_correction(data: dict) -> dict:
    """Apply one identifier correction suggested by ``/verify``."""
    key = data.get("key")
    if not isinstance(key, str) or not key.strip():
        return JSONResponse({"error": "key must be a paper key"}, status_code=400)

    field = data.get("field")
    if not isinstance(field, str):
        return JSONResponse({"error": "field must be a string"}, status_code=400)

    value = data.get("value", "")
    if value is not None and not isinstance(value, str):
        return JSONResponse({"error": "value must be a string"}, status_code=400)

    repo = _get_repo()
    try:
        return apply_correction(repo, key.strip(), field, value or "")
    except DuplicateMergeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


@dedup_router.post("/papers/duplicates/plan")
def duplicate_merge_plan(data: dict) -> dict:
    """Return every source's fields/files/AI data plus a suggested merge."""
    keys = _key_list(data.get("keys"))
    if keys is None:
        return JSONResponse({"error": "keys must be a list of paper keys"}, status_code=400)

    repo = _get_repo()
    try:
        return build_merge_preview(repo, keys)
    except DuplicateMergeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


@dedup_router.post("/papers/duplicates/merge-batch")
def merge_duplicate_batch(data: dict) -> dict:
    """Merge several groups that need no review using their suggested values."""
    groups = data.get("groups")
    if not isinstance(groups, list) or not groups:
        return JSONResponse(
            {"error": "groups must be a non-empty list of key lists"},
            status_code=400,
        )
    if len(groups) > _MAX_BATCH_GROUPS:
        return JSONResponse(
            {"error": f"at most {_MAX_BATCH_GROUPS} groups per batch"},
            status_code=400,
        )

    key_lists: list[list[str]] = []
    for item in groups:
        keys = _key_list(item)
        if keys is None:
            return JSONResponse(
                {"error": "each group must be a list of paper keys"},
                status_code=400,
            )
        key_lists.append(keys)

    repo = _get_repo()
    results = merge_suggested_groups(repo, key_lists)
    return {
        "results": results,
        "merged": sum(1 for result in results if result.get("key")),
        "failed": sum(1 for result in results if result.get("error")),
    }


@dedup_router.post("/papers/duplicates/merge")
def merge_duplicate_papers(data: dict) -> dict:
    """Create a new merged paper from ``fields``, then trash the sources."""
    keys = _key_list(data.get("keys"))
    if keys is None:
        return JSONResponse({"error": "keys must be a list of paper keys"}, status_code=400)

    fields = data.get("fields", {})
    if not isinstance(fields, dict):
        return JSONResponse({"error": "fields must be an object"}, status_code=400)

    files = data.get("files")
    if files is not None and not isinstance(files, list):
        return JSONResponse({"error": "files must be a list"}, status_code=400)

    ai_options = data.get("ai")
    if ai_options is not None and not isinstance(ai_options, dict):
        return JSONResponse({"error": "ai must be an object"}, status_code=400)

    authors = data.get("authors")
    if authors is not None and (
        not isinstance(authors, list)
        or not all(isinstance(item, (dict, str)) for item in authors)
    ):
        return JSONResponse(
            {"error": "authors must be a list of name objects or strings"},
            status_code=400,
        )

    entry_type = data.get("entry_type")
    if entry_type is not None and not isinstance(entry_type, str):
        return JSONResponse({"error": "entry_type must be a string"}, status_code=400)

    desired_key = data.get("key")
    if desired_key is not None and not isinstance(desired_key, str):
        return JSONResponse({"error": "key must be a string"}, status_code=400)

    repo = _get_repo()
    try:
        result = merge_papers(
            repo,
            keys,
            entry_type or "",
            fields,
            authors=authors,
            desired_key=desired_key,
            files=files,
            ai_options=ai_options,
        )
    except DuplicateMergeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)

    record = repo.load(result["key"])
    if record is not None:
        from paper_vault.api import to_api_dict

        result["paper"] = to_api_dict(record, repo)
    return result
