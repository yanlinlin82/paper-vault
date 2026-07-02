"""Tests for the PDF utility module."""

from __future__ import annotations

from pathlib import Path

from paper_vault.pdf_util import find_pdf_file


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
