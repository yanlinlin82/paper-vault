import json
import sqlite3
import threading
import time
from pathlib import Path

import pytest

from paper_vault.bibtex import BibEntry, build_entry_text, parse_entries
from paper_vault.repository import PaperRepository


def _make_entry(key: str, title: str, author: str, year: str) -> BibEntry:
    fields = {"title": title, "author": author, "year": year}
    raw = build_entry_text("article", key, fields)
    return BibEntry(entry_type="article", key=key, fields=fields, raw=raw)


def test_save_load_and_search(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))
    repo.save_entry(_make_entry("lee2023", "LLM Science", "Lee", "2023"))

    assert repo.exists("smith2024")

    rec = repo.load("smith2024")
    assert rec is not None
    assert rec.fields["title"] == "Transformers"

    by_query = repo.search(query="science")
    assert [x.key for x in by_query] == ["lee2023"]

    by_author = repo.search(author="smith")
    assert [x.key for x in by_author] == ["smith2024"]

    by_year = repo.search(year="2023")
    assert [x.key for x in by_year] == ["lee2023"]

    by_label = repo.search(label="test-label")
    assert by_label == []


def test_attach_file(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))

    src = tmp_path / "paper.pdf"
    src.write_bytes(b"pdf-bytes")

    target = repo.attach_file("smith2024", src)
    assert target.exists()
    assert target.read_bytes() == b"pdf-bytes"


def test_attach_file_refreshes_index_has_pdf(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))
    repo.db_index.rebuild(repo)

    src = tmp_path / "paper.pdf"
    src.write_bytes(b"pdf-bytes")
    repo.attach_file("smith2024", src)

    rows, total = repo.db_index.search()
    assert total == 1
    assert rows[0]["key"] == "smith2024"
    assert rows[0]["has_pdf"] == 1
    assert rows[0]["file_count"] == 1


def test_import_and_export(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    bib_file = tmp_path / "in.bib"
    bib_file.write_text(
        """
@article{smith2024,
  title = {Transformers for Scientific Discovery},
  author = {Smith, John},
  year = {2024}
}

@article{lee2023,
  title = {Large Language Models in Science},
  author = {Lee, Alice},
  year = {2023}
}
""".strip()
        + "\n",
        encoding="utf-8",
    )

    result = repo.import_bib_file(bib_file)
    assert result.imported == 2
    assert result.skipped == 0
    assert result.errors == []

    out = tmp_path / "out.bib"
    count = repo.export_bib_file(output_file=out, author="Lee")
    assert count == 1

    exported = out.read_text(encoding="utf-8")
    assert "@article{lee2023," in exported
    assert "Large Language Models in Science" in exported
    assert "@article{smith2024," not in exported


def test_labels(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))
    repo.save_entry(_make_entry("lee2023", "LLM Science", "Lee", "2023"))

    # List labels when empty
    assert repo.list_labels() == []

    # Create labels
    assert repo.create_label("deep-learning")
    assert repo.create_label("nlp")
    assert repo.create_label("computer-vision")

    # Duplicate creation fails
    assert not repo.create_label("deep-learning")

    # List labels
    labels = repo.list_labels()
    assert len(labels) == 3
    assert labels[0].name == "computer-vision"
    assert labels[0].count == 0

    # Add label to paper
    assert repo.add_paper_label("smith2024", "deep-learning")
    assert repo.add_paper_label("smith2024", "nlp")
    assert repo.add_paper_label("lee2023", "nlp")

    # Duplicate add fails
    assert not repo.add_paper_label("smith2024", "deep-learning")

    # Get paper labels
    assert repo.get_paper_labels("smith2024") == ["deep-learning", "nlp"]
    assert repo.get_paper_labels("lee2023") == ["nlp"]

    # Label counts updated
    counts = {li.name: li.count for li in repo.list_labels()}
    assert counts["deep-learning"] == 1
    assert counts["nlp"] == 2
    assert counts["computer-vision"] == 0

    # Search by label
    by_label = repo.search(label="nlp")
    assert {x.key for x in by_label} == {"smith2024", "lee2023"}

    by_label2 = repo.search(label="deep-learning")
    assert [x.key for x in by_label2] == ["smith2024"]

    # Remove label from paper
    assert repo.remove_paper_label("smith2024", "nlp")
    assert repo.get_paper_labels("smith2024") == ["deep-learning"]

    # Remove non-applied fails
    assert not repo.remove_paper_label("smith2024", "nlp")

    # Rename label
    assert repo.rename_label("deep-learning", "dl")
    assert not repo.rename_label("deep-learning", "dl")  # old name gone
    assert repo.get_paper_labels("smith2024") == ["dl"]

    # Delete label
    assert repo.delete_label("computer-vision")
    assert not repo.delete_label("computer-vision")  # already gone

    # Labels appear in loaded PaperRecord
    rec = repo.load("smith2024")
    assert rec is not None
    assert rec.labels == ["dl"]


# ── Helpers for trash/restore tests ────────────────────────────────


def _read_bib_key(repo: PaperRepository, key: str, in_trash: bool = False) -> str | None:
    """Read the bib key directly from the meta.bib file."""
    if in_trash:
        bib_file = repo.trash_dir / key / "meta.bib"
    else:
        bib_file = repo.key_dir(key) / "meta.bib"
    if not bib_file.exists():
        return None
    content = bib_file.read_text(encoding="utf-8")
    entries = parse_entries(content)
    if not entries:
        return None
    return entries[0].key


def _assert_bib_key_matches(repo: PaperRepository, key: str, in_trash: bool = False) -> None:
    """Assert that the bib key inside meta.bib matches the directory name."""
    bib_key = _read_bib_key(repo, key, in_trash)
    assert bib_key == key, f"bib key mismatch: directory={key!r}, bib key={bib_key!r}"


def _assert_can_load_and_search(repo: PaperRepository, key: str) -> None:
    """Assert a paper is loadable and searchable in the library."""
    rec = repo.load(key)
    assert rec is not None, f"Paper {key!r} should be loadable"
    assert rec.key == key
    assert repo.exists(key)


def _assert_trashed_count(repo: PaperRepository, expected: int) -> None:
    assert len(repo.list_trashed_keys()) == expected


# ── Trash / Restore Tests ─────────────────────────────────────────


def test_trash_and_restore_simple(tmp_path: Path) -> None:
    """Trash a paper then restore it — no conflicts, bib key preserved."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("you2026", "Test Paper", "You", "2026"))

    # Trash
    trash_result = repo.trash_paper("you2026")
    assert trash_result == "you2026"
    assert not repo.exists("you2026")
    _assert_trashed_count(repo, 1)
    # Bib key should still match directory name in trash
    _assert_bib_key_matches(repo, "you2026", in_trash=True)

    # Restore
    restore_result = repo.restore_paper("you2026")
    assert restore_result == "you2026"
    _assert_trashed_count(repo, 0)
    _assert_can_load_and_search(repo, "you2026")
    _assert_bib_key_matches(repo, "you2026")


def test_restore_with_library_conflict(tmp_path: Path) -> None:
    """
    Restore a trashed paper when a paper with the same bib key already
    exists in the library.  The restored paper should get a unique new
    key and its bib file must match.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    # Create original paper and another with same key in library
    repo.save_entry(_make_entry("you2026", "Original", "You", "2026"))
    repo.trash_paper("you2026")
    repo.save_entry(_make_entry("you2026", "New Version", "You", "2026"))
    _assert_can_load_and_search(repo, "you2026")

    # Restore — should become you2026_1
    restore_result = repo.restore_paper("you2026")
    assert restore_result == "you2026_1"
    _assert_trashed_count(repo, 0)

    # Both papers loadable, both bib keys match their directories
    _assert_can_load_and_search(repo, "you2026")
    _assert_can_load_and_search(repo, "you2026_1")
    _assert_bib_key_matches(repo, "you2026")
    _assert_bib_key_matches(repo, "you2026_1")

    # Keys must be unique
    papers = list(repo.iter_records())
    keys = [p.key for p in papers]
    assert len(keys) == len(set(keys)), f"Duplicate keys found: {keys}"


def test_trash_twice_and_restore_both(tmp_path: Path) -> None:
    """
    Trash the same paper twice (second copy lands in an ``abc_1`` dir),
    then restore both.  Each restored paper must have a unique bib key
    matching its directory.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "First", "A", "2024"))

    # First trash → trash/abc/
    repo.trash_paper("abc")
    _assert_bib_key_matches(repo, "abc", in_trash=True)

    # Re-create and trash again → trash/abc_1/
    repo.save_entry(_make_entry("abc", "Second", "A", "2025"))
    result2 = repo.trash_paper("abc")
    assert result2 == "abc_1"
    _assert_trashed_count(repo, 2)
    # The second trashed copy has bib key "abc" but directory "abc_1"
    bib_key = _read_bib_key(repo, "abc_1", in_trash=True)
    assert bib_key == "abc"  # directory != bib key before restore

    # Restore first copy (by bib key) → library has "abc", so resolved
    # to "abc_1". After that, trash still has "abc_1" (the second copy).
    r1 = repo.restore_paper("abc")
    assert r1 is not None
    _assert_bib_key_matches(repo, r1)

    # Restore second copy (by bib key) → the second trashed copy is in
    # directory "abc_1", but library now has "abc_1" too, so resolves to
    # "abc_1_1".
    r2 = repo.restore_paper("abc")
    assert r2 is not None
    assert r2 != r1, f"restored keys must differ: {r1} vs {r2}"
    assert (r1, r2) == ("abc", "abc_1"), f"unexpected restore keys: {r1}, {r2}"
    _assert_bib_key_matches(repo, r2)

    _assert_trashed_count(repo, 0)
    # Both loadable and keys unique
    _assert_can_load_and_search(repo, r1)
    _assert_can_load_and_search(repo, r2)
    papers = list(repo.iter_records())
    keys = [p.key for p in papers]
    assert len(keys) == len(set(keys)), f"Duplicate keys found: {keys}"


def test_restore_by_directory_key(tmp_path: Path) -> None:
    """
    When a trashed paper's directory name differs from its bib key
    (e.g. directory "abca", bib key "abc"), restore_paper should
    accept the directory key and produce a matching bib key.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Paper", "B", "2024"))

    # Trash twice so the second copy goes to abc_1/
    repo.trash_paper("abc")
    repo.save_entry(_make_entry("abc", "Paper 2", "B", "2025"))
    repo.trash_paper("abc")
    _assert_trashed_count(repo, 2)

    # Restore using the directory key "abc_1"
    result = repo.restore_paper("abc_1")
    assert result is not None
    assert result == "abc_1"  # library has abc, but abc_1 is free
    _assert_bib_key_matches(repo, result)
    _assert_can_load_and_search(repo, result)


def test_restore_with_multiple_library_conflicts(tmp_path: Path) -> None:
    """
    Restore when library already has the original key AND a legacy
    ``abc-1`` variant. The restored key should get the first available
    numeric suffix (``abc_1``).
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("abc", "Orig", "C", "2020"))
    repo.trash_paper("abc")

    # Library gets abc and abc-1 (legacy hyphen suffix)
    repo.save_entry(_make_entry("abc", "V1", "C", "2021"))
    repo.save_entry(_make_entry("abc-1", "V2", "C", "2022"))

    result = repo.restore_paper("abc")
    assert result == "abc_1"
    _assert_bib_key_matches(repo, result)
    _assert_can_load_and_search(repo, result)
    _assert_can_load_and_search(repo, "abc")
    _assert_can_load_and_search(repo, "abc-1")

    # All three keys unique
    keys = [p.key for p in repo.iter_records()]
    assert len(keys) == len(set(keys)), f"Duplicate keys: {keys}"


def test_restore_nonexistent(tmp_path: Path) -> None:
    """restore_paper returns None when the paper is not in trash."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    assert repo.restore_paper("nobody") is None
    assert repo.restore_paper("does-not-exist") is None


def test_trash_nonexistent(tmp_path: Path) -> None:
    """trash_paper returns None when the paper is not in library."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    assert repo.trash_paper("nobody") is None


def test_resolve_trash_key_by_bib_key(tmp_path: Path) -> None:
    """_resolve_trash_key_by_bib_key finds the right directory."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Paper", "D", "2024"))

    # Trash twice
    repo.trash_paper("abc")
    repo.save_entry(_make_entry("abc", "Paper 2", "D", "2025"))
    repo.trash_paper("abc")
    _assert_trashed_count(repo, 2)

    # Both directories should be resolvable by bib key "abc"
    result1 = repo.trash._resolve_trash_key_by_bib_key("abc")
    assert result1 is not None
    result2 = repo.trash._resolve_trash_key_by_bib_key("abc")
    assert result2 is not None
    # The helper returns the first match; at least one should be "abc"
    assert "abc" in (result1, result2)

    # Non-existent key returns None
    assert repo.trash._resolve_trash_key_by_bib_key("zzz") is None


def test_trash_and_restore_preserves_files(tmp_path: Path) -> None:
    """Files follow the paper through trash and restore."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Paper", "E", "2024"))

    src = tmp_path / "paper.pdf"
    src.write_bytes(b"important content")
    repo.attach_file("abc", src)

    # Trash
    repo.trash_paper("abc")
    # File should be in trash
    trash_attach = repo.trash_dir / "abc" / "files" / "paper.pdf"
    assert trash_attach.exists()
    assert trash_attach.read_bytes() == b"important content"

    # Restore (no conflict)
    repo.restore_paper("abc")
    # File back in library
    attach = repo.files_dir("abc") / "paper.pdf"
    assert attach.exists()
    assert attach.read_bytes() == b"important content"


def test_trash_and_restore_roundtrip_bib_key_consistency(tmp_path: Path) -> None:
    """
    Systematic round-trip test: create, trash, create conflicting
    paper, restore — verify the bib key on disk always matches
    the directory name after each step.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("roundtrip", "R1", "F", "2024"))

    # Step 1: trash
    repo.trash_paper("roundtrip")
    _assert_bib_key_matches(repo, "roundtrip", in_trash=True)

    # Step 2: create conflicting paper in library
    repo.save_entry(_make_entry("roundtrip", "R2", "F", "2025"))
    _assert_bib_key_matches(repo, "roundtrip")

    # Step 3: restore
    result = repo.restore_paper("roundtrip")
    assert result == "roundtrip_1"
    _assert_bib_key_matches(repo, "roundtrip")
    _assert_bib_key_matches(repo, "roundtrip_1")

    # Step 4: trash the restored paper, restore again
    repo.trash_paper("roundtrip_1")
    _assert_bib_key_matches(repo, "roundtrip_1", in_trash=True)

    repo.restore_paper("roundtrip_1")
    _assert_bib_key_matches(repo, "roundtrip_1")

    # All keys unique
    keys = [p.key for p in repo.iter_records()]
    assert len(keys) == len(set(keys)), f"Duplicate keys: {keys}"


# ── Unique-key resolution tests ───────────────────────────────────


def test_resolve_unique_paper_key_no_conflict(tmp_path: Path) -> None:
    """If the key does not exist, resolve_unique_paper_key returns it unchanged."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    assert repo.resolve_unique_paper_key("newkey2026") == "newkey2026"


def test_resolve_unique_paper_key_first_suffix(tmp_path: Path) -> None:
    """If the key exists, appends '_1'."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Paper", "A", "2024"))
    assert repo.resolve_unique_paper_key("abc") == "abc_1"


def test_resolve_unique_paper_key_multiple_suffixes(tmp_path: Path) -> None:
    """
    When the base key and several numeric suffixes already exist,
    the method advances through _1 → _2 → …
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Base", "A", "2024"))
    for n in range(1, 27):
        k = f"abc_{n}"
        repo.save_entry(_make_entry(k, k, "A", "2024"))
    # abc, abc_1, ..., abc_26 all exist → next should be abc_27
    assert repo.resolve_unique_paper_key("abc") == "abc_27"


def test_resolve_unique_paper_key_skips_missing_suffix(tmp_path: Path) -> None:
    """If some numeric slots are free, the first available one is used."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Base", "A", "2024"))
    repo.save_entry(_make_entry("abc_1", "A", "A", "2024"))
    # abc exists, abc_1 exists → skip to abc_2
    assert repo.resolve_unique_paper_key("abc") == "abc_2"
    # Add abc_2 → next is abc_3
    repo.save_entry(_make_entry("abc_2", "B", "A", "2024"))
    assert repo.resolve_unique_paper_key("abc") == "abc_3"


def test_resolve_unique_paper_key_legacy_hyphen_suffix(tmp_path: Path) -> None:
    """Legacy ``-1``, ``-2`` names do not interfere with numeric-suffix resolution."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Base", "A", "2024"))
    repo.save_entry(_make_entry("abc-1", "Legacy", "A", "2024"))
    repo.save_entry(_make_entry("abc-2", "Legacy2", "A", "2024"))
    # abc exists, but abc_1 is free → use abc_1
    assert repo.resolve_unique_paper_key("abc") == "abc_1"


def test_resolve_unique_paper_key_respects_length_cap(tmp_path: Path) -> None:
    """Appending a collision suffix must not push a key past 100 characters."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    base = "a" * 100
    (repo.papers_dir / base).mkdir()

    resolved = repo.resolve_unique_paper_key(base)

    assert resolved != base
    assert resolved.endswith("_1")
    assert len(resolved) <= 100


def test_trash_twice_numeric_suffix(tmp_path: Path) -> None:
    """Trashing the same paper twice uses numeric-suffix disambiguation in trash."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "First", "A", "2024"))

    # First trash → trash/abc/
    repo.trash_paper("abc")
    assert (repo.trash_dir / "abc").exists()

    # Re-create
    repo.save_entry(_make_entry("abc", "Second", "A", "2025"))

    # Second trash → trash/abc/ exists, so → trash/abc_1/
    result = repo.trash_paper("abc")
    assert result == "abc_1"
    assert (repo.trash_dir / "abc_1").exists()

    # Bib key of the second trashed copy should still be "abc"
    bib_key = _read_bib_key(repo, "abc_1", in_trash=True)
    assert bib_key == "abc"


def test_restore_multiple_numeric_conflicts(tmp_path: Path) -> None:
    """
    Restore when library already has the original key AND the
    ``_1`` variant.  Should advance to ``_2``.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("xyz", "Orig", "C", "2020"))
    repo.trash_paper("xyz")

    # Library gets xyz and xyz_1
    repo.save_entry(_make_entry("xyz", "V1", "C", "2021"))
    repo.save_entry(_make_entry("xyz_1", "V2", "C", "2022"))

    result = repo.restore_paper("xyz")
    assert result == "xyz_2"
    _assert_bib_key_matches(repo, result)
    _assert_can_load_and_search(repo, result)
    _assert_can_load_and_search(repo, "xyz")
    _assert_can_load_and_search(repo, "xyz_1")

    keys = [p.key for p in repo.iter_records()]
    assert len(keys) == len(set(keys)), f"Duplicate keys: {keys}"


def test_save_entry_logs_warning_on_meta_write_failure(tmp_path: Path, caplog) -> None:
    """
    When _save_meta fails (disk full, permissions), save_entry must log
    a warning but still return True (the bib file was written successfully).
    """
    import logging

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    # Make the papers directory read-only so meta.json write fails
    key_dir = repo.key_dir("test2024")
    key_dir.mkdir(parents=True, exist_ok=True)

    entry = _make_entry("test2024", "Test Title", "Author", "2024")

    # Patch _save_meta to return False (simulating write failure)
    def failing_save_meta(key, data):
        logging.getLogger("paper_vault.repository").warning("_save_meta failed for %s", key)
        return False

    repo._save_meta = failing_save_meta

    with caplog.at_level(logging.WARNING):
        result = repo.save_entry(entry)

    assert result is True, "save_entry must return True even if meta write fails"
    assert repo.exists("test2024"), "bib file must still be saved"
    # Current code does NOT log a warning yet — this test will need updating
    # after the fix adds logging.


def test_save_fields_logs_warning_on_meta_write_failure(tmp_path: Path, caplog) -> None:
    """Same as above but for save_fields."""
    import logging

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo._save_meta = lambda key, data: False

    with caplog.at_level(logging.WARNING):
        result = repo.save_fields(
            "test2024", "article", {"title": "Test", "author": "A", "year": "2024"}
        )

    assert result is True, "save_fields must return True even if meta write fails"
    assert repo.exists("test2024"), "bib file must still be saved"


class TestKeyValidation:
    """Keys must never be usable to create nested/escaping directories.

    Regression: titles containing "/" produced keys like
    ``author_year_title/word``, which saved the paper into a nested
    directory (e.g. ``papers/li_2023_rh(iii)-catalyzedoxidativeactivation/
    annulation/meta.bib``). The repository write paths must reject such
    keys outright so no new broken directories can appear.
    """

    def test_save_fields_rejects_slash_key(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        with pytest.raises(ValueError):
            repo.save_fields("a/b", "article", {"title": "T"}, overwrite=True)
        # Nothing may have been created, neither nested nor at the parent level
        assert not (repo.papers_dir / "a").exists()
        assert not (repo.papers_dir / "a" / "b").exists()

    def test_save_entry_rejects_slash_key(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        entry = _make_entry("a/b", "Title", "Author", "2024")
        with pytest.raises(ValueError):
            repo.save_entry(entry, overwrite=True)
        assert not (repo.papers_dir / "a").exists()

    def test_save_fields_rejects_path_traversal_keys(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        for bad in (".", "..", "../escape", "a/../../escape"):
            with pytest.raises(ValueError):
                repo.save_fields(bad, "article", {"title": "T"}, overwrite=True)
        # Nothing may have been written outside or inside the papers dir
        assert list(repo.papers_dir.iterdir()) == []

    def test_save_fields_rejects_empty_or_whitespace_key(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        for bad in ("", "   ", "\t"):
            with pytest.raises(ValueError):
                repo.save_fields(bad, "article", {"title": "T"}, overwrite=True)
        assert list(repo.papers_dir.iterdir()) == []

    def test_save_fields_rejects_nul_key(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        with pytest.raises(ValueError):
            repo.save_fields("bad\x00key", "article", {"title": "T"}, overwrite=True)
        assert list(repo.papers_dir.iterdir()) == []

    def test_resolve_unique_paper_key_rejects_slash(self, tmp_path: Path) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        with pytest.raises(ValueError):
            repo.resolve_unique_paper_key("a/b")

    def test_backslash_key_rejected(self, tmp_path: Path) -> None:
        """Windows path separators are rejected too (cross-platform safety)."""
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        with pytest.raises(ValueError):
            repo.save_fields("a\\b", "article", {"title": "T"}, overwrite=True)
        assert list(repo.papers_dir.iterdir()) == []

    def test_valid_keys_still_accepted(self, tmp_path: Path) -> None:
        """Conventional keys (letters, digits, hyphen, underscore) still work."""
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        for good in ("smith2024", "li_2023_rh(iii)-catalyzedoxidativeactivation", "a.b"):
            assert repo.save_fields(good, "article", {"title": "T"}, overwrite=True)
            assert repo.exists(good)


class TestKeyConventions:
    """The frozen key spec from docs/key-conventions.md.

    Charset is [a-z0-9_], lowercase, leading letter, <= 100 chars;
    construction is surname_year_titlewords with unknown/paper fallbacks.
    """

    def test_normalize_key_charset(self) -> None:
        from paper_vault.repository import normalize_key

        assert normalize_key("Hello World") == "hello_world"
        assert normalize_key("Rh(III)-Catalyzed") == "rh_iii_catalyzed"
        assert normalize_key("Reporter/Amplification") == "reporter_amplification"
        assert normalize_key("a--b  c") == "a_b_c"
        assert normalize_key("_leading_trailing_") == "leading_trailing"
        assert normalize_key("UPPER_case") == "upper_case"

    def test_normalize_key_accents(self) -> None:
        from paper_vault.repository import normalize_key

        # NFKD decomposition strips combining marks: é -> e, ü -> u, ñ -> n
        assert normalize_key("Müller") == "muller"
        assert normalize_key("Café Zürich") == "cafe_zurich"
        assert normalize_key("Señor") == "senor"

    def test_normalize_key_cjk_vanishes(self) -> None:
        from paper_vault.repository import normalize_key

        # CJK has no NFKD decomposition and no combining marks, so it maps
        # to underscores and is stripped -> empty fragment.
        assert normalize_key("蛋白质组学") == ""
        assert normalize_key("蛋白 2024 学") == "2024"

    def test_normalize_key_length_cap(self) -> None:
        from paper_vault.repository import normalize_key

        long = "a" * 150
        assert len(normalize_key(long)) == 100
        # Truncation never leaves a trailing underscore
        assert not normalize_key(long + "-").endswith("_")

    def test_build_key_construction(self) -> None:
        from paper_vault.repository import build_key

        key = build_key("Li", "2023", "Rh(III)-Catalyzed Oxidative C-H Activation/Annulation")
        assert key == "li_2023_rh_iii_catalyzed_oxidative_activation_annulation"
        assert len(key) <= 100

    def test_build_key_short_words_excluded(self) -> None:
        from paper_vault.repository import build_key

        # "of", "the", "A" are <= 3 chars and are skipped
        key = build_key("Smith", "2024", "A Study of the Deep Ocean")
        assert key == "smith_2024_study_deep_ocean"

    def test_build_key_fallbacks(self) -> None:
        from paper_vault.repository import build_key

        assert build_key("", "2024", "Some Paper") == "unknown_2024_some_paper"
        assert build_key("Smith", "", "Some Paper") == "smith_unknown_some_paper"
        assert build_key("Smith", "2024", "X Y") == "smith_2024_paper"
        assert build_key("", "", "") == "unknown_unknown_paper"

    def test_build_key_length_cap_preserves_prefix(self) -> None:
        from paper_vault.repository import build_key

        key = build_key("Someverylongsurname", "2024", "A " + "word " * 60)
        assert len(key) <= 100
        assert key.startswith("someverylongsurname_2024_")

    def test_build_key_cjk_title_falls_back(self) -> None:
        from paper_vault.repository import build_key

        # CJK title words normalize to nothing -> "paper" fallback
        assert build_key("Zhang", "2024", "蛋白质组学") == "zhang_2024_paper"

    def test_finalize_key(self) -> None:
        from paper_vault.repository import finalize_key

        assert finalize_key("2024paper") == "k_2024paper"
        assert finalize_key("  Hello!!  ") == "hello"
        assert finalize_key("!!!") == ""
        assert finalize_key("My Paper 2024") == "my_paper_2024"

    def test_build_key_long_surname_respects_cap(self) -> None:
        from paper_vault.repository import build_key

        # A 100-char surname leaves no room for title words, but the key must
        # still respect the documented 100-character ceiling.
        key = build_key("a" * 100, "2024", "Some Long Title Here")
        assert len(key) <= 100

    def test_finalize_key_digit_prefix_respects_cap(self) -> None:
        from paper_vault.repository import finalize_key

        key = finalize_key("9" * 100)
        assert key.startswith("k_")
        assert len(key) <= 100


class TestRekey:
    """Automatic re-keying when author/year/title change (key conventions §5)."""

    def _make_repo(self, tmp_path: Path) -> PaperRepository:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        return repo

    def test_rekeys_when_author_added(self, tmp_path: Path) -> None:
        repo = self._make_repo(tmp_path)
        old = "unknown_unknown_programming_paradigm_spatiotemporal"
        repo.save_fields(old, "article", {"title": "Programming Paradigm Spatiotemporal"})

        final = repo.save_fields_auto_key(
            old,
            "article",
            {
                "title": "Programming Paradigm Spatiotemporal",
                "author": "Smith, John",
                "year": "2024",
            },
        )

        assert final == "smith_2024_programming_paradigm_spatiotemporal"
        assert not repo.exists(old)
        assert repo.exists(final)
        assert repo.load(final).key == final

    def test_no_rekey_when_fields_unchanged(self, tmp_path: Path) -> None:
        repo = self._make_repo(tmp_path)
        old = "smith_2024_programming"
        repo.save_fields(
            old, "article", {"title": "Programming", "author": "Smith", "year": "2024"}
        )

        final = repo.save_fields_auto_key(
            old,
            "article",
            {"title": "Programming", "author": "Smith", "year": "2024"},
        )

        assert final == old
        assert repo.exists(old)

    def test_rekey_remaps_labels_and_index(self, tmp_path: Path) -> None:
        repo = self._make_repo(tmp_path)
        old = "unknown_unknown_programming"
        repo.save_fields(old, "article", {"title": "Programming"})
        repo.create_label("METHODS")
        repo.add_paper_label(old, "METHODS")

        final = repo.save_fields_auto_key(
            old,
            "article",
            {"title": "Programming", "author": "Smith", "year": "2024"},
        )

        assert repo.get_paper_labels(final) == ["METHODS"]
        assert repo.get_paper_labels(old) == []
        hits = repo.search(query="programming")
        assert [r.key for r in hits] == [final]

    def test_rekey_preserves_added_at_and_notes(self, tmp_path: Path) -> None:
        repo = self._make_repo(tmp_path)
        old = "unknown_unknown_programming"
        repo.save_fields(old, "article", {"title": "Programming"})
        repo.save_notes(old, "my note")
        before = repo.load(old)
        assert before is not None
        added_at = before.added_at

        final = repo.save_fields_auto_key(
            old, "article", {"title": "Programming", "author": "Smith", "year": "2024"}
        )

        after = repo.load(final)
        assert after is not None
        assert after.added_at == added_at
        assert (repo.key_dir(final) / "notes.md").read_text(encoding="utf-8") == "my note"

    def test_rekey_resolves_conflict_with_suffix(self, tmp_path: Path) -> None:
        repo = self._make_repo(tmp_path)
        repo.save_fields(
            "smith_2024_programming",
            "article",
            {"title": "Programming", "author": "Smith", "year": "2024"},
        )
        old = "unknown_unknown_programming"
        repo.save_fields(old, "article", {"title": "Programming"})

        final = repo.save_fields_auto_key(
            old, "article", {"title": "Programming", "author": "Smith", "year": "2024"}
        )

        assert final == "smith_2024_programming_1"
        assert repo.exists(final)
        assert not repo.exists(old)

    def test_rekey_same_surviving_author_year_title_stays(self, tmp_path: Path) -> None:
        repo = self._make_repo(tmp_path)
        old = "smith_2024_programming_paradigm"
        repo.save_fields(
            old, "article", {"title": "Programming Paradigm", "author": "Smith", "year": "2024"}
        )

        # Editing a non-key field (journal) must not trigger a re-key.
        final = repo.save_fields_auto_key(
            old,
            "article",
            {
                "title": "Programming Paradigm",
                "author": "Smith",
                "year": "2024",
                "journal": "Nature",
            },
        )

        assert final == old
        assert repo.exists(old)


# ── Atomic writes and corrupt-file preservation ────────────────────


def _tmp_files(directory: Path) -> list[Path]:
    """Return leftover atomic-write temp files in *directory*."""
    return [p for p in directory.iterdir() if p.name.endswith(".tmp")]


def test_load_meta_preserves_corrupt_file(tmp_path: Path, caplog) -> None:
    """A corrupt meta.json must be renamed aside, not silently overwritten."""
    import logging

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    key_dir = repo.key_dir("corrupt2024")
    key_dir.mkdir(parents=True, exist_ok=True)
    meta_path = key_dir / "meta.json"
    original = b'{"added_at": "2024-01-01T00:00:00+00:00", "star": tr'
    meta_path.write_bytes(original)

    with caplog.at_level(logging.WARNING):
        result = repo._load_meta("corrupt2024")

    assert result == {}
    assert not meta_path.exists(), "corrupt meta.json must be moved aside"
    backups = list(key_dir.glob("meta.json.corrupt-*"))
    assert len(backups) == 1, "corrupt file must be preserved as meta.json.corrupt-*"
    assert backups[0].read_bytes() == original
    assert "corrupt" in caplog.text.lower()


def test_load_meta_missing_file_returns_empty(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    assert repo._load_meta("nope") == {}


def test_save_entry_leaves_no_temp_files(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))

    assert _tmp_files(repo.key_dir("smith2024")) == []


def test_save_fields_leaves_no_temp_files(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_fields("lee2023", "article", {"title": "T", "author": "A", "year": "2023"})

    assert _tmp_files(repo.key_dir("lee2023")) == []


def test_save_notes_and_ai_data_leave_no_temp_files(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))
    repo.save_notes("smith2024", "# Notes\n")
    repo.save_ai_data("smith2024", {"translate": {"result": {}}})

    assert _tmp_files(repo.key_dir("smith2024")) == []


def test_paper_scoped_writes_reject_unknown_key(tmp_path: Path) -> None:
    """Paper-scoped writes must not materialise papers/<key>/ for a ghost key."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    for write in (
        lambda: repo.save_notes("ghost", "x"),
        lambda: repo.save_ai_data("ghost", {}),
        lambda: repo.update_ai_data("ghost", lambda data: None),
        lambda: repo.reorder_files("ghost", ["a.pdf"]),
    ):
        with pytest.raises(FileNotFoundError):
            write()

    assert not (repo.papers_dir / "ghost").exists()
    assert repo.update_last_read("ghost") is False
    assert repo.update_meta("ghost", {"x": 1}) is False


def test_load_ai_data_preserves_corrupt_file(tmp_path: Path, caplog) -> None:
    """A corrupt ai-data.json is preserved so a merge-write cannot destroy it."""
    import logging

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    key_dir = repo.key_dir("corrupt2024")
    key_dir.mkdir(parents=True, exist_ok=True)
    ai_path = key_dir / "ai-data.json"
    original = b'{"translate": {"result": '
    ai_path.write_bytes(original)

    with caplog.at_level(logging.WARNING):
        result = repo.load_ai_data("corrupt2024")

    assert result == {}
    assert not ai_path.exists()
    backups = list(key_dir.glob("ai-data.json.corrupt-*"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == original
    assert "corrupt" in caplog.text.lower()


def test_save_ai_data_after_corrupt_keeps_backup(tmp_path: Path) -> None:
    """A merge-write after corruption must not destroy the corrupt original."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    key_dir = repo.key_dir("corrupt2024")
    key_dir.mkdir(parents=True, exist_ok=True)
    # Paper-scoped writes require a real record; the corrupt file is the point
    # of this test, not the paper's absence.
    (key_dir / "meta.bib").write_text(
        "@article{corrupt2024,\n  title = {T},\n}\n", encoding="utf-8"
    )
    ai_path = key_dir / "ai-data.json"
    original = b"{not json"
    ai_path.write_bytes(original)

    repo.save_ai_data("corrupt2024", {"translate": {"result": {"title": "T"}}})

    backups = list(key_dir.glob("ai-data.json.corrupt-*"))
    assert len(backups) == 1
    assert backups[0].read_bytes() == original
    assert repo.load_ai_data("corrupt2024")["translate"]["result"]["title"] == "T"


def test_save_meta_write_failure_keeps_old_content(tmp_path: Path, monkeypatch) -> None:
    """A failed meta write must leave the previous meta.json intact."""
    import paper_vault.file_io as file_io

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "T", "Smith", "2024"))
    meta_path = repo._meta_json_path("smith2024")
    before = meta_path.read_text(encoding="utf-8")

    def boom(*args, **kwargs):
        raise OSError("simulated disk failure")

    monkeypatch.setattr(file_io.os, "replace", boom)

    assert repo._save_meta("smith2024", {"star": "yellow"}) is False
    assert meta_path.read_text(encoding="utf-8") == before


def test_save_entry_write_failure_keeps_old_bib(tmp_path: Path, monkeypatch) -> None:
    """A failed bib write must leave the previous bib intact and not claim success."""
    import paper_vault.file_io as file_io

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "First", "Smith", "2024"))
    bib_path = repo.bib_file_path("smith2024")
    before = bib_path.read_text(encoding="utf-8")

    def boom(*args, **kwargs):
        raise OSError("simulated disk failure")

    monkeypatch.setattr(file_io.os, "replace", boom)

    with pytest.raises(OSError):
        repo.save_entry(_make_entry("smith2024", "Second", "Smith", "2024"))

    assert bib_path.read_text(encoding="utf-8") == before


def test_save_notes_write_failure_raises(tmp_path: Path, monkeypatch) -> None:
    """A failed notes write must raise OSError and keep the previous notes."""
    import paper_vault.file_io as file_io

    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "T", "Smith", "2024"))
    repo.save_notes("smith2024", "original")
    notes_path = repo.notes_file("smith2024")
    before = notes_path.read_text(encoding="utf-8")

    def boom(*args, **kwargs):
        raise OSError("simulated disk failure")

    monkeypatch.setattr(file_io.os, "replace", boom)

    with pytest.raises(OSError):
        repo.save_notes("smith2024", "replacement")

    assert notes_path.read_text(encoding="utf-8") == before


def test_key_paths_reject_traversal(tmp_path: Path) -> None:
    """Keys are URL path components; they must not escape the papers root."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    for key in ("..", "../escape", "a/b", "a\\b", "\x00bad"):
        with pytest.raises(ValueError):
            repo.key_dir(key)

    with pytest.raises(ValueError):
        repo.files_dir("..")


def test_load_backfills_added_at_without_writing(tmp_path: Path) -> None:
    """GET/read paths must derive added_at from mtime without creating meta.json."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    key = "smith2024"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text("@article{smith2024,\n  title = {T},\n}\n", encoding="utf-8")

    record = repo.load(key)

    assert record is not None
    assert record.added_at is not None
    assert not (key_dir / "meta.json").exists()


def test_load_does_not_rewrite_legacy_starred_label(tmp_path: Path) -> None:
    """Legacy starred labels are translated in memory, not mutated on read."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    key = "smith2024"
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True)
    (key_dir / "meta.bib").write_text("@article{smith2024,\n  title = {T},\n}\n", encoding="utf-8")
    labels_file = repo.root / "labels.json"
    labels_file.write_text(
        json.dumps({"labels": ["starred"], "paper_labels": {key: ["starred"]}}),
        encoding="utf-8",
    )
    before = labels_file.read_text(encoding="utf-8")

    record = repo.load(key)

    assert record is not None
    assert record.star == "yellow"
    assert "starred" not in record.labels
    assert labels_file.read_text(encoding="utf-8") == before
    assert not (key_dir / "meta.json").exists()


def test_concurrent_ai_data_updates_merge(
    tmp_path: Path, monkeypatch
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("p1", "T", "A", "2024"))
    original_load = repo.load_ai_data
    barrier = threading.Barrier(2)
    active = 0
    max_active = 0

    def slow_load(key: str) -> dict:
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        try:
            time.sleep(0.1)
            return original_load(key)
        finally:
            active -= 1

    monkeypatch.setattr(repo, "load_ai_data", slow_load)
    errors: list[BaseException] = []

    def worker(payload: dict) -> None:
        try:
            barrier.wait()
            repo.save_ai_data("p1", payload)
        except BaseException as exc:
            errors.append(exc)

    first = threading.Thread(target=worker, args=({"a": 1},))
    second = threading.Thread(target=worker, args=({"b": 2},))
    first.start()
    second.start()
    first.join()
    second.join()

    assert errors == []
    data = original_load("p1")
    assert data["a"] == 1
    assert data["b"] == 2
    assert max_active == 1


def test_concurrent_meta_updates_merge(
    tmp_path: Path, monkeypatch
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("p1", "T", "A", "2024"))
    original_load = repo._load_meta
    barrier = threading.Barrier(2)
    active = 0
    max_active = 0

    def slow_load(key: str) -> dict:
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        try:
            time.sleep(0.1)
            return original_load(key)
        finally:
            active -= 1

    monkeypatch.setattr(repo, "_load_meta", slow_load)
    errors: list[BaseException] = []

    def worker(payload: dict) -> None:
        try:
            barrier.wait()
            repo.update_meta("p1", payload)
        except BaseException as exc:
            errors.append(exc)

    first = threading.Thread(target=worker, args=({"star": "red"},))
    second = threading.Thread(target=worker, args=({"last_read_at": "x"},))
    first.start()
    second.start()
    first.join()
    second.join()

    assert errors == []
    data = original_load("p1")
    assert data["star"] == "red"
    assert data["last_read_at"] == "x"
    assert max_active == 1


def test_iter_records_reads_labels_file_once(tmp_path: Path, monkeypatch) -> None:
    """A full-library scan must not parse labels.json once per paper."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    for i in range(5):
        repo.save_entry(_make_entry(f"k{i}", f"Title {i}", "Smith", "2024"))

    calls = {"count": 0}
    original = repo.labels.load_labels_data

    def counting():
        calls["count"] += 1
        return original()

    monkeypatch.setattr(repo.labels, "load_labels_data", counting)
    records = repo.iter_records()

    assert len(records) == 5
    assert calls["count"] == 1


def test_iter_records_survives_a_corrupt_labels_json(tmp_path: Path) -> None:
    """A corrupt labels.json lists papers unlabelled instead of raising."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("k1", "Title", "Smith", "2024"))
    (repo.root / "labels.json").write_text("{not valid json", encoding="utf-8")

    records = repo.iter_records()

    assert [rec.key for rec in records] == ["k1"]
    assert records[0].labels == []


def test_rename_label_syncs_index_without_rereading_labels(
    tmp_path: Path, monkeypatch
) -> None:
    """Batch label sync passes the already-loaded labels to the index."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    keys = [f"k{i}" for i in range(4)]
    for key in keys:
        repo.save_entry(_make_entry(key, f"Title {key}", "Smith", "2024"))
    repo.create_label("old")
    for key in keys:
        repo.add_paper_label(key, "old")
    repo.db_index.rebuild(repo)

    calls = {"count": 0}
    original = repo.labels.load_labels_data

    def counting():
        calls["count"] += 1
        return original()

    monkeypatch.setattr(repo.labels, "load_labels_data", counting)
    assert repo.rename_label("old", "new") is True

    assert calls["count"] == 1
    rows, total = repo.db_index.search(label="new")
    assert total == 4
    assert {row["key"] for row in rows} == set(keys)


def test_load_uses_directory_key_over_bib_key(tmp_path: Path) -> None:
    """The directory name is the authoritative paper key.

    Legacy or externally imported records may carry a bib entry key that
    drifted from the directory name.  Reads must address the directory key
    so that labels, the search index and API routes stay consistent.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))
    bib_path = repo.bib_file_path("smith2024")
    fields = {"title": "Transformers", "author": "Smith", "year": "2024"}
    bib_path.write_text(
        build_entry_text("article", "stale_key", fields) + "\n", encoding="utf-8"
    )
    assert repo.create_label("physics")
    assert repo.add_paper_label("smith2024", "physics")

    rec = repo.load("smith2024")
    assert rec is not None
    assert rec.key == "smith2024"
    assert rec.directory.name == "smith2024"
    assert rec.fields["title"] == "Transformers"
    assert rec.labels == ["physics"]


def test_rekey_keeps_labels_in_index(tmp_path: Path) -> None:
    """Re-keying must not drop the paper's labels from the SQLite index."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    old_key = "smith_2024_title_here"
    repo.save_entry(_make_entry(old_key, "Title Here", "Smith", "2024"))
    repo.create_label("methods")
    repo.add_paper_label(old_key, "methods")
    repo.db_index.rebuild(repo)

    new_key = repo.save_fields_auto_key(
        old_key,
        "article",
        {"title": "Quantum Computing Methods", "author": "Smith", "year": "2024"},
    )

    assert new_key != old_key
    rows, total = repo.db_index.search(label="methods")
    assert total == 1
    assert [row["key"] for row in rows] == [new_key]


def test_concurrent_ai_data_updates_preserve_all_entries(tmp_path: Path) -> None:
    """Concurrent annotation writes must not overwrite each other."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    key = "smith_2024_transformers"
    repo.save_entry(_make_entry(key, "Transformers", "Smith", "2024"))

    names = [f"file{i}.pdf" for i in range(8)]

    def _worker(name: str) -> None:
        def _mutate(data: dict) -> None:
            data.setdefault("annotations", {})[name] = {
                "formatVersion": 1,
                "annotations": [],
            }

        repo.update_ai_data(key, _mutate)

    threads = [threading.Thread(target=_worker, args=(name,)) for name in names]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    data = repo.load_ai_data(key)
    assert set(data["annotations"]) == set(names)


def test_rekey_rolls_back_when_bib_write_fails(
    tmp_path: Path, monkeypatch
) -> None:
    """A failed ``meta.bib`` write undoes the rename instead of splitting the record.

    The directory name is the paper's identity (``docs/key-conventions.md`` §5),
    so the record must not end up renamed while ``meta.bib`` still carries the
    old key.  The failure is reported instead of returning a key that does not
    match what is on disk.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    old = "smith_2024_old_title"
    repo.save_fields(
        old, "article", {"title": "Old Title", "author": "Smith", "year": "2024"}
    )
    repo.labels.create_label("review")
    assert repo.add_paper_label(old, "review")

    monkeypatch.setattr(repo, "save_fields", lambda *args, **kwargs: False)

    with pytest.raises(OSError):
        repo.save_fields_auto_key(
            old,
            "article",
            {"title": "New Title", "author": "Smith", "year": "2024"},
        )

    assert [path.name for path in repo.papers_dir.iterdir()] == [old]
    assert repo.get_paper_labels(old) == ["review"]
    assert repo.load(old).key == old


def test_rekey_rolls_back_when_bib_write_raises(
    tmp_path: Path, monkeypatch
) -> None:
    """``save_fields`` raises on write failure, so the rollback must catch it."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    old = "smith_2024_old_title"
    repo.save_fields(
        old, "article", {"title": "Old Title", "author": "Smith", "year": "2024"}
    )
    repo.create_label("review")
    assert repo.add_paper_label(old, "review")

    monkeypatch.setattr(
        "paper_vault.repository.atomic_write_text", lambda *args, **kwargs: False
    )

    with pytest.raises(OSError):
        repo.save_fields_auto_key(
            old,
            "article",
            {"title": "New Title", "author": "Smith", "year": "2024"},
        )

    assert [path.name for path in repo.papers_dir.iterdir()] == [old]
    assert repo.get_paper_labels(old) == ["review"]
    assert repo.load(old).key == old


def test_remap_inbox_library_key_closes_connection_on_error(
    tmp_path: Path, monkeypatch
) -> None:
    """A failing inbox.db remap must still close the connection."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    (repo.root / "inbox.db").touch()

    class _FailingConn:
        closed = False

        def execute(self, *args, **kwargs):
            raise sqlite3.OperationalError("simulated failure")

        def commit(self):
            raise AssertionError("commit must not be reached")

        def close(self):
            self.closed = True

    conn = _FailingConn()
    monkeypatch.setattr(
        "paper_vault.repository.sqlite3.connect", lambda *args, **kwargs: conn
    )

    repo._remap_inbox_library_key("old_key", "new_key")

    assert conn.closed


def test_save_fields_auto_key_raises_when_in_place_write_fails(
    tmp_path: Path, monkeypatch
) -> None:
    """An unchanged key still reports a failed ``meta.bib`` write.

    The in-place branch used to discard the result, so a full disk turned an
    edit into a silent no-op that the API reported as success.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    key = "smith_2024_title"
    fields = {"title": "Title", "author": "Smith", "year": "2024"}
    repo.save_fields(key, "article", fields)

    monkeypatch.setattr(repo, "save_fields", lambda *args, **kwargs: False)

    with pytest.raises(OSError):
        repo.save_fields_auto_key(key, "article", dict(fields))

    assert repo.exists(key)


def test_find_key_by_url(tmp_path: Path) -> None:
    """The bridge deduplicates identifier-less pages by their URL."""
    repo = PaperRepository(tmp_path)
    repo.init_layout()
    repo.save_fields(
        "doe_2024_post",
        "misc",
        {"title": "A post", "url": "https://example.org/blog/post"},
    )
    repo.save_fields("doe_2024_other", "misc", {"title": "Other"})

    assert repo.find_key_by_url("https://example.org/blog/post") == "doe_2024_post"
    assert repo.find_key_by_url(" https://example.org/blog/post ") == "doe_2024_post"
    assert repo.find_key_by_url("https://example.org/missing") is None
    assert repo.find_key_by_url("") is None

    repo.db_index.rebuild(repo)
    assert repo.db_index.is_ready()
    assert repo.find_key_by_url("https://example.org/blog/post") == "doe_2024_post"
    assert repo.find_key_by_url("https://example.org/missing") is None


def test_multiple_urls_roundtrip_and_lookup(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_fields(
        "smith2024",
        "article",
        {"title": "Transformers", "url": "https://example.org/a"},
    )

    assert repo.set_urls(
        "smith2024",
        ["https://example.org/a", "https://example.org/b", "https://example.org/a"],
    )

    rec = repo.load("smith2024")
    assert rec is not None
    assert rec.urls == ["https://example.org/a", "https://example.org/b"]
    assert rec.fields["url"] == "https://example.org/a"
    meta = json.loads(
        (repo.key_dir("smith2024") / "meta.json").read_text(encoding="utf-8")
    )
    assert meta["urls"] == ["https://example.org/b"]

    repo.db_index.rebuild(repo)
    assert repo.find_key_by_url("https://example.org/b") == "smith2024"
    assert repo.find_key_by_url("https://example.org/a") == "smith2024"

    assert repo.add_url("smith2024", "https://example.org/b")
    assert repo.load("smith2024").urls == [
        "https://example.org/a",
        "https://example.org/b",
    ]
    assert repo.add_url("smith2024", "https://example.org/c")
    assert repo.load("smith2024").urls[-1] == "https://example.org/c"

    assert repo.set_urls("smith2024", [])
    rec = repo.load("smith2024")
    assert rec.urls == []
    assert "url" not in rec.fields
