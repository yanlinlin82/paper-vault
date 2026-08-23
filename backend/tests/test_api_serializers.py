"""Tests for the API response serializers (to_api_dict)."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

from paper_vault.api import _apply_structured_authors, to_api_dict
from paper_vault.models import PaperRecord


def _make_record(key: str = "test2024", **overrides) -> PaperRecord:
    fields = {"title": "Test Paper", "author": "Smith, J", "year": "2024"}
    if "fields" in overrides:
        fields = overrides.pop("fields")  # noqa: E501
    labels = overrides.pop("labels", [])
    return PaperRecord(
        key=key,
        entry_type="article",
        fields=fields,
        raw_bib=f"@article{{{key}, title = {{{fields.get('title', '')}}}}}",
        directory=Path("/tmp"),
        labels=labels,
        **overrides,
    )


class TestToApiDictFromRecord:
    """to_api_dict with a PaperRecord (filesystem path)."""

    def test_basic_fields(self) -> None:
        repo = MagicMock()
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}

        rec = _make_record()
        result = to_api_dict(rec, repo)

        assert result["key"] == "test2024"
        assert result["entry_type"] == "article"
        assert result["title"] == "Test Paper"
        assert result["author"] == "Smith, J"
        assert result["year"] == "2024"
        assert result["raw_bib"] is not None
        assert result["files"] == []
        assert result["labels"] == []
        assert result["star"] is None
        assert result["has_notes"] is False
        assert result["translated_title"] is None

    def test_includes_structured_authors(self) -> None:
        repo = MagicMock()
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}

        rec = _make_record(
            fields={
                "title": "Test Paper",
                "author": "Hu, Huiqian and Zhao, Huanbin",
                "year": "2024",
            }
        )
        result = to_api_dict(rec, repo)
        assert result["authors"] == [
            {"family": "Hu", "given": "Huiqian"},
            {"family": "Zhao", "given": "Huanbin"},
        ]
        # Raw string is kept for backward compatibility.
        assert result["author"] == "Hu, Huiqian and Zhao, Huanbin"

    def test_includes_labels(self) -> None:
        repo = MagicMock()
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}

        rec = _make_record(labels=["deep-learning", "nlp"])
        result = to_api_dict(rec, repo)
        assert result["labels"] == ["deep-learning", "nlp"]

    def test_includes_star(self) -> None:
        repo = MagicMock()
        repo.list_files.return_value = []
        repo.notes_file.return_value = Path("/nonexistent")
        repo.load_ai_data.return_value = {}

        rec = _make_record(star="yellow")
        result = to_api_dict(rec, repo)
        assert result["star"] == "yellow"

    def test_includes_notes_flag(self) -> None:
        repo = MagicMock()
        repo.list_files.return_value = []
        notes_mock = MagicMock()
        notes_mock.exists.return_value = True
        repo.notes_file.return_value = notes_mock
        repo.load_ai_data.return_value = {}

        rec = _make_record()
        result = to_api_dict(rec, repo)
        assert result["has_notes"] is True


class TestToApiDictFromRow:
    """to_api_dict with a SQLite row (index path)."""

    def _make_row(self, **overrides) -> dict:
        row = {
            "key": "test2024",
            "entry_type": "article",
            "fields_json": '{"title": "Test Paper", "author": "Smith, J", "year": "2024"}',
            "raw_bib": "@article{test2024}",
            "labels": "nlp,deep-learning",
            "star": None,
            "has_notes": 0,
            "has_pdf": 0,
            "file_count": 0,
            "translated_title": None,
            "added_at": None,
            "last_read_at": None,
        }
        row.update(**overrides)
        # Use a simple dict that supports key access like a SQLite row
        return row

    def test_basic_fields(self) -> None:
        repo = MagicMock()
        row = self._make_row()
        result = to_api_dict(row, repo)

        assert result["key"] == "test2024"
        assert result["entry_type"] == "article"
        assert result["title"] == "Test Paper"
        assert result["labels"] == ["nlp", "deep-learning"]
        assert result["has_notes"] is False

    def test_has_pdf_looks_up_filename(self) -> None:
        from unittest.mock import patch

        repo = MagicMock()
        repo.files_dir.return_value = Path("/tmp/files")
        row = self._make_row(has_pdf=1)
        with patch("paper_vault.api._find_pdf_filename", return_value="paper.pdf"):
            result = to_api_dict(row, repo)
        assert result["files"][0]["name"] == "paper.pdf"

    def test_has_files_no_pdf(self) -> None:
        repo = MagicMock()
        row = self._make_row(has_pdf=0, file_count=3)
        result = to_api_dict(row, repo)
        assert len(result["files"]) == 1
        assert result["files"][0]["name"] == "(files)"


class TestApplyStructuredAuthors:
    """Conversion of the structured ``authors`` payload into a BibTeX author field."""

    def test_list_overrides_author_string(self) -> None:
        fields = {"title": "T", "author": "Old, Author"}
        out = _apply_structured_authors(
            {"authors": [{"family": "Hu", "given": "Huiqian"}, {"name": "WHO"}]},
            fields,
        )
        assert out["author"] == "Hu, Huiqian and {WHO}"
        assert out["title"] == "T"

    def test_empty_list_clears_author(self) -> None:
        fields = {"title": "T", "author": "Old, Author"}
        out = _apply_structured_authors({"authors": []}, fields)
        assert out["author"] == ""

    def test_missing_authors_returns_fields_unchanged(self) -> None:
        fields = {"title": "T", "author": "Old, Author"}
        out = _apply_structured_authors({}, fields)
        assert out is fields
        assert out["author"] == "Old, Author"
