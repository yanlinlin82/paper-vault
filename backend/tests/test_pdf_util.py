"""Tests for the PDF utility module."""

from __future__ import annotations

import logging
from pathlib import Path

from paper_vault.pdf_util import (
    extract_first_page_text,
    extract_first_page_text_bytes,
    extract_text_from_pdf,
    find_pdf_file,
)


class TestFindPdfFile:
    """Find the first PDF in a files directory."""

    def test_finds_pdf(self, tmp_path: Path) -> None:
        files_dir = tmp_path / "files"
        files_dir.mkdir()
        (files_dir / "note.txt").write_text("text")
        (files_dir / "paper.pdf").write_bytes(b"%PDF")
        assert find_pdf_file(files_dir) == files_dir / "paper.pdf"

    def test_no_pdf_returns_none(self, tmp_path: Path) -> None:
        files_dir = tmp_path / "files"
        files_dir.mkdir()
        (files_dir / "note.txt").write_text("text")
        assert find_pdf_file(files_dir) is None

    def test_empty_directory(self, tmp_path: Path) -> None:
        files_dir = tmp_path / "files"
        files_dir.mkdir()
        assert find_pdf_file(files_dir) is None

    def test_nonexistent_directory(self, tmp_path: Path) -> None:
        assert find_pdf_file(tmp_path / "nonexistent") is None


def _write_blank_pdf(path: Path) -> None:
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with path.open("wb") as handle:
        writer.write(handle)


class TestExtractionSuccess:
    """A valid PDF without text yields an empty string, not an error."""

    def test_blank_pdf(self, tmp_path: Path) -> None:
        path = tmp_path / "blank.pdf"
        _write_blank_pdf(path)

        assert extract_text_from_pdf(path) == ""
        assert extract_first_page_text(path) == ""

    def test_blank_pdf_bytes(self, tmp_path: Path) -> None:
        import io

        from pypdf import PdfWriter

        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        buffer = io.BytesIO()
        writer.write(buffer)

        assert extract_first_page_text_bytes(buffer.getvalue()) == ""


class TestExtractionFailures:
    """Malformed PDFs are best-effort: empty text plus a debug log."""

    def test_invalid_pdf_returns_empty_and_logs(self, tmp_path: Path, caplog) -> None:
        path = tmp_path / "broken.pdf"
        path.write_bytes(b"not a pdf")

        with caplog.at_level(logging.DEBUG, logger="paper_vault.pdf_util"):
            assert extract_text_from_pdf(path) == ""

        assert "extraction failed" in caplog.text

    def test_invalid_bytes_returns_empty_and_logs(self, caplog) -> None:
        with caplog.at_level(logging.DEBUG, logger="paper_vault.pdf_util"):
            assert extract_first_page_text_bytes(b"not a pdf") == ""

        assert "first-page extraction failed" in caplog.text
