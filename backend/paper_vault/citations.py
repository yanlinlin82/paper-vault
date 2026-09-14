"""Citation graph between library papers.

The relations a paper has to other works — what it cites (``references``) and
what cites it (``citations``) — are persisted in a standalone
``citations.json`` at the root of the data directory.  Keeping the graph in
its own file (instead of inside each paper directory) lets a future version
move it into SQLite without touching the per-paper layout.

Node keys
---------
A work is keyed by its PMID when it has one, otherwise by its normalized DOI.
PMIDs are digits only while DOIs always contain a ``/`` (prefix ``10.xxxx``),
so the two key spaces cannot collide and no extra prefix is needed.  Use
:func:`node_id` to compute a key and :func:`normalize_doi` for DOI input.

A library paper rarely carries the same identifier set as the external
database: a paper stored with only a DOI is often returned with a PMID too.
Look nodes up with :meth:`CitationStore.find`, which matches on *either*
identifier, rather than by exact key.

File schema (``<data>/citations.json``)::

    {
      "version": 1,
      "updated_at": "2026-09-14T08:00:00+00:00",
      "nodes": {
        "12345678": {
          "id": "12345678",
          "pmid": "12345678",
          "doi": "10.1000/example",
          "title": "Example paper",
          "year": 2024,
          "reference_count": 59,
          "citation_count": 0,
          "references": [
            {"id": "87654321", "pmid": "87654321", "doi": "", "title": "…", "year": 1975}
          ],
          "citations": [],
          "source": "openalex",
          "fetched_at": "2026-09-14T08:00:00+00:00"
        }
      }
    }

Relation data comes from the **OpenAlex** API: the target work yields
``referenced_works`` (OpenAlex IDs, hydrated to DOIs/PMIDs in batches) and
``cited_by_count`` (the citing works are fetched with ``filter=cites:``).  The
file is a cache — losing it only means the next refresh re-queries OpenAlex.
"""

from __future__ import annotations

import json
import re
import threading
from datetime import UTC, datetime
from pathlib import Path

from .http_client import fetch_json

OPENALEX_WORKS_URL = "https://api.openalex.org/works"

# ``ids`` carries DOI/PMID, which is all a node needs; title/year make a
# related work readable even when it is not in the library.
_OPENALEX_SELECT = "ids,doi,title,publication_year"

# OpenAlex OR-filters accept at most 50 values, and per-page caps at 200.
_REFERENCE_BATCH = 50
_CITATION_PAGE = 200

# Cap each direction so a paper cited thousands of times stays usable. The
# true totals are kept as ``reference_count`` / ``citation_count``.
MAX_RELATIONS = 500

SCHEMA_VERSION = 1
CITATIONS_FILE = "citations.json"

_ARXIV_VERSION_RE = re.compile(r"v\d+$")

_DOI_URL_PREFIXES = (
    "https://doi.org/",
    "http://doi.org/",
    "https://dx.doi.org/",
    "http://dx.doi.org/",
    "doi:",
)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def normalize_doi(doi: str | None) -> str:
    """Return the canonical form of *doi* used as a graph key.

    Strips a DOI URL/``doi:`` prefix, surrounding whitespace, a trailing dot,
    and lower-cases the result (DOIs are case-insensitive).  Returns ``""``
    for missing input.
    """
    value = (doi or "").strip()
    if not value:
        return ""

    lowered = value.lower()
    for prefix in _DOI_URL_PREFIXES:
        if lowered.startswith(prefix):
            value = value[len(prefix) :]
            break

    return value.strip().rstrip(".").lower()


def node_id(pmid: str | None, doi: str | None) -> str:
    """Return the graph key for a work: PMID when present, else its DOI."""
    pmid_clean = (pmid or "").strip()
    if pmid_clean:
        return pmid_clean
    return normalize_doi(doi)


def identifiers_from_fields(fields: dict) -> tuple[str, str]:
    """Return ``(pmid, normalized_doi)`` for a BibTeX field dict."""
    pmid = (fields.get("pmid") or "").strip()
    return pmid, normalize_doi(fields.get("doi"))


def annotate_library_keys(
    nodes: list[dict],
    pmid_to_key: dict[str, str],
    doi_to_key: dict[str, str],
) -> list[dict]:
    """Return copies of *nodes* with a ``key`` field resolved from the library.

    ``key`` is the citekey of the matching library paper, or ``None`` when the
    related work is not in the library.  ``pmid_to_key``/``doi_to_key`` come
    from ``PaperDbIndex.identifier_index()``.
    """
    result: list[dict] = []
    for node in nodes:
        key = None
        pmid = (node.get("pmid") or "").strip()
        if pmid:
            key = pmid_to_key.get(pmid)
        if key is None:
            doi = normalize_doi(node.get("doi"))
            if doi:
                key = doi_to_key.get(doi)
        enriched = dict(node)
        enriched["key"] = key
        result.append(enriched)
    return result


def _id_suffix(value: object) -> str:
    """Return the last path segment of an OpenAlex identifier URL."""
    text = str(value or "").strip()
    return text.rsplit("/", 1)[-1] if text else ""


def _work_to_node(work: dict) -> dict | None:
    """Build a lightweight node from an OpenAlex work.

    Returns ``None`` when the work carries neither a PMID nor a DOI, since it
    then cannot be keyed in the graph.
    """
    ids = work.get("ids") or {}
    pmid = _id_suffix(ids.get("pmid"))
    doi = normalize_doi(ids.get("doi") or work.get("doi"))
    if not pmid and not doi:
        return None

    node: dict = {"id": node_id(pmid, doi), "pmid": pmid, "doi": doi}
    title = str(work.get("title") or work.get("display_name") or "").strip()
    if title:
        node["title"] = title
    year = work.get("publication_year")
    if isinstance(year, int):
        node["year"] = year
    return node


def _nodes_from_results(results: object) -> list[dict]:
    """Convert an OpenAlex result list, dropping unkeyable duplicates."""
    nodes: list[dict] = []
    seen: set[str] = set()
    if not isinstance(results, list):
        return nodes

    for item in results:
        if not isinstance(item, dict):
            continue
        node = _work_to_node(item)
        if node is None or node["id"] in seen:
            continue
        seen.add(node["id"])
        nodes.append(node)
    return nodes


def _openalex_path_id(pmid: str, doi: str, arxiv: str) -> str | None:
    """Return the path segment that addresses the work in OpenAlex."""
    if pmid:
        return f"pmid:{pmid}"
    if doi:
        return f"doi:{doi}"
    if arxiv:
        # arXiv works are registered under their DataCite DOI.
        return f"doi:10.48550/arxiv.{_ARXIV_VERSION_RE.sub('', arxiv)}"
    return None


def _fetch_referenced_works(openalex_ids: list[str]) -> list[dict]:
    """Hydrate OpenAlex IDs to nodes, 50 per request."""
    nodes: list[dict] = []
    for start in range(0, len(openalex_ids), _REFERENCE_BATCH):
        chunk = openalex_ids[start : start + _REFERENCE_BATCH]
        url = (
            f"{OPENALEX_WORKS_URL}?filter=openalex_id:{'|'.join(chunk)}"
            f"&select={_OPENALEX_SELECT}&per-page={_REFERENCE_BATCH}"
        )
        nodes.extend(_nodes_from_results(fetch_json(url).get("results")))
    return nodes


def _fetch_citing_works(openalex_id: str) -> list[dict]:
    """Fetch the works citing *openalex_id*, cursor-paginated up to the cap."""
    nodes: list[dict] = []
    cursor = "*"
    while cursor and len(nodes) < MAX_RELATIONS:
        url = (
            f"{OPENALEX_WORKS_URL}?filter=cites:{openalex_id}"
            f"&select={_OPENALEX_SELECT}&per-page={_CITATION_PAGE}&cursor={cursor}"
        )
        data = fetch_json(url)
        nodes.extend(_nodes_from_results(data.get("results")))
        cursor = (data.get("meta") or {}).get("next_cursor") or ""

    # Cursors can repeat a work across page boundaries; dedupe, then cap.
    deduped: list[dict] = []
    seen: set[str] = set()
    for node in nodes:
        if node["id"] in seen:
            continue
        seen.add(node["id"])
        deduped.append(node)
    return deduped[:MAX_RELATIONS]


def fetch_relations(
    pmid: str | None = None,
    doi: str | None = None,
    arxiv: str | None = None,
) -> dict:
    """Fetch and build the node record for one work from OpenAlex.

    Raises ``ValueError`` when no usable identifier is given or the returned
    work has no PMID/DOI, and ``urllib.error.HTTPError``/``URLError`` on
    network failure (the caller decides how to surface it).
    """
    path_id = _openalex_path_id(
        (pmid or "").strip(), normalize_doi(doi), (arxiv or "").strip()
    )
    if path_id is None:
        raise ValueError("No PMID, DOI, or arXiv ID available for citation lookup")

    work = fetch_json(f"{OPENALEX_WORKS_URL}/{path_id}")
    node = _work_to_node(work)
    if node is None:
        raise ValueError("OpenAlex returned no PMID or DOI for this work")

    work_id = _id_suffix(work.get("id"))
    ref_ids = [
        _id_suffix(ref) for ref in (work.get("referenced_works") or [])
    ][:MAX_RELATIONS]

    node["references"] = _fetch_referenced_works(ref_ids) if ref_ids else []
    node["citations"] = (
        _fetch_citing_works(work_id)
        if work_id and (work.get("cited_by_count") or 0) > 0
        else []
    )
    node["reference_count"] = work.get("referenced_works_count", len(ref_ids))
    node["citation_count"] = work.get("cited_by_count", len(node["citations"]))
    node["source"] = "openalex"
    node["fetched_at"] = _now()
    return node


class CitationStore:
    """Persist the citation graph in ``<data>/citations.json``.

    The JSON file is the source of truth for now; the flat ``nodes`` map is
    designed to be mirrorable into SQLite later without a data migration.

    Writes are serialized per process by a lock (like ``labels.json`` the file
    has no cross-process locking), and ``load()`` tolerates a missing or
    corrupt file by returning an empty graph, so the file can be deleted to
    force a rebuild.
    """

    def __init__(self, root: Path) -> None:
        self.root = root
        self.path = root / CITATIONS_FILE
        self._write_lock = threading.Lock()

    def load(self) -> dict:
        """Return the whole graph, or an empty one when absent or corrupt."""
        empty = {"version": SCHEMA_VERSION, "nodes": {}}
        if not self.path.exists():
            return empty
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return empty
        if not isinstance(data.get("nodes"), dict):
            return empty
        data.setdefault("version", SCHEMA_VERSION)
        return data

    def _save(self, data: dict) -> None:
        """Persist the graph atomically, stamping the update time."""
        data["version"] = SCHEMA_VERSION
        data["updated_at"] = _now()
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        tmp.replace(self.path)
        try:
            self.path.chmod(0o666)
        except PermissionError:
            pass  # Non-fatal: the file may be owned by another user

    def get(self, node: str) -> dict | None:
        """Return the stored record for an exact graph key, or ``None``."""
        return self.load()["nodes"].get(node)

    def find(self, pmid: str | None = None, doi: str | None = None) -> dict | None:
        """Return the node matching *pmid* or *doi*, or ``None``.

        Matches on either identifier, so a paper stored with only a DOI still
        finds the node keyed by the PMID that OpenAlex resolved for it.
        """
        pmid_clean = (pmid or "").strip()
        doi_clean = normalize_doi(doi)
        if not pmid_clean and not doi_clean:
            return None

        nodes = self.load()["nodes"]
        if pmid_clean and pmid_clean in nodes:
            return nodes[pmid_clean]
        if doi_clean and doi_clean in nodes:
            return nodes[doi_clean]

        # The stored key may come from the other identifier; scan as a fallback.
        for record in nodes.values():
            if pmid_clean and (record.get("pmid") or "").strip() == pmid_clean:
                return record
            if doi_clean and normalize_doi(record.get("doi")) == doi_clean:
                return record
        return None

    def put(self, record: dict) -> None:
        """Insert or replace one node record."""
        with self._write_lock:
            data = self.load()
            data["nodes"][record["id"]] = record
            self._save(data)

    def refresh(
        self,
        pmid: str | None = None,
        doi: str | None = None,
        arxiv: str | None = None,
    ) -> dict:
        """Fetch the relations for one work and persist them."""
        record = fetch_relations(pmid=pmid, doi=doi, arxiv=arxiv)
        self.put(record)
        return record

    def stats(self) -> dict:
        """Return aggregate counters for the stored graph."""
        data = self.load()
        nodes = data["nodes"]
        return {
            "nodes": len(nodes),
            "reference_links": sum(len(n.get("references", [])) for n in nodes.values()),
            "citation_links": sum(len(n.get("citations", [])) for n in nodes.values()),
            "updated_at": data.get("updated_at"),
        }
