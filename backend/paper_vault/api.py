from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
import urllib.error
import uuid
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Form, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from paper_vault import __version__
from paper_vault.ai import (
    chat_about_paper,
    get_fulltext_for_key,
    summarize_paper,
    translate_text,
    translate_title_abstract,
)
from paper_vault.ai_routes import ai_router
from paper_vault.authors import (
    first_author_family,
    format_authors,
    from_payload,
    parse_authors,
    parse_name,
)
from paper_vault.bibtex import BibEntry, build_entry_text, parse_entries
from paper_vault.citation_routes import citation_router
from paper_vault.config import find_config_file, load_deepseek_config
from paper_vault.downloader import download_paper_pdf, set_download_cookies
from paper_vault.file_io import write_json
from paper_vault.file_manager import FileConflictError, UploadTooLarge
from paper_vault.inbox_store import InboxStore
from paper_vault.lookup import lookup_id
from paper_vault.models import PaperRecord
from paper_vault.paths import InvalidPathError, safe_join
from paper_vault.pdf_import import import_pdf as import_pdf_service
from paper_vault.pdf_util import find_pdf_file
from paper_vault.repository import PaperRepository, _validate_key, build_key, finalize_key
from paper_vault.url_utils import (
    ArticleMetadata,
    doi_to_article_urls,
    extract_id_from_url_or_fetch,
    fetch_page_metadata,
    fetch_page_metadata_detailed,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Eagerly initialise the repository and trigger index rebuild on startup."""
    print("  [startup] Initialising repository...", file=sys.stderr, flush=True)
    get_repo()
    print("  [startup] Repository ready, rebuild thread started.", file=sys.stderr, flush=True)
    yield
    # Shutdown: nothing to clean up currently


app = FastAPI(title="Paper Vault API", lifespan=lifespan)


_LOCAL_ORIGIN_RE = re.compile(r"^https?://(?:localhost|127\.0\.0\.1)(?::\d+)?$")
_API_TOKEN_HEADER = "X-Paper-Vault-Token"
_ALLOWED_HOSTS = {"127.0.0.1", "localhost"}


def _is_loopback_address(host: str | None) -> bool:
    """True when *host* is a loopback address (IP or "localhost")."""
    if not host:
        return False
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


# Direct file URLs are loaded by <img>/<iframe>/download, which cannot attach
# a header.  They carry a short-lived, path-scoped signature instead of the
# per-launch API token, so a URL copied from the viewer/history/logs is
# useless for any other file and expires quickly.
_FILE_URL_TTL_SECONDS = 3600
_FILE_URL_SECRET = secrets.token_bytes(32)


def _tokens_equal(supplied: str, expected: str) -> bool:
    """Constant-time comparison that tolerates non-ASCII input."""
    try:
        return hmac.compare_digest(
            supplied.encode("utf-8"), expected.encode("utf-8")
        )
    except UnicodeEncodeError:
        return False


def _file_url_signature(path: str, expires: int) -> str:
    return hmac.new(
        _FILE_URL_SECRET, f"{path}:{expires}".encode(), hashlib.sha256
    ).hexdigest()


def mint_file_url_token(path: str) -> str:
    """Return an ``<expiry>.<signature>`` token for *path*."""
    expires = int(time.time()) + _FILE_URL_TTL_SECONDS
    return f"{expires}.{_file_url_signature(path, expires)}"


def verify_file_url_token(path: str, token: str) -> bool:
    """True when *token* is a valid, unexpired signature for *path*."""
    raw_expires, separator, signature = token.partition(".")
    if not separator:
        return False
    try:
        expires = int(raw_expires)
    except ValueError:
        return False
    if expires < int(time.time()):
        return False
    return _tokens_equal(signature, _file_url_signature(path, expires))


@app.middleware("http")
async def api_security(request, call_next):
    """Reject untrusted Host/Origin headers and require the launch token."""
    host = request.headers.get("host", "").split(":", 1)[0].lower()
    allowed_hosts = set(_ALLOWED_HOSTS)
    if os.getenv("PYTEST_CURRENT_TEST"):
        allowed_hosts.add("testserver")
    if host not in allowed_hosts:
        return JSONResponse({"error": "Invalid Host header"}, status_code=403)

    origin = request.headers.get("origin")
    if origin and origin != "null" and not _LOCAL_ORIGIN_RE.match(origin):
        return JSONResponse({"error": "Origin not allowed"}, status_code=403)

    token = os.getenv("PAPER_VAULT_API_TOKEN")
    if token:
        # Use the decoded ASGI path: URL.path re-parses the string with
        # urlsplit, which truncates at a decoded "#" or "?" and would make a
        # signed URL for such a filename unverifiable.
        path = request.scope.get("path") or request.url.path
        if path.startswith("/api") and request.method != "OPTIONS":
            is_file_route = path.startswith("/api/files/")
            header_token = request.headers.get(_API_TOKEN_HEADER, "")
            query_token = request.query_params.get("token", "") if is_file_route else ""

            authorized = _tokens_equal(header_token, token)
            if not authorized and is_file_route:
                # Direct <img>/<iframe>/download URLs cannot attach a header.
                # They carry a short-lived, path-scoped signature, so a leaked
                # URL cannot call the rest of the API and expires quickly.
                authorized = verify_file_url_token(path, query_token)
            if not authorized:
                return JSONResponse({"error": "Unauthorized"}, status_code=401)
    elif request.url.path.startswith("/api"):
        # Standalone backend without the launch token: the Host header is
        # client-controlled and cannot distinguish a remote caller, so only
        # direct loopback clients are trusted.
        client_host = request.client.host if request.client else None
        is_test_client = client_host == "testclient" and os.getenv(
            "PYTEST_CURRENT_TEST"
        )
        if not is_test_client and not _is_loopback_address(client_host):
            return JSONResponse({"error": "Unauthorized"}, status_code=401)

    return await call_next(request)


@app.exception_handler(InvalidPathError)
async def invalid_path_handler(_request, exc: InvalidPathError):
    return JSONResponse({"error": str(exc)}, status_code=400)


@app.exception_handler(FileNotFoundError)
async def file_not_found_handler(_request, exc: FileNotFoundError):
    """A write/read on a missing paper or file is a client error, not a 500."""
    return JSONResponse({"error": str(exc)}, status_code=404)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["null"],
    allow_origin_regex=r"^https?://(?:localhost|127\.0\.0\.1)(?::\d+)?$",
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", _API_TOKEN_HEADER],
    allow_credentials=False,
)

app.include_router(ai_router)
app.include_router(citation_router)


# Default: XDG_DATA_HOME/paper-vault (typically ~/.local/share/paper-vault)
_XDG_DEFAULT = Path.home() / ".local" / "share" / "paper-vault"
DATA_DIR = Path(os.getenv("PAPER_VAULT_DATA_DIR", str(_XDG_DEFAULT))).resolve()
LOCAL_DATA_DIR = os.getenv("PAPER_VAULT_LOCAL_DATA_DIR", "")

# Package directory (for serving static assets)
_PACKAGE_DIR = Path(__file__).resolve().parent
_STATIC_DIR = _PACKAGE_DIR / "static"

if _STATIC_DIR.is_dir():
    app.mount("/static", StaticFiles(directory=str(_STATIC_DIR)), name="static")

# Global state for async reindex
_reindex_thread: threading.Thread | None = None
_repo_instance: PaperRepository | None = None
_repo_lock = threading.Lock()
_repo_init_lock = threading.Lock()
_repo_init_done = False

# Global inbox store
_inbox_store: InboxStore | None = None


def get_inbox_store() -> InboxStore:
    global _inbox_store
    if _inbox_store is None:
        _inbox_store = InboxStore(DATA_DIR)
    return _inbox_store


def get_repo() -> PaperRepository:
    """Get the repository singleton, initialising it once on first use.

    Creating the instance only takes ``_repo_lock``; the filesystem scan and
    index check run under a separate one-time guard so a first request cannot
    hold the instance lock while walking tens of thousands of directories.
    """
    global _repo_instance, _repo_init_done, _reindex_thread
    with _repo_lock:
        if _repo_instance is None:
            _repo_instance = PaperRepository(DATA_DIR)
        repo = _repo_instance

    if _repo_init_done:
        return repo

    with _repo_init_lock:
        if not _repo_init_done:
            repo.init_layout()
            db = repo.db_index
            needs_rebuild = db.ensure_index(repo)
            _repo_init_done = True
            if needs_rebuild:
                _trigger_rebuild_async(repo, db)
    return repo


def _trigger_rebuild_async(repo: PaperRepository, db) -> None:
    """Start index rebuild in a background thread."""
    global _reindex_thread
    if _reindex_thread and _reindex_thread.is_alive():
        return

    # Reset stale progress (e.g. "ready" from a previous run) immediately
    # so the frontend poll never sees a completed status after initiating
    # a new rebuild.
    db.progress.reset()

    def _rebuild_worker():
        try:
            print("  [index] Starting rebuild...", file=sys.stderr)
            t0 = time.time()
            db.rebuild(repo)
            elapsed = time.time() - t0
            print(f"  [index] Rebuild complete in {elapsed:.1f}s", file=sys.stderr)
        except Exception:
            logging.exception("Index rebuild failed")
            print("  [index] Rebuild FAILED", file=sys.stderr)

    _reindex_thread = threading.Thread(target=_rebuild_worker, daemon=True)
    _reindex_thread.start()


def _extract_year_from_fields(fields: dict) -> None:
    """Backfill ``year`` from ``date`` if ``year`` is missing."""
    if not fields.get("year") and fields.get("date"):
        m = re.match(r"\d{4}", fields["date"])
        if m:
            fields["year"] = m.group()


def _authors_from_fields(fields: dict) -> list[dict]:
    """Return the structured author list for a paper's fields.

    Converts the BibTeX ``author`` string into a list of ``{family, given, ...}``
    objects so the UI can render/编辑 authors without exposing BibTeX syntax.
    """
    author_str = fields.get("author") or ""
    return [a.to_dict() for a in parse_authors(author_str)]


def _apply_structured_authors(data: dict, fields: dict) -> dict:
    """Normalize the ``author`` field from structured ``data['authors']``.

    When the request carries ``authors`` (a list of name objects), serializes it
    back into the BibTeX ``author`` string and returns a copy of *fields* with
    ``author`` set accordingly.  If ``authors`` is absent, *fields* is returned
    unchanged, so the legacy string-based path keeps working.
    """
    authors = data.get("authors")
    if authors is None:
        return fields
    out = dict(fields)
    if isinstance(authors, list):
        # Always set the field (even to "") so an explicit empty list clears
        # the authors rather than silently keeping the previous value.
        out["author"] = format_authors(from_payload(authors))
    return out


def to_api_dict(source, repo: PaperRepository) -> dict:
    """Convert a ``PaperRecord`` or SQLite index row to an API response dict.

    When *source* is a ``PaperRecord`` (filesystem path), fetches the full
    file list and checks for notes/translations on disk.  When it is a
    SQLite row (index path), uses cached fields for performance.
    """
    if isinstance(source, PaperRecord):
        fields = dict(source.fields)
        _extract_year_from_fields(fields)
        has_notes = repo.notes_file(source.key).exists()
        translated_title = None
        translated_abstract = None
        try:
            ai_data = repo.load_ai_data(source.key)
            translate_result = ai_data.get("translate", {}).get("result", {})
            if isinstance(translate_result, dict):
                if translate_result.get("title"):
                    translated_title = translate_result["title"]
                if translate_result.get("abstract"):
                    translated_abstract = translate_result["abstract"]
        except (ValueError, OSError):
            logging.debug(
                "to_api_dict: could not read AI data for %s", source.key, exc_info=True
            )
        return {
            "key": source.key,
            "entry_type": source.entry_type,
            **fields,
            "authors": _authors_from_fields(fields),
            "raw_bib": source.raw_bib,
            "files": repo.list_files(source.key),
            "labels": source.labels,
            "star": source.star,
            "has_notes": has_notes,
            "translated_title": translated_title,
            "translated_abstract": translated_abstract,
            "added_at": source.added_at,
            "last_read_at": source.last_read_at,
        }

    # SQLite index row (dict-like object with column access)
    fields = json.loads(source["fields_json"]) if source["fields_json"] else {}
    _extract_year_from_fields(fields)
    labels = source["labels"].split(",") if source["labels"] else []
    files_cache: list[dict] = []
    if source["has_pdf"]:
        pdf_name = _find_pdf_filename(repo, source["key"])
        files_cache.append({"name": pdf_name or "fulltext.pdf", "size": 0, "sort_order": 0})
    elif (source["file_count"] or 0) > 0:
        files_cache.append({"name": "(files)", "size": 0, "sort_order": 0})
    return {
        "key": source["key"],
        "entry_type": source["entry_type"],
        **fields,
        "authors": _authors_from_fields(fields),
        "raw_bib": source["raw_bib"],
        "files": files_cache,
        "labels": labels,
        "star": source["star"],
        "has_notes": bool(source["has_notes"]),
        "translated_title": source["translated_title"],
        "added_at": source["added_at"],
        "last_read_at": source["last_read_at"],
    }


def _trashed_record_to_dict(rec, repo: PaperRepository) -> dict:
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


# ── Paper listing (uses SQLite index) ──────────────────────────


def _key_added_at(repo, key: str) -> str:
    """Return the added_at timestamp for a paper key.

    Lightweight — reads meta.json without parsing BibTeX.
    """
    meta_path = repo.key_dir(key) / "meta.json"
    if meta_path.exists():
        try:
            return json.loads(meta_path.read_text(encoding="utf-8")).get("added_at", "")
        except (json.JSONDecodeError, OSError):
            pass
    return ""


def _list_papers_from_filesystem(
    repo,
    limit: int,
    offset: int,
    *,
    query: str | None = None,
    year: str | None = None,
    entry_type: str | None = None,
    author: str | None = None,
    title: str | None = None,
    label: str | None = None,
    label_include_sub: bool = False,
    sort_by: str | None = None,
    sort_dir: str | None = None,
    preset: str | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
) -> dict:
    """List papers directly from the filesystem (index unavailable).

    The file system is the source of truth and the SQLite index is only a
    cache, so this path is used both while the index is still building and
    whenever the index hit a transient error (e.g. tables being dropped and
    recreated by a concurrent rebuild). It must honour the same filters as
    the indexed path.
    """
    records = repo.search_svc.search_filesystem(
        query=query,
        year=year,
        entry_type=entry_type,
        author=author,
        title=title,
        preset=preset,
    )

    if label:
        targets = [item.strip() for item in label.split(",") if item.strip()]

        def has_labels(rec) -> bool:
            for target in targets:
                if label_include_sub:
                    if not any(
                        current == target or current.startswith(f"{target}/")
                        for current in rec.labels
                    ):
                        return False
                elif target not in rec.labels:
                    return False
            return True

        records = [rec for rec in records if has_labels(rec)]

    if date_from or date_to:
        filtered = []
        for rec in records:
            added = (rec.added_at or "")[:10]
            if not added:
                continue
            if date_from and added < date_from:
                continue
            if date_to and added > date_to:
                continue
            filtered.append(rec)
        records = filtered

    sort_key = sort_by or "added_at"
    key_functions = {
        "title": lambda rec: (rec.fields.get("title") or "").lower(),
        "author": lambda rec: (rec.fields.get("author") or "").lower(),
        "year": lambda rec: (rec.fields.get("year") or "").lower(),
        "last_read_at": lambda rec: rec.last_read_at or "",
        "star": lambda rec: rec.star or "",
    }
    key_function = key_functions.get(sort_key, lambda rec: rec.added_at or "")
    records.sort(key=key_function, reverse=(sort_dir or "desc").lower() != "asc")

    total = len(records)
    page = records[offset : offset + limit]
    items = []
    for rec in page:
        try:
            items.append(to_api_dict(rec, repo))
        except (OSError, json.JSONDecodeError, LookupError):
            logging.exception("Skipping corrupt paper %s", rec.key)
    return {"items": items, "total": total}


def _validate_date_arg(value: str | None, name: str) -> JSONResponse | None:
    """Return a 400 response when *value* is not an ISO date, else ``None``."""
    if not value:
        return None
    try:
        date.fromisoformat(value)
    except ValueError:
        return JSONResponse(
            {"error": f"Invalid {name}: {value!r} (expected YYYY-MM-DD)"},
            status_code=400,
        )
    return None


@app.get("/api/papers")
def list_papers(
    query: str | None = Query(None),
    year: str | None = Query(None),
    entry_type: str | None = Query(None, alias="type"),
    author: str | None = Query(None),
    title: str | None = Query(None),
    label: str | None = Query(None),
    label_include_sub: bool = Query(False),
    sort_by: str | None = Query(None),
    sort_dir: str | None = Query(None),
    preset: str | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    limit: int = Query(200, ge=1, le=5000),
    offset: int = Query(0, ge=0),
):
    """List/search papers with pagination.

    Returns {"items": [...], "total": N}.
    """
    for name, value in (("date_from", date_from), ("date_to", date_to)):
        error = _validate_date_arg(value, name)
        if error is not None:
            return error

    repo = get_repo()
    db = repo.db_index

    fallback_kwargs = {
        "query": query,
        "year": year,
        "entry_type": entry_type,
        "author": author,
        "title": title,
        "label": label,
        "label_include_sub": label_include_sub,
        "sort_by": sort_by,
        "sort_dir": sort_dir,
        "preset": preset,
        "date_from": date_from,
        "date_to": date_to,
    }

    if not db.is_ready():
        return _list_papers_from_filesystem(repo, limit, offset, **fallback_kwargs)

    try:
        rows, total = db.search(
            query=query,
            year=year,
            entry_type=entry_type,
            author=author,
            title=title,
            label=label,
            label_include_sub=label_include_sub,
            sort_by=sort_by,
            sort_dir=sort_dir,
            preset=preset,
            date_from=date_from,
            date_to=date_to,
            limit=limit,
            offset=offset,
        )
    except (sqlite3.InterfaceError, sqlite3.OperationalError, sqlite3.DatabaseError):
        # Transient index failure (e.g. tables dropped/recreated by a
        # concurrent rebuild). The index is only a cache — fall back to the
        # file system instead of returning 500, which would make the
        # frontend show an empty library.
        logging.exception(
            "SQLite error in list_papers "
            "(query=%r, sort_by=%r, sort_dir=%r, limit=%d, offset=%d)",
            query, sort_by, sort_dir, limit, offset,
        )
        return _list_papers_from_filesystem(repo, limit, offset, **fallback_kwargs)
    except Exception:
        logging.exception("Unexpected error in list_papers")
        return _list_papers_from_filesystem(repo, limit, offset, **fallback_kwargs)

    items = []
    for row in rows:
        try:
            items.append(to_api_dict(row, repo))
        except (KeyError, OSError, json.JSONDecodeError):
            logging.exception("Skipping corrupt index row %s", row["key"] if row else "?")
            continue
    return {"items": items, "total": total}


@app.get("/api/papers/calendar")
def calendar_counts(
    year: int | None = Query(None),
    source: str = Query("papers"),
    label: str | None = Query(None),
) -> dict:
    if source == "inbox":
        store = get_inbox_store()
        return store.calendar_counts(str(year) if year else None, archived=False)
    elif source == "archived":
        store = get_inbox_store()
        return store.calendar_counts(str(year) if year else None, archived=True)
    # default: papers (optionally filtered by label)
    repo = get_repo()
    db = repo.db_index
    if db.is_ready():
        return db.calendar_counts(str(year) if year else None, label=label)
    counts: dict[str, int] = {}
    for rec in repo.iter_records():
        if not rec.added_at:
            continue
        if label and label not in rec.labels:
            continue
        day = rec.added_at[:10]
        if year is not None and not day.startswith(str(year)):
            continue
        counts[day] = counts.get(day, 0) + 1
    return counts


@app.get("/api/papers/position")
def paper_position(
    key: str = Query(...),
    sort_by: str | None = Query(None),
    sort_dir: str | None = Query(None),
):
    """Return a paper's zero-based position in the current sort order.

    Lets the UI jump to a paper that is outside its 2000-item cache instead of
    silently failing to locate it.
    """
    repo = get_repo()
    position = repo.db_index.position_of(key, sort_by=sort_by, sort_dir=sort_dir)
    if position is None:
        return JSONResponse(
            {"error": "Paper not found or index not ready"}, status_code=404
        )
    return {"key": key, "position": position}


@app.get("/api/papers/{key}")
def get_paper(key: str) -> dict:
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return to_api_dict(rec, repo)


@app.post("/api/papers/{key}/download")
def download_file(key: str):
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    pdf_path = find_pdf_file(repo.files_dir(key))
    if pdf_path is not None:
        return FileResponse(pdf_path, media_type="application/pdf")
    # No existing PDF — build a BibEntry and try to download
    entry = BibEntry(
        entry_type=rec.entry_type,
        key=rec.key,
        fields=dict(rec.fields),
        raw=rec.raw_bib,
    )
    result = download_paper_pdf(entry, repo.files_dir(key))
    if result.get("status") == "ok":
        # Sync the index so has_pdf / file_count are up to date
        repo.db_index.sync_file_info(key, repo)
    return result


class DownloadCookiesRequest(BaseModel):
    """Auth cookies captured from the Electron auth window."""

    url: str
    cookies: list[dict]


@app.post("/api/download-cookies")
def store_download_cookies(data: DownloadCookiesRequest):
    """Store cookies from the user's manual sign-in so the downloader can
    send them on the next download attempt.

    The Electron auth window returns the session cookies (including
    HttpOnly ones) after the user closes it; the renderer posts them here.
    """
    set_download_cookies(data.url, data.cookies)
    return {"status": "ok"}


class BatchDownloadRequest(BaseModel):
    keys: list[str]


class LabelRequest(BaseModel):
    label: str


class BatchLabelOp(BaseModel):
    key: str
    label: str
    action: str  # "add" or "remove"


class BatchLabelRequest(BaseModel):
    operations: list[BatchLabelOp]


@app.post("/api/papers/labels/batch")
def batch_label(body: BatchLabelRequest):
    """Apply multiple label add/remove operations atomically.

    Delegates to ``LabelManager.apply_batch``, which performs the whole,
    lock-protected read-modify-write of ``labels.json`` -- avoiding the
    concurrent read-modify-write race that individual parallel label
    calls can suffer -- and syncs the DB index for affected papers.
    """
    repo = get_repo()
    results = repo.labels.apply_batch(body.operations)
    return {"results": results}


@app.post("/api/papers/batch-download")
def batch_download_pdfs(body: BatchDownloadRequest):
    repo = get_repo()
    results: dict[str, Any] = {}
    for key in body.keys:
        rec = repo.load(key)
        if rec is None:
            results[key] = {"status": "error", "message": "Paper not found"}
            continue
        pdf_path = find_pdf_file(repo.files_dir(key))
        if pdf_path is not None:
            results[key] = {"status": "ok", "message": "PDF already exists"}
            continue
        entry = BibEntry(
            entry_type=rec.entry_type,
            key=rec.key,
            fields=dict(rec.fields),
            raw=rec.raw_bib,
        )
        result = download_paper_pdf(entry, repo.files_dir(key))
        if result.get("status") == "ok":
            repo.db_index.sync_file_info(key, repo)
        results[key] = result
    return results


#: Upper bound for one uploaded file, so a single request cannot exhaust
#: memory before the attachment is written. Attachments are read whole
#: (content hash + metadata), so the limit is deliberately generous.
_MAX_UPLOAD_BYTES = 256 * 1024 * 1024


def _read_upload_limited(upload: UploadFile) -> bytes | None:
    """Read an upload, returning ``None`` when it exceeds the size budget."""
    limit = _MAX_UPLOAD_BYTES
    declared = getattr(upload, "size", None)
    if isinstance(declared, int) and declared > limit:
        return None
    data = upload.file.read(limit + 1)
    return None if len(data) > limit else data


@app.post("/api/papers/{key}/files")
def upload_file(
    key: str,
    file: UploadFile,
    display_name: str | None = Form(None),
    description: str | None = Form(None),
):
    repo = get_repo()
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


@app.post("/api/papers/import-pdf")
def import_pdf_paper(file: UploadFile):
    """Import a PDF file as a new paper record.

    Extracts text from the first page, tries to find and look up a DOI,
    verifies the resolved title against the first-page title (optionally
    with a DeepSeek judgement), creates the record, and attaches the PDF.
    Returns the created paper dict plus ``import_source`` and
    ``import_title_matched`` fields describing how the metadata was derived.
    """
    repo = get_repo()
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
        return JSONResponse({"error": "PDF import failed: record was not created"}, status_code=500)
    paper = to_api_dict(result["record"], repo)
    paper["import_source"] = result["source"]
    paper["import_title_matched"] = result["title_matched"]
    if result["file_error"]:
        paper["import_file_error"] = result["file_error"]
    return paper


@app.get("/api/papers/{key}/resources")
def get_paper_resources(key: str):
    """Unified resource metadata: files with annotation status."""
    repo = get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    files = repo.list_files(key)
    ai_data = repo.load_ai_data(key)
    annotations_map = ai_data.get("annotations") or {}
    for f in files:
        f["has_annotations"] = f["name"] in annotations_map
    return {"key": key, "files": files}


@app.get("/api/papers/{key}/files")
def list_files(key: str):
    repo = get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return repo.list_files(key)


@app.post("/api/files/{key}/{filename:path}/url")
def create_file_url(key: str, filename: str):
    """Mint a short-lived, path-scoped URL token for a direct file load."""
    repo = get_repo()
    file_path = safe_join(repo.files_dir(key), filename)
    if not file_path.is_file():
        return JSONResponse({"error": "File not found"}, status_code=404)
    # Sign the same decoded path the auth middleware sees on the GET request.
    path = f"/api/files/{key}/{filename}"
    return {
        "token": mint_file_url_token(path),
        "expires_in": _FILE_URL_TTL_SECONDS,
    }


#: Attachments whose content the browser may render inline. Everything else
#: (HTML, SVG, unknown types) is served as a download so an uploaded file
#: cannot execute script on the API origin.
_INLINE_FILE_EXTENSIONS = frozenset(
    {"pdf", "png", "jpg", "jpeg", "gif", "webp", "mp4", "txt", "md"}
)


def _is_inline_safe(filename: str) -> bool:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    return ext in _INLINE_FILE_EXTENSIONS


@app.get("/api/files/{key}/{filename:path}")
def serve_file(key: str, filename: str):
    repo = get_repo()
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


@app.put("/api/papers/{key}/files/reorder")
def reorder_files(key: str, data: dict):
    repo = get_repo()
    ordered = data.get("ordered_names", [])
    if not ordered:
        return JSONResponse({"error": "ordered_names required"}, status_code=400)
    return repo.reorder_files(key, ordered)


@app.put("/api/papers/{key}/files/{filename}")
def update_file(key: str, filename: str, data: dict):
    repo = get_repo()
    result = repo.update_file_meta(
        key,
        filename,
        display_name=data.get("display_name"),
        description=data.get("description"),
    )
    if result is None:
        return JSONResponse({"error": "File not found"}, status_code=404)
    return result


@app.delete("/api/papers/{key}/files/{filename}")
def delete_file(key: str, filename: str):
    repo = get_repo()
    ok = repo.delete_file(key, filename)
    if not ok:
        return JSONResponse({"error": "File not found"}, status_code=404)
    return {"status": "ok"}


# ── Paper CRUD ─────────────────────────────────────────────────


def _article_metadata_to_paper_dict(
    meta: ArticleMetadata,
    doi: str,
    article_url: str,
) -> dict:
    """Build a paper dict from article page metadata.

    Used as a fallback when CrossRef lookup fails but the article
    page HTML can still be fetched and parsed successfully.
    """
    fields: dict[str, Any] = {
        "title": meta.title,
        "doi": meta.doi or doi,
        "url": article_url,
    }

    if meta.authors:
        fields["author"] = " and ".join(meta.authors)

    if meta.date_published:
        fields["date_published"] = meta.date_published
        year_match = re.search(r"\b(\d{4})\b", meta.date_published)
        if year_match:
            fields["year"] = year_match.group(1)

    if meta.journal:
        fields["journal"] = meta.journal

    if meta.description:
        fields["abstract"] = meta.description

    if meta.keywords:
        fields["keywords"] = ", ".join(meta.keywords)

    if meta.is_open_access is not None:
        fields["is_open_access"] = meta.is_open_access

    # Generate a bib key per the frozen key conventions
    # (docs/key-conventions.md): surname_year_titlewords.  A single-letter
    # "family" (e.g. ``K, Nakai``) is an initial-swap artifact, so the
    # given name is used instead.
    first = ""
    if meta.authors:
        name = meta.authors[0]
        if "," in name:
            family = name.split(",")[0].strip()
            first = name.split(",", 1)[1].strip() if len(family) == 1 else family
        else:
            first = name.split()[-1]
    key = build_key(first, fields.get("year", ""), meta.title or "")

    return {
        "key": key,
        "entry_type": "article",
        **fields,
        "raw_bib": "",
        "files": [],
        "has_notes": False,
    }


@app.post("/api/papers/lookup")
def lookup_paper(data: dict):
    """Look up metadata for a DOI/PMID/PMCID/arXiv ID or URL.

    Returns a single paper dict (backward-compatible), or a ``candidates``
    list when multiple sources are available (e.g. URL + extracted DOI).
    """
    raw = (data.get("id") or "").strip()
    if not raw:
        return JSONResponse({"error": "No ID provided"}, status_code=400)

    is_url = raw.startswith(("http://", "https://"))

    # Try to extract a paper ID from the URL
    url_result = extract_id_from_url_or_fetch(raw) if is_url else None
    if url_result:
        _, clean_id = url_result
    elif is_url:
        # URL with no extractable ID → check if page is accessible
        meta, captcha = fetch_page_metadata_detailed(raw)

        if captcha or meta.fetch_error:
            # Page blocked by anti-crawler / CAPTCHA / HTTP error
            # (e.g. cell.com returns 403). A retry won't help because
            # the backend can't share the browser's session, so tell
            # the user to find the DOI manually in their browser.
            hint = f" ({meta.fetch_error})" if meta.fetch_error else ""
            message = (
                f"Cannot access this site{hint}. "
                "Open the link in your browser, find the DOI, "
                "then paste it into the input field above and "
                'click "Look up".'
            )
            return {
                "requires_browser": True,
                "browser_url": raw,
                "browser_message": message,
            }

        # Page fetched successfully but no paper IDs found
        # → offer as web page entry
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
        clean_id = raw

    # Look up the paper via the extracted or direct ID
    try:
        entry = lookup_id(clean_id)
    except ValueError:
        if clean_id.startswith("10."):
            article_urls = doi_to_article_urls(clean_id)
            for article_url in article_urls:
                meta = fetch_page_metadata(article_url)
                if meta.title:
                    return _article_metadata_to_paper_dict(meta, clean_id, article_url)
            if article_urls:
                return {
                    "url_fallback": True,
                    "url": article_urls[0],
                    "title": "",
                    "doi": clean_id,
                    "url_suggestion": "Could not find metadata for this DOI.",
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
        if clean_id.startswith("10."):
            article_urls = doi_to_article_urls(clean_id)
            all_blocked = True
            for article_url in article_urls:
                meta, captcha = fetch_page_metadata_detailed(article_url)
                if not captcha:
                    all_blocked = False
                if meta.title:
                    return _article_metadata_to_paper_dict(meta, clean_id, article_url)
            if article_urls:
                if all_blocked:
                    return {
                        "requires_browser": True,
                        "browser_url": raw,
                        "browser_message": (
                            "The publisher site is not accessible from here."
                            if not is_url
                            else "Cannot access this site."
                        )
                        + (
                            " Open the link in your browser, find the DOI, "
                            "then paste it into the input field above and "
                            'click "Look up".'
                        ),
                    }
                return {
                    "url_fallback": True,
                    "url": article_urls[0],
                    "title": "",
                    "doi": clean_id,
                    "url_suggestion": f"Metadata lookup failed (HTTP {exc.code}).",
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

    # Also fetch URL metadata when input was a URL, for mismatch detection
    url_meta: ArticleMetadata | None = None
    if is_url:
        fetched, _ = fetch_page_metadata_detailed(raw)
        if fetched.title:
            url_meta = fetched

    if clean_id.startswith("10."):
        article_urls = doi_to_article_urls(clean_id)
        for article_url in article_urls:
            meta, captcha = fetch_page_metadata_detailed(article_url)
            if captcha:
                continue
            if meta.title:
                if meta.description and "abstract" not in result:
                    result["abstract"] = meta.description
                if meta.keywords and "keywords" not in result:
                    result["keywords"] = ", ".join(meta.keywords)
                if meta.is_open_access is not None and "is_open_access" not in result:
                    result["is_open_access"] = meta.is_open_access
                if meta.date_published and "year" in result:
                    result["date_published"] = meta.date_published
                break

    # If the URL page metadata differs from the resolved paper, offer both
    if url_meta and is_url and result.get("title", "").lower() != url_meta.title.lower():
        url_key = (finalize_key(url_meta.title or raw) or "unknown")[:60] + "_web"
        url_candidate = {
            "key": url_key,
            "entry_type": "misc",
            "title": url_meta.title or raw,
            "url": raw,
            "author": url_meta.authors[0] if url_meta.authors else None,
            "raw_bib": "",
            "files": [],
            "labels": [],
        }
        return {
            "candidates": [
                {"source": "paper", "label": "Paper from DOI", "paper": result},
                {"source": "webpage", "label": "Web page", "paper": url_candidate},
            ]
        }

    return result


@app.post("/api/pages/extract")
def extract_page_metadata(data: dict):
    url = (data.get("url") or "").strip()
    if not url:
        return JSONResponse({"error": "url is required"}, status_code=400)
    result = fetch_page_metadata(url)
    return result


@app.post("/api/papers")
def create_paper(data: dict) -> dict:
    repo = get_repo()
    key = (data.get("key") or "").strip()
    key = finalize_key(key)
    if not key:
        return JSONResponse({"error": "key is required"}, status_code=400)
    try:
        _validate_key(key)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    entry_type = data.get("entry_type", "article")
    fields = _apply_structured_authors(data, data.get("fields", {}))
    raw_bib = data.get("raw_bib", "")
    download = data.get("download_pdf", False)

    # Automatically resolve key conflicts via letter-suffix disambiguation
    key = repo.resolve_unique_paper_key(key)

    if raw_bib:
        entries = parse_entries(raw_bib)
        if entries:
            # Update the entry key to match the resolved unique key
            entries[0].key = key
            entries[0].raw = build_entry_text(entries[0].entry_type, key, entries[0].fields)
            repo.save_entry(entries[0], overwrite=True)
        else:
            return JSONResponse({"error": "Invalid BibTeX"}, status_code=400)
    else:
        repo.save_fields(key, entry_type, fields, overwrite=True)

    rec = repo.load(key)
    if download and rec:
        doi = rec.fields.get("doi", "")
        if doi:
            try:
                entry = BibEntry(
                    entry_type=rec.entry_type,
                    key=rec.key,
                    fields=dict(rec.fields),
                    raw=rec.raw_bib,
                )
                result = download_paper_pdf(entry, repo.files_dir(key))
                if result.get("status") == "ok":
                    repo.db_index.sync_file_info(key, repo)
            except (OSError, PermissionError, json.JSONDecodeError):
                logging.exception("PDF download failed for %s", key)

    repo.db_index.upsert(key, repo)
    return to_api_dict(rec, repo)


@app.put("/api/papers/{key}")
def update_paper(key: str, data: dict) -> dict:
    repo = get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    entry_type = data.get("entry_type")
    fields = _apply_structured_authors(data, data.get("fields") or {})
    if fields:
        rec = repo.load(key)
        if rec is None:
            return JSONResponse({"error": "Paper not found"}, status_code=404)
        # Always merge onto the stored fields.  A partial payload (for example
        # only ``title``) must not erase authors, year, or identifiers.
        merged = dict(rec.fields)
        merged.update(fields)
        final_key = repo.save_fields_auto_key(key, entry_type or rec.entry_type, merged)
    else:
        final_key = key

    rec = repo.load(final_key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    result = to_api_dict(rec, repo)
    # Signal a re-key to the frontend so open tabs can be re-pointed.
    result["previous_key"] = key if final_key != key else None
    return result


# ── Labels ─────────────────────────────────────────────────────


@app.get("/api/labels")
def list_labels():
    repo = get_repo()
    return [
        {
            "name": lb.name,
            "count": lb.count,
            "color": lb.color,
            "count_with_sub": lb.count_with_sub,
        }
        for lb in repo.list_labels()
    ]


@app.post("/api/labels")
def create_label(data: dict):
    repo = get_repo()
    name = (data.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "name is required"}, status_code=400)
    ok = repo.create_label(name)
    if not ok:
        return JSONResponse({"error": "Label already exists or invalid"}, status_code=409)
    return {"status": "ok"}


@app.post("/api/labels/rename")
def rename_label(data: dict):
    repo = get_repo()
    old = (data.get("name") or "").strip()
    new = (data.get("new_name") or "").strip()
    if not old or not new:
        return JSONResponse({"error": "name and new_name are required"}, status_code=400)
    ok = repo.rename_label(old, new)
    if not ok:
        return JSONResponse(
            {"error": "Label not found or new name already exists"}, status_code=409
        )
    return {"status": "ok"}


@app.post("/api/labels/color")
def update_label_color(data: dict):
    repo = get_repo()
    name = (data.get("name") or "").strip()
    color = (data.get("color") or "").strip() or None
    if not name:
        return JSONResponse({"error": "name is required"}, status_code=400)
    ok = repo.update_label_color(name, color)
    if not ok:
        return JSONResponse({"error": "Label not found"}, status_code=404)
    return {"status": "ok", "color": color}


@app.post("/api/labels/delete")
def delete_label(data: dict):
    repo = get_repo()
    name = (data.get("name") or "").strip()
    if not name:
        return JSONResponse({"error": "name is required"}, status_code=400)
    ok = repo.delete_label(name)
    if not ok:
        return JSONResponse({"error": "Label not found"}, status_code=404)
    return {"status": "ok"}


@app.post("/api/papers/{key}/labels")
def add_paper_label(key: str, data: LabelRequest):
    repo = get_repo()
    logging.info("add_paper_label key=%s label=%s", key, data.label)
    ok = repo.add_paper_label(key, data.label)
    if not ok:
        logging.warning("add_paper_label FAILED key=%s label=%s", key, data.label)
        return JSONResponse({"error": "Label not found or already applied"}, status_code=409)
    logging.info("add_paper_label SUCCESS key=%s label=%s", key, data.label)
    return {"labels": repo.get_paper_labels(key)}


@app.post("/api/papers/{key}/labels/remove")
def remove_paper_label(key: str, data: LabelRequest):
    repo = get_repo()
    logging.info("remove_paper_label key=%s label=%s", key, data.label)
    ok = repo.remove_paper_label(key, data.label)
    if not ok:
        logging.warning("remove_paper_label FAILED key=%s label=%s", key, data.label)
        return JSONResponse({"error": "Label not applied"}, status_code=409)
    logging.info("remove_paper_label SUCCESS key=%s label=%s", key, data.label)
    return {"labels": repo.get_paper_labels(key)}


# ── Stars ──────────────────────────────────────────────────────


@app.post("/api/papers/{key}/star")
def set_star(key: str, data: dict):
    repo = get_repo()
    color = (data.get("color") or "").strip()
    if not color:
        return JSONResponse({"error": "color is required"}, status_code=400)
    ok = repo.set_star(key, color)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"star": color}


@app.delete("/api/papers/{key}/star")
def remove_star(key: str):
    repo = get_repo()
    ok = repo.remove_star(key)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"status": "ok"}


# ── Stats (uses SQLite index) ──────────────────────────────────


@app.get("/api/stats")
def get_stats() -> dict:
    repo = get_repo()
    db = repo.db_index
    if db.is_ready():
        return db.get_stats()
    # Index still building — return empty stats.
    return {"total": 0, "by_type": {}, "by_year": {}, "starred": 0}


# ── Touch / Trash / Restore ────────────────────────────────────


@app.post("/api/papers/{key}/touch")
def touch_paper(key: str):
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    try:
        repo.update_last_read(key)
    except PermissionError:
        pass
    return {"status": "ok"}


@app.post("/api/papers/{key}/trash")
def trash_paper(key: str):
    repo = get_repo()
    rec = repo.load(key)
    trash_key = repo.trash_paper(key)
    if trash_key is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    # Permanently exclude the paper from inbox recommendations: a trashed
    # paper is never recommended again, even if later restored.
    if rec is not None:
        try:
            get_inbox_store().add_excluded_ids(
                pmid=(rec.fields.get("pmid") or "").strip(),
                doi=(rec.fields.get("doi") or "").strip(),
                key=key,
            )
        except Exception:
            logging.exception("Failed to record excluded ids for trashed paper %s", key)
    return {"status": "ok", "key": trash_key}


@app.post("/api/trash/{key}/restore")
def restore_paper(key: str):
    repo = get_repo()
    new_key = repo.restore_paper(key)
    if new_key is None:
        return JSONResponse({"error": "Paper not found in trash"}, status_code=404)
    return {"status": "ok", "key": new_key}


@app.delete("/api/trash/{key}")
def delete_paper_permanently(key: str):
    repo = get_repo()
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


@app.get("/api/trash")
def list_trashed_papers() -> list[dict]:
    repo = get_repo()
    records = repo.iter_trashed_records()
    result = []
    for r in records:
        try:
            result.append(_trashed_record_to_dict(r, repo))
        except Exception:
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
    repo = get_repo()
    count = repo.empty_trash()
    return {"status": "ok", "deleted": count}


# ── Annotations ───────────────────────────────────────────────


@app.get("/api/annotations/{key}/{filename}")
def get_annotations(key: str, filename: str):
    repo = get_repo()
    ai_data = repo.load_ai_data(key)
    annotations = (ai_data.get("annotations") or {}).get(filename)
    if annotations is None:
        return {"formatVersion": 1, "annotations": []}
    return annotations


@app.put("/api/annotations/{key}/{filename}")
def save_annotations(key: str, filename: str, data: dict):
    repo = get_repo()

    def _mutate(ai_data: dict) -> None:
        ai_data.setdefault("annotations", {})[filename] = data

    repo.update_ai_data(key, _mutate)
    return {"status": "ok"}


@app.delete("/api/annotations/{key}/{filename}")
def delete_annotations(key: str, filename: str):
    repo = get_repo()
    annotations = repo.load_ai_data(key).get("annotations") or {}
    if filename not in annotations:
        return {"status": "ok"}

    def _mutate(ai_data: dict) -> None:
        ai_data.get("annotations", {}).pop(filename, None)

    repo.update_ai_data(key, _mutate)
    return {"status": "ok"}


# ── Notes ──────────────────────────────────────────────────────


@app.get("/api/papers/{key}/notes")
def get_notes(key: str):
    repo = get_repo()
    path = repo.notes_file(key)
    if not path.exists():
        return {"content": ""}
    return {"content": path.read_text(encoding="utf-8")}


@app.put("/api/papers/{key}/notes")
def save_notes(key: str, data: dict):
    repo = get_repo()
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


# ── Config ─────────────────────────────────────────────────────


@app.get("/api/config")
def get_config():
    pubmed_dir = ""
    max_age_years = 3
    config_path = find_config_file()
    if config_path and config_path.exists():
        try:
            raw = json.loads(config_path.read_text(encoding="utf-8"))
            pubmed_dir = (raw.get("pubmed_data_dir") or "").strip()
            inbox_cfg = raw.get("inbox") or {}
            try:
                max_age_years = int(inbox_cfg.get("max_age_years", 3))
            except (TypeError, ValueError):
                max_age_years = 3
            if max_age_years < 0:
                max_age_years = 0
        except (json.JSONDecodeError, OSError):
            pass
    return {
        "localDataDir": LOCAL_DATA_DIR,
        "localDataDirHost": str(Path(LOCAL_DATA_DIR).resolve()) if LOCAL_DATA_DIR else "",
        "canOpenFolder": bool(LOCAL_DATA_DIR),
        "version": __version__,
        "pubmedDataDir": pubmed_dir,
        "inboxMaxAgeYears": max_age_years,
    }


def _load_config_for_write(config_path: Path):
    """Read ``config.json`` for a mutating update.

    Returns ``(raw, None)`` on success or ``(None, error_response)`` on
    failure.  A read failure aborts the write: starting from ``{}`` would
    silently erase unrelated keys such as ``deepseek.api_key``.
    """
    try:
        raw = (
            json.loads(config_path.read_text(encoding="utf-8"))
            if config_path.exists()
            else {}
        )
        if not isinstance(raw, dict):
            raise ValueError("config.json must contain a JSON object")
    except (json.JSONDecodeError, OSError, ValueError) as exc:
        return None, JSONResponse(
            {"error": f"Cannot read config.json: {exc}"}, status_code=500
        )
    return raw, None


@app.post("/api/config/pubmed-data-dir")
def set_pubmed_data_dir(data: dict):
    """Set pubmed_data_dir in config.json."""
    config_path = find_config_file()
    if config_path is None:
        return JSONResponse({"error": "Config file not found"}, status_code=400)
    raw, error = _load_config_for_write(config_path)
    if error is not None:
        return error

    new_dir = (data.get("pubmed_data_dir") or "").strip()
    raw["pubmed_data_dir"] = new_dir
    if not write_json(config_path, raw, mode=0o600):
        return JSONResponse({"error": "Failed to write config.json"}, status_code=500)
    return {"success": True, "pubmed_data_dir": new_dir}


@app.post("/api/config/inbox-max-age")
def set_inbox_max_age(data: dict):
    """Set inbox.max_age_years in config.json (0 = no age limit)."""
    config_path = find_config_file()
    if config_path is None:
        return JSONResponse({"error": "Config file not found"}, status_code=400)
    raw, error = _load_config_for_write(config_path)
    if error is not None:
        return error

    try:
        years = max(0, int(data.get("max_age_years", 3)))
    except (TypeError, ValueError):
        return JSONResponse(
            {"error": "max_age_years must be a non-negative integer"}, status_code=400
        )
    inbox_cfg = dict(raw.get("inbox") or {})
    inbox_cfg["max_age_years"] = years
    raw["inbox"] = inbox_cfg
    if not write_json(config_path, raw, mode=0o600):
        return JSONResponse({"error": "Failed to write config.json"}, status_code=500)
    return {"success": True, "max_age_years": years}


# ── AI ─────────────────────────────────────────────────────────


@app.get("/api/ai/config")
def ai_config():
    cfg = load_deepseek_config()
    if cfg is None:
        return {"configured": False, "source": None}
    return {"configured": True, "source": cfg.source}


class TranslateRequest(BaseModel):
    key: str
    title: str
    abstract: str
    target_lang: str = "zh"


@app.post("/api/ai/translate")
def ai_translate(req: TranslateRequest):
    repo = get_repo()

    # Check if translation already exists; if so, skip
    ai_data = repo.load_ai_data(req.key)
    existing = ai_data.get("translate", {}).get("result", {})
    if isinstance(existing, dict) and existing.get("title") and existing.get("abstract"):
        return existing

    result = translate_title_abstract(
        title=req.title,
        abstract=req.abstract,
        target_lang=req.target_lang,
    )
    # Persist the translation result so it's available for future requests
    # and synced into the search index.
    repo.save_ai_data(req.key, {"translate": {"result": result}})
    return result


class BatchTranslateRequest(BaseModel):
    keys: list[str]
    target_lang: str = "zh"


class TranslateTextRequest(BaseModel):
    text: str
    target_lang: str = "Chinese"


@app.post("/api/ai/translate-text")
def ai_translate_text(req: TranslateTextRequest):
    result = translate_text(text=req.text, target_lang=req.target_lang)
    return {"translated_text": result}


@app.post("/api/ai/translate-batch")
def ai_translate_batch(req: BatchTranslateRequest):
    repo = get_repo()
    from paper_vault.ai import batch_translate

    results, errors = batch_translate(
        repo=repo,
        keys=req.keys,
        target_lang=req.target_lang,
    )
    for r in results:
        repo.db_index.sync_ai_data(r["key"], repo)
    return {"results": results, "errors": errors}


class SummarizeRequest(BaseModel):
    key: str
    title: str
    abstract: str | None = None
    content: str | None = None


@app.post("/api/ai/summarize")
def ai_summarize(req: SummarizeRequest):
    repo = get_repo()
    result = summarize_paper(
        title=req.title,
        abstract=req.abstract or "",
        content=req.content or "",
    )
    repo.save_ai_data(req.key, {"summarize": {"result": result}})
    return result


class ChatRequest(BaseModel):
    key: str
    title: str
    abstract: str | None = None
    history: list[dict] = []
    question: str = ""
    mode: str = "free"  # free | figure | table | rewrite | verify
    strict: bool = False
    attached_text: str = ""  # figure legend / table text pasted by the user
    images: list[dict] = []  # [{"mime": "image/png", "data": "<base64>"}] sent to the vision model
    style_examples: list[str] = []  # rewrite mode: style reference examples
    constraints: str = ""  # rewrite mode: length / wording constraints


@app.post("/api/ai/chat")
def ai_chat(req: ChatRequest):
    repo = get_repo()
    content = get_fulltext_for_key(repo, req.key)
    result = chat_about_paper(
        title=req.title,
        abstract=req.abstract or "",
        history=req.history,
        question=req.question,
        content=content,
        mode=req.mode,
        strict=req.strict,
        attached_text=req.attached_text,
        images=req.images or None,
        style_examples=tuple(req.style_examples),
        constraints=req.constraints,
    )
    return result


@app.get("/api/ai/data/{key}")
def ai_data(key: str):
    repo = get_repo()
    return repo.load_ai_data(key)


class PdfNoteRequest(BaseModel):
    key: str
    pageNumber: int
    selectedText: str
    translatedText: str


@app.post("/api/ai/pdf-note")
def ai_pdf_note(req: PdfNoteRequest):
    repo = get_repo()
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


@app.post("/api/ai/pdf-note/delete")
def ai_pdf_note_delete(req: PdfNoteDeleteRequest):
    repo = get_repo()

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


@app.post("/api/ai/pdf-note/update")
def ai_pdf_note_update(req: PdfNoteUpdateRequest):
    repo = get_repo()

    def _mutate(ai_data: dict) -> None:
        for n in ai_data.get("pdfNotes", []):
            if n.get("id") == req.noteId:
                n["translatedText"] = req.translatedText
                break

    repo.update_ai_data(req.key, _mutate)
    return {"status": "ok"}


# ── Reindex ────────────────────────────────────────────────────


@app.post("/api/reindex")
def start_reindex():
    repo = get_repo()
    db = repo.db_index
    if db.progress.status == "building":
        return {"status": "already_building", "progress": db.progress.snapshot()}
    _trigger_rebuild_async(repo, db)
    return {"status": "started", "progress": db.progress.snapshot()}


@app.get("/api/reindex/progress")
def reindex_progress():
    repo = get_repo()
    return repo.db_index.progress.snapshot()


# ── Inbox ─────────────────────────────────────────────────────


@app.get("/api/inbox/load-progress")
def inbox_load_progress():
    """Get inbox data loading progress.

    Since the JSON file can be large (hundreds of MB), loading happens
    on first access. This endpoint lets the frontend poll for completion
    and show a progress indicator.
    """
    store = get_inbox_store()
    loaded = store.is_loaded
    # If not loaded yet, someone is probably loading it right now
    warming_up = not loaded
    return {
        "loaded": loaded,
        "warming_up": warming_up,
    }


@app.get("/api/inbox/stats")
def inbox_stats():
    """Get inbox entry counts."""
    return get_inbox_store().get_counts()


@app.get("/api/inbox/rules")
def list_inbox_rules():
    """List all inbox rules."""
    return {"items": get_inbox_store().list_rules()}


class CreateInboxRuleRequest(BaseModel):
    type: str
    value: str
    label_name: str = ""
    memo: str = ""


@app.post("/api/inbox/rules")
def create_inbox_rule(data: CreateInboxRuleRequest):
    """Create a new inbox rule."""
    store = get_inbox_store()
    if data.type not in {"keyword", "author", "affiliation", "journal", "cite"}:
        return JSONResponse({"error": "Invalid rule type"}, status_code=400)
    if not data.value.strip():
        return JSONResponse({"error": "Value is required"}, status_code=400)
    rule_id = store.create_rule(
        rule_type=data.type,
        value=data.value.strip(),
        label_name=data.label_name.strip(),
        memo=data.memo.strip(),
    )
    return {"success": True, "id": rule_id}


@app.put("/api/inbox/rules/{rule_id}")
def update_inbox_rule(rule_id: int, data: CreateInboxRuleRequest):
    """Update an inbox rule (type, value, label_name, memo)."""
    store = get_inbox_store()
    if data.type not in {"keyword", "author", "affiliation", "journal", "cite"}:
        return JSONResponse({"error": "Invalid rule type"}, status_code=400)
    if not data.value.strip():
        return JSONResponse({"error": "Value is required"}, status_code=400)
    ok = store.update_rule(
        rule_id,
        type=data.type,
        value=data.value.strip(),
        label_name=data.label_name.strip(),
        memo=data.memo.strip(),
    )
    if not ok:
        return JSONResponse({"error": "Rule not found"}, status_code=404)
    return {"success": True}


@app.delete("/api/inbox/rules/{rule_id}")
def delete_inbox_rule(rule_id: int):
    """Delete an inbox rule."""
    ok = get_inbox_store().delete_rule(rule_id)
    if not ok:
        return JSONResponse({"error": "Rule not found"}, status_code=404)
    return {"success": True}


@app.get("/api/inbox/entries")
def list_inbox_entries(
    status: str = "all",
    query: str = "",
    limit: int = 200,
    offset: int = 0,
    archived: str = "",
    sort_by: str = "default",
):
    """List inbox entries with optional status filter and search query.

    Parameters:
    - status: "all", "unread", or "read" filter (applies within archived scope)
    - archived: "", "true", or "false" — filter by archive status
    - sort_by: "default", "archived_at", "created_at"
    """
    store = get_inbox_store()
    is_read = None if status == "all" else (status == "read")
    # Parse archived parameter
    archived_filter: bool | None = None
    if archived == "true":
        archived_filter = True
    elif archived == "false":
        archived_filter = False
    q = query.strip() or None
    items, total = store.list_entries(
        is_read=is_read,
        query=q,
        limit=min(limit, 500),
        offset=offset,
        archived=archived_filter,
        sort_by=sort_by,
    )
    # Count totals using dedicated one-pass method (respects search query)
    counts = store.get_read_counts(query=q, archived=archived_filter)
    return {
        "items": items,
        "total": total,
        "all_total": counts["all_total"],
        "unread_total": counts["unread_total"],
        "read_total": counts["read_total"],
        "limit": limit,
        "offset": offset,
    }


@app.get("/api/inbox/entries/{entry_id}")
def get_inbox_entry(entry_id: int):
    """Get a single inbox entry with full details."""
    entry = get_inbox_store().get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return entry


@app.post("/api/inbox/entries/{entry_id}/mark-read")
def mark_inbox_entry_read(entry_id: int):
    """Mark an inbox entry as read."""
    ok = get_inbox_store().mark_read(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"success": True, "id": entry_id}


@app.post("/api/inbox/entries/{entry_id}/restore")
def restore_inbox_entry(entry_id: int):
    """Restore an inbox entry to unread."""
    ok = get_inbox_store().restore_entry(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"success": True, "id": entry_id}


@app.post("/api/inbox/entries/{entry_id}/archive")
def archive_inbox_entry(entry_id: int):
    """Archive an inbox entry (move out of inbox without adding to library)."""
    ok = get_inbox_store().archive_entry(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found or already archived"}, status_code=404)
    return {"success": True, "id": entry_id}


@app.post("/api/inbox/entries/{entry_id}/unarchive")
def unarchive_inbox_entry(entry_id: int):
    """Unarchive an inbox entry (move back to inbox)."""
    ok = get_inbox_store().unarchive_entry(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"success": True, "id": entry_id}


class AddToLibraryRequest(BaseModel):
    """Optional note (reason) saved as the paper's Notes when adding an
    inbox entry to the library."""

    note: str = ""


@app.post("/api/inbox/entries/{entry_id}/add-to-library")
def add_inbox_entry_to_library(entry_id: int, data: AddToLibraryRequest | None = None):
    """Add an inbox entry's paper to the main library.

    Carries over the entry's effective labels (explicit + rule-derived)
    and an optional reason note written to ``notes.md``.
    """
    store = get_inbox_store()
    repo = get_repo()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    if entry["added_to_library"]:
        return JSONResponse({"error": "Already added to library"}, status_code=409)

    note = (data.note if data else "").strip()

    title = entry["title"] or "Untitled"
    year = str(entry["pub_year"] or "")
    # Inbox authors are stored newline-separated (PubMed order: "Given Family").
    # The library stores BibTeX "Family, Given and ...", so convert instead of
    # copying the raw newline text into the ``author`` field.
    author_lines = [
        line.strip() for line in (entry["authors"] or "").splitlines() if line.strip()
    ]
    author = format_authors([parse_name(line) for line in author_lines])
    pmid = entry["pmid"] or ""
    doi = entry["doi"] or ""

    # Build a BibTeX key per the frozen key conventions
    # (docs/key-conventions.md): surname_year_titlewords.
    key = repo.resolve_unique_paper_key(
        build_key(first_author_family(author), year, entry.get("title") or "")
    )

    fields: dict[str, str] = {
        "title": title,
    }
    if year:
        fields["year"] = year
    if author:
        fields["author"] = author
    if doi:
        fields["doi"] = doi
    if pmid:
        fields["pmid"] = pmid
    if entry["journal"]:
        fields["journal"] = entry["journal"]
    if entry["abstract"]:
        fields["abstract"] = entry["abstract"]
    if entry["urls"]:
        fields["url"] = entry["urls"].split("\n")[0]

    repo.save_fields(key, "article", fields, overwrite=True)
    repo.db_index.upsert(key, repo)

    # Write the reason as the paper's Notes (notes.md)
    if note:
        try:
            repo.save_notes(key, note)
        except OSError as exc:
            return JSONResponse(
                {"error": f"Failed to save notes: {exc}"},
                status_code=500,
            )

    # Carry over labels stored on the inbox entry (explicit + rule-derived).
    # Rule labels may not exist in the global label store yet, so create them
    # first; add_paper_label refuses unknown labels.
    inbox_labels = store.get_entry_effective_labels(entry_id)
    for label in inbox_labels:
        repo.labels.create_label(label)
        repo.labels.add_paper_label(key, label)
    if inbox_labels:
        repo.db_index.upsert(key, repo)

    # Carry over translations to library AI data so they don't need re-translation
    translated_title = (entry.get("translated_title") or "").strip()
    translated_abstract = (entry.get("translated_abstract") or "").strip()
    if translated_title or translated_abstract:
        translate_data: dict[str, str] = {}
        if translated_title:
            translate_data["title"] = translated_title
        if translated_abstract:
            translate_data["abstract"] = translated_abstract
        repo.save_ai_data(key, {"translate": {"result": translate_data}})
        repo.db_index.sync_ai_data(key, repo)

    store.mark_added_to_library(entry_id, key)

    rec = repo.load(key)
    return {"success": True, "key": key, "paper": to_api_dict(rec, repo) if rec else None}


# ── Inbox Entry Labels ────────────────────────────────────


class InboxEntryLabelsRequest(BaseModel):
    labels: list[str]


@app.get("/api/inbox/entries/{entry_id}/labels")
def get_inbox_entry_labels(entry_id: int):
    """Labels that will be carried over when the entry is added to the library
    (explicit entry labels + labels from matched rules)."""
    store = get_inbox_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"labels": store.get_entry_effective_labels(entry_id)}


@app.put("/api/inbox/entries/{entry_id}/labels")
def set_inbox_entry_labels(entry_id: int, data: InboxEntryLabelsRequest):
    """Set the labels on an inbox entry. These will be carried over
    to the paper when it is added to the library."""
    store = get_inbox_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    store.set_entry_labels(entry_id, data.labels)
    return {"status": "ok"}


# ── Inbox Note ────────────────────────────────────────────


@app.get("/api/papers/{key}/inbox-note")
def get_inbox_note(key: str):
    """Get the inbox note for a paper (stored in ai-data.json)."""
    repo = get_repo()
    ai_data = repo.load_ai_data(key)
    note = ai_data.get("inbox_note", "")
    return {"content": note}


@app.put("/api/papers/{key}/inbox-note")
def save_inbox_note(key: str, data: dict):
    """Save the inbox note for a paper (stored in ai-data.json)."""
    repo = get_repo()
    content = data.get("content", "")
    repo.save_ai_data(key, {"inbox_note": content})
    return {"status": "ok"}


# ── Inbox Translation ───────────────────────────────────────


class InboxTranslateTitleRequest(BaseModel):
    title: str


class InboxTranslateAbstractRequest(BaseModel):
    abstract: str


@app.post("/api/inbox/entries/{entry_id}/translate-title")
def inbox_translate_title(entry_id: int, data: InboxTranslateTitleRequest):
    """Translate an inbox entry's title and save the result."""
    store = get_inbox_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)

    from paper_vault.ai import translate_title_abstract

    result = translate_title_abstract(title=data.title, abstract="", target_lang="zh")
    translated_title = (result.get("title") or "").strip()
    store.update_translation(entry_id, translated_title=translated_title)
    return {"translated_title": translated_title}


@app.post("/api/inbox/entries/{entry_id}/translate-abstract")
def inbox_translate_abstract(entry_id: int, data: InboxTranslateAbstractRequest):
    """Translate an inbox entry's abstract and save the result."""
    store = get_inbox_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)

    from paper_vault.ai import translate_title_abstract

    result = translate_title_abstract(title="", abstract=data.abstract, target_lang="zh")
    translated_abstract = (result.get("abstract") or "").strip()
    store.update_translation(entry_id, translated_abstract=translated_abstract)
    return {"translated_abstract": translated_abstract}


# ── In-memory scan task state ────────────────────────────────

_inbox_scan_tasks: dict[str, dict] = {}
_inbox_scan_lock = threading.Lock()


class FetchInboxRequest(BaseModel):
    since_days: int | None = 3
    date_from: str | None = None
    date_to: str | None = None
    rule_ids: list[int] | None = None
    force_rescan: bool = False


@app.post("/api/inbox/fetch")
def inbox_fetch(data: FetchInboxRequest):
    """Start an inbox scan in the background and return a task_id."""
    store = get_inbox_store()

    config_path = find_config_file()
    if config_path is None:
        return JSONResponse({"error": "Config file not found"}, status_code=400)
    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return JSONResponse({"error": "Cannot read config file"}, status_code=400)

    pubmed_dir = (raw.get("pubmed_data_dir") or "").strip()
    if not pubmed_dir:
        return JSONResponse({"error": "pubmed_data_dir not configured"}, status_code=400)
    if not os.path.isdir(pubmed_dir):
        return JSONResponse({"error": f"Directory not found: {pubmed_dir}"}, status_code=400)

    # Max paper age gate (config.json inbox.max_age_years; 0 = disabled)
    try:
        max_age_years = max(0, int((raw.get("inbox") or {}).get("max_age_years", 3)))
    except (TypeError, ValueError):
        max_age_years = 3

    all_rules = store.list_rules()
    if not all_rules:
        return JSONResponse({"error": "No inbox rules defined"}, status_code=400)

    # Filter rules if specific IDs provided
    if data.rule_ids:
        rule_ids_set = set(data.rule_ids)
        rules = [r for r in all_rules if r["id"] in rule_ids_set]
        if not rules:
            return JSONResponse({"error": "No matching rules found"}, status_code=400)
    else:
        rules = all_rules

    task_id = uuid.uuid4().hex[:12]

    # Compute per-rule content hashes (based on type+value only, not label_name/memo)
    # so that name/memo changes don't trigger re-scans.
    rule_hashes: dict[int, str] = {}
    for r in rules:
        content = json.dumps((r["type"], r["value"]), sort_keys=True)
        rule_hashes[r["id"]] = hashlib.sha256(content.encode()).hexdigest()[:8]

    # Rules only apply to files downloaded after they were created/updated,
    # unless force_rescan is set. This prevents a new/edited rule from
    # re-matching the entire PubMed history and flooding the inbox.
    rule_cutoffs: dict[int, str] = {}
    for r in rules:
        cutoff = (r.get("updated_at") or "").strip() or (r.get("created_at") or "").strip()
        if cutoff:
            rule_cutoffs[r["id"]] = cutoff

    # Library identity index for dedup layer 2: papers already in the library
    # (by PMID or DOI) are never re-added to the inbox. If the search index is
    # not ready yet, dedup is skipped for this fetch and we log it.
    library_pmids: dict[str, str] = {}
    library_dois: dict[str, str] = {}
    # Trash exclusion (dedup layer 3): papers that were ever trashed are never
    # recommended again. Blacklist recorded at trash time, plus the current
    # trash contents (covers papers trashed before this feature existed).
    excluded_pmids: set[str] = set()
    excluded_dois: set[str] = set()
    try:
        repo = get_repo()
        if repo.db_index.is_ready():
            library_pmids, library_dois = repo.db_index.identifier_index()
        else:
            logging.warning(
                "Inbox fetch: search index not ready, skipping 'already in library' dedup"
            )
        excluded_pmids, excluded_dois = store.get_excluded_ids()
        for rec in repo.iter_trashed_records():
            t_pmid = (rec.fields.get("pmid") or "").strip()
            if t_pmid:
                excluded_pmids.add(t_pmid)
            t_doi = (rec.fields.get("doi") or "").strip().lower().rstrip(".")
            if t_doi:
                excluded_dois.add(t_doi)
    except Exception:
        logging.exception("Inbox fetch: failed to build library/trash identity index")

    task_state = {
        "status": "running",
        "logs": [],
        "total_articles": 0,
        "matched": 0,
        "skipped_files": 0,
        "skipped_in_library": 0,
        "skipped_excluded": 0,
        "skipped_old": 0,
        "started_at": time.time(),
        "_scanner": None,  # reference to InboxScanner for cancellation
    }
    with _inbox_scan_lock:
        _inbox_scan_tasks[task_id] = task_state

    def log_callback(msg: str) -> None:
        with _inbox_scan_lock:
            if task_id in _inbox_scan_tasks:
                _inbox_scan_tasks[task_id]["logs"].append(msg)

    def run_scan():
        try:
            from paper_vault.inbox_scanner import InboxScanner

            scanner = InboxScanner(
                store,
                library_pmids=library_pmids,
                library_dois=library_dois,
                excluded_pmids=excluded_pmids,
                excluded_dois=excluded_dois,
                max_age_years=max_age_years,
            )
            with _inbox_scan_lock:
                if task_id in _inbox_scan_tasks:
                    _inbox_scan_tasks[task_id]["_scanner"] = scanner

            result = scanner.scan_all(
                pubmed_dir=pubmed_dir,
                rules=[
                    {
                        "id": r["id"],
                        "type": r["type"],
                        "value": r["value"],
                        "label_name": r["label_name"],
                    }
                    for r in rules
                ],
                prefer="updatefiles",
                latest_count=0,
                since_days=data.since_days,
                date_from=data.date_from,
                date_to=data.date_to,
                force_rescan=data.force_rescan,
                log_callback=log_callback,
                rule_hashes=rule_hashes,
                rule_cutoffs=rule_cutoffs,
            )
            with _inbox_scan_lock:
                if task_id in _inbox_scan_tasks:
                    if result.get("cancelled"):
                        _inbox_scan_tasks[task_id]["status"] = "cancelled"
                    else:
                        _inbox_scan_tasks[task_id]["status"] = "done"
                    _inbox_scan_tasks[task_id]["total_articles"] = result["total"]
                    _inbox_scan_tasks[task_id]["matched"] = result["matched"]
                    _inbox_scan_tasks[task_id]["skipped_files"] = result["skipped_files"]
                    _inbox_scan_tasks[task_id]["skipped_in_library"] = result.get(
                        "skipped_in_library", 0
                    )
                    _inbox_scan_tasks[task_id]["skipped_excluded"] = result.get(
                        "skipped_excluded", 0
                    )
                    _inbox_scan_tasks[task_id]["skipped_old"] = result.get("skipped_old", 0)
        except Exception as e:
            log_callback(f"\nERROR: {e}")
            with _inbox_scan_lock:
                if task_id in _inbox_scan_tasks:
                    _inbox_scan_tasks[task_id]["status"] = "error"
                    _inbox_scan_tasks[task_id]["error"] = str(e)
        finally:
            with _inbox_scan_lock:
                if task_id in _inbox_scan_tasks:
                    _inbox_scan_tasks[task_id]["_scanner"] = None

    thread = threading.Thread(target=run_scan, daemon=True)
    thread.start()

    return {"success": True, "task_id": task_id}


@app.post("/api/inbox/fetch-cancel/{task_id}")
def inbox_fetch_cancel(task_id: str):
    """Cancel a running fetch task."""
    with _inbox_scan_lock:
        task = _inbox_scan_tasks.get(task_id)
        if task is None:
            return JSONResponse({"error": "Task not found"}, status_code=404)
        if task["status"] != "running":
            return JSONResponse({"error": "Task is not running"}, status_code=400)
        scanner = task.get("_scanner")
        if scanner:
            scanner.cancel()
        task["status"] = "cancelling"
        task["logs"].append("Cancelling scan... (will stop after current article)")
    return {"success": True}


@app.get("/api/inbox/fetch-progress/{task_id}")
def inbox_fetch_progress(task_id: str):
    """Get the current progress of a fetch task."""
    with _inbox_scan_lock:
        task = _inbox_scan_tasks.get(task_id)
    if task is None:
        return JSONResponse({"error": "Task not found"}, status_code=404)
    return {
        "status": task["status"],
        "logs": task["logs"],
        "total_articles": task["total_articles"],
        "matched": task["matched"],
        "skipped_files": task["skipped_files"],
        "skipped_in_library": task.get("skipped_in_library", 0),
        "skipped_excluded": task.get("skipped_excluded", 0),
        "skipped_old": task.get("skipped_old", 0),
        "started_at": task.get("started_at"),
        "error": task.get("error"),
    }


@app.post("/api/inbox/fetch-cleanup/{task_id}")
def inbox_fetch_cleanup(task_id: str):
    """Remove a completed fetch task from memory."""
    with _inbox_scan_lock:
        _inbox_scan_tasks.pop(task_id, None)
    return {"success": True}


@app.get("/api/inbox/scan-records")
def list_scan_records():
    """List scan history records."""
    return {"items": get_inbox_store().list_scan_records(limit=50)}


# ── Helpers ────────────────────────────────────────────────────


def _find_pdf_filename(repo, key: str) -> str | None:
    """Return the filename of the first PDF in the paper's files directory."""
    files_dir = repo.files_dir(key)
    if not files_dir.exists():
        return None
    for f in files_dir.iterdir():
        if f.is_file() and f.suffix.lower() == ".pdf":
            return f.name
    return None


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
