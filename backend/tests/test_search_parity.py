"""Parity between the SQLite index and the filesystem fallback.

Both paths must return the same papers for the same filters; the index is only
a cache, so a rebuild or an unavailable index must not change the result set.
"""

from __future__ import annotations

from pathlib import Path

from paper_vault.repository import PaperRepository


def _make_repo(tmp_path: Path) -> PaperRepository:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_fields(
        "a_2024_deep",
        "article",
        {"title": "Deep Learning", "author": "Alice Smith", "year": "2024"},
    )
    repo.save_fields(
        "b_2023_other",
        "article",
        {"title": "Other Work", "author": "Bob Jones", "year": "2023"},
    )
    repo.save_fields(
        "c_unknown_undated",
        "article",
        {"title": "Undated Paper", "author": "Carol White"},
    )
    repo.save_fields(
        "d_2022_book",
        "book",
        {"title": "A Book", "author": "Alice Smith", "year": "2022"},
    )
    repo.create_label("methods")
    repo.add_paper_label("a_2024_deep", "methods")
    repo.set_star("b_2023_other", "yellow")
    repo.db_index.rebuild(repo)
    return repo


def _index_keys(repo: PaperRepository, **filters) -> set[str]:
    rows, _total = repo.db_index.search(limit=100, **filters)
    return {row["key"] for row in rows}


def _fs_keys(repo: PaperRepository, **filters) -> set[str]:
    return {record.key for record in repo.search_svc.search_filesystem(**filters)}


def test_year_filter_matches_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)

    for year in ("2024", "2023", "unknown"):
        assert _index_keys(repo, year=year) == _fs_keys(repo, year=year)


def test_entry_type_filter_matches_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)

    assert _index_keys(repo, entry_type="article") == _fs_keys(
        repo, entry_type="article"
    )
    assert _index_keys(repo, entry_type="book") == _fs_keys(repo, entry_type="book")


def test_author_and_title_filters_match_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)

    for filters in (
        {"author": "Alice"},
        {"author": "Smith"},
        {"title": "Other"},
        {"title": "Undated"},
    ):
        assert _index_keys(repo, **filters) == _fs_keys(repo, **filters)


def test_fulltext_query_matches_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)

    for query in ("Deep", "Other", "Undated"):
        assert _index_keys(repo, query=query) == _fs_keys(repo, query=query)


def test_presets_match_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)

    for preset in ("starred", "unlabeled"):
        assert _index_keys(repo, preset=preset) == _fs_keys(repo, preset=preset)


def test_label_and_starred_preset_are_intersected(tmp_path: Path) -> None:
    """A label and a preset are ANDed; the preset must not be dropped."""
    repo = _make_repo(tmp_path)
    repo.add_paper_label("b_2023_other", "methods")
    repo.db_index.rebuild(repo)

    assert _index_keys(repo, label="methods", preset="starred") == {"b_2023_other"}
    assert _fs_keys(repo, label="methods", preset="starred") == {"b_2023_other"}
