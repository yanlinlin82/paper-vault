"""Tests for the PaperDbIndex (SQLite FTS5 search index).

Strategy: create a minimal PaperRepository with papers on disk,
build the index, and verify search/query results.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from unittest.mock import MagicMock

import pytest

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


def test_rebuild_keys_follow_directory_names(tmp_path: Path) -> None:
    """Index rows are keyed by the directory name, not the bib entry key.

    A drifted bib key must not create a duplicate or mis-addressed row:
    the directory name is authoritative (docs/key-conventions.md).
    """
    repo = _make_repo(tmp_path)
    key = "smith_2024_dna"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text(
        build_entry_text(
            "article", "stale_key", {"title": "DNA", "author": "Smith", "year": "2024"}
        )
        + "\n",
        encoding="utf-8",
    )

    db = PaperDbIndex(repo.root)
    db.rebuild(repo)

    rows, total = db.search()
    assert total == 1
    assert rows[0]["key"] == key


def test_rebuild_preserves_nested_braces_and_multiline_fields(
    tmp_path: Path,
) -> None:
    repo = _make_repo(tmp_path)
    key = "smith_2024_dna"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text(
        "@article{smith_2024_dna,\n"
        "  title = {{DNA} sequencing in {C. elegans}},\n"
        "  author = {Smith, Jane},\n"
        "  year = {2024},\n"
        "  abstract = {A study of {DNA}.\n"
        "    Second line with {RNA}.},\n"
        "}\n",
        encoding="utf-8",
    )

    db = PaperDbIndex(repo.root)
    db.rebuild(repo)

    rows, total = db.search()
    assert total == 1
    row = rows[0]
    assert row["title"] == "{DNA} sequencing in {C. elegans}"

    fields = json.loads(row["fields_json"])
    assert fields["title"] == "{DNA} sequencing in {C. elegans}"
    assert "{DNA}" in fields["abstract"]
    assert "Second line with {RNA}." in fields["abstract"]


def test_rebuild_falls_back_to_bib_mtime_for_added_at(tmp_path: Path) -> None:
    """Legacy papers without meta.json still get an added_at from the bib mtime."""
    repo = _make_repo(tmp_path)
    key = "legacy_without_meta"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text(
        "@article{legacy_without_meta,\n  title = {Legacy},\n}\n",
        encoding="utf-8",
    )

    db = PaperDbIndex(repo.root)
    db.rebuild(repo)

    rows, total = db.search()
    assert total == 1
    assert rows[0]["added_at"]


def test_rebuild_excludes_reserved_starred_label(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    key = "legacy_starred"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text(
        "@article{legacy_starred,\n  title = {Legacy},\n}\n",
        encoding="utf-8",
    )
    (repo.root / "labels.json").write_text(
        json.dumps({"labels": ["starred"], "paper_labels": {key: ["starred"]}}),
        encoding="utf-8",
    )

    db = PaperDbIndex(repo.root)
    db.rebuild(repo)

    rows, total = db.search()
    assert total == 1
    assert "starred" not in rows[0]["labels"].split(",")


def test_sync_file_info_holds_connection_lock(tmp_path: Path) -> None:
    db = PaperDbIndex(tmp_path / "data")
    db._ready = True
    lock = db._conn_lock
    files_dir = tmp_path / "files"
    files_dir.mkdir()

    class FakeConnection:
        rowcount = 1

        def execute(self, *args, **kwargs):
            assert lock._is_owned()
            return self

        def commit(self) -> None:
            assert lock._is_owned()

    db._get_conn = lambda: FakeConnection()
    repo = MagicMock()
    repo.files_dir.return_value = files_dir
    repo.notes_file.return_value = tmp_path / "notes.md"

    db.sync_file_info("k1", repo)


def test_sync_file_info_inserts_missing_paper_row(tmp_path: Path) -> None:
    """A paper present only on disk must be inserted when its files change."""
    repo = _make_repo(tmp_path)
    db = PaperDbIndex(repo.root)
    db.rebuild(repo)
    assert db.is_ready()

    key = "disk_only_2024"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text(
        build_entry_text(
            "article",
            key,
            {"title": "Disk Only", "author": "Doe", "year": "2024"},
        )
        + "\n",
        encoding="utf-8",
    )
    files_dir = repo.files_dir(key)
    files_dir.mkdir(parents=True)
    (files_dir / "paper.pdf").write_bytes(b"pdf-bytes")

    conn = db._get_conn()
    assert conn.execute("SELECT 1 FROM papers WHERE key=?", (key,)).fetchone() is None

    db.sync_file_info(key, repo)

    row = conn.execute("SELECT * FROM papers WHERE key=?", (key,)).fetchone()
    assert row is not None
    assert row["has_pdf"] == 1
    assert row["file_count"] == 1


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

    def test_upsert_keys_follow_directory_names(self, tmp_path: Path) -> None:
        """An incremental upsert never inserts a row under the bib key."""
        repo = _make_repo(tmp_path)
        key = "smith_2024_dna"
        _add_paper(repo, _make_entry(key, "DNA", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        (repo.key_dir(key) / "meta.bib").write_text(
            build_entry_text(
                "article", "stale_key", {"title": "DNA", "author": "Smith", "year": "2024"}
            )
            + "\n",
            encoding="utf-8",
        )
        db.upsert(key, repo)

        rows, total = db.search()
        assert total == 1
        assert rows[0]["key"] == key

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

    def test_delete_tolerates_a_corrupt_database(
        self, tmp_path: Path, monkeypatch
    ) -> None:
        """The index is a cache: a broken database must not break the caller."""
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        def corrupt():
            raise sqlite3.DatabaseError("database disk image is malformed")

        monkeypatch.setattr(db, "_get_conn", corrupt)

        db.delete("k1")
        db.upsert("k1", repo)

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

    def test_ensure_corrupt_db_returns_rebuild_needed(self, tmp_path: Path) -> None:
        """A corrupt index.db must not crash startup; it signals a rebuild."""
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        (repo.root / "index.db").write_bytes(b"this is not a sqlite database" * 200)
        db = PaperDbIndex(repo.root)
        assert db.ensure_index(repo) is True

    def test_rebuild_recovers_from_corrupt_db(self, tmp_path: Path) -> None:
        """After corruption is detected, a rebuild recreates a usable index."""
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        (repo.root / "index.db").write_bytes(b"this is not a sqlite database" * 200)
        db = PaperDbIndex(repo.root)
        assert db.ensure_index(repo) is True
        db.rebuild(repo)
        assert db.is_ready()
        rows, total = db.search()
        assert total == 1
        assert rows[0]["key"] == "k1"


class TestOrphanDirectories:
    """Directories without meta.bib must not affect index counts.

    Regression: an unindexable orphan dir used to make ``rebuild()`` store
    ``paper_count = len(list_keys())`` even though the row was skipped, so
    the next incremental upsert flipped the count and the following startup
    triggered a full rebuild.
    """

    def test_list_keys_excludes_dir_without_meta_bib(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        # Simulate an orphan dir left behind by an interrupted import
        orphan = repo.key_dir("orphan1")
        orphan.mkdir(parents=True, exist_ok=True)
        (orphan / "ai-data.json").write_text("{}", encoding="utf-8")
        assert repo.list_keys() == ["k1"]

    def test_rebuild_ignores_orphan_and_sets_actual_count(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        orphan = repo.key_dir("orphan1")
        orphan.mkdir(parents=True, exist_ok=True)

        db = PaperDbIndex(repo.root)
        db.rebuild(repo)
        rows, total = db.search()
        assert total == 1
        conn = db._get_conn()
        row = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()
        assert row["paper_count"] == 1  # actual rows, not len(list_keys())

    def test_add_paper_does_not_trigger_rebuild_with_orphan_dir(self, tmp_path: Path) -> None:
        """Adding a paper must not mark the index stale when an orphan dir exists."""
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        orphan = repo.key_dir("orphan1")
        orphan.mkdir(parents=True, exist_ok=True)

        db = repo.db_index  # production singleton
        db.rebuild(repo)
        assert not db.ensure_index(repo)  # ready after rebuild

        # Adding a paper goes through repo.db_index.upsert (index ready now)
        _add_paper(repo, _make_entry("k2", "Paper 2", "Lee", "2023"))

        # A fresh instance must NOT consider the index stale
        db2 = PaperDbIndex(repo.root)
        assert not db2.ensure_index(repo)
        rows, total = db2.search()
        assert total == 2


class TestRebuildReconciliation:
    """Papers added/removed while the rebuild runs are picked up at the end."""

    def test_rebuild_reconciles_paper_added_during_rebuild(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper 2", "Lee", "2023"))
        db = repo.db_index

        original = db._load_for_index
        state = {"done": False}

        def patched(key, repo_, labels):
            if not state["done"]:
                state["done"] = True
                # Simulate a paper added while the rebuild is running (its
                # upsert is skipped because the index is not ready yet)
                _add_paper(repo, _make_entry("k3", "Mid Rebuild", "Jones", "2025"))
            return original(key, repo_, labels)

        db._load_for_index = patched  # type: ignore[method-assign]
        db.rebuild(repo)

        rows, total = db.search()
        assert total == 3
        assert {row["key"] for row in rows} == {"k1", "k2", "k3"}
        conn = db._get_conn()
        row = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()
        assert row["paper_count"] == 3
        assert not PaperDbIndex(repo.root).ensure_index(repo)  # not stale

    def test_rebuild_reconciles_paper_deleted_during_rebuild(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
        _add_paper(repo, _make_entry("k2", "Paper 2", "Lee", "2023"))
        db = repo.db_index

        original = db._load_for_index
        state = {"calls": 0}

        def patched(key, repo_, labels):
            state["calls"] += 1
            if state["calls"] == 2:
                # Trash a paper whose row was already inserted (k1); the
                # delete is skipped because the index is not ready yet
                repo.trash_paper("k1")
            return original(key, repo_, labels)

        db._load_for_index = patched  # type: ignore[method-assign]
        db.rebuild(repo)

        rows, total = db.search()
        assert total == 1
        assert rows[0]["key"] == "k2"
        conn = db._get_conn()
        row = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()
        assert row["paper_count"] == 1
        assert not PaperDbIndex(repo.root).ensure_index(repo)  # not stale


class TestIdentifierIndex:
    """Library identity maps (pmid/doi -> key) used for inbox dedup."""

    def _paper(self, key: str, title: str, pmid: str = "", doi: str = "") -> PaperRecord:
        fields = {"title": title, "author": "Smith, J", "year": "2024"}
        if pmid:
            fields["pmid"] = pmid
        if doi:
            fields["doi"] = doi
        raw = build_entry_text("article", key, fields)
        return PaperRecord(
            key=key,
            entry_type="article",
            fields=fields,
            raw_bib=raw,
            directory=Path("/tmp"),
        )

    def test_maps_pmid_and_normalized_doi(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, self._paper("k1", "Paper A", pmid="111", doi="10.1/a"))
        _add_paper(repo, self._paper("k2", "Paper B", pmid="222", doi="10.2/B."))
        _add_paper(repo, self._paper("k3", "Paper C"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        pmids, dois = db.identifier_index()
        assert pmids == {"111": "k1", "222": "k2"}
        # DOI normalized: lowercase, trailing dot stripped
        assert dois == {"10.1/a": "k1", "10.2/b": "k2"}
        assert "k3" not in pmids and "k3" not in dois

    def test_doi_case_insensitive(self, tmp_path: Path) -> None:
        repo = _make_repo(tmp_path)
        _add_paper(repo, self._paper("k1", "Paper A", doi="10.1/X.Y"))
        db = PaperDbIndex(repo.root)
        db.rebuild(repo)

        pmids, dois = db.identifier_index()
        assert pmids == {}
        assert dois == {"10.1/x.y": "k1"}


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


def test_sort_by_journal_uses_the_journal_field(tmp_path: Path) -> None:
    """Sorting by journal must read the parsed field, not the raw JSON text."""
    repo = _make_repo(tmp_path)
    repo.save_fields(
        "a_2024_alpha",
        "article",
        {"title": "Alpha", "author": "A", "year": "2024", "journal": "Zeta Journal"},
        overwrite=True,
    )
    repo.save_fields(
        "b_2024_beta",
        "article",
        {"title": "Beta", "author": "B", "year": "2024", "journal": "Alpha Journal"},
        overwrite=True,
    )
    repo.db_index.rebuild(repo)

    rows, _total = repo.db_index.search(sort_by="journal", sort_dir="asc")

    assert [row["key"] for row in rows] == ["b_2024_beta", "a_2024_alpha"]


def test_sort_by_venue_uses_derived_value(tmp_path: Path) -> None:
    """Sorting by journal uses the same derived venue as venue_from_fields."""
    repo = _make_repo(tmp_path)
    repo.save_fields(
        "journal_2024",
        "article",
        {"title": "Journal", "year": "2024", "journal": "art journal"},
        overwrite=True,
    )
    repo.save_fields(
        "conference_2024",
        "inproceedings",
        {"title": "Conference", "year": "2024", "booktitle": "proceedings of alpha"},
        overwrite=True,
    )
    repo.save_fields(
        "arxiv_2024",
        "article",
        {
            "title": "Preprint",
            "year": "2024",
            "archiveprefix": "arxiv",
            "eprint": "2401.12345",
        },
        overwrite=True,
    )
    repo.save_fields(
        "biorxiv_2024",
        "article",
        {
            "title": "Bio",
            "year": "2024",
            "doi": "10.1101/2024.01.01.123456",
            "url": "https://www.biorxiv.org/content/10.1101/2024.01.01.123456",
        },
        overwrite=True,
    )
    repo.save_fields(
        "medrxiv_2024",
        "article",
        {
            "title": "Med",
            "year": "2024",
            "doi": "10.1101/2024.01.01.654321",
            "url": "https://www.medrxiv.org/content/10.1101/2024.01.01.654321",
        },
        overwrite=True,
    )
    repo.db_index.rebuild(repo)

    rows, _total = repo.db_index.search(sort_by="journal", sort_dir="asc", limit=10)

    # arXiv sorts before "art journal" only because the lowercase
    # archiveprefix is normalised to "arXiv" (uppercase X, ASCII 88 < "t").
    assert [row["key"] for row in rows] == [
        "arxiv_2024",
        "journal_2024",
        "biorxiv_2024",
        "medrxiv_2024",
        "conference_2024",
    ]


def test_calendar_label_filter_matches_a_whole_label(tmp_path: Path) -> None:
    """Label "AI" must not also match papers labelled "RNAi"."""
    repo = _make_repo(tmp_path)
    repo.save_fields(
        "ai_2024_paper", "article", {"title": "AI Paper", "author": "A", "year": "2024"}
    )
    repo.save_fields(
        "rnai_2024_paper",
        "article",
        {"title": "RNAi Paper", "author": "B", "year": "2024"},
    )
    repo.create_label("AI")
    repo.create_label("RNAi")
    repo.add_paper_label("ai_2024_paper", "AI")
    repo.add_paper_label("rnai_2024_paper", "RNAi")
    repo.update_meta("ai_2024_paper", {"added_at": "2024-06-01T00:00:00+00:00"})
    repo.update_meta("rnai_2024_paper", {"added_at": "2024-06-02T00:00:00+00:00"})
    repo.db_index.rebuild(repo)

    assert repo.db_index.calendar_counts(label="AI") == {"2024-06-01": 1}


def test_failed_rebuild_does_not_stay_ready(tmp_path: Path, monkeypatch) -> None:
    """A rebuild that fails after the first batch must not serve partial data."""
    repo = _make_repo(tmp_path)
    for index in range(520):
        repo.save_fields(
            f"p{index:04d}_2024_paper",
            "article",
            {"title": f"Paper {index}", "author": "A", "year": "2024"},
        )

    db = repo.db_index
    original = db._insert_paper_row
    calls = {"n": 0}

    def _flaky(cur, rec):
        calls["n"] += 1
        if calls["n"] > 510:
            raise RuntimeError("boom")
        return original(cur, rec)

    monkeypatch.setattr(db, "_insert_paper_row", _flaky)

    with pytest.raises(RuntimeError, match="boom"):
        db.rebuild(repo)

    assert db.is_ready() is False


def test_rebuild_reindexes_papers_edited_during_build(
    tmp_path: Path, monkeypatch
) -> None:
    """An edit to an existing paper while rebuilding must not stay stale."""
    repo = _make_repo(tmp_path)
    repo.save_fields(
        "aaa", "article", {"title": "Old Title", "author": "A", "year": "2024"}
    )
    repo.save_fields(
        "bbb", "article", {"title": "Other", "author": "B", "year": "2024"}
    )

    original = repo.db_index._load_for_index
    edited = {"done": False}

    def edit_during_build(key, repo_arg, labels):
        record = original(key, repo_arg, labels)
        if not edited["done"]:
            edited["done"] = True
            repo.save_fields(
                "aaa",
                "article",
                {"title": "Fresh Title", "author": "A", "year": "2024"},
            )
        return record

    monkeypatch.setattr(repo.db_index, "_load_for_index", edit_during_build)
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(query="Fresh", limit=10)
    assert total == 1
    assert rows[0]["key"] == "aaa"


def test_position_of_matches_search_order(tmp_path: Path) -> None:
    """Locating a paper uses the same ordering as the list endpoint."""
    repo = _make_repo(tmp_path)
    for key, year in (
        ("aaa_2020_one", "2020"),
        ("bbb_2022_two", "2022"),
        ("ccc_2024_three", "2024"),
    ):
        repo.save_fields(
            key, "article", {"title": key, "author": "A", "year": year}
        )
    repo.db_index.rebuild(repo)

    # year asc: 2020, 2022, 2024
    assert repo.db_index.position_of("bbb_2022_two", sort_by="year", sort_dir="asc") == 1
    # year desc: 2024, 2022, 2020
    assert repo.db_index.position_of("bbb_2022_two", sort_by="year", sort_dir="desc") == 1
    assert repo.db_index.position_of("missing_key") is None


def test_position_of_is_none_when_index_is_not_ready(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_fields("aaa_2024_one", "article", {"title": "One", "author": "A", "year": "2024"})

    assert repo.db_index.position_of("aaa_2024_one") is None


def test_position_of_matches_search_for_equal_sort_values(tmp_path: Path) -> None:
    """Equal years are ordered by the same key tiebreaker as the list."""
    repo = _make_repo(tmp_path)
    keys = ["ccc_2024_three", "aaa_2024_one", "bbb_2024_two"]
    for key in keys:
        repo.save_fields(
            key, "article", {"title": key, "author": "A", "year": "2024"}
        )
    repo.db_index.rebuild(repo)

    rows, _total = repo.db_index.search(sort_by="year", sort_dir="asc", limit=10)
    ordered = [row["key"] for row in rows]

    assert ordered == ["aaa_2024_one", "bbb_2024_two", "ccc_2024_three"]
    for index, key in enumerate(ordered):
        assert (
            repo.db_index.position_of(key, sort_by="year", sort_dir="asc")
            == index
        )


def test_full_text_query_with_label_filter(tmp_path: Path) -> None:
    """FTS joins papers_fts, so label conditions must be table-qualified."""
    repo = _make_repo(tmp_path)
    repo.save_fields("k0", "article", {"title": "Deep Learning", "year": "2024"})
    repo.save_fields("k1", "article", {"title": "Deep Other", "year": "2024"})
    repo.create_label("methods")
    repo.add_paper_label("k0", "methods")
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(query="Deep", label="methods", limit=10)

    assert total == 1
    assert [row["key"] for row in rows] == ["k0"]


def test_full_text_query_with_title_sort(tmp_path: Path) -> None:
    """ORDER BY must also be table-qualified when the FTS table is joined."""
    repo = _make_repo(tmp_path)
    repo.save_fields("k0", "article", {"title": "Deep Learning", "year": "2024"})
    repo.save_fields("k1", "article", {"title": "Deep Other", "year": "2024"})
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(
        query="Deep", sort_by="title", sort_dir="asc", limit=10
    )

    assert total == 2
    assert [row["key"] for row in rows] == ["k0", "k1"]


def test_preset_starred_paginates_in_sql(tmp_path: Path) -> None:
    """Starred is a WHERE clause, so limit/offset and total agree."""
    repo = _make_repo(tmp_path)
    for i in range(5):
        repo.save_fields(
            f"k{i}", "article", {"title": f"Title {i}", "author": "A", "year": "2024"}
        )
    repo.set_star("k1", "yellow")
    repo.set_star("k3", "red")
    repo.db_index.rebuild(repo)

    first, total = repo.db_index.search(preset="starred", limit=1, offset=0)
    second, _total = repo.db_index.search(preset="starred", limit=1, offset=1)

    assert total == 2
    assert len(first) == 1
    assert len(second) == 1
    assert first[0]["key"] != second[0]["key"]


def test_preset_unlabeled_returns_only_unlabeled(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_fields("k0", "article", {"title": "Labeled", "year": "2024"})
    repo.save_fields("k1", "article", {"title": "Plain", "year": "2024"})
    repo.create_label("methods")
    repo.add_paper_label("k0", "methods")
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(preset="unlabeled", limit=10)

    assert total == 1
    assert [row["key"] for row in rows] == ["k1"]


def test_preset_recent_read_uses_last_read_at(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_fields("k0", "article", {"title": "Read", "year": "2024"})
    repo.save_fields("k1", "article", {"title": "Unread", "year": "2024"})
    repo.update_last_read("k0")
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(preset="recent_read", limit=10)

    assert total == 1
    assert [row["key"] for row in rows] == ["k0"]


def test_preset_combines_with_full_text_query(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_fields("k0", "article", {"title": "Deep Learning", "year": "2024"})
    repo.save_fields("k1", "article", {"title": "Other Work", "year": "2024"})
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(preset="recent_added", query="Deep", limit=10)

    assert total == 1
    assert [row["key"] for row in rows] == ["k0"]


def test_position_of_matches_journal_sort_with_nulls(tmp_path: Path) -> None:
    """The SQL ranking must reproduce ORDER BY for missing journal values."""
    repo = _make_repo(tmp_path)
    repo.save_fields("aaa", "article", {"title": "A", "journal": "Zeta"})
    repo.save_fields("bbb", "article", {"title": "B", "journal": "Alpha"})
    repo.save_fields("ccc", "article", {"title": "C"})
    repo.db_index.rebuild(repo)

    rows, _total = repo.db_index.search(sort_by="journal", sort_dir="asc", limit=10)
    ordered = [row["key"] for row in rows]

    for index, key in enumerate(ordered):
        assert (
            repo.db_index.position_of(key, sort_by="journal", sort_dir="asc")
            == index
        )


def _labelled_record(key: str, title: str, labels: list[str]) -> PaperRecord:
    fields = {"title": title, "author": "Doe, Jane", "year": "2024"}
    return PaperRecord(
        key=key,
        entry_type="article",
        fields=fields,
        raw_bib=build_entry_text("article", key, fields),
        directory=Path("/tmp"),
        labels=list(labels),
    )


def _add_labelled_paper(repo: PaperRepository, key: str, title: str, labels: list[str]) -> None:
    """Add a paper whose labels exist in the registry, so they are applied."""
    for label in labels:
        repo.labels.create_label(label)
    _add_paper(repo, _labelled_record(key, title, labels))


def test_search_with_only_fts_operators_returns_empty(tmp_path: Path) -> None:
    """A query made only of FTS5 operators matches nothing and must not raise.

    ``_sanitize_fts_query`` strips ``* ( ) ~ + - ^ "``, leaving an empty string,
    and ``MATCH ''`` is an fts5 syntax error.  The index answers an empty page so
    the caller never falls back to the full filesystem scan.
    """
    repo = _make_repo(tmp_path)
    _add_paper(repo, _make_entry("doe_2024_demo", "Demo paper", "Doe, Jane", "2024"))
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(query="demo")
    assert total == 1
    assert [row["key"] for row in rows] == ["doe_2024_demo"]

    for query in ["*", "(", ")", "-", "+", "~", "^", '"', "* - ( "]:
        assert repo.db_index.search(query=query) == ([], 0), query

    # Whitespace carries no term at all: treat it as "no query" (the same thing
    # the filesystem path does) instead of erroring or returning nothing.
    rows, total = repo.db_index.search(query="   ")
    assert total == 1


def test_label_filter_treats_wildcards_literally(tmp_path: Path) -> None:
    """``_`` and ``%`` inside a label are literal, not LIKE wildcards."""
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_underscore", "Underscore", ["cell_biology"])
    _add_labelled_paper(repo, "k_letterx", "Letter X", ["cellXbiology"])
    _add_labelled_paper(repo, "k_percent", "Percent", ["100%drug"])
    repo.db_index.rebuild(repo)

    def keys(**kwargs) -> set[str]:
        rows, _total = repo.db_index.search(limit=10, **kwargs)
        return {row["key"] for row in rows}

    assert keys(label="cell_biology") == {"k_underscore"}
    assert keys(label="cellXbiology") == {"k_letterx"}
    assert keys(label="100%drug") == {"k_percent"}
    assert keys(label="100Xdrug") == set()


def test_label_filter_include_sub_matches_only_descendants(tmp_path: Path) -> None:
    """``label_include_sub`` selects the label and its sub-paths, nothing else."""
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_parent", "Parent", ["ai"])
    _add_labelled_paper(repo, "k_child", "Child", ["ai/nlp"])
    _add_labelled_paper(repo, "k_lookalike", "Lookalike", ["aib"])
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(label="ai", label_include_sub=True, limit=10)
    assert total == 2
    assert {row["key"] for row in rows} == {"k_parent", "k_child"}


def test_search_restricts_to_explicit_keys(tmp_path: Path) -> None:
    """``keys`` narrows the result set to exactly the given paper keys."""
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_one", "One", ["a"])
    _add_labelled_paper(repo, "k_two", "Two", ["b"])
    repo.db_index.rebuild(repo)

    rows, total = repo.db_index.search(keys={"k_two"}, limit=10)
    assert total == 1
    assert [row["key"] for row in rows] == ["k_two"]

    rows, total = repo.db_index.search(keys={"k_missing"}, limit=10)
    assert (rows, total) == ([], 0)

    # An empty set is a real restriction (no paper matches), not "no filter".
    rows, total = repo.db_index.search(keys=set(), limit=10)
    assert (rows, total) == ([], 0)


def test_ensure_index_rebuilds_when_labels_json_changed_outside_the_app(
    tmp_path: Path,
) -> None:
    """A stale ``labels`` column in the index must be detected, not served."""
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_one", "One", ["a"])
    repo.db_index.rebuild(repo)

    # A fresh instance on a consistent index needs no rebuild.
    assert PaperDbIndex(repo.root).ensure_index(repo) is False

    # An external script drops the association without touching the index.
    labels_file = repo.root / "labels.json"
    labels_file.write_text(
        json.dumps({"labels": ["a"], "paper_labels": {}}), encoding="utf-8"
    )

    assert PaperDbIndex(repo.root).ensure_index(repo) is True


def test_ensure_index_rebuilds_when_a_label_was_renamed_outside_the_app(
    tmp_path: Path,
) -> None:
    """Renaming a label externally keeps the paper count but changes the column."""
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_one", "One", ["a"])
    repo.db_index.rebuild(repo)

    labels_file = repo.root / "labels.json"
    labels_file.write_text(
        json.dumps({"labels": ["b"], "paper_labels": {"k_one": ["b"]}}),
        encoding="utf-8",
    )

    assert PaperDbIndex(repo.root).ensure_index(repo) is True


def test_ensure_index_survives_a_corrupt_labels_json(tmp_path: Path) -> None:
    """A broken labels.json must not fail startup nor loop on rebuilds.

    The label endpoints report the corruption; the index check just skips its
    comparison and keeps serving what it has.
    """
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_one", "One", ["a"])
    repo.db_index.rebuild(repo)
    (repo.root / "labels.json").write_text("{not json", encoding="utf-8")

    assert PaperDbIndex(repo.root).ensure_index(repo) is False


def test_calendar_counts_label_filter_treats_wildcards_literally(
    tmp_path: Path,
) -> None:
    """The calendar's label filter escapes LIKE metacharacters too."""
    repo = _make_repo(tmp_path)
    _add_labelled_paper(repo, "k_underscore", "Underscore", ["cell_biology"])
    _add_labelled_paper(repo, "k_letterx", "Letter X", ["cellXbiology"])
    repo.db_index.rebuild(repo)

    assert sum(repo.db_index.calendar_counts(label="cell_biology").values()) == 1
    assert sum(repo.db_index.calendar_counts(label="cellXbiology").values()) == 1


def test_text_filters_treat_wildcards_literally(tmp_path: Path) -> None:
    """Author/title substring filters escape ``_`` instead of matching any char."""
    repo = _make_repo(tmp_path)
    repo.save_fields(
        "k_underscore",
        "article",
        {"title": "a_b study", "author": "Doe, Jane", "year": "2024"},
    )
    repo.save_fields(
        "k_letterx",
        "article",
        {"title": "aXb study", "author": "Doe, Jane", "year": "2024"},
    )
    repo.db_index.rebuild(repo)

    rows, _total = repo.db_index.search(title="a_b", limit=10)
    assert [row["key"] for row in rows] == ["k_underscore"]


def test_rebuild_indexes_all_associated_urls(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _add_paper(repo, _make_entry("k1", "Paper", "Smith", "2024"))
    assert repo.set_urls(
        "k1", ["https://example.org/a", "https://example.org/b"]
    )
    db = PaperDbIndex(repo.root)
    db.rebuild(repo)

    rows = db.identifier_rows()
    by_key = {row["key"]: row for row in rows}
    assert by_key["k1"]["urls"] == [
        "https://example.org/a",
        "https://example.org/b",
    ]
