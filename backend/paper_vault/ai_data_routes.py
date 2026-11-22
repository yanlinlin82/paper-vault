"""AI data, annotation, notes and inbox-note REST endpoints.

Extracted from ``api.py`` as part of the domain split. ``get_repo`` is
imported lazily so tests can keep patching ``paper_vault.api.get_repo`` and so
importing this module cannot create a cycle with ``api.py``.
"""

from __future__ import annotations

import time

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel

ai_data_router = APIRouter(prefix="/api", tags=["ai-data"])


def _get_repo():
    from paper_vault.api import get_repo

    return get_repo()


# ── Annotations ───────────────────────────────────────────────


@ai_data_router.get("/annotations/{key}/{filename}")
def get_annotations(key: str, filename: str):
    repo = _get_repo()
    ai_data = repo.load_ai_data(key)
    annotations = (ai_data.get("annotations") or {}).get(filename)
    if annotations is None:
        return {"formatVersion": 1, "annotations": []}
    return annotations


@ai_data_router.put("/annotations/{key}/{filename}")
def save_annotations(key: str, filename: str, data: dict):
    repo = _get_repo()

    def _mutate(ai_data: dict) -> None:
        ai_data.setdefault("annotations", {})[filename] = data

    repo.update_ai_data(key, _mutate)
    return {"status": "ok"}


@ai_data_router.delete("/annotations/{key}/{filename}")
def delete_annotations(key: str, filename: str):
    repo = _get_repo()
    annotations = repo.load_ai_data(key).get("annotations") or {}
    if filename not in annotations:
        return {"status": "ok"}

    def _mutate(ai_data: dict) -> None:
        ai_data.get("annotations", {}).pop(filename, None)

    repo.update_ai_data(key, _mutate)
    return {"status": "ok"}


# ── Notes ─────────────────────────────────────────────────────


@ai_data_router.get("/papers/{key}/notes")
def get_notes(key: str):
    repo = _get_repo()
    path = repo.notes_file(key)
    if not path.exists():
        return {"content": ""}
    return {"content": path.read_text(encoding="utf-8")}


@ai_data_router.put("/papers/{key}/notes")
def save_notes(key: str, data: dict):
    repo = _get_repo()
    content = data.get("content", "")
    try:
        repo.save_notes(key, content)
    except FileNotFoundError:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    except OSError as exc:
        return JSONResponse(
            {"error": f"Failed to save notes: {exc}"},
            status_code=500,
        )
    return {"status": "ok"}


# ── Inbox note ────────────────────────────────────────────────


@ai_data_router.get("/papers/{key}/inbox-note")
def get_inbox_note(key: str):
    """Get the inbox note for a paper (stored in ai-data.json)."""
    repo = _get_repo()
    ai_data = repo.load_ai_data(key)
    note = ai_data.get("inbox_note", "")
    return {"content": note}


@ai_data_router.put("/papers/{key}/inbox-note")
def save_inbox_note(key: str, data: dict):
    """Save the inbox note for a paper (stored in ai-data.json)."""
    repo = _get_repo()
    content = data.get("content", "")
    repo.save_ai_data(key, {"inbox_note": content})
    return {"status": "ok"}


# ── AI data and PDF notes ─────────────────────────────────────


@ai_data_router.get("/ai/data/{key}")
def ai_data(key: str):
    repo = _get_repo()
    return repo.load_ai_data(key)


class PdfNoteRequest(BaseModel):
    key: str
    pageNumber: int
    selectedText: str
    translatedText: str


@ai_data_router.post("/ai/pdf-note")
def ai_pdf_note(req: PdfNoteRequest):
    repo = _get_repo()
    created: dict = {}

    def _mutate(ai_data: dict) -> None:
        notes = ai_data.setdefault("pdfNotes", [])
        created.update(
            {
                "id": f"pdf_note_{int(time.time() * 1000)}_{len(notes)}",
                "pageNumber": req.pageNumber,
                "selectedText": req.selectedText,
                "translatedText": req.translatedText,
                "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()),
            }
        )
        notes.append(created)

    repo.update_ai_data(req.key, _mutate)
    return created


class PdfNoteDeleteRequest(BaseModel):
    key: str
    noteId: str


@ai_data_router.post("/ai/pdf-note/delete")
def ai_pdf_note_delete(req: PdfNoteDeleteRequest):
    repo = _get_repo()

    def _mutate(ai_data: dict) -> None:
        ai_data["pdfNotes"] = [
            n for n in ai_data.get("pdfNotes", []) if n.get("id") != req.noteId
        ]

    repo.update_ai_data(req.key, _mutate)
    return {"status": "ok"}


class PdfNoteUpdateRequest(BaseModel):
    key: str
    noteId: str
    translatedText: str


@ai_data_router.post("/ai/pdf-note/update")
def ai_pdf_note_update(req: PdfNoteUpdateRequest):
    repo = _get_repo()

    def _mutate(ai_data: dict) -> None:
        for n in ai_data.get("pdfNotes", []):
            if n.get("id") == req.noteId:
                n["translatedText"] = req.translatedText
                break

    repo.update_ai_data(req.key, _mutate)
    return {"status": "ok"}
