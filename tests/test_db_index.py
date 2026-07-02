"""Tests for the PaperDbIndex (SQLite FTS5 search index).

Strategy: create a minimal PaperRepository with papers on disk,
build the index, and verify search/query results.
"""

from __future__ import annotations

from pathlib import Path

from paper_vault.bibtex import build_entry_text
from paper_vault.db_index import PaperDbIndex
from paper_vault.models import PaperRecord
from paper_vault.repository import PaperRepository


def _make_entry(key: str, title: str, author: str, year: str) -> PaperRecord:
    fields = {"title": title, "author": author, "year": year}
    raw = build_entry_text("article", key, fields)
    return PaperRecord(
        key=key,
        entry_type="article",
        fields=fields,
        raw_bib=raw,
        directory=Path("/tmp"),
    )


def _add_paper(repo: PaperRepository, entry: PaperRecord) -> None:
    """Save a PaperRecord to the repository (writes meta.bib + meta.json)."""
    fields = dict(entry.fields)
    repo.save_fields(entry.key, entry.entry_type, fields, overwrite=True)
    if entry.labels:
        for label in entry.labels:
            repo.add_paper_label(entry.key, label)
    if entry.star:
        repo.set_star(entry.key, entry.star)


def _make_repo(tmp_path: Path) -> PaperRepository:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    return repo


class TestRebuild:
    """Full index rebuild from scratch."""

    def test_rebuild_empty_repo(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        db = PaperDbIndex(repo.root)
        assert not db.is_ready()
        db.rebuild(repo)
        assert db.is_ready()

    def test_rebuild_with_one_paper(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("smith2024", "Machine Learning", "Smith, J", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search()
        assert total == 1
        assert rows[0]["key"] == "smith2024"

    def test_rebuild_with_multiple_papers(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper A", "Alice", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper B", "Bob", "2023"))
        _add_paper(repo, _make_entry("k3", "Paper C", "Charlie", "2022"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search()
        assert total == 3

    def test_rebuild_sets_paper_count(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Author", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search()
        assert total == 1


class TestFtsSearch:
    """Full-text search via FTS5."""

    def test_fts_query_match(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Machine Learning Basics", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "Deep Learning", "Lee", "2023"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search(query="machine")
        assert total == 1
        assert rows[0]["key"] == "k1"

    def test_fts_query_no_match(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Biology", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search(query="quantum")
        assert total == 0
        assert rows == []

    def test_fts_search_by_author(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper A", "Smith, John", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper B", "Lee, Alice", "2023"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search(author="Smith")
        assert total == 1
        assert rows[0]["key"] == "k1"

    def test_fts_search_by_year(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Author", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper", "Author", "2023"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search(year="2024")
        assert total == 1
        assert rows[0]["key"] == "k1"

    def test_fts_search_by_label(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "ML Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "Bio Paper", "Lee", "2023"))
        repo.create_label("machine-learning")
        repo.create_label("biology")
        repo.add_paper_label("k1", "machine-learning")
        repo.add_paper_label("k2", "biology")
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search(label="machine-learning")
        assert total == 1
        assert rows[0]["key"] == "k1"

    def test_fts_search_by_entry_type(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        entry_a = _make_entry("k1", "Article", "Smith", "2024")
        entry_b = _make_entry("k2", "Book", "Lee", "2023")
        entry_b.entry_type = "book"
        _add_paper(repo, entry_a)
        _add_paper(repo, entry_b)
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search(entry_type="book")
        assert total == 1
        assert rows[0]["key"] == "k2"

    def test_fts_search_sort_by_title_asc(self, tmp_path: Path) -> None:
        """
        FTS search with a query must respect the requested sort order.

        Without the fix, ``_search_locked`` hardcodes
        ``ORDER BY papers.added_at DESC`` in the FTS query path (line 886)
        and ignores the ``sort_by`` parameter entirely.
        """
        repo = _make_repo(tmp_path)
        # Insert in non-alphabetical title order, with different added_at
        # to prove the sort is by title, not by added_at.
        _add_paper(repo, _make_entry("k1", "C Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "A Paper", "Lee", "2023"))
        _add_paper(repo, _make_entry("k3", "B Paper", "Jones", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        # Search with a query that matches all papers, sorted by title ASC
        rows, total = db.search(query="Paper", sort_by="title", sort_dir="asc")
        assert total == 3, f"Expected 3 results, got {total}"
        keys = [row["key"] for row in rows]
        assert keys == ["k2", "k3", "k1"], (
            f"Expected title order [k2, k3, k1], got {keys}. "
            "This indicates the FTS query path ignores sort_by."
        )

    def test_fts_search_sort_by_author_desc(self, tmp_path: Path) -> None:
        """FTS search with sort_by=author, sort_dir=desc."""
        repo = _make_repo(tmp_path)
        # Insert in non-alphabetical author order: Bob (k1), Charlie (k2), Alice (k3)
        _add_paper(repo, _make_entry("k1", "Paper B", "Bob", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper C", "Charlie", "2023"))
        _add_paper(repo, _make_entry("k3", "Paper A", "Alice", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        # author desc: Charlie, Bob, Alice  →  k2, k1, k3
        rows, total = db.search(query="Paper", sort_by="author", sort_dir="desc")
        assert total == 3
        keys = [row["key"] for row in rows]
        assert keys == ["k2", "k1", "k3"], (
            f"Expected author desc [k2, k1, k3], got {keys}. "
            "This indicates the FTS query path ignores sort_by."
        )

    def test_search_no_query_sort_by_title(self, tmp_path: Path) -> None:
        """Non-FTS search path should also respect sort_by (regression check)."""
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Z Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "A Paper", "Lee", "2023"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        rows, total = db.search(sort_by="title", sort_dir="asc")
        assert total == 2
        assert rows[0]["key"] == "k2"
        assert rows[1]["key"] == "k1"


class TestUpsert:
    """Incremental index updates."""

    def test_upsert_after_save(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Original", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        # Add a new paper and upsert
        _add_paper(repo, _make_entry("k2", "New Paper", "Lee", "2023"))
        db.upsert("k2", repo)
        rows, total = db.search()
        assert total == 2

    def test_upsert_updates_existing(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Original Title", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        # Update paper and upsert
        repo.save_fields(
            "k1", "article", {"title": "Updated Title", "author": "Smith", "year": "2024"}
        )
        db.upsert("k1", repo)
        rows, total = db.search(query="updated")
        assert total == 1

    def test_upsert_delete_sync(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        # Delete paper and sync
        repo.trash_paper("k1")
        db.delete("k1")
        rows, total = db.search()
        assert total == 0

    def test_upsert_nonexistent_does_not_crash(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        # Upsert a key that doesn't exist on disk
        db.upsert("nonexistent", repo)
        rows, total = db.search()
        assert total == 1  # unchanged


class TestEnsureIndex:
    """Index health check."""

    def test_ensure_needs_rebuild_when_no_tables(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        assert db.ensure_index(repo) is True

    def test_ensure_ready_after_rebuild(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        assert not db.ensure_index(repo)  # no rebuild needed

    def test_ensure_detects_count_mismatch(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        db.close()  # close so a new instance picks up mismatched count
        # Add paper without re-indexing
        _add_paper(repo, _make_entry("k2", "Paper 2", "Lee", "2023"))
        db2 = PaperDbIndex(repo.root)
        assert db2.ensure_index(repo) is True  # stale


class TestCalendarCounts:
    """Calendar aggregation."""

    def test_calendar_counts(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper", "Lee", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        counts = db.calendar_counts()
        # Both papers were just added, so today's date should have count 2
        from datetime import UTC, datetime

        today = datetime.now(UTC).strftime("%Y-%m-%d")
        assert counts.get(today, 0) == 2


class TestProgressTracking:
    """Rebuild progress."""

    def test_progress_tracks_phase(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        assert db.progress.status == "idle"
        db.rebuild(repo)
        snap = db.progress.snapshot()
        assert snap["status"] == "ready"
        assert snap["total"] == 1
        assert snap["current"] == 1
        assert snap["percent"] == 100.0

    def test_progress_start_and_finish(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper", "Lee", "2024"))
        db = PaperDbIndex(repo.root)
        db.progress.start(2)
        snap = db.progress.snapshot()
        assert snap["status"] == "building"
        assert snap["total"] == 2
        assert snap["current"] == 0
        db.progress.advance()
        assert db.progress.current == 1
        db.progress.finish()
        snap = db.progress.snapshot()
        assert snap["status"] == "ready"
        assert snap["current"] == 2
        assert snap["percent"] == 100.0
