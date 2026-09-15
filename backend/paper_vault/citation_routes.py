"""Citation-graph REST endpoints.

Lets the UI locate a library paper by PMID/DOI and read the citation
relations persisted in ``data/citations.json``.  Business logic lives in
``paper_vault.citations``; ``get_repo`` is imported lazily to avoid a
circular import with ``api.py`` (which includes this router).
"""

from __future__ import annotations

import logging
from urllib.error import HTTPError, URLError

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse

from paper_vault.bibtex import arxiv_from_fields
from paper_vault.citations import (
    annotate_library_keys,
    identifiers_from_fields,
    node_id,
    normalize_doi,
)
from paper_vault.models import PaperRecord

logger = logging.getLogger(__name__)

citation_router = APIRouter(prefix="/api/citations", tags=["citations"])


def _get_repo():
    from paper_vault.api import get_repo

    return get_repo()


def _library_identifier_maps(repo) -> tuple[dict[str, str], dict[str, str]]:
    """Return ``(pmid→key, doi→key)`` maps, or empty maps if the index is cold."""
    if repo.db_index.is_ready():
        return repo.db_index.identifier_index()
    logger.warning("Citations: search index not ready, related papers are not linked")
    return {}, {}


def _relation_payload(repo, rec: PaperRecord) -> dict:
    """Build the relations response for one library paper."""
    pmid, doi = identifiers_from_fields(rec.fields)
    arxiv = arxiv_from_fields(rec.fields)
    record = repo.citations.find(pmid, doi)
    pmid_to_key, doi_to_key = _library_identifier_maps(repo)

    references = (
        annotate_library_keys(record.get("references", []), pmid_to_key, doi_to_key)
        if record
        else []
    )
    citations = (
        annotate_library_keys(record.get("citations", []), pmid_to_key, doi_to_key)
        if record
        else []
    )

    return {
        "key": rec.key,
        "node": node_id(pmid, doi),
        "pmid": pmid,
        "doi": doi,
        "arxiv": arxiv,
        "has_data": record is not None,
        "fetched_at": (record or {}).get("fetched_at"),
        # Totals from the data source may exceed the stored (capped) lists.
        "reference_count": (record or {}).get("reference_count", len(references)),
        "citation_count": (record or {}).get("citation_count", len(citations)),
        "references": references,
        "citations": citations,
    }


@citation_router.get("/locate")
def locate_paper(
    pmid: str | None = Query(None),
    doi: str | None = Query(None),
):
    """Find the library paper identified by *pmid* or *doi*."""
    pmid_clean = (pmid or "").strip()
    doi_clean = normalize_doi(doi)
    if not pmid_clean and not doi_clean:
        return JSONResponse({"error": "Provide pmid or doi"}, status_code=400)

    repo = _get_repo()
    key = repo.find_key_by_identifier(pmid=pmid_clean or None, doi=doi_clean or None)
    if key is None:
        return JSONResponse({"found": False, "error": "Paper not found"}, status_code=404)

    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"found": False, "error": "Paper not found"}, status_code=404)

    from paper_vault.api import to_api_dict

    return {"found": True, "key": key, "paper": to_api_dict(rec, repo)}


@citation_router.get("/stats")
def citation_stats():
    """Return node/link counters for the stored citation graph."""
    return _get_repo().citations.stats()


@citation_router.post("/refresh-all")
def refresh_all(force: bool = Query(False)):
    """Start a background refresh of the citation graph for the whole library.

    Papers that already have stored data are skipped unless ``force`` is set.
    """
    repo = _get_repo()
    started = repo.citation_job.start(repo, force=force)
    return {
        "status": "started" if started else "already_running",
        "progress": repo.citation_job.snapshot(),
    }


@citation_router.get("/refresh-all/progress")
def refresh_all_progress():
    """Return a snapshot of the batch refresh (total/current/percent/counters)."""
    return _get_repo().citation_job.snapshot()


@citation_router.post("/refresh-all/cancel")
def refresh_all_cancel():
    """Ask the running batch refresh to stop after the current paper."""
    repo = _get_repo()
    repo.citation_job.cancel()
    return {"status": "cancelling", "progress": repo.citation_job.snapshot()}


@citation_router.get("/{key}")
def get_relations(key: str):
    """Return the stored references/citations for a library paper.

    ``references`` are works the paper cites; ``citations`` are works citing
    it.  Each related work carries a ``key`` field when it is also in the
    library, so the UI can navigate straight to it.
    """
    repo = _get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)
    return _relation_payload(repo, rec)


@citation_router.post("/{key}/refresh")
def refresh_relations(key: str):
    """Fetch fresh relations for a library paper from OpenAlex."""
    repo = _get_repo()
    rec = repo.load(key)
    if rec is None:
        return JSONResponse({"error": "Paper not found"}, status_code=404)

    pmid, doi = identifiers_from_fields(rec.fields)
    arxiv = arxiv_from_fields(rec.fields) or None
    if not pmid and not doi and not arxiv:
        return JSONResponse(
            {"error": "Paper has no PMID, DOI, or arXiv ID to look up"}, status_code=400
        )

    try:
        repo.citations.refresh(pmid=pmid or None, doi=doi or None, arxiv=arxiv)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except HTTPError as exc:
        if exc.code == 404:
            return JSONResponse(
                {"error": "Paper not found in OpenAlex"}, status_code=404
            )
        return JSONResponse(
            {"error": f"OpenAlex request failed (HTTP {exc.code})"},
            status_code=502,
        )
    except URLError as exc:
        return JSONResponse({"error": f"Network error: {exc.reason}"}, status_code=502)

    return _relation_payload(repo, rec)
