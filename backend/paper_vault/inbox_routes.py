"""Inbox REST endpoints: rules, entries, scan records and fetch tasks.

Extracted from ``api.py`` as part of the domain split. ``get_repo`` and
``get_inbox_store`` are resolved through ``_api()`` at call time so tests can
keep patching ``paper_vault.api`` names and so importing this module cannot
create a cycle with ``api.py``.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
import uuid

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from paper_vault.authors import first_author_family, format_authors, parse_name
from paper_vault.config import find_config_file
from paper_vault.label_policy import suggest, validate_label_path, validate_rule_label
from paper_vault.repository import build_key

inbox_router = APIRouter(prefix="/api", tags=["inbox"])

logger = logging.getLogger(__name__)


def _api():
    from paper_vault import api

    return api


def _get_store():
    return _api().get_inbox_store()


def _label_problems(label_name: str, *, for_rule: bool = False) -> list[str]:
    """Explain why *label_name* may not be used, or return an empty list.

    A rule or an entry may only *reference* an existing label: labels are
    created deliberately (or migrated in bulk), never as a side effect of a
    keyword match.  Keeping creation out of these paths is what stops the
    label tree from growing a new root per rule.
    """
    repo = _api().get_repo()
    policy = repo.labels.policy()
    errors = (
        validate_rule_label(label_name, policy)
        if for_rule
        else validate_label_path(label_name, policy)
    )
    if errors:
        return errors
    existing = repo.existing_label_names()
    if label_name in existing:
        return []
    message = f"label {label_name!r} does not exist; create it first"
    close = suggest(label_name, sorted(existing))
    if close:
        message += " (did you mean: " + ", ".join(close) + "?)"
    return [message]


# ── In-memory scan task state ────────────────────────────────

_inbox_scan_tasks: dict[str, dict] = {}
_inbox_scan_lock = threading.Lock()


@inbox_router.get("/inbox/load-progress")
def inbox_load_progress():
    """Get inbox data loading progress.

    Since the JSON file can be large (hundreds of MB), loading happens
    on first access. This endpoint lets the frontend poll for completion
    and show a progress indicator.
    """
    store = _get_store()
    loaded = store.is_loaded
    # If not loaded yet, someone is probably loading it right now
    warming_up = not loaded
    return {
        "loaded": loaded,
        "warming_up": warming_up,
    }


@inbox_router.get("/inbox/stats")
def inbox_stats():
    """Get inbox entry counts."""
    return _get_store().get_counts()


@inbox_router.get("/inbox/rules")
def list_inbox_rules():
    """List all inbox rules."""
    return {"items": _get_store().list_rules()}


class CreateInboxRuleRequest(BaseModel):
    type: str
    value: str
    label_name: str = ""
    memo: str = ""


@inbox_router.post("/inbox/rules")
def create_inbox_rule(data: CreateInboxRuleRequest):
    """Create a new inbox rule."""
    store = _get_store()
    if data.type not in {"keyword", "author", "affiliation", "journal", "cite"}:
        return JSONResponse({"error": "Invalid rule type"}, status_code=400)
    if not data.value.strip():
        return JSONResponse({"error": "Value is required"}, status_code=400)
    label_name = data.label_name.strip()
    if label_name:
        problems = _label_problems(label_name, for_rule=True)
        if problems:
            return JSONResponse({"error": "; ".join(problems)}, status_code=400)
    rule_id = store.create_rule(
        rule_type=data.type,
        value=data.value.strip(),
        label_name=label_name,
        memo=data.memo.strip(),
    )
    return {"success": True, "id": rule_id}


@inbox_router.put("/inbox/rules/{rule_id}")
def update_inbox_rule(rule_id: int, data: CreateInboxRuleRequest):
    """Update an inbox rule (type, value, label_name, memo)."""
    store = _get_store()
    if data.type not in {"keyword", "author", "affiliation", "journal", "cite"}:
        return JSONResponse({"error": "Invalid rule type"}, status_code=400)
    if not data.value.strip():
        return JSONResponse({"error": "Value is required"}, status_code=400)
    label_name = data.label_name.strip()
    # Validate only a *changed* label: rules written before the policy existed
    # may point at names that no longer resolve, and editing their keyword must
    # not be blocked until the label tree is cleaned up.  Stale references are
    # reported by the label audit instead.
    current = store.get_rule(rule_id)
    if current is None:
        return JSONResponse({"error": "Rule not found"}, status_code=404)
    if label_name and label_name != (current.get("label_name") or ""):
        problems = _label_problems(label_name, for_rule=True)
        if problems:
            return JSONResponse({"error": "; ".join(problems)}, status_code=400)
    ok = store.update_rule(
        rule_id,
        type=data.type,
        value=data.value.strip(),
        label_name=label_name,
        memo=data.memo.strip(),
    )
    if not ok:
        return JSONResponse({"error": "Rule not found"}, status_code=404)
    return {"success": True}


@inbox_router.delete("/inbox/rules/{rule_id}")
def delete_inbox_rule(rule_id: int):
    """Delete an inbox rule."""
    ok = _get_store().delete_rule(rule_id)
    if not ok:
        return JSONResponse({"error": "Rule not found"}, status_code=404)
    return {"success": True}


@inbox_router.get("/inbox/entries")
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
    store = _get_store()
    is_read = None if status == "all" else (status == "read")
    # Parse archived parameter
    archived_filter: bool | None = None
    if archived == "true":
        archived_filter = True
    elif archived == "false":
        archived_filter = False
    q = query.strip() or None
    limit = max(1, min(limit, 500))
    items, total = store.list_entries(
        is_read=is_read,
        query=q,
        limit=limit,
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


@inbox_router.get("/inbox/entries/{entry_id}")
def get_inbox_entry(entry_id: int):
    """Get a single inbox entry with full details."""
    entry = _get_store().get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return entry


@inbox_router.post("/inbox/entries/{entry_id}/mark-read")
def mark_inbox_entry_read(entry_id: int):
    """Mark an inbox entry as read."""
    ok = _get_store().mark_read(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"success": True, "id": entry_id}


@inbox_router.post("/inbox/entries/{entry_id}/restore")
def restore_inbox_entry(entry_id: int):
    """Restore an inbox entry to unread."""
    ok = _get_store().restore_entry(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"success": True, "id": entry_id}


@inbox_router.post("/inbox/entries/{entry_id}/archive")
def archive_inbox_entry(entry_id: int):
    """Archive an inbox entry (move out of inbox without adding to library)."""
    ok = _get_store().archive_entry(entry_id)
    if not ok:
        return JSONResponse(
            {"error": "Entry not found or already archived"}, status_code=404
        )
    return {"success": True, "id": entry_id}


@inbox_router.post("/inbox/entries/{entry_id}/unarchive")
def unarchive_inbox_entry(entry_id: int):
    """Unarchive an inbox entry (move back to inbox)."""
    ok = _get_store().unarchive_entry(entry_id)
    if not ok:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"success": True, "id": entry_id}


class AddToLibraryRequest(BaseModel):
    """Optional note (reason) saved as the paper's Notes when adding an
    inbox entry to the library."""

    note: str = ""


@inbox_router.post("/inbox/entries/{entry_id}/add-to-library")
def add_inbox_entry_to_library(entry_id: int, data: AddToLibraryRequest | None = None):
    """Add an inbox entry's paper to the main library.

    Carries over the entry's effective labels (explicit + rule-derived)
    and an optional reason note written to ``notes.md``.
    """
    store = _get_store()
    repo = _api().get_repo()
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
    inbox_urls = [
        line.strip() for line in (entry["urls"] or "").splitlines() if line.strip()
    ]
    if inbox_urls:
        fields["url"] = inbox_urls[0]

    repo.save_fields(key, "article", fields, overwrite=True)
    if len(inbox_urls) > 1:
        repo.set_urls(key, inbox_urls)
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
    # Labels are *referenced*, never created here.  Auto-creating them was how
    # a rule pointing at a missing name minted a brand-new root label on every
    # add; unknown names are reported back instead, and the entry keeps them so
    # the decision can be replayed after the label is created.
    inbox_labels = store.get_entry_effective_labels(entry_id)
    known_labels = repo.existing_label_names()
    applied_labels = [label for label in inbox_labels if label in known_labels]
    skipped_labels = [label for label in inbox_labels if label not in known_labels]
    for label in applied_labels:
        repo.labels.add_paper_label(key, label)
    if applied_labels:
        repo.db_index.upsert(key, repo)
    if skipped_labels:
        logger.warning(
            "add-to-library: %s skipped %d missing label(s): %s",
            key,
            len(skipped_labels),
            ", ".join(skipped_labels),
        )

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
    return {
        "success": True,
        "key": key,
        "labels": applied_labels,
        "skipped_labels": skipped_labels,
        "paper": _api().to_api_dict(rec, repo) if rec else None,
    }


class InboxEntryLabelsRequest(BaseModel):
    labels: list[str]


@inbox_router.get("/inbox/entries/{entry_id}/labels")
def get_inbox_entry_labels(entry_id: int):
    """Labels that will be carried over when the entry is added to the library
    (explicit entry labels + labels from matched rules)."""
    store = _get_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    return {"labels": store.get_entry_effective_labels(entry_id)}


@inbox_router.put("/inbox/entries/{entry_id}/labels")
def set_inbox_entry_labels(entry_id: int, data: InboxEntryLabelsRequest):
    """Set the labels on an inbox entry. These will be carried over
    to the paper when it is added to the library.

    Every label must already exist: this is the point where the user decides
    what the paper will be labelled with, so an unknown name is rejected here
    rather than silently dropped at add-to-library time.
    """
    store = _get_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)
    wanted = [label.strip() for label in data.labels if label.strip()]
    repo = _api().get_repo()
    known_labels = repo.existing_label_names()
    unknown = [label for label in wanted if label not in known_labels]
    if unknown:
        details = []
        for label in unknown:
            problems = _label_problems(label)
            details.append("; ".join(problems) if problems else label)
        return JSONResponse(
            {"error": "unknown label(s): " + " | ".join(details)},
            status_code=400,
        )
    store.set_entry_labels(entry_id, wanted)
    return {"status": "ok"}


class InboxTranslateTitleRequest(BaseModel):
    title: str


class InboxTranslateAbstractRequest(BaseModel):
    abstract: str


@inbox_router.post("/inbox/entries/{entry_id}/translate-title")
def inbox_translate_title(entry_id: int, data: InboxTranslateTitleRequest):
    """Translate an inbox entry's title and save the result."""
    store = _get_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)

    from paper_vault.ai import translate_title_abstract

    result = translate_title_abstract(title=data.title, abstract="", target_lang="zh")
    translated_title = (result.get("title") or "").strip()
    store.update_translation(entry_id, translated_title=translated_title)
    return {"translated_title": translated_title}


@inbox_router.post("/inbox/entries/{entry_id}/translate-abstract")
def inbox_translate_abstract(entry_id: int, data: InboxTranslateAbstractRequest):
    """Translate an inbox entry's abstract and save the result."""
    store = _get_store()
    entry = store.get_entry(entry_id)
    if entry is None:
        return JSONResponse({"error": "Entry not found"}, status_code=404)

    from paper_vault.ai import translate_title_abstract

    result = translate_title_abstract(title="", abstract=data.abstract, target_lang="zh")
    translated_abstract = (result.get("abstract") or "").strip()
    store.update_translation(entry_id, translated_abstract=translated_abstract)
    return {"translated_abstract": translated_abstract}


class FetchInboxRequest(BaseModel):
    since_days: int | None = 3
    date_from: str | None = None
    date_to: str | None = None
    rule_ids: list[int] | None = None
    force_rescan: bool = False


@inbox_router.post("/inbox/fetch")
def inbox_fetch(data: FetchInboxRequest):
    """Start an inbox scan in the background and return a task_id."""
    store = _get_store()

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
        repo = _api().get_repo()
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


@inbox_router.post("/inbox/fetch-cancel/{task_id}")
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


@inbox_router.get("/inbox/fetch-progress/{task_id}")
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


@inbox_router.post("/inbox/fetch-cleanup/{task_id}")
def inbox_fetch_cleanup(task_id: str):
    """Remove a completed fetch task from memory."""
    with _inbox_scan_lock:
        _inbox_scan_tasks.pop(task_id, None)
    return {"success": True}


@inbox_router.get("/inbox/scan-records")
def list_scan_records():
    """List scan history records."""
    return {"items": _get_store().list_scan_records(limit=50)}
