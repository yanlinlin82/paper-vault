"""SQLite-based index for fast paper listing and search.

Architecture
------------
- File system remains the source of truth.
- SQLite index is a cache for reads only.
- Every write path in PaperRepository also upserts into the index.
- If the index is missing or stale, it's rebuilt from files.
"""

from __future__ import annotations

import functools
import json
import logging
import re
import sqlite3
import sys
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path

from .bibtex import arxiv_from_fields, parse_entries
from .label_manager import LabelsDataError
from .paper_urls import urls_from_fields_and_meta
from .sql_like import (
    ESCAPE_CLAUSE,
    contains_pattern,
    delimited_pattern,
    delimited_prefix_pattern,
    prefix_pattern,
)
from .task_progress import TaskProgress

logger = logging.getLogger(__name__)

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
    urls TEXT NOT NULL DEFAULT '[]',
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


_KEY_FILTER_CHUNK = 500


def _venue_field(field: str) -> str:
    """SQL expression for a trimmed, non-empty BibTeX field from ``fields_json``."""
    whitespace = "' ' || char(9) || char(10) || char(13)"
    return (
        "NULLIF(TRIM(COALESCE("
        f"json_extract(papers.fields_json, '$.{field}'), ''), "
        f"{whitespace}), '')"
    )


_VENUE_FIELDS = {
    name: _venue_field(name)
    for name in (
        "journal",
        "journaltitle",
        "booktitle",
        "archiveprefix",
        "eprinttype",
        "eprint",
        "doi",
        "url",
        "howpublished",
        "publisher",
    )
}
_VENUE_EPRINT_PREFIX = (
    f"COALESCE({_VENUE_FIELDS['archiveprefix']}, "
    f"{_VENUE_FIELDS['eprinttype']}, 'arXiv')"
)
_VENUE_EPRINT_PREFIX_NORMALIZED = (
    f"CASE WHEN LOWER({_VENUE_EPRINT_PREFIX}) = 'arxiv' "
    f"THEN 'arXiv' ELSE {_VENUE_EPRINT_PREFIX} END"
)
_VENUE_EPRINT = (
    f"({_VENUE_EPRINT_PREFIX_NORMALIZED} || ':' || {_VENUE_FIELDS['eprint']})"
)
_VENUE_URL = f"LOWER(COALESCE({_VENUE_FIELDS['url']}, ''))"
_VENUE_DOI = (
    f"CASE WHEN LOWER({_VENUE_FIELDS['doi']}) LIKE '10.1101/%' THEN "
    f"CASE WHEN INSTR({_VENUE_URL}, 'medrxiv') > 0 THEN 'medRxiv' "
    f"WHEN INSTR({_VENUE_URL}, 'biorxiv') > 0 THEN 'bioRxiv' "
    "ELSE 'bioRxiv/medRxiv' END END"
)
#: Mirrors :func:`paper_vault.bibtex.venue_from_fields` in SQL so the index and
#: the filesystem fallback agree on what "journal" means when sorting.
_VENUE_SQL = (
    "COALESCE("
    f"{_VENUE_FIELDS['journal']}, {_VENUE_FIELDS['journaltitle']}, "
    f"{_VENUE_FIELDS['booktitle']}, {_VENUE_EPRINT}, {_VENUE_DOI}, "
    f"{_VENUE_FIELDS['howpublished']}, {_VENUE_FIELDS['publisher']}, ''"
    ")"
)


def _keys_condition(
    keys: set[str], column: str = "papers.key"
) -> tuple[str, list[str]]:
    """SQL condition restricting *column* to *keys*.

    An empty set restricts to nothing (``1 = 0``) rather than meaning "no
    filter".  The list is chunked because SQLite caps the number of bound
    parameters per statement.
    """
    values = sorted(keys)
    if not values:
        return "1 = 0", []
    clauses: list[str] = []
    params: list[str] = []
    for start in range(0, len(values), _KEY_FILTER_CHUNK):
        chunk = values[start : start + _KEY_FILTER_CHUNK]
        placeholders = ",".join("?" * len(chunk))
        clauses.append(f"{column} IN ({placeholders})")
        params.extend(chunk)
    return (clauses[0] if len(clauses) == 1 else "(" + " OR ".join(clauses) + ")"), params


def _labels_column(labels: list[str]) -> str:
    """Render a paper's labels exactly as the index stores them.

    Mirrors ``_load_for_index``/``upsert``: path segments trimmed, the legacy
    reserved label ``starred`` dropped, entries joined with ``,``.
    """
    return ",".join(
        "/".join(part.strip() for part in label.split("/") if part.strip())
        for label in labels
        if label != "starred"
    )


def _changed_since(repo, key: str, since_ns: int) -> bool:
    """True when any index-relevant file for *key* changed after *since_ns*."""
    key_dir = repo.key_dir(key)
    for name in ("meta.bib", "meta.json", "ai-data.json", "notes.md", "files"):
        try:
            if (key_dir / name).stat().st_mtime_ns >= since_ns:
                return True
        except OSError:
            continue
    return False


def _locked(method):
    """Serialize access to the shared SQLite connection."""

    @functools.wraps(method)
    def wrapper(self, *args, **kwargs):
        with self._conn_lock:
            return method(self, *args, **kwargs)

    return wrapper


class PaperDbIndex:
    """SQLite index built on top of a PaperRepository."""

    SCHEMA_VERSION = 2

    # Sort columns that can be used in ORDER BY
    #: Qualified with ``papers.`` because a full-text search joins
    #: ``papers_fts``, which repeats several of these column names.
    SORT_COLUMNS: dict[str, str] = {
        "title": "papers.title",
        "author": "papers.author",
        "year": "papers.year",
        "journal": _VENUE_SQL,
        "added_at": "papers.added_at",
        "star": "papers.star",
        "pdf": "papers.has_pdf",
        "notes": "papers.has_notes",
        "labels": "papers.labels",
    }

    def __init__(self, root: Path) -> None:
        self._db_path = root / "index.db"
        self._conn: sqlite3.Connection | None = None
        self._conn_lock = threading.RLock()
        self.progress = TaskProgress()
        self._ready = False
        self._needs_reconnect = threading.Event()

    # ── Connection management ──────────────────────────────────

    def _get_conn(self) -> sqlite3.Connection:
        with self._conn_lock:
            if self._needs_reconnect.is_set() and self._conn is not None:
                # Do NOT close the old connection -- other threads may still
                # be executing queries on it.  Let it be garbage-collected
                # naturally once all references are gone.
                self._conn = None
                self._needs_reconnect.clear()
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

    def _discard_index_db(self) -> None:
        """Delete a corrupt index.db so a rebuild can recreate it.

        The index is a rebuildable cache over the filesystem, so deleting it is
        safe.  Sidecars are removed too: a stale ``-wal``/``-shm`` paired with
        the recreated database would confuse SQLite's recovery.
        """
        for suffix in ("", "-wal", "-shm"):
            path = Path(f"{self._db_path}{suffix}")
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                print(
                    f"  [index] could not remove {path.name}: {exc}",
                    file=sys.stderr,
                    flush=True,
                )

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

    def _labels_drift_from(self, repo, conn: sqlite3.Connection) -> bool:
        """True when the index's cached labels disagree with labels.json.

        ``labels.json`` is the source of truth for which paper carries which
        label; the ``labels`` column is a copy of it.  Comparing the rendered
        strings per paper catches renamed, added and removed associations,
        including ones that keep the total number of labelled papers the same.
        Orphan entries in labels.json (a key whose paper no longer exists) are
        ignored: they are invisible in the library and a rebuild cannot
        materialise them.
        """
        try:
            paper_labels = repo.labels.load_labels_data().get("paper_labels", {}) or {}
        except LabelsDataError:
            # The label endpoints report a corrupt labels.json; here it must not
            # fail startup nor queue a rebuild that would fail the same way.
            logger.warning("labels.json unreadable; skipping the index label check")
            return False
        for row in conn.execute("SELECT key, labels FROM papers"):
            expected = _labels_column(paper_labels.get(row["key"], []))
            if expected != (row["labels"] or ""):
                logger.debug(
                    "index labels for %s are %r, labels.json says %r",
                    row["key"],
                    row["labels"],
                    expected,
                )
                return True
        return False

    def ensure_index(self, repo) -> bool:
        """Check whether a full rebuild is needed.

        Only reads schema info — does NOT create or lock tables, to
        avoid conflicts with the async rebuild thread.

        Returns True if a full rebuild is needed.  A corrupt file is discarded
        so the rebuild can recreate it.
        """
        if self._ready:
            return False
        try:
            conn = self._get_conn()
            has_tables = bool(
                conn.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='papers'"
                ).fetchone()
            )
            if not has_tables:
                return True
            version = self._get_schema_version()
            if version < self.SCHEMA_VERSION:
                return True
            # Check paper count — if the rebuild was interrupted, the
            # index will have fewer papers than the filesystem.
            try:
                row = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()
                indexed_count = row["paper_count"] if row else 0
                key_count = len(repo.list_keys())
                if indexed_count != key_count:
                    return True
            except (sqlite3.OperationalError, sqlite3.DatabaseError):
                return True
            # Paper counts can match while the cached ``labels`` column no
            # longer reflects labels.json (a bulk reorganisation script, a
            # second instance, a restored backup).  That drift is invisible
            # otherwise and makes every label click answer "no papers", so
            # the labels are compared too.
            if self._labels_drift_from(repo, conn):
                logger.info(
                    "index labels no longer match labels.json; scheduling a rebuild"
                )
                return True
            # Index exists, schema matches, count and labels match — ready
            self._ready = True
            return False
        except sqlite3.OperationalError:
            # Transient (e.g. locked, or tables dropped by a concurrent
            # rebuild).  Leave the file in place and just ask for a rebuild.
            return True
        except sqlite3.DatabaseError as exc:
            # The index file itself is unreadable (e.g. "file is not a
            # database").  The connection is bad and a rebuild against the
            # same file would fail too, so discard the corrupt cache and
            # request a full rebuild instead of crashing startup.
            self._needs_reconnect.set()
            print(
                f"  [index] index.db is unreadable ({exc}); discarding and rebuilding.",
                file=sys.stderr,
                flush=True,
            )
            self._discard_index_db()
            return True

    # ── Rebuild (full) ──────────────────────────────────────────

    def _load_for_index(self, key: str, repo, labels: dict[str, list[str]]) -> dict | None:
        """Load a paper's index data directly from the filesystem.

        Uses the canonical BibTeX parser so nested braces and multiline field
        values are indexed exactly as the rest of the application sees them.
        """
        key_dir = repo.key_dir(key)
        bib_path = key_dir / "meta.bib"
        if not bib_path.exists():
            return None

        raw = bib_path.read_text(encoding="utf-8")
        try:
            entries = parse_entries(raw)
        except ValueError:
            return None
        if not entries:
            return None
        entry = entries[0]
        entry_type = entry.entry_type
        fields = entry.fields

        # Read extra metadata from meta.json
        meta_path = key_dir / "meta.json"
        meta: dict = {}
        if meta_path.exists():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                pass

        added_at = meta.get("added_at")
        if not added_at:
            try:
                added_at = datetime.fromtimestamp(bib_path.stat().st_mtime, tz=UTC).isoformat()
            except OSError:
                added_at = None

        # Labels (normalise path segments to strip spaces around /).  The
        # reserved legacy "starred" label is translated to the star field on
        # read and must not re-enter the index.
        labels_str = _labels_column(labels.get(key, []))

        # Files
        has_pdf = 0
        file_count = 0
        files_dir = repo.files_dir(key)
        if files_dir.exists():
            for f in files_dir.iterdir():
                if f.is_file():
                    file_count += 1
                    if f.suffix.lower() == ".pdf":
                        has_pdf = 1

        # Notes
        has_notes = 1 if repo.notes_file(key).exists() else 0

        # AI data (translated title)
        has_ai_data = 0
        translated_title = None
        ai_path = repo.ai_data_file(key)
        if ai_path.exists():
            has_ai_data = 1
            try:
                ai_data = json.loads(ai_path.read_text(encoding="utf-8"))
                tr = ai_data.get("translate", {}).get("result", {})
                if isinstance(tr, dict) and tr.get("title"):
                    translated_title = tr["title"]
            except (json.JSONDecodeError, OSError):
                pass

        return {
            "key": key,
            "entry_type": entry_type,
            "title": fields.get("title", ""),
            "author": fields.get("author", ""),
            "year": fields.get("year", ""),
            "raw_bib": raw,
            "fields_json": json.dumps(fields, ensure_ascii=False),
            "urls_json": json.dumps(
                urls_from_fields_and_meta(fields, meta), ensure_ascii=False
            ),
            "star": meta.get("star"),
            "added_at": added_at,
            "last_read_at": meta.get("last_read_at"),
            "labels_str": labels_str,
            "has_pdf": has_pdf,
            "file_count": file_count,
            "has_notes": has_notes,
            "has_ai_data": has_ai_data,
            "translated_title": translated_title,
        }

    def _insert_paper_row(self, cur, rec: dict) -> None:
        """Insert (or replace) one index row from a ``_load_for_index()`` result."""
        cur.execute(
            """INSERT OR REPLACE INTO papers
            (key, entry_type, title, author, year, raw_bib, fields_json, urls,
             star, added_at, last_read_at, labels,
             has_pdf, file_count, has_notes, has_ai_data, translated_title)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                rec["key"],
                rec["entry_type"],
                rec["title"],
                rec["author"],
                rec["year"],
                rec["raw_bib"],
                rec["fields_json"],
                rec["urls_json"],
                rec["star"],
                rec["added_at"],
                rec["last_read_at"],
                rec["labels_str"],
                rec["has_pdf"],
                rec["file_count"],
                rec["has_notes"],
                rec["has_ai_data"],
                rec["translated_title"],
            ),
        )

    def rebuild(self, repo, progress_callback=None) -> None:
        """Rebuild the entire index from the file system.

        Parameters
        ----------
        repo : PaperRepository
            The repository to read papers from.
        progress_callback : callable or None
            Called with (current, total, phase) during processing.
        """
        # Keep a small margin so a filesystem with coarse mtime granularity
        # still reports files written just after the rebuild started.
        started_ns = time.time_ns() - 1_000_000_000
        keys = repo.list_keys()
        total = len(keys)
        self.progress.start(total)
        self.progress._update(phase="scanning")

        # Pre-load all labels once (avoids repeated file I/O)
        labels_data = repo.labels.load_labels_data()
        all_labels: dict[str, list[str]] = labels_data.get("paper_labels", {})

        print(
            f"  [index] {total} papers to index",
            file=sys.__stdout__,
            flush=True,
        )

        # Use a separate connection for the rebuild.
        # Do NOT change journal_mode - the main connection (from
        # ensure_index -> _get_conn) already opened the database
        # in WAL mode, and we cannot switch modes while it is open.
        db_path = self._db_path
        db_path.parent.mkdir(parents=True, exist_ok=True)
        cxn = sqlite3.connect(str(db_path))
        cxn.execute("PRAGMA busy_timeout=30000")

        try:
            cxn.executescript("""
                DROP TABLE IF EXISTS papers_fts;
                DROP TABLE IF EXISTS papers;
                DROP TABLE IF EXISTS _meta;
            """)
            cxn.executescript(SCHEMA_SQL)

            self.progress._update(phase="indexing")

            cur = cxn.cursor()
            cur.execute("BEGIN")

            batch_count = 0
            log_every = max(1, total // 100)  # log every ~1%
            for i, key in enumerate(keys):
                try:
                    rec = self._load_for_index(key, repo, all_labels)
                except Exception as exc:
                    print(
                        f"  [index] skip {key}: {exc}",
                        file=sys.__stdout__,
                        flush=True,
                    )
                    rec = None
                if rec is None:
                    print(
                        f"  [index] skip {key}: unparseable or missing meta.bib",
                        file=sys.__stdout__,
                        flush=True,
                    )
                    if progress_callback:
                        progress_callback(i + 1, total, "indexing")
                    self.progress.advance()
                    continue

                self._insert_paper_row(cur, rec)

                batch_count += 1
                if batch_count >= 500:
                    cur.execute("COMMIT")
                    # Mark index as ready after the first batch so
                    # the frontend can start showing papers immediately.
                    if not self._ready:
                        self._needs_reconnect.set()
                        self._ready = True
                        print(
                            "  [index] First batch committed, index now ready for reads.",
                            file=sys.__stdout__,
                            flush=True,
                        )
                    cur.execute("BEGIN")
                    batch_count = 0

                if progress_callback:
                    progress_callback(i + 1, total, "indexing")
                self.progress.advance()
                if (i + 1) % log_every == 0 or i == total - 1:
                    pct = 100.0 * (i + 1) / total
                    print(
                        f"  [index] {pct:.0f}%  ({i + 1}/{total})",
                        file=sys.__stdout__,
                        flush=True,
                    )

            cur.execute("COMMIT")

            # Reconcile with the filesystem: papers added or removed while the
            # rebuild was running were not picked up (incremental upserts and
            # deletes are skipped while the index is not ready yet), so close
            # the gap before marking the index ready.
            current_keys = repo.list_keys()
            indexed_keys = {row[0] for row in cxn.execute("SELECT key FROM papers").fetchall()}
            recon_added = [k for k in current_keys if k not in indexed_keys]
            recon_removed = [k for k in indexed_keys if k not in current_keys]
            if recon_added or recon_removed:
                print(
                    f"  [index] reconcile: +{len(recon_added)} -{len(recon_removed)} "
                    "papers changed during rebuild",
                    file=sys.__stdout__,
                    flush=True,
                )
                cur.execute("BEGIN")
                for k in recon_added:
                    try:
                        rec = self._load_for_index(k, repo, all_labels)
                    except Exception as exc:
                        print(
                            f"  [index] reconcile: skip {k}: {exc}",
                            file=sys.__stdout__,
                            flush=True,
                        )
                        rec = None
                    if rec is not None:
                        self._insert_paper_row(cur, rec)
                for k in recon_removed:
                    cur.execute("DELETE FROM papers WHERE key=?", (k,))
                cur.execute("COMMIT")

            # Edits to *existing* papers during the rebuild are not covered by
            # the add/remove reconciliation above: the row was already indexed
            # from the old content. Re-read every paper whose files changed
            # since the rebuild started.
            changed = [k for k in current_keys if _changed_since(repo, k, started_ns)]
            if changed:
                print(
                    f"  [index] reconcile: re-reading {len(changed)} changed papers",
                    file=sys.__stdout__,
                    flush=True,
                )
                fresh_labels = repo.labels.load_labels_data().get("paper_labels", {})
                cur.execute("BEGIN")
                for k in changed:
                    try:
                        rec = self._load_for_index(k, repo, fresh_labels)
                    except Exception as exc:
                        print(
                            f"  [index] reconcile: skip {k}: {exc}",
                            file=sys.__stdout__,
                            flush=True,
                        )
                        rec = None
                    if rec is not None:
                        self._insert_paper_row(cur, rec)
                    else:
                        cur.execute("DELETE FROM papers WHERE key=?", (k,))
                cur.execute("COMMIT")

            self.progress._update(phase="rebuilding FTS index")
            if progress_callback:
                progress_callback(total, total, "rebuilding FTS index")
            cxn.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild')")
            cxn.commit()

            # Store the number of rows actually indexed (not len(keys)): keys
            # that failed to load were skipped and must not count, otherwise
            # any later upsert would resync paper_count to the table row count
            # and ensure_index() would demand a rebuild on the next startup.
            indexed_total = cxn.execute("SELECT COUNT(*) FROM papers").fetchone()[0]
            cxn.execute(
                "INSERT OR REPLACE INTO _meta (schema_version, rebuilt_at, paper_count) "
                "VALUES (?, ?, ?)",
                (self.SCHEMA_VERSION, datetime.now(UTC).isoformat(), indexed_total),
            )
            cxn.commit()

            self._needs_reconnect.set()
            self._ready = True
            self.progress.finish()

        except Exception as exc:
            # A partial index must not advertise itself as ready: reads would
            # silently miss the papers that were not reached.
            self._ready = False
            self._needs_reconnect.set()
            self.progress.fail(str(exc))
            raise

        finally:
            cxn.close()

    # ── Incremental sync ───────────────────────────────────────

    @_locked
    def upsert(self, key: str, repo, *, labels: list[str] | None = None) -> None:
        """Insert or update a single paper in the index.

        ``labels`` lets batch callers pass the already-written label list so
        the upsert does not re-read ``labels.json`` for every affected paper.
        """
        if not self._ready:
            return
        try:
            conn = self._get_conn()
            rec = repo.load(key, labels=labels)
            if rec is None:
                self.delete(key)
                return

            # Normalise label names (strip whitespace from each path segment)
            # before storing in the index, so queries match correctly.  Same
            # rendering as ``_load_for_index``, so the label-drift check in
            # ``ensure_index`` compares like with like.
            labels_str = _labels_column(rec.labels)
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
                (key, entry_type, title, author, year, raw_bib, fields_json, urls,
                 star, added_at, last_read_at, labels,
                 has_pdf, file_count, has_notes, has_ai_data, translated_title)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    rec.key,
                    rec.entry_type,
                    rec.fields.get("title", ""),
                    rec.fields.get("author", ""),
                    rec.fields.get("year", ""),
                    rec.raw_bib,
                    json.dumps(rec.fields, ensure_ascii=False),
                    json.dumps(rec.urls, ensure_ascii=False),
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

        except sqlite3.Error as exc:
            logger.warning("Index upsert skipped for %s: %s", key, exc)

    @_locked
    def delete(self, key: str) -> None:
        """Remove a paper from the index."""
        if not self._ready:
            return
        try:
            conn = self._get_conn()
            conn.execute("DELETE FROM papers WHERE key=?", (key,))
            conn.commit()
            self._sync_paper_count(conn)
        except sqlite3.Error as exc:
            logger.warning("Index delete skipped for %s: %s", key, exc)

    # ── Batch file/notes sync (lightweight updates) ────────────

    @_locked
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

            cur = conn.execute(
                "UPDATE papers SET file_count=?, has_pdf=?, has_notes=? WHERE key=?",
                (file_count, has_pdf, has_notes, key),
            )
            if cur.rowcount == 0:
                # The row is missing (e.g. the paper directory was added on
                # disk while the index was already ready).  Insert it with the
                # fresh file flags; upsert shares this RLock and commits.
                self.upsert(key, repo)
                return
            conn.commit()
        except sqlite3.Error as exc:
            logger.warning("Index file sync skipped for %s: %s", key, exc)

    @_locked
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
        except sqlite3.Error as exc:
            logger.warning("Index AI sync skipped for %s: %s", key, exc)

    def _sync_paper_count(self, conn) -> None:
        try:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()
            conn.execute("UPDATE _meta SET paper_count=?", (row["cnt"],))
            conn.commit()
        except sqlite3.Error as exc:
            logger.warning("Index paper count sync skipped: %s", exc)

    # ── Query helpers ──────────────────────────────────────────

    @_locked
    def position_of(
        self,
        key: str,
        sort_by: str | None = None,
        sort_dir: str | None = None,
    ) -> int | None:
        """Return the zero-based position of *key* in the given ordering.

        Uses the same ORDER BY (including the ``key`` tiebreaker) as
        :meth:`search`, so the caller can page straight to the paper even when
        it is far beyond any client-side cache.  Returns ``None`` when the
        index is not ready or the key is absent.
        """
        if not self._ready:
            return None
        conn = self._get_conn()
        order_col = self.SORT_COLUMNS.get(sort_by or "", "added_at")
        order_dir = "ASC" if sort_dir == "asc" else "DESC"
        # Let SQLite rank the rows and return only the requested one; the old
        # implementation transferred the whole library to Python per lookup.
        row = conn.execute(
            "SELECT pos FROM ("
            f"SELECT key, ROW_NUMBER() OVER (ORDER BY {order_col} {order_dir}, key ASC)"
            " - 1 AS pos FROM papers"
            ") WHERE key = ?",
            (key,),
        ).fetchone()
        return row["pos"] if row else None

    def query_all(self, limit: int = 200, offset: int = 0) -> tuple[list[sqlite3.Row], int]:
        """Return paginated papers ordered by added_at descending.

        Returns (rows, total_count).
        """
        with self._conn_lock:
            conn = self._get_conn()
            row = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()
            total = row["cnt"] if row else 0
            rows = conn.execute(
                "SELECT * FROM papers ORDER BY added_at DESC LIMIT ? OFFSET ?",
                (limit, offset),
            ).fetchall()
            return rows, total

    def _build_filters(
        self,
        *,
        entry_type: str | None = None,
        preset: str | None = None,
        query: str | None = None,
        label: str | None = None,
        label_include_sub: bool = False,
        keys: set[str] | None = None,
        author: str | None = None,
        title: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
    ) -> tuple[list[str], list, bool, bool]:
        """Build SQL predicates shared by :meth:`search` and :meth:`calendar_counts`.

        Returns ``(conditions, params, uses_fts, invalid_query)``.  The lists are
        parallel; when ``uses_fts`` is true the caller must join ``papers_fts``
        so the ``MATCH`` predicate resolves.  ``invalid_query`` means the query
        had no FTS terms left after sanitizing and the caller should return an
        empty result.
        """
        conditions: list[str] = []
        params: list = []

        if preset == "starred":
            conditions.append("papers.star IS NOT NULL")
        elif preset == "recent_added":
            cutoff = (datetime.now(UTC) - timedelta(days=30)).isoformat()
            conditions.append("papers.added_at >= ?")
            params.append(cutoff)
        elif preset == "recent_read":
            cutoff = (datetime.now(UTC) - timedelta(days=30)).isoformat()
            conditions.append("papers.last_read_at >= ?")
            params.append(cutoff)
        elif preset == "unlabeled":
            conditions.append("(papers.labels IS NULL OR papers.labels = '')")

        if date_from:
            conditions.append("papers.added_at >= ?")
            params.append(date_from)
        if date_to:
            # Use exclusive upper bound: convert YYYY-MM-DD -> next day
            # so that ISO timestamps like "2026-01-15T10:30:00" are included.
            next_day = datetime.fromisoformat(date_to) + timedelta(days=1)
            conditions.append("papers.added_at < ?")
            params.append(next_day.isoformat())
        if entry_type:
            conditions.append("papers.entry_type = ?")
            params.append(entry_type)
        if keys is not None:
            # An explicit key set wins over the cached label column: the caller
            # resolved the label filter against labels.json, the source of
            # truth, so the index's own (possibly stale) copy must not narrow
            # or widen the result.
            condition, key_params = _keys_condition(keys)
            conditions.append(condition)
            params.extend(key_params)
        elif label:
            # Support comma-separated multiple labels (AND logic)
            for lbl in label.split(","):
                lbl = lbl.strip()
                if not lbl:
                    continue
                if label_include_sub:
                    conditions.append(
                        f"(',' || papers.labels || ',' LIKE ?{ESCAPE_CLAUSE} "
                        f"OR ',' || papers.labels || ',' LIKE ?{ESCAPE_CLAUSE})"
                    )
                    params.append(delimited_pattern(lbl))
                    params.append(delimited_prefix_pattern(lbl))
                else:
                    conditions.append(
                        f"',' || papers.labels || ',' LIKE ?{ESCAPE_CLAUSE}"
                    )
                    params.append(delimited_pattern(lbl))
        if author:
            conditions.append(f"papers.author LIKE ?{ESCAPE_CLAUSE}")
            params.append(contains_pattern(author))
        if title:
            conditions.append(f"papers.title LIKE ?{ESCAPE_CLAUSE}")
            params.append(contains_pattern(title))

        query_text = (query or "").strip()
        fts_query = self._sanitize_fts_query(query_text) if query_text else ""
        if query_text and not fts_query:
            return conditions, params, False, True
        if fts_query:
            conditions.append("papers_fts MATCH ?")
            params.append(fts_query)
        return conditions, params, bool(fts_query), False

    def search(
        self,
        query: str | None = None,
        year: str | None = None,
        entry_type: str | None = None,
        author: str | None = None,
        title: str | None = None,
        label: str | None = None,
        label_include_sub: bool = False,
        keys: set[str] | None = None,
        preset: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        sort_by: str | None = None,
        sort_dir: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[list[sqlite3.Row], int]:
        """Search papers with structured filters and optional full-text search.

        Returns (rows, total_count).  On transient errors (e.g. connection
        closed by concurrent rebuild) the query is retried once.
        """
        # Hold the connection lock for the entire method so that no other
        # thread can close/replace the connection mid-query (see _get_conn).
        with self._conn_lock:
            try:
                return self._search_locked(
                    query=query,
                    year=year,
                    entry_type=entry_type,
                    author=author,
                    title=title,
                    label=label,
                    label_include_sub=label_include_sub,
                    keys=keys,
                    preset=preset,
                    date_from=date_from,
                    date_to=date_to,
                    sort_by=sort_by,
                    sort_dir=sort_dir,
                    limit=limit,
                    offset=offset,
                )
            except (sqlite3.OperationalError, sqlite3.DatabaseError):
                # Transient error (e.g. tables dropped/recreated by a
                # concurrent rebuild, or the connection was invalidated by
                # _needs_reconnect). Drop the stale connection and retry once
                # against the current schema.
                self._needs_reconnect.set()
                return self._search_locked(
                    query=query,
                    year=year,
                    entry_type=entry_type,
                    author=author,
                    title=title,
                    label=label,
                    label_include_sub=label_include_sub,
                    keys=keys,
                    preset=preset,
                    date_from=date_from,
                    date_to=date_to,
                    sort_by=sort_by,
                    sort_dir=sort_dir,
                    limit=limit,
                    offset=offset,
                )

    def _search_locked(
        self,
        query: str | None = None,
        year: str | None = None,
        entry_type: str | None = None,
        author: str | None = None,
        title: str | None = None,
        label: str | None = None,
        label_include_sub: bool = False,
        keys: set[str] | None = None,
        preset: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        sort_by: str | None = None,
        sort_dir: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> tuple[list[sqlite3.Row], int]:
        """Internal: execute search while _conn_lock is held."""
        conn = self._get_conn()

        # ``query`` may consist only of FTS5 operators ("*", "(", "~", …), which
        # leaves no searchable term.  ``MATCH ''`` is a syntax error and nothing
        # could match anyway, so answer with an empty page instead of raising and
        # pushing the caller onto the full filesystem scan.  Whitespace-only input
        # carries no term either and is treated as "no query", matching the
        # filesystem path.
        conditions, params, use_fts, invalid_query = self._build_filters(
            entry_type=entry_type,
            preset=preset,
            query=query,
            label=label,
            label_include_sub=label_include_sub,
            keys=keys,
            author=author,
            title=title,
            date_from=date_from,
            date_to=date_to,
        )
        if invalid_query:
            return [], 0

        if year:
            if year == "unknown":
                # Same meaning as the filesystem path: no recorded year.
                conditions.append("(papers.year IS NULL OR papers.year = '')")
            else:
                conditions.append("papers.year = ?")
                params.append(year)

        order_col = self.SORT_COLUMNS.get(sort_by or "", "added_at")
        order_dir = "ASC" if sort_dir == "asc" else "DESC"
        # A deterministic tiebreaker keeps pagination stable and lets
        # position_of() reproduce exactly the same ordering.
        order_sql = f"ORDER BY {order_col} {order_dir}, papers.key ASC"

        if use_fts:
            join_sql = " FROM papers JOIN papers_fts ON papers.rowid = papers_fts.rowid"
            where_clause = " AND ".join(conditions) if conditions else "1"
            row = conn.execute(
                "SELECT COUNT(*) AS cnt" + join_sql + f" WHERE {where_clause}",
                params,
            ).fetchone()
            total = row["cnt"] if row else 0
            rows = conn.execute(
                "SELECT papers.*"
                + join_sql
                + f" WHERE {where_clause} {order_sql} LIMIT ? OFFSET ?",
                params + [limit, offset],
            ).fetchall()
        else:
            where_clause = " AND ".join(conditions) if conditions else "1"
            row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM papers WHERE {where_clause}", params
            ).fetchone()
            total = row["cnt"] if row else 0
            rows = conn.execute(
                f"SELECT * FROM papers WHERE {where_clause} {order_sql} LIMIT ? OFFSET ?",
                params + [limit, offset],
            ).fetchall()

        return rows, total

    @staticmethod
    def _fts_terms(query: str) -> list[str]:
        """Split *query* into searchable terms after stripping FTS syntax."""
        sanitized = re.sub(r'["*()~+\-^]', " ", query).strip()
        return sanitized.split() if sanitized else []

    @staticmethod
    def _sanitize_fts_query(query: str) -> str:
        """Sanitize user query for FTS5 MATCH syntax."""
        # Use prefix matching for each word
        terms = PaperDbIndex._fts_terms(query)
        return " AND ".join(f'"{t}"*' for t in terms)

    @_locked
    def calendar_counts(
        self,
        year: str | None = None,
        label: str | None = None,
        keys: set[str] | None = None,
        entry_type: str | None = None,
        preset: str | None = None,
        query: str | None = None,
        label_include_sub: bool = False,
    ) -> dict[str, int]:
        """Return a map of YYYY-MM-DD -> count for papers added on each day.

        Supports the same combined paper filters as :meth:`search` (entry type,
        preset, FTS query and label/keys including sub-labels and comma AND).
        ``year`` filters by the ``added_at`` prefix, not the publication year.
        ``keys`` takes precedence over ``label`` for the same reason as in
        ``search``: the caller resolved the filter against labels.json, whose
        answers must not be second-guessed by the cached ``labels`` column.
        """
        conn = self._get_conn()
        conditions, params, use_fts, invalid_query = self._build_filters(
            entry_type=entry_type,
            preset=preset,
            query=query,
            label=label,
            label_include_sub=label_include_sub,
            keys=keys,
        )
        if invalid_query:
            return {}

        where_clauses = ["papers.added_at != ''", *conditions]
        if year:
            where_clauses.append(f"papers.added_at LIKE ?{ESCAPE_CLAUSE}")
            params.append(prefix_pattern(year))

        base_query = (
            "SELECT substr(papers.added_at, 1, 10) AS day, COUNT(*) AS cnt "
            "FROM papers"
        )
        if use_fts:
            base_query += " JOIN papers_fts ON papers.rowid = papers_fts.rowid"

        where_sql = " AND ".join(where_clauses)
        full_sql = f"{base_query} WHERE {where_sql} GROUP BY day ORDER BY day"
        rows = conn.execute(full_sql, params).fetchall()
        return {row["day"]: row["cnt"] for row in rows}

    @_locked
    def identifier_rows(self) -> list[dict]:
        """Return ``[{key, pmid, doi, arxiv, url}]`` for every paper in the index.

        One pass over the papers table (``fields_json``), so callers avoid
        reading every ``meta.bib``.  DOIs are normalized (lowercase, trailing
        dot stripped) to match how inbox entries and the citation graph are
        keyed.  ``url`` is kept verbatim; only the browser-extension bridge
        looks at it, to recognise a page it has already stored.  On a database
        error an empty list is returned (the caller decides how to degrade).
        """
        out: list[dict] = []
        try:
            rows = self._exec("SELECT key, fields_json, urls FROM papers").fetchall()
        except sqlite3.OperationalError:
            return out
        for row in rows:
            try:
                fields = json.loads(row["fields_json"] or "{}")
            except (json.JSONDecodeError, TypeError):
                continue
            try:
                urls = json.loads(row["urls"] or "[]")
            except (json.JSONDecodeError, TypeError):
                urls = []
            if not isinstance(urls, list):
                urls = []
            out.append(
                {
                    "key": row["key"],
                    "pmid": (fields.get("pmid") or "").strip(),
                    "doi": (fields.get("doi") or "").strip().lower().rstrip("."),
                    "arxiv": arxiv_from_fields(fields),
                    "url": (fields.get("url") or "").strip(),
                    "urls": urls,
                }
            )
        return out

    @_locked
    def identifier_index(self) -> tuple[dict[str, str], dict[str, str]]:
        """Build identity maps for deduplicating new inbox entries.

        Returns ``(pmid_to_key, doi_to_key)`` for every paper in the index.
        On any database error both maps are empty (caller decides how to
        degrade).
        """
        pmids: dict[str, str] = {}
        dois: dict[str, str] = {}
        for row in self.identifier_rows():
            if row["pmid"]:
                pmids.setdefault(row["pmid"], row["key"])
            if row["doi"]:
                dois.setdefault(row["doi"], row["key"])
        return pmids, dois

    @_locked
    def dedup_rows(self) -> list[dict]:
        """Return identity + display columns for every paper in the index.

        One pass over the papers table, used by the duplicate finder so it
        does not read every ``meta.bib``.  DOIs are normalized the same way
        as :meth:`identifier_rows`.  On a database error an empty list is
        returned (the caller falls back to the filesystem).
        """
        out: list[dict] = []
        try:
            rows = self._exec(
                "SELECT key, title, author, year, fields_json, star, added_at, "
                "has_pdf, file_count FROM papers"
            ).fetchall()
        except sqlite3.OperationalError:
            return out
        for row in rows:
            try:
                fields = json.loads(row["fields_json"] or "{}")
            except (json.JSONDecodeError, TypeError):
                fields = {}
            out.append(
                {
                    "key": row["key"],
                    "title": row["title"] or "",
                    "author": row["author"] or "",
                    "year": row["year"] or "",
                    "journal": fields.get("journal", ""),
                    "pmid": (fields.get("pmid") or "").strip(),
                    "doi": (fields.get("doi") or "").strip().lower().rstrip("."),
                    "star": row["star"],
                    "added_at": row["added_at"],
                    "has_pdf": bool(row["has_pdf"]),
                    "file_count": row["file_count"] or 0,
                }
            )
        return out

    @_locked
    def get_stats(self) -> dict:
        """Return aggregate stats from the index."""
        conn = self._get_conn()
        row = conn.execute("SELECT COUNT(*) AS cnt FROM papers").fetchone()
        total = row["cnt"] if row else 0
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
        starred_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM papers WHERE star IS NOT NULL"
        ).fetchone()
        starred = starred_row["cnt"] if starred_row else 0
        unlabeled_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM papers WHERE labels IS NULL OR labels = ''"
        ).fetchone()
        unlabeled = unlabeled_row["cnt"] if unlabeled_row else 0

        # Recent counts (papers added / read within the last 30 days)
        cutoff = (datetime.now(UTC) - timedelta(days=30)).isoformat()
        recent_added_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM papers WHERE added_at >= ?", (cutoff,)
        ).fetchone()
        recent_added = recent_added_row["cnt"] if recent_added_row else 0
        recent_read_row = conn.execute(
            "SELECT COUNT(*) AS cnt FROM papers WHERE last_read_at >= ?", (cutoff,)
        ).fetchone()
        recent_read = recent_read_row["cnt"] if recent_read_row else 0

        return {
            "total": total,
            "by_type": by_type,
            "by_year": by_year,
            "starred": starred,
            "unlabeled": unlabeled,
            "recent_added": recent_added,
            "recent_read": recent_read,
        }
