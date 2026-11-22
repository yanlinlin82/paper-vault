"""Search service for Paper Vault.

Provides filesystem-based search (fallback when SQLite index
is not ready) and preset-based queries (starred, recent added,
recent read).

Usage::

    from paper_vault.search_service import SearchService

    svc = SearchService(repo)
    results = svc.search_filesystem(query="transformers", year="2024")
    starred = svc.search_by_star()
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta

from .models import PaperRecord


class SearchService:
    """Filesystem-based search and preset queries.

    Wraps the text-matching and preset logic that was previously
    on ``PaperRepository``.  Delegates to ``PaperDbIndex.search()``
    when the index is ready (handled by the API layer).
    """

    def __init__(self, repo) -> None:
        self._repo = repo

    def search_filesystem(
        self,
        query: str | None = None,
        year: str | None = None,
        entry_type: str | None = None,
        author: str | None = None,
        title: str | None = None,
        label: str | None = None,
        preset: str | None = None,
    ) -> list[PaperRecord]:
        """Search papers using filesystem iteration and text matching.

        This is the fallback path used when the SQLite index is not yet
        ready.  Each filter is applied as a simple substring match on
        the relevant field.
        """
        query_l = (query or "").lower().strip()
        year_l = (year or "").lower().strip()
        author_l = (author or "").lower().strip()
        title_l = (title or "").lower().strip()
        entry_type_l = (entry_type or "").lower().strip()
        label_l = (label or "").strip()

        if label_l:
            matching_keys = self._repo.labels.search_matching_keys(label_l)
            if not matching_keys:
                return []
            records = [rec for rec in self._repo.iter_records() if rec.key in matching_keys]
        elif preset == "starred":
            records = self._repo.search_by_star()  # uses filesystem
        elif preset == "recent_added":
            records = self.search_recent_added()
        elif preset == "recent_read":
            records = self.search_recent_read()
        elif preset == "unlabeled":
            records = [rec for rec in self._repo.iter_records() if not rec.labels]
        else:
            records = self._repo.iter_records()

        if not records:
            return []

        matched: list[PaperRecord] = []
        for rec in records:
            haystack = "\n".join(
                [
                    rec.key,
                    rec.fields.get("title", ""),
                    rec.fields.get("author", ""),
                    rec.fields.get("year", ""),
                    rec.raw_bib,
                ]
            ).lower()

            if query_l and query_l not in haystack:
                continue
            if year_l:
                yr = (rec.fields.get("year") or "").lower()
                if not yr:
                    date = rec.fields.get("date", "")
                    m = re.match(r"\d{4}", date)
                    if m:
                        yr = m.group()
                # Match the index path: exact year, with "unknown" meaning
                # "no year recorded" (the old substring match made the two
                # paths disagree, e.g. 202 vs 2024).
                if year_l == "unknown":
                    if yr:
                        continue
                elif yr != year_l:
                    continue
            if author_l and author_l not in rec.fields.get("author", "").lower():
                continue
            if entry_type_l and entry_type_l != rec.entry_type.lower():
                continue
            if title_l and title_l not in rec.fields.get("title", "").lower():
                continue
            matched.append(rec)

        return matched

    def search_by_star(self) -> list[PaperRecord]:
        """Get all papers that are starred."""
        return [rec for rec in self._repo.iter_records() if rec.star]

    def search_by_date_range(
        self, date_from: str | None = None, date_to: str | None = None
    ) -> list[PaperRecord]:
        """Get papers added within a date range (ISO-8601, inclusive)."""
        result: list[PaperRecord] = []
        for rec in self._repo.iter_records():
            if not rec.added_at:
                continue
            try:
                added = rec.added_at[:10]
                if date_from and added < date_from:
                    continue
                if date_to and added > date_to:
                    continue
                result.append(rec)
            except (ValueError, TypeError):
                pass
        return result

    def search_recent_added(self, days: int = 30) -> list[PaperRecord]:
        """Get papers added within the last N days."""
        cutoff = datetime.now(UTC) - timedelta(days=days)
        result: list[PaperRecord] = []
        for rec in self._repo.iter_records():
            if rec.added_at:
                try:
                    added = datetime.fromisoformat(rec.added_at)
                    if added >= cutoff:
                        result.append(rec)
                except (ValueError, TypeError):
                    pass
        return result

    def search_recent_read(self, days: int = 30) -> list[PaperRecord]:
        """Get papers read within the last N days."""
        cutoff = datetime.now(UTC) - timedelta(days=days)
        result: list[PaperRecord] = []
        for rec in self._repo.iter_records():
            if rec.last_read_at:
                try:
                    read_at = datetime.fromisoformat(rec.last_read_at)
                    if read_at >= cutoff:
                        result.append(rec)
                except (ValueError, TypeError):
                    pass
        return result

    def search_preset(self, preset: str) -> list[PaperRecord]:
        """Dispatch a preset name to the corresponding search method.

        Returns all records for unknown presets.
        """
        if preset == "starred":
            return self.search_by_star()
        if preset == "recent_added":
            return self.search_recent_added()
        if preset == "recent_read":
            return self.search_recent_read()
        if preset == "unlabeled":
            return [
                rec
                for rec in self._repo.iter_records()
                if not rec.labels or all(not lb for lb in rec.labels)
            ]
        return self._repo.iter_records()
