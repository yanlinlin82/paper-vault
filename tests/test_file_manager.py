"""Tests for the FileManager class.

Verifies file metadata management, sorting, upload, delete, attach,
and reorder operations independently of PaperRepository.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

from paper_vault.file_manager import FileManager


def _make_fm(tmp_path: Path) -> FileManager:
    """Create a FileManager backed by a mocked PaperRepository."""
    root = tmp_path / "data"
    root.mkdir(parents=True, exist_ok=True)
    papers_dir = root / "papers"

    def _key_dir(key: str) -> Path:
        return papers_dir / key

    def _files_dir(key: str) -> Path:
        return papers_dir / key / "files"

    repo = MagicMock()
    repo.root = root
    repo.key_dir = MagicMock(side_effect=_key_dir)
    repo.files_dir = MagicMock(side_effect=_files_dir)
    repo.db_index = MagicMock()
    return FileManager(repo)


class TestSaveFile:
    """Save/upload file operations."""

    def test_save_new_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        target = fm.save_file("paper1", "doc.pdf", b"%PDF-1.4 content")
        assert target.exists()
        assert target.read_bytes() == b"%PDF-1.4 content"

    def test_save_creates_files_dir(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        target = fm.save_file("p1", "test.txt", b"hello")
        assert target.parent.exists()

    def test_save_with_display_name(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "paper.pdf", b"%PDF", display_name="My Paper")
        files = fm.list_files("p1")
        assert files[0]["display_name"] == "My Paper"

    def test_save_with_description(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "paper.pdf", b"%PDF", description="Main article")
        files = fm.list_files("p1")
        assert files[0]["description"] == "Main article"

    def test_save_multiple_files_auto_sort(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "a.pdf", b"%PDF")
        fm.save_file("p1", "b.pdf", b"%PDF")
        files = fm.list_files("p1")
        assert len(files) == 2
        assert files[0]["sort_order"] == 0
        assert files[1]["sort_order"] == 1


class TestUpdateFileMeta:
    """Update file metadata (display_name, description)."""

    def test_update_display_name(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "paper.pdf", b"%PDF")
        result = fm.update_file_meta("p1", "paper.pdf", display_name="Renamed")
        assert result is not None
        assert result["display_name"] == "Renamed"

    def test_update_nonexistent_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        result = fm.update_file_meta("p1", "missing.pdf", display_name="X")
        assert result is None

    def test_update_description(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "paper.pdf", b"%PDF")
        fm.update_file_meta("p1", "paper.pdf", description="New desc")
        files = fm.list_files("p1")
        assert files[0]["description"] == "New desc"


class TestDeleteFile:
    """Delete file operations."""

    def test_delete_existing_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "doc.pdf", b"%PDF")
        assert fm.delete_file("p1", "doc.pdf")
        assert fm.list_files("p1") == []

    def test_delete_nonexistent_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        assert not fm.delete_file("p1", "missing.pdf")

    def test_delete_removes_from_meta(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "keep.pdf", b"%PDF")
        fm.save_file("p1", "remove.pdf", b"%PDF")
        fm.delete_file("p1", "remove.pdf")
        names = [f["name"] for f in fm.list_files("p1")]
        assert "remove.pdf" not in names
        assert "keep.pdf" in names


class TestListFiles:
    """File listing and sorting."""

    def test_empty_directory(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        assert fm.list_files("nonexistent") == []

    def test_files_sorted_by_sort_order(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "z.pdf", b"%PDF")
        fm.save_file("p1", "a.pdf", b"%PDF")
        # First saved = sort_order 0, second = 1
        files = fm.list_files("p1")
        assert files[0]["name"] == "z.pdf"
        assert files[1]["name"] == "a.pdf"


class TestReorderFiles:
    """Reorder file operations."""

    def test_reorder_basic(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "a.pdf", b"%PDF")
        fm.save_file("p1", "b.pdf", b"%PDF")
        files = fm.reorder_files("p1", ["b.pdf", "a.pdf"])
        assert [f["name"] for f in files] == ["b.pdf", "a.pdf"]

    def test_reorder_unknown_names_appended(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "a.pdf", b"%PDF")
        fm.save_file("p1", "b.pdf", b"%PDF")
        files = fm.reorder_files("p1", ["b.pdf", "unknown.pdf", "a.pdf"])
        assert [f["name"] for f in files] == ["b.pdf", "a.pdf"]


class TestGetBodyFile:
    """Get the primary PDF file."""

    def test_get_first_pdf(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "note.md", b"# Notes")
        fm.save_file("p1", "paper.pdf", b"%PDF")
        body = fm.get_body_file("p1")
        assert body is not None
        assert body["name"] == "paper.pdf"

    def test_no_pdf_returns_none(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "note.txt", b"text")
        assert fm.get_body_file("p1") is None


class TestAttachFile:
    """Attach an existing file (copy)."""

    def test_attach_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        src = tmp_path / "source.pdf"
        src.write_bytes(b"%PDF-original")

        target = fm.attach_file("p1", src)
        assert target.exists()
        assert target.read_bytes() == b"%PDF-original"

    def test_attach_with_custom_name(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        src = tmp_path / "source.pdf"
        src.write_bytes(b"%PDF")

        target = fm.attach_file("p1", src, output_name="custom.pdf")
        assert target.name == "custom.pdf"

    def test_attach_nonexistent_source_raises(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        import pytest

        with pytest.raises(FileNotFoundError):
            fm.attach_file("p1", tmp_path / "missing.pdf")


class TestPersistence:
    """File metadata survives FileManager re-creation."""

    def test_meta_persists_across_instances(self, tmp_path: Path) -> None:
        fm1 = _make_fm(tmp_path)
        fm1.save_file("p1", "paper.pdf", b"%PDF", display_name="Paper")

        fm2 = _make_fm(tmp_path)
        files = fm2.list_files("p1")
        assert len(files) == 1
        assert files[0]["name"] == "paper.pdf"
        assert files[0]["display_name"] == "Paper"

    def test_reorder_persists(self, tmp_path: Path) -> None:
        fm1 = _make_fm(tmp_path)
        fm1.save_file("p1", "a.pdf", b"%PDF")
        fm1.save_file("p1", "b.pdf", b"%PDF")
        fm1.reorder_files("p1", ["b.pdf", "a.pdf"])

        fm2 = _make_fm(tmp_path)
        names = [f["name"] for f in fm2.list_files("p1")]
        assert names == ["b.pdf", "a.pdf"]
