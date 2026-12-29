"""Browser-extension bridge endpoints (``/api/extension/*``).

The Chrome extension shipped in ``chrome-extension/`` talks to this module and
nothing else.  It cannot mint the per-launch API token the Electron shell gives
the renderer, so the shell persists a stable *extension token* (exported as
``PAPER_VAULT_EXTENSION_TOKEN``) and the security middleware in ``api.py``
accepts it for this prefix alone.

Adding a paper from a browser tab resolves metadata in this order:

1. the identifiers the page itself carries (``citation_doi`` /
   ``citation_pmid``, read in the browser from the page's own meta tags),
   looked up with ``lookup.lookup_id``;
2. an identifier embedded in the URL (arXiv/DOI/PubMed/PMC patterns), through
   the same lookup — the pattern match needs no network, and the page itself is
   never re-fetched: the popup already read its ``citation_*`` tags, which is
   what the backend's own HTML scan would look at;
3. neither resolves — the page is stored as it stands, as ``article`` when it
   carries a DOI or PMID and ``misc`` otherwise.

The target directory is the label currently selected in the app's sidebar: the
renderer publishes it on ``ui_bus`` and this module reads it back.  A ``label``
in the request wins, which is what the popup uses when the user overrides it.
Labels are referenced, never created (see ``docs/label-policy.md``); an unknown
name is reported back in ``skipped_label`` instead of being minted.

When the paper is already in the library the request turns into an update: the
fields the record is missing are filled from the page (and a stale identifier is
replaced), the label and the PDF are still applied.  Because that overwrites
stored metadata the popup sends ``merge: null`` first: the endpoint then answers
``needs_merge`` with the pending changes and writes nothing, and the user
answers with ``merge: true`` (absorb) or ``false`` (keep the record as it is).
"""

from __future__ import annotations

import json
import logging
import urllib.error

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from paper_vault import __version__, ui_bus
from paper_vault.authors import first_author_family
from paper_vault.bibtex import BibEntry
from paper_vault.citations import normalize_doi
from paper_vault.lookup import lookup_id
from paper_vault.paper_urls import normalize_urls
from paper_vault.pdf_util import find_pdf_file
from paper_vault.repository import build_key
from paper_vault.url_utils import ArticleMetadata, fetch_page_metadata, match_url

extension_router = APIRouter(prefix="/api/extension", tags=["extension"])

#: The liveness probe is the one endpoint without a token: the extension needs
#: it to discover the port the Electron shell picked for this launch.  It
#: answers with the app name so a foreign service on the same port cannot be
#: mistaken for Paper Vault.
PING_PATH = "/api/extension/ping"

_SCHEMA = 1


def _get_repo():
    from paper_vault.api import get_repo

    return get_repo()


def _api():
    from paper_vault import api

    return api


class AddFromPageRequest(BaseModel):
    """One browser tab, as the extension sees it."""

    url: str = ""
    title: str = ""
    doi: str = ""
    pmid: str = ""
    journal: str = ""
    year: str = ""
    authors: list[str] = []
    abstract: str = ""
    label: str | None = None
    download_pdf: bool = False
    #: Whether an existing record absorbs the page's metadata (see
    #: :func:`_update_existing_paper`).  Default ``True`` so a caller that does
    #: not know about the choice still benefits; an interactive client sends
    #: ``null`` to be asked first, then ``true``/``false`` to answer.
    merge: bool | None = True


@extension_router.get("/ping")
def extension_ping() -> dict:
    """Identify the backend; requires no token (see :data:`PING_PATH`)."""
    return {"app": "paper-vault", "schema": _SCHEMA, "version": __version__}


@extension_router.get("/state")
def extension_state() -> dict:
    """Report what the app currently has open, so the popup can preview it."""
    state = ui_bus.get_bus().get_state()
    if state is None:
        return {
            "renderer_connected": False,
            "view": "library",
            "label": "",
            "version": __version__,
        }
    return {
        "renderer_connected": state.get("renderer_connected", False),
        "view": state.get("view", "library"),
        "label": _current_target_label(state),
        "version": __version__,
    }


@extension_router.post("/add")
def add_paper_from_page(req: AddFromPageRequest):
    """Create (or locate) the paper for a browser tab and label it."""
    repo = _get_repo()
    url = req.url.strip()
    if not url and not req.doi.strip() and not req.pmid.strip():
        return JSONResponse(
            {"error": "url, doi or pmid is required"}, status_code=400
        )

    target_label = (req.label or "").strip() or _current_target_label()
    resolved = _resolve_fields(req)
    if resolved is None:
        return JSONResponse(
            {
                "error": (
                    "Could not resolve metadata for this page, and it carries "
                    "no title to store."
                )
            },
            status_code=422,
        )
    entry_type, fields, source = resolved
    title = (fields.get("title") or url).strip()

    existing = repo.find_key_by_identifier(
        pmid=fields.get("pmid"), doi=fields.get("doi")
    ) or repo.find_key_by_url(url)
    rec = repo.load(existing) if existing else None
    if existing and rec is not None:
        return _update_existing_paper(
            repo,
            rec,
            fields=fields,
            url=url,
            source=source,
            target_label=target_label,
            req=req,
        )

    key = repo.resolve_unique_paper_key(
        build_key(
            first_author_family(fields.get("author") or ""),
            fields.get("year") or "",
            fields.get("title") or "",
        )
    )
    urls = normalize_urls([fields.get("url"), url])
    if urls:
        fields["url"] = urls[0]
    repo.save_fields(key, entry_type, fields, overwrite=True)
    if len(urls) > 1:
        repo.set_urls(key, urls)
    label_result = _apply_label(repo, key, target_label)
    pdf_saved, _ = _download_pdf(repo, key) if req.download_pdf else (False, "")
    repo.db_index.upsert(key, repo)

    _notify(_created_message(title, label_result["label"]), library_changed=True)
    return {
        "status": "created",
        "key": key,
        "title": title,
        "source": source,
        "target_label": target_label,
        **label_result,
        "pdf": pdf_saved,
    }


# ── helpers ───────────────────────────────────────────────────────


#: Display names for the fields a merge can touch; also sent to the popup so
#: the confirmation prompt and the toast name a field the same way.
_FIELD_LABELS = {
    "title": "标题",
    "author": "作者",
    "year": "年份",
    "journal": "期刊",
    "booktitle": "会议",
    "volume": "卷",
    "number": "期",
    "pages": "页码",
    "publisher": "出版者",
    "doi": "DOI",
    "pmid": "PMID",
    "pmcid": "PMCID",
    "eprint": "预印本号",
    "archiveprefix": "预印本库",
    "abstract": "摘要",
    "keywords": "关键词",
    "url": "链接",
}

#: Identifier fields where the page's value replaces the stored one: the page
#: carries the publisher's own metadata, while the library copy may hold a
#: hand-typed or stale identifier.  Every other field is only ever filled in.
_OVERWRITE_FIELDS = frozenset({"doi", "pmid", "pmcid", "eprint", "archiveprefix"})


def _update_existing_paper(
    repo,
    rec,
    *,
    fields: dict[str, str],
    url: str,
    source: str,
    target_label: str,
    req: AddFromPageRequest,
) -> dict:
    """Answer for a page whose paper is already in the library.

    The stored entry is never replaced wholesale: missing fields are filled
    from the page and a stale identifier is refreshed, while everything the
    library already holds stays (it may have been curated by hand).  With
    ``req.merge is None`` nothing is written at all; the caller gets the list
    of pending changes and answers with ``merge: true``/``false``.
    """
    title = (rec.fields.get("title") or fields.get("title") or url).strip()
    stored_urls = list(rec.urls or [])
    incoming_urls = normalize_urls([fields.get("url"), url])
    added_urls = [value for value in incoming_urls if value not in stored_urls]
    updates = _metadata_changes(rec.fields, fields)
    updates.pop("url", None)
    pending = set(updates)
    if added_urls:
        pending.add("url")

    if req.merge is None and pending:
        changes = []
        for name in sorted(pending):
            if name == "url":
                changes.append(
                    {**_field_entry("url"), "stored": ", ".join(stored_urls)}
                )
            else:
                changes.append(_describe_change(name, rec.fields))
        return {
            "status": "exists",
            "needs_merge": True,
            "key": rec.key,
            "title": title,
            "source": source,
            "target_label": target_label,
            "changes": changes,
        }

    merged = _merge_fields(repo, rec, updates) if req.merge else {}
    merged_names = set(merged)
    if req.merge and added_urls:
        if repo.set_urls(rec.key, [*stored_urls, *added_urls]):
            merged_names.add("url")
        else:
            logging.warning("extension: failed to add URL(s) for %s", rec.key)
    label_result = _apply_label(repo, rec.key, target_label)
    if req.download_pdf:
        pdf_saved, pdf_skipped = _download_pdf(repo, rec.key)
    else:
        pdf_saved, pdf_skipped = False, "not-requested"

    _notify(
        _exists_message(title, merged, pdf_saved),
        library_changed=bool(merged) or pdf_saved,
    )
    result = {
        "status": "exists",
        "key": rec.key,
        "title": title,
        "source": source,
        "target_label": target_label,
        **label_result,
        "merged": [_field_entry(name) for name in sorted(merged_names)],
        "pdf": pdf_saved,
    }
    if pdf_skipped and pdf_skipped != "not-requested":
        result["pdf_skipped"] = pdf_skipped
    return result


def _field_entry(name: str) -> dict[str, str]:
    """Pair a field name with the label the popup shows for it."""
    return {"field": name, "label": _FIELD_LABELS.get(name, name)}


def _describe_change(name: str, stored: dict[str, str]) -> dict[str, str]:
    """Return one pending merge change the way the popup shows it."""
    return {**_field_entry(name), "stored": (stored.get(name) or "").strip()}


def _metadata_changes(
    stored: dict[str, str], incoming: dict[str, str]
) -> dict[str, str]:
    """Return the values *incoming* would add to *stored*.

    A field is filled when the record carries no value for it; an identifier
    (see :data:`_OVERWRITE_FIELDS`) is replaced when the page states a
    different one.  Stored values are never blanked, and a display field the
    library already has (title, journal, abstract, ...) is left alone.
    """
    updates: dict[str, str] = {}
    for name, value in incoming.items():
        new = (value or "").strip()
        if not new:
            continue
        old = (stored.get(name) or "").strip()
        if not old:
            updates[name] = new
        elif name in _OVERWRITE_FIELDS and not _same_identifier(name, old, new):
            updates[name] = new
    return updates


def _same_identifier(name: str, old: str, new: str) -> bool:
    """True when two spellings denote the same identifier."""
    if name == "doi":
        return normalize_doi(old) == normalize_doi(new)
    return old.lower() == new.lower()


def _merge_fields(repo, rec, updates: dict[str, str]) -> dict[str, str]:
    """Write *updates* into *rec*'s entry, returning the fields written.

    The write goes through :meth:`PaperRepository.save_fields`, which rewrites
    ``meta.bib`` and re-syncs the SQLite index.  A failed write costs the
    metadata only; the caller still reports the label and PDF outcome.
    """
    if not updates:
        return {}
    merged = {**rec.fields, **updates}
    try:
        repo.save_fields(rec.key, rec.entry_type, merged, overwrite=True)
    except OSError:
        logging.exception("extension: metadata merge failed for %s", rec.key)
        return {}
    return updates


def _current_target_label(state: dict | None = None) -> str:
    """Return the label the app is currently browsing, or ``""``.

    The renderer reports its filter as ``filters.labels``; the first entry is
    the directory the paper list shows (the UI supports one active label).
    """
    if state is None:
        state = ui_bus.get_bus().get_state() or {}
    filters = state.get("filters") or {}
    for name in filters.get("labels") or []:
        if isinstance(name, str) and name.strip():
            return name.strip()
    return ""


def _resolve_fields(
    req: AddFromPageRequest,
) -> tuple[str, dict[str, str], str] | None:
    """Return ``(entry_type, fields, source)`` for the requested page."""
    for identifier, source in ((req.doi, "doi"), (req.pmid, "pmid")):
        fields = _lookup_fields(identifier, req.url)
        if fields is not None:
            return "article", fields, source

    url = req.url.strip()
    if url:
        clean_id = _pattern_url_id(url)
        if clean_id:
            fields = _lookup_fields(clean_id, url)
            if fields is not None:
                return "article", fields, "url-id"

    return _page_fields(req)


def _lookup_fields(identifier: str, url: str) -> dict[str, str] | None:
    """Look *identifier* up, returning its BibTeX fields or ``None``."""
    identifier = (identifier or "").strip()
    if not identifier:
        return None
    try:
        entry = lookup_id(identifier)
    except (ValueError, urllib.error.URLError, OSError):
        # URLError covers HTTPError; OSError covers timeouts and TLS failures.
        # A provider outage only costs the metadata, not the entry itself, so
        # the caller falls through to the page-level fallback.
        logging.info("extension: lookup failed for %r", identifier, exc_info=True)
        return None
    fields = dict(entry.fields)
    if url and not (fields.get("url") or "").strip():
        fields["url"] = url
    return fields


def _pattern_url_id(url: str) -> str:
    """Return the identifier embedded in *url* itself, or ``""``.

    Only the URL patterns are consulted (no page fetch): the browser already
    read the page's own meta tags, and a blocked publisher would only stall the
    request for the timeout without adding anything.
    """
    try:
        matched = match_url(url)
    except (ValueError, TypeError):
        logging.info("extension: URL pattern match failed for %s", url, exc_info=True)
        return ""
    return matched[1] if matched else ""


def _page_fields(req: AddFromPageRequest) -> tuple[str, dict[str, str], str] | None:
    """Build entry fields from what the browser reported about the page."""
    url = req.url.strip()
    title = req.title.strip()
    meta: ArticleMetadata | None = None
    if not title and url:
        # The browser could not read a title; try the page itself.  A blocked
        # or script-only page yields an empty ArticleMetadata, not an error.
        try:
            meta = fetch_page_metadata(url)
        except (urllib.error.URLError, OSError, ValueError):
            logging.info("extension: page fetch failed for %s", url, exc_info=True)
        if meta is not None:
            title = meta.title.strip()

    if not title and not url:
        return None

    fields: dict[str, str] = {"title": title or url, "url": url}
    authors = [name.strip() for name in req.authors if name.strip()]
    if not authors and meta is not None:
        authors = list(meta.authors)
    if authors:
        fields["author"] = " and ".join(authors)

    doi = req.doi.strip() or (meta.doi if meta is not None else "")
    if doi:
        fields["doi"] = doi
    pmid = req.pmid.strip()
    if pmid:
        fields["pmid"] = pmid

    journal = req.journal.strip() or (meta.journal if meta is not None else "")
    if journal:
        fields["journal"] = journal

    year = req.year.strip() or _year_from_meta(meta)
    if year:
        fields["year"] = year

    abstract = req.abstract.strip() or (
        meta.description if meta is not None else ""
    )
    if abstract:
        fields["abstract"] = abstract

    entry_type = "article" if (doi or pmid) else "misc"
    return entry_type, fields, "page"


def _year_from_meta(meta: ArticleMetadata | None) -> str:
    """Extract a 4-digit year from the page's publication date, if any."""
    if meta is None:
        return ""
    date_published = (meta.date_published or "").strip()
    if len(date_published) >= 4 and date_published[:4].isdigit():
        return date_published[:4]
    return ""


def _apply_label(repo, key: str, label: str) -> dict:
    """Attach *label* to *key* when it exists; never create it."""
    if not label:
        return {"label": None, "skipped_label": None}
    if label not in repo.existing_label_names():
        logging.warning(
            "extension: target label %r does not exist; paper %s left unlabelled",
            label,
            key,
        )
        return {"label": None, "skipped_label": label}
    repo.labels.add_paper_label(key, label)
    repo.db_index.upsert(key, repo)
    return {"label": label, "skipped_label": None}


def _download_pdf(repo, key: str) -> tuple[bool, str]:
    """Download the paper's PDF when it has none yet.

    Returns ``(saved, skipped)``.  *skipped* is ``""`` when the download
    either worked or failed without a reason worth reporting, and one of
    ``"has-pdf"``, ``"no-doi"`` or ``"failed"`` otherwise; the popup shows it
    so that a paper left without a PDF is not a silent outcome.
    """
    rec = repo.load(key)
    if rec is None:
        return False, ""
    if find_pdf_file(repo.files_dir(key)) is not None:
        # Re-sending a page whose PDF is already attached must not download a
        # second copy.
        return False, "has-pdf"
    if not (rec.fields.get("doi") or "").strip():
        # Every download source is resolved from the DOI; without one there is
        # nothing to try.
        return False, "no-doi"
    entry = BibEntry(
        entry_type=rec.entry_type,
        key=rec.key,
        fields=dict(rec.fields),
        raw=rec.raw_bib,
    )
    try:
        result = _api().download_paper_pdf(entry, repo.files_dir(key))
    except (OSError, PermissionError, json.JSONDecodeError):
        logging.exception("extension: PDF download failed for %s", key)
        return False, "failed"
    if result.get("status") != "ok":
        return False, "failed"
    repo.db_index.sync_file_info(key, repo)
    return True, ""


def _exists_message(title: str, merged: dict[str, str], pdf_saved: bool) -> str:
    """Toast for a page whose paper is already in the library."""
    parts = [f"已在库中：{title}"]
    if merged:
        names = "、".join(_FIELD_LABELS.get(name, name) for name in sorted(merged))
        parts.append(f"已补充{names}")
    if pdf_saved:
        parts.append("PDF 已下载")
    return "，".join(parts)


def _created_message(title: str, label: str | None) -> str:
    if label:
        return f"已添加到「{label}」：{title}"
    return f"已添加到库：{title}"


def _notify(message: str, *, library_changed: bool) -> None:
    """Push a toast (and an optional list reload) to the desktop window.

    Best effort: the queue is a presentation channel, so a full queue or a
    disconnected renderer costs the notification, never the added paper.
    """
    bus = ui_bus.get_bus()
    try:
        bus.enqueue("toast", {"message": message, "level": "info"})
        if library_changed:
            bus.enqueue("reload", {"scope": "library"})
    except ui_bus.BusyError:
        logging.info("extension: UI command queue busy, notification dropped")
