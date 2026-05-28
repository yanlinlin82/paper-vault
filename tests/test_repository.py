from pathlib import Path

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

    # Restore — should become you2026-1
    restore_result = repo.restore_paper("you2026")
    assert restore_result == "you2026-1"
    _assert_trashed_count(repo, 0)

    # Both papers loadable, both bib keys match their directories
    _assert_can_load_and_search(repo, "you2026")
    _assert_can_load_and_search(repo, "you2026-1")
    _assert_bib_key_matches(repo, "you2026")
    _assert_bib_key_matches(repo, "you2026-1")

    # Keys must be unique
    papers = list(repo.iter_records())
    keys = [p.key for p in papers]
    assert len(keys) == len(set(keys)), f"Duplicate keys found: {keys}"


def test_trash_twice_and_restore_both(tmp_path: Path) -> None:
    """
    Trash the same paper twice (second copy lands in abc-1 dir),
    then restore both.  Each restored paper must have a unique bib key
    matching its directory.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "First", "A", "2024"))

    # First trash → trash/abc/
    repo.trash_paper("abc")
    _assert_bib_key_matches(repo, "abc", in_trash=True)

    # Re-create and trash again → trash/abc-1/
    repo.save_entry(_make_entry("abc", "Second", "A", "2025"))
    result2 = repo.trash_paper("abc")
    assert result2 == "abc-1"
    _assert_trashed_count(repo, 2)
    # The second trashed copy has bib key "abc" but directory "abc-1"
    bib_key = _read_bib_key(repo, "abc-1", in_trash=True)
    assert bib_key == "abc"  # directory != bib key before restore

    # Restore first copy (by bib key) → should become abc or abc-?
    r1 = repo.restore_paper("abc")
    assert r1 is not None
    _assert_bib_key_matches(repo, r1)

    # Restore second copy (by bib key) → should find abc-1 dir
    r2 = repo.restore_paper("abc")
    assert r2 is not None
    assert r2 != r1, f"restored keys must differ: {r1} vs {r2}"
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
    (e.g. directory "abc-1", bib key "abc"), restore_paper should
    accept the directory key and produce a matching bib key.
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Paper", "B", "2024"))

    # Trash twice so the second copy goes to abc-1/
    repo.trash_paper("abc")
    repo.save_entry(_make_entry("abc", "Paper 2", "B", "2025"))
    repo.trash_paper("abc")
    _assert_trashed_count(repo, 2)

    # Restore using the directory key "abc-1"
    result = repo.restore_paper("abc-1")
    assert result is not None
    assert "abc-1" in result  # could be abc-1 or abc-1-1 etc.
    _assert_bib_key_matches(repo, result)
    _assert_can_load_and_search(repo, result)


def test_restore_with_multiple_library_conflicts(tmp_path: Path) -> None:
    """
    Restore when library already has the original key AND the -1
    variant. The restored key should auto-advance to -2 (or beyond).
    """
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("abc", "Orig", "C", "2020"))
    repo.trash_paper("abc")

    # Library gets abc and abc-1
    repo.save_entry(_make_entry("abc", "V1", "C", "2021"))
    repo.save_entry(_make_entry("abc-1", "V2", "C", "2022"))

    result = repo.restore_paper("abc")
    assert result == "abc-2"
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
    result1 = repo._resolve_trash_key_by_bib_key("abc")
    assert result1 is not None
    result2 = repo._resolve_trash_key_by_bib_key("abc")
    assert result2 is not None
    # The helper returns the first match; at least one should be "abc"
    assert "abc" in (result1, result2)

    # Non-existent key returns None
    assert repo._resolve_trash_key_by_bib_key("zzz") is None


def test_trash_and_restore_preserves_attachments(tmp_path: Path) -> None:
    """Attachments follow the paper through trash and restore."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("abc", "Paper", "E", "2024"))

    src = tmp_path / "paper.pdf"
    src.write_bytes(b"important content")
    repo.attach_file("abc", src)

    # Trash
    repo.trash_paper("abc")
    # Attachment should be in trash
    trash_attach = repo.trash_dir / "abc" / "attachments" / "paper.pdf"
    assert trash_attach.exists()
    assert trash_attach.read_bytes() == b"important content"

    # Restore (no conflict)
    repo.restore_paper("abc")
    # Attachment back in library
    attach = repo.attachments_dir("abc") / "paper.pdf"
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
    assert result == "roundtrip-1"
    _assert_bib_key_matches(repo, "roundtrip")
    _assert_bib_key_matches(repo, "roundtrip-1")

    # Step 4: trash the restored paper, restore again
    repo.trash_paper("roundtrip-1")
    _assert_bib_key_matches(repo, "roundtrip-1", in_trash=True)

    repo.restore_paper("roundtrip-1")
    _assert_bib_key_matches(repo, "roundtrip-1")

    # All keys unique
    keys = [p.key for p in repo.iter_records()]
    assert len(keys) == len(set(keys)), f"Duplicate keys: {keys}"
