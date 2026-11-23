"""Trash lifecycle REST endpoints.

Extracted from ``api.py`` as part of the domain split. ``get_repo`` and
``get_inbox_store`` are imported lazily inside handlers so tests can keep
patching ``paper_vault.api`` names and so importing this module cannot create
a cycle with ``api.py`` (which includes the router).
"""

from __future__ import annotations

import json
import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse

trash_router = APIRouter(prefix="/api", tags=["trash"])


def _get_repo():
    from paper_vault.api import get_repo

    return get_repo()


def _get_inbox_store():
    from paper_vault.api import get_inbox_store

    return get_inbox_store()


def _trashed_record_to_dict(rec, repo) -> dict:
    trash_key = rec.directory.name
    attach_dir = repo.trash_dir / trash_key / "files"
    meta_path = repo.trash_dir / trash_key / "files.json"
    meta: dict[str, dict] = {}
    if meta_path.exists():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            pass
    files: list[dict] = []
    if attach_dir.exists():
        for item in sorted(attach_dir.iterdir()):
            if item.is_file():
                info = meta.get(item.name, {})
                files.append(
                    {
                        "name": item.name,
                        "size": item.stat().st_size,
                        "display_name": info.get("display_name", item.name),
                        "is_body": info.get("is_body", False),
                        "description": info.get("description", ""),
                    }
                )
    has_notes = (rec.directory / "notes.md").exists()
    return {
        "key": rec.key,
        "trash_key": trash_key,
        "entry_type": rec.entry_type,
        **rec.fields,
        "raw_bib": rec.raw_bib,
        "files": files,
        "labels": rec.labels,
        "star": rec.star,
        "has_notes": has_notes,
        "added_at": rec.added_at,
        "last_read_at": rec.last_read_at,
        "deleted_at": rec.deleted_at,
    }


@trash_router.post("/papers/{key}/trash")
def trash_paper(key: str):
    repo = _get_repo()
    rec = repo.load(key)
    trash_key = repo.trash_paper(key)
    if trash_key is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    # Permanently exclude the paper from inbox recommendations: a trashed
    # paper is never recommended again, even if later restored.
    if rec is not None:
        try:
            _get_inbox_store().add_excluded_ids(
                pmid=(rec.fields.get("pmid") or "").strip(),
                doi=(rec.fields.get("doi") or "").strip(),
                key=key,
            )
        except Exception:
            logging.exception("Failed to record excluded ids for trashed paper %s", key)
    return {"status": "ok", "key": trash_key}


@trash_router.post("/trash/{key}/restore")
def restore_paper(key: str):
    repo = _get_repo()
    new_key = repo.restore_paper(key)
    if new_key is None:
        return JSONResponse({"error": "Paper not found in trash"}, status_code=404)
    return {"status": "ok", "key": new_key}


@trash_router.get("/trash/stats")
def trash_stats() -> dict:
    repo = _get_repo()
    keys = repo.list_trashed_keys()
    return {"total": len(keys)}


@trash_router.delete("/trash/{key}")
def delete_paper_permanently(key: str):
    repo = _get_repo()
    try:
        ok = repo.delete_paper_permanently(key)
    except OSError:
        logging.exception(
            "Pre-delete snapshot failed for trashed paper %s; nothing deleted", key
        )
        return JSONResponse(
            {
                "error": (
                    "Could not back up the paper before deletion; "
                    "nothing was deleted"
                )
            },
            status_code=500,
        )
    if not ok:
        return JSONResponse({"error": "Paper not found in trash"}, status_code=404)
    return {"status": "ok"}


@trash_router.get("/trash")
def list_trashed_papers() -> list[dict]:
    repo = _get_repo()
    records = repo.iter_trashed_records()
    result = []
    for r in records:
        try:
            result.append(_trashed_record_to_dict(r, repo))
        except Exception:
            logging.exception("Skipping corrupt trash paper %s", r.key)
            continue
    return result


@trash_router.post("/trash/empty")
def empty_trash():
    repo = _get_repo()
    result = repo.empty_trash()
    return {
        "status": "ok" if result.ok else "partial",
        "deleted": result.deleted,
        "failed": result.failed,
    }
