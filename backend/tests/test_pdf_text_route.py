"""Tests for ``GET /api/papers/{key}/pdf-text``.

The endpoint exists for agents: an in-app agent reads a paper's PDF through it
instead of the filesystem, so the response shape, the page spec, and the
character budget are part of the contract.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from paper_vault.api import app


def _write_blank_pdf(path: Path, pages: int = 1) -> None:
    from pypdf import PdfWriter

    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=72, height=72)
    with path.open("wb") as handle:
        writer.write(handle)


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


def _patched_repo(pdf_path: Path | None, *, exists: bool = True):
    repo = MagicMock()
    repo.exists.return_value = exists
    repo.files_dir.return_value = pdf_path.parent if pdf_path else Path("/tmp")
    return repo


class TestPdfTextRoute:
    def test_returns_text_and_metadata(self, client: TestClient, tmp_path: Path) -> None:
        pdf = tmp_path / "paper.pdf"
        _write_blank_pdf(pdf, pages=2)
        repo = _patched_repo(pdf)

        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.api.find_pdf_file", return_value=pdf),
        ):
            resp = client.get("/api/papers/some_key/pdf-text")

        assert resp.status_code == 200
        body = resp.json()
        assert body["key"] == "some_key"
        assert body["file"] == "paper.pdf"
        assert body["total_pages"] == 2
        assert body["truncated"] is False
        assert body["max_chars"] == 8000
        # A blank page carries no text, so nothing is listed as read.
        assert body["pages_read"] == []

    def test_unknown_paper_is_404(self, client: TestClient, tmp_path: Path) -> None:
        repo = _patched_repo(tmp_path / "paper.pdf", exists=False)

        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.api.find_pdf_file", return_value=tmp_path / "paper.pdf"),
        ):
            resp = client.get("/api/papers/missing_key/pdf-text")

        assert resp.status_code == 404
        assert resp.json()["error"] == "Paper not found"

    def test_paper_without_pdf_is_404(self, client: TestClient, tmp_path: Path) -> None:
        repo = _patched_repo(tmp_path / "paper.pdf")

        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.api.find_pdf_file", return_value=None),
        ):
            resp = client.get("/api/papers/some_key/pdf-text")

        assert resp.status_code == 404
        assert "no PDF" in resp.json()["error"]

    def test_invalid_page_spec_is_400(self, client: TestClient, tmp_path: Path) -> None:
        pdf = tmp_path / "paper.pdf"
        _write_blank_pdf(pdf)
        repo = _patched_repo(pdf)

        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.api.find_pdf_file", return_value=pdf),
        ):
            resp = client.get("/api/papers/some_key/pdf-text", params={"pages": "x"})

        assert resp.status_code == 400
        assert "page spec" in resp.json()["error"]

    def test_character_budget_is_clamped(
        self, client: TestClient, tmp_path: Path
    ) -> None:
        pdf = tmp_path / "paper.pdf"
        _write_blank_pdf(pdf)
        repo = _patched_repo(pdf)

        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.api.find_pdf_file", return_value=pdf),
        ):
            small = client.get(
                "/api/papers/some_key/pdf-text", params={"max_chars": 1}
            )
            large = client.get(
                "/api/papers/some_key/pdf-text", params={"max_chars": 10_000_000}
            )

        assert small.json()["max_chars"] == 500
        assert large.json()["max_chars"] == 40_000
