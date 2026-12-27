"""Tests for the FileManager class.

Verifies file metadata management, sorting, upload, delete, attach,
and reorder operations independently of PaperRepository.
"""

from __future__ import annotations

import hashlib
import io
import logging
import threading
import time
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from paper_vault.file_manager import FileConflictError, FileManager, UploadTooLarge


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


def _tmp_files(directory: Path) -> list[Path]:
    if not directory.exists():
        return []
    return [p for p in directory.iterdir() if p.name.endswith(".tmp")]


class TestSaveFile:
    """Save/upload file operations."""

    def test_save_new_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        result = fm.save_file("paper1", "doc.pdf", b"%PDF-1.4 content")
        target_path = tmp_path / "data" / "papers" / "paper1" / "files" / "doc.pdf"
        assert result["name"] == "doc.pdf"
        assert result["original_name"] == "doc.pdf"
        assert result["was_renamed"] is False
        assert len(result["md5"]) == 32
        assert target_path.exists()
        assert target_path.read_bytes() == b"%PDF-1.4 content"

    def test_save_file_leaves_no_temp_file(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "doc.pdf", b"%PDF-data")
        files_dir = tmp_path / "data" / "papers" / "p1" / "files"
        assert (files_dir / "doc.pdf").read_bytes() == b"%PDF-data"
        assert _tmp_files(files_dir) == []

    def test_save_file_is_atomic_and_cleans_temp_on_replace_failure(
        self, tmp_path: Path, monkeypatch
    ) -> None:
        fm = _make_fm(tmp_path)
        files_dir = tmp_path / "data" / "papers" / "p1" / "files"

        def failing_replace(src, dst):
            raise OSError("simulated replace failure")

        monkeypatch.setattr("paper_vault.file_manager.os.replace", failing_replace)

        with pytest.raises(OSError):
            fm.save_file("p1", "doc.pdf", b"%PDF-data")

        assert not (files_dir / "doc.pdf").exists()
        assert _tmp_files(files_dir) == []
        assert fm.list_files("p1") == []

    def test_save_creates_files_dir(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        result = fm.save_file("p1", "test.txt", b"hello")
        target_path = tmp_path / "data" / "papers" / "p1" / "files" / "test.txt"
        assert target_path.parent.exists()
        assert result["name"] == "test.txt"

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
        fm.save_file("p1", "a.pdf", b"%PDF-A")
        fm.save_file("p1", "b.pdf", b"%PDF-B")
        files = fm.list_files("p1")
        assert len(files) == 2
        assert files[0]["sort_order"] == 0
        assert files[1]["sort_order"] == 1

    def test_save_md5_duplicate_raises(self, tmp_path: Path) -> None:
        """Uploading the same content twice raises FileConflictError."""
        from paper_vault.file_manager import FileConflictError

        fm = _make_fm(tmp_path)
        fm.save_file("p1", "original.pdf", b"same content")
        with pytest.raises(FileConflictError) as exc:
            fm.save_file("p1", "copy.pdf", b"same content")
        assert exc.value.existing_file == "original.pdf"
        assert len(exc.value.md5) == 32

    def test_save_filename_collision_renames(self, tmp_path: Path) -> None:
        """When filename exists but content differs, the new file gets a unique name."""
        fm = _make_fm(tmp_path)
        r1 = fm.save_file("p1", "report.pdf", b"%PDF-first")
        assert r1["name"] == "report.pdf"
        assert r1["was_renamed"] is False

        r2 = fm.save_file("p1", "report.pdf", b"%PDF-second")
        assert r2["name"] == "report (1).pdf"
        assert r2["was_renamed"] is True

        r3 = fm.save_file("p1", "report.pdf", b"%PDF-third")
        assert r3["name"] == "report (2).pdf"
        assert r3["was_renamed"] is True

    def test_save_after_collision_files_meta_consistent(self, tmp_path: Path) -> None:
        """After renaming, metadata correctly tracks both files."""
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "paper.pdf", b"%PDF-A")
        fm.save_file("p1", "paper.pdf", b"%PDF-B")
        files = fm.list_files("p1")
        names = [f["name"] for f in files]
        assert "paper.pdf" in names
        assert "paper (1).pdf" in names
        assert len(files) == 2

    def test_save_md5_stored_in_meta(self, tmp_path: Path) -> None:
        """MD5 hash is persisted in files.json."""
        fm = _make_fm(tmp_path)
        result = fm.save_file("p1", "doc.pdf", b"content")
        meta = fm.load_files_meta("p1")
        assert meta["doc.pdf"]["md5"] == result["md5"]

    def test_md5_duplicate_untracked_file(self, tmp_path: Path) -> None:
        """MD5 check also finds duplicates among files on disk not yet in metadata."""
        from paper_vault.file_manager import FileConflictError

        fm = _make_fm(tmp_path)
        # Manually write a file outside of save_file so it's not in meta
        files_dir = tmp_path / "data" / "papers" / "p1" / "files"
        files_dir.mkdir(parents=True, exist_ok=True)
        (files_dir / "legacy.pdf").write_bytes(b"same content")

        with pytest.raises(FileConflictError) as exc:
            fm.save_file("p1", "new.pdf", b"same content")
        assert exc.value.existing_file == "legacy.pdf"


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
        fm.save_file("p1", "keep.pdf", b"%PDF-keep")
        fm.save_file("p1", "remove.pdf", b"%PDF-remove")
        fm.delete_file("p1", "remove.pdf")
        names = [f["name"] for f in fm.list_files("p1")]
        assert "remove.pdf" not in names
        assert "keep.pdf" in names


class TestSaveStream:
    """Streamed uploads keep memory flat and clean up temp files."""

    def test_stream_writes_file_and_hashes(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        result = fm.save_stream("p1", "doc.pdf", io.BytesIO(b"hello stream"))

        target = tmp_path / "data" / "papers" / "p1" / "files" / "doc.pdf"
        assert target.read_bytes() == b"hello stream"
        assert result["md5"] == hashlib.md5(b"hello stream").hexdigest()
        assert result["size"] == len(b"hello stream")

    def test_stream_rejects_duplicate_and_removes_temp(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "a.pdf", b"same content")
        files_dir = tmp_path / "data" / "papers" / "p1" / "files"

        with pytest.raises(FileConflictError):
            fm.save_stream("p1", "b.pdf", io.BytesIO(b"same content"))

        assert not (files_dir / "b.pdf").exists()
        assert list(files_dir.glob(".upload-*.tmp")) == []

    def test_stream_rejects_oversize_and_removes_temp(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        files_dir = tmp_path / "data" / "papers" / "p1" / "files"

        with pytest.raises(UploadTooLarge):
            fm.save_stream("p1", "big.pdf", io.BytesIO(b"0123456789"), size_limit=4)

        assert not (files_dir / "big.pdf").exists()
        assert list(files_dir.glob(".upload-*.tmp")) == []


class TestListFiles:
    """File listing and sorting."""

    def test_empty_directory(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        assert fm.list_files("nonexistent") == []

    def test_files_sorted_by_sort_order(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "z.pdf", b"%PDF-Z")
        fm.save_file("p1", "a.pdf", b"%PDF-A")
        # First saved = sort_order 0, second = 1
        files = fm.list_files("p1")
        assert files[0]["name"] == "z.pdf"
        assert files[1]["name"] == "a.pdf"


class TestReorderFiles:
    """Reorder file operations."""

    def test_reorder_basic(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "a.pdf", b"%PDF-A")
        fm.save_file("p1", "b.pdf", b"%PDF-B")
        files = fm.reorder_files("p1", ["b.pdf", "a.pdf"])
        assert [f["name"] for f in files] == ["b.pdf", "a.pdf"]

    def test_reorder_unknown_names_appended(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        fm.save_file("p1", "a.pdf", b"%PDF-A")
        fm.save_file("p1", "b.pdf", b"%PDF-B")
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
        fm1.save_file("p1", "a.pdf", b"%PDF-A")
        fm1.save_file("p1", "b.pdf", b"%PDF-B")
        fm1.reorder_files("p1", ["b.pdf", "a.pdf"])

        fm2 = _make_fm(tmp_path)
        names = [f["name"] for f in fm2.list_files("p1")]
        assert names == ["b.pdf", "a.pdf"]


def _tmp_files(directory: Path) -> list[Path]:
    """Return leftover atomic-write temp files in *directory*."""
    return [p for p in directory.iterdir() if p.name.endswith(".tmp")]


def test_save_files_meta_leaves_no_temp_files(tmp_path: Path) -> None:
    fm = _make_fm(tmp_path)
    fm.save_file("p1", "doc.pdf", b"%PDF")
    key_dir = tmp_path / "data" / "papers" / "p1"
    assert _tmp_files(key_dir) == []


def test_update_and_reorder_leave_no_temp_files(tmp_path: Path) -> None:
    fm = _make_fm(tmp_path)
    fm.save_file("p1", "a.pdf", b"%PDF-A")
    fm.save_file("p1", "b.pdf", b"%PDF-B")
    fm.update_file_meta("p1", "a.pdf", display_name="Renamed")
    fm.reorder_files("p1", ["b.pdf", "a.pdf"])
    key_dir = tmp_path / "data" / "papers" / "p1"
    assert _tmp_files(key_dir) == []


class TestPathSafety:
    """Filenames from uploads/URLs must never escape the files directory."""

    def test_save_file_rejects_traversal_filename(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)

        with pytest.raises(ValueError):
            fm.save_file("p1", "../../escape.txt", b"payload")

        assert not (tmp_path / "data" / "papers" / "escape.txt").exists()
        assert not (tmp_path / "escape.txt").exists()

    def test_update_file_meta_rejects_traversal_filename(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        (tmp_path / "data" / "papers").mkdir(parents=True, exist_ok=True)
        outside = tmp_path / "data" / "papers" / "outside.txt"
        outside.write_text("existing", encoding="utf-8")

        with pytest.raises(ValueError):
            fm.update_file_meta("p1", "../../outside.txt", display_name="x")

        assert outside.read_text(encoding="utf-8") == "existing"

    def test_delete_file_rejects_traversal_filename(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        (tmp_path / "data" / "papers").mkdir(parents=True, exist_ok=True)
        outside = tmp_path / "data" / "papers" / "outside.txt"
        outside.write_text("existing", encoding="utf-8")

        with pytest.raises(ValueError):
            fm.delete_file("p1", "../../outside.txt")

        assert outside.exists()

    def test_attach_file_rejects_traversal_output_name(self, tmp_path: Path) -> None:
        fm = _make_fm(tmp_path)
        source = tmp_path / "source.pdf"
        source.write_bytes(b"%PDF")

        with pytest.raises(ValueError):
            fm.attach_file("p1", source, "../../outside.pdf")

        assert not (tmp_path / "data" / "papers" / "outside.pdf").exists()


def test_list_files_does_not_write_files_meta(tmp_path: Path) -> None:
    fm = _make_fm(tmp_path)
    files_dir = tmp_path / "data" / "papers" / "p1" / "files"
    files_dir.mkdir(parents=True)
    (files_dir / "a.pdf").write_bytes(b"%PDF")

    fm.list_files("p1")

    assert not (tmp_path / "data" / "papers" / "p1" / "files.json").exists()


def test_concurrent_saves_keep_both_entries(
    tmp_path: Path, monkeypatch
) -> None:
    fm = _make_fm(tmp_path)
    original_load = fm.load_files_meta
    barrier = threading.Barrier(2)
    active = 0
    max_active = 0

    def slow_load(key: str):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        try:
            time.sleep(0.1)
            return original_load(key)
        finally:
            active -= 1

    monkeypatch.setattr(fm, "load_files_meta", slow_load)
    errors: list[BaseException] = []

    def worker(name: str) -> None:
        try:
            barrier.wait()
            fm.save_file("p1", name, b"%PDF-" + name.encode())
        except BaseException as exc:
            errors.append(exc)

    first = threading.Thread(target=worker, args=("a.pdf",))
    second = threading.Thread(target=worker, args=("b.pdf",))
    first.start()
    second.start()
    first.join()
    second.join()

    assert errors == []
    names = {entry["name"] for entry in fm.list_files("p1")}
    assert {"a.pdf", "b.pdf"} <= names
    assert max_active == 1


def test_save_file_warns_when_files_json_write_fails(
    tmp_path: Path, monkeypatch, caplog
) -> None:
    """A failed ``files.json`` write is logged instead of silently dropped.

    The metadata holds display names, sort order and the MD5 dedupe entries, so
    losing it without a trace leaves the attachment on disk half registered
    (data protection rule 3: never ignore a metadata write result).
    """
    fm = _make_fm(tmp_path)
    monkeypatch.setattr(
        "paper_vault.file_manager.write_json", lambda *args, **kwargs: False
    )

    with caplog.at_level(logging.WARNING, logger="paper_vault.file_manager"):
        result = fm.save_file("p1", "a.pdf", b"%PDF-1.4 content")

    assert result["name"] == "a.pdf"
    assert "files.json" in caplog.text
    assert "p1" in caplog.text
