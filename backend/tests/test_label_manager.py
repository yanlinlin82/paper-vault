"""Tests for the LabelManager class.

Verifies that label CRUD, paper-label association, and data
normalisation work correctly independently of PaperRepository.
"""

from __future__ import annotations

import fcntl
import json
from pathlib import Path
from typing import NamedTuple

import pytest

from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.label_manager import LabelManager, LabelsDataError
from paper_vault.repository import PaperRepository


def _make_repo(tmp_path: Path, name: str = "data") -> LabelManager:
    """Create a minimal mock-like LabelManager backed by real files.

    We bypass PaperRepository and test LabelManager alone by creating
    a minimal object with the attributes LabelManager accesses.
    """
    from unittest.mock import MagicMock

    root = tmp_path / name
    root.mkdir(parents=True, exist_ok=True)

    repo = MagicMock()
    repo.root = root
    repo.db_index = MagicMock()
    repo.trashed_library_keys = MagicMock(return_value=set())
    return LabelManager(repo)


class TestCrossProcessLock:
    """Mutations take an advisory flock on labels.json.lock."""

    def test_lock_is_exclusive_across_descriptors(self, tmp_path: Path) -> None:
        lm = _make_repo(tmp_path)
        lock_path = tmp_path / "data" / "labels.json.lock"

        with lm._file_lock():
            with lock_path.open("a+") as other:
                with pytest.raises(BlockingIOError):
                    fcntl.flock(other.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(other.fileno(), fcntl.LOCK_UN)

        # After release the lock is available again.
        with lock_path.open("a+") as other:
            fcntl.flock(other.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(other.fileno(), fcntl.LOCK_UN)

    def test_mutation_creates_and_uses_the_lock_file(self, tmp_path: Path) -> None:
        lm = _make_repo(tmp_path)

        assert lm.create_label("methods") is True

        lock_path = tmp_path / "data" / "labels.json.lock"
        assert lock_path.exists()
        # No lock is held after the call returns.
        with lock_path.open("a+") as other:
            fcntl.flock(other.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(other.fileno(), fcntl.LOCK_UN)


def _make_real_repo(tmp_path: Path) -> PaperRepository:
    """Create a real PaperRepository over tmp_path with an initialised layout."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    return repo


def _save_paper(repo: PaperRepository, key: str, title: str = "Paper") -> None:
    fields = {"title": title, "author": "Smith", "year": "2024"}
    repo.save_entry(
        BibEntry(
            entry_type="article",
            key=key,
            fields=fields,
            raw=build_entry_text("article", key, fields),
        )
    )


class _Op(NamedTuple):
    """A single batch-label operation (same shape as the API request)."""

    key: str
    label: str
    action: str


class TestLabelCrud:
    """Create, list, rename, delete labels."""

    def test_empty_list(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert mgr.list_labels() == []

    def test_list_labels_is_read_only(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        labels_file = mgr._repo.root / "labels.json"
        labels_file.write_text(
            json.dumps(
                {"labels": [" foo "], "paper_labels": {"k": [" foo "]}}
            ),
            encoding="utf-8",
        )
        before = labels_file.read_text(encoding="utf-8")

        infos = mgr.list_labels(repo=mgr._repo)

        assert [info.name for info in infos] == ["foo"]
        assert labels_file.read_text(encoding="utf-8") == before
        mgr._repo.db_index.rebuild.assert_not_called()

    def test_create_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert mgr.create_label("deep-learning")
        labels = mgr.list_labels()
        assert len(labels) == 1
        assert labels[0].name == "deep-learning"
        assert labels[0].count == 0

    def test_create_duplicate_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert mgr.create_label("nlp")
        assert not mgr.create_label("nlp")  # exact match
        assert not mgr.create_label("NLP")  # case-insensitive

    def test_create_invalid_name(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert not mgr.create_label("")  # empty
        assert not mgr.create_label("   ")  # whitespace
        assert not mgr.create_label("starred")  # reserved

    def test_create_multiple_labels(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("c")
        mgr.create_label("a")
        mgr.create_label("b")
        names = [li.name for li in mgr.list_labels()]
        assert names == ["a", "b", "c"]  # sorted case-insensitive

    def test_rename_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("old-name")
        assert mgr.rename_label("old-name", "new-name")
        names = [li.name for li in mgr.list_labels()]
        assert "old-name" not in names
        assert "new-name" in names

    def test_rename_nonexistent_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert not mgr.rename_label("nonexistent", "new")

    def test_rename_to_existing_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("existing")
        mgr.create_label("other")
        assert not mgr.rename_label("other", "existing")

    def test_delete_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("to-delete")
        assert mgr.delete_label("to-delete")
        assert mgr.list_labels() == []

    def test_delete_label_removes_paper_associations(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("old")
        mgr.create_label("old/sub")
        mgr.add_paper_label("p1", "old")
        mgr.add_paper_label("p1", "old/sub")
        mgr.add_paper_label("p2", "old")
        # p3 has a different label that should survive
        mgr.create_label("other")
        mgr.add_paper_label("p3", "other")

        assert mgr.delete_label("old")

        # Paper associations for deleted labels are gone
        assert mgr.get_paper_labels("p1") == []
        assert mgr.get_paper_labels("p2") == []
        # Unrelated labels survive
        assert mgr.get_paper_labels("p3") == ["other"]
        # Deleted labels no longer searchable
        assert mgr.search_matching_keys("old") == set()
        assert mgr.search_matching_keys("old/sub") == set()

    def test_delete_sub_labels_from_papers(self, tmp_path: Path) -> None:
        """Deleting a parent label also removes its sub-labels from papers."""
        mgr = _make_repo(tmp_path)
        mgr.create_label("parent")
        mgr.create_label("parent/sub-a")
        mgr.create_label("parent/sub-b")
        mgr.create_label("other")
        mgr.add_paper_label("p1", "parent/sub-a")
        mgr.add_paper_label("p1", "other")
        mgr.add_paper_label("p2", "parent/sub-b")

        assert mgr.delete_label("parent")

        # Sub-labels removed from papers
        assert mgr.get_paper_labels("p1") == ["other"]
        assert mgr.get_paper_labels("p2") == []

    def test_delete_nonexistent_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert not mgr.delete_label("nonexistent")

    def test_label_persistence_across_instances(self, tmp_path: Path) -> None:
        """Labels are saved to disk and survive LabelManager re-creation."""
        mgr1 = _make_repo(tmp_path)
        mgr1.create_label("persistent")
        mgr1.create_label("labels")

        mgr2 = _make_repo(tmp_path)
        names = [li.name for li in mgr2.list_labels()]
        assert "persistent" in names
        assert "labels" in names


class TestPaperLabelAssociation:
    """Add/remove/get labels on paper keys."""

    def test_add_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("review")
        assert mgr.add_paper_label("paper1", "review")
        assert mgr.get_paper_labels("paper1") == ["review"]

    def test_add_nonexistent_label_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert not mgr.add_paper_label("paper1", "nonexistent")

    def test_add_duplicate_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        mgr.add_paper_label("paper1", "tag")
        assert not mgr.add_paper_label("paper1", "tag")

    def test_remove_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        mgr.add_paper_label("paper1", "tag")
        assert mgr.remove_paper_label("paper1", "tag")
        assert mgr.get_paper_labels("paper1") == []

    def test_remove_nonexistent_label_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        assert not mgr.remove_paper_label("paper1", "tag")  # not applied

    def test_remove_unapplied_label_fails(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        mgr.create_label("b")
        mgr.add_paper_label("paper1", "a")
        assert not mgr.remove_paper_label("paper1", "b")  # not applied to this paper

    def test_multiple_labels_on_paper(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        mgr.create_label("b")
        mgr.create_label("c")
        mgr.add_paper_label("paper1", "a")
        mgr.add_paper_label("paper1", "b")
        assert sorted(mgr.get_paper_labels("paper1")) == ["a", "b"]

    def test_labels_across_multiple_papers(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("shared")
        mgr.add_paper_label("p1", "shared")
        mgr.add_paper_label("p2", "shared")
        mgr.add_paper_label("p3", "shared")
        counts = {li.name: li.count for li in mgr.list_labels()}
        assert counts["shared"] == 3


class TestLabelCounts:
    """Label counts reflect paper assignments."""

    def test_count_after_add_and_remove(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        mgr.add_paper_label("p1", "tag")
        mgr.add_paper_label("p2", "tag")
        counts = {li.name: li.count for li in mgr.list_labels()}
        assert counts["tag"] == 2

        mgr.remove_paper_label("p1", "tag")
        counts = {li.name: li.count for li in mgr.list_labels()}
        assert counts["tag"] == 1

    def test_count_after_label_rename(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("old")
        mgr.add_paper_label("p1", "old")
        mgr.rename_label("old", "new")
        counts = {li.name: li.count for li in mgr.list_labels()}
        assert "old" not in counts
        assert counts["new"] == 1

    def test_count_after_label_delete(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("todelete")
        mgr.add_paper_label("p1", "todelete")
        mgr.add_paper_label("p2", "todelete")
        mgr.delete_label("todelete")
        counts = {li.name: li.count for li in mgr.list_labels()}
        assert "todelete" not in counts


class TestNormalisation:
    """Whitespace stripping and deduplication."""

    def test_normalise_label_names_with_whitespace(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {"labels": [" deep learning ", "nlp "], "paper_labels": {}}
        assert mgr.normalise_labels(data)
        assert data["labels"] == ["deep learning", "nlp"]

    def test_normalise_noop_when_already_clean(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {"labels": ["a", "b"], "paper_labels": {}}
        assert not mgr.normalise_labels(data)

    def test_normalise_deduplicates_labels(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {"labels": ["a", "a", "b"], "paper_labels": {}}
        assert mgr.normalise_labels(data)
        assert data["labels"] == ["a", "b"]

    def test_normalise_removes_starred(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {"labels": ["starred", "valid"], "paper_labels": {}}
        assert mgr.normalise_labels(data)
        assert "starred" not in data["labels"]

    def test_normalise_strips_empty_segments(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {"labels": ["a / b / c"], "paper_labels": {}}
        assert mgr.normalise_labels(data)
        assert data["labels"] == ["a/b/c"]

    def test_normalise_paper_labels_dedup(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {
            "labels": ["a"],
            "paper_labels": {"p1": ["a", "a", "b"]},
        }
        assert mgr.normalise_labels(data)
        assert data["paper_labels"]["p1"] == ["a", "b"]

    def test_normalise_removes_empty_paper_labels(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        data = {
            "labels": ["a"],
            "paper_labels": {"p1": []},
        }
        assert mgr.normalise_labels(data)
        assert "p1" not in data["paper_labels"]


class TestSearchMatchingKeys:
    """Search for paper keys by label."""

    def test_search_matching_keys(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        mgr.add_paper_label("p1", "tag")
        mgr.add_paper_label("p2", "tag")
        assert mgr.search_matching_keys("tag") == {"p1", "p2"}

    def test_search_no_match(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        mgr.add_paper_label("p1", "tag")
        assert mgr.search_matching_keys("nonexistent") == set()

    def test_search_after_remove(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("tag")
        mgr.add_paper_label("p1", "tag")
        mgr.remove_paper_label("p1", "tag")
        assert mgr.search_matching_keys("tag") == set()


class TestMatchingKeys:
    """Resolve a label filter spec to the paper keys it keeps."""

    def _manager(self, tmp_path: Path) -> LabelManager:
        mgr = _make_repo(tmp_path)
        for name in ("ai", "ai/nlp", "aib", "topic"):
            mgr.create_label(name)
        mgr.add_paper_label("p_parent", "ai")
        mgr.add_paper_label("p_child", "ai/nlp")
        mgr.add_paper_label("p_lookalike", "aib")
        mgr.add_paper_label("p_both", "ai")
        mgr.add_paper_label("p_both", "topic")
        return mgr

    def test_exact_label_matches_only_itself(self, tmp_path: Path) -> None:
        mgr = self._manager(tmp_path)
        assert mgr.matching_keys("ai") == {"p_parent", "p_both"}
        assert mgr.matching_keys("aib") == {"p_lookalike"}

    def test_include_sub_matches_descendants(self, tmp_path: Path) -> None:
        mgr = self._manager(tmp_path)
        assert mgr.matching_keys("ai", include_sub=True) == {
            "p_parent",
            "p_child",
            "p_both",
        }

    def test_multiple_labels_are_combined_with_and(self, tmp_path: Path) -> None:
        mgr = self._manager(tmp_path)
        assert mgr.matching_keys("ai, topic") == {"p_both"}
        assert mgr.matching_keys("ai,unknown") == set()

    def test_empty_spec_matches_nothing(self, tmp_path: Path) -> None:
        mgr = self._manager(tmp_path)
        assert mgr.matching_keys("") == set()
        assert mgr.matching_keys(" , ") == set()

    def test_whitespace_around_a_label_is_ignored(self, tmp_path: Path) -> None:
        mgr = self._manager(tmp_path)
        assert mgr.matching_keys(" ai ") == {"p_parent", "p_both"}


class TestUpdateLabelColor:
    """Label color persistence."""

    def test_set_color(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("test")
        assert mgr.update_label_color("test", "#ff0000")
        labels = mgr.list_labels()
        assert labels[0].color == "#ff0000"

    def test_clear_color(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("test")
        mgr.update_label_color("test", "#ff0000")
        mgr.update_label_color("test", None)
        labels = mgr.list_labels()
        assert labels[0].color is None

    def test_color_nonexistent_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert not mgr.update_label_color("nonexistent", "#ff0000")


class TestUpdateLabelTextColor:
    """Row-text colour persistence, kept separate from the badge colour."""

    def test_set_and_list(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("paid")
        assert mgr.update_label_text_color("paid", "red")
        label = mgr.list_labels()[0]
        assert label.text_color == "red"
        assert label.color is None, "badge colour must not be touched"

    def test_badge_and_text_colours_are_independent(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("paid")
        mgr.update_label_color("paid", "blue")
        mgr.update_label_text_color("paid", "red")
        label = mgr.list_labels()[0]
        assert (label.color, label.text_color) == ("blue", "red")

    def test_clear(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("paid")
        mgr.update_label_text_color("paid", "red")
        mgr.update_label_text_color("paid", None)
        assert mgr.list_labels()[0].text_color is None
        data = json.loads(mgr._labels_file().read_text(encoding="utf-8"))
        assert "label_text_colors" not in data, "empty map must not linger"

    def test_nonexistent_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        assert not mgr.update_label_text_color("nonexistent", "red")

    def test_rename_follows_the_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("paid")
        mgr.update_label_text_color("paid", "red")
        assert mgr.rename_label("paid", "purchased")
        by_name = {lb.name: lb for lb in mgr.list_labels()}
        assert by_name["purchased"].text_color == "red"
        assert "paid" not in by_name

    def test_rename_does_not_invent_a_colour(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("paid")
        assert mgr.rename_label("paid", "purchased")
        assert mgr.list_labels()[0].text_color is None

    def test_delete_drops_the_colour(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("paid")
        mgr.update_label_text_color("paid", "red")
        assert mgr.delete_label("paid")
        mgr.create_label("paid")
        assert mgr.list_labels()[0].text_color is None


class TestConcurrentSafety:
    """Concurrent write safety for labels.json."""

    def test_concurrent_add_paper_label_no_data_loss(self, tmp_path: Path) -> None:
        """
        Many concurrent add_paper_label calls must not lose label data.

        Without a write lock, interleaved read-modify-write cycles can
        overwrite each other's changes.  With 20 concurrent add operations
        across multiple threads, the lock must ensure every addition is
        persisted.
        """
        import concurrent.futures
        import json

        mgr = _make_repo(tmp_path)
        label_names = [f"label{i}" for i in range(20)]
        for ln in label_names:
            mgr.create_label(ln)

        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            futs = [pool.submit(mgr.add_paper_label, "p1", ln) for ln in label_names]
            concurrent.futures.wait(futs)
            for ln, f in zip(label_names, futs, strict=True):
                assert f.result() is True, f"add_paper_label('p1', '{ln}') returned False"

        # All 20 labels must be present
        labels_on_paper = mgr.get_paper_labels("p1")
        assert len(labels_on_paper) == len(label_names), (
            f"Expected {len(label_names)} labels, got {len(labels_on_paper)}: {labels_on_paper}"
        )
        for ln in label_names:
            assert ln in labels_on_paper, (
                f"Label '{ln}' lost in concurrent add (got {labels_on_paper})"
            )

        # JSON file must remain valid
        raw = mgr._labels_file().read_text(encoding="utf-8")
        data = json.loads(raw)
        assert "paper_labels" in data
        assert len(data["paper_labels"].get("p1", [])) == len(label_names)

    def test_concurrent_remove_paper_label_no_data_loss(self, tmp_path: Path) -> None:
        """
        Concurrent remove_paper_label calls must not leave stale data.

        Same race condition as the add test, but for removal: concurrent
        readers could both see the label and both try to remove it, with
        one write overwriting the other.
        """
        import concurrent.futures
        import json

        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        mgr.create_label("b")

        # Assign both labels to three papers
        for key in ("p1", "p2", "p3"):
            mgr.add_paper_label(key, "a")
            mgr.add_paper_label(key, "b")

        # Concurrently remove "a" from all three papers
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            futs = [pool.submit(mgr.remove_paper_label, key, "a") for key in ("p1", "p2", "p3")]
            concurrent.futures.wait(futs)
            for key, f in zip(("p1", "p2", "p3"), futs, strict=True):
                assert f.result() is True, f"remove_paper_label('{key}', 'a') returned False"

        # "a" must be gone from all papers; "b" must survive
        for key in ("p1", "p2", "p3"):
            labels = mgr.get_paper_labels(key)
            assert "a" not in labels, f"Label 'a' still present on {key} after concurrent remove"
            assert "b" in labels, f"Label 'b' was incorrectly removed from {key}"

        # JSON file must remain valid
        raw = mgr._labels_file().read_text(encoding="utf-8")
        data = json.loads(raw)
        assert "paper_labels" in data

    def test_concurrent_add_and_remove_no_data_loss(self, tmp_path: Path) -> None:
        """
        Concurrent add and remove on the same paper must not lose labels.

        This is the exact scenario triggered by the frontend BatchLabelDialog:
        multiple papers being modified simultaneously, with some labels being
        added and others removed.
        """
        import concurrent.futures
        import json

        mgr = _make_repo(tmp_path)
        mgr.create_label("keep")
        mgr.create_label("remove-me")
        mgr.create_label("add-me")

        # Pre-assign "keep" and "remove-me" to paper p1
        mgr.add_paper_label("p1", "keep")
        mgr.add_paper_label("p1", "remove-me")

        def add():
            return mgr.add_paper_label("p1", "add-me")

        def remove():
            return mgr.remove_paper_label("p1", "remove-me")

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            add_fut = pool.submit(add)
            remove_fut = pool.submit(remove)
            concurrent.futures.wait([add_fut, remove_fut])
            assert add_fut.result() is True
            assert remove_fut.result() is True

        # Final state: only "keep" and "add-me" remain
        labels = mgr.get_paper_labels("p1")
        assert "keep" in labels, f"Label 'keep' lost (got {labels})"
        assert "add-me" in labels, f"Label 'add-me' lost (got {labels})"
        assert "remove-me" not in labels, f"Label 'remove-me' still present (got {labels})"

        # JSON file must remain valid
        raw = mgr._labels_file().read_text(encoding="utf-8")
        data = json.loads(raw)
        assert "paper_labels" in data


class TestRenameLabelIndexSync:
    """rename_label must keep the SQLite index in sync with labels.json."""

    def test_rename_label_updates_index(self, tmp_path: Path) -> None:
        repo = _make_real_repo(tmp_path)
        _save_paper(repo, "smith2024")
        repo.create_label("old-name")
        repo.add_paper_label("smith2024", "old-name")
        repo.db_index.rebuild(repo)

        _, old_total = repo.db_index.search(label="old-name")
        assert old_total == 1

        assert repo.rename_label("old-name", "new-name")

        _, new_total = repo.db_index.search(label="new-name")
        assert new_total == 1

        _, old_total = repo.db_index.search(label="old-name")
        assert old_total == 0

    def test_rename_label_syncs_every_affected_paper(self, tmp_path: Path) -> None:
        repo = _make_real_repo(tmp_path)
        _save_paper(repo, "k1", "One")
        _save_paper(repo, "k2", "Two")
        repo.create_label("old")
        repo.add_paper_label("k1", "old")
        repo.add_paper_label("k2", "old")
        repo.db_index.rebuild(repo)

        assert repo.rename_label("old", "new")

        _, new_total = repo.db_index.search(label="new")
        assert new_total == 2

        _, old_total = repo.db_index.search(label="old")
        assert old_total == 0


class TestApplyBatch:
    """apply_batch performs the whole read-modify-write under the lock."""

    def test_apply_batch_add(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        mgr.create_label("b")

        results = mgr.apply_batch([_Op("k1", "a", "add"), _Op("k2", "b", "add")])

        assert results == {"k1/a": "ok", "k2/b": "ok"}
        assert mgr.get_paper_labels("k1") == ["a"]
        assert mgr.get_paper_labels("k2") == ["b"]

    def test_apply_batch_remove(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        mgr.add_paper_label("k1", "a")

        results = mgr.apply_batch([_Op("k1", "a", "remove")])

        assert results["k1/a"] == "ok"
        assert mgr.get_paper_labels("k1") == []

    def test_apply_batch_unknown_label(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)

        results = mgr.apply_batch([_Op("k1", "nonexistent", "add")])

        assert "error" in results["k1/nonexistent"]
        assert mgr.get_paper_labels("k1") == []

    def test_apply_batch_unknown_action(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")

        results = mgr.apply_batch([_Op("k1", "a", "frobnicate")])

        assert "unknown action" in results["k1/a"]
        assert mgr.get_paper_labels("k1") == []

    def test_apply_batch_saves_once(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        mgr.create_label("b")

        saves: list[dict] = []
        original = mgr._save_labels_data

        def counting_save(data):
            saves.append(data)
            original(data)

        mgr._save_labels_data = counting_save

        mgr.apply_batch(
            [
                _Op("k1", "a", "add"),
                _Op("k2", "b", "add"),
                _Op("k1", "b", "add"),
            ]
        )

        assert len(saves) == 1

    def test_apply_batch_syncs_index(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")

        mgr.apply_batch([_Op("k1", "a", "add")])

        mgr._repo.db_index.upsert.assert_called_once()


class TestCorruptLabelsFile:
    """A read failure must never be rewritten as an empty label store."""

    def test_corrupt_file_raises_and_is_left_untouched(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        path = mgr._repo.root / "labels.json"
        corrupt = "{not valid json"
        path.write_text(corrupt, encoding="utf-8")

        with pytest.raises(LabelsDataError):
            mgr.create_label("methods")

        # The original bytes survive: no silent wipe via a fallback dict.
        assert path.read_text(encoding="utf-8") == corrupt

    def test_read_error_raises(self, tmp_path: Path, monkeypatch) -> None:
        mgr = _make_repo(tmp_path)
        path = mgr._repo.root / "labels.json"
        path.write_text(json.dumps({"labels": ["a"], "paper_labels": {}}), encoding="utf-8")

        def _boom(*_args, **_kwargs):
            raise OSError("too many open files")

        monkeypatch.setattr(Path, "read_text", _boom)
        with pytest.raises(LabelsDataError):
            mgr.list_labels()


class TestTrashLabels:
    """Labels follow a paper through the trash and leave labels.json."""

    def test_remove_paper_key(self, tmp_path: Path) -> None:
        lm = _make_repo(tmp_path)
        lm.create_label("L")
        lm.add_paper_label("p1", "L")

        assert lm.remove_paper_key("p1") is True
        assert lm.get_paper_labels("p1") == []
        assert lm.remove_paper_key("p1") is False

    def test_trash_moves_labels_into_the_entry_and_restore_returns_them(
        self, tmp_path: Path
    ) -> None:
        repo = PaperRepository(tmp_path / "data2")
        repo.init_layout()
        repo.create_label("L")
        _save_paper(repo, "p1")
        repo.add_paper_label("p1", "L")

        assert repo.trash_paper("p1") == "p1"
        assert repo.get_paper_labels("p1") == []
        trash_meta = json.loads(
            (repo.trash_dir / "p1" / "meta.json").read_text(encoding="utf-8")
        )
        assert trash_meta["labels"] == ["L"]

        assert repo.restore_paper("p1") == "p1"
        assert repo.get_paper_labels("p1") == ["L"]
        restored_meta = json.loads(
            (repo.key_dir("p1") / "meta.json").read_text(encoding="utf-8")
        )
        assert "labels" not in restored_meta

    def test_list_labels_excludes_trashed_and_legacy_entries(
        self, tmp_path: Path
    ) -> None:
        repo = PaperRepository(tmp_path / "data3")
        repo.init_layout()
        repo.create_label("L")
        _save_paper(repo, "p1")
        repo.add_paper_label("p1", "L")

        assert repo.list_labels()[0].count == 1

        repo.trash_paper("p1")
        assert repo.list_labels()[0].count == 0

        # A legacy entry kept its association in labels.json while trashed.
        repo.add_paper_label("p1", "L")
        assert repo.list_labels()[0].count == 0

        repo.delete_paper_permanently("p1")
        assert repo.get_paper_labels("p1") == []
        assert repo.list_labels()[0].count == 0

    def test_delete_permanently_keeps_a_live_papers_labels(
        self, tmp_path: Path
    ) -> None:
        repo = PaperRepository(tmp_path / "data4")
        repo.init_layout()
        repo.create_label("L")
        _save_paper(repo, "p1")
        repo.add_paper_label("p1", "L")
        repo.trash_paper("p1")

        # A new live paper reuses the key while the old one sits in trash.
        _save_paper(repo, "p1")
        repo.add_paper_label("p1", "L")

        repo.delete_paper_permanently("p1")

        # The live paper's labels must survive the trash cleanup.
        assert repo.get_paper_labels("p1") == ["L"]


class TestLabelPolicyEnforcement:
    """New names are checked against the label policy; nothing is left behind."""

    def test_create_rejects_date_leaf(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)

        assert mgr.create_label("9-Archived/2021") is False
        assert mgr.existing_label_names() == set()

    def test_create_rejects_import_batch_leaf(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)

        assert mgr.create_label("8-Others/imported-20260614") is False
        assert mgr.existing_label_names() == set()

    def test_create_rejects_deep_path_without_touching_the_file(
        self, tmp_path: Path
    ) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("a")
        before = (mgr._repo.root / "labels.json").read_text(encoding="utf-8")

        assert mgr.create_label("a/b/c/d/e") is False

        assert (mgr._repo.root / "labels.json").read_text(encoding="utf-8") == before

    def test_check_label_name_reports_the_reason(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)

        errors = mgr.check_label_name("a/b/c/d/e")
        assert errors and "levels deep" in errors[0]
        assert mgr.check_label_name("2-topic/llm") == []

    def test_policy_file_in_the_data_dir_is_honoured(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        (mgr._repo.root / "label_policy.json").write_text(
            json.dumps({"roots": ["2-topic"]}), encoding="utf-8"
        )

        assert mgr.create_label("2-topic/llm") is True
        assert mgr.create_label("8-Others/foo") is False
        assert mgr.existing_label_names() == {"2-topic/llm"}

    def test_injected_policy_wins_over_the_file(self, tmp_path: Path) -> None:
        from paper_vault.label_policy import LabelPolicy

        mgr = _make_repo(tmp_path)
        (mgr._repo.root / "label_policy.json").write_text(
            json.dumps({"roots": ["2-topic"]}), encoding="utf-8"
        )
        pinned = LabelManager(mgr._repo, policy=LabelPolicy(roots=("9-other",)))

        assert pinned.create_label("2-topic/llm") is False
        assert pinned.create_label("9-other/x") is True

    def test_rename_rejects_a_policy_violating_target(self, tmp_path: Path) -> None:
        mgr = _make_repo(tmp_path)
        mgr.create_label("topic/crispr")
        mgr.add_paper_label("p1", "topic/crispr")

        assert mgr.rename_label("topic/crispr", "9-Archived/2021") is False

        # Nothing moved: the old path and its paper association are intact.
        assert mgr.existing_label_names() == {"topic/crispr"}
        assert mgr.get_paper_labels("p1") == ["topic/crispr"]

    def test_rename_may_keep_a_legacy_depth_but_not_deepen_it(
        self, tmp_path: Path
    ) -> None:
        """Migrating a ten-level Zotero branch must stay possible.

        The target is only refused when it *adds* depth beyond the limit; an
        in-place rename of an existing deep label keeps working.
        """
        mgr = _make_repo(tmp_path)
        deep = "8-Others/a/b/c/d/e/leaf"
        (mgr._repo.root / "labels.json").write_text(
            json.dumps({"labels": [deep], "paper_labels": {}}), encoding="utf-8"
        )

        assert mgr.rename_label(deep, "8-Others/a/b/c/d/e/leaf2") is True
        assert mgr.existing_label_names() == {"8-Others/a/b/c/d/e/leaf2"}

        # A child of the existing deep branch may be created: it inherits the
        # branch's depth rather than starting a new deep path.
        assert mgr.create_label("8-Others/a/b/c/d/e/leaf2/child") is True

        # A brand-new deep path is still refused.
        assert mgr.create_label("9-Fresh/a/b/c/d") is False

    def test_create_under_an_implicit_group_header(self, tmp_path: Path) -> None:
        """A parent that exists only through its children is still a branch.

        ``a/b/c`` can exist without ``a/b`` being a label itself, so the depth
        exemption must look at prefixes, not just at exact names.
        """
        mgr = _make_repo(tmp_path)
        (mgr._repo.root / "labels.json").write_text(
            json.dumps({"labels": ["a/b/c/d/e"], "paper_labels": {}}), encoding="utf-8"
        )

        assert mgr.create_label("a/b/c/d/e/child") is True
        assert mgr.create_label("a/b/c/other/e/child") is False

    def test_existing_labels_outside_the_policy_stay_usable(
        self, tmp_path: Path
    ) -> None:
        """Validation gates new names only — a legacy tree keeps working."""
        mgr = _make_repo(tmp_path)
        data = {
            "labels": ["9-Archived/2021", "a/b/c/d/e"],
            "paper_labels": {},
        }
        (mgr._repo.root / "labels.json").write_text(
            json.dumps(data), encoding="utf-8"
        )

        assert mgr.existing_label_names() == {"9-Archived/2021", "a/b/c/d/e"}
        assert mgr.add_paper_label("p1", "9-Archived/2021") is True
        # Re-labelling an existing paper under the legacy path still works.
        assert mgr.rename_label("9-Archived/2021", "9-Archived/2021-b") is True


class TestRenameCascadeToInboxRules:
    """A label rename must follow into the inbox rules that target it.

    Rules store the label *name*, so a rename without this cascade silently
    strands every rule that pointed at the old path.
    """

    def _repo_with_rules(self, tmp_path: Path):
        from paper_vault.inbox_store import InboxStore

        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        store = InboxStore(root)
        for name in ("topic/crispr", "topic/crispr/base editing", "topic2/crispr"):
            repo.create_label(name)
        ids = {
            "parent": store.create_rule("keyword", "crispr", label_name="topic/crispr"),
            "child": store.create_rule(
                "author", "Doudna", label_name="topic/crispr/base editing"
            ),
            "other": store.create_rule("journal", "Nature", label_name="topic2/crispr"),
            "none": store.create_rule("keyword", "cas9"),
        }
        return repo, store, ids

    def test_rules_follow_the_rename(self, tmp_path: Path) -> None:
        repo, store, ids = self._repo_with_rules(tmp_path)

        assert repo.rename_label("topic/crispr", "topic/gene-editing") is True

        rules = {rule["id"]: rule["label_name"] for rule in store.list_rules()}
        assert rules[ids["parent"]] == "topic/gene-editing"
        assert rules[ids["child"]] == "topic/gene-editing/base editing"
        # Only a path-prefix rename touches a rule; "topic2/crispr" is separate.
        assert rules[ids["other"]] == "topic2/crispr"
        # A rule without a label stays without one.
        assert rules[ids["none"]] == ""

    def test_failed_rename_leaves_rules_alone(self, tmp_path: Path) -> None:
        repo, store, ids = self._repo_with_rules(tmp_path)
        repo.create_label("taken")

        assert repo.rename_label("topic/crispr", "taken") is False

        rules = {rule["id"]: rule["label_name"] for rule in store.list_rules()}
        assert rules[ids["parent"]] == "topic/crispr"
        assert rules[ids["child"]] == "topic/crispr/base editing"

    def test_like_wildcards_are_not_special(self, tmp_path: Path) -> None:
        """``_`` and ``%`` in a label name must not match other rules.

        Matching is done in Python rather than with ``LIKE`` precisely so that
        renaming ``a_b`` cannot rewrite the rule for ``axb``.
        """
        from paper_vault.inbox_store import InboxStore

        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        store = InboxStore(root)
        for name in ("a_b", "a_b/sub", "axb", "a%b"):
            repo.create_label(name)
        underscore = store.create_rule("keyword", "k1", label_name="a_b")
        underscore_sub = store.create_rule("keyword", "k2", label_name="a_b/sub")
        lookalike = store.create_rule("keyword", "k3", label_name="axb")
        percent = store.create_rule("keyword", "k4", label_name="a%b")

        assert repo.rename_label("a_b", "c") is True

        rules = {rule["id"]: rule["label_name"] for rule in store.list_rules()}
        assert rules[underscore] == "c"
        assert rules[underscore_sub] == "c/sub"
        assert rules[lookalike] == "axb"
        assert rules[percent] == "a%b"

    def test_corrupt_inbox_db_is_logged_not_raised(
        self, tmp_path: Path, caplog
    ) -> None:
        """A broken rule store must not roll back a label rename.

        ``labels.json`` is authoritative; the rule sync is best-effort and its
        failure lands in the log (stale rules are then reported by the audit).
        """
        import logging

        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("topic/crispr")
        (root / "inbox.db").write_bytes(b"this is not a sqlite database")

        with caplog.at_level(logging.WARNING):
            assert repo.rename_label("topic/crispr", "topic/gene-editing") is True

        assert "failed to update inbox rules" in caplog.text
        assert repo.existing_label_names() == {"topic/gene-editing"}

    def test_missing_inbox_db_is_not_an_error(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.create_label("topic/crispr")

        assert repo.rename_label("topic/crispr", "topic/gene-editing") is True

    def test_inbox_db_without_a_rules_table_is_not_an_error(
        self, tmp_path: Path
    ) -> None:
        import sqlite3

        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("topic/crispr")
        conn = sqlite3.connect(str(root / "inbox.db"))
        conn.execute("CREATE TABLE unrelated (id INTEGER)")
        conn.commit()
        conn.close()

        assert repo.rename_label("topic/crispr", "topic/gene-editing") is True


class TestDeleteClearsRuleLabels:
    """Deleting a label must not leave rules aiming at a dead path.

    Renaming follows the rules; deleting has to as well, or the rule either
    re-creates the label at add-to-library time or blocks its own next edit.
    """

    def _repo_with_rules(self, tmp_path: Path):
        from paper_vault.inbox_store import InboxStore

        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        store = InboxStore(root)
        for name in ("topic/crispr", "topic/crispr/base editing", "topic2/crispr"):
            repo.create_label(name)
        ids = {
            "parent": store.create_rule("keyword", "crispr", label_name="topic/crispr"),
            "child": store.create_rule(
                "author", "Doudna", label_name="topic/crispr/base editing"
            ),
            "other": store.create_rule("journal", "Nature", label_name="topic2/crispr"),
            "none": store.create_rule("keyword", "cas9"),
        }
        return repo, store, ids

    def test_rules_lose_the_deleted_label(self, tmp_path: Path) -> None:
        repo, store, ids = self._repo_with_rules(tmp_path)

        assert repo.delete_label("topic/crispr") is True

        rules = {rule["id"]: rule["label_name"] for rule in store.list_rules()}
        assert rules[ids["parent"]] == ""
        assert rules[ids["child"]] == ""
        assert rules[ids["other"]] == "topic2/crispr"
        assert rules[ids["none"]] == ""

    def test_the_rule_itself_survives(self, tmp_path: Path) -> None:
        """Only the label target goes: the saved query is still usable."""
        repo, store, ids = self._repo_with_rules(tmp_path)

        assert repo.delete_label("topic/crispr") is True

        rule = store.get_rule(ids["parent"])
        assert rule is not None
        assert rule["type"] == "keyword"
        assert rule["value"] == "crispr"

    def test_failed_delete_leaves_rules_alone(self, tmp_path: Path) -> None:
        repo, store, ids = self._repo_with_rules(tmp_path)

        assert repo.delete_label("never/existed") is False

        rules = {rule["id"]: rule["label_name"] for rule in store.list_rules()}
        assert rules[ids["parent"]] == "topic/crispr"

    def test_missing_inbox_db_is_not_an_error(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        repo.create_label("topic/crispr")

        assert repo.delete_label("topic/crispr") is True


class TestRenameFollowsTheLabelPolicy:
    """The policy names label paths, so it has to follow a rename as well."""

    def test_rule_roots_follow_the_rename(self, tmp_path: Path) -> None:
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("4-Source")
        (root / "label_policy.json").write_text(
            json.dumps({"rule_roots": ["4-Source"]}),
            encoding="utf-8",
        )

        assert repo.rename_label("4-Source", "5-Origin") is True

        data = json.loads((root / "label_policy.json").read_text(encoding="utf-8"))
        assert data["rule_roots"] == ["5-Origin"]

    def test_roots_dedupe_when_both_names_are_allowed(self, tmp_path: Path) -> None:
        """A root rewrite leaves no duplicate when the new root is whitelisted."""
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("4-Source")
        (root / "label_policy.json").write_text(
            json.dumps({"roots": ["4-Source", "5-Origin"]}),
            encoding="utf-8",
        )

        assert repo.rename_label("4-Source", "5-Origin") is True

        data = json.loads((root / "label_policy.json").read_text(encoding="utf-8"))
        assert data["roots"] == ["5-Origin"]

    def test_a_broken_policy_file_does_not_block_the_rename(
        self, tmp_path: Path
    ) -> None:
        root = tmp_path / "data"
        repo = PaperRepository(root)
        repo.init_layout()
        repo.create_label("old")
        (root / "label_policy.json").write_text("{broken", encoding="utf-8")

        assert repo.rename_label("old", "new") is True

        assert repo.existing_label_names() == {"new"}
        assert (root / "label_policy.json").read_text(encoding="utf-8") == "{broken"
