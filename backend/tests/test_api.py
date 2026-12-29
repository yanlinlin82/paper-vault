from __future__ import annotations

import json
import re
import sqlite3
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from paper_vault.api import _article_metadata_to_paper_dict, app
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.inbox_store import InboxStore
from paper_vault.models import PaperRecord
from paper_vault.repository import PaperRepository
from paper_vault.trash_manager import EmptyTrashResult


def _make_record(key: str, title: str, author: str, year: str) -> PaperRecord:
    fields = {"title": title, "author": author, "year": year}
    raw = build_entry_text("article", key, fields)
    return PaperRecord(
        key=key,
        entry_type="article",
        fields=fields,
        raw_bib=raw,
        directory=Path("/tmp"),
        labels=[],
    )


def _meta(**overrides) -> SimpleNamespace:
    defaults = dict(
        title="Paper Title",
        authors=[],
        date_published=None,
        journal="",
        description=None,
        keywords=None,
        is_open_access=None,
        doi="",
    )
    defaults.update(overrides)
    return SimpleNamespace(**defaults)


class TestArticleMetadataKey:
    """Key generation for the article-page metadata fallback."""

    def test_key_uses_given_name_for_single_letter_family(self) -> None:
        # "K, Nakai" is an initial-swap artifact: use the given name.
        meta = _meta(
            authors=["K, Nakai"],
            title="Highly Multiplexed Genotyping",
            date_published="2002-05-01",
        )
        result = _article_metadata_to_paper_dict(meta, "", "https://example.com")
        assert result["key"] == "nakai_2002_highly_multiplexed_genotyping"

    def test_key_uses_family_name_normally(self) -> None:
        meta = _meta(
            authors=["Smith, John"],
            title="A Study of the Deep Ocean",
            date_published="2024-01-01",
        )
        result = _article_metadata_to_paper_dict(meta, "", "https://example.com")
        assert result["key"] == "smith_2024_study_deep_ocean"

    def test_key_last_token_without_comma(self) -> None:
        meta = _meta(
            authors=["Matthew Kudelka"],
            title="Cellular Glycome",
            date_published="2016-01-01",
        )
        result = _article_metadata_to_paper_dict(meta, "", "https://example.com")
        assert result["key"] == "kudelka_2016_cellular_glycome"


class TestArticleMetadataAbstract:
    """The article-page fallback backfills a missing abstract."""

    def test_missing_description_is_backfilled(self) -> None:
        meta = _meta(
            authors=["Smith, John"],
            title="A Study of the Deep Ocean",
            date_published="2024-01-01",
        )
        with patch(
            "paper_vault.api.fetch_abstract", return_value="Fetched abstract."
        ) as mock_abstract:
            result = _article_metadata_to_paper_dict(
                meta, "10.1016/j.molcel.2026.12.005", "https://example.com"
            )
        mock_abstract.assert_called_once_with(doi="10.1016/j.molcel.2026.12.005")
        assert result["abstract"] == "Fetched abstract."

    def test_page_description_wins_over_backfill(self) -> None:
        meta = _meta(description="Page description.")
        with patch("paper_vault.api.fetch_abstract") as mock_abstract:
            result = _article_metadata_to_paper_dict(
                meta, "10.1016/j.molcel.2026.12.005", "https://example.com"
            )
        mock_abstract.assert_not_called()
        assert result["abstract"] == "Page description."

    def test_no_identifier_leaves_the_abstract_empty(self) -> None:
        meta = _meta(description=None)
        with patch("paper_vault.api.fetch_abstract") as mock_abstract:
            result = _article_metadata_to_paper_dict(meta, "", "https://example.com")
        mock_abstract.assert_not_called()
        assert "abstract" not in result


class TestBatchDownload:
    """Tests for the POST /api/papers/batch-download endpoint."""

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_all_successful(self, mock_download: MagicMock, mock_get_repo: MagicMock) -> None:
        """All papers download successfully."""
        repo = MagicMock()
        repo.load.return_value = _make_record("key1", "Paper One", "Alice", "2024")
        repo.files_dir.return_value = Path("/tmp/papers/key1/files")
        mock_download.return_value = {
            "status": "ok",
            "files": [{"name": "paper1.pdf", "source": "arxiv", "label": "arXiv"}],
            "message": "Downloaded from arXiv",
        }
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/papers/batch-download", json={"keys": ["key1"]})
        assert resp.status_code == 200
        data = resp.json()
        assert "key1" in data
        assert data["key1"]["status"] == "ok"

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_paper_not_found(self, mock_download: MagicMock, mock_get_repo: MagicMock) -> None:
        """Paper does not exist in the repository."""
        repo = MagicMock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/papers/batch-download", json={"keys": ["missing_key"]})
        assert resp.status_code == 200
        data = resp.json()
        assert data["missing_key"]["status"] == "error"
        assert "not found" in data["missing_key"]["message"].lower()

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_pdf_already_exists(self, mock_download: MagicMock, mock_get_repo: MagicMock) -> None:
        """Paper already has a PDF file — skipped without calling downloader."""
        repo = MagicMock()
        entry = _make_record("existing", "Existing Paper", "Bob", "2023")
        repo.load.return_value = entry
        repo.files_dir.return_value = Path("/tmp/papers/existing/files")
        mock_get_repo.return_value = repo

        with patch("paper_vault.api.find_pdf_file") as mock_find:
            mock_find.return_value = Path("/tmp/papers/existing/files/paper.pdf")

            client = TestClient(app)
            resp = client.post("/api/papers/batch-download", json={"keys": ["existing"]})
            assert resp.status_code == 200
            data = resp.json()
            assert data["existing"]["status"] == "ok"
            assert "already exists" in data["existing"]["message"].lower()
            mock_download.assert_not_called()

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_download_fails(self, mock_download: MagicMock, mock_get_repo: MagicMock) -> None:
        """Download attempt fails."""
        repo = MagicMock()
        entry = _make_record("failkey", "Failing Paper", "Charlie", "2022")
        repo.load.return_value = entry
        repo.files_dir.return_value = Path("/tmp/papers/failkey/files")
        mock_download.return_value = {
            "status": "error",
            "files": [],
            "errors": ["HTTP 403: Forbidden"],
            "message": "Could not download PDF from any source.",
        }
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/papers/batch-download", json={"keys": ["failkey"]})
        assert resp.status_code == 200
        data = resp.json()
        assert data["failkey"]["status"] == "error"

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_auth_required(self, mock_download: MagicMock, mock_get_repo: MagicMock) -> None:
        """Download requires browser authentication."""
        repo = MagicMock()
        entry = _make_record("authkey", "Auth Paper", "Diana", "2021")
        repo.load.return_value = entry
        repo.files_dir.return_value = Path("/tmp/papers/authkey/files")
        mock_download.return_value = {
            "status": "auth_required",
            "auth_url": {
                "url": "https://example.com/login",
                "source": "crossref",
                "label": "DOI",
            },
            "errors": ["crossref: auth_required:https://doi.org/..."],
            "message": "Authentication required",
        }
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/papers/batch-download", json={"keys": ["authkey"]})
        assert resp.status_code == 200
        data = resp.json()
        assert data["authkey"]["status"] == "auth_required"

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_mixed_results(self, mock_download: MagicMock, mock_get_repo: MagicMock) -> None:
        """Multiple papers with different outcomes."""
        repo = MagicMock()

        def load_side_effect(key: str) -> PaperRecord | None:
            mapping = {
                "found": _make_record("found", "Found Paper", "Eve", "2020"),
                "missing": None,
                "has_pdf": _make_record("has_pdf", "Has PDF", "Frank", "2019"),
            }
            return mapping.get(key)

        def files_dir_side_effect(key: str) -> Path:
            return Path(f"/tmp/papers/{key}/files")

        repo.load.side_effect = load_side_effect
        repo.files_dir.side_effect = files_dir_side_effect

        mock_download.return_value = {
            "status": "ok",
            "files": [{"name": "found.pdf", "source": "arxiv", "label": "arXiv"}],
            "message": "Downloaded from arXiv",
        }

        mock_get_repo.return_value = repo

        with patch("paper_vault.api.find_pdf_file") as mock_find:
            mock_find.side_effect = lambda d: (
                Path(str(d) + "/paper.pdf") if "has_pdf" in str(d) else None
            )

            client = TestClient(app)
            resp = client.post(
                "/api/papers/batch-download",
                json={"keys": ["found", "missing", "has_pdf"]},
            )
            assert resp.status_code == 200
            data = resp.json()

            assert data["found"]["status"] == "ok"
            assert data["missing"]["status"] == "error"
            assert data["has_pdf"]["status"] == "ok"
            assert "already exists" in data["has_pdf"]["message"].lower()

    def test_rejects_an_oversized_batch(self) -> None:
        """More keys than the per-request cap is a client error, not a long run."""
        client = TestClient(app)
        keys = [f"key{i}" for i in range(101)]

        resp = client.post("/api/papers/batch-download", json={"keys": keys})

        assert resp.status_code == 400
        assert "100" in resp.json()["error"]

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_accepts_a_batch_at_the_cap(
        self, mock_download: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        """The cap is inclusive: exactly 100 keys is still accepted."""
        repo = MagicMock()
        repo.load.return_value = _make_record("key", "Title", "Alice", "2024")
        repo.files_dir.return_value = Path("/tmp/papers/key/files")
        mock_get_repo.return_value = repo
        mock_download.return_value = {"status": "ok"}
        keys = [f"key{i}" for i in range(100)]

        client = TestClient(app)
        resp = client.post("/api/papers/batch-download", json={"keys": keys})

        assert resp.status_code == 200
        assert len(resp.json()) == 100


class TestEmptyTrashRoute:
    """POST /api/trash/empty reports partial failures instead of hiding them."""

    @patch("paper_vault.api.get_repo")
    def test_reports_partial_failure(self, mock_get_repo: MagicMock) -> None:
        repo = MagicMock()
        repo.empty_trash.return_value = EmptyTrashResult(
            deleted=2, failed=["broken"]
        )
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/trash/empty")

        assert resp.status_code == 200
        assert resp.json() == {
            "status": "partial",
            "deleted": 2,
            "failed": ["broken"],
        }

    @patch("paper_vault.api.get_repo")
    def test_reports_a_clean_sweep(self, mock_get_repo: MagicMock) -> None:
        repo = MagicMock()
        repo.empty_trash.return_value = EmptyTrashResult(deleted=3)
        mock_get_repo.return_value = repo

        resp = TestClient(app).post("/api/trash/empty")

        assert resp.json() == {"status": "ok", "deleted": 3, "failed": []}


class TestLookupErrors:
    """Lookup failures must not echo exception text back to the client."""

    @patch("paper_vault.paper_routes.lookup_id")
    def test_internal_error_is_not_leaked(self, mock_lookup: MagicMock) -> None:
        mock_lookup.side_effect = RuntimeError("SECRET-internal-detail")

        resp = TestClient(app).post(
            "/api/papers/lookup", json={"id": "2401.00001"}
        )

        assert resp.status_code == 502
        assert "SECRET-internal-detail" not in resp.text
        assert resp.json()["error"] == (
            "Metadata lookup failed due to an internal error."
        )

    @patch("paper_vault.paper_routes.lookup_id")
    def test_http_error_reports_the_code_only(self, mock_lookup: MagicMock) -> None:
        mock_lookup.side_effect = urllib.error.HTTPError(
            "https://example.org", 503, "SECRET upstream reason", None, None
        )

        resp = TestClient(app).post(
            "/api/papers/lookup", json={"id": "2401.00002"}
        )

        assert resp.status_code == 502
        assert "SECRET upstream reason" not in resp.text
        assert "503" in resp.json()["error"]

    @patch("paper_vault.paper_routes.lookup_id")
    def test_missing_record_for_well_formed_id_is_404(
        self, mock_lookup: MagicMock
    ) -> None:
        """A recognised ID that resolves to nothing is not a 400 format error."""
        mock_lookup.side_effect = ValueError(
            "No PubMed record found for PMID 99999999"
        )

        resp = TestClient(app).post(
            "/api/papers/lookup", json={"id": "99999999"}
        )

        assert resp.status_code == 404
        assert resp.json()["error"] == "No PubMed record found for PMID 99999999"

    @patch("paper_vault.paper_routes.lookup_id")
    def test_unrecognised_id_stays_400(self, mock_lookup: MagicMock) -> None:
        mock_lookup.side_effect = ValueError("Unrecognised ID format.")

        resp = TestClient(app).post(
            "/api/papers/lookup", json={"id": "not-an-id"}
        )

        assert resp.status_code == 400
        assert "Unrecognised ID format" in resp.json()["error"]


class TestDownloadFile:
    """Tests for the POST /api/papers/{key}/download endpoint."""

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_existing_pdf_returns_file(
        self, mock_download: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        """If the paper already has a PDF, the endpoint returns the file directly."""
        repo = MagicMock()
        entry = _make_record("pdf_existing", "Title", "Author", "2024")
        repo.load.return_value = entry
        repo.files_dir.return_value = Path("/tmp/papers/pdf_existing/files")
        mock_get_repo.return_value = repo

        with patch("paper_vault.api.find_pdf_file") as mock_find:
            mock_find.return_value = Path("/tmp/papers/pdf_existing/files/paper.pdf")
            Path("/tmp/papers/pdf_existing/files").mkdir(parents=True, exist_ok=True)
            Path("/tmp/papers/pdf_existing/files/paper.pdf").write_text("dummy pdf")

            client = TestClient(app)
            resp = client.post("/api/papers/pdf_existing/download")
            assert resp.status_code == 200
            assert resp.headers.get("content-type") == "application/pdf"
            mock_download.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_paper_not_found(self, mock_get_repo: MagicMock) -> None:
        """Downloading a non-existent paper returns 404."""
        repo = MagicMock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/papers/nonexistent/download")
        assert resp.status_code == 404


class TestCreatePaper:
    """Tests for the POST /api/papers endpoint."""

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.download_paper_pdf")
    def test_create_paper_calls_download_with_bibentry(
        self, mock_download: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        """When download_pdf=true, download_paper_pdf is called with (BibEntry, Path),
        not a plain dict."""
        from paper_vault.bibtex import BibEntry

        repo = MagicMock()
        repo.resolve_unique_paper_key.return_value = "test2024"
        repo.files_dir.return_value = Path("/tmp/test2024/files")

        fields = {
            "title": "Test Paper",
            "author": "Test, Author",
            "year": "2024",
            "doi": "10.1000/test",
        }
        rec = _make_record("test2024", "Test Paper", "Test, Author", "2024")
        rec.fields = fields
        repo.load.return_value = rec
        mock_download.return_value = {
            "status": "ok",
            "files": [{"name": "paper.pdf", "source": "crossref", "label": "DOI"}],
            "message": "Downloaded from DOI",
        }
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers",
            json={
                "key": "test2024",
                "entry_type": "article",
                "fields": fields,
                "download_pdf": True,
            },
        )
        # If the bug exists (passing rec.fields dict instead of BibEntry),
        # download_paper_pdf raises TypeError which is silently caught,
        # and the response still returns 200 with the created paper.
        # We verify by checking what was passed to the mock.
        assert resp.status_code == 200
        mock_download.assert_called_once()
        args, kwargs = mock_download.call_args
        # First positional arg must be a BibEntry, not a dict
        assert len(args) >= 2, (
            "download_paper_pdf should be called with (BibEntry, target_dir), "
            f"got args={args} kwargs={kwargs}"
        )
        entry_arg = args[0]
        assert isinstance(entry_arg, BibEntry), (
            f"First argument should be BibEntry, got {type(entry_arg).__name__}"
        )
        assert entry_arg.key == "test2024"
        assert entry_arg.fields["doi"] == "10.1000/test"
        # Second arg must be a Path (target directory)
        target_arg = args[1]
        assert isinstance(target_arg, Path), (
            f"Second argument should be Path, got {type(target_arg).__name__}"
        )


class TestListPapers:
    """Tests for GET /api/papers."""

    @patch("paper_vault.api.get_repo")
    def test_list_papers_empty(self, mock_get_repo: MagicMock) -> None:
        """Empty repo returns empty list."""
        repo = MagicMock()
        repo.db_index.is_ready.return_value = True
        repo.db_index.search.return_value = ([], 0)
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers")
        assert resp.status_code == 200
        data = resp.json()
        assert data["items"] == []
        assert data["total"] == 0

    @patch("paper_vault.api.get_repo")
    def test_invalid_date_filter_returns_400(self, mock_get_repo: MagicMock) -> None:
        """Malformed dates must be a client error, not a 500 from fromisoformat."""
        mock_get_repo.return_value = MagicMock()
        client = TestClient(app)

        for params in ({"date_from": "not-a-date"}, {"date_to": "2026-13-99"}):
            resp = client.get("/api/papers", params=params)
            assert resp.status_code == 400
            assert "Invalid" in resp.json()["error"]

        mock_get_repo.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_list_papers_uses_db_index(self, mock_get_repo: MagicMock) -> None:
        """When index is ready, uses db.search()."""
        repo = MagicMock()
        repo.db_index.is_ready.return_value = True
        repo.db_index.search.return_value = ([], 5)
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers")
        assert resp.status_code == 200
        repo.db_index.search.assert_called_once()

    @patch("paper_vault.api.get_repo")
    def test_list_papers_falls_back_to_filesystem_when_index_building(
        self, mock_get_repo: MagicMock
    ) -> None:
        """While the index is building, papers come from the filesystem."""
        repo = MagicMock()
        repo.db_index.is_ready.return_value = False
        repo.list_keys.return_value = ["k1"]
        record = _make_record("k1", "Paper One", "Alice", "2024")
        repo.load.return_value = record
        repo.search_svc.search_filesystem.return_value = [record]
        repo.key_dir.return_value = Path("/nonexistent")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["items"][0]["key"] == "k1"
        repo.db_index.search.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_list_papers_falls_back_to_filesystem_when_search_fails(
        self, mock_get_repo: MagicMock
    ) -> None:
        """A transient index error must not 500 — fall back to filesystem."""
        repo = MagicMock()
        repo.db_index.is_ready.return_value = True
        repo.db_index.search.side_effect = sqlite3.OperationalError(
            "no such table: papers"
        )
        repo.list_keys.return_value = ["k1"]
        record = _make_record("k1", "Paper One", "Alice", "2024")
        repo.load.return_value = record
        repo.search_svc.search_filesystem.return_value = [record]
        repo.key_dir.return_value = Path("/nonexistent")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 1
        assert data["items"][0]["key"] == "k1"

    @patch("paper_vault.api.get_repo")
    def test_list_papers_filesystem_fallback_sorts_by_venue(
        self, mock_get_repo: MagicMock
    ) -> None:
        """The filesystem fallback orders by derived venue, not raw journal."""
        repo = MagicMock()
        repo.db_index.is_ready.return_value = False
        repo.key_dir.return_value = Path("/nonexistent")

        empty = _make_record("k_empty", "Empty", "A", "2024")
        gamma = _make_record("k_gamma", "Gamma", "B", "2024")
        gamma.fields.update({"booktitle": "Gamma Conference"})
        beta = _make_record("k_beta", "Beta", "C", "2024")
        beta.fields.update({"journal": "Beta Journal"})
        delta = _make_record("k_delta", "Delta", "D", "2024")
        delta.fields.update({"publisher": "Delta Press"})

        # Deliberately unsorted so a default/added_at ordering cannot pass.
        repo.search_svc.search_filesystem.return_value = [gamma, empty, delta, beta]
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers?sort_by=journal&sort_dir=asc")
        assert resp.status_code == 200
        data = resp.json()
        assert [item["key"] for item in data["items"]] == [
            "k_empty",
            "k_beta",
            "k_delta",
            "k_gamma",
        ]


class TestGetPaper:
    """Tests for GET /api/papers/{key}."""

    @patch("paper_vault.api.get_repo")
    def test_get_existing_paper(self, mock_get_repo: MagicMock) -> None:
        """Existing paper returns 200 with record."""
        repo = MagicMock()
        rec = _make_record("test2024", "Test Paper", "Smith", "2024")
        repo.load.return_value = rec
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers/test2024")
        assert resp.status_code == 200
        data = resp.json()
        assert data["key"] == "test2024"
        assert data["title"] == "Test Paper"

    @patch("paper_vault.api.get_repo")
    def test_get_nonexistent_paper(self, mock_get_repo: MagicMock) -> None:
        """Nonexistent paper returns 404."""
        repo = MagicMock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers/nonexistent")
        assert resp.status_code == 404


class TestCreatePaperApi:
    """Tests for POST /api/papers."""

    @patch("paper_vault.api.get_repo")
    def test_create_paper_minimal(self, mock_get_repo: MagicMock) -> None:
        """Create paper with minimal fields."""
        repo = MagicMock()
        repo.resolve_unique_paper_key.return_value = "test2024"
        repo.load.return_value = _make_record("test2024", "Test", "Smith", "2024")
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers",
            json={
                "key": "test2024",
                "entry_type": "article",
                "fields": {"title": "Test", "author": "Smith", "year": "2024"},
            },
        )
        assert resp.status_code == 200
        repo.save_fields.assert_called_once()

    @patch("paper_vault.api.get_repo")
    def test_create_paper_missing_key(self, mock_get_repo: MagicMock) -> None:
        """Missing key returns 400."""
        mock_get_repo.return_value = MagicMock()

        client = TestClient(app)
        resp = client.post("/api/papers", json={"fields": {}})
        assert resp.status_code == 400

    @patch("paper_vault.api.get_repo")
    def test_create_paper_normalizes_slash_key(self, mock_get_repo: MagicMock) -> None:
        """A key containing "/" is normalized to the frozen charset, not rejected."""
        repo = MagicMock()
        repo.resolve_unique_paper_key.return_value = "li_2023_x_annulation"
        repo.load.return_value = _make_record("li_2023_x_annulation", "T", "Smith", "2024")
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers",
            json={"key": "li_2023_x/annulation", "fields": {"title": "T"}},
        )
        assert resp.status_code == 200
        assert repo.save_fields.call_args[0][0] == "li_2023_x_annulation"

    @patch("paper_vault.api.get_repo")
    def test_create_paper_normalizes_dotdot_key(self, mock_get_repo: MagicMock) -> None:
        """Path-traversal fragments are neutralized by normalization."""
        repo = MagicMock()
        repo.resolve_unique_paper_key.return_value = "escape"
        repo.load.return_value = _make_record("escape", "T", "Smith", "2024")
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers",
            json={"key": "../escape", "fields": {"title": "T"}},
        )
        assert resp.status_code == 200
        assert repo.save_fields.call_args[0][0] == "escape"

    @patch("paper_vault.api.get_repo")
    def test_create_paper_rejects_pure_traversal_key(self, mock_get_repo: MagicMock) -> None:
        """A key that normalizes to nothing (e.g. '..') is rejected with 400."""
        mock_get_repo.return_value = MagicMock()

        client = TestClient(app)
        resp = client.post(
            "/api/papers",
            json={"key": "..", "fields": {"title": "T"}},
        )
        assert resp.status_code == 400

    @patch("paper_vault.api.get_repo")
    def test_create_paper_digit_key_gets_k_prefix(self, mock_get_repo: MagicMock) -> None:
        """A digit-leading key is prefixed with k_ to satisfy the leading-letter rule."""
        repo = MagicMock()
        repo.resolve_unique_paper_key.return_value = "k_2024paper"
        repo.load.return_value = _make_record("k_2024paper", "T", "Smith", "2024")
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers",
            json={"key": "2024 paper", "fields": {"title": "T"}},
        )
        assert resp.status_code == 200
        assert repo.save_fields.call_args[0][0] == "k_2024paper"


class TestUpdatePaperApi:
    """PUT /api/papers/{key} re-keys the paper when author/year/title change."""

    @patch("paper_vault.api.get_repo")
    def test_update_rekeys_and_reports_previous_key(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        old = "unknown_unknown_programming_paradigm_spatiotemporal"
        repo.save_fields(old, "article", {"title": "Programming Paradigm Spatiotemporal"})
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.put(
            f"/api/papers/{old}",
            json={
                "fields": {
                    "title": "Programming Paradigm Spatiotemporal",
                    "author": "Smith, John",
                    "year": "2024",
                }
            },
        )

        assert resp.status_code == 200
        data = resp.json()
        assert data["key"] == "smith_2024_programming_paradigm_spatiotemporal"
        assert data["previous_key"] == old
        assert not repo.exists(old)
        assert repo.exists(data["key"])

    @patch("paper_vault.api.get_repo")
    def test_update_no_rekey_when_key_fields_unchanged(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        key = "smith_2024_programming"
        repo.save_fields(
            key, "article", {"title": "Programming", "author": "Smith", "year": "2024"}
        )
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.put(
            f"/api/papers/{key}",
            json={"fields": {"journal": "Nature"}},
        )

        assert resp.status_code == 200
        data = resp.json()
        assert data["key"] == key
        assert data["previous_key"] is None
        assert repo.exists(key)


class TestInboxKeySanitization:
    """Inbox-to-library key generation must never emit a slash key.

    Regression: titles containing "/" (e.g. "Reporter/Amplification")
    produced keys like ``author_year_title/word`` that created nested
    directories under papers/.
    """

    def _entry(self, title: str, authors: str, year: str = "2023") -> dict:
        return {
            "title": title,
            "pub_year": year,
            "authors": authors,
            "doi": "",
            "pmid": "",
            "journal": "",
            "abstract": "",
            "urls": "",
            "labels": "[]",
            "translated_title": "",
            "translated_abstract": "",
            "added_to_library": False,
        }

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_slash_in_title_word_is_sanitized(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        store = MagicMock()
        store.get_entry.return_value = self._entry(
            "Rh(III)-Catalyzed Oxidative C-H Activation/Annulation of Salicylaldehydes",
            "Bo Li\nJianping Zhu",
            "2023",
        )
        store.get_entry_effective_labels.return_value = []
        mock_get_store.return_value = store

        repo = MagicMock()
        repo.resolve_unique_paper_key.side_effect = lambda k: k
        repo.db_index = MagicMock()
        repo.labels = MagicMock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/inbox/entries/1/add-to-library")
        assert resp.status_code == 200
        key = repo.save_fields.call_args[0][0]
        assert key == "li_2023_rh_iii_catalyzed_oxidative_activation_annulation"
        assert re.fullmatch(r"[a-z0-9_]+", key)
        assert not key[0].isdigit()

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_slash_in_title_word_sanitized_kudelka(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        store = MagicMock()
        store.get_entry.return_value = self._entry(
            "Cellular O-Glycome Reporter/Amplification to explore O-glycans of living cells",
            "Matthew R Kudelka",
            "2016",
        )
        store.get_entry_effective_labels.return_value = []
        mock_get_store.return_value = store

        repo = MagicMock()
        repo.resolve_unique_paper_key.side_effect = lambda k: k
        repo.db_index = MagicMock()
        repo.labels = MagicMock()
        repo.load.return_value = None
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/inbox/entries/1/add-to-library")
        assert resp.status_code == 200
        key = repo.save_fields.call_args[0][0]
        assert key == "kudelka_2016_cellular_o_glycome_reporter_amplification"
        assert re.fullmatch(r"[a-z0-9_]+", key)


class TestInboxAddToLibraryCarryOver:
    """Adding an inbox entry to the library must carry over the reason
    note (Notes) and the entry's labels (explicit + rule-derived)."""

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_note_and_labels_carried_over(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        store = InboxStore(tmp_path / "data")
        entry_id = store.upsert_entry(
            {
                "pmid": "12345",
                "title": "Deep Learning in Medicine",
                "pub_year": 2024,
                "authors": "Smith A",
                "journal": "Nature Medicine",
            }
        )
        store.set_entry_labels(entry_id, ["explicit-label"])
        rule_id = store.create_rule(
            "keyword", "deep learning", label_name="rule-label"
        )
        store.upsert_entry({"pmid": "12345", "matched_rule_ids": f"[{rule_id}]"})
        mock_get_store.return_value = store

        repo = PaperRepository(tmp_path / "lib")
        repo.init_layout()
        repo.create_label("explicit-label")
        repo.create_label("rule-label")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            f"/api/inbox/entries/{entry_id}/add-to-library",
            json={"note": "Key reference for background"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["success"] is True
        key = data["key"]

        # Note written to notes.md
        assert repo.notes_file(key).read_text(encoding="utf-8") == (
            "Key reference for background"
        )

        # Labels carried over: the ones that already exist in the store
        assert data["labels"] == ["explicit-label", "rule-label"]
        assert data["skipped_labels"] == []
        assert repo.get_paper_labels(key) == ["explicit-label", "rule-label"]

        # Entry marked as added
        added_entry = store.get_entry(entry_id)
        assert added_entry is not None
        assert added_entry["added_to_library"] == 1

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_missing_labels_are_skipped_not_created(
        self,
        mock_get_store: MagicMock,
        mock_get_repo: MagicMock,
        tmp_path: Path,
        caplog,
    ) -> None:
        """A rule label that no longer exists must not be minted on the fly.

        Auto-creation is what turned one stale rule into a permanent root
        label; the name stays on the entry and is reported back instead.
        """
        store = InboxStore(tmp_path / "data")
        entry_id = store.upsert_entry(
            {"pmid": "777", "title": "Paper", "pub_year": 2024}
        )
        store.set_entry_labels(entry_id, ["known-label", "ghost-label"])
        mock_get_store.return_value = store

        repo = PaperRepository(tmp_path / "lib")
        repo.init_layout()
        repo.create_label("known-label")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(f"/api/inbox/entries/{entry_id}/add-to-library")
        assert resp.status_code == 200
        data = resp.json()

        assert data["labels"] == ["known-label"]
        assert data["skipped_labels"] == ["ghost-label"]
        assert repo.get_paper_labels(data["key"]) == ["known-label"]
        assert "ghost-label" not in repo.existing_label_names()
        # The skip is visible in the server log, not only in the response.
        assert "skipped 1 missing label(s)" in caplog.text
        # The entry keeps the skipped name, so it can be replayed later.
        assert store.get_entry_effective_labels(entry_id) == [
            "known-label",
            "ghost-label",
        ]

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_no_note_leaves_notes_file_absent(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        store = InboxStore(tmp_path / "data")
        entry_id = store.upsert_entry(
            {"pmid": "999", "title": "Title Only", "pub_year": 2022}
        )
        mock_get_store.return_value = store

        repo = PaperRepository(tmp_path / "lib")
        repo.init_layout()
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(f"/api/inbox/entries/{entry_id}/add-to-library")
        assert resp.status_code == 200
        key = resp.json()["key"]
        assert not repo.notes_file(key).exists()

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_multiline_authors_are_stored_as_bibtex_and_list(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        """Inbox authors are newline-separated; the library must store the
        BibTeX ``and`` form, otherwise every author collapses into one."""
        store = InboxStore(tmp_path / "data")
        entry_id = store.upsert_entry(
            {
                "pmid": "4242",
                "title": "Multi Author Paper",
                "pub_year": 2024,
                "authors": "Huiqian Hu\nHuanbin Zhao",
            }
        )
        mock_get_store.return_value = store

        repo = PaperRepository(tmp_path / "lib")
        repo.init_layout()
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(f"/api/inbox/entries/{entry_id}/add-to-library")
        assert resp.status_code == 200
        paper = resp.json()["paper"]

        assert paper["author"] == "Hu, Huiqian and Zhao, Huanbin"
        assert [
            (author.get("family"), author.get("given"))
            for author in paper["authors"]
        ] == [("Hu", "Huiqian"), ("Zhao", "Huanbin")]
        assert " and " in repo.load(resp.json()["key"]).raw_bib


class TestLabelsApi:
    """Tests for label API endpoints."""

    @patch("paper_vault.api.get_repo")
    def test_list_labels_empty(self, mock_get_repo: MagicMock) -> None:
        """GET /api/labels returns empty list."""
        repo = MagicMock()
        repo.list_labels.return_value = []
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/labels")
        assert resp.status_code == 200
        assert resp.json() == []

    @patch("paper_vault.api.get_repo")
    def test_create_label(self, mock_get_repo: MagicMock) -> None:
        """POST /api/labels creates a label."""
        repo = MagicMock()
        repo.check_label_name.return_value = []
        repo.create_label.return_value = True
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/labels", json={"name": "test-label"})
        assert resp.status_code == 200
        repo.create_label.assert_called_once_with("test-label")

    @patch("paper_vault.api.get_repo")
    def test_create_label_duplicate(self, mock_get_repo: MagicMock) -> None:
        """Duplicate label returns 409."""
        repo = MagicMock()
        repo.check_label_name.return_value = []
        repo.create_label.return_value = False
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/labels", json={"name": "existing"})
        assert resp.status_code == 409

    @patch("paper_vault.api.get_repo")
    def test_create_label_policy_violation_is_reported(
        self, mock_get_repo: MagicMock
    ) -> None:
        """A name rejected by the label policy returns 400 with the reason."""
        repo = MagicMock()
        repo.check_label_name.return_value = ["label path is 9 levels deep; the limit is 4"]
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/labels", json={"name": "a/b/c/d/e/f/g/h/i"})

        assert resp.status_code == 400
        assert "limit is 4" in resp.json()["error"]
        repo.create_label.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_rename_label_policy_violation_is_reported(
        self, mock_get_repo: MagicMock
    ) -> None:
        """A target rejected by the policy returns 400, not a bare 409."""
        repo = MagicMock()
        repo.check_label_name.return_value = ["label leaf '2021' matches a forbidden pattern"]
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/labels/rename",
            json={"name": "topic/x", "new_name": "9-Archived/2021"},
        )

        assert resp.status_code == 400
        assert "forbidden pattern" in resp.json()["error"]
        repo.rename_label.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_set_label_text_color(self, mock_get_repo: MagicMock) -> None:
        """POST /api/labels/color target=text sets the row-text colour."""
        repo = MagicMock()
        repo.update_label_text_color.return_value = True
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/labels/color", json={"name": "paid", "color": "red", "target": "text"}
        )

        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "color": "red", "target": "text"}
        repo.update_label_text_color.assert_called_once_with("paid", "red")
        repo.update_label_color.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_set_label_color_defaults_to_badge(self, mock_get_repo: MagicMock) -> None:
        """Omitting target keeps painting the badge, as before."""
        repo = MagicMock()
        repo.update_label_color.return_value = True
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post("/api/labels/color", json={"name": "paid", "color": "red"})

        assert resp.status_code == 200
        repo.update_label_color.assert_called_once_with("paid", "red")
        repo.update_label_text_color.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_set_label_color_rejects_unknown_target(self, mock_get_repo: MagicMock) -> None:
        repo = MagicMock()
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/labels/color", json={"name": "paid", "color": "red", "target": "bg"}
        )

        assert resp.status_code == 400
        repo.update_label_color.assert_not_called()
        repo.update_label_text_color.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_rename_label_conflict_is_409(self, mock_get_repo: MagicMock) -> None:
        repo = MagicMock()
        repo.check_label_name.return_value = []
        repo.rename_label.return_value = False
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/labels/rename",
            json={"name": "a", "new_name": "b"},
        )

        assert resp.status_code == 409

    @patch("paper_vault.api.get_repo")
    def test_add_paper_label(self, mock_get_repo: MagicMock) -> None:
        """POST /api/papers/{key}/labels adds a label."""
        repo = MagicMock()
        repo.add_paper_label.return_value = True
        repo.get_paper_labels.return_value = ["review"]
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/test2024/labels",
            json={"label": "review"},
        )
        assert resp.status_code == 200
        assert resp.json() == {"labels": ["review"]}
        repo.add_paper_label.assert_called_once_with("test2024", "review")

    @patch("paper_vault.api.get_repo")
    def test_add_paper_label_unknown_paper_is_404(
        self, mock_get_repo: MagicMock
    ) -> None:
        """Adding a label to a nonexistent key must not orphan labels.json."""
        repo = MagicMock()
        repo.exists.return_value = False
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/ghostkey/labels",
            json={"label": "review"},
        )

        assert resp.status_code == 404
        assert resp.json() == {"error": "Paper not found"}
        repo.add_paper_label.assert_not_called()

    @patch("paper_vault.api.get_repo")
    def test_remove_paper_label(self, mock_get_repo: MagicMock) -> None:
        """
        Removing a label from a paper must work.

        Uses POST /api/papers/{key}/labels/remove to avoid the unreliable
        DELETE-with-body pattern.
        """
        repo = MagicMock()
        repo.remove_paper_label.return_value = True
        repo.get_paper_labels.return_value = []
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/test2024/labels/remove",
            json={"label": "review"},
        )
        assert resp.status_code == 200
        assert resp.json() == {"labels": []}
        repo.remove_paper_label.assert_called_once_with("test2024", "review")

    @patch("paper_vault.api.get_repo")
    def test_remove_paper_label_not_applied(self, mock_get_repo: MagicMock) -> None:
        """Removing a label that is not applied returns 409."""
        repo = MagicMock()
        repo.remove_paper_label.return_value = False
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/test2024/labels/remove",
            json={"label": "nonexistent"},
        )
        assert resp.status_code == 409


class TestBatchLabelApi:
    """Tests for the batch label API endpoint."""

    @patch("paper_vault.api.get_repo")
    def test_batch_add_labels(self, mock_get_repo: MagicMock, tmp_path: Path) -> None:
        """Batch add labels to multiple papers."""
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("a")
        repo.create_label("b")
        entry1 = BibEntry(
            entry_type="article",
            key="k1",
            fields={"title": "Paper 1", "author": "Smith", "year": "2024"},
            raw="",
        )
        entry2 = BibEntry(
            entry_type="article",
            key="k2",
            fields={"title": "Paper 2", "author": "Lee", "year": "2023"},
            raw="",
        )
        repo.save_entry(entry1)
        repo.save_entry(entry2)
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/labels/batch",
            json={
                "operations": [
                    {"key": "k1", "label": "a", "action": "add"},
                    {"key": "k2", "label": "b", "action": "add"},
                ]
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["results"]["k1/a"] == "ok"
        assert data["results"]["k2/b"] == "ok"
        assert repo.get_paper_labels("k1") == ["a"]
        assert repo.get_paper_labels("k2") == ["b"]

    @patch("paper_vault.api.get_repo")
    def test_batch_remove_labels(self, mock_get_repo: MagicMock, tmp_path: Path) -> None:
        """Batch remove labels from multiple papers."""
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("a")
        entry1 = BibEntry(
            entry_type="article",
            key="k1",
            fields={"title": "Paper 1", "author": "Smith", "year": "2024"},
            raw="",
        )
        repo.save_entry(entry1)
        repo.add_paper_label("k1", "a")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/labels/batch",
            json={
                "operations": [
                    {"key": "k1", "label": "a", "action": "remove"},
                ]
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["results"]["k1/a"] == "ok"
        assert repo.get_paper_labels("k1") == []

    @patch("paper_vault.api.get_repo")
    def test_batch_mixed_operations(self, mock_get_repo: MagicMock, tmp_path: Path) -> None:
        """Batch: add one label, remove another, across multiple papers."""
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("keep")
        repo.create_label("remove-me")
        repo.create_label("add-me")
        entry = BibEntry(
            entry_type="article",
            key="p1",
            fields={"title": "Test", "author": "Smith", "year": "2024"},
            raw="",
        )
        repo.save_entry(entry)
        repo.add_paper_label("p1", "keep")
        repo.add_paper_label("p1", "remove-me")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/labels/batch",
            json={
                "operations": [
                    {"key": "p1", "label": "add-me", "action": "add"},
                    {"key": "p1", "label": "remove-me", "action": "remove"},
                ]
            },
        )
        assert resp.status_code == 200
        labels = repo.get_paper_labels("p1")
        assert "keep" in labels
        assert "add-me" in labels
        assert "remove-me" not in labels

    @patch("paper_vault.api.get_repo")
    def test_batch_unknown_label_returns_error(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        """Batch operation with a non-existent label returns error for that op."""
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        entry = BibEntry(
            entry_type="article",
            key="k1",
            fields={"title": "Paper 1", "author": "Smith", "year": "2024"},
            raw="",
        )
        repo.save_entry(entry)
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/labels/batch",
            json={
                "operations": [
                    {"key": "k1", "label": "nonexistent", "action": "add"},
                ]
            },
        )
        assert resp.status_code == 200
        assert "error" in resp.json()["results"]["k1/nonexistent"]

    @patch("paper_vault.api.get_repo")
    def test_batch_add_unknown_paper_does_not_create_orphan(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("a")
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(
            "/api/papers/labels/batch",
            json={
                "operations": [
                    {"key": "ghostkey", "label": "a", "action": "add"},
                ]
            },
        )

        assert resp.status_code == 200
        assert (
            resp.json()["results"]["ghostkey/a"] == "error: paper not found"
        )
        assert repo.get_paper_labels("ghostkey") == []


class TestNotesApi:
    """Tests for notes API endpoints."""

    @patch("paper_vault.api.get_repo")
    def test_get_notes_empty(self, mock_get_repo: MagicMock) -> None:
        """Paper without notes returns empty content."""
        repo = MagicMock()
        notes_mock = MagicMock()
        notes_mock.exists.return_value = False
        repo.notes_file.return_value = notes_mock
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers/test2024/notes")
        assert resp.status_code == 200
        assert resp.json() == {"content": ""}

    @patch("paper_vault.api.get_repo")
    def test_save_and_get_notes(self, mock_get_repo: MagicMock) -> None:
        """Save notes then retrieve them."""
        repo = MagicMock()
        notes_mock = MagicMock()
        notes_mock.exists.return_value = True
        notes_mock.read_text.return_value = "My notes content"
        repo.notes_file.return_value = notes_mock
        repo.db_index = MagicMock()
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/papers/test2024/notes")
        assert resp.status_code == 200
        assert resp.json() == {"content": "My notes content"}

    @patch("paper_vault.api.get_repo")
    def test_save_notes_oserror_returns_500(self, mock_get_repo: MagicMock) -> None:
        """
        When saving notes fails due to a filesystem error, the API must return
        a 500 with a descriptive error message, not an unhandled exception.
        """
        repo = MagicMock()
        repo.save_notes.side_effect = OSError(28, "No space left on device")
        repo.db_index = MagicMock()
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.put(
            "/api/papers/test2024/notes",
            json={"content": "new note"},
        )
        assert resp.status_code == 500
        assert "No space left on device" in resp.json().get("error", "")


class TestUnknownPaperWrites:
    """Writes for an unknown key must not create orphan paper directories."""

    @staticmethod
    def _repo(tmp_path: Path) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        return repo

    @patch("paper_vault.api.get_repo")
    def test_notes_write_returns_404_without_creating_directory(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = self._repo(tmp_path)
        mock_get_repo.return_value = repo
        client = TestClient(app)

        resp = client.put("/api/papers/ghost/notes", json={"content": "x"})

        assert resp.status_code == 404
        assert not (repo.papers_dir / "ghost").exists()

    @patch("paper_vault.api.get_repo")
    def test_annotation_write_returns_404_without_creating_directory(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = self._repo(tmp_path)
        mock_get_repo.return_value = repo
        client = TestClient(app)

        resp = client.put(
            "/api/annotations/ghost/paper.pdf",
            json={"formatVersion": 1, "annotations": []},
        )

        assert resp.status_code == 404
        assert not (repo.papers_dir / "ghost").exists()

    @patch("paper_vault.api.get_repo")
    def test_ai_chat_save_returns_404_without_creating_directory(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = self._repo(tmp_path)
        mock_get_repo.return_value = repo
        client = TestClient(app)

        resp = client.post("/api/ai/chat/save", json={"key": "ghost", "messages": []})

        assert resp.status_code == 404
        assert not (repo.papers_dir / "ghost").exists()

    @patch("paper_vault.api.get_repo")
    def test_list_files_unknown_key_returns_404(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = self._repo(tmp_path)
        mock_get_repo.return_value = repo

        resp = TestClient(app).get("/api/papers/ghost/files")

        assert resp.status_code == 404

    @patch("paper_vault.api.get_repo")
    def test_reorder_returns_404_without_creating_directory(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = self._repo(tmp_path)
        mock_get_repo.return_value = repo
        client = TestClient(app)

        resp = client.put(
            "/api/papers/ghost/files/reorder",
            json={"ordered_names": ["a.pdf"]},
        )

        assert resp.status_code == 404
        assert not (repo.papers_dir / "ghost").exists()


class TestFileServingHeaders:
    """Direct file URLs must not let uploaded content run on the API origin."""

    @staticmethod
    def _repo_with_file(
        tmp_path: Path, name: str, content: bytes
    ) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.save_fields("k1", "article", {"title": "T"})
        files_dir = repo.files_dir("k1")
        files_dir.mkdir(parents=True, exist_ok=True)
        (files_dir / name).write_bytes(content)
        return repo

    @patch("paper_vault.api.get_repo")
    def test_pdf_is_inline_with_nosniff(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        mock_get_repo.return_value = self._repo_with_file(
            tmp_path, "paper.pdf", b"%PDF-1.4"
        )

        resp = TestClient(app).get("/api/files/k1/paper.pdf")

        assert resp.status_code == 200
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert "attachment" not in resp.headers.get("content-disposition", "")

    @patch("paper_vault.api.get_repo")
    def test_html_is_served_as_attachment(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        mock_get_repo.return_value = self._repo_with_file(
            tmp_path, "evil.html", b"<script>alert(1)</script>"
        )

        resp = TestClient(app).get("/api/files/k1/evil.html")

        assert resp.status_code == 200
        assert resp.headers["x-content-type-options"] == "nosniff"
        assert resp.headers["content-disposition"].startswith("attachment")


class TestUploadSizeLimit:
    """Uploads must be bounded so one request cannot exhaust memory."""

    @patch("paper_vault.api.get_repo")
    def test_attachment_over_limit_returns_413(
        self, mock_get_repo: MagicMock, tmp_path: Path, monkeypatch
    ) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.save_fields("k1", "article", {"title": "T"})
        mock_get_repo.return_value = repo
        monkeypatch.setattr("paper_vault.file_routes._MAX_UPLOAD_BYTES", 8)

        resp = TestClient(app).post(
            "/api/papers/k1/files",
            files={"file": ("big.bin", b"0123456789", "application/octet-stream")},
        )

        assert resp.status_code == 413
        assert not (repo.files_dir("k1") / "big.bin").exists()

    @patch("paper_vault.api.get_repo")
    def test_attachment_is_streamed_to_disk(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.save_fields("k1", "article", {"title": "T"})
        mock_get_repo.return_value = repo

        resp = TestClient(app).post(
            "/api/papers/k1/files",
            files={"file": ("notes.txt", b"stream body", "text/plain")},
        )

        assert resp.status_code == 200
        assert (repo.files_dir("k1") / "notes.txt").read_bytes() == b"stream body"

    @patch("paper_vault.api.get_repo")
    def test_pdf_import_over_limit_returns_413(
        self, mock_get_repo: MagicMock, tmp_path: Path, monkeypatch
    ) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        mock_get_repo.return_value = repo
        monkeypatch.setattr("paper_vault.file_routes._MAX_UPLOAD_BYTES", 8)

        resp = TestClient(app).post(
            "/api/papers/import-pdf",
            files={"file": ("paper.pdf", b"%PDF-1.4 long", "application/pdf")},
        )

        assert resp.status_code == 413
        assert repo.list_keys() == []


class TestConfigApi:
    """Tests for config/status endpoints."""

    @patch("paper_vault.api.get_repo")
    def test_get_config(self, mock_get_repo: MagicMock) -> None:
        """GET /api/config returns version info."""
        mock_get_repo.return_value = MagicMock()

        client = TestClient(app)
        resp = client.get("/api/config")
        assert resp.status_code == 200
        data = resp.json()
        assert "version" in data

    @patch("paper_vault.api.get_repo")
    def test_get_stats(self, mock_get_repo: MagicMock) -> None:
        """GET /api/stats returns stats dict."""
        repo = MagicMock()
        repo.db_index.is_ready.return_value = True
        repo.db_index.get_stats.return_value = {
            "total": 5,
            "by_type": {},
            "by_year": {},
            "starred": 0,
        }
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.get("/api/stats")
        assert resp.status_code == 200
        data = resp.json()
        assert data["total"] == 5


class TestLifespan:
    """Tests for the FastAPI lifespan startup."""

    @patch("paper_vault.api.get_repo")
    def test_startup_initializes_repo(self, mock_get_repo: MagicMock) -> None:
        """On app startup, get_repo is called to initialize the repository."""
        repo = MagicMock()
        mock_get_repo.return_value = repo

        # TestClient as context manager triggers lifespan startup
        with TestClient(app) as client:
            # The startup should have called get_repo
            mock_get_repo.assert_called_once()

            # The app should be serving requests (hit config endpoint
            # which doesn't leverage the repo mock serialization)
            resp = client.get("/api/config")
            assert resp.status_code == 200

    def test_get_repo_initializes_once(self, tmp_path: Path, monkeypatch) -> None:
        """Repeated calls must scan the library and check the index only once."""
        import paper_vault.api as api
        from paper_vault import providers

        fake = MagicMock()
        fake.db_index.ensure_index.return_value = False
        monkeypatch.setattr(api, "PaperRepository", MagicMock(return_value=fake))
        monkeypatch.setattr(api, "DATA_DIR", tmp_path / "data")
        providers.reset()

        try:
            assert api.get_repo() is fake
            assert api.get_repo() is fake
        finally:
            providers.reset()

        fake.init_layout.assert_called_once()
        fake.db_index.ensure_index.assert_called_once()


class TestAiEndpoints:
    """Tests for the AI-related API endpoints."""

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.ai_routes.translate_title_abstract")
    def test_ai_translate_no_paper_key(
        self, mock_translate: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        """translate_title_abstract is called without paper_key."""
        repo = MagicMock()
        mock_get_repo.return_value = repo
        mock_translate.return_value = {
            "title": "Translated Title",
            "abstract": "Translated abstract.",
        }

        client = TestClient(app)
        resp = client.post(
            "/api/ai/translate",
            json={
                "key": "test2024",
                "title": "Original Title",
                "abstract": "Original abstract.",
                "target_lang": "Chinese",
            },
        )
        assert resp.status_code == 200
        # The mock should have been called without paper_key
        mock_translate.assert_called_once()
        _, kwargs = mock_translate.call_args
        assert "paper_key" not in kwargs, (
            f"translate_title_abstract should not receive paper_key, got {kwargs}"
        )
        assert kwargs.get("title") == "Original Title"
        assert kwargs.get("abstract") == "Original abstract."
        assert kwargs.get("target_lang") == "Chinese"

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.ai_routes.summarize_paper")
    def test_ai_summarize_no_paper_key(
        self, mock_summarize: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        """summarize_paper is called without paper_key."""
        repo = MagicMock()
        mock_get_repo.return_value = repo
        mock_summarize.return_value = "Summary text"

        client = TestClient(app)
        resp = client.post(
            "/api/ai/summarize",
            json={
                "key": "test2024",
                "title": "Paper Title",
                "abstract": "Paper abstract.",
            },
        )
        assert resp.status_code == 200
        mock_summarize.assert_called_once()
        _, kwargs = mock_summarize.call_args
        assert "paper_key" not in kwargs, (
            f"summarize_paper should not receive paper_key, got {kwargs}"
        )

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.ai_routes.chat_about_paper")
    def test_ai_chat_no_paper_key(self, mock_chat: MagicMock, mock_get_repo: MagicMock) -> None:
        """chat_about_paper is called without paper_key."""
        repo = MagicMock()
        mock_get_repo.return_value = repo
        mock_chat.return_value = "Chat response"

        client = TestClient(app)
        resp = client.post(
            "/api/ai/chat",
            json={
                "key": "test2024",
                "title": "Paper Title",
                "abstract": "Paper abstract.",
                "history": [],
                "question": "What is this paper about?",
            },
        )
        assert resp.status_code == 200
        mock_chat.assert_called_once()
        _, kwargs = mock_chat.call_args
        assert "paper_key" not in kwargs, (
            f"chat_about_paper should not receive paper_key, got {kwargs}"
        )


class TestDownloadCookiesApi:
    """POST /api/download-cookies stores auth cookies for the downloader."""

    @patch("paper_vault.api.set_download_cookies")
    def test_store_download_cookies(self, mock_store: MagicMock) -> None:
        client = TestClient(app)
        resp = client.post(
            "/api/download-cookies",
            json={
                "url": "https://publisher.example/paper.pdf",
                "cookies": [
                    {"name": "session", "value": "abc123", "domain": ".publisher.example"}
                ],
            },
        )
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}
        mock_store.assert_called_once_with(
            "https://publisher.example/paper.pdf",
            [
                {
                    "name": "session",
                    "value": "abc123",
                    "domain": ".publisher.example",
                }
            ],
        )


class TestTrashWritesExclusionBlacklist:
    """Trashing a paper records its pmid/doi so it is never recommended again."""

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_trash_records_pmid_and_doi(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        rec = PaperRecord(
            key="smith2024",
            entry_type="article",
            fields={"title": "Paper", "pmid": "111", "doi": "10.1/A."},
            raw_bib="",
            directory=Path("/tmp"),
        )
        repo = MagicMock()
        repo.load.return_value = rec
        repo.trash_paper.return_value = "smith2024a"
        mock_get_repo.return_value = repo
        store = MagicMock()
        mock_get_store.return_value = store

        client = TestClient(app)
        resp = client.post("/api/papers/smith2024/trash")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "key": "smith2024a"}
        store.add_excluded_ids.assert_called_once_with(
            pmid="111", doi="10.1/A.", key="smith2024"
        )

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_trash_missing_paper_skips_blacklist(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock
    ) -> None:
        repo = MagicMock()
        repo.load.return_value = None
        repo.trash_paper.return_value = None
        mock_get_repo.return_value = repo
        store = MagicMock()
        mock_get_store.return_value = store

        client = TestClient(app)
        resp = client.post("/api/papers/missing/trash")
        assert resp.status_code == 404
        store.add_excluded_ids.assert_not_called()


class TestConfigWriteEndpoints:
    """Config write endpoints persist via atomic file_io.write_json."""

    def test_set_pubmed_data_dir_writes_config(
        self, tmp_path: Path, monkeypatch
    ) -> None:
        config_path = tmp_path / "config.json"
        config_path.write_text('{"existing": true}\n', encoding="utf-8")
        monkeypatch.setenv("PAPER_VAULT_CONFIG_PATH", str(config_path))

        client = TestClient(app)
        resp = client.post(
            "/api/config/pubmed-data-dir", json={"pubmed_data_dir": "/data/pubmed"}
        )

        assert resp.status_code == 200
        assert resp.json() == {"success": True, "pubmed_data_dir": "/data/pubmed"}
        saved = json.loads(config_path.read_text(encoding="utf-8"))
        assert saved["pubmed_data_dir"] == "/data/pubmed"
        assert saved["existing"] is True

    def test_set_inbox_max_age_writes_config(
        self, tmp_path: Path, monkeypatch
    ) -> None:
        config_path = tmp_path / "config.json"
        config_path.write_text("{}\n", encoding="utf-8")
        monkeypatch.setenv("PAPER_VAULT_CONFIG_PATH", str(config_path))

        client = TestClient(app)
        resp = client.post("/api/config/inbox-max-age", json={"max_age_years": 5})

        assert resp.status_code == 200
        assert resp.json() == {"success": True, "max_age_years": 5}
        saved = json.loads(config_path.read_text(encoding="utf-8"))
        assert saved["inbox"]["max_age_years"] == 5


class TestPermanentDelete:
    """The DELETE /api/trash/{key} endpoint."""

    @patch("paper_vault.api.get_repo")
    def test_snapshot_failure_returns_500(
        self, mock_get_repo: MagicMock
    ) -> None:
        """A failed pre-delete snapshot aborts the delete with a clear error."""
        repo = MagicMock()
        repo.delete_paper_permanently.side_effect = OSError("disk full")
        mock_get_repo.return_value = repo
        client = TestClient(app)

        response = client.delete("/api/trash/abc")

        assert response.status_code == 500
        assert "nothing was deleted" in response.json()["error"]


class TestUpdatePaperMerge:
    """PUT /api/papers/{key} must merge, never replace, existing fields."""

    def test_entry_type_does_not_drop_existing_fields(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        old_key = "smith_2024_original_title"
        fields = {
            "title": "Original Title",
            "author": "Smith, John",
            "year": "2024",
            "doi": "10.1000/example",
        }
        repo.save_entry(
            BibEntry(
                entry_type="article",
                key=old_key,
                fields=fields,
                raw=build_entry_text("article", old_key, fields),
            )
        )

        client = TestClient(app)
        with patch("paper_vault.api.get_repo", return_value=repo):
            response = client.put(
                f"/api/papers/{old_key}",
                json={
                    "entry_type": "article",
                    "fields": {"title": "Programming Languages"},
                },
            )

        assert response.status_code == 200
        body = response.json()
        assert body["title"] == "Programming Languages"
        assert body["author"] == "Smith, John"
        assert body["year"] == "2024"
        assert body["doi"] == "10.1000/example"
        assert body["key"] == "smith_2024_programming_languages"

    def test_entry_type_only_payload_persists_change(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        key = "doe_2024_test_paper"
        repo.save_fields(
            key,
            "article",
            {"title": "Test Paper", "author": "Doe", "year": "2024"},
        )

        client = TestClient(app)
        with patch("paper_vault.api.get_repo", return_value=repo):
            response = client.put(f"/api/papers/{key}", json={"entry_type": "misc"})

        assert response.status_code == 200
        body = response.json()
        assert body["entry_type"] == "misc"
        assert repo.load(body["key"]).entry_type == "misc"


class TestConfigWriteSafety:
    """A corrupt config must not be overwritten (it may hold the API key)."""

    def test_corrupt_config_is_not_replaced(self, tmp_path: Path, monkeypatch) -> None:
        config_path = tmp_path / "config.json"
        corrupt = '{ "deepseek": { "api_key": "sk-test" '
        config_path.write_text(corrupt, encoding="utf-8")
        monkeypatch.setenv("PAPER_VAULT_CONFIG_PATH", str(config_path))

        client = TestClient(app)
        response = client.post(
            "/api/config/pubmed-data-dir", json={"pubmed_data_dir": "/tmp/pubmed"}
        )

        assert response.status_code == 500
        assert config_path.read_text(encoding="utf-8") == corrupt


class TestPaperPosition:
    """GET /api/papers/position powers locate beyond the client cache."""

    def _repo(self, tmp_path: Path) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        for key, year in (
            ("aaa_2020_one", "2020"),
            ("bbb_2022_two", "2022"),
            ("ccc_2024_three", "2024"),
        ):
            repo.save_fields(key, "article", {"title": key, "author": "A", "year": year})
        repo.db_index.rebuild(repo)
        return repo

    def test_returns_position(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        client = TestClient(app)
        with patch("paper_vault.api.get_repo", return_value=repo):
            response = client.get(
                "/api/papers/position",
                params={"key": "bbb_2022_two", "sort_by": "year", "sort_dir": "asc"},
            )

        assert response.status_code == 200
        assert response.json()["position"] == 1

    def test_unknown_key_is_404(self, tmp_path: Path) -> None:
        repo = self._repo(tmp_path)
        client = TestClient(app)
        with patch("paper_vault.api.get_repo", return_value=repo):
            response = client.get("/api/papers/position", params={"key": "missing"})

        assert response.status_code == 404


class TestInboxEntriesLimit:
    """GET /api/inbox/entries clamps limit into 1..500."""

    @patch("paper_vault.api.get_inbox_store")
    def test_limit_is_clamped(self, mock_get_store: MagicMock) -> None:
        store = MagicMock()
        store.list_entries.return_value = ([], 0)
        store.get_read_counts.return_value = {
            "all_total": 0,
            "unread_total": 0,
            "read_total": 0,
        }
        mock_get_store.return_value = store
        client = TestClient(app)

        for requested, expected in ((-1, 1), (0, 1), (99999, 500)):
            store.list_entries.reset_mock()
            resp = client.get(f"/api/inbox/entries?limit={requested}")
            assert resp.status_code == 200
            assert store.list_entries.call_args.kwargs["limit"] == expected
            assert resp.json()["limit"] == expected


class TestInboxRuleLabelReference:
    """Rules may reference labels, never create them.

    A rule only sees metadata (keyword, author, journal, citation), so it can
    point at ``type``/``source`` labels but cannot know a paper's project.  The
    endpoints therefore reject an unknown target instead of letting the
    add-to-library path mint a new root label later.
    """

    def _setup(self, tmp_path: Path):
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("2-topic/llm")
        store = InboxStore(root)
        return repo, store

    def test_rule_create_accepts_an_existing_label(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).post(
                "/api/inbox/rules",
                json={"type": "keyword", "value": "llm", "label_name": "2-topic/llm"},
            )

        assert resp.status_code == 200
        assert store.list_rules()[0]["label_name"] == "2-topic/llm"

    def test_rule_create_rejects_an_unknown_label(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).post(
                "/api/inbox/rules",
                json={
                    "type": "keyword",
                    "value": "llm",
                    "label_name": "keyword-LLM",
                },
            )

        assert resp.status_code == 400
        error = resp.json()["error"]
        assert "does not exist" in error
        # The suggestion points at the near miss in the tree.
        assert "2-topic/llm" in error
        assert store.list_rules() == []

    def test_rule_create_rejects_a_date_label(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).post(
                "/api/inbox/rules",
                json={"type": "journal", "value": "Nature", "label_name": "9-Archived/2025"},
            )

        assert resp.status_code == 400
        assert "forbidden pattern" in resp.json()["error"]
        assert store.list_rules() == []

    def test_rule_create_rejects_an_existing_date_label(
        self, tmp_path: Path
    ) -> None:
        """Existence does not excuse a metadata-shaped label for a *rule*.

        Path validation still applies when the target already exists, so a
        legacy ``9-Archived/2021`` cannot be wired to a new rule; migrating the
        label to a real axis is the way forward.
        """
        root = tmp_path / "data"
        root.mkdir(parents=True)
        (root / "labels.json").write_text(
            json.dumps({"labels": ["9-Archived/2021"], "paper_labels": {}}),
            encoding="utf-8",
        )
        repo = PaperRepository(root)
        repo.init_layout()
        store = InboxStore(root)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).post(
                "/api/inbox/rules",
                json={
                    "type": "journal",
                    "value": "Nature",
                    "label_name": "9-Archived/2021",
                },
            )

        assert resp.status_code == 400
        assert "forbidden pattern" in resp.json()["error"]
        assert store.list_rules() == []

    def test_rule_create_allows_an_empty_label(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).post(
                "/api/inbox/rules", json={"type": "keyword", "value": "llm"}
            )

        assert resp.status_code == 200
        assert store.list_rules()[0]["label_name"] == ""

    def test_rule_update_missing_rule_is_404(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).put(
                "/api/inbox/rules/424242",
                json={"type": "keyword", "value": "x", "label_name": "2-topic/llm"},
            )

        assert resp.status_code == 404

    def test_rule_roots_restrict_the_target_axis(self, tmp_path: Path) -> None:
        """With ``rule_roots`` set, a metadata-derived rule cannot label a project."""
        root = tmp_path / "data"
        root.mkdir(parents=True)
        (root / "label_policy.json").write_text(
            json.dumps({"rule_roots": ["3-type", "4-source"]}), encoding="utf-8"
        )
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("1-project/fusang")
        store = InboxStore(root)

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).post(
                "/api/inbox/rules",
                json={"type": "keyword", "value": "x", "label_name": "1-project/fusang"},
            )

        assert resp.status_code == 400
        assert "inbox rules may only target" in resp.json()["error"]
        assert store.list_rules() == []

    def test_rule_update_rejects_a_new_unknown_label(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)
        rule_id = store.create_rule("keyword", "llm", label_name="2-topic/llm")

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).put(
                f"/api/inbox/rules/{rule_id}",
                json={"type": "keyword", "value": "llm", "label_name": "keyword-LLM"},
            )

        assert resp.status_code == 400
        assert store.get_rule(rule_id)["label_name"] == "2-topic/llm"

    def test_rule_update_keeps_a_stale_label(self, tmp_path: Path) -> None:
        """Editing a legacy rule must not be blocked by its stale target.

        Rules written before the policy existed can point at names that no
        longer resolve; the keyword must still be editable, and the stale
        reference is left untouched for the audit to report.
        """
        repo, store = self._setup(tmp_path)
        rule_id = store.create_rule("keyword", "x", label_name="keyword-legacy")

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).put(
                f"/api/inbox/rules/{rule_id}",
                json={"type": "keyword", "value": "y", "label_name": "keyword-legacy"},
            )

        assert resp.status_code == 200
        rule = store.get_rule(rule_id)
        assert (rule["value"], rule["label_name"]) == ("y", "keyword-legacy")

    def test_entry_labels_reject_an_unknown_name(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)
        entry_id = store.upsert_entry({"pmid": "1", "title": "T"})

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).put(
                f"/api/inbox/entries/{entry_id}/labels",
                json={"labels": ["2-topic/llm", "ghost"]},
            )

        assert resp.status_code == 400
        assert "ghost" in resp.json()["error"]
        # A rejected request must not store a partial list.
        assert store.get_entry(entry_id)["labels"] == "[]"

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            # A name that is both unknown and off-policy explains both reasons.
            resp = TestClient(app).put(
                f"/api/inbox/entries/{entry_id}/labels",
                json={"labels": ["9-Archived/2021"]},
            )

        assert resp.status_code == 400
        assert "forbidden pattern" in resp.json()["error"]

    def test_entry_labels_are_stripped_and_can_be_cleared(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)
        entry_id = store.upsert_entry({"pmid": "3", "title": "T"})

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            client = TestClient(app)
            resp = client.put(
                f"/api/inbox/entries/{entry_id}/labels",
                json={"labels": ["  2-topic/llm  ", "", "   "]},
            )
            assert resp.status_code == 200
            assert store.get_entry_effective_labels(entry_id) == ["2-topic/llm"]

            cleared = client.put(
                f"/api/inbox/entries/{entry_id}/labels", json={"labels": []}
            )
            assert cleared.status_code == 200
            assert store.get_entry_effective_labels(entry_id) == []

    def test_entry_labels_accept_existing_names(self, tmp_path: Path) -> None:
        repo, store = self._setup(tmp_path)
        entry_id = store.upsert_entry({"pmid": "2", "title": "T"})

        with patch("paper_vault.api.get_repo", return_value=repo), patch(
            "paper_vault.api.get_inbox_store", return_value=store
        ):
            resp = TestClient(app).put(
                f"/api/inbox/entries/{entry_id}/labels",
                json={"labels": ["2-topic/llm"]},
            )

        assert resp.status_code == 200
        assert store.get_entry_effective_labels(entry_id) == ["2-topic/llm"]


@patch("paper_vault.api.get_repo")
def test_upload_pdf_refreshes_index_has_pdf_and_file_count(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_fields("k1", "article", {"title": "T"})
    repo.db_index.rebuild(repo)
    mock_get_repo.return_value = repo
    client = TestClient(app)

    resp = client.post(
        "/api/papers/k1/files",
        files={"file": ("paper.pdf", b"%PDF-1.4", "application/pdf")},
    )

    assert resp.status_code == 200
    rows, _ = repo.db_index.query_all()
    row = next(r for r in rows if r["key"] == "k1")
    assert row["has_pdf"] == 1
    assert row["file_count"] == 1

    listing = client.get("/api/papers")
    assert listing.status_code == 200
    items = {item["key"]: item for item in listing.json()["items"]}
    assert any(f["name"] == "paper.pdf" for f in items["k1"]["files"])


@patch("paper_vault.api.get_repo")
def test_upload_non_pdf_refreshes_index_file_count_only(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_fields("k1", "article", {"title": "T"})
    repo.db_index.rebuild(repo)
    mock_get_repo.return_value = repo

    resp = TestClient(app).post(
        "/api/papers/k1/files",
        files={"file": ("notes.txt", b"hello", "text/plain")},
    )

    assert resp.status_code == 200
    rows, _ = repo.db_index.query_all()
    row = next(r for r in rows if r["key"] == "k1")
    assert row["has_pdf"] == 0
    assert row["file_count"] == 1


@patch("paper_vault.api.get_repo")
def test_delete_file_refreshes_index_has_pdf_and_file_count(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_fields("k1", "article", {"title": "T"})
    repo.db_index.rebuild(repo)
    mock_get_repo.return_value = repo
    client = TestClient(app)

    upload = client.post(
        "/api/papers/k1/files",
        files={"file": ("paper.pdf", b"%PDF-1.4", "application/pdf")},
    )
    assert upload.status_code == 200

    resp = client.delete("/api/papers/k1/files/paper.pdf")

    assert resp.status_code == 200
    rows, _ = repo.db_index.query_all()
    row = next(r for r in rows if r["key"] == "k1")
    assert row["has_pdf"] == 0
    assert row["file_count"] == 0


@patch("paper_vault.api.get_repo")
@patch("paper_vault.pdf_import.lookup_id")
@patch("paper_vault.pdf_import.extract_first_page_text_bytes", return_value="")
def test_import_pdf_indexes_new_paper_with_pdf_flag(
    mock_extract: MagicMock,
    mock_lookup: MagicMock,
    mock_get_repo: MagicMock,
    tmp_path: Path,
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.db_index.rebuild(repo)
    mock_get_repo.return_value = repo

    resp = TestClient(app).post(
        "/api/papers/import-pdf",
        files={"file": ("paper.pdf", b"%PDF-1.4", "application/pdf")},
    )

    assert resp.status_code == 200
    mock_lookup.assert_not_called()
    key = resp.json()["key"]
    rows, _ = repo.db_index.query_all()
    row = next(r for r in rows if r["key"] == key)
    assert row["has_pdf"] == 1
    assert row["file_count"] == 1


class TestPaperUrlsApi:
    """PUT /api/papers/{key} stores a URL list; the response exposes it."""

    @patch("paper_vault.api.get_repo")
    def test_update_stores_multiple_urls(
        self, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        key = "smith_2024_programming"
        repo.save_fields(
            key,
            "article",
            {"title": "Programming", "author": "Smith", "year": "2024"},
        )
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.put(
            f"/api/papers/{key}",
            json={
                "fields": {"journal": "Nature"},
                "urls": [
                    "https://example.org/a",
                    "https://example.org/b",
                    "https://example.org/a",
                ],
            },
        )

        assert resp.status_code == 200
        data = resp.json()
        assert data["urls"] == [
            "https://example.org/a",
            "https://example.org/b",
        ]
        assert data["url"] == "https://example.org/a"
        assert repo.load(key).urls == [
            "https://example.org/a",
            "https://example.org/b",
        ]

        # A single-url legacy update keeps the stored extra URLs.
        resp = client.put(
            f"/api/papers/{key}",
            json={"fields": {"url": "https://example.org/c"}},
        )
        assert resp.status_code == 200
        assert resp.json()["urls"] == [
            "https://example.org/c",
            "https://example.org/b",
        ]

    @patch("paper_vault.api.get_repo")
    @patch("paper_vault.api.get_inbox_store")
    def test_inbox_add_carries_multiple_urls(
        self, mock_get_store: MagicMock, mock_get_repo: MagicMock, tmp_path: Path
    ) -> None:
        store = InboxStore(tmp_path / "inbox")
        entry_id = store.upsert_entry(
            {
                "pmid": "888",
                "title": "URL Paper",
                "pub_year": 2024,
                "urls": "https://doi.org/10.1/a\nhttps://pubmed.ncbi.nlm.nih.gov/888/",
            }
        )
        mock_get_store.return_value = store

        repo = PaperRepository(tmp_path / "lib")
        repo.init_layout()
        mock_get_repo.return_value = repo

        client = TestClient(app)
        resp = client.post(f"/api/inbox/entries/{entry_id}/add-to-library")
        assert resp.status_code == 200
        paper = resp.json()["paper"]
        assert paper["urls"] == [
            "https://doi.org/10.1/a",
            "https://pubmed.ncbi.nlm.nih.gov/888/",
        ]
        key = resp.json()["key"]
        assert repo.load(key).fields["url"] == "https://doi.org/10.1/a"
