from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.bibtex import build_entry_text
from paper_vault.models import PaperRecord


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
