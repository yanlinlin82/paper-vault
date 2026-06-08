from __future__ import annotations

import json
import os
import urllib.error
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, Form, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from paper_vault import __version__
from paper_vault.ai import chat_about_paper, summarize_paper, translate_title_abstract
from paper_vault.ai import check_config as ai_check_config
from paper_vault.downloader import download_paper_pdf
from paper_vault.lookup import lookup_id
from paper_vault.models import PaperRecord
from paper_vault.pdf_util import extract_text_from_pdf, find_pdf_file
from paper_vault.repository import PaperRepository
from paper_vault.url_utils import (
    doi_to_article_url,
    extract_id_from_url_or_fetch,
    fetch_page_metadata,
    fetch_page_metadata_detailed,
)

app = FastAPI(title="Paper Vault API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

DATA_DIR = Path(os.getenv("PAPER_VAULT_DATA_DIR", "/data")).resolve()
LOCAL_DATA_DIR = os.getenv("PAPER_VAULT_LOCAL_DATA_DIR", "")


def get_repo() -> PaperRepository:
    return PaperRepository(DATA_DIR)


def _record_to_dict(rec: PaperRecord, repo: PaperRepository) -> dict:
    fields = dict(rec.fields)
    # Backfill year from BibLaTeX date field if year is missing
    if not fields.get("year") and fields.get("date"):
        import re

        m = re.match(r"\d{4}", fields["date"])
        if m:
            fields["year"] = m.group()
    has_notes = repo.notes_file(rec.key).exists()
    # Check for translated title from AI data
    translated_title = None
    try:
        ai_data = repo.load_ai_data(rec.key)
        translate_result = ai_data.get("translate", {}).get("result", {})
        if isinstance(translate_result, dict) and translate_result.get("title"):
            translated_title = translate_result["title"]
    except Exception:
        pass
    return {
        "key": rec.key,
        "entry_type": rec.entry_type,
        **fields,
        "raw_bib": rec.raw_bib,
        "files": repo.list_files(rec.key),
        "labels": rec.labels,
        "star": rec.star,
        "has_notes": has_notes,
        "translated_title": translated_title,
        "added_at": rec.added_at,
        "last_read_at": rec.last_read_at,
    }


def _trashed_record_to_dict(rec: PaperRecord, repo: PaperRepository) -> dict:
    # Use the actual directory name (trash_key) for paths, since the
    # directory may have been renamed (e.g. "abc-1") if the original
    # bib key already existed in trash.
    trash_key = rec.directory.name
    attach_dir = repo.trash_dir / trash_key / "files"
    # Try to load file metadata from trash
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


@app.get("/api/papers")
def list_papers(
    query: str | None = Query(None),
    year: str | None = Query(None),
    entry_type: str | None = Query(None, alias="type"),
    author: str | None = Query(None),
    title: str | None = Query(None),
    label: str | None = Query(None),
    preset: str | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
) -> list[dict]:
    repo = get_repo()
    if date_from or date_to:
        records = repo.search_by_date_range(date_from=date_from, date_to=date_to)
    elif query or year or entry_type or author or title or label or preset:
        records = repo.search(
            query=query,
            year=year,
            entry_type=entry_type,
            author=author,
            title=title,
            label=label,
            preset=preset,
        )
    else:
        records = repo.iter_records()
    records.sort(key=lambda r: r.added_at or "", reverse=True)
    result = []
    for r in records:
        try:
            result.append(_record_to_dict(r, repo))
        except Exception:
            import logging

            logging.exception("Skipping corrupt paper %s", r.key)
            continue
    return result


@app.get("/api/papers/calendar")
def calendar_counts(year: int | None = Query(None)) -> dict:
    """Return a map of YYYY-MM-DD -> count for papers added on each day."""
    repo = get_repo()
    counts: dict[str, int] = {}
    for rec in repo.iter_records():
        if not rec.added_at:
            continue
        day = rec.added_at[:10]
        if year is not None and not day.startswith(str(year)):
            continue
        counts[day] = counts.get(day, 0) + 1
    return counts


@app.get("/api/papers/{key}")
def get_paper(key: str) -> dict | None:
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return None

    has_notes = repo.notes_file(key).exists()
    # Check for translated title from AI data
    translated_title = None
    try:
        ai_data = repo.load_ai_data(key)
        translate_result = ai_data.get("translate", {}).get("result", {})
        if isinstance(translate_result, dict) and translate_result.get("title"):
            translated_title = translate_result["title"]
    except Exception:
        pass
    return {
        "key": rec.key,
        "entry_type": rec.entry_type,
        **rec.fields,
        "raw_bib": rec.raw_bib,
        "files": repo.list_files(key),
        "labels": repo.get_paper_labels(key),
        "has_notes": has_notes,
        "translated_title": translated_title,
    }


@app.post("/api/papers/{key}/download")
def download_file(key: str):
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
    attach_dir = repo.files_dir(key)
    result = download_paper_pdf(entry, attach_dir)
    if result.get("status") == "ok":
        for f in result.get("files", []):
            repo.update_file_meta(
                key,
                f["name"],
                display_name="Full Text",
            )
    return result


@app.post("/api/papers/{key}/files")
async def upload_file(
    key: str,
    file: UploadFile,
    display_name: str = Form(None),
    description: str = Form(None),
):
    """Upload a file for a paper."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    data = await file.read()
    filename = file.filename or "file.pdf"
    repo.save_file(
        key,
        filename,
        data,
        display_name=display_name,
        description=description,
    )

    return {"status": "ok", "name": filename, "size": len(data)}


@app.get("/api/papers/{key}/files")
def list_files(key: str) -> list[dict]:
    repo = get_repo()
    return repo.list_files(key)


@app.get("/api/files/{key}/{filename:path}", response_model=None)
def serve_file(key: str, filename: str):
    repo = get_repo()
    files_dir = repo.files_dir(key)
    file_path = files_dir / filename
    if not file_path.exists() or not file_path.is_file():
        return JSONResponse({"error": "File not found"}, status_code=404)

    media_type = _guess_media_type(filename)
    return FileResponse(str(file_path), media_type=media_type)


@app.put("/api/papers/{key}/files/reorder", response_model=None)
def reorder_files(key: str, data: dict):
    """Reorder files. Expects ``{"ordered_names": ["a.pdf", "b.pdf", ...]}``."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    ordered_names = data.get("ordered_names", [])
    if not isinstance(ordered_names, list):
        return JSONResponse({"error": "ordered_names must be a list"}, status_code=400)

    return repo.reorder_files(key, ordered_names)


@app.put("/api/papers/{key}/files/{filename}", response_model=None)
def update_file(
    key: str,
    filename: str,
    data: dict,
) -> dict | JSONResponse:
    """Update file metadata (display_name, description)."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    display_name = data.get("display_name")
    description = data.get("description")
    result = repo.update_file_meta(
        key,
        filename,
        display_name=display_name,
        description=description,
    )
    if result is None:
        return JSONResponse({"error": "File not found"}, status_code=404)
    return result


@app.delete("/api/papers/{key}/files/{filename}")
def delete_file(key: str, filename: str) -> dict:
    """Delete a file and its metadata."""
    repo = get_repo()
    repo.delete_file(key, filename)
    return {"status": "ok"}


@app.post("/api/papers/lookup")
def lookup_paper(data: dict):
    """Look up metadata for a DOI/PMID/PMCID/arXiv ID or URL.

    If the input matches a known URL pattern (arxiv, doi.org, pubmed, pmc,
    etc.), the ID is extracted first, then looked up via the corresponding
    API.  Otherwise the raw input is treated as a direct ID.
    """
    raw = (data.get("id") or "").strip()
    if not raw:
        return JSONResponse({"error": "No ID provided"}, status_code=400)

    # 1. Try URL extraction first (no network), then fall back to HTML scraping
    url_result = extract_id_from_url_or_fetch(raw)
    if url_result:
        _, clean_id = url_result
    elif raw.startswith(("http://", "https://")):
        # URL entered but no ID could be extracted — offer fallback
        meta = fetch_page_metadata(raw)
        return {
            "url_fallback": True,
            "url": raw,
            "title": meta.title or "",
            "url_suggestion": (
                "This URL could not be matched to a known paper ID. "
                "You can still add it as a web page entry."
            ),
        }
    else:
        clean_id = raw  # treat raw input as a direct ID

    # 2. Look up the ID via CrossRef / PubMed / arXiv API
    try:
        entry = lookup_id(clean_id)
    except ValueError:
        # DOI/ID not recognized by CrossRef — try as URL fallback
        if clean_id.startswith("10."):
            article_url = doi_to_article_url(clean_id)
            if article_url:
                meta = fetch_page_metadata(article_url)
                return {
                    "url_fallback": True,
                    "url": article_url,
                    "title": meta.title or "",
                    "doi": clean_id,
                    "url_suggestion": (
                        "Could not find metadata for this DOI. "
                        "You can still add it as a web page entry."
                    ),
                }
        return JSONResponse(
            {
                "error": (
                    "Unrecognised ID format. Supported: DOI, arXiv ID, "
                    "PMID, PMCID, or a URL to one of these."
                )
            },
            status_code=400,
        )
    except urllib.error.HTTPError as exc:
        # API lookup failed — try URL fallback for DOIs
        if clean_id.startswith("10."):
            article_url = doi_to_article_url(clean_id)
            if article_url:
                meta = fetch_page_metadata(article_url)
                return {
                    "url_fallback": True,
                    "url": article_url,
                    "title": meta.title or "",
                    "doi": clean_id,
                    "url_suggestion": (
                        f"Metadata lookup failed (HTTP {exc.code}). "
                        "You can still add it as a web page entry."
                    ),
                }
        return JSONResponse(
            {"error": f"Lookup failed: HTTP {exc.code} ({exc.reason})"},
            status_code=502,
        )
    except Exception as exc:
        return JSONResponse({"error": f"Lookup failed: {exc}"}, status_code=502)

    result: dict = {
        "key": entry.key,
        "entry_type": entry.entry_type,
        **entry.fields,
        "raw_bib": entry.raw,
        "files": [],
        "has_notes": False,
    }

    # 3. Try to get richer metadata from the publisher's article page
    #    (e.g. description, keywords, open access status)
    if clean_id.startswith("10."):
        article_url = doi_to_article_url(clean_id)
        if article_url:
            meta, captcha = fetch_page_metadata_detailed(article_url)
            if captcha:
                result["requires_browser"] = True
                result["browser_url"] = article_url
                result["browser_message"] = (
                    "This site requires browser verification. "
                    "Open the link in your browser to complete the check."
                )
            elif meta.title:
                # Supplement CrossRef metadata with richer page metadata
                if meta.description and "abstract" not in result:
                    result["abstract"] = meta.description
                if meta.keywords and "keywords" not in result:
                    result["keywords"] = ", ".join(meta.keywords)
                if meta.is_open_access is not None and "is_open_access" not in result:
                    result["is_open_access"] = meta.is_open_access
                if meta.date_published and "year" in result:
                    result["date_published"] = meta.date_published

    return result


@app.post("/api/pages/extract")
def extract_page_metadata(data: dict):
    """Fetch a URL and extract metadata from its HTML.

    Used when adding a web page as a fallback entry.
    Returns title, description, keywords, and a generated BibTeX key.
    """
    url = (data.get("url") or "").strip()
    if not url:
        return JSONResponse({"error": "No URL provided"}, status_code=400)
    if not url.startswith(("http://", "https://")):
        return JSONResponse({"error": "Not a valid URL"}, status_code=400)

    meta = fetch_page_metadata(url)
    import re

    title = meta.title or url
    key = re.sub(r"[^a-z0-9_]", "", title.lower()[:40].replace(" ", "_"))
    if not key:
        key = "webpage"

    return {
        "title": title,
        "description": meta.description,
        "keywords": meta.keywords,
        "doi": meta.doi,
        "journal": meta.journal,
        "authors": meta.authors,
        "date_published": meta.date_published,
        "publisher": meta.publisher,
        "language": meta.language,
        "key": key,
        "url": url,
    }


@app.post("/api/papers")
def create_paper(data: dict):
    """Save a new paper from provided bib data.

    If the key already exists, a unique suffix (``-1``, ``-2``, ...) is
    appended automatically to avoid overwriting an existing paper.
    """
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

    # Deduplicate key if already exists
    original_key = key
    counter = 1
    while repo.exists(key):
        key = f"{original_key}-{counter}"
        counter += 1

    if key != original_key:
        entry.key = key
        # Update the key in the raw BibTeX string:
        #   @type{oldkey,  -->  @type{newkey,
        entry.raw = entry.raw.replace(f"{{{original_key},", f"{{{key},", 1)

    repo.save_entry(entry)

    # Optionally download PDF
    if data.get("download_pdf"):
        doi = fields.get("doi", "")
        if doi:
            try:
                files_dir = repo.files_dir(key)
                files_dir.mkdir(parents=True, exist_ok=True)
                download_paper_pdf(entry, files_dir)
            except Exception:
                pass

    return {
        "key": key,
        "entry_type": entry_type,
        **fields,
        "raw_bib": entry.raw,
        "files": repo.list_files(key),
        "has_notes": False,
    }


@app.put("/api/papers/{key}", response_model=None)
def update_paper(key: str, data: dict) -> dict | JSONResponse:
    """Update an existing paper's fields (title, author, year, etc.).

    Accepts ``entry_type`` and ``fields`` (key-value pairs of BibTeX fields).
    The raw bib entry is regenerated automatically.
    """
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    entry_type = (data.get("entry_type") or "").strip() or rec.entry_type
    fields = data.get("fields", {})
    if not isinstance(fields, dict):
        return JSONResponse({"error": "fields must be a dict"}, status_code=400)

    # Merge with existing fields (only override provided keys)
    merged = dict(rec.fields)
    merged.update(fields)
    # Remove empty values
    merged = {k: v for k, v in merged.items() if v}

    repo.save_fields(key, entry_type=entry_type, fields=merged, overwrite=True)

    # Reload to get fresh data
    updated = repo.load(key)
    if updated is None:
        return JSONResponse({"error": "Failed to reload paper"}, status_code=500)

    return {
        "key": updated.key,
        "entry_type": updated.entry_type,
        **updated.fields,
        "raw_bib": updated.raw_bib,
        "files": repo.list_files(key),
        "has_notes": False,
    }


# ── Labels API ────────────────────────────────────────────────


@app.get("/api/labels")
def list_labels() -> list[dict]:
    repo = get_repo()
    return [{"name": li.name, "count": li.count} for li in repo.list_labels()]


@app.post("/api/labels")
def create_label(data: dict) -> dict:
    name = (data.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Label name required"}, status_code=400)
    if name == "starred":
        return JSONResponse({"error": "'starred' is a reserved label"}, status_code=400)
    repo = get_repo()
    ok = repo.create_label(name)
    if not ok:
        return JSONResponse({"error": f"Label '{name}' already exists"}, status_code=409)
    return {"status": "ok", "name": name}


@app.post("/api/labels/rename")
def rename_label(data: dict) -> dict:
    """Rename a label. Both names in body to support special characters."""
    old_name = (data.get("name") or "").strip()
    new_name = (data.get("new_name") or "").strip()
    if not old_name or not new_name:
        return JSONResponse({"error": "Both 'name' and 'new_name' required"}, status_code=400)
    repo = get_repo()
    ok = repo.rename_label(old_name, new_name)
    if not ok:
        return JSONResponse(
            {"error": f"Cannot rename: '{old_name}' not found or '{new_name}' already exists"},
            status_code=409,
        )
    return {"status": "ok", "old_name": old_name, "name": new_name}


@app.post("/api/labels/delete")
def delete_label(data: dict) -> dict:
    """Delete a label. Label name in body to support special characters."""
    name = (data.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "Label name required"}, status_code=400)
    repo = get_repo()
    ok = repo.delete_label(name)
    if not ok:
        return JSONResponse({"error": f"Label '{name}' not found"}, status_code=404)
    return {"status": "ok"}


@app.post("/api/papers/{key}/labels")
def set_paper_labels(key: str, data: dict) -> dict:
    """Set the labels for a paper (replaces all existing labels)."""
    labels = data.get("labels", [])
    if not isinstance(labels, list):
        return JSONResponse({"error": "labels must be a list"}, status_code=400)
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    # Remove all current labels
    for lbl in rec.labels:
        repo.remove_paper_label(key, lbl)
    # Add new labels
    for lbl in labels:
        repo.add_paper_label(key, lbl)
    return {"status": "ok", "labels": labels}


@app.post("/api/papers/{key}/labels/{label}")
def add_paper_label(key: str, label: str) -> dict:
    """Add a single label to a paper."""
    if label == "starred":
        return JSONResponse({"error": "'starred' is a reserved name"}, status_code=400)
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    # Auto-create the label if it doesn't exist yet
    repo.create_label(label)
    ok = repo.add_paper_label(key, label)
    if not ok:
        return JSONResponse(
            {"error": f"Label '{label}' already applied"},
            status_code=409,
        )
    return {"status": "ok", "labels": repo.get_paper_labels(key)}


@app.delete("/api/papers/{key}/labels/{label}")
def remove_paper_label(key: str, label: str) -> dict:
    """Remove a single label from a paper."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    ok = repo.remove_paper_label(key, label)
    if not ok:
        return JSONResponse({"error": f"Label '{label}' not applied"}, status_code=404)
    return {"status": "ok", "labels": repo.get_paper_labels(key)}


# ── Star API ─────────────────────────────────────────────────


@app.post("/api/papers/{key}/star")
def set_star(key: str, data: dict) -> dict:
    """Set the star color for a paper."""
    color = data.get("color", "yellow")
    valid_colors = {"yellow", "orange", "red", "purple", "blue", "green"}
    if color not in valid_colors:
        return JSONResponse(
            {"error": f"Invalid star color. Must be one of: {', '.join(sorted(valid_colors))}"},
            status_code=400,
        )
    repo = get_repo()
    ok = repo.set_star(key, color)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"status": "ok", "star": color}


@app.delete("/api/papers/{key}/star")
def remove_star(key: str) -> dict:
    """Remove the star from a paper."""
    repo = get_repo()
    ok = repo.remove_star(key)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"status": "ok", "star": None}


@app.get("/api/stats")
def get_stats() -> dict:
    import re

    repo = get_repo()
    records = repo.iter_records()

    total = len(records)
    by_type: dict[str, int] = {}
    by_year: dict[str, int] = {}
    starred = 0

    for rec in records:
        t = rec.entry_type or "unknown"
        by_type[t] = by_type.get(t, 0) + 1

        y = rec.fields.get("year", "") or ""
        if not y:
            date = rec.fields.get("date", "")
            m = re.match(r"\d{4}", date)
            if m:
                y = m.group()
            else:
                y = "unknown"
        by_year[y] = by_year.get(y, 0) + 1

        if rec.star:
            starred += 1

    return {
        "total": total,
        "by_type": by_type,
        "by_year": by_year,
        "starred": starred,
    }


@app.post("/api/papers/{key}/touch")
def touch_paper(key: str):
    """Mark a paper as recently read."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    try:
        repo.update_last_read(key)
    except PermissionError:
        # meta.json may be owned by a different user (e.g., Docker as root)
        pass
    return {"status": "ok"}


@app.post("/api/papers/{key}/trash")
def trash_paper(key: str):
    """Move a paper to trash."""
    repo = get_repo()
    trash_key = repo.trash_paper(key)
    if trash_key is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"status": "ok", "key": trash_key}


@app.post("/api/trash/{key}/restore")
def restore_paper(key: str):
    """Restore a paper from trash."""
    repo = get_repo()
    new_key = repo.restore_paper(key)
    if new_key is None:
        return JSONResponse({"error": "Paper not found in trash"}, status_code=404)
    return {"status": "ok", "key": new_key}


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
    result = []
    for r in records:
        try:
            result.append(_trashed_record_to_dict(r, repo))
        except Exception:
            import logging

            logging.exception("Skipping corrupt trash paper %s", r.key)
            continue
    return result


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
    """Load annotations for a PDF file."""
    repo = get_repo()
    files_dir = repo.files_dir(key)
    ann_path = files_dir / f"{filename}.annotations.json"
    if not ann_path.exists():
        return {"formatVersion": 1, "annotations": []}
    try:
        data = json.loads(ann_path.read_text(encoding="utf-8"))
        return data
    except (json.JSONDecodeError, OSError):
        return {"formatVersion": 1, "annotations": []}


@app.put("/api/annotations/{key}/{filename:path}")
def save_annotations(key: str, filename: str, data: dict):
    """Save annotations for a PDF file."""
    repo = get_repo()
    files_dir = repo.files_dir(key)
    files_dir.mkdir(parents=True, exist_ok=True)
    ann_path = files_dir / f"{filename}.annotations.json"
    ann_path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    return {"status": "ok"}


@app.delete("/api/annotations/{key}/{filename:path}")
def delete_annotations(key: str, filename: str):
    """Delete annotations file for a PDF file."""
    repo = get_repo()
    files_dir = repo.files_dir(key)
    ann_path = files_dir / f"{filename}.annotations.json"
    if ann_path.exists():
        ann_path.unlink()
    return {"status": "ok"}


@app.get("/api/papers/{key}/notes")
def get_notes(key: str):
    """Load notes markdown for a paper."""
    repo = get_repo()
    notes_path = repo.notes_file(key)
    if not notes_path.exists():
        # Back-compat: when notes was stored inside files/
        old = repo.files_dir(key) / "notes.md"
        if old.exists():
            try:
                return {"content": old.read_text(encoding="utf-8")}
            except OSError:
                pass
        return {"content": ""}
    try:
        content = notes_path.read_text(encoding="utf-8")
        return {"content": content}
    except OSError:
        return {"content": ""}


@app.put("/api/papers/{key}/notes")
def save_notes(key: str, data: dict):
    """Save notes markdown for a paper."""
    repo = get_repo()
    notes_path = repo.notes_file(key)
    notes_path.parent.mkdir(parents=True, exist_ok=True)
    # Clean up old location if present
    old = repo.files_dir(key) / "notes.md"
    if old.exists():
        old.unlink()
    content = data.get("content", "")
    notes_path.write_text(content, encoding="utf-8")
    return {"status": "ok"}


@app.get("/api/config")
def get_config() -> dict:
    """Return frontend-relevant configuration values."""
    return {
        "localDataDir": str(DATA_DIR),
        "localDataDirHost": LOCAL_DATA_DIR,
        "version": __version__,
    }


# ── AI endpoints ──────────────────────────────────────────────────


@app.get("/api/ai/config")
def ai_config() -> dict:
    """Check whether DeepSeek is configured (no key leak)."""
    return ai_check_config()


class TranslateRequest(BaseModel):
    key: str
    title: str
    abstract: str
    target_lang: str = "Chinese"


@app.post("/api/ai/translate")
def ai_translate(req: TranslateRequest) -> dict:
    """Translate paper title and abstract, and persist result."""
    repo = get_repo()
    try:
        result = translate_title_abstract(req.title, req.abstract, target_lang=req.target_lang)
        repo.save_ai_data(
            req.key,
            {"translate": {"result": result, "updated_at": datetime.now(UTC).isoformat()}},
        )
        return result
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=502)


class BatchTranslateRequest(BaseModel):
    keys: list[str]
    target_lang: str = "Chinese"


@app.post("/api/ai/translate-batch")
def ai_translate_batch(req: BatchTranslateRequest) -> dict:
    """Batch translate papers by keys, looking up data from the repository."""
    repo = get_repo()
    results: list[dict] = []
    errors: list[dict] = []
    for key in req.keys:
        rec = repo.load(key)
        if rec is None:
            errors.append({"key": key, "error": "Paper not found"})
            continue
        title = rec.fields.get("title", "")
        abstract = rec.fields.get("abstract", "")
        if not title and not abstract:
            errors.append({"key": key, "error": "No title or abstract to translate"})
            continue
        try:
            result = translate_title_abstract(title, abstract, target_lang=req.target_lang)
            repo.save_ai_data(
                key,
                {"translate": {"result": result, "updated_at": datetime.now(UTC).isoformat()}},
            )
            results.append(
                {
                    "key": key,
                    "title": result.get("title", ""),
                    "abstract": result.get("abstract", ""),
                }
            )
        except RuntimeError as exc:
            errors.append({"key": key, "error": str(exc)})
    return {"results": results, "errors": errors}


class SummarizeRequest(BaseModel):
    key: str
    title: str
    abstract: str = ""
    content: str = ""


@app.post("/api/ai/summarize")
def ai_summarize(req: SummarizeRequest) -> dict:
    """Generate a structured summary and persist result.

    If no explicit content is provided, tries to extract text from
    the paper's PDF file automatically.
    """
    repo = get_repo()
    try:
        content = req.content
        if not content:
            files_dir = repo.files_dir(req.key)
            pdf_file = find_pdf_file(files_dir)
            if pdf_file:
                content = extract_text_from_pdf(pdf_file)
        summary = summarize_paper(req.title, req.abstract, content)
        repo.save_ai_data(
            req.key,
            {"summary": {"result": summary, "updated_at": datetime.now(UTC).isoformat()}},
        )
        return {"summary": summary}
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=502)


class ChatRequest(BaseModel):
    key: str
    title: str
    abstract: str = ""
    history: list[dict[str, str]] = []
    question: str


@app.post("/api/ai/chat")
def ai_chat(req: ChatRequest) -> dict:
    """Answer a follow-up question and persist conversation."""
    repo = get_repo()
    try:
        answer = chat_about_paper(req.title, req.abstract, req.history, req.question)
        # Build full message list including new question and answer
        all_messages = list(req.history)
        all_messages.append({"role": "user", "content": req.question})
        all_messages.append({"role": "assistant", "content": answer})
        repo.save_ai_data(
            req.key,
            {
                "chat": {
                    "messages": all_messages,
                    "updated_at": datetime.now(UTC).isoformat(),
                }
            },
        )
        return {"answer": answer}
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=502)


@app.get("/api/ai/data/{key}")
def ai_data(key: str) -> dict:
    """Load persisted AI data for a paper."""
    repo = get_repo()
    return repo.load_ai_data(key)


def _guess_media_type(filename: str) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return {
        "pdf": "application/pdf",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "gif": "image/gif",
    }.get(ext, "application/octet-stream")
