"""File attachment, download and PDF import REST endpoints.

Extracted from ``api.py`` as part of the domain split. Names that tests patch
on ``paper_vault.api`` (``get_repo``, ``find_pdf_file``, ``download_paper_pdf``,
``set_download_cookies``, the file-URL signing helpers) are resolved through
``_api()`` at call time so those patches keep applying.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Form, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from paper_vault.bibtex import BibEntry
from paper_vault.file_manager import FileConflictError, UploadTooLarge
from paper_vault.paths import safe_join
from paper_vault.pdf_import import import_pdf as import_pdf_service
from paper_vault.pdf_util import (
    MAX_PAGE_TEXT_CHARS,
    extract_text_pages,
    parse_page_spec,
)

file_router = APIRouter(prefix="/api", tags=["files"])


def _api():
    from paper_vault import api

    return api


def _get_repo():
    return _api().get_repo()


#: Upper bound for one uploaded file, so a single request cannot exhaust
#: memory before the attachment is written.
_MAX_UPLOAD_BYTES = 256 * 1024 * 1024

#: Upper bound for one batch-download request. Each key may trigger a network
#: download, so an unbounded list could hold a request thread for hours.
_MAX_BATCH_DOWNLOAD_KEYS = 100


def _read_upload_limited(upload: UploadFile) -> bytes | None:
    """Read an upload, returning ``None`` when it exceeds the size budget."""
    limit = _MAX_UPLOAD_BYTES
    declared = getattr(upload, "size", None)
    if isinstance(declared, int) and declared > limit:
        return None
    data = upload.file.read(limit + 1)
    return None if len(data) > limit else data


#: Attachments whose content the browser may render inline. Everything else
#: (HTML, SVG, unknown types) is served as a download so an uploaded file
#: cannot execute script on the API origin.
_INLINE_FILE_EXTENSIONS = frozenset(
    {"pdf", "png", "jpg", "jpeg", "gif", "webp", "mp4", "txt", "md"}
)


def _is_inline_safe(filename: str) -> bool:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return ext in _INLINE_FILE_EXTENSIONS


def _guess_media_type(filename: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return {
        "pdf": "application/pdf",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
        "webp": "image/webp",
        "svg": "image/svg+xml",
        "mp4": "video/mp4",
        "md": "text/markdown",
        "txt": "text/plain",
        "html": "text/html",
        "htm": "text/html",
        "json": "application/json",
        "bib": "application/x-bibtex",
        "epub": "application/epub+zip",
        "zip": "application/zip",
        "gz": "application/gzip",
        "tar": "application/x-tar",
    }.get(ext, "application/octet-stream")


@file_router.post("/papers/{key}/download")
def download_file(key: str):
    api = _api()
    repo = api.get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    pdf_path = api.find_pdf_file(repo.files_dir(key))
    if pdf_path is not None:
        return FileResponse(pdf_path, media_type="application/pdf")
    # No existing PDF — build a BibEntry and try to download
    entry = BibEntry(
        entry_type=rec.entry_type,
        key=rec.key,
        fields=dict(rec.fields),
        raw=rec.raw_bib,
    )
    result = api.download_paper_pdf(entry, repo.files_dir(key))
    if result.get("status") == "ok":
        # Sync the index so has_pdf / file_count are up to date
        repo.db_index.sync_file_info(key, repo)
    return result


@file_router.get("/papers/{key}/pdf-text")
def get_pdf_text(key: str, max_chars: int = 8000, pages: str = ""):
    """Return plain text from the paper's PDF.

    ``pages`` accepts 1-based ranges such as ``1-3,7``; without it the whole
    document is read until ``max_chars`` is exhausted. Page markers
    (``[p.3]``) stay in the text so a reader can cite where a passage came
    from.
    """
    api = _api()
    repo = api.get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    pdf_path = api.find_pdf_file(repo.files_dir(key))
    if pdf_path is None:
        return JSONResponse(
            {"error": "This paper has no PDF file"}, status_code=404
        )
    try:
        ranges = parse_page_spec(pages)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    budget = min(max(max_chars, 500), MAX_PAGE_TEXT_CHARS)
    result = extract_text_pages(pdf_path, pages=ranges, max_chars=budget)
    result.update({"key": key, "file": pdf_path.name, "max_chars": budget})
    return result


class DownloadCookiesRequest(BaseModel):
    """Auth cookies captured from the Electron auth window."""

    url: str
    cookies: list[dict]


@file_router.post("/download-cookies")
def store_download_cookies(data: DownloadCookiesRequest):
    """Store cookies from the user's manual sign-in so the downloader can
    send them on the next download attempt.

    The Electron auth window returns the session cookies (including
    HttpOnly ones) after the user closes it; the renderer posts them here.
    """
    _api().set_download_cookies(data.url, data.cookies)
    return {"status": "ok"}


class BatchDownloadRequest(BaseModel):
    keys: list[str]


@file_router.post("/papers/batch-download")
def batch_download_pdfs(body: BatchDownloadRequest):
    if len(body.keys) > _MAX_BATCH_DOWNLOAD_KEYS:
        return JSONResponse(
            {
                "error": (
                    f"At most {_MAX_BATCH_DOWNLOAD_KEYS} keys per batch-download "
                    f"request (received {len(body.keys)})"
                )
            },
            status_code=400,
        )
    api = _api()
    repo = api.get_repo()
    results: dict[str, Any] = {}
    for key in body.keys:
        rec = repo.load(key)
        if rec is None:
            results[key] = {"status": "error", "message": "Paper not found"}
            continue
        pdf_path = api.find_pdf_file(repo.files_dir(key))
        if pdf_path is not None:
            results[key] = {"status": "ok", "message": "PDF already exists"}
            continue
        entry = BibEntry(
            entry_type=rec.entry_type,
            key=rec.key,
            fields=dict(rec.fields),
            raw=rec.raw_bib,
        )
        result = api.download_paper_pdf(entry, repo.files_dir(key))
        if result.get("status") == "ok":
            repo.db_index.sync_file_info(key, repo)
        results[key] = result
    return results


@file_router.post("/papers/{key}/files")
def upload_file(
    key: str,
    file: UploadFile,
    display_name: str | None = Form(None),
    description: str | None = Form(None),
):
    repo = _get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    try:
        # Stream the upload to disk so a large attachment is never held in
        # memory; the MD5 is computed while copying.
        result = repo.save_stream(
            key,
            file.filename or "file",
            file.file,
            size_limit=_MAX_UPLOAD_BYTES,
            display_name=display_name,
            description=description,
        )
        repo.db_index.sync_file_info(key, repo)
        return {
            "status": "ok",
            "name": result["name"],
            "md5": result["md5"],
            "was_renamed": result["was_renamed"],
            "size": result["size"],
        }
    except UploadTooLarge:
        return JSONResponse(
            {"error": f"File exceeds the {_MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit"},
            status_code=413,
        )
    except FileConflictError as e:
        return JSONResponse(
            {"status": "duplicate", "existing_file": e.existing_file, "md5": e.md5},
            status_code=409,
        )


@file_router.post("/papers/import-pdf")
def import_pdf_paper(file: UploadFile):
    """Import a PDF file as a new paper record."""
    api = _api()
    repo = api.get_repo()
    data = _read_upload_limited(file)
    if data is None:
        return JSONResponse(
            {"error": f"File exceeds the {_MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit"},
            status_code=413,
        )
    if not data:
        return JSONResponse({"error": "Empty file"}, status_code=400)
    if data.lstrip()[:4] != b"%PDF":
        return JSONResponse({"error": "Only PDF files are supported"}, status_code=400)
    filename = Path(file.filename or "paper.pdf").name
    try:
        result = import_pdf_service(repo, data, filename)
    except Exception as exc:  # noqa: BLE001 — surface any failure to the caller
        logging.exception("PDF import failed")
        return JSONResponse({"error": f"PDF import failed: {exc}"}, status_code=500)
    if result["record"] is None:
        return JSONResponse(
            {"error": "PDF import failed: record was not created"}, status_code=500
        )
    repo.db_index.sync_file_info(result["record"].key, repo)
    paper = api.to_api_dict(result["record"], repo)
    paper["import_source"] = result["source"]
    paper["import_title_matched"] = result["title_matched"]
    if result["file_error"]:
        paper["import_file_error"] = result["file_error"]
    return paper


@file_router.get("/papers/{key}/resources")
def get_paper_resources(key: str):
    """Unified resource metadata: files with annotation status."""
    repo = _get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    files = repo.list_files(key)
    ai_data = repo.load_ai_data(key)
    annotations_map = ai_data.get("annotations") or {}
    for f in files:
        f["has_annotations"] = f["name"] in annotations_map
    return {"key": key, "files": files}


@file_router.get("/papers/{key}/files")
def list_files(key: str):
    repo = _get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return repo.list_files(key)


@file_router.post("/files/{key}/{filename:path}/url")
def create_file_url(key: str, filename: str):
    """Mint a short-lived, path-scoped URL token for a direct file load."""
    api = _api()
    repo = api.get_repo()
    file_path = safe_join(repo.files_dir(key), filename)
    if not file_path.is_file():
        return JSONResponse({"error": "File not found"}, status_code=404)
    # Sign the same decoded path the auth middleware sees on the GET request.
    path = f"/api/files/{key}/{filename}"
    return {
        "token": api.mint_file_url_token(path),
        "expires_in": api._FILE_URL_TTL_SECONDS,
    }


@file_router.get("/files/{key}/{filename:path}")
def serve_file(key: str, filename: str):
    repo = _get_repo()
    file_path = safe_join(repo.files_dir(key), filename)
    if not file_path.is_file():
        return JSONResponse({"error": "File not found"}, status_code=404)
    media_type = _guess_media_type(filename)
    headers = {
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
    }
    if _is_inline_safe(filename):
        return FileResponse(file_path, media_type=media_type, headers=headers)
    return FileResponse(
        file_path,
        media_type=media_type,
        headers=headers,
        filename=Path(filename).name,
    )


@file_router.put("/papers/{key}/files/reorder")
def reorder_files(key: str, data: dict):
    repo = _get_repo()
    ordered = data.get("ordered_names", [])
    if not ordered:
        return JSONResponse({"error": "ordered_names required"}, status_code=400)
    return repo.reorder_files(key, ordered)


@file_router.put("/papers/{key}/files/{filename}")
def update_file(key: str, filename: str, data: dict):
    repo = _get_repo()
    result = repo.update_file_meta(
        key,
        filename,
        display_name=data.get("display_name"),
        description=data.get("description"),
    )
    if result is None:
        return JSONResponse({"error": "File not found"}, status_code=404)
    return result


@file_router.delete("/papers/{key}/files/{filename}")
def delete_file(key: str, filename: str):
    repo = _get_repo()
    ok = repo.delete_file(key, filename)
    if not ok:
        return JSONResponse({"error": "File not found"}, status_code=404)
    repo.db_index.sync_file_info(key, repo)
    return {"status": "ok"}
