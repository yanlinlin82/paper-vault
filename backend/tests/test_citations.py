"""Tests for the citation graph module (identifiers, OpenAlex, store)."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import pytest

import paper_vault.citations
from paper_vault.citations import (
    CitationBatchJob,
    CitationStore,
    _fetch_citing_works,
    _fetch_referenced_works,
    _nodes_from_results,
    _throttle,
    _work_to_node,
    annotate_library_keys,
    fetch_relations,
    identifiers_from_fields,
    node_id,
    normalize_doi,
)
from paper_vault.repository import PaperRepository


@pytest.fixture(autouse=True)
def _reset_throttle() -> None:
    """Reset request pacing so tests never sleep unexpectedly long."""
    paper_vault.citations._last_request_at = 0.0
    yield


def _wait_for(job: CitationBatchJob, timeout: float = 5.0) -> None:
    """Wait until the background batch job reports it is no longer running."""
    deadline = time.time() + timeout
    while job.is_running and time.time() < deadline:
        time.sleep(0.01)
    assert not job.is_running, "batch job did not finish in time"


def _node_record(pmid: str = "", doi: str = "") -> dict:
    return {
        "id": pmid or doi,
        "pmid": pmid,
        "doi": doi,
        "references": [],
        "citations": [],
    }


class _FakeRepo:
    """Minimal stand-in exposing only what ``CitationBatchJob`` needs."""

    def __init__(self, candidates: list[dict]) -> None:
        self._candidates = candidates

    def citation_candidates(self) -> list[dict]:
        return self._candidates


class TestNormalizeDoi:
    """DOI normalization used for graph keys."""

    def test_bare_doi_lowercased(self) -> None:
        assert normalize_doi("10.1000/AbC") == "10.1000/abc"

    def test_trailing_dot_stripped(self) -> None:
        assert normalize_doi("10.1000/abc.") == "10.1000/abc"

    def test_url_prefix_stripped(self) -> None:
        assert normalize_doi("https://doi.org/10.1000/abc") == "10.1000/abc"
        assert normalize_doi("http://dx.doi.org/10.1000/abc") == "10.1000/abc"

    def test_doi_scheme_prefix_stripped(self) -> None:
        assert normalize_doi("doi:10.1000/abc") == "10.1000/abc"

    def test_missing_returns_empty(self) -> None:
        assert normalize_doi(None) == ""
        assert normalize_doi("  ") == ""


class TestNodeId:
    """Node key = PMID when present, else normalized DOI."""

    def test_prefers_pmid(self) -> None:
        assert node_id("12345678", "10.1000/abc") == "12345678"

    def test_falls_back_to_doi(self) -> None:
        assert node_id("", "10.1000/ABC") == "10.1000/abc"

    def test_empty_when_no_identifier(self) -> None:
        assert node_id(None, None) == ""


class TestIdentifiersFromFields:
    def test_reads_and_normalizes(self) -> None:
        fields = {"pmid": " 12345678 ", "doi": "https://doi.org/10.1000/X"}
        assert identifiers_from_fields(fields) == ("12345678", "10.1000/x")

    def test_missing_fields(self) -> None:
        assert identifiers_from_fields({}) == ("", "")


class TestAnnotateLibraryKeys:
    def test_resolves_pmid_then_doi(self) -> None:
        nodes = [
            {"id": "111", "pmid": "111", "doi": "10.1/a"},
            {"id": "10.2/b", "pmid": "", "doi": "10.2/b"},
            {"id": "10.3/c", "pmid": "", "doi": "10.3/c"},
        ]
        result = annotate_library_keys(nodes, {"111": "key_a"}, {"10.2/b": "key_b"})
        assert [n["key"] for n in result] == ["key_a", "key_b", None]

    def test_does_not_mutate_input(self) -> None:
        nodes = [{"id": "111", "pmid": "111", "doi": ""}]
        annotate_library_keys(nodes, {}, {})
        assert "key" not in nodes[0]


class TestWorkToNode:
    def test_prefers_pmid_key(self) -> None:
        node = _work_to_node(
            {
                "ids": {
                    "pmid": "https://pubmed.ncbi.nlm.nih.gov/111",
                    "doi": "https://doi.org/10.1/Ab",
                },
                "title": " A paper ",
                "publication_year": 2024,
            }
        )
        assert node == {
            "id": "111",
            "pmid": "111",
            "doi": "10.1/ab",
            "title": "A paper",
            "year": 2024,
        }

    def test_doi_only_uses_display_name(self) -> None:
        node = _work_to_node(
            {"ids": {"doi": "https://doi.org/10.1/ab"}, "display_name": "Fallback"}
        )
        assert node is not None
        assert node["id"] == "10.1/ab"
        assert node["pmid"] == ""
        assert node["title"] == "Fallback"

    def test_none_without_identifiers(self) -> None:
        assert _work_to_node({"ids": {"openalex": "https://openalex.org/W1"}}) is None

    def test_non_int_year_dropped(self) -> None:
        node = _work_to_node(
            {"ids": {"doi": "https://doi.org/10.1/a"}, "publication_year": "2024"}
        )
        assert node is not None
        assert "year" not in node


class TestNodesFromResults:
    def test_dedupes_and_drops_unkeyable(self) -> None:
        results = [
            {"ids": {"pmid": "https://pubmed.ncbi.nlm.nih.gov/111"}},
            {"ids": {"doi": "https://doi.org/10.1/a"}},
            {"ids": {"doi": "https://doi.org/10.1/A"}},  # duplicate after normalization
            {"ids": {"openalex": "https://openalex.org/W1"}},
            "not-a-dict",
        ]
        nodes = _nodes_from_results(results)
        assert [n["id"] for n in nodes] == ["111", "10.1/a"]

    def test_non_list_returns_empty(self) -> None:
        assert _nodes_from_results(None) == []
        assert _nodes_from_results({"a": 1}) == []


class TestFetchHelpers:
    @patch("paper_vault.citations.fetch_json")
    def test_referenced_works_batched_by_50(self, mock_fetch) -> None:
        mock_fetch.return_value = {"results": []}
        _fetch_referenced_works([f"W{i}" for i in range(60)])

        assert mock_fetch.call_count == 2
        first_url = mock_fetch.call_args_list[0][0][0]
        second_url = mock_fetch.call_args_list[1][0][0]
        assert first_url.startswith(
            "https://api.openalex.org/works?filter=openalex_id:W0|W1"
        )
        assert "per-page=50" in first_url
        assert "openalex_id:W50" in second_url

    @patch("paper_vault.citations.fetch_json")
    def test_citing_works_paginate_and_dedupe(self, mock_fetch) -> None:
        mock_fetch.side_effect = [
            {
                "results": [{"ids": {"doi": "https://doi.org/10.1/a"}}],
                "meta": {"next_cursor": "c2"},
            },
            {
                "results": [
                    {"ids": {"doi": "https://doi.org/10.1/a"}},  # repeated across pages
                    {"ids": {"doi": "https://doi.org/10.1/b"}},
                ],
                "meta": {"next_cursor": None},
            },
        ]
        nodes = _fetch_citing_works("W9")

        assert [n["id"] for n in nodes] == ["10.1/a", "10.1/b"]
        assert mock_fetch.call_count == 2
        assert "filter=cites:W9" in mock_fetch.call_args_list[0][0][0]
        assert "cursor=c2" in mock_fetch.call_args_list[1][0][0]


class TestFetchRelations:
    """OpenAlex request building and parsing (mocked network)."""

    _TARGET = {
        "id": "https://openalex.org/W999",
        "ids": {
            "openalex": "https://openalex.org/W999",
            "doi": "https://doi.org/10.1000/target",
            "pmid": "https://pubmed.ncbi.nlm.nih.gov/12345678",
        },
        "title": "Target Paper",
        "publication_year": 2024,
        "referenced_works": ["https://openalex.org/W1", "https://openalex.org/W2"],
        "referenced_works_count": 2,
        "cited_by_count": 1,
    }
    _REFS = {
        "results": [
            {
                "ids": {
                    "pmid": "https://pubmed.ncbi.nlm.nih.gov/111",
                    "doi": "https://doi.org/10.1000/ref1",
                },
                "title": "Ref One",
                "publication_year": 2000,
            },
            {"ids": {"openalex": "https://openalex.org/W2"}, "title": "No id"},
        ]
    }
    _CITES = {
        "results": [
            {"ids": {"doi": "https://doi.org/10.1000/cit1"}, "publication_year": 2025},
            {"ids": {"pmid": "https://pubmed.ncbi.nlm.nih.gov/111"}},
        ],
        "meta": {"next_cursor": None},
    }

    @patch("paper_vault.citations.fetch_json")
    def test_parses_references_and_citations(self, mock_fetch) -> None:
        mock_fetch.side_effect = [self._TARGET, self._REFS, self._CITES]
        node = fetch_relations(pmid="12345678", doi="10.1000/target")

        assert node["id"] == "12345678"
        # The ref with pmid+doi collapses to one node keyed by the PMID; the
        # OpenAlex-id-only work is dropped. reference_count stays the true total.
        assert [r["id"] for r in node["references"]] == ["111"]
        assert [c["id"] for c in node["citations"]] == ["10.1000/cit1", "111"]
        assert node["reference_count"] == 2
        assert node["citation_count"] == 1
        assert node["source"] == "openalex"
        assert node["fetched_at"]

        assert mock_fetch.call_args_list[0][0][0] == (
            "https://api.openalex.org/works/pmid:12345678"
        )
        assert mock_fetch.call_args_list[1][0][0].startswith(
            "https://api.openalex.org/works?filter=openalex_id:W1|W2"
        )
        assert mock_fetch.call_args_list[2][0][0].startswith(
            "https://api.openalex.org/works?filter=cites:W999"
        )

    @patch("paper_vault.citations.fetch_json")
    def test_doi_only_normalized_in_url(self, mock_fetch) -> None:
        mock_fetch.side_effect = [self._TARGET, self._REFS, self._CITES]
        fetch_relations(doi="https://doi.org/10.1000/Target")
        assert mock_fetch.call_args_list[0][0][0] == (
            "https://api.openalex.org/works/doi:10.1000/target"
        )

    @patch("paper_vault.citations.fetch_json")
    def test_no_citation_request_when_cited_by_zero(self, mock_fetch) -> None:
        target = {**self._TARGET, "cited_by_count": 0}
        mock_fetch.side_effect = [target, self._REFS]
        node = fetch_relations(pmid="12345678")

        assert node["citations"] == []
        assert node["citation_count"] == 0
        assert mock_fetch.call_count == 2

    def test_requires_an_identifier(self) -> None:
        with pytest.raises(ValueError, match="No PMID, DOI, or arXiv ID"):
            fetch_relations()

    @patch("paper_vault.citations.fetch_json")
    def test_raises_when_result_has_no_ids(self, mock_fetch) -> None:
        mock_fetch.return_value = {"ids": {}, "title": "x"}
        with pytest.raises(ValueError, match="no PMID or DOI"):
            fetch_relations(pmid="1")

    @patch("paper_vault.citations.fetch_json")
    def test_network_error_propagates(self, mock_fetch) -> None:
        mock_fetch.side_effect = HTTPError("u", 404, "Not Found", {}, None)
        with pytest.raises(HTTPError):
            fetch_relations(pmid="1")


class TestCitationStore:
    def test_missing_file_returns_empty_graph(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        data = store.load()
        assert data == {"version": 1, "nodes": {}}
        assert store.get("111") is None

    def test_put_and_get_roundtrip(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        record = {"id": "111", "pmid": "111", "doi": "", "references": [], "citations": []}
        store.put(record)

        assert store.get("111") == record
        assert store.stats()["nodes"] == 1
        on_disk = json.loads(store.path.read_text(encoding="utf-8"))
        assert on_disk["updated_at"]

    def test_save_uses_atomic_writer_and_restrictive_mode(self, tmp_path: Path) -> None:
        """The graph file must not be world-writable and must leave no temp file."""
        store = CitationStore(tmp_path)
        store.put({"id": "1", "pmid": "1", "doi": "", "references": [], "citations": []})

        assert store.path.stat().st_mode & 0o777 == 0o644
        assert list(tmp_path.glob("*.tmp")) == []

    def test_put_replaces_existing_node(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        store.put({"id": "111", "pmid": "111", "doi": "", "references": [], "citations": []})
        store.put(
            {
                "id": "111",
                "pmid": "111",
                "doi": "",
                "references": [{"id": "222"}],
                "citations": [],
            }
        )

        assert store.stats() == {
            "nodes": 1,
            "reference_links": 1,
            "citation_links": 0,
            "updated_at": store.load()["updated_at"],
        }

    def test_corrupt_file_returns_empty_graph(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        store.path.write_text("{not json", encoding="utf-8")
        assert store.load()["nodes"] == {}

    def test_non_dict_nodes_returns_empty_graph(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        store.path.write_text('{"version": 1, "nodes": []}', encoding="utf-8")
        assert store.load()["nodes"] == {}

    @patch("paper_vault.citations.fetch_json")
    def test_refresh_persists_fetched_record(self, mock_fetch, tmp_path: Path) -> None:
        mock_fetch.return_value = {
            "id": "https://openalex.org/W1",
            "ids": {"pmid": "https://pubmed.ncbi.nlm.nih.gov/111"},
            "referenced_works": [],
            "cited_by_count": 0,
        }
        store = CitationStore(tmp_path)
        record = store.refresh(pmid="111")
        assert store.get(record["id"]) == record


class TestCitationStoreFind:
    """Lookup matches on either identifier, not just the stored key."""

    def _store_with_pmid_node(self, tmp_path: Path) -> CitationStore:
        store = CitationStore(tmp_path)
        store.put(
            {
                "id": "42468523",  # keyed by the PMID OpenAlex resolved
                "pmid": "42468523",
                "doi": "10.1016/j.cell.2026.06.032",
                "references": [{"id": "1"}],
                "citations": [],
            }
        )
        return store

    def test_finds_by_doi_when_keyed_by_pmid(self, tmp_path: Path) -> None:
        store = self._store_with_pmid_node(tmp_path)
        record = store.find(doi="https://doi.org/10.1016/J.CELL.2026.06.032")
        assert record is not None
        assert record["id"] == "42468523"

    def test_finds_by_pmid_exact_key(self, tmp_path: Path) -> None:
        store = self._store_with_pmid_node(tmp_path)
        assert store.find(pmid="42468523") is not None

    def test_returns_none_when_absent(self, tmp_path: Path) -> None:
        store = self._store_with_pmid_node(tmp_path)
        assert store.find(doi="10.1/other") is None
        assert store.find() is None


class TestFindKeyByIdentifier:
    """Repository lookup by PMID/DOI (filesystem and index paths)."""

    def _repo(self, tmp_path: Path) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.save_fields(
            "hill_2014_x",
            "article",
            {
                "title": "X",
                "author": "Hill",
                "year": "2014",
                "pmid": "25532226",
                "doi": "10.1000/ABC.",
            },
        )
        repo.save_fields(
            "mei_2020_y",
            "article",
            {"title": "Y", "author": "Mei", "year": "2020", "doi": "10.1000/def"},
        )
        return repo

    def test_finds_by_pmid_filesystem(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        assert repo.find_key_by_identifier(pmid="25532226") == "hill_2014_x"

    def test_finds_by_normalized_doi_filesystem(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        assert repo.find_key_by_identifier(doi="https://doi.org/10.1000/abc") == "hill_2014_x"

    def test_finds_doi_only_paper(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        assert repo.find_key_by_identifier(doi="10.1000/def") == "mei_2020_y"

    def test_no_identifier_returns_none(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        assert repo.find_key_by_identifier() is None

    def test_unknown_identifier_returns_none(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        assert repo.find_key_by_identifier(pmid="99999999") is None

    def test_finds_via_ready_index(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        repo.db_index.rebuild(repo)
        assert repo.db_index.is_ready()

        assert repo.find_key_by_identifier(pmid="25532226") == "hill_2014_x"
        assert repo.find_key_by_identifier(doi="10.1000/def") == "mei_2020_y"


class TestThrottle:
    """OpenAlex requests are paced so a batch refresh is not rate-limited."""

    @patch("paper_vault.citations.time.sleep")
    def test_paces_consecutive_requests(self, mock_sleep) -> None:
        _throttle()  # first request: nothing to wait for
        _throttle()  # immediately after: must wait out the interval
        mock_sleep.assert_called()


class TestCitationBatchJob:
    """Background refresh of the whole library."""

    def test_updates_every_candidate_and_finishes(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        job = CitationBatchJob(store)
        repo = _FakeRepo(
            [
                {"key": "k1", "pmid": "1", "doi": "", "arxiv": ""},
                {"key": "k2", "pmid": "", "doi": "10.1/a", "arxiv": ""},
            ]
        )

        with patch(
            "paper_vault.citations.fetch_relations",
            side_effect=[_node_record(pmid="1"), _node_record(doi="10.1/a")],
        ) as mock_fetch:
            assert job.start(repo) is True
            _wait_for(job)

        snap = job.snapshot()
        assert snap["status"] == "ready"
        assert (snap["total"], snap["current"]) == (2, 2)
        assert snap["updated"] == 2
        assert (snap["skipped"], snap["failed"]) == (0, 0)
        assert mock_fetch.call_count == 2
        assert store.get("1") is not None
        assert store.get("10.1/a") is not None

    def test_no_candidates_finishes_ready(self, tmp_path: Path) -> None:
        job = CitationBatchJob(CitationStore(tmp_path))
        job.start(_FakeRepo([]))
        _wait_for(job)

        snap = job.snapshot()
        assert snap["status"] == "ready"
        assert (snap["total"], snap["current"]) == (0, 0)

    def test_skips_stored_papers_unless_forced(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        store.put(_node_record(pmid="1"))
        repo = _FakeRepo([{"key": "k1", "pmid": "1", "doi": "", "arxiv": ""}])
        job = CitationBatchJob(store)

        with patch("paper_vault.citations.fetch_relations") as mock_fetch:
            job.start(repo)
            _wait_for(job)

        assert job.snapshot()["skipped"] == 1
        mock_fetch.assert_not_called()

        with patch(
            "paper_vault.citations.fetch_relations",
            return_value=_node_record(pmid="1"),
        ) as mock_fetch:
            job.start(repo, force=True)
            _wait_for(job)

        assert mock_fetch.call_count == 1
        assert job.snapshot()["updated"] == 1

    def test_records_failures_and_keeps_going(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        repo = _FakeRepo(
            [
                {"key": "bad", "pmid": "1", "doi": "", "arxiv": ""},
                {"key": "good", "pmid": "2", "doi": "", "arxiv": ""},
            ]
        )
        job = CitationBatchJob(store)

        def fake_fetch(pmid=None, doi=None, arxiv=None):
            if pmid == "1":
                raise ValueError("boom")
            return _node_record(pmid="2")

        with patch("paper_vault.citations.fetch_relations", side_effect=fake_fetch):
            job.start(repo)
            _wait_for(job)

        snap = job.snapshot()
        assert snap["status"] == "ready"
        assert (snap["updated"], snap["failed"]) == (1, 1)
        assert "bad" in (snap["last_error"] or "")
        assert store.get("2") is not None

    def test_cancel_stops_early(self, tmp_path: Path) -> None:
        store = CitationStore(tmp_path)
        repo = _FakeRepo(
            [
                {"key": f"k{i}", "pmid": str(i), "doi": "", "arxiv": ""}
                for i in range(30)
            ]
        )
        job = CitationBatchJob(store)

        def cancel_during_first(pmid=None, doi=None, arxiv=None):
            job.cancel()
            return _node_record(pmid=str(pmid))

        with patch(
            "paper_vault.citations.fetch_relations", side_effect=cancel_during_first
        ):
            job.start(repo)
            _wait_for(job)

        snap = job.snapshot()
        assert snap["status"] == "ready"
        assert snap["phase"] == "cancelled"
        assert snap["total"] == 30
        assert snap["current"] == 1  # stopped after the paper in flight

    def test_start_rejects_concurrent_run(self, tmp_path: Path) -> None:
        job = CitationBatchJob(CitationStore(tmp_path))
        repo = _FakeRepo([{"key": "k1", "pmid": "1", "doi": "", "arxiv": ""}])
        entered = threading.Event()
        release = threading.Event()

        def blocking_fetch(pmid=None, doi=None, arxiv=None):
            entered.set()
            release.wait(timeout=5)
            return _node_record(pmid="1")

        with patch("paper_vault.citations.fetch_relations", side_effect=blocking_fetch):
            assert job.start(repo) is True
            assert entered.wait(timeout=5)
            try:
                assert job.start(repo) is False
            finally:
                release.set()
            _wait_for(job)

    def test_concurrent_start_calls_select_one_runner(self, tmp_path: Path) -> None:
        """Eight simultaneous starts must elect exactly one batch."""
        job = CitationBatchJob(CitationStore(tmp_path))
        repo = _FakeRepo([{"key": "k1", "pmid": "1", "doi": "", "arxiv": ""}])
        entered = threading.Event()
        release = threading.Event()

        def blocking_fetch(pmid=None, doi=None, arxiv=None):
            entered.set()
            release.wait(timeout=5)
            return _node_record(pmid="1")

        results: list[bool] = []
        with patch("paper_vault.citations.fetch_relations", side_effect=blocking_fetch):
            threads = [
                threading.Thread(target=lambda: results.append(job.start(repo)))
                for _ in range(8)
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=5)

            assert entered.wait(timeout=5)
            release.set()
            _wait_for(job)

        assert results.count(True) == 1
        assert results.count(False) == 7


class TestCitationCandidates:
    """Repository-side candidate list for the batch refresh."""

    def _repo(self, tmp_path: Path) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.save_fields(
            "aaa_2024_x",
            "article",
            {"title": "A", "pmid": "111", "doi": "10.1/a"},
        )
        repo.save_fields("bbb_2024_y", "article", {"title": "B"})  # no identifier
        repo.save_fields(
            "ccc_2024_z",
            "article",
            {"title": "C", "eprint": "2105.1", "archiveprefix": "arXiv"},
        )
        return repo

    def test_filesystem_scan(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        by_key = {c["key"]: c for c in repo.citation_candidates()}

        assert set(by_key) == {"aaa_2024_x", "ccc_2024_z"}
        assert by_key["aaa_2024_x"]["pmid"] == "111"
        assert by_key["aaa_2024_x"]["doi"] == "10.1/a"
        assert by_key["ccc_2024_z"]["arxiv"] == "2105.1"

    def test_index_path_agrees_with_filesystem(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        repo.db_index.rebuild(repo)
        assert repo.db_index.is_ready()

        by_key = {c["key"]: c for c in repo.citation_candidates()}
        assert set(by_key) == {"aaa_2024_x", "ccc_2024_z"}
        assert by_key["ccc_2024_z"]["arxiv"] == "2105.1"


class TestOpenAlexUrlEncoding:
    def test_doi_is_percent_encoded(self) -> None:
        """A DOI containing a fragment must not truncate the OpenAlex path."""
        captured: dict[str, str] = {}

        def _fake_fetch(url: str) -> dict:
            captured["url"] = url
            return {
                "ids": {"doi": "https://doi.org/10.1000/a#b"},
                "id": "https://openalex.org/W1",
                "referenced_works": [],
                "cited_by_count": 0,
            }

        with patch("paper_vault.citations._fetch", side_effect=_fake_fetch):
            fetch_relations(doi="10.1000/a#b")

        assert "%23" in captured["url"]
        assert "#" not in captured["url"]


class TestCitingPaginationGuard:
    def test_repeated_cursor_terminates(self) -> None:
        calls = {"n": 0}

        def _fake_fetch(url: str) -> dict:
            calls["n"] += 1
            return {
                "results": [{"ids": {"doi": "10.1/x"}, "id": "W1"}],
                "meta": {"next_cursor": "*"},
            }

        with patch("paper_vault.citations._fetch", side_effect=_fake_fetch):
            nodes = _fetch_citing_works("W1")

        assert calls["n"] == 1
        assert nodes
