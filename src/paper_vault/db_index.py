"""SQLite-based index for fast paper listing and search.

Architecture
------------
- File system remains the source of truth.
- SQLite index is a cache for reads only.
- Every write path in PaperRepository also upserts into the index.
- If the index is missing or stale, it's rebuilt from files.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from datetime import UTC, datetime
from pathlib import Path


class RebuildProgress:
    """Thread-safe progress tracker for index rebuild."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.status = "idle"  # idle | building | ready | error
        self.total = 0
        self.current = 0
        self.phase = ""
        self.error: str | None = None
        self.started_at: float | None = None
        self.elapsed: float = 0.0

    def snapshot(self) -> dict:
        with self._lock:
            pct = round(self.current / self.total * 100, 1) if self.total > 0 else 0.0
            return {
                "status": self.status,
                "total": self.total,
                "current": self.current,
                "percent": pct,
                "phase": self.phase,
                "error": self.error,
                "elapsed": round(self.elapsed, 1),
            }

    def _update(self, status=None, total=None, current=None, phase=None):
        with self._lock:
            if status is not None:
                self.status = status
            if total is not None:
                self.total = total
            if current is not None:
                self.current = current
            if phase is not None:
                self.phase = phase
            if self.started_at is not None:
                self.elapsed = time.time() - self.started_at

    def start(self, total: int) -> None:
        with self._lock:
            self.status = "building"
            self.total = total
            self.current = 0
            self.phase = "scanning"
            self.error = None
            self.started_at = time.time()
            self.elapsed = 0.0

    def advance(self, n: int = 1) -> None:
        self._update(current=self.current + n)

    def finish(self) -> None:
        self._update(status="ready", current=self.total, phase="done")

    def fail(self, msg: str) -> None:
        with self._lock:
            self.status = "error"
            self.error = msg
            if self.started_at is not None:
                self.elapsed = time.time() - self.started_at


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS _meta (
    schema_version INTEGER NOT NULL,
    rebuilt_at TEXT NOT NULL DEFAULT '',
    paper_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS papers (
    key TEXT PRIMARY KEY,
    entry_type TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    author TEXT NOT NULL DEFAULT '',
    year TEXT NOT NULL DEFAULT '',
    raw_bib TEXT NOT NULL DEFAULT '',
    fields_json TEXT NOT NULL DEFAULT '{}',
    star TEXT,
    added_at TEXT,
    last_read_at TEXT,
    labels TEXT NOT NULL DEFAULT '',
    has_pdf INTEGER NOT NULL DEFAULT 0,
    file_count INTEGER NOT NULL DEFAULT 0,
    has_notes INTEGER NOT NULL DEFAULT 0,
    has_ai_data INTEGER NOT NULL DEFAULT 0,
    translated_title TEXT
);

CREATE INDEX IF NOT EXISTS idx_papers_added_at ON papers(added_at);
CREATE INDEX IF NOT EXISTS idx_papers_star ON papers(star);
CREATE INDEX IF NOT EXISTS idx_papers_year ON papers(year);
CREATE INDEX IF NOT EXISTS idx_papers_entry_type ON papers(entry_type);

CREATE VIRTUAL TABLE IF NOT EXISTS papers_fts USING fts5(
    key, title, author, year, raw_bib, labels,
    tokenize='porter unicode61',
    content='papers',
    content_rowid='rowid'
);

-- Triggers to keep FTS in sync with incremental changes
CREATE TRIGGER IF NOT EXISTS papers_fts_ai AFTER INSERT ON papers BEGIN
    INSERT INTO papers_fts(rowid, key, title, author, year, raw_bib, labels)
    VALUES (new.rowid, new.key, new.title, new.author, new.year, new.raw_bib, new.labels);
END;

CREATE TRIGGER IF NOT EXISTS papers_fts_ad AFTER DELETE ON papers BEGIN
    INSERT INTO papers_fts(papers_fts, rowid, key, title, author, year, raw_bib, labels)
    VALUES ('delete', old.rowid, old.key, old.title, old.author, old.year, old.raw_bib, old.labels);
END;

CREATE TRIGGER IF NOT EXISTS papers_fts_au AFTER UPDATE ON papers BEGIN
    INSERT INTO papers_fts(papers_fts, rowid, key, title, author, year, raw_bib, labels)
    VALUES ('delete', old.rowid, old.key, old.title, old.author, old.year, old.raw_bib, old.labels);
    INSERT INTO papers_fts(rowid, key, title, author, year, raw_bib, labels)
    VALUES (new.rowid, new.key, new.title, new.author, new.year, new.raw_bib, new.labels);
END;
"""


class PaperDbIndex:
    """SQLite index built on top of a PaperRepository."""

    SCHEMA_VERSION = 1

    def __init__(self, root: Path) -> None:
        self._db_path = root / "index.db"
        self._conn: sqlite3.Connection | None = None
        self._conn_lock = threading.Lock()
        self.progress = RebuildProgress()
        self._ready = False

    # ── Connection management ──────────────────────────────────

    def _get_conn(self) -> sqlite3.Connection:
        if self._conn is None:
            self._db_path.parent.mkdir(parents=True, exist_ok=True)
            self._conn = sqlite3.connect(
                str(self._db_path),
                check_same_thread=False,  # Allow access from rebuild thread
            )
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.execute("PRAGMA busy_timeout=5000")
        return self._conn

    def _exec(self, sql: str, params=None):
        """Thread-safe execution helper."""
        with self._conn_lock:
            conn = self._get_conn()
            if params is not None:
                return conn.execute(sql, params)
            return conn.execute(sql)

    def _executemany(self, sql: str, seq):
        with self._conn_lock:
            return self._get_conn().executemany(sql, seq)

    def _commit(self) -> None:
        with self._conn_lock:
            self._get_conn().commit()

    def close(self) -> None:
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    # ── Schema ─────────────────────────────────────────────────

    def _create_schema(self) -> None:
        conn = self._get_conn()
        conn.executescript(SCHEMA_SQL)
        conn.execute(
            "INSERT OR REPLACE INTO _meta (schema_version, rebuilt_at, paper_count) "
            "VALUES (?, '', 0)",
            (self.SCHEMA_VERSION,),
        )
        conn.commit()

    def _table_exists(self, name: str) -> bool:
        conn = self._get_conn()
        row = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            (name,),
        ).fetchone()
        return row is not None

    def _get_schema_version(self) -> int:
        try:
            row = self._get_conn().execute("SELECT schema_version FROM _meta LIMIT 1").fetchone()
            return row["schema_version"] if row else 0
        except (sqlite3.OperationalError, sqlite3.DatabaseError):
            return 0

    # ── Index health ────────────────────────────────────────────

    def is_ready(self) -> bool:
        return self._ready

    def is_stale(self, repo_paper_count: int) -> bool:
        """Check if the index is stale compared to the file system."""
        try:
            conn = self._get_conn()
            row = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()
            indexed_count = row["paper_count"] if row else 0
            return indexed_count != repo_paper_count
        except (sqlite3.OperationalError, sqlite3.DatabaseError):
            return True

    def ensure_index(self, repo) -> bool:
        """Ensure the index exists and is fresh. Returns True if a rebuild was needed.

        This is lightweight - just checks schema version and paper count.
        Actual rebuilding happens in `rebuild()`.
        """
        if self._ready:
            return False
        if not self._table_exists("papers"):
            self._create_schema()
            self._ready = True
            return True
        version = self._get_schema_version()
        if version < self.SCHEMA_VERSION:
            self._create_schema()
            self._ready = True
            return True
        # Check freshness
        keys = repo.list_keys()
        if self.is_stale(len(keys)):
            self._ready = True
            return True
        self._ready = True
        return False

    # ── Rebuild (full) ──────────────────────────────────────────

    def rebuild(self, repo, progress_callback=None) -> None:
        """Rebuild the entire index from the file system.

        Parameters
        ----------
        repo : PaperRepository
            The repository to read papers from.
        progress_callback : callable or None
            Called with (current, total, phase) during processing.
        """
        keys = repo.list_keys()
        total = len(keys)
        self.progress.start(total)
        self.progress._update(phase="scanning")

        try:
            with self._conn_lock:
                conn = self._get_conn()

                conn.execute("PRAGMA synchronous=OFF")
                conn.execute("PRAGMA cache_size=-80000")

                conn.executescript("""
                    DROP TABLE IF EXISTS papers_fts;
                    DROP TABLE IF EXISTS papers;
                    DROP TABLE IF EXISTS _meta;
                """)
                self._create_schema()

                self.progress._update(phase="indexing")

                c = conn.cursor()
                c.execute("BEGIN")

                batch_count = 0
                for i, key in enumerate(keys):
                    rec = repo.load(key)
                    if rec is None:
                        if progress_callback:
                            progress_callback(i + 1, total, "indexing")
                        self.progress.advance()
                        continue

                    labels_str = ",".join(rec.labels)
                    has_pdf = 0
                    file_count = 0
                    has_notes = 0
                    has_ai_data = 0
                    translated_title = None

                    files_dir = repo.files_dir(key)
                    if files_dir.exists():
                        for f in files_dir.iterdir():
                            if f.is_file():
                                file_count += 1
                                if f.suffix.lower() == ".pdf":
                                    has_pdf = 1

                    if repo.notes_file(key).exists():
                        has_notes = 1

                    ai_path = repo.ai_data_file(key)
                    if ai_path.exists():
                        has_ai_data = 1
                        try:
                            ai_data = json.loads(ai_path.read_text(encoding="utf-8"))
                            translate_result = ai_data.get("translate", {}).get("result", {})
                            if isinstance(translate_result, dict) and translate_result.get("title"):
                                translated_title = translate_result["title"]
                        except (json.JSONDecodeError, OSError):
                            pass

                    c.execute(
                        """INSERT OR REPLACE INTO papers
                        (key, entry_type, title, author, year, raw_bib, fields_json,
                         star, added_at, last_read_at, labels,
                         has_pdf, file_count, has_notes, has_ai_data, translated_title)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                        (
                            rec.key,
                            rec.entry_type,
                            rec.fields.get("title", ""),
                            rec.fields.get("author", ""),
                            rec.fields.get("year", ""),
                            rec.raw_bib,
                            json.dumps(rec.fields, ensure_ascii=False),
                            rec.star,
                            rec.added_at,
                            rec.last_read_at,
                            labels_str,
                            has_pdf,
                            file_count,
                            has_notes,
                            has_ai_data,
                            translated_title,
                        ),
                    )

                    batch_count += 1
                    if batch_count >= 500:
                        c.execute("COMMIT")
                        c.execute("BEGIN")
                        batch_count = 0

                    if progress_callback:
                        progress_callback(i + 1, total, "indexing")
                    self.progress.advance()

                c.execute("COMMIT")

                self.progress._update(phase="rebuilding FTS index")
                if progress_callback:
                    progress_callback(total, total, "rebuilding FTS index")
                conn.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild')")
                conn.commit()

                conn.execute(
                    "UPDATE _meta SET rebuilt_at=?, paper_count=?",
                    (datetime.now(UTC).isoformat(), total),
                )
                conn.commit()

                self._ready = True
                self.progress.finish()

        except Exception as exc:
            self.progress.fail(str(exc))
            raise

        finally:
            self._exec("PRAGMA synchronous=NORMAL")

    # ── Incremental sync ───────────────────────────────────────

    def upsert(self, key: str, repo) -> None:
        """Insert or update a single paper in the index."""
        if not self._ready:
            return
        try:
            conn = self._get_conn()
            rec = repo.load(key)
            if rec is None:
                self.delete(key)
                return

            labels_str = ",".join(rec.labels)
            file_count = 0
            has_pdf = 0
            has_notes = 0
            has_ai_data = 0
            translated_title = None

            files_dir = repo.files_dir(key)
            if files_dir.exists():
                for f in files_dir.iterdir():
                    if f.is_file():
                        file_count += 1
                        if f.suffix.lower() == ".pdf":
                            has_pdf = 1

            if repo.notes_file(key).exists():
                has_notes = 1

            ai_path = repo.ai_data_file(key)
            if ai_path.exists():
                has_ai_data = 1
                try:
                    ai_data = json.loads(ai_path.read_text(encoding="utf-8"))
                    translate_result = ai_data.get("translate", {}).get("result", {})
                    if isinstance(translate_result, dict) and translate_result.get("title"):
                        translated_title = translate_result["title"]
                except (json.JSONDecodeError, OSError):
                    pass

            conn.execute(
                """INSERT OR REPLACE INTO papers
                (key, entry_type, title, author, year, raw_bib, fields_json,
                 star, added_at, last_read_at, labels,
                 has_pdf, file_count, has_notes, has_ai_data, translated_title)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    rec.key,
                    rec.entry_type,
                    rec.fields.get("title", ""),
                    rec.fields.get("author", ""),
                    rec.fields.get("year", ""),
                    rec.raw_bib,
                    json.dumps(rec.fields, ensure_ascii=False),
                    rec.star,
                    rec.added_at,
                    rec.last_read_at,
                    labels_str,
                    has_pdf,
                    file_count,
                    has_notes,
                    has_ai_data,
                    translated_title,
                ),
            )
            conn.commit()
            # Update paper count
            self._sync_paper_count(conn)

        except sqlite3.OperationalError:
            pass  # Index may not be ready yet

    def delete(self, key: str) -> None:
        """Remove a paper from the index."""
        if not self._ready:
            return
        try:
            conn = self._get_conn()
            conn.execute("DELETE FROM papers WHERE key=?", (key,))
            conn.commit()
            self._sync_paper_count(conn)
        except sqlite3.OperationalError:
            pass

    # ── Batch file/notes sync (lightweight updates) ────────────

    def sync_file_info(self, key: str, repo) -> None:
        """Update only file counts and has_pdf for a paper."""
        if not self._ready:
            return
        try:
            conn = self._get_conn()
            file_count = 0
            has_pdf = 0
            has_notes = 0

            files_dir = repo.files_dir(key)
            if files_dir.exists():
                for f in files_dir.iterdir():
                    if f.is_file():
                        file_count += 1
                        if f.suffix.lower() == ".pdf":
                            has_pdf = 1

            if repo.notes_file(key).exists():
                has_notes = 1

            conn.execute(
                "UPDATE papers SET file_count=?, has_pdf=?, has_notes=? WHERE key=?",
                (file_count, has_pdf, has_notes, key),
            )
            conn.commit()
        except sqlite3.OperationalError:
            pass

    def sync_ai_data(self, key: str, repo) -> None:
        """Update translated_title and has_ai_data for a paper."""
        if not self._ready:
            return
        try:
            conn = self._get_conn()
            translated_title = None
            has_ai_data = 0
            ai_path = repo.ai_data_file(key)
            if ai_path.exists():
                has_ai_data = 1
                try:
                    ai_data = json.loads(ai_path.read_text(encoding="utf-8"))
                    translate_result = ai_data.get("translate", {}).get("result", {})
                    if isinstance(translate_result, dict) and translate_result.get("title"):
                        translated_title = translate_result["title"]
                except (json.JSONDecodeError, OSError):
                    pass
            conn.execute(
                "UPDATE papers SET has_ai_data=?, translated_title=? WHERE key=?",
                (has_ai_data, translated_title, key),
            )
            conn.commit()
        except sqlite3.OperationalError:
            pass

    def _sync_paper_count(self, conn) -> None:
        try:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()
            conn.execute("UPDATE _meta SET paper_count=?", (row["cnt"],))
            conn.commit()
        except sqlite3.OperationalError:
            pass

    # ── Query helpers ──────────────────────────────────────────

    def query_all(self, limit: int = 200, offset: int = 0) -> tuple[list[sqlite3.Row], int]:
        """Return paginated papers ordered by added_at descending.

        Returns (rows, total_count).
        """
        conn = self._get_conn()
        total = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()["cnt"]
        rows = conn.execute(
            "SELECT * FROM papers ORDER BY added_at DESC LIMIT ? OFFSET ?",
            (limit, offset),
        ).fetchall()
        return rows, total

    def search(
        self,
        query: str | None = None,
        year: str | None = None,
        entry_type: str | None = None,
        author: str | None = None,
        title: str | None = None,
        label: str | None = None,
        preset: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[list[sqlite3.Row], int]:
        """Search papers with structured filters and optional full-text search.

        Returns (rows, total_count).
        """
        conn = self._get_conn()

        # Handle presets that are better done via full table scan
        if preset == "starred":
            rows = conn.execute(
                "SELECT * FROM papers WHERE star IS NOT NULL ORDER BY added_at DESC"
            ).fetchall()
            filtered = self._filter_rows(rows, query, year, author, title, entry_type, label)
            total = len(filtered)
            return filtered[offset : offset + limit], total

        if preset == "recent_added":
            from datetime import timedelta

            cutoff = (datetime.now(UTC) - timedelta(days=30)).isoformat()
            rows = conn.execute(
                "SELECT * FROM papers WHERE added_at >= ? ORDER BY added_at DESC",
                (cutoff,),
            ).fetchall()
            filtered = self._filter_rows(rows, query, year, author, title, entry_type, label)
            total = len(filtered)
            return filtered[offset : offset + limit], total

        if preset == "recent_read":
            from datetime import timedelta

            cutoff = (datetime.now(UTC) - timedelta(days=30)).isoformat()
            rows = conn.execute(
                "SELECT * FROM papers WHERE last_read_at >= ? ORDER BY last_read_at DESC",
                (cutoff,),
            ).fetchall()
            filtered = self._filter_rows(rows, query, year, author, title, entry_type, label)
            total = len(filtered)
            return filtered[offset : offset + limit], total

        # Build SQL query
        conditions: list[str] = []
        params: list = []

        if date_from:
            conditions.append("added_at >= ?")
            params.append(date_from)
        if date_to:
            conditions.append("added_at <= ?")
            params.append(date_to)
        if year:
            conditions.append("year = ?")
            params.append(year)
        if entry_type:
            conditions.append("entry_type = ?")
            params.append(entry_type)
        if label:
            conditions.append("',' || labels || ',' LIKE ?")
            params.append(f"%,{label},%")
        if query:
            pass  # Handled separately via FTS
        if author:
            conditions.append("author LIKE ?")
            params.append(f"%{author}%")
        if title:
            conditions.append("title LIKE ?")
            params.append(f"%{title}%")

        if query:
            fts_query = self._sanitize_fts_query(query)
            join_sql = " FROM papers JOIN papers_fts ON papers.rowid = papers_fts.rowid"
            where_sql = " WHERE papers_fts MATCH ?"
            if conditions:
                where_sql += " AND " + " AND ".join(conditions)

            total = conn.execute(
                "SELECT COUNT(*) AS cnt" + join_sql + where_sql,
                [fts_query] + params,
            ).fetchone()["cnt"]

            rows = conn.execute(
                "SELECT papers.*"
                + join_sql
                + where_sql
                + " ORDER BY papers.added_at DESC LIMIT ? OFFSET ?",
                [fts_query] + params + [limit, offset],
            ).fetchall()
        else:
            where_clause = " AND ".join(conditions) if conditions else "1"
            total = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM papers WHERE {where_clause}", params
            ).fetchone()["cnt"]
            rows = conn.execute(
                f"SELECT * FROM papers WHERE {where_clause} ORDER BY added_at DESC"
                " LIMIT ? OFFSET ?",
                params + [limit, offset],
            ).fetchall()

        return rows, total

    @staticmethod
    def _sanitize_fts_query(query: str) -> str:
        """Sanitize user query for FTS5 MATCH syntax."""
        # Escape special FTS5 characters: ^ * " ( ) ~ + -
        import re as _re

        sanitized = _re.sub(r'["*()~+\-^]', " ", query).strip()
        if not sanitized:
            return ""
        # Use prefix matching for each word
        terms = sanitized.split()
        return " AND ".join(f'"{t}"*' for t in terms)

    @staticmethod
    def _filter_rows(
        rows: list[sqlite3.Row],
        query: str | None,
        year: str | None,
        author: str | None,
        title: str | None,
        entry_type: str | None,
        label: str | None,
    ) -> list[sqlite3.Row]:
        """Apply text-pattern filters to an already-fetched row list."""
        query_l = (query or "").lower().strip()
        year_l = (year or "").lower().strip()
        author_l = (author or "").lower().strip()
        title_l = (title or "").lower().strip()
        entry_type_l = (entry_type or "").lower().strip()
        label_l = (label or "").strip()

        matched: list[sqlite3.Row] = []
        for row in rows:
            # FTS already handles general query, but if no FTS was used, apply here
            if query_l:
                haystack = "\n".join(
                    [
                        row["key"],
                        row["title"],
                        row["author"],
                        row["year"],
                        row["raw_bib"],
                    ]
                ).lower()
                if query_l not in haystack:
                    continue
            if year_l and year_l not in (row["year"] or "").lower():
                continue
            if author_l and author_l not in (row["author"] or "").lower():
                continue
            if entry_type_l and entry_type_l != row["entry_type"].lower():
                continue
            if title_l and title_l not in (row["title"] or "").lower():
                continue
            if label_l:
                row_labels = (row["labels"] or "").split(",")
                if label_l not in row_labels:
                    continue
            matched.append(row)
        return matched

    def calendar_counts(self, year: str | None = None) -> dict[str, int]:
        """Return a map of YYYY-MM-DD -> count for papers added on each day."""
        conn = self._get_conn()
        if year:
            rows = conn.execute(
                "SELECT substr(added_at, 1, 10) AS day, COUNT(*) AS cnt "
                "FROM papers WHERE added_at LIKE ? AND added_at != '' "
                "GROUP BY day ORDER BY day",
                (f"{year}%",),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT substr(added_at, 1, 10) AS day, COUNT(*) AS cnt "
                "FROM papers WHERE added_at != '' "
                "GROUP BY day ORDER BY day"
            ).fetchall()
        return {row["day"]: row["cnt"] for row in rows}

    def get_stats(self) -> dict:
        """Return aggregate stats from the index."""
        conn = self._get_conn()
        total = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()["cnt"]
        by_type = {
            row["entry_type"]: row["cnt"]
            for row in conn.execute(
                "SELECT entry_type, COUNT(*) AS cnt FROM papers "
                "WHERE entry_type != '' GROUP BY entry_type ORDER BY cnt DESC"
            ).fetchall()
        }
        by_year = {
            row["year"]: row["cnt"]
            for row in conn.execute(
                "SELECT year, COUNT(*) AS cnt FROM papers "
                "WHERE year != '' GROUP BY year ORDER BY year DESC"
            ).fetchall()
        }
        starred = conn.execute(
            "SELECT COUNT(*) AS cnt FROM papers WHERE star IS NOT NULL"
        ).fetchone()["cnt"]
        return {"total": total, "by_type": by_type, "by_year": by_year, "starred": starred}
