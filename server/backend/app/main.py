from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from .downloader import download_paper_pdf
from .repository import PaperRepository

app = FastAPI(title="Paper Vault API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

DATA_DIR = Path(os.getenv("PAPER_VAULT_DATA_DIR", "/data"))


def get_repo() -> PaperRepository:
    return PaperRepository(DATA_DIR)


@app.get("/api/papers")
def list_papers(
    query: str | None = Query(None),
    year: str | None = Query(None),
    author: str | None = Query(None),
    title: str | None = Query(None),
) -> list[dict]:
    repo = get_repo()
    if query or year or author or title:
        return repo.search(query=query, year=year, author=author, title=title)
    return repo.iter_records()


@app.get("/api/papers/{key}")
def get_paper(key: str) -> dict | None:
    repo = get_repo()
    entry = repo.load(key)
    if entry is None:
        return None

    return {
        "key": entry.key,
        "entry_type": entry.entry_type,
        **entry.fields,
        "raw_bib": entry.raw,
        "attachments": repo.list_attachments(key),
    }


@app.post("/api/papers/{key}/download")
def download_attachment(key: str):
    """Try to download the full-text PDF for a paper."""
    repo = get_repo()
    entry = repo.load(key)
    if entry is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    attach_dir = repo.attachments_dir(key)
    result = download_paper_pdf(entry, attach_dir)
    return result


@app.post("/api/papers/{key}/attachments")
async def upload_attachment(key: str, file: UploadFile):
    """Upload an attachment file for a paper."""
    repo = get_repo()
    entry = repo.load(key)
    if entry is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    data = await file.read()
    filename = file.filename or "attachment.pdf"
    repo.save_attachment(key, filename, data)

    return {"status": "ok", "name": filename, "size": len(data)}


@app.get("/api/papers/{key}/attachments")
def list_attachments(key: str) -> list[dict]:
    repo = get_repo()
    return repo.list_attachments(key)


@app.get("/api/attachments/{key}/{filename:path}", response_model=None)
def serve_attachment(key: str, filename: str):
    repo = get_repo()
    attach_dir = repo.attachments_dir(key)
    file_path = attach_dir / filename
    if not file_path.exists() or not file_path.is_file():
        return JSONResponse({"error": "File not found"}, status_code=404)

    media_type = _guess_media_type(filename)
    return FileResponse(str(file_path), media_type=media_type)


@app.get("/api/stats")
def get_stats() -> dict:
    repo = get_repo()
    records = repo.iter_records()

    total = len(records)
    by_type: dict[str, int] = {}
    by_year: dict[str, int] = {}

    for rec in records:
        t = rec.get("entry_type", "unknown")
        by_type[t] = by_type.get(t, 0) + 1

        y = rec.get("year", "unknown")
        by_year[y] = by_year.get(y, 0) + 1

    return {
        "total": total,
        "by_type": by_type,
        "by_year": by_year,
    }


@app.post("/api/papers/{key}/trash")
def trash_paper(key: str):
    """Move a paper to trash."""
    repo = get_repo()
    ok = repo.trash_paper(key)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"status": "ok"}


@app.post("/api/trash/{key}/restore")
def restore_paper(key: str):
    """Restore a paper from trash."""
    repo = get_repo()
    ok = repo.restore_paper(key)
    if not ok:
        return JSONResponse({"error": "Paper not found in trash"}, status_code=404)
    return {"status": "ok"}


@app.delete("/api/trash/{key}")
def delete_paper_permanently(key: str):
    """Permanently delete a paper from trash."""
    repo = get_repo()
    ok = repo.delete_paper_permanently(key)
    if not ok:
        return JSONResponse({"error": "Paper not found in trash"}, status_code=404)
    return {"status": "ok"}


@app.get("/api/trash")
def list_trashed_papers() -> list[dict]:
    repo = get_repo()
    return repo.iter_trashed_records()


@app.get("/api/trash/stats")
def trash_stats() -> dict:
    repo = get_repo()
    keys = repo.list_trashed_keys()
    return {"total": len(keys)}


@app.post("/api/trash/empty")
def empty_trash():
    """Permanently delete all trashed papers."""
    repo = get_repo()
    count = repo.empty_trash()
    return {"status": "ok", "deleted": count}


def _guess_media_type(filename: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return {
        "pdf": "application/pdf",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
    }.get(ext, "application/octet-stream")
