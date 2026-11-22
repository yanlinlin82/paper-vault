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
from contextlib import asynccontextmanager
from datetime import date
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from paper_vault.ai import (
    chat_about_paper,
    get_fulltext_for_key,
    summarize_paper,
    translate_text,
    translate_title_abstract,
)
from paper_vault.ai_data_routes import ai_data_router
from paper_vault.ai_routes import ai_router
from paper_vault.authors import (
    format_authors,
    from_payload,
    parse_authors,
)
from paper_vault.bibtex import BibEntry, build_entry_text, parse_entries
from paper_vault.citation_routes import citation_router
from paper_vault.config import load_deepseek_config
from paper_vault.config_routes import config_router

# download_paper_pdf is used by create_paper; set_download_cookies is
# re-exported for the existing test seam (tests patch it on this module).
from paper_vault.downloader import download_paper_pdf, set_download_cookies  # noqa: F401
from paper_vault.file_routes import file_router
from paper_vault.inbox_routes import inbox_router
from paper_vault.inbox_store import InboxStore
from paper_vault.label_routes import label_router
from paper_vault.lookup import lookup_id
from paper_vault.models import PaperRecord
from paper_vault.paths import InvalidPathError
from paper_vault.pdf_util import find_pdf_file  # noqa: F401
from paper_vault.repository import PaperRepository, _validate_key, build_key, finalize_key
from paper_vault.trash_routes import trash_router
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
app.include_router(label_router)
app.include_router(trash_router)
app.include_router(config_router)
app.include_router(ai_data_router)
app.include_router(file_router)
app.include_router(inbox_router)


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


# ── Touch ─────────────────────────────────────────────────────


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



