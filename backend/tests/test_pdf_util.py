"""Tests for the PDF utility module."""

from __future__ import annotations

import logging
from pathlib import Path

import pytest

from paper_vault.pdf_util import (
    extract_first_page_text,
    extract_first_page_text_bytes,
    extract_text_from_pdf,
    extract_text_pages,
    find_pdf_file,
    parse_page_spec,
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


class _FakePage:
    def __init__(self, text: str) -> None:
        self._text = text

    def extract_text(self) -> str:
        return self._text


class _FakeReader:
    """Stands in for pypdf.PdfReader so page ranges can be tested without a
    real text layer (pypdf cannot author text without an extra dependency)."""

    pages: list[_FakePage] = []

    def __init__(self, _path: str) -> None:
        pass

    def __new__(cls, _path: str):
        instance = super().__new__(cls)
        instance.pages = list(cls.pages)
        return instance


def _fake_reader(monkeypatch, texts: list[str]) -> None:
    import pypdf

    _FakeReader.pages = [_FakePage(text) for text in texts]
    monkeypatch.setattr(pypdf, "PdfReader", _FakeReader)


class TestParsePageSpec:
    """The page-spec grammar shared by the REST route and the MCP tool."""

    def test_empty_spec_means_whole_document(self) -> None:
        assert parse_page_spec(None) is None
        assert parse_page_spec("") is None
        assert parse_page_spec("   ") is None

    def test_ranges_and_single_pages(self) -> None:
        assert parse_page_spec("1-3,7") == [(1, 3), (7, 7)]
        assert parse_page_spec(" 2 , 4-5 ") == [(2, 2), (4, 5)]

    def test_rejects_malformed_specs(self) -> None:
        for spec in ("abc", "0-2", "5-3", "1-", "-2", "1;2"):
            with pytest.raises(ValueError):
                parse_page_spec(spec)


class TestExtractTextPages:
    """Page selection, markers, and the character budget."""

    def test_whole_document_adds_page_markers(self, monkeypatch, tmp_path: Path) -> None:
        _fake_reader(monkeypatch, ["first", "second"])
        result = extract_text_pages(tmp_path / "x.pdf", max_chars=1000)

        assert result["text"] == "[p.1]\nfirst\n\n[p.2]\nsecond"
        assert result["pages_read"] == [1, 2]
        assert result["total_pages"] == 2
        assert result["truncated"] is False

    def test_range_selection_is_sorted_and_deduplicated(
        self, monkeypatch, tmp_path: Path
    ) -> None:
        _fake_reader(monkeypatch, ["one", "two", "three", "four"])
        result = extract_text_pages(
            tmp_path / "x.pdf", pages=[(3, 4), (1, 2), (2, 2)], max_chars=1000
        )

        assert result["pages_read"] == [1, 2, 3, 4]

    def test_range_beyond_document_is_clamped(self, monkeypatch, tmp_path: Path) -> None:
        _fake_reader(monkeypatch, ["one", "two"])
        result = extract_text_pages(tmp_path / "x.pdf", pages=[(2, 99)], max_chars=1000)

        assert result["pages_read"] == [2]
        assert result["total_pages"] == 2

    def test_budget_truncates_and_flags(self, monkeypatch, tmp_path: Path) -> None:
        _fake_reader(monkeypatch, ["a" * 50, "b" * 50])
        result = extract_text_pages(tmp_path / "x.pdf", max_chars=40)

        assert result["truncated"] is True
        assert len(result["text"]) <= 40
        assert result["pages_read"] == [1]

    def test_markers_can_be_disabled(self, monkeypatch, tmp_path: Path) -> None:
        _fake_reader(monkeypatch, ["only"])
        result = extract_text_pages(
            tmp_path / "x.pdf", max_chars=1000, page_markers=False
        )

        assert result["text"] == "only"

    def test_unreadable_pdf_returns_empty_result(self, tmp_path: Path) -> None:
        path = tmp_path / "broken.pdf"
        path.write_bytes(b"not a pdf")
        result = extract_text_pages(path, max_chars=1000)

        assert result == {
            "text": "",
            "pages_read": [],
            "total_pages": 0,
            "truncated": False,
        }
