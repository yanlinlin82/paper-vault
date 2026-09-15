"""Tests for the citation REST endpoints (locate, relations, refresh)."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.bibtex import build_entry_text
from paper_vault.models import PaperRecord


def _record(key: str = "k1", **extra_fields) -> PaperRecord:
    fields = {"title": "T", "author": "Smith", "year": "2024"}
    fields.update(extra_fields)
    raw = build_entry_text("article", key, fields)
    return PaperRecord(
        key=key,
        entry_type="article",
        fields=fields,
        raw_bib=raw,
        directory=Path("/tmp"),
        labels=[],
    )


def _repo_mock() -> MagicMock:
    repo = MagicMock()
    repo.db_index.is_ready.return_value = False
    repo.citations.find.return_value = None
    repo.list_files.return_value = []
    return repo


class TestLocateEndpoint:
    """GET /api/citations/locate — library lookup by PMID/DOI."""

    @patch("paper_vault.api.get_repo")
    def test_found_by_pmid(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.find_key_by_identifier.return_value = "k1"
        repo.load.return_value = _record("k1", pmid="12345678")
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/locate?pmid=12345678")

        assert resp.status_code == 200
        data = resp.json()
        assert data["found"] is True
        assert data["key"] == "k1"
        assert data["paper"]["key"] == "k1"
        repo.find_key_by_identifier.assert_called_once_with(pmid="12345678", doi=None)

    @patch("paper_vault.api.get_repo")
    def test_found_by_doi_is_normalized(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.find_key_by_identifier.return_value = "k1"
        repo.load.return_value = _record("k1", doi="10.1/abc")
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/locate?doi=https://doi.org/10.1/ABC")

        assert resp.status_code == 200
        repo.find_key_by_identifier.assert_called_once_with(pmid=None, doi="10.1/abc")

    def test_missing_both_identifiers_returns_400(self) -> None:
        resp = TestClient(app).get("/api/citations/locate")
        assert resp.status_code == 400

    @patch("paper_vault.api.get_repo")
    def test_not_found_returns_404(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.find_key_by_identifier.return_value = None
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/locate?pmid=99999999")

        assert resp.status_code == 404
        assert resp.json()["found"] is False


class TestGetRelationsEndpoint:
    """GET /api/citations/{key} — stored references/citations."""

    @patch("paper_vault.api.get_repo")
    def test_paper_not_found(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/missing")

        assert resp.status_code == 404

    @patch("paper_vault.api.get_repo")
    def test_no_stored_data(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", doi="10.1/abc")
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/k1")

        assert resp.status_code == 200
        data = resp.json()
        assert data["has_data"] is False
        assert data["node"] == "10.1/abc"
        assert data["references"] == []
        assert data["citations"] == []

    @patch("paper_vault.api.get_repo")
    def test_links_related_works_to_library_keys(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", pmid="111", doi="10.1/abc")
        repo.db_index.is_ready.return_value = True
        repo.db_index.identifier_index.return_value = (
            {"222": "key_ref"},
            {"10.1/cit": "key_cit"},
        )
        repo.citations.find.return_value = {
            "id": "111",
            "pmid": "111",
            "doi": "10.1/abc",
            "reference_count": 1,
            "citation_count": 1,
            "fetched_at": "2026-09-14T00:00:00+00:00",
            "references": [{"id": "222", "pmid": "222", "doi": "", "title": "R"}],
            "citations": [{"id": "10.1/cit", "pmid": "", "doi": "10.1/cit", "title": "C"}],
        }
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/k1")

        assert resp.status_code == 200
        data = resp.json()
        assert data["has_data"] is True
        assert data["reference_count"] == 1
        assert data["citation_count"] == 1
        assert data["references"][0]["key"] == "key_ref"
        assert data["citations"][0]["key"] == "key_cit"


class TestRefreshRelationsEndpoint:
    """POST /api/citations/{key}/refresh — fetch from OpenAlex."""

    @patch("paper_vault.api.get_repo")
    def test_paper_not_found(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/missing/refresh")

        assert resp.status_code == 404
        repo.citations.refresh.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_paper_without_identifiers_returns_400(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1")
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/k1/refresh")

        assert resp.status_code == 400
        repo.citations.refresh.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_success_returns_refreshed_relations(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", pmid="111", eprint="2105.1", archiveprefix="arXiv")
        repo.citations.find.return_value = {
            "id": "111",
            "pmid": "111",
            "doi": "",
            "reference_count": 0,
            "citation_count": 0,
            "fetched_at": "2026-09-14T00:00:00+00:00",
            "references": [],
            "citations": [],
        }
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/k1/refresh")

        assert resp.status_code == 200
        assert resp.json()["has_data"] is True
        repo.citations.refresh.assert_called_once_with(
            pmid="111", doi=None, arxiv="2105.1"
        )

    @patch("paper_vault.api.get_repo")
    def test_arxiv_only_paper_can_refresh(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", eprint="2105.1", archiveprefix="arXiv")
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/k1/refresh")

        assert resp.status_code == 200
        repo.citations.refresh.assert_called_once_with(
            pmid=None, doi=None, arxiv="2105.1"
        )

    @patch("paper_vault.api.get_repo")
    def test_openalex_404(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", doi="10.1/abc")
        repo.citations.refresh.side_effect = HTTPError("u", 404, "Not Found", {}, None)
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/k1/refresh")

        assert resp.status_code == 404

    @patch("paper_vault.api.get_repo")
    def test_network_error_returns_502(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", doi="10.1/abc")
        repo.citations.refresh.side_effect = URLError("no route")
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/k1/refresh")

        assert resp.status_code == 502


class TestCitationStatsEndpoint:
    @patch("paper_vault.api.get_repo")
    def test_returns_store_stats(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.citations.stats.return_value = {"nodes": 2, "reference_links": 3, "citation_links": 1}
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/stats")

        assert resp.status_code == 200
        assert resp.json()["nodes"] == 2


class TestRelationsArxiv:
    @patch("paper_vault.api.get_repo")
    def test_reports_arxiv_id(self, mock_get_repo: MagicMock) -> None:
        repo = _repo_mock()
        repo.load.return_value = _record("k1", eprint="2105.1", archiveprefix="arXiv")
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/k1")

        assert resp.status_code == 200
        assert resp.json()["arxiv"] == "2105.1"


class TestRefreshAllEndpoints:
    """POST/GET /api/citations/refresh-all* — library-wide background refresh."""

    def _repo_with_job(self) -> MagicMock:
        repo = _repo_mock()
        repo.citation_job.snapshot.return_value = {
            "status": "building",
            "total": 5,
            "current": 1,
        }
        return repo

    @patch("paper_vault.api.get_repo")
    def test_start_returns_started(self, mock_get_repo: MagicMock) -> None:
        repo = self._repo_with_job()
        repo.citation_job.start.return_value = True
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/refresh-all")

        assert resp.status_code == 200
        assert resp.json()["status"] == "started"
        repo.citation_job.start.assert_called_once_with(repo, force=False)

    @patch("paper_vault.api.get_repo")
    def test_start_passes_force(self, mock_get_repo: MagicMock) -> None:
        repo = self._repo_with_job()
        repo.citation_job.start.return_value = True
        mock_get_repo.return_value = repo

        TestClient(app).post("/api/citations/refresh-all?force=true")

        repo.citation_job.start.assert_called_once_with(repo, force=True)

    @patch("paper_vault.api.get_repo")
    def test_start_reports_already_running(self, mock_get_repo: MagicMock) -> None:
        repo = self._repo_with_job()
        repo.citation_job.start.return_value = False
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/refresh-all")

        assert resp.json()["status"] == "already_running"

    @patch("paper_vault.api.get_repo")
    def test_progress_returns_snapshot(self, mock_get_repo: MagicMock) -> None:
        repo = self._repo_with_job()
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/citations/refresh-all/progress")

        assert resp.status_code == 200
        assert resp.json()["current"] == 1

    @patch("paper_vault.api.get_repo")
    def test_cancel_signals_the_job(self, mock_get_repo: MagicMock) -> None:
        repo = self._repo_with_job()
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/citations/refresh-all/cancel")

        assert resp.status_code == 200
        repo.citation_job.cancel.assert_called_once_with()
