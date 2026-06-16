"""Tests for the SearchService class.

Verifies filesystem-based search and delegation to SQLite index.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock

from paper_vault.models import PaperRecord
from paper_vault.search_service import SearchService


def _make_record(key: str, title: str, author: str, year: str) -> PaperRecord:
    bib = f"@article{{{key},  title = {{{title}}},  author = {{{author}}},  year = {{{year}}}}}"
    return PaperRecord(
        key=key,
        entry_type="article",
        fields={"title": title, "author": author, "year": year},
        raw_bib=bib,
        directory=Path("/tmp"),
    )


def _make_svc() -> tuple[SearchService, MagicMock]:
    """Create a SearchService with a mocked repo."""
    repo = MagicMock()
    repo.db_index = MagicMock()
    return SearchService(repo), repo


class TestSearchFilesystem:
    """Search using filesystem (fallback when index not ready)."""

    def test_query_search(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Machine Learning", "Smith, J", "2024"),
            _make_record("k2", "Deep Learning", "Lee, A", "2023"),
        ]
        results = svc.search_filesystem(query="machine")
        assert len(results) == 1
        assert results[0].key == "k1"

    def test_query_no_match(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Biology", "Doe, J", "2024"),
        ]
        results = svc.search_filesystem(query="machine")
        assert results == []

    def test_filter_by_author(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Paper One", "Smith, J", "2024"),
            _make_record("k2", "Paper Two", "Lee, A", "2023"),
        ]
        results = svc.search_filesystem(author="smith")
        assert len(results) == 1
        assert results[0].key == "k1"

    def test_filter_by_year(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Paper One", "Smith", "2024"),
            _make_record("k2", "Paper Two", "Lee", "2023"),
        ]
        results = svc.search_filesystem(year="2024")
        assert len(results) == 1
        assert results[0].key == "k1"

    def test_filter_by_entry_type(self) -> None:
        svc, repo = _make_svc()
        r1 = _make_record("k1", "Paper", "Smith", "2024")
        r1.entry_type = "article"
        r2 = _make_record("k2", "Book", "Lee", "2023")
        r2.entry_type = "book"
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_filesystem(entry_type="book")
        assert len(results) == 1
        assert results[0].key == "k2"

    def test_filter_by_title(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Machine Learning Guide", "Smith", "2024"),
            _make_record("k2", "Deep Learning", "Lee", "2023"),
        ]
        results = svc.search_filesystem(title="guide")
        assert len(results) == 1
        assert results[0].key == "k1"

    def test_combined_filters(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Machine Learning", "Smith, J", "2024"),
            _make_record("k2", "Machine Learning", "Lee, A", "2024"),
            _make_record("k3", "Deep Learning", "Smith, J", "2023"),
        ]
        results = svc.search_filesystem(author="smith", year="2024")
        assert len(results) == 1
        assert results[0].key == "k1"


class TestSearchByStar:
    """Search for starred papers."""

    def test_starred_papers(self) -> None:
        svc, repo = _make_svc()
        r1 = _make_record("k1", "Paper", "Smith", "2024")
        r1.star = "yellow"
        r2 = _make_record("k2", "Paper", "Lee", "2024")
        r2.star = None
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_by_star()
        assert len(results) == 1
        assert results[0].key == "k1"

    def test_no_starred_returns_empty(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Paper", "Smith", "2024"),
        ]
        assert svc.search_by_star() == []


class TestSearchRecent:
    """Recent added / recent read searches."""

    def test_recent_added(self) -> None:
        svc, repo = _make_svc()
        from datetime import UTC, datetime, timedelta

        r1 = _make_record("old", "Old Paper", "Smith", "2023")
        r1.added_at = (datetime.now(UTC) - timedelta(days=60)).isoformat()
        r2 = _make_record("new", "New Paper", "Lee", "2024")
        r2.added_at = datetime.now(UTC).isoformat()
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_recent_added(days=30)
        assert len(results) == 1
        assert results[0].key == "new"

    def test_recent_read(self) -> None:
        svc, repo = _make_svc()
        from datetime import UTC, datetime, timedelta

        r1 = _make_record("old", "Old Paper", "Smith", "2023")
        r1.last_read_at = (datetime.now(UTC) - timedelta(days=60)).isoformat()
        r2 = _make_record("recent", "Recent Paper", "Lee", "2024")
        r2.last_read_at = datetime.now(UTC).isoformat()
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_recent_read(days=30)
        assert len(results) == 1
        assert results[0].key == "recent"


class TestSearchDateRange:
    """Date range search."""

    def test_date_range(self) -> None:
        svc, repo = _make_svc()
        r1 = _make_record("k1", "Paper", "Smith", "2024")
        r1.added_at = "2024-01-15T10:00:00+00:00"
        r2 = _make_record("k2", "Paper", "Lee", "2024")
        r2.added_at = "2024-06-15T10:00:00+00:00"
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_by_date_range("2024-03-01", "2024-12-31")
        assert len(results) == 1
        assert results[0].key == "k2"

    def test_date_range_no_filter(self) -> None:
        svc, repo = _make_svc()
        r1 = _make_record("k1", "Paper", "Smith", "2024")
        r1.added_at = "2024-01-15T00:00:00+00:00"
        repo.iter_records.return_value = [r1]
        results = svc.search_by_date_range()
        assert len(results) == 1


class TestPresetSearch:
    """Preset-based search (starred/recent_added/recent_read)."""

    def test_preset_starred(self) -> None:
        svc, repo = _make_svc()
        r1 = _make_record("k1", "Paper", "Smith", "2024")
        r1.star = "yellow"
        r2 = _make_record("k2", "Paper", "Lee", "2024")
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_preset("starred")
        assert len(results) == 1
        assert results[0].key == "k1"

    def test_preset_recent_added(self) -> None:
        svc, repo = _make_svc()
        from datetime import UTC, datetime, timedelta

        r1 = _make_record("old", "Old", "Smith", "2023")
        r1.added_at = (datetime.now(UTC) - timedelta(days=60)).isoformat()
        r2 = _make_record("new", "New", "Lee", "2024")
        r2.added_at = datetime.now(UTC).isoformat()
        repo.iter_records.return_value = [r1, r2]
        results = svc.search_preset("recent_added")
        assert len(results) == 1
        assert results[0].key == "new"

    def test_unknown_preset(self) -> None:
        svc, repo = _make_svc()
        repo.iter_records.return_value = [
            _make_record("k1", "Paper", "Smith", "2024"),
        ]
        results = svc.search_preset("unknown_preset")
        assert len(results) == 1  # falls back to all records
