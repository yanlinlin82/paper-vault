"""Tests for the PDF import module (mocked network + PDF extraction)."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.pdf_import import (
    _title_from_filename,
    extract_title,
    find_doi,
    import_pdf,
    titles_match,
)
from paper_vault.repository import PaperRepository


def _entry(title: str, doi: str = "") -> BibEntry:
    fields: dict[str, str] = {"title": title}
    if doi:
        fields["doi"] = doi
    raw = build_entry_text("article", "key", fields)
    return BibEntry(entry_type="article", key="key", fields=fields, raw=raw)


class TestFindDoi:
    """DOI discovery in first-page text."""

    def test_finds_plain_doi(self) -> None:
        assert find_doi("Some text 10.1000/xyz123 more") == "10.1000/xyz123"

    def test_finds_arxiv_doi(self) -> None:
        assert find_doi("10.48550/arXiv.2606.20677") == "10.48550/arXiv.2606.20677"

    def test_strips_trailing_punctuation(self) -> None:
        assert find_doi("(doi: 10.1000/xyz123).") == "10.1000/xyz123"

    def test_doi_inside_sentence(self) -> None:
        assert find_doi("See 10.1000/xyz123, for details.") == "10.1000/xyz123"

    def test_does_not_match_embedded_digits(self) -> None:
        assert find_doi("value 910.1000/xyz") is None

    def test_short_registrant_ignored(self) -> None:
        assert find_doi("10.123/abc") is None

    def test_no_doi(self) -> None:
        assert find_doi("No DOI here") is None

    def test_empty(self) -> None:
        assert find_doi("") is None


class TestExtractTitle:
    """Title extraction from first-page text."""

    def test_first_line(self) -> None:
        text = "Attention Is All You Need\nAshish Vaswani, Noam Shazeer"
        assert extract_title(text) == "Attention Is All You Need"

    def test_skips_arxiv_marker_line(self) -> None:
        text = "arXiv:2606.20677\nLarge Language Models"
        assert extract_title(text) == "Large Language Models"

    def test_skips_doi_and_url_lines(self) -> None:
        text = "https://doi.org/10.1000/xyz\nA Real Paper Title"
        assert extract_title(text) == "A Real Paper Title"

    def test_skips_numeric_only_line(self) -> None:
        assert extract_title("2024\nSome Title") == "Some Title"

    def test_empty_text(self) -> None:
        assert extract_title("") == ""

    def test_whitespace_only(self) -> None:
        assert extract_title("   \n  ") == ""


class TestTitlesMatch:
    """Title comparison verdicts."""

    def test_exact(self) -> None:
        assert titles_match("Attention Is All You Need", "Attention Is All You Need") == "match"

    def test_case_and_punctuation_insensitive(self) -> None:
        assert titles_match("Attention is all you need!", "ATTENTION IS ALL YOU NEED") == "match"

    def test_subtitle_truncation(self) -> None:
        assert (
            titles_match("A Study of Deep Networks", "A Study of Deep Networks and Their Limits")
            == "match"
        )

    def test_clearly_different(self) -> None:
        assert titles_match("Quantum Computing", "The Economics of Banana Farming") == "mismatch"

    def test_uncertain(self) -> None:
        assert (
            titles_match("Some Long Paper Title Here", "A Different Paper Title There")
            == "uncertain"
        )

    def test_empty_side(self) -> None:
        assert titles_match("", "Anything") == "uncertain"


class TestTitleFromFilename:
    def test_plain(self) -> None:
        assert _title_from_filename("my_paper.pdf") == "my paper"

    def test_dashes(self) -> None:
        assert _title_from_filename("attention-is-all-you-need.pdf") == "attention is all you need"


class TestImportPdf:
    """End-to-end import flow with mocked extraction and lookup."""

    def _repo(self, tmp_path: Path) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        return repo

    @patch("paper_vault.pdf_import.lookup_id")
    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_doi_title_match_uses_doi_metadata(
        self, mock_extract, mock_lookup, tmp_path: Path
    ) -> None:
        mock_extract.return_value = (
            "Deep Learning for Science\nJohn Smith, Alice Lee\n"
            "https://doi.org/10.1000/science\nAbstract text..."
        )
        mock_lookup.return_value = _entry("Deep Learning for Science", doi="10.1000/science")
        repo = self._repo(tmp_path)

        result = import_pdf(repo, b"%PDF-bytes", "paper.pdf")

        assert result["source"] == "doi"
        assert result["title_matched"] is True
        rec = result["record"]
        assert rec is not None
        assert rec.fields["title"] == "Deep Learning for Science"
        assert rec.fields["doi"] == "10.1000/science"
        # PDF must be attached
        files = repo.list_files(rec.key)
        assert any(f["name"] == "paper.pdf" for f in files)

    @patch("paper_vault.pdf_import.titles_match", return_value="uncertain")
    @patch("paper_vault.pdf_import.confirm_title_match")
    @patch("paper_vault.pdf_import.lookup_id")
    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_deepseek_confirm_mismatch_falls_back_to_pdf_title(
        self, mock_extract, mock_lookup, mock_confirm, mock_titles_match, tmp_path: Path
    ) -> None:
        # Heuristic verdict is uncertain; DeepSeek says the titles differ.
        mock_extract.return_value = (
            "A Quite Different Paper Title Here\n" "https://doi.org/10.1000/other"
        )
        mock_lookup.return_value = _entry("Some Unrelated Looked Up Title", doi="10.1000/other")
        mock_confirm.return_value = False
        repo = self._repo(tmp_path)

        result = import_pdf(repo, b"%PDF-bytes", "paper.pdf")

        assert result["source"] == "pdf_title"
        assert result["title_matched"] is False
        rec = result["record"]
        assert rec is not None
        assert rec.fields["title"] == "A Quite Different Paper Title Here"
        assert "doi" not in rec.fields
        mock_confirm.assert_called_once()

    @patch("paper_vault.pdf_import.titles_match", return_value="uncertain")
    @patch("paper_vault.pdf_import.confirm_title_match")
    @patch("paper_vault.pdf_import.lookup_id")
    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_deepseek_confirm_match_uses_doi_metadata(
        self, mock_extract, mock_lookup, mock_confirm, mock_titles_match, tmp_path: Path
    ) -> None:
        mock_extract.return_value = (
            "Towards a Unified View of Parameter-Efficient Transfer Learning\n"
            "https://doi.org/10.1000/params"
        )
        mock_lookup.return_value = _entry(
            "Towards a Unified View of Parameter Efficient Transfer Learning",
            doi="10.1000/params",
        )
        mock_confirm.return_value = True
        repo = self._repo(tmp_path)

        result = import_pdf(repo, b"%PDF-bytes", "paper.pdf")

        assert result["source"] == "doi"
        assert result["title_matched"] is True
        rec = result["record"]
        assert rec is not None
        assert rec.fields["doi"] == "10.1000/params"

    @patch("paper_vault.pdf_import.lookup_id")
    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_no_doi_uses_pdf_title(self, mock_extract, mock_lookup, tmp_path: Path) -> None:
        mock_extract.return_value = "A Paper Without a DOI\nSome Author"
        repo = self._repo(tmp_path)

        result = import_pdf(repo, b"%PDF-bytes", "paper.pdf")

        assert result["source"] == "pdf_title"
        assert result["title_matched"] is None
        rec = result["record"]
        assert rec is not None
        assert rec.fields["title"] == "A Paper Without a DOI"
        mock_lookup.assert_not_called()

    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_no_text_uses_filename(self, mock_extract, tmp_path: Path) -> None:
        mock_extract.return_value = ""
        repo = self._repo(tmp_path)

        result = import_pdf(repo, b"%PDF-bytes", "scanned_copy.pdf")

        assert result["source"] == "filename"
        rec = result["record"]
        assert rec is not None
        assert rec.fields["title"] == "scanned copy"

    @patch("paper_vault.pdf_import.lookup_id")
    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_doi_lookup_failure_falls_back(self, mock_extract, mock_lookup, tmp_path: Path) -> None:
        mock_extract.return_value = "A Real Title\n10.1000/xyz123"
        mock_lookup.side_effect = RuntimeError("network down")
        repo = self._repo(tmp_path)

        result = import_pdf(repo, b"%PDF-bytes", "paper.pdf")

        assert result["source"] == "pdf_title"
        rec = result["record"]
        assert rec is not None
        assert rec.fields["title"] == "A Real Title"

    @patch("paper_vault.pdf_import.lookup_id")
    @patch("paper_vault.pdf_import.extract_first_page_text_bytes")
    def test_key_collision_resolved(self, mock_extract, mock_lookup, tmp_path: Path) -> None:
        mock_extract.return_value = "Deep Learning for Science\n10.1000/science"
        mock_lookup.return_value = _entry("Deep Learning for Science", doi="10.1000/science")
        repo = self._repo(tmp_path)
        # Pre-create a paper whose key collides with the import's key
        repo.save_entry(_entry("Deep Learning for Science", doi="10.1000/old"))

        result = import_pdf(repo, b"%PDF-bytes", "paper.pdf")

        rec = result["record"]
        assert rec is not None
        assert rec.key == "key_1"
        assert len(repo.list_keys()) == 2
