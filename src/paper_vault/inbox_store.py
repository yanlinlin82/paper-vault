"""File-based storage for Inbox rules, entries, and scan records.

All data is stored as JSON files in <data_dir>/inbox/:
  rules.json       — list of rule objects
  entries.json     — list of entry objects
  scan_records.json — list of scan record objects

This avoids SQLite schema migration issues.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()  # noqa: UP017


class InboxStore:
    """File-based store for inbox data."""

    def __init__(self, data_dir: Path) -> None:
        self._root = data_dir / "inbox"
        self._root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._rules: list[dict[str, Any]] = []
        self._entries: list[dict[str, Any]] = []
        self._scan_records: list[dict[str, Any]] = []
        self._next_rule_id = 1
        self._next_entry_id = 1
        self._loaded = False
        self._cached_counts: dict[str, int] | None = None

    @property
    def is_loaded(self) -> bool:
        return self._loaded

    def warmup(self) -> None:
        """Ensures data is loaded from disk. No-op if already loaded."""
        self._load()

    # ── I/O ────────────────────────────────────────────────────

    def _rules_path(self) -> Path:
        return self._root / "rules.json"

    def _entries_path(self) -> Path:
        return self._root / "entries.json"

    def _scan_records_path(self) -> Path:
        return self._root / "scan_records.json"

    def _load(self) -> None:
        """Load all data from JSON files. No-op if already loaded."""
        if self._loaded:
            return
        rules_file = self._rules_path()
        if rules_file.exists():
            try:
                data = json.loads(rules_file.read_text(encoding="utf-8"))
                self._rules = data.get("rules", [])
                self._next_rule_id = data.get("next_id", 1)
            except (json.JSONDecodeError, OSError):
                self._rules = []

        entries_file = self._entries_path()
        if entries_file.exists():
            try:
                data = json.loads(entries_file.read_text(encoding="utf-8"))
                self._entries = data.get("entries", [])
                self._next_entry_id = data.get("next_id", 1)
            except (json.JSONDecodeError, OSError):
                self._entries = []

        scan_file = self._scan_records_path()
        if scan_file.exists():
            try:
                self._scan_records = json.loads(scan_file.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                self._scan_records = []

        self._loaded = True
        self._cached_counts = None  # invalidate cache after reload

    def _save_rules(self) -> None:
        self._rules_path().write_text(
            json.dumps(
                {"next_id": self._next_rule_id, "rules": self._rules},
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

    def _save_entries(self) -> None:
        self._entries_path().write_text(
            json.dumps(
                {"next_id": self._next_entry_id, "entries": self._entries},
                indent=2,
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        self._cached_counts = None  # invalidate count cache

    def _save_scan_records(self) -> None:
        self._scan_records_path().write_text(
            json.dumps(self._scan_records, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )

    # ── Rules ──────────────────────────────────────────────────

    def list_rules(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._rules)

    def create_rule(self, rule_type: str, value: str, label_name: str = "", memo: str = "") -> int:
        with self._lock:
            rule_id = self._next_rule_id
            self._next_rule_id += 1
            self._rules.append(
                {
                    "id": rule_id,
                    "type": rule_type,
                    "value": value,
                    "label_name": label_name,
                    "memo": memo,
                    "created_at": _now(),
                }
            )
            self._save_rules()
            return rule_id

    def delete_rule(self, rule_id: int) -> bool:
        with self._lock:
            for i, r in enumerate(self._rules):
                if r["id"] == rule_id:
                    self._rules.pop(i)
                    self._save_rules()
                    return True
            return False

    def update_rule(self, rule_id: int, **kwargs) -> bool:
        with self._lock:
            for r in self._rules:
                if r["id"] == rule_id:
                    r.update(kwargs)
                    self._save_rules()
                    return True
            return False

    # ── Entries ────────────────────────────────────────────────

    def list_entries(
        self,
        is_read: bool | None = None,
        added_to_library: bool | None = None,
        query: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        self._load()
        with self._lock:
            filtered = list(self._entries)
            if is_read is not None:
                filtered = [e for e in filtered if e.get("is_read") == (1 if is_read else 0)]
            if added_to_library is not None:
                filtered = [
                    e
                    for e in filtered
                    if e.get("added_to_library") == (1 if added_to_library else 0)
                ]
            if query:
                ql = query.lower()
                filtered = [e for e in filtered if self._matches_query(e, ql)]
            # Sort by created_at descending, then by id descending
            filtered.sort(key=lambda e: (e.get("created_at", ""), e.get("id", 0)), reverse=True)
            total = len(filtered)
            if limit == 0:
                return [], total
            page = filtered[offset : offset + limit]
            return page, total

    def bulk_import_entries(self, entries: list[dict[str, Any]]) -> int:
        """Bulk import entries. Saves once at the end."""
        self._load()
        with self._lock:
            existing_pmids = {e.get("pmid"): e for e in self._entries if e.get("pmid")}
            imported = 0
            for entry in entries:
                pmid = entry.get("pmid", "")
                if pmid and pmid in existing_pmids:
                    existing_pmids[pmid].update(entry)
                    existing_pmids[pmid]["id"] = existing_pmids[pmid]["id"]
                else:
                    entry_id = self._next_entry_id
                    self._next_entry_id += 1
                    entry["id"] = entry_id
                    if "created_at" not in entry or not entry["created_at"]:
                        entry["created_at"] = _now()
                    for field in [
                        "pmid",
                        "doi",
                        "title",
                        "journal",
                        "authors",
                        "published_date",
                        "abstract",
                        "keywords",
                        "urls",
                        "source",
                        "matched_rule_ids",
                        "translated_title",
                        "translated_abstract",
                    ]:
                        entry.setdefault(field, "")
                    for field in ["pub_year", "is_read", "added_to_library"]:
                        entry.setdefault(field, 0)
                    entry.setdefault("library_key", "")
                    entry.setdefault("read_at", None)
                    self._entries.append(entry)
                    if pmid:
                        existing_pmids[pmid] = entry
                    imported += 1
            self._save_entries()
            return imported

    def get_entry(self, entry_id: int) -> dict[str, Any] | None:
        with self._lock:
            for e in self._entries:
                if e["id"] == entry_id:
                    return dict(e)
            return None

    def get_entry_by_pmid(self, pmid: str) -> dict[str, Any] | None:
        with self._lock:
            for e in self._entries:
                if e.get("pmid") == pmid:
                    return dict(e)
            return None

    def upsert_entry(self, entry: dict[str, Any]) -> int:
        """Insert or update an entry. Matching is by pmid."""
        self._load()
        pmid = entry.get("pmid", "")
        with self._lock:
            # Try to find existing by pmid
            for existing in self._entries:
                if pmid and existing.get("pmid") == pmid:
                    existing.update(entry)
                    existing["id"] = existing["id"]
                    self._save_entries()
                    return existing["id"]

            # New entry
            entry_id = self._next_entry_id
            self._next_entry_id += 1
            entry["id"] = entry_id
            if "created_at" not in entry or not entry["created_at"]:
                entry["created_at"] = _now()
            for field in [
                "pmid",
                "doi",
                "title",
                "journal",
                "authors",
                "published_date",
                "abstract",
                "keywords",
                "urls",
                "source",
                "matched_rule_ids",
                "translated_title",
                "translated_abstract",
            ]:
                entry.setdefault(field, "")
            for field in ["pub_year", "is_read", "added_to_library"]:
                entry.setdefault(field, 0)
            entry.setdefault("library_key", "")
            entry.setdefault("read_at", None)
            self._entries.append(entry)
            self._save_entries()
            return entry_id

    def mark_read(self, entry_id: int) -> bool:
        with self._lock:
            for e in self._entries:
                if e["id"] == entry_id:
                    e["is_read"] = 1
                    e["read_at"] = _now()
                    self._save_entries()
                    return True
            return False

    def restore_entry(self, entry_id: int) -> bool:
        with self._lock:
            for e in self._entries:
                if e["id"] == entry_id:
                    e["is_read"] = 0
                    e["read_at"] = None
                    self._save_entries()
                    return True
            return False

    def mark_added_to_library(self, entry_id: int, library_key: str) -> bool:
        with self._lock:
            for e in self._entries:
                if e["id"] == entry_id:
                    e["added_to_library"] = 1
                    e["library_key"] = library_key
                    e["added_to_library_at"] = _now()
                    self._save_entries()
                    return True
            return False

    def update_translation(
        self, entry_id: int, translated_title: str = "", translated_abstract: str = ""
    ) -> bool:
        with self._lock:
            for e in self._entries:
                if e["id"] == entry_id:
                    if translated_title:
                        e["translated_title"] = translated_title
                    if translated_abstract:
                        e["translated_abstract"] = translated_abstract
                    self._save_entries()
                    return True
            return False

    def get_counts(self) -> dict[str, int]:
        self._load()
        with self._lock:
            if self._cached_counts is not None:
                return dict(self._cached_counts)
            total = len(self._entries)
            unread = sum(1 for e in self._entries if not e.get("is_read"))
            self._cached_counts = {"total": total, "unread": unread}
            return dict(self._cached_counts)

    def _matches_query(self, entry: dict[str, Any], ql: str) -> bool:
        """Check if an entry matches a search query."""
        # Check core fields
        if (
            ql in (entry.get("title") or "").lower()
            or ql in (entry.get("translated_title") or "").lower()
            or ql in (entry.get("authors") or "").lower()
            or ql in (entry.get("journal") or "").lower()
            or ql in (entry.get("keywords") or "").lower()
            or ql in (entry.get("abstract") or "").lower()
            or ql in (entry.get("translated_abstract") or "").lower()
            or ql in (entry.get("pmid") or "").lower()
            or ql in (entry.get("doi") or "").lower()
        ):
            return True
        # Check resolved rule labels
        matched_rule_ids = entry.get("matched_rule_ids") or "[]"
        try:
            ids = set(json.loads(matched_rule_ids))
        except (json.JSONDecodeError, TypeError):
            return False
        for rule in self._rules:
            if rule["id"] in ids and ql in (rule.get("label_name") or "").lower():
                return True
        return False

    def get_read_counts(
        self, added_to_library: bool | None = None, query: str | None = None
    ) -> dict[str, int]:
        """Return all_total, unread_total, read_total in one pass, optionally filtered by query."""
        ql = query.lower() if query else None
        with self._lock:
            all_cnt = 0
            unread_cnt = 0
            read_cnt = 0
            for e in self._entries:
                if added_to_library is not None and e.get("added_to_library") != (
                    1 if added_to_library else 0
                ):
                    continue
                if ql is not None and not self._matches_query(e, ql):
                    continue
                all_cnt += 1
                if e.get("is_read"):
                    read_cnt += 1
                else:
                    unread_cnt += 1
            return {"all_total": all_cnt, "unread_total": unread_cnt, "read_total": read_cnt}

    # ── Scan Records ───────────────────────────────────────────

    def get_scan_record(self, source: str) -> dict[str, Any] | None:
        with self._lock:
            for r in self._scan_records:
                if r.get("source") == source:
                    return dict(r)
            return None

    def get_scan_record_for_rules(self, source: str, rule_hash: str) -> dict[str, Any] | None:
        """Get a scan record matching both source and rule_hash.

        This allows skipping re-scanning the same source with the same rules,
        while re-scanning if the rules have changed.
        """
        with self._lock:
            for r in self._scan_records:
                if r.get("source") == source and r.get("rule_hash") == rule_hash:
                    return dict(r)
            return None

    def upsert_scan_record(
        self,
        source: str,
        num_articles: int,
        num_matched: int,
        success: bool,
        rule_hash: str = "",
    ) -> None:
        with self._lock:
            for r in self._scan_records:
                if r.get("source") == source and r.get("rule_hash") == rule_hash:
                    r.update(
                        {
                            "scanned_at": _now(),
                            "num_articles": num_articles,
                            "num_matched": num_matched,
                            "success": 1 if success else 0,
                            "rule_hash": rule_hash,
                        }
                    )
                    self._save_scan_records()
                    return
            self._scan_records.append(
                {
                    "source": source,
                    "scanned_at": _now(),
                    "num_articles": num_articles,
                    "num_matched": num_matched,
                    "success": 1 if success else 0,
                    "rule_hash": rule_hash,
                }
            )
            self._save_scan_records()

    def list_scan_records(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._lock:
            sorted_records = sorted(
                self._scan_records,
                key=lambda r: r.get("scanned_at", ""),
                reverse=True,
            )
            return sorted_records[:limit]
