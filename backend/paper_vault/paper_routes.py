"""Paper CRUD, listing, lookup, stats and reindex REST endpoints.

Extracted from ``api.py`` as part of the domain split. Shared serializers and
the repository/inbox singletons stay in ``api.py`` and are resolved through
``_api()`` at call time, which keeps the existing test seams and avoids an
import cycle.
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import urllib.error
from datetime import date

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from paper_vault.bibtex import BibEntry, build_entry_text, parse_entries
from paper_vault.label_manager import LabelsDataError
from paper_vault.lookup import detect_id_type, lookup_id
from paper_vault.paper_urls import normalize_urls, urls_from_fields_and_meta
from paper_vault.repository import _validate_key, finalize_key
from paper_vault.url_utils import (
    ArticleMetadata,
    doi_to_article_urls,
    extract_id_from_url_or_fetch,
    fetch_page_metadata,
    fetch_page_metadata_detailed,
)

paper_router = APIRouter(prefix="/api", tags=["papers"])


def _api():
    from paper_vault import api

    return api


def _get_repo():
    return _api().get_repo()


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


@paper_router.get("/papers")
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
    api = _api()
    for name, value in (("date_from", date_from), ("date_to", date_to)):
        error = _validate_date_arg(value, name)
        if error is not None:
            return error

    repo = _get_repo()
    db = repo.db_index

    # Resolve the label filter against labels.json (the source of truth) rather
    # than the index's cached ``labels`` column: an external rewrite of
    # labels.json leaves that column stale, and filtering on it silently
    # returned no papers while the sidebar still showed a non-zero count.
    label_keys: set[str] | None = None
    if label:
        try:
            label_keys = repo.labels.matching_keys(
                label, include_sub=label_include_sub
            )
        except LabelsDataError:
            # Corrupt labels.json is reported by the label endpoints; the list
            # degrades to the index answer instead of failing.
            logging.exception("label filter: labels.json unreadable, using the index")
        else:
            if not label_keys:
                return {"items": [], "total": 0}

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
        return api._list_papers_from_filesystem(repo, limit, offset, **fallback_kwargs)

    try:
        rows, total = db.search(
            query=query,
            year=year,
            entry_type=entry_type,
            author=author,
            title=title,
            label=label,
            label_include_sub=label_include_sub,
            keys=label_keys,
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
            query,
            sort_by,
            sort_dir,
            limit,
            offset,
        )
        return api._list_papers_from_filesystem(repo, limit, offset, **fallback_kwargs)
    except Exception:
        logging.exception("Unexpected error in list_papers")
        return api._list_papers_from_filesystem(repo, limit, offset, **fallback_kwargs)

    items = []
    for row in rows:
        try:
            items.append(api.to_api_dict(row, repo))
        except (KeyError, OSError, json.JSONDecodeError):
            logging.exception(
                "Skipping corrupt index row %s", row["key"] if row else "?"
            )
            continue
    return {"items": items, "total": total}


def _calendar_query_terms(db, query: str | None) -> list[str] | None:
    """Return FTS terms for the filesystem fallback, or None if unusable."""
    text = (query or "").strip()
    if not text:
        return []
    terms = db._fts_terms(text)
    return terms or None


def _record_matches_terms(rec, terms: list[str]) -> bool:
    haystack = "\n".join(
        [
            rec.key,
            rec.fields.get("title", ""),
            rec.fields.get("author", ""),
            rec.fields.get("year", ""),
            rec.raw_bib,
            ",".join(rec.labels),
        ]
    ).lower()
    return all(
        re.search(rf"(?<!\w){re.escape(term.lower())}", haystack)
        for term in terms
    )


def _labels_match_spec(
    labels: list[str], spec: str, include_sub: bool
) -> bool:
    def _normalise(name: str) -> str:
        return "/".join(part.strip() for part in name.split("/") if part.strip())

    targets = [
        _normalise(target)
        for target in spec.split(",")
        if target.strip()
    ]
    if not targets:
        return False
    normalised = {_normalise(label) for label in labels}
    return all(
        any(
            label == target
            or (include_sub and label.startswith(target + "/"))
            for label in normalised
        )
        for target in targets
    )


@paper_router.get("/papers/calendar")
def calendar_counts(
    year: int | None = Query(None),
    source: str = Query("papers"),
    label: str | None = Query(None),
    query: str | None = Query(None),
    entry_type: str | None = Query(None, alias="type"),
    entry_type_param: str | None = Query(None, alias="entry_type"),
    label_include_sub: bool = Query(False),
    preset: str | None = Query(None),
) -> dict:
    api = _api()
    entry_type = entry_type or entry_type_param
    if source in ("inbox", "archived"):
        # Inbox sources keep their own calendar path and ignore paper filters.
        store = api.get_inbox_store()
        return store.calendar_counts(
            str(year) if year else None, archived=(source == "archived")
        )

    repo = _get_repo()
    db = repo.db_index

    label_keys: set[str] | None = None
    if label:
        try:
            label_keys = repo.labels.matching_keys(
                label, include_sub=label_include_sub
            )
        except LabelsDataError:
            logging.exception(
                "calendar label filter: labels.json unreadable, using the index"
            )
        else:
            if not label_keys:
                return {}

    if db.is_ready():
        return db.calendar_counts(
            str(year) if year else None,
            label=label,
            keys=label_keys,
            entry_type=entry_type,
            preset=preset,
            query=query,
            label_include_sub=label_include_sub,
        )

    query_terms = _calendar_query_terms(db, query)
    if query_terms is None:
        return {}
    records = repo.search_svc.search_filesystem(
        query=None,
        entry_type=entry_type,
        preset=preset,
    )
    counts: dict[str, int] = {}
    for rec in records:
        if label:
            if label_keys is not None:
                if rec.key not in label_keys:
                    continue
            elif not _labels_match_spec(
                rec.labels, label, label_include_sub
            ):
                continue
        if query_terms and not _record_matches_terms(rec, query_terms):
            continue
        if not rec.added_at:
            continue
        day = rec.added_at[:10]
        if year is not None and not day.startswith(str(year)):
            continue
        counts[day] = counts.get(day, 0) + 1
    return counts


@paper_router.get("/papers/position")
def paper_position(
    key: str = Query(...),
    sort_by: str | None = Query(None),
    sort_dir: str | None = Query(None),
):
    """Return a paper's zero-based position in the current sort order.

    Lets the UI jump to a paper that is outside its 2000-item cache instead of
    silently failing to locate it.
    """
    repo = _get_repo()
    position = repo.db_index.position_of(key, sort_by=sort_by, sort_dir=sort_dir)
    if position is None:
        return JSONResponse(
            {"error": "Paper not found or index not ready"}, status_code=404
        )
    return {"key": key, "position": position}


@paper_router.get("/papers/{key}")
def get_paper(key: str) -> dict:
    repo = _get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return _api().to_api_dict(rec, repo)


@paper_router.post("/papers/lookup")
def lookup_paper(data: dict):
    """Look up metadata for a DOI/PMID/PMCID/arXiv ID or URL.

    Returns a single paper dict (backward-compatible), or a ``candidates``
    list when multiple sources are available (e.g. URL + extracted DOI).
    """
    api = _api()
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
    except ValueError as exc:
        if clean_id.startswith("10."):
            article_urls = doi_to_article_urls(clean_id)
            for article_url in article_urls:
                meta = fetch_page_metadata(article_url)
                if meta.title:
                    return api._article_metadata_to_paper_dict(
                        meta, clean_id, article_url
                    )
            if article_urls:
                return {
                    "url_fallback": True,
                    "url": article_urls[0],
                    "title": "",
                    "doi": clean_id,
                    "url_suggestion": "Could not find metadata for this DOI.",
                }
        if detect_id_type(clean_id) is not None:
            # Well-formed ID whose lookup found nothing: report the provider
            # message as a not-found, not as an unrecognised format.
            return JSONResponse({"error": str(exc)}, status_code=404)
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
                    return api._article_metadata_to_paper_dict(
                        meta, clean_id, article_url
                    )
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
        logging.warning("Metadata lookup failed for %s: %s", clean_id, exc)
        return JSONResponse(
            {
                "error": (
                    "Metadata lookup failed "
                    f"(the provider returned HTTP {exc.code})."
                )
            },
            status_code=502,
        )
    except Exception:
        # Log the detail server-side; the client gets a stable message so a
        # traceback fragment or upstream response body cannot leak out.
        logging.exception("Metadata lookup failed for %s", clean_id)
        return JSONResponse(
            {"error": "Metadata lookup failed due to an internal error."},
            status_code=502,
        )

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


@paper_router.post("/pages/extract")
def extract_page_metadata(data: dict):
    url = (data.get("url") or "").strip()
    if not url:
        return JSONResponse({"error": "url is required"}, status_code=400)
    result = fetch_page_metadata(url)
    return result


@paper_router.post("/papers")
def create_paper(data: dict) -> dict:
    api = _api()
    repo = _get_repo()
    key = (data.get("key") or "").strip()
    key = finalize_key(key)
    if not key:
        return JSONResponse({"error": "key is required"}, status_code=400)
    try:
        _validate_key(key)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    entry_type = data.get("entry_type", "article")
    fields = api._apply_structured_authors(data, data.get("fields", {}))
    raw_bib = data.get("raw_bib", "")
    download = data.get("download_pdf", False)
    raw_urls = data.get("urls")
    requested_urls = normalize_urls(raw_urls) if isinstance(raw_urls, list) else None
    if requested_urls is not None:
        if requested_urls:
            fields["url"] = requested_urls[0]
        else:
            fields.pop("url", None)

    # Automatically resolve key conflicts via letter-suffix disambiguation
    key = repo.resolve_unique_paper_key(key)

    if raw_bib:
        entries = parse_entries(raw_bib)
        if entries:
            # Update the entry key to match the resolved unique key
            entries[0].key = key
            entries[0].raw = build_entry_text(
                entries[0].entry_type, key, entries[0].fields
            )
            repo.save_entry(entries[0], overwrite=True)
        else:
            return JSONResponse({"error": "Invalid BibTeX"}, status_code=400)
    else:
        repo.save_fields(key, entry_type, fields, overwrite=True)

    if requested_urls is not None:
        repo.set_urls(key, requested_urls)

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
                result = api.download_paper_pdf(entry, repo.files_dir(key))
                if result.get("status") == "ok":
                    repo.db_index.sync_file_info(key, repo)
            except (OSError, PermissionError, json.JSONDecodeError):
                logging.exception("PDF download failed for %s", key)

    repo.db_index.upsert(key, repo)
    return api.to_api_dict(rec, repo)


@paper_router.put("/papers/{key}")
def update_paper(key: str, data: dict) -> dict:
    api = _api()
    repo = _get_repo()
    if not repo.exists(key):
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    entry_type = data.get("entry_type")
    fields = api._apply_structured_authors(data, data.get("fields") or {})
    raw_urls = data.get("urls")
    has_urls = isinstance(raw_urls, list)
    requested_urls = normalize_urls(raw_urls) if has_urls else None
    urls_to_store: list[str] | None = None
    if fields or entry_type or has_urls:
        rec = repo.load(key)
        if rec is None:
            return JSONResponse({"error": "Paper not found"}, status_code=404)
        # Always merge onto the stored fields.  A partial payload (for example
        # only ``title``) must not erase authors, year, or identifiers.
        merged = dict(rec.fields)
        merged.update(fields)
        if requested_urls is not None:
            urls_to_store = requested_urls
        elif "url" in fields:
            # Legacy single-URL payload: keep the stored extra URLs beside the
            # new primary value.
            stored_urls = rec.urls or urls_from_fields_and_meta(rec.fields, {})
            urls_to_store = normalize_urls([fields.get("url") or "", *stored_urls[1:]])
        if urls_to_store is not None:
            if urls_to_store:
                merged["url"] = urls_to_store[0]
            else:
                merged.pop("url", None)
        final_key = repo.save_fields_auto_key(key, entry_type or rec.entry_type, merged)
    else:
        final_key = key

    if urls_to_store is not None:
        repo.set_urls(final_key, urls_to_store)

    rec = repo.load(final_key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    result = api.to_api_dict(rec, repo)
    # Signal a re-key to the frontend so open tabs can be re-pointed.
    result["previous_key"] = key if final_key != key else None
    return result


@paper_router.post("/papers/{key}/star")
def set_star(key: str, data: dict):
    repo = _get_repo()
    color = (data.get("color") or "").strip()
    if not color:
        return JSONResponse({"error": "color is required"}, status_code=400)
    ok = repo.set_star(key, color)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"star": color}


@paper_router.delete("/papers/{key}/star")
def remove_star(key: str):
    repo = _get_repo()
    ok = repo.remove_star(key)
    if not ok:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return {"status": "ok"}


@paper_router.get("/stats")
def get_stats() -> dict:
    repo = _get_repo()
    db = repo.db_index
    if db.is_ready():
        return db.get_stats()
    # Index still building — return empty stats.
    return {"total": 0, "by_type": {}, "by_year": {}, "starred": 0}


@paper_router.post("/papers/{key}/touch")
def touch_paper(key: str):
    repo = _get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    try:
        repo.update_last_read(key)
    except PermissionError:
        pass
    return {"status": "ok"}


@paper_router.post("/reindex")
def start_reindex():
    api = _api()
    repo = _get_repo()
    db = repo.db_index
    if db.progress.status == "building":
        return {"status": "already_building", "progress": db.progress.snapshot()}
    api._trigger_rebuild_async(repo, db)
    return {"status": "started", "progress": db.progress.snapshot()}


@paper_router.get("/reindex/progress")
def reindex_progress():
    repo = _get_repo()
    return repo.db_index.progress.snapshot()
