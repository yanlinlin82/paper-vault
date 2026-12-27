"""Label and paper-label REST endpoints.

Extracted from ``api.py`` as part of the domain split. ``get_repo`` is
imported lazily inside handlers: that keeps ``paper_vault.api.get_repo``
patchable in tests and avoids a cycle with ``api.py`` (which includes this
router).
"""

from __future__ import annotations

import logging

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel

label_router = APIRouter(prefix="/api", tags=["labels"])


def _get_repo():
    from paper_vault.api import get_repo

    return get_repo()


class LabelRequest(BaseModel):
    label: str


class BatchLabelOp(BaseModel):
    key: str
    label: str
    action: str  # "add" or "remove"


class BatchLabelRequest(BaseModel):
    operations: list[BatchLabelOp]


@label_router.post("/papers/labels/batch")
def batch_label(body: BatchLabelRequest):
    """Apply multiple label add/remove operations atomically.

    Delegates to ``LabelManager.apply_batch``, which performs the whole,
    lock-protected read-modify-write of ``labels.json`` -- avoiding the
    concurrent read-modify-write race that individual parallel label
    calls can suffer -- and syncs the DB index for affected papers.
    """
    repo = _get_repo()
    results = repo.labels.apply_batch(body.operations)
    return {"results": results}


@label_router.get("/labels")
def list_labels():
    repo = _get_repo()
    return [
        {
            "name": lb.name,
            "count": lb.count,
            "color": lb.color,
            "count_with_sub": lb.count_with_sub,
            "text_color": lb.text_color,
        }
        for lb in repo.list_labels()
    ]


@label_router.post("/labels")
def create_label(data: dict):
    repo = _get_repo()
    name = (data.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "name is required"}, status_code=400)
    problems = repo.check_label_name(name)
    if problems:
        return JSONResponse({"error": "; ".join(problems)}, status_code=400)
    ok = repo.create_label(name)
    if not ok:
        return JSONResponse({"error": "Label already exists or invalid"}, status_code=409)
    return {"status": "ok"}


@label_router.post("/labels/rename")
def rename_label(data: dict):
    repo = _get_repo()
    old = (data.get("name") or "").strip()
    new = (data.get("new_name") or "").strip()
    if not old or not new:
        return JSONResponse({"error": "name and new_name are required"}, status_code=400)
    problems = repo.check_label_name(new)
    if problems:
        return JSONResponse({"error": "; ".join(problems)}, status_code=400)
    ok = repo.rename_label(old, new)
    if not ok:
        return JSONResponse(
            {"error": "Label not found or new name already exists"}, status_code=409
        )
    return {"status": "ok"}


@label_router.post("/labels/color")
def update_label_color(data: dict):
    """Set a label colour.

    ``target`` selects what the colour paints: ``"badge"`` (default) is the
    dot/badge colour, ``"text"`` is the paper-list row text colour of the
    papers carrying the label (see ``LabelManager.update_label_text_color``).
    """
    repo = _get_repo()
    name = (data.get("name") or "").strip()
    color = (data.get("color") or "").strip() or None
    target = (data.get("target") or "badge").strip()
    if not name:
        return JSONResponse({"error": "name is required"}, status_code=400)
    if target not in ("badge", "text"):
        return JSONResponse(
            {"error": "target must be 'badge' or 'text'"}, status_code=400
        )
    if target == "text":
        ok = repo.update_label_text_color(name, color)
    else:
        ok = repo.update_label_color(name, color)
    if not ok:
        return JSONResponse({"error": "Label not found"}, status_code=404)
    return {"status": "ok", "color": color, "target": target}


@label_router.post("/labels/delete")
def delete_label(data: dict):
    repo = _get_repo()
    name = (data.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "name is required"}, status_code=400)
    ok = repo.delete_label(name)
    if not ok:
        return JSONResponse({"error": "Label not found"}, status_code=404)
    return {"status": "ok"}


@label_router.post("/papers/{key}/labels")
def add_paper_label(key: str, data: LabelRequest):
    repo = _get_repo()
    logging.info("add_paper_label key=%s label=%s", key, data.label)
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    ok = repo.add_paper_label(key, data.label)
    if not ok:
        logging.warning("add_paper_label FAILED key=%s label=%s", key, data.label)
        return JSONResponse({"error": "Label not found or already applied"}, status_code=409)
    logging.info("add_paper_label SUCCESS key=%s label=%s", key, data.label)
    return {"labels": repo.get_paper_labels(key)}


@label_router.post("/papers/{key}/labels/remove")
def remove_paper_label(key: str, data: LabelRequest):
    repo = _get_repo()
    logging.info("remove_paper_label key=%s label=%s", key, data.label)
    ok = repo.remove_paper_label(key, data.label)
    if not ok:
        logging.warning("remove_paper_label FAILED key=%s label=%s", key, data.label)
        return JSONResponse({"error": "Label not applied"}, status_code=409)
    logging.info("remove_paper_label SUCCESS key=%s label=%s", key, data.label)
    return {"labels": repo.get_paper_labels(key)}
