"""Tests for the TrashManager class.

Verifies trash/restore/delete operations independently of
PaperRepository.
"""

from __future__ import annotations

import errno
import json
import os
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from paper_vault.bibtex import parse_entries
from paper_vault.paths import InvalidPathError
from paper_vault.trash_manager import TrashManager


def _make_tm(tmp_path: Path) -> TrashManager:
    """Create a TrashManager backed by a mocked PaperRepository."""
    root = tmp_path / "data"
    root.mkdir(parents=True, exist_ok=True)
    papers_dir = root / "papers"
    trash_dir = root / "trash"
    papers_dir.mkdir()
    trash_dir.mkdir()

    def _key_dir(key: str) -> Path:
        return papers_dir / key

    repo = MagicMock()
    repo.root = root
    repo.papers_dir = papers_dir
    repo.trash_dir = trash_dir
    repo.key_dir = MagicMock(side_effect=_key_dir)
    repo.db_index = MagicMock()
    repo.get_paper_labels = MagicMock(return_value=[])
    repo.labels = MagicMock()
    repo.exists = MagicMock(return_value=False)
    repo.add_paper_label = MagicMock(return_value=True)

    return TrashManager(repo)


def _create_paper_on_disk(repo, key: str, title: str = "Title") -> None:
    """Write a minimal meta.bib for a paper key so PaperRecord can load."""
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True, exist_ok=True)
    bib = key_dir / "meta.bib"
    bib.write_text(
        f"@article{{{key},\n  title = {{{title}}},\n  author = {{Author}},\n  year = {{2024}}\n}}\n"
    )


class TestTrashPaper:
    """Move paper to trash."""

    def test_trash_moves_directory(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        assert (tm._repo.key_dir("abc")).exists()

        result = tm.trash_paper("abc")
        assert result == "abc"
        assert not (tm._repo.key_dir("abc")).exists()
        assert (tm._repo.trash_dir / "abc").exists()

    def test_trash_nonexistent_returns_none(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        assert tm.trash_paper("nobody") is None

    def test_trash_sets_deleted_at(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        meta_file = tm._repo.trash_dir / "abc" / "meta.json"
        assert meta_file.exists()
        import json

        meta = json.loads(meta_file.read_text())
        assert "deleted_at" in meta

    def test_trash_twice_creates_suffix(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        _create_paper_on_disk(tm._repo, "abc")
        result2 = tm.trash_paper("abc")
        assert result2 != "abc"  # should have letter suffix
        assert result2.startswith("abc")

    def test_trash_deletes_from_index(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        tm._repo.db_index.delete.assert_called_once_with("abc")


class TestRestorePaper:
    """Restore paper from trash."""

    def test_restore_moves_back(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        result = tm.restore_paper("abc")
        assert result == "abc"
        assert (tm._repo.key_dir("abc")).exists()
        assert not (tm._repo.trash_dir / "abc").exists()

    def test_restore_nonexistent_returns_none(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        assert tm.restore_paper("nobody") is None

    def test_restore_with_conflict_adds_suffix(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        # New paper with same key
        _create_paper_on_disk(tm._repo, "abc", "New Title")
        result = tm.restore_paper("abc")
        assert result is not None
        assert result != "abc"
        assert result.startswith("abc")

    def test_restore_updates_index(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        tm.restore_paper("abc")
        tm._repo.db_index.upsert.assert_called_once()


class TestListTrashed:
    """List and load trashed papers."""

    def test_list_empty(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        assert tm.list_trashed_keys() == []

    def test_list_after_trash(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        _create_paper_on_disk(tm._repo, "xyz")
        tm.trash_paper("abc")
        assert tm.list_trashed_keys() == ["abc"]

    def test_iter_trashed_records(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        records = tm.iter_trashed_records()
        assert len(records) == 1
        assert records[0].key == "abc"


def test_trash_ignores_directory_without_meta_bib(tmp_path: Path) -> None:
    """A leftover directory is not a paper and must not enter the trash."""
    tm = _make_tm(tmp_path)
    leftover = tm._repo.papers_dir / "leftover"
    leftover.mkdir()

    assert tm.trash_paper("leftover") is None
    assert leftover.exists()
    assert tm.list_trashed_keys() == []


class TestPermanentDelete:
    """Permanently delete trashed papers."""

    def test_delete_trashed(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        assert tm.delete_paper_permanently("abc")
        assert not (tm._repo.trash_dir / "abc").exists()

    def test_delete_nonexistent(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        assert not tm.delete_paper_permanently("nobody")

    def test_manifest_write_failure_aborts_delete(
        self, tmp_path: Path, monkeypatch
    ) -> None:
        """A snapshot without a manifest is not protection; keep the paper."""
        import paper_vault.trash_manager as trash_module

        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        tm._repo.db_index.reset_mock()
        monkeypatch.setattr(trash_module, "write_json", lambda *args, **kwargs: False)

        with pytest.raises(OSError):
            tm.delete_paper_permanently("abc")

        assert (tm._repo.trash_dir / "abc").exists()
        tm._repo.db_index.delete.assert_not_called()

    def test_empty_trash(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "a")
        _create_paper_on_disk(tm._repo, "b")
        tm.trash_paper("a")
        tm.trash_paper("b")
        result = tm.empty_trash()
        assert result.deleted == 2
        assert result.failed == []
        assert result.ok
        assert tm.list_trashed_keys() == []

    def test_delete_trashed_cleans_index(self, tmp_path: Path) -> None:
        """Permanent delete must remove the paper from the search index."""
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        tm._repo.db_index.reset_mock()
        tm.delete_paper_permanently("abc")
        tm._repo.db_index.delete.assert_called_once_with("abc")

    def test_delete_trashed_keeps_index_for_reused_live_key(
        self, tmp_path: Path
    ) -> None:
        """A trashed key can be reused by a live paper; its index row must stay."""
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        _create_paper_on_disk(tm._repo, "abc", "Live Paper")
        tm._repo.db_index.reset_mock()
        tm._repo.exists.side_effect = (
            lambda k: (tm._repo.key_dir(k) / "meta.bib").exists()
        )

        assert tm.delete_paper_permanently("abc")

        tm._repo.db_index.delete.assert_not_called()
        tm._repo.labels.remove_paper_key.assert_not_called()

    def test_empty_trash_cleans_index(self, tmp_path: Path) -> None:
        """Empty trash must remove ALL papers from the search index."""
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "a")
        _create_paper_on_disk(tm._repo, "b")
        _create_paper_on_disk(tm._repo, "c")
        tm.trash_paper("a")
        tm.trash_paper("b")
        tm.trash_paper("c")
        tm._repo.db_index.reset_mock()
        tm.empty_trash()
        assert tm._repo.db_index.delete.call_count == 3
        tm._repo.db_index.delete.assert_any_call("a")
        tm._repo.db_index.delete.assert_any_call("b")
        tm._repo.db_index.delete.assert_any_call("c")


def _tmp_files(directory: Path) -> list[Path]:
    """Return leftover atomic-write temp files in *directory*."""
    return [p for p in directory.iterdir() if p.name.endswith(".tmp")]


def test_trash_paper_leaves_no_temp_files(tmp_path: Path) -> None:
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")
    tm.trash_paper("abc")
    assert _tmp_files(tm._repo.trash_dir / "abc") == []


def test_restore_bib_rewrite_leaves_no_temp_files(tmp_path: Path) -> None:
    """Restoring under a new key rewrites meta.bib atomically, leaving no temp."""
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")
    tm.trash_paper("abc")
    _create_paper_on_disk(tm._repo, "abc", "New Title")  # forces a suffix on restore

    result = tm.restore_paper("abc")

    assert result is not None
    assert result != "abc"
    assert _tmp_files(tm._repo.key_dir(result)) == []


class TestPathSafety:
    """Trash keys from URLs must never escape the trash directory."""

    def test_trash_key_dir_rejects_traversal(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)

        with pytest.raises(ValueError):
            tm.trash_key_dir("..")

    def test_delete_permanently_rejects_traversal_key(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        keeper = tmp_path / "data" / "papers" / "keep"
        keeper.mkdir(parents=True)
        (keeper / "meta.bib").write_text("@article{keep,\n  title = {K},\n}\n", encoding="utf-8")

        with pytest.raises(ValueError):
            tm.delete_paper_permanently("..")

        assert keeper.exists()
        assert (tmp_path / "data" / "trash").exists()


def test_restore_rewrites_nonstandard_bib_key(tmp_path: Path) -> None:
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")
    tm.trash_paper("abc")
    trash_bib = tm._repo.trash_dir / "abc" / "meta.bib"
    raw = trash_bib.read_text(encoding="utf-8").replace("@article{abc,", "@article{abc ,", 1)
    trash_bib.write_text(raw, encoding="utf-8")

    _create_paper_on_disk(tm._repo, "abc", "New Title")
    restored = tm.restore_paper("abc")

    assert restored is not None
    assert restored != "abc"
    entries = parse_entries((tmp_path / "data" / "papers" / restored / "meta.bib").read_text())
    assert entries[0].key == restored


def test_trash_paper_retries_when_the_name_is_taken_at_rename_time(
    tmp_path: Path, monkeypatch
) -> None:
    """The name is reserved by the move itself, so a lost race retries."""
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")

    attempts: list[str] = []
    real_rename = os.rename

    def racing_rename(src, dst):
        attempts.append(Path(dst).name)
        if len(attempts) == 1:
            raise FileExistsError(errno.EEXIST, "simulated race", str(dst))
        return real_rename(src, dst)

    monkeypatch.setattr("paper_vault.trash_manager.os.rename", racing_rename)

    assert tm.trash_paper("abc") == "abc_1"
    assert attempts == ["abc", "abc_1"]
    assert (tm._repo.trash_dir / "abc_1" / "meta.bib").exists()


def test_trash_paper_falls_back_across_devices(tmp_path: Path, monkeypatch) -> None:
    """A cross-device rename falls back to copy+delete instead of failing."""
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")

    attempts: list[str] = []
    real_rename = os.rename

    def first_call_cross_device(src, dst):
        attempts.append(str(dst))
        if len(attempts) == 1:
            raise OSError(errno.EXDEV, "cross-device link", str(dst))
        return real_rename(src, dst)

    monkeypatch.setattr(
        "paper_vault.trash_manager.os.rename", first_call_cross_device
    )

    assert tm.trash_paper("abc") == "abc"
    assert len(attempts) == 2  # the EXDEV path delegated to shutil.move
    assert (tm._repo.trash_dir / "abc" / "meta.bib").exists()
    assert not tm._repo.key_dir("abc").exists()


def test_restore_aborts_when_the_bib_key_cannot_be_rewritten(
    tmp_path: Path, monkeypatch
) -> None:
    """The bib key is the paper's identity: never move it out of sync."""
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")
    tm.trash_paper("abc")
    trash_bib = tm._repo.trash_dir / "abc" / "meta.bib"
    raw = trash_bib.read_text(encoding="utf-8").replace(
        "@article{abc,", "@article{abc ,", 1
    )
    trash_bib.write_text(raw, encoding="utf-8")

    # Occupy ``abc`` in the library so restoring must rename to ``abc_1``.
    _create_paper_on_disk(tm._repo, "abc", "New Title")
    tm._repo.db_index.reset_mock()
    monkeypatch.setattr(
        "paper_vault.trash_manager.atomic_write_text", lambda *a, **k: False
    )

    assert tm.restore_paper("abc") is None

    assert (tm._repo.trash_dir / "abc" / "meta.bib").exists()
    assert not (tmp_path / "data" / "papers" / "abc_1").exists()
    tm._repo.db_index.upsert.assert_not_called()


def test_empty_trash_continues_after_one_failure(
    tmp_path: Path, monkeypatch
) -> None:
    tm = _make_tm(tmp_path)
    for key in ("a", "b"):
        (tm._repo.trash_dir / key).mkdir()

    original = tm.delete_paper_permanently

    def flaky(key: str) -> bool:
        if key == "a":
            raise OSError("simulated failure")
        return original(key)

    monkeypatch.setattr(tm, "delete_paper_permanently", flaky)

    result = tm.empty_trash()
    assert result.deleted == 1
    assert result.failed == ["a"]
    assert not result.ok
    assert (tm._repo.trash_dir / "a").exists()
    assert not (tm._repo.trash_dir / "b").exists()


def test_load_trashed_key_is_directory_name(tmp_path: Path) -> None:
    """Trashed records expose the trash directory name as their key."""
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")
    tm.trash_paper("abc")
    (tm._repo.trash_dir / "abc").rename(tm._repo.trash_dir / "abca")

    rec = tm.load_trashed("abca")
    assert rec is not None
    assert rec.key == "abca"
    assert rec.directory.name == "abca"


def test_restore_by_bib_key_when_trash_dir_renamed(tmp_path: Path) -> None:
    """Restoring by the bib key still finds a renamed trash directory.

    The trash directory name is authoritative: the record is restored under
    it and its bib entry key is rewritten to match.
    """
    tm = _make_tm(tmp_path)
    _create_paper_on_disk(tm._repo, "abc")
    tm.trash_paper("abc")
    (tm._repo.trash_dir / "abc").rename(tm._repo.trash_dir / "abca")

    restored = tm.restore_paper("abc")
    assert restored == "abca"
    restored_bib = tmp_path / "data" / "papers" / "abca" / "meta.bib"
    assert restored_bib.exists()
    assert parse_entries(restored_bib.read_text(encoding="utf-8"))[0].key == "abca"


class TestDeleteSnapshot:
    """Permanent deletion keeps a small pre-delete snapshot."""

    def _trashed_paper_with_metadata(self, tmp_path: Path):
        tm = _make_tm(tmp_path)
        _create_paper_on_disk(tm._repo, "abc")
        tm.trash_paper("abc")
        trash = tm._repo.trash_dir / "abc"
        (trash / "meta.json").write_text('{"star": "red"}', encoding="utf-8")
        (trash / "notes.md").write_text("# notes", encoding="utf-8")
        (trash / "files").mkdir()
        (trash / "files" / "paper.pdf").write_bytes(b"%PDF-1.4 test")
        return tm, trash

    def test_delete_snapshots_metadata(self, tmp_path: Path) -> None:
        tm, trash = self._trashed_paper_with_metadata(tmp_path)

        assert tm.delete_paper_permanently("abc") is True
        assert not trash.exists()

        snapshots = list((tm._repo.trash_dir / ".snapshots").iterdir())
        assert len(snapshots) == 1
        snap = snapshots[0]
        assert snap.name.endswith("-abc")
        assert (snap / "meta.bib").exists()
        assert (snap / "meta.json").read_text(encoding="utf-8") == '{"star": "red"}'
        assert (snap / "notes.md").read_text(encoding="utf-8") == "# notes"

        manifest = json.loads((snap / "manifest.json").read_text(encoding="utf-8"))
        assert manifest["key"] == "abc"
        assert manifest["deleted_at"]
        assert manifest["attachments"] == [{"name": "paper.pdf", "size": 13}]

    def test_empty_trash_snapshots_each_entry(self, tmp_path: Path) -> None:
        tm = _make_tm(tmp_path)
        for key in ("a", "b"):
            _create_paper_on_disk(tm._repo, key)
            tm.trash_paper(key)

        assert tm.empty_trash().deleted == 2

        snapshots = list((tm._repo.trash_dir / ".snapshots").iterdir())
        assert {p.name.rsplit("-", 1)[1] for p in snapshots} == {"a", "b"}

    def test_snapshot_failure_keeps_entry(self, tmp_path: Path, monkeypatch) -> None:
        tm, trash = self._trashed_paper_with_metadata(tmp_path)

        def failing(src: Path, key: str) -> Path:
            raise OSError("disk full")

        monkeypatch.setattr(tm, "_snapshot_before_delete", failing)

        with pytest.raises(OSError):
            tm.delete_paper_permanently("abc")
        assert trash.exists()

    def test_snapshot_retention_is_bounded(self, tmp_path: Path, monkeypatch) -> None:
        tm = _make_tm(tmp_path)
        monkeypatch.setattr("paper_vault.trash_manager._MAX_SNAPSHOTS", 2)

        for key in ("a", "b", "c"):
            _create_paper_on_disk(tm._repo, key)
            tm.trash_paper(key)
            tm.delete_paper_permanently(key)

        snapshots = sorted(p.name for p in (tm._repo.trash_dir / ".snapshots").iterdir())
        assert len(snapshots) == 2
        assert snapshots[0].endswith("-b")
        assert snapshots[1].endswith("-c")

    def test_snapshot_root_is_not_a_trash_entry(self, tmp_path: Path) -> None:
        """The internal snapshot root can neither be listed nor deleted."""
        tm = _make_tm(tmp_path)
        (tm._repo.trash_dir / ".snapshots").mkdir()

        assert tm.list_trashed_keys() == []
        with pytest.raises(InvalidPathError):
            tm.delete_paper_permanently(".snapshots")
        assert (tm._repo.trash_dir / ".snapshots").exists()
