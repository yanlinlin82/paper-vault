from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import FastAPI, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from paper_vault.downloader import download_paper_pdf
from paper_vault.lookup import lookup_id
from paper_vault.models import PaperRecord
from paper_vault.repository import PaperRepository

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


def _record_to_dict(rec: PaperRecord, repo: PaperRepository) -> dict:
    return {
        "key": rec.key,
        "entry_type": rec.entry_type,
        **rec.fields,
        "raw_bib": rec.raw_bib,
        "attachments": repo.list_attachments(rec.key),
    }


def _trashed_record_to_dict(rec: PaperRecord, repo: PaperRepository) -> dict:
    attach_dir = repo.trash_dir / rec.key / "attachments"
    files: list[dict] = []
    if attach_dir.exists():
        for item in sorted(attach_dir.iterdir()):
            if item.is_file():
                files.append({"name": item.name, "size": item.stat().st_size})
    return {
        "key": rec.key,
        "entry_type": rec.entry_type,
        **rec.fields,
        "raw_bib": rec.raw_bib,
        "attachments": files,
    }


@app.get("/api/papers")
def list_papers(
    query: str | None = Query(None),
    year: str | None = Query(None),
    author: str | None = Query(None),
    title: str | None = Query(None),
) -> list[dict]:
    repo = get_repo()
    if query or year or author or title:
        records = repo.search(query=query, year=year, author=author, title=title)
    else:
        records = repo.iter_records()
    return [_record_to_dict(r, repo) for r in records]


@app.get("/api/papers/{key}")
def get_paper(key: str) -> dict | None:
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return None

    return {
        "key": rec.key,
        "entry_type": rec.entry_type,
        **rec.fields,
        "raw_bib": rec.raw_bib,
        "attachments": repo.list_attachments(key),
    }


@app.post("/api/papers/{key}/download")
def download_attachment(key: str):
    """Try to download the full-text PDF for a paper."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    from paper_vault.bibtex import BibEntry

    entry = BibEntry(
        entry_type=rec.entry_type,
        key=rec.key,
        fields=rec.fields,
        raw=rec.raw_bib,
    )
    attach_dir = repo.attachments_dir(key)
    result = download_paper_pdf(entry, attach_dir)
    return result


@app.post("/api/papers/{key}/attachments")
async def upload_attachment(key: str, file: UploadFile):
    """Upload an attachment file for a paper."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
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


@app.post("/api/papers/lookup")
def lookup_paper(data: dict):
    """Look up metadata for a DOI/PMID/PMCID/arXiv ID."""
    raw_id = (data.get("id") or "").strip()
    if not raw_id:
        return JSONResponse({"error": "No ID provided"}, status_code=400)
    try:
        entry = lookup_id(raw_id)
        return {
            "key": entry.key,
            "entry_type": entry.entry_type,
            **entry.fields,
            "raw_bib": entry.raw,
            "attachments": [],
        }
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"error": f"Lookup failed: {exc}"}, status_code=502)


@app.post("/api/papers")
def create_paper(data: dict):
    """Save a new paper from provided bib data."""
    key = (data.get("key") or "").strip()
    entry_type = (data.get("entry_type") or "").strip()
    fields = data.get("fields", {})
    raw_bib = (data.get("raw_bib") or "").strip()

    if not key or not raw_bib:
        return JSONResponse({"error": "key and raw_bib required"}, status_code=400)

    from paper_vault.bibtex import BibEntry

    entry = BibEntry(
        entry_type=entry_type or "article",
        key=key,
        fields=fields,
        raw=raw_bib,
    )

    repo = get_repo()
    repo.save_entry(entry)

    # Optionally download PDF
    if data.get("download_pdf"):
        doi = fields.get("doi", "")
        if doi:
            try:
                attach_dir = repo.attachments_dir(key)
                attach_dir.mkdir(parents=True, exist_ok=True)
                download_paper_pdf(entry, attach_dir)
            except Exception:
                pass

    return {
        "key": key,
        "entry_type": entry_type,
        **fields,
        "raw_bib": raw_bib,
        "attachments": repo.list_attachments(key),
    }


@app.get("/api/stats")
def get_stats() -> dict:
    repo = get_repo()
    records = repo.iter_records()

    total = len(records)
    by_type: dict[str, int] = {}
    by_year: dict[str, int] = {}

    for rec in records:
        t = rec.entry_type or "unknown"
        by_type[t] = by_type.get(t, 0) + 1

        y = rec.fields.get("year", "unknown")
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
    records = repo.iter_trashed_records()
    return [_trashed_record_to_dict(r, repo) for r in records]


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


@app.get("/api/annotations/{key}/{filename:path}")
def get_annotations(key: str, filename: str):
    """Load annotations for a PDF attachment."""
    repo = get_repo()
    attach_dir = repo.attachments_dir(key)
    ann_path = attach_dir / f"{filename}.annotations.json"
    if not ann_path.exists():
        return {"formatVersion": 1, "annotations": []}
    try:
        data = json.loads(ann_path.read_text(encoding="utf-8"))
        return data
    except (json.JSONDecodeError, OSError):
        return {"formatVersion": 1, "annotations": []}


@app.put("/api/annotations/{key}/{filename:path}")
def save_annotations(key: str, filename: str, data: dict):
    """Save annotations for a PDF attachment."""
    repo = get_repo()
    attach_dir = repo.attachments_dir(key)
    attach_dir.mkdir(parents=True, exist_ok=True)
    ann_path = attach_dir / f"{filename}.annotations.json"
    ann_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return {"status": "ok"}


@app.delete("/api/annotations/{key}/{filename:path}")
def delete_annotations(key: str, filename: str):
    """Delete annotations file for a PDF attachment."""
    repo = get_repo()
    attach_dir = repo.attachments_dir(key)
    ann_path = attach_dir / f"{filename}.annotations.json"
    if ann_path.exists():
        ann_path.unlink()
    return {"status": "ok"}


def _guess_media_type(filename: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return {
        "pdf": "application/pdf",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
    }.get(ext, "application/octet-stream")
