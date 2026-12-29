from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from paper_vault import providers
from paper_vault.abstract_sources import fetch_abstract
from paper_vault.ai_data_routes import ai_data_router
from paper_vault.ai_routes import ai_router
from paper_vault.authors import (
    format_authors,
    from_payload,
    parse_authors,
)
from paper_vault.bibtex import venue_from_fields
from paper_vault.citation_routes import citation_router
from paper_vault.config_routes import config_router
from paper_vault.dedup_routes import dedup_router

# download_paper_pdf is used by create_paper; set_download_cookies is
# re-exported for the existing test seam (tests patch it on this module).
from paper_vault.downloader import download_paper_pdf, set_download_cookies  # noqa: F401
from paper_vault.extension_routes import PING_PATH as EXTENSION_PING_PATH
from paper_vault.extension_routes import extension_router
from paper_vault.file_routes import file_router
from paper_vault.inbox_routes import inbox_router
from paper_vault.inbox_store import InboxStore
from paper_vault.label_manager import LabelsDataError
from paper_vault.label_routes import label_router
from paper_vault.models import PaperRecord
from paper_vault.paper_routes import paper_router
from paper_vault.paper_urls import urls_from_fields_and_meta
from paper_vault.paths import InvalidPathError
from paper_vault.pdf_util import find_pdf_file  # noqa: F401
from paper_vault.repository import PaperRepository, build_key
from paper_vault.trash_routes import trash_router
from paper_vault.ui_routes import ui_router
from paper_vault.url_utils import (
    ArticleMetadata,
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
# Chrome extension origins are accepted for /api/extension/* only: the popup
# runs on one, and the packaged app picks a random backend port that the
# extension discovers.  An id is 32 characters from [a-p] (both packed and
# unpacked extensions).
_EXTENSION_ORIGIN_RE = re.compile(r"^chrome-extension://[a-p]{32}$")
_EXTENSION_PATH_PREFIX = "/api/extension/"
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
    """Reject untrusted Host/Origin headers and require an accepted token.

    Two tokens are accepted: the per-launch one for the whole API, and the
    stable extension token for ``/api/extension/*`` alone (see
    :mod:`paper_vault.extension_routes`).
    """
    host = request.headers.get("host", "").split(":", 1)[0].lower()
    allowed_hosts = set(_ALLOWED_HOSTS)
    if os.getenv("PYTEST_CURRENT_TEST"):
        allowed_hosts.add("testserver")
    if host not in allowed_hosts:
        return JSONResponse({"error": "Invalid Host header"}, status_code=403)

    # Use the decoded ASGI path: URL.path re-parses the string with urlsplit,
    # which truncates at a decoded "#" or "?" and would make a signed URL for
    # such a filename unverifiable.
    path = request.scope.get("path") or request.url.path
    is_extension_route = path.startswith(_EXTENSION_PATH_PREFIX)

    origin = request.headers.get("origin")
    if origin and origin != "null" and not _LOCAL_ORIGIN_RE.match(origin):
        if not (is_extension_route and _EXTENSION_ORIGIN_RE.match(origin)):
            return JSONResponse({"error": "Origin not allowed"}, status_code=403)

    token = os.getenv("PAPER_VAULT_API_TOKEN")
    extension_token = os.getenv("PAPER_VAULT_EXTENSION_TOKEN")
    is_api_path = path.startswith("/api")
    # The extension's liveness probe is how it finds the port of a launch whose
    # token it does not know yet, so it is answered before the token check.
    needs_auth = is_api_path and request.method != "OPTIONS" and path != EXTENSION_PING_PATH

    if needs_auth:
        is_file_route = path.startswith("/api/files/")
        header_token = request.headers.get(_API_TOKEN_HEADER, "")
        query_token = request.query_params.get("token", "") if is_file_route else ""

        authorized = bool(token) and _tokens_equal(header_token, token)
        if not authorized and is_extension_route and extension_token:
            # The browser extension cannot know the per-launch token; it
            # carries the shell's stable extension token, accepted for this
            # prefix alone.
            authorized = _tokens_equal(header_token, extension_token)
        if not authorized and is_file_route and token:
            # Direct <img>/<iframe>/download URLs cannot attach a header.
            # They carry a short-lived, path-scoped signature, so a leaked
            # URL cannot call the rest of the API and expires quickly.
            authorized = verify_file_url_token(path, query_token)
        if not authorized and not token:
            # Standalone backend without the launch token: the Host header is
            # client-controlled and cannot distinguish a remote caller, so
            # only direct loopback clients are trusted.
            client_host = request.client.host if request.client else None
            is_test_client = client_host == "testclient" and os.getenv(
                "PYTEST_CURRENT_TEST"
            )
            authorized = bool(is_test_client) or _is_loopback_address(client_host)
        if not authorized:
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
    # Local dev origins plus the extension's own origin, so a packaged launch
    # whose port the extension had to discover still gets a usable preflight.
    allow_origin_regex=(
        r"^(?:https?://(?:localhost|127\.0\.0\.1)(?::\d+)?|chrome-extension://[a-p]{32})$"
    ),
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
# Include before paper_router so /papers/duplicates is not captured by
# /papers/{key}.
app.include_router(dedup_router)
app.include_router(extension_router)
app.include_router(paper_router)
app.include_router(ui_router)


# Default: XDG_DATA_HOME/paper-vault (typically ~/.local/share/paper-vault)
_XDG_DEFAULT = Path.home() / ".local" / "share" / "paper-vault"
DATA_DIR = Path(os.getenv("PAPER_VAULT_DATA_DIR", str(_XDG_DEFAULT))).resolve()
LOCAL_DATA_DIR = os.getenv("PAPER_VAULT_LOCAL_DATA_DIR", "")

# Package directory (for serving static assets)
_PACKAGE_DIR = Path(__file__).resolve().parent
_STATIC_DIR = _PACKAGE_DIR / "static"

if _STATIC_DIR.is_dir():
    app.mount("/static", StaticFiles(directory=str(_STATIC_DIR)), name="static")

# Wire the lazy providers to this module's DATA_DIR and PaperRepository.
# They are callables, not instances, so monkeypatching either name here still
# takes effect on the next lookup.
providers.configure(
    repo_factory=lambda: PaperRepository(DATA_DIR),
    inbox_factory=lambda: InboxStore(DATA_DIR),
)

# Re-exported so the route modules can keep calling ``api.get_repo()`` etc.
get_repo = providers.get_repo
get_inbox_store = providers.get_inbox_store
_trigger_rebuild_async = providers.trigger_rebuild_async


def _extract_year_from_fields(fields: dict) -> None:
    """Backfill ``year`` from ``date`` if ``year`` is missing."""
    if not fields.get("year") and fields.get("date"):
        m = re.match(r"\d{4}", fields["date"])
        if m:
            fields["year"] = m.group()


def _authors_from_fields(fields: dict) -> list[dict]:
    """Return the structured author list for a paper's fields.

    Converts the BibTeX ``author`` string into a list of ``{family, given, ...}``
    objects so the UI can render and edit authors without exposing BibTeX syntax.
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
        urls = source.urls or urls_from_fields_and_meta(fields, {})
        return {
            "key": source.key,
            "entry_type": source.entry_type,
            **fields,
            "urls": urls,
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
    raw_urls = source["urls"] if "urls" in source.keys() else "[]"
    try:
        urls = json.loads(raw_urls or "[]")
    except (json.JSONDecodeError, TypeError):
        urls = []
    if not isinstance(urls, list):
        urls = []
    return {
        "key": source["key"],
        "entry_type": source["entry_type"],
        **fields,
        "urls": urls,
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
        # The association lives in labels.json, not in the per-record cache, and
        # the resolver keeps ``include_sub`` and the comma-separated AND
        # semantics in one place.
        try:
            keys = repo.labels.matching_keys(label, include_sub=label_include_sub)
        except LabelsDataError:
            logging.exception(
                "filesystem label filter: labels.json unreadable, skipping filter"
            )
        else:
            records = [rec for rec in records if rec.key in keys]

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
        "journal": lambda rec: venue_from_fields(rec.fields).lower(),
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
    else:
        # The article page often carries no description; ask the free abstract
        # sources (Europe PMC, PubMed) instead of leaving the field empty.
        identifier = meta.doi or doi
        abstract = fetch_abstract(doi=identifier) if identifier else ""
        if abstract:
            fields["abstract"] = abstract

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


# ── Helpers ────────────────────────────────────────────────────


def _find_pdf_filename(repo, key: str) -> str | None:
    """Return the filename of the first PDF in the paper's files directory."""
    found = find_pdf_file(repo.files_dir(key))
    return found.name if found is not None else None
