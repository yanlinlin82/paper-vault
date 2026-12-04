"""SQLite-backed storage for Inbox rules, entries, and scan records.

Migrates existing JSON files into SQLite on first run, then uses SQLite
for all subsequent operations. This avoids loading hundreds of MB into
memory on every startup.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .sql_like import (
    ESCAPE_CLAUSE,
    contains_pattern,
    delimited_pattern,
    prefix_pattern,
)

logger = logging.getLogger(__name__)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()  # noqa: UP017


# Wait up to 30 s for a competing writer instead of SQLite's 5 s default;
# matches ``repository._remap_inbox_library_key``.
_BUSY_TIMEOUT_MS = 30_000


_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS _meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rules (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    type       TEXT NOT NULL,
    value      TEXT NOT NULL,
    label_name TEXT NOT NULL DEFAULT '',
    memo       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS entries (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    pmid                TEXT NOT NULL DEFAULT '',
    doi                 TEXT NOT NULL DEFAULT '',
    title               TEXT NOT NULL DEFAULT '',
    journal             TEXT NOT NULL DEFAULT '',
    authors             TEXT NOT NULL DEFAULT '',
    published_date      TEXT NOT NULL DEFAULT '',
    pub_year            INTEGER NOT NULL DEFAULT 0,
    abstract            TEXT NOT NULL DEFAULT '',
    keywords            TEXT NOT NULL DEFAULT '',
    urls                TEXT NOT NULL DEFAULT '',
    source              TEXT NOT NULL DEFAULT '',
    source_seq          INTEGER NOT NULL DEFAULT 0,
    matched_rule_ids    TEXT NOT NULL DEFAULT '[]',
    translated_title    TEXT NOT NULL DEFAULT '',
    translated_abstract TEXT NOT NULL DEFAULT '',
    is_read             INTEGER NOT NULL DEFAULT 0,
    added_to_library    INTEGER NOT NULL DEFAULT 0,
    library_key         TEXT NOT NULL DEFAULT '',
    read_at             TEXT,
    added_to_library_at TEXT,
    created_at          TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entries_is_read          ON entries(is_read);
CREATE INDEX IF NOT EXISTS idx_entries_added_to_library ON entries(added_to_library);
CREATE INDEX IF NOT EXISTS idx_entries_pmid             ON entries(pmid);
CREATE INDEX IF NOT EXISTS idx_entries_created_at       ON entries(created_at);

CREATE TABLE IF NOT EXISTS scan_records (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    source       TEXT NOT NULL,
    scanned_at   TEXT NOT NULL,
    num_articles INTEGER NOT NULL DEFAULT 0,
    num_matched  INTEGER NOT NULL DEFAULT 0,
    success      INTEGER NOT NULL DEFAULT 1,
    rule_hash    TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_scan_records_source ON scan_records(source, rule_hash);

CREATE TABLE IF NOT EXISTS rule_file_scans (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    source     TEXT NOT NULL,
    rule_id    INTEGER NOT NULL,
    rule_hash  TEXT NOT NULL DEFAULT '',
    scanned_at TEXT NOT NULL,
    UNIQUE(source, rule_id)
);

CREATE TABLE IF NOT EXISTS excluded_ids (
    kind       TEXT NOT NULL,  -- 'pmid' | 'doi'
    value      TEXT NOT NULL,
    key        TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    PRIMARY KEY (kind, value)
);
"""


def _db_path(root: Path) -> Path:
    return root / "inbox.db"


def _json_paths(root: Path) -> dict[str, Path]:
    return {
        "rules": root / "rules.json",
        "entries": root / "entries.json",
        "scan_records": root / "scan_records.json",
    }


class InboxStore:
    """SQLite-backed store for inbox data.

    Auto-migrates existing JSON files into SQLite on first access.
    Thread-safe via a per-instance lock.
    """

    def __init__(self, data_dir: Path) -> None:
        self._root = data_dir
        self._root.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db_path_str = str(_db_path(self._root))
        self._loaded = False

    @property
    def is_loaded(self) -> bool:
        return self._loaded

    def warmup(self) -> None:
        """Ensure schema is set up and migration done. No-op after first call."""
        self._ensure_ready()

    # ── Connection helpers ──────────────────────────────────────

    def _conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(
            self._db_path_str,
            timeout=_BUSY_TIMEOUT_MS / 1000,
            check_same_thread=False,
        )
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        return conn

    def _ensure_ready(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            self._init_schema()
            self._migrate_from_json_if_needed()
            self._loaded = True

    def _init_schema(self) -> None:
        conn = self._conn()
        try:
            conn.executescript(_SCHEMA_SQL)
            # Schema migrations for existing databases
            migrations = [
                ("entries", "source_seq", "INTEGER NOT NULL DEFAULT 0"),
                ("rules", "updated_at", "TEXT NOT NULL DEFAULT ''"),
            ]
            for tbl, col, col_def in migrations:
                try:
                    conn.execute(f"ALTER TABLE {tbl} ADD COLUMN {col} {col_def}")
                except sqlite3.OperationalError:
                    pass  # Column already exists
                conn.commit()
            # Add labels column to entries table
            try:
                conn.execute("ALTER TABLE entries ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'")
            except sqlite3.OperationalError:
                pass
            # Add archived_at column to entries table
            try:
                conn.execute("ALTER TABLE entries ADD COLUMN archived_at TEXT")
            except sqlite3.OperationalError:
                pass
            conn.commit()
        finally:
            conn.close()

    def _get_meta(self, conn: sqlite3.Connection, key: str) -> str | None:
        row = conn.execute("SELECT value FROM _meta WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else None

    def _set_meta(self, conn: sqlite3.Connection, key: str, value: str) -> None:
        conn.execute("INSERT OR REPLACE INTO _meta (key, value) VALUES (?, ?)", (key, value))

    def _migrate_from_json_if_needed(self) -> None:
        conn = self._conn()
        try:
            done = self._get_meta(conn, "migrated")
            if done:
                return

            # Check both standard paths (data/rules.json) and legacy inbox/ subdirectory
            paths = _json_paths(self._root)
            legacy_root = self._root / "inbox"
            legacy_paths = _json_paths(legacy_root)

            rules_json = paths["rules"]
            entries_json = paths["entries"]
            scan_json = paths["scan_records"]

            # Fall back to legacy inbox/ paths
            if not rules_json.exists() and legacy_paths["rules"].exists():
                rules_json = legacy_paths["rules"]
            if not entries_json.exists() and legacy_paths["entries"].exists():
                entries_json = legacy_paths["entries"]
            if not scan_json.exists() and legacy_paths["scan_records"].exists():
                scan_json = legacy_paths["scan_records"]

            any_json = rules_json.exists() or entries_json.exists() or scan_json.exists()
            if not any_json:
                # No JSON files to migrate; mark as done and exit
                self._set_meta(conn, "migrated", "1")
                conn.commit()
                return

            # Migrate rules
            if rules_json.exists():
                try:
                    data = json.loads(rules_json.read_text(encoding="utf-8"))
                    for rule in data.get("rules", []):
                        if not isinstance(rule, dict) or "id" not in rule:
                            logger.warning(
                                "inbox migration: skipping malformed rule %r", rule
                            )
                            continue
                        conn.execute(
                            "INSERT INTO rules (id, type, value, label_name, memo, created_at) "
                            "VALUES (?, ?, ?, ?, ?, ?)",
                            (
                                rule["id"],
                                rule["type"],
                                rule["value"],
                                rule.get("label_name", ""),
                                rule.get("memo", ""),
                                rule.get("created_at", _now()),
                            ),
                        )
                except (json.JSONDecodeError, OSError) as exc:
                    logger.warning(
                        "inbox migration: cannot read %s: %s", rules_json, exc
                    )

            # Migrate entries
            if entries_json.exists():
                try:
                    data = json.loads(entries_json.read_text(encoding="utf-8"))
                    for entry in data.get("entries", []):
                        if not isinstance(entry, dict) or "id" not in entry:
                            logger.warning(
                                "inbox migration: skipping malformed entry %r", entry
                            )
                            continue
                        conn.execute(
                            """INSERT INTO entries (
                                id, pmid, doi, title, journal, authors,
                                published_date, pub_year, abstract, keywords, urls,
                                source, matched_rule_ids,
                                translated_title, translated_abstract,
                                is_read, added_to_library, library_key,
                                read_at, added_to_library_at, created_at
                            ) VALUES (
                                ?, ?, ?, ?, ?, ?,
                                ?, ?, ?, ?, ?,
                                ?, ?,
                                ?, ?,
                                ?, ?, ?,
                                ?, ?, ?
                            )""",
                            (
                                entry["id"],
                                entry.get("pmid", ""),
                                entry.get("doi", ""),
                                entry.get("title", ""),
                                entry.get("journal", ""),
                                entry.get("authors", ""),
                                entry.get("published_date", ""),
                                entry.get("pub_year") or 0,
                                entry.get("abstract", ""),
                                entry.get("keywords", ""),
                                entry.get("urls", ""),
                                entry.get("source", ""),
                                entry.get("matched_rule_ids", "[]"),
                                entry.get("translated_title", ""),
                                entry.get("translated_abstract", ""),
                                entry.get("is_read", 0),
                                entry.get("added_to_library", 0),
                                entry.get("library_key", ""),
                                entry.get("read_at", None),
                                entry.get("added_to_library_at", None),
                                entry.get("created_at", _now()),
                            ),
                        )
                except (json.JSONDecodeError, OSError) as exc:
                    logger.warning(
                        "inbox migration: cannot read %s: %s", entries_json, exc
                    )

            # Migrate scan records
            if scan_json.exists():
                try:
                    records = json.loads(scan_json.read_text(encoding="utf-8"))
                    if isinstance(records, dict):
                        records = records.get("scan_records", [])
                    for rec in records:
                        if not isinstance(rec, dict):
                            logger.warning(
                                "inbox migration: skipping malformed scan record %r", rec
                            )
                            continue
                        conn.execute(
                            "INSERT INTO scan_records "
                            "(source, scanned_at, num_articles, num_matched, success, rule_hash) "
                            "VALUES (?, ?, ?, ?, ?, ?)",
                            (
                                rec.get("source", ""),
                                rec.get("scanned_at", _now()),
                                rec.get("num_articles", 0),
                                rec.get("num_matched", 0),
                                rec.get("success", 1),
                                rec.get("rule_hash", ""),
                            ),
                        )
                except (json.JSONDecodeError, OSError) as exc:
                    logger.warning(
                        "inbox migration: cannot read %s: %s", scan_json, exc
                    )

            self._set_meta(conn, "migrated", "1")
            conn.commit()
        finally:
            conn.close()

    # ── Entries ─────────────────────────────────────────────────

    def list_rules(self) -> list[dict[str, Any]]:
        self._ensure_ready()
        conn = self._conn()
        try:
            rows = conn.execute(
                "SELECT id, type, value, label_name, memo, created_at, updated_at "
                "FROM rules ORDER BY id"
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def get_rule(self, rule_id: int) -> dict[str, Any] | None:
        """Return one rule, or None when it does not exist."""
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute(
                "SELECT id, type, value, label_name, memo, created_at, updated_at "
                "FROM rules WHERE id = ?",
                (rule_id,),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def create_rule(self, rule_type: str, value: str, label_name: str = "", memo: str = "") -> int:
        self._ensure_ready()
        conn = self._conn()
        try:
            now = _now()
            cur = conn.execute(
                "INSERT INTO rules (type, value, label_name, memo, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (rule_type, value, label_name, memo, now, now),
            )
            conn.commit()
            rid = cur.lastrowid
            assert rid is not None
            return rid
        finally:
            conn.close()

    def delete_rule(self, rule_id: int) -> bool:
        self._ensure_ready()
        conn = self._conn()
        try:
            cur = conn.execute("DELETE FROM rules WHERE id = ?", (rule_id,))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def update_rule(self, rule_id: int, **kwargs: Any) -> bool:
        self._ensure_ready()
        allowed = {"type", "value", "label_name", "memo"}
        updates = {k: v for k, v in kwargs.items() if k in allowed}
        if not updates:
            return False
        updates["updated_at"] = _now()
        sets = ", ".join(f"{k} = ?" for k in updates)
        values = list(updates.values()) + [rule_id]
        conn = self._conn()
        try:
            cur = conn.execute(f"UPDATE rules SET {sets} WHERE id = ?", values)
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    # ── Entries ─────────────────────────────────────────────────

    @staticmethod
    def _search_clause(
        conn: sqlite3.Connection, query: str | None
    ) -> tuple[str | None, list[Any]]:
        """Build the free-text predicate shared by listing and counts.

        Matches the usual text columns plus any rule label whose name matches,
        resolved through the rule ids stored in ``matched_rule_ids``.
        """
        if not query:
            return None, []

        like_pattern = contains_pattern(query.lower())
        field_clauses = [
            f"title LIKE ?{ESCAPE_CLAUSE}",
            f"translated_title LIKE ?{ESCAPE_CLAUSE}",
            f"authors LIKE ?{ESCAPE_CLAUSE}",
            f"journal LIKE ?{ESCAPE_CLAUSE}",
            f"keywords LIKE ?{ESCAPE_CLAUSE}",
            f"abstract LIKE ?{ESCAPE_CLAUSE}",
            f"translated_abstract LIKE ?{ESCAPE_CLAUSE}",
            f"pmid LIKE ?{ESCAPE_CLAUSE}",
            f"doi LIKE ?{ESCAPE_CLAUSE}",
        ]
        field_params: list[Any] = [like_pattern] * len(field_clauses)

        matching_rules = conn.execute(
            f"SELECT id FROM rules WHERE LOWER(label_name) LIKE ?{ESCAPE_CLAUSE}",
            (like_pattern,),
        ).fetchall()
        for rule in matching_rules:
            field_clauses.append(
                "(',' || REPLACE(REPLACE(SUBSTR(matched_rule_ids, 2, "
                f"LENGTH(matched_rule_ids) - 2), ' ', ''), ',', ',') || ',') LIKE ?{ESCAPE_CLAUSE}"
            )
            field_params.append(delimited_pattern(str(rule["id"])))

        return "(" + " OR ".join(field_clauses) + ")", field_params

    def list_entries(
        self,
        is_read: bool | None = None,
        added_to_library: bool | None = None,
        query: str | None = None,
        limit: int = 200,
        offset: int = 0,
        archived: bool | None = None,
        sort_by: str = "default",
    ) -> tuple[list[dict[str, Any]], int]:
        self._ensure_ready()
        conn = self._conn()
        try:
            where_clauses: list[str] = []
            params: list[Any] = []

            if archived is True:
                where_clauses.append("archived_at IS NOT NULL")
            elif archived is False:
                where_clauses.append("archived_at IS NULL")

            if is_read is not None:
                where_clauses.append("is_read = ?")
                params.append(1 if is_read else 0)
            if added_to_library is not None:
                where_clauses.append("added_to_library = ?")
                params.append(1 if added_to_library else 0)

            query_clause, query_params = self._search_clause(conn, query)
            if query_clause:
                where_clauses.append(query_clause)
                params.extend(query_params)

            where_sql = " AND ".join(where_clauses) if where_clauses else "1=1"

            # Determine sort order
            if sort_by == "archived_at":
                order_clause = "archived_at DESC, id DESC"
            elif sort_by == "created_at":
                order_clause = "created_at DESC, id DESC"
            else:
                order_clause = "source DESC, source_seq ASC, id DESC"

            # Count
            count_row = conn.execute(
                f"SELECT COUNT(*) as cnt FROM entries WHERE {where_sql}", params
            ).fetchone()
            total = count_row["cnt"] if count_row else 0

            # Fetch page
            page_params = params + [limit, offset]
            rows = conn.execute(
                f"SELECT * FROM entries WHERE {where_sql} ORDER BY {order_clause} LIMIT ? OFFSET ?",
                page_params,
            ).fetchall()

            return [dict(r) for r in rows], total
        finally:
            conn.close()

    def get_entry(self, entry_id: int) -> dict[str, Any] | None:
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute("SELECT * FROM entries WHERE id = ?", (entry_id,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_entry_by_pmid(self, pmid: str) -> dict[str, Any] | None:
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute("SELECT * FROM entries WHERE pmid = ?", (pmid,)).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_entry_effective_labels(self, entry_id: int) -> list[str]:
        """Labels to carry over when an entry is added to the library.

        Combines the entry's explicit labels (``entries.labels`` column,
        set via the entry-labels API) with the ``label_name`` of every
        matched rule (``rules.label_name``), deduplicated in order.
        """
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute(
                "SELECT labels, matched_rule_ids FROM entries WHERE id = ?",
                (entry_id,),
            ).fetchone()
            if row is None:
                return []

            result: list[str] = []
            seen: set[str] = set()

            try:
                explicit = json.loads(row["labels"] or "[]")
            except (json.JSONDecodeError, TypeError):
                explicit = []
            if isinstance(explicit, list):
                for label in explicit:
                    label = label.strip()
                    if label and label not in seen:
                        seen.add(label)
                        result.append(label)

            try:
                rule_ids = json.loads(row["matched_rule_ids"] or "[]")
            except (json.JSONDecodeError, TypeError):
                rule_ids = []
            if isinstance(rule_ids, list) and rule_ids:
                placeholders = ",".join("?" for _ in rule_ids)
                rule_rows = conn.execute(
                    f"SELECT label_name FROM rules WHERE id IN ({placeholders})",
                    list(rule_ids),
                ).fetchall()
                for rule_row in rule_rows:
                    label = (rule_row["label_name"] or "").strip()
                    if label and label not in seen:
                        seen.add(label)
                        result.append(label)
            return result
        finally:
            conn.close()

    def upsert_entry(self, entry: dict[str, Any]) -> int:
        self._ensure_ready()
        conn = self._conn()
        try:
            pmid = entry.get("pmid", "")
            existing = None
            if pmid:
                existing = conn.execute(
                    "SELECT id, source FROM entries WHERE pmid = ?", (pmid,)
                ).fetchone()
            if existing is None:
                # PMID-less records must still dedupe on DOI, otherwise every
                # rescan inserts another copy.
                doi = (entry.get("doi") or "").strip().lower().rstrip(".")
                if doi:
                    existing = conn.execute(
                        "SELECT id, source FROM entries "
                        "WHERE LOWER(RTRIM(TRIM(doi), '.')) = ? "
                        "ORDER BY id DESC LIMIT 1",
                        (doi,),
                    ).fetchone()
            if existing:
                # Only update if the new source is from a newer file than
                # the existing entry (or the existing entry has no source).
                # Source names follow pubmed{YY}n{SEQ} format where
                # higher sequence number = newer file. Simple string
                # comparison works because the sequence is zero-padded:
                #   pubmed26n1496 < pubmed26n1497 (same year, higher seq)
                #   pubmed25n9999 < pubmed26n0001 (higher year)
                new_source = (entry.get("source") or "").split(".")[0]
                old_source = (existing["source"] or "").split(".")[0]
                if new_source and old_source and new_source < old_source:
                    # New source is older than existing — skip update
                    return existing["id"]
                entry_id = existing["id"]
                self._update_entry_row(conn, entry_id, entry)
                conn.commit()
                return entry_id

            entry_id = self._insert_entry_row(conn, entry)
            conn.commit()
            return entry_id
        finally:
            conn.close()

    def delete_entries_by_pmids(self, pmids) -> int:
        """Delete inbox entries for PMIDs that PubMed removed.

        Entries already added to the library are kept: the library record is
        independent of the inbox and its link must not disappear.
        """
        values = []
        for pmid in pmids:
            text = str(pmid).strip()
            if text:
                values.append(text)
        if not values:
            return 0
        self._ensure_ready()
        conn = self._conn()
        try:
            placeholders = ",".join("?" for _ in values)
            cur = conn.execute(
                f"DELETE FROM entries WHERE pmid IN ({placeholders}) "
                "AND added_to_library = 0",
                values,
            )
            conn.commit()
            return cur.rowcount or 0
        finally:
            conn.close()

    def _insert_entry_row(self, conn: sqlite3.Connection, entry: dict[str, Any]) -> int:
        now = _now()
        cur = conn.execute(
            """INSERT INTO entries (
                pmid, doi, title, journal, authors,
                published_date, pub_year, abstract, keywords, urls,
                source, source_seq, matched_rule_ids,
                translated_title, translated_abstract,
                is_read, added_to_library, library_key,
                read_at, created_at
            ) VALUES (
                ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?,
                ?, ?, ?,
                ?, ?,
                ?, ?, ?,
                ?, ?
            )""",
            (
                entry.get("pmid", ""),
                entry.get("doi", ""),
                entry.get("title", ""),
                entry.get("journal", ""),
                entry.get("authors", ""),
                entry.get("published_date", ""),
                entry.get("pub_year") or 0,
                entry.get("abstract", ""),
                entry.get("keywords", ""),
                entry.get("urls", ""),
                entry.get("source", ""),
                entry.get("source_seq", 0),
                entry.get("matched_rule_ids", "[]"),
                entry.get("translated_title", ""),
                entry.get("translated_abstract", ""),
                entry.get("is_read", 0),
                entry.get("added_to_library", 0),
                entry.get("library_key", ""),
                entry.get("read_at", None),
                entry.get("created_at", now),
            ),
        )
        eid = cur.lastrowid
        assert eid is not None
        return eid

    def _update_entry_row(
        self, conn: sqlite3.Connection, entry_id: int, entry: dict[str, Any]
    ) -> None:
        allowed = {
            "pmid",
            "doi",
            "title",
            "journal",
            "authors",
            "published_date",
            "pub_year",
            "abstract",
            "keywords",
            "urls",
            "source",
            "source_seq",
            "matched_rule_ids",
            "translated_title",
            "translated_abstract",
            "is_read",
            "added_to_library",
            "library_key",
            "read_at",
            "created_at",
            "archived_at",
        }
        updates = {k: v for k, v in entry.items() if k in allowed and v is not None}
        if not updates:
            return
        sets = ", ".join(f"{k} = ?" for k in updates)
        values = list(updates.values()) + [entry_id]
        conn.execute(f"UPDATE entries SET {sets} WHERE id = ?", values)

    def mark_read(self, entry_id: int) -> bool:
        self._ensure_ready()
        conn = self._conn()
        try:
            cur = conn.execute(
                "UPDATE entries SET is_read = 1, read_at = ? WHERE id = ?",
                (_now(), entry_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def restore_entry(self, entry_id: int) -> bool:
        self._ensure_ready()
        conn = self._conn()
        try:
            cur = conn.execute(
                "UPDATE entries SET is_read = 0, read_at = NULL WHERE id = ?",
                (entry_id,),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def mark_added_to_library(self, entry_id: int, library_key: str) -> bool:
        self._ensure_ready()
        conn = self._conn()
        try:
            now = _now()
            cur = conn.execute(
                "UPDATE entries SET added_to_library = 1, library_key = ?, "
                "added_to_library_at = ?, archived_at = ? WHERE id = ?",
                (library_key, now, now, entry_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def archive_entry(self, entry_id: int) -> bool:
        """Mark an inbox entry as archived (processed but not added to library)."""
        self._ensure_ready()
        conn = self._conn()
        try:
            cur = conn.execute(
                "UPDATE entries SET archived_at = ? WHERE id = ? AND archived_at IS NULL",
                (_now(), entry_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def unarchive_entry(self, entry_id: int) -> bool:
        """Unarchive an inbox entry (move back to inbox)."""
        self._ensure_ready()
        conn = self._conn()
        try:
            cur = conn.execute(
                "UPDATE entries SET archived_at = NULL WHERE id = ?",
                (entry_id,),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def set_entry_labels(self, entry_id: int, labels: list[str]) -> bool:
        """Store labels on an inbox entry (as JSON array)."""
        self._ensure_ready()
        conn = self._conn()
        try:
            cur = conn.execute(
                "UPDATE entries SET labels = ? WHERE id = ?",
                (json.dumps(labels), entry_id),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def update_translation(
        self, entry_id: int, translated_title: str = "", translated_abstract: str = ""
    ) -> bool:
        self._ensure_ready()
        conn = self._conn()
        try:
            sets: list[str] = []
            params: list[Any] = []
            if translated_title:
                sets.append("translated_title = ?")
                params.append(translated_title)
            if translated_abstract:
                sets.append("translated_abstract = ?")
                params.append(translated_abstract)
            if not sets:
                return False
            params.append(entry_id)
            cur = conn.execute(f"UPDATE entries SET {', '.join(sets)} WHERE id = ?", params)
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()

    def get_counts(self) -> dict[str, int]:
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute(
                "SELECT "
                "COUNT(*) as total, "
                "COALESCE(SUM(CASE WHEN archived_at IS NULL AND is_read = 0 "
                "THEN 1 ELSE 0 END), 0) as unread, "
                "COALESCE(SUM(CASE WHEN archived_at IS NULL THEN 1 ELSE 0 END), 0) "
                "as inbox_total, "
                "COALESCE(SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END), 0) "
                "as archived_total "
                "FROM entries"
            ).fetchone()
            return {
                "total": row["total"],
                "unread": row["unread"],
                "inbox_total": row["inbox_total"],
                "archived_total": row["archived_total"],
            }
        finally:
            conn.close()

    def calendar_counts(self, year: str | None = None, archived: bool = False) -> dict[str, int]:
        """Return a map of YYYY-MM-DD -> count for inbox or archived entries.

        When archived=False (default): counts inbox (non-archived) entries by created_at.
        When archived=True: counts archived entries by archived_at.
        """
        self._ensure_ready()
        conn = self._conn()
        try:
            if archived:
                date_col = "archived_at"
                where_extra = "AND archived_at IS NOT NULL"
            else:
                date_col = "created_at"
                where_extra = "AND archived_at IS NULL"

            if year:
                rows = conn.execute(
                    f"SELECT substr({date_col}, 1, 10) AS day, COUNT(*) AS cnt "
                    f"FROM entries "
                    f"WHERE {date_col} LIKE ?{ESCAPE_CLAUSE} {where_extra} "
                    f"GROUP BY day ORDER BY day",
                    (prefix_pattern(year),),
                ).fetchall()
            else:
                rows = conn.execute(
                    f"SELECT substr({date_col}, 1, 10) AS day, COUNT(*) AS cnt "
                    f"FROM entries "
                    f"WHERE {date_col} != '' {where_extra} "
                    f"GROUP BY day ORDER BY day"
                ).fetchall()
            return {row["day"]: row["cnt"] for row in rows}
        finally:
            conn.close()

    def get_read_counts(
        self,
        added_to_library: bool | None = None,
        query: str | None = None,
        archived: bool | None = None,
    ) -> dict[str, int]:
        """Return all_total, unread_total, read_total in one query."""
        self._ensure_ready()
        conn = self._conn()
        try:
            where_clauses: list[str] = []
            params: list[Any] = []

            if archived is True:
                where_clauses.append("archived_at IS NOT NULL")
            elif archived is False:
                where_clauses.append("archived_at IS NULL")

            if added_to_library is not None:
                where_clauses.append("added_to_library = ?")
                params.append(1 if added_to_library else 0)
            query_clause, query_params = self._search_clause(conn, query)
            if query_clause:
                where_clauses.append(query_clause)
                params.extend(query_params)

            where_sql = " AND ".join(where_clauses) if where_clauses else "1=1"
            row = conn.execute(
                f"SELECT "
                "COUNT(*) as all_total, "
                "COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) as unread_total, "
                "COALESCE(SUM(CASE WHEN is_read = 1 THEN 1 ELSE 0 END), 0) as read_total "
                f"FROM entries WHERE {where_sql}",
                params,
            ).fetchone()
            return {
                "all_total": row["all_total"],
                "unread_total": row["unread_total"],
                "read_total": row["read_total"],
            }
        finally:
            conn.close()

    # ── Scan Records ───────────────────────────────────────────

    def get_scan_record(self, source: str) -> dict[str, Any] | None:
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute(
                "SELECT * FROM scan_records WHERE source = ? ORDER BY scanned_at DESC LIMIT 1",
                (source,),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_scan_record_for_rules(self, source: str, rule_hash: str) -> dict[str, Any] | None:
        self._ensure_ready()
        conn = self._conn()
        try:
            row = conn.execute(
                "SELECT * FROM scan_records WHERE source = ? AND rule_hash = ? "
                "ORDER BY scanned_at DESC LIMIT 1",
                (source, rule_hash),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def upsert_scan_record(
        self,
        source: str,
        num_articles: int,
        num_matched: int,
        success: bool,
        rule_hash: str = "",
    ) -> None:
        self._ensure_ready()
        conn = self._conn()
        try:
            existing = conn.execute(
                "SELECT id FROM scan_records WHERE source = ? AND rule_hash = ?",
                (source, rule_hash),
            ).fetchone()
            if existing:
                conn.execute(
                    "UPDATE scan_records SET scanned_at = ?, num_articles = ?, "
                    "num_matched = ?, success = ? WHERE id = ?",
                    (_now(), num_articles, num_matched, 1 if success else 0, existing["id"]),
                )
            else:
                conn.execute(
                    "INSERT INTO scan_records "
                    "(source, scanned_at, num_articles, num_matched, success, rule_hash) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (source, _now(), num_articles, num_matched, 1 if success else 0, rule_hash),
                )
            conn.commit()
        finally:
            conn.close()

    def list_scan_records(self, limit: int = 50) -> list[dict[str, Any]]:
        self._ensure_ready()
        conn = self._conn()
        try:
            rows = conn.execute(
                "SELECT * FROM scan_records ORDER BY scanned_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    # ── Per-rule file scan tracking ────────────────────────────

    def get_rule_file_scans(self, source: str, rule_ids: list[int]) -> dict[int, str]:
        """Get existing rule content hashes for a source.

        Returns dict mapping rule_id -> rule_hash for rules that have
        already processed this source.
        """
        if not rule_ids:
            return {}
        self._ensure_ready()
        conn = self._conn()
        try:
            placeholders = ",".join("?" for _ in rule_ids)
            rows = conn.execute(
                f"SELECT rule_id, rule_hash FROM rule_file_scans "
                f"WHERE source = ? AND rule_id IN ({placeholders})",
                [source] + rule_ids,
            ).fetchall()
            return {r["rule_id"]: r["rule_hash"] for r in rows}
        finally:
            conn.close()

    def record_rule_file_scans(self, source: str, rule_hashes: list[tuple[int, str]]) -> None:
        """Record that rules have processed a source.

        Args:
            source: XML source name
            rule_hashes: list of (rule_id, rule_hash) tuples for rules
                         that were successfully processed for this source.
        """
        if not rule_hashes:
            return
        self._ensure_ready()
        conn = self._conn()
        try:
            now = _now()
            for rule_id, r_hash in rule_hashes:
                conn.execute(
                    "INSERT OR REPLACE INTO rule_file_scans "
                    "(source, rule_id, rule_hash, scanned_at) "
                    "VALUES (?, ?, ?, ?)",
                    (source, rule_id, r_hash, now),
                )
            conn.commit()
        finally:
            conn.close()

    # ── Excluded ids (trash blacklist) ─────────────────────────

    def add_excluded_ids(self, pmid: str, doi: str, key: str = "") -> None:
        """Permanently exclude a paper from inbox recommendations.

        Called when a paper is moved to trash. The entry is never removed
        again (restoring the paper from trash does NOT un-exclude it), so a
        trashed paper is never recommended a second time.
        """
        pmid = (pmid or "").strip()
        doi = (doi or "").strip().lower().rstrip(".")
        rows: list[tuple[str, str]] = []
        if pmid:
            rows.append(("pmid", pmid))
        if doi:
            rows.append(("doi", doi))
        if not rows:
            return
        self._ensure_ready()
        conn = self._conn()
        try:
            now = _now()
            for kind, value in rows:
                conn.execute(
                    "INSERT OR IGNORE INTO excluded_ids (kind, value, key, created_at) "
                    "VALUES (?, ?, ?, ?)",
                    (kind, value, key, now),
                )
            conn.commit()
        finally:
            conn.close()

    def get_excluded_ids(self) -> tuple[set[str], set[str]]:
        """Return (pmid_set, doi_set) of papers that must never be recommended."""
        self._ensure_ready()
        conn = self._conn()
        try:
            rows = conn.execute("SELECT kind, value FROM excluded_ids").fetchall()
            pmids: set[str] = set()
            dois: set[str] = set()
            for row in rows:
                if row["kind"] == "pmid":
                    pmids.add(row["value"])
                elif row["kind"] == "doi":
                    dois.add(row["value"])
            return pmids, dois
        finally:
            conn.close()
