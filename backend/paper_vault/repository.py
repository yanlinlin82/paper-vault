from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
import unicodedata
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

from .bibtex import BibEntry, arxiv_from_fields, build_entry_text, parse_entries
from .citations import (
    CitationBatchJob,
    CitationStore,
    normalize_doi,
)
from .db_index import PaperDbIndex
from .dedup_dismiss import DismissedGroups
from .file_io import atomic_write_text, write_json
from .file_manager import FileManager
from .label_manager import LabelManager, LabelsDataError
from .label_policy import remap_policy_labels
from .models import ImportResult, LabelInfo, PaperRecord
from .paper_urls import (
    normalize_urls,
    split_urls,
    urls_from_fields_and_meta,
)
from .paths import validate_key
from .search_service import SearchService
from .trash_manager import EmptyTrashResult, TrashManager


def _parse_urldate(urldate: str) -> str:
    """Convert Zotero urldate (e.g. 2026-03-30) to ISO-8601 datetime."""
    date = urldate.strip().split("T", 1)[0]
    return f"{date}T00:00:00+00:00"


def normalize_key(text: str, max_len: int = 100) -> str:
    """Normalize arbitrary text into a spec-conforming key fragment.

    Applies the frozen key rules (see ``docs/key-conventions.md``): NFKD
    decomposition, strip combining marks (\u00e9\u2192e, \u00fc\u2192u), lowercase,
    anything else \u2192 \u201c_\u201d, merge consecutive underscores, strip leading/trailing
    underscores, cap at *max_len*.  Returns \"\" when nothing survives
    (e.g. CJK-only input) so callers can apply their own fallback.
    """
    if not text:
        return ""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.lower()
    text = re.sub(r"[^a-z0-9]+", "_", text)
    text = re.sub(r"_+", "_", text)
    text = text.strip("_")
    if max_len and len(text) > max_len:
        text = text[:max_len].rstrip("_")
    return text


def build_key(surname: str, year: str, title: str, max_len: int = 100) -> str:
    """Construct a paper key following the frozen convention.

    ``surname_year_titlewords``, where missing components fall back to
    \"unknown\" (author/year) or \"paper\" (no usable title words), and the
    whole key is capped at *max_len* chars.  See ``docs/key-conventions.md``.
    """
    surname_part = normalize_key(surname) or "unknown"
    year_part = normalize_key(year) or "unknown"
    words = [w for w in re.split(r"\s+", (title or "").strip()) if len(w) > 3]
    words = [normalize_key(w) for w in words[:3]]
    words = [w for w in words if w]
    title_part = "_".join(words) if words else "paper"
    key = f"{surname_part}_{year_part}_{title_part}"
    if key[0].isdigit():
        key = "k_" + key
    if len(key) > max_len:
        prefix = f"{surname_part}_{year_part}"
        budget = max_len - len(prefix) - 1
        if budget > 0:
            key = f"{prefix}_{title_part[:budget]}"
        else:
            # A long surname leaves no room for title words; hard-truncate so
            # the documented <= max_len invariant still holds.
            key = key[:max_len]
        key = key.rstrip("_")
    return key


def finalize_key(raw_key: str, max_len: int = 100) -> str:
    """Normalize an arbitrary raw key into a final spec-conforming key.

    Applies :func:`normalize_key` and prefixes ``k_`` when the result would
    start with a digit (keys must start with a lowercase letter).  Returns
    "" when nothing survives.  See ``docs/key-conventions.md``.
    """
    key = normalize_key(raw_key, max_len=max_len)
    if key and key[0].isdigit():
        # ``k_`` is part of the key and must fit inside the same budget.
        key = ("k_" + key)[:max_len].rstrip("_")
    return key


def _given_family_surname(name: str) -> str:
    """Family name from a 'Given ... Family' segment.

    The last token is normally the family; a single-letter last token is
    an initial, so the preceding token(s) are the family (e.g. ``Tanaka K``
    -> ``Tanaka``).
    """
    tokens = name.split()
    if not tokens:
        return ""
    if len(tokens) >= 2 and len(tokens[-1]) == 1:
        return " ".join(tokens[:-1])
    return tokens[-1]


def surname_of(author: str) -> str:
    """First author's family name for ``build_key``.

    Handles ``Family, Given and ...`` (BibTeX standard), single-author
    ``Family, Given``, and legacy comma-separated lists without ``and``
    (e.g. ``K Thorlund, J Haggstrom, ...`` where each segment is
    ``Given Family``).  A single-letter "family" (e.g. ``K, Nakai``) is
    almost always an initial-swap artifact, so the given name is used
    instead.
    """
    author = (author or "").strip()
    if not author:
        return ""
    first = re.split(r"\s+and\s+", author)[0].strip() if " and " in author else author
    if "," not in first:
        return _given_family_surname(first)
    seg = first.split(",")[0].strip()
    if " " in seg:
        # Comma-separated list segment ("Given Family, ...") rather than
        # "Family, Given" with a multi-word family.
        return _given_family_surname(seg)
    # "Family, Given" with a one-word family.
    if len(seg) == 1:
        given = first.split(",", 1)[1].strip()
        return given or seg
    return seg


def year_of(fields: dict[str, str]) -> str:
    """Extract the publication year from bib fields (``year`` or ``date``)."""
    y = (fields.get("year") or "").strip()
    m = re.match(r"(\d{4})", y)
    if m:
        return m.group(1)
    d = (fields.get("date") or "").strip()
    m = re.match(r"(\d{4})", d)
    return m.group(1) if m else ""


def _validate_key(key: str) -> None:
    """Raise InvalidPathError if *key* is unsafe as a paper directory name.

    Keys are materialised as ``papers/<key>/`` directories, so path
    separators would create nested directories (the historical
    ``author_year_title/word`` corruption), ``..`` / absolute paths would
    escape the papers directory, and NUL bytes are invalid everywhere.
    """
    validate_key(key)


def _candidate_keys(base_key: str, max_len: int = 100) -> Iterator[str]:
    """Yield ``base_key``, then ``base_key_1``, ``base_key_2``, ...

    The suffix counts inside the same ``max_len`` budget, so a collision on a
    100-character key still produces a spec-conforming key. Callers that need
    room for a concurrent writer (e.g. reserving a trash name) iterate this and
    let the filesystem decide, instead of pre-checking existence.
    """
    yield base_key
    counter = 1
    while True:
        suffix = f"_{counter}"
        head = base_key[: max_len - len(suffix)].rstrip("_")
        yield f"{head or 'key'}{suffix}"
        counter += 1


def _resolve_unique_key(base_key: str, parent_dir: Path, max_len: int = 100) -> str:
    """Find the next available unique key by appending numeric suffixes.

    If *base_key* itself is available (i.e. ``parent_dir / base_key``
    does not exist), returns it unchanged.  Otherwise tries
    ``base_key_1``, ``base_key_2``, … (per the frozen key conventions,
    which also allow legacy letter-suffixed keys already in the library).
    The suffix is counted inside the same ``max_len`` budget, so a collision
    on a 100-character key still produces a spec-conforming key.
    """
    _validate_key(base_key)
    for candidate in _candidate_keys(base_key, max_len):
        if not (parent_dir / candidate).exists():
            return candidate


class PaperRepository:
    def __init__(self, root: Path) -> None:
        self.root = root
        self._meta_lock = threading.RLock()
        self._ai_lock = threading.RLock()
        self._ai_data_rw_lock = threading.RLock()
        self.papers_dir = self.root / "papers"
        self.trash_dir = self.root / "trash"
        self.db_index = PaperDbIndex(self.root)
        self.labels = LabelManager(self)
        self.files = FileManager(self)
        self.trash = TrashManager(self)
        self.search_svc = SearchService(self)
        self.citations = CitationStore(self.root)
        self.citation_job = CitationBatchJob(self.citations)
        self.dismissed = DismissedGroups(self.root)

    # ── Paper metadata (meta.json) ────────────────────────────

    def _meta_json_path(self, key: str) -> Path:
        return self.key_dir(key) / "meta.json"

    def _preserve_corrupt_file(self, path: Path) -> Path | None:
        """Rename a corrupt data file aside so its bytes stay recoverable.

        Without this, the reader would return ``{}`` and the next merge-write
        would overwrite the (possibly manually recoverable) contents.
        """
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        backup = path.with_name(f"{path.name}.corrupt-{stamp}")
        try:
            path.rename(backup)
        except OSError:
            logging.warning("failed to preserve corrupt file %s", path, exc_info=True)
            return None
        return backup

    def _load_json_guarded(self, path: Path) -> dict:
        """Load JSON, preserving a corrupt file instead of silently returning {}."""
        if not path.exists():
            return {}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            logging.warning("corrupt JSON in %s; renamed aside as .corrupt-*", path)
            self._preserve_corrupt_file(path)
            return {}
        except OSError:
            return {}

    def _load_meta(self, key: str) -> dict:
        return self._load_json_guarded(self._meta_json_path(key))

    def _save_meta(self, key: str, data: dict) -> bool:
        """Save meta.json for a paper. Returns True on success."""
        return write_json(self._meta_json_path(key), data)

    # ───────────────────────────────────────────────────────────

    def init_layout(self) -> None:
        self.papers_dir.mkdir(parents=True, exist_ok=True)

    def key_dir(self, key: str) -> Path:
        """Return ``papers/<key>`` after validating the URL-controlled key."""
        validate_key(key)
        return self.papers_dir / key

    def bib_file_path(self, key: str) -> Path:
        return self.key_dir(key) / "meta.bib"

    def files_dir(self, key: str) -> Path:
        return self.key_dir(key) / "files"

    def notes_file(self, key: str) -> Path:
        """Path to the notes markdown file for a paper."""
        return self.key_dir(key) / "notes.md"

    def save_notes(self, key: str, content: str) -> None:
        """Write the notes markdown file for a paper.

        The paper must already exist: writing notes for an unknown key must
        not create an orphan ``papers/<key>/`` directory. Syncs the
        ``has_notes`` flag in the DB index. Raises ``OSError`` on write
        failure and ``FileNotFoundError`` when the paper is absent.
        """
        if not self.exists(key):
            raise FileNotFoundError(f"Paper not found: {key}")
        notes_path = self.notes_file(key)
        if not atomic_write_text(notes_path, content):
            raise OSError(f"Failed to write notes for {key}")
        self.db_index.sync_file_info(key, self)

    def list_keys(self) -> list[str]:
        """Return sorted keys of papers (directories containing ``meta.bib``).

        Directories without ``meta.bib`` (e.g. left behind by an interrupted
        import) are not papers; excluding them keeps filesystem counts
        consistent with the search index.
        """
        if not self.papers_dir.exists():
            return []
        keys = [
            item.name
            for item in self.papers_dir.iterdir()
            if item.is_dir() and (item / "meta.bib").exists()
        ]
        return sorted(keys)

    def exists(self, key: str) -> bool:
        return self.bib_file_path(key).exists()

    def resolve_unique_paper_key(self, key: str) -> str:
        """Return a unique paper key by resolving conflicts in the
        ``papers/`` directory via letter-suffix disambiguation.

        This is intended for use by the create-paper API so that
        new papers never trigger a "Paper already exists" error.
        """
        return _resolve_unique_key(key, self.papers_dir)

    def save_entry(self, entry: BibEntry, overwrite: bool = True) -> bool:
        _validate_key(entry.key)
        bib_path = self.bib_file_path(entry.key)
        key_dir = self.key_dir(entry.key)
        key_dir.mkdir(parents=True, exist_ok=True)

        is_new = not bib_path.exists()

        if bib_path.exists() and not overwrite:
            return False

        if not atomic_write_text(bib_path, entry.raw.strip() + "\n"):
            raise OSError(f"Failed to write bib file for {entry.key}")

        # Set added_at timestamp for new papers
        if is_new:
            now = datetime.now(UTC).isoformat()
            if not self._save_meta(entry.key, {"added_at": now}):
                logging.warning("save_entry: failed to write meta.json for %s", entry.key)

        # Sync index
        self.db_index.upsert(entry.key, self)

        return True

    def update_meta(self, key: str, data: dict) -> bool:
        """Merge data into the paper's meta.json. Returns False if absent."""
        if not self.exists(key):
            return False
        with self._meta_lock:
            meta = self._load_meta(key)
            meta.update(data)
            saved = self._save_meta(key, meta)
        if saved:
            self.db_index.upsert(key, self)
        return saved

    def save_fields(
        self, key: str, entry_type: str, fields: dict[str, str], overwrite: bool = True
    ) -> bool:
        _validate_key(key)
        bib_path = self.bib_file_path(key)
        key_dir = self.key_dir(key)
        key_dir.mkdir(parents=True, exist_ok=True)

        is_new = not bib_path.exists()

        if bib_path.exists() and not overwrite:
            return False

        text = build_entry_text(entry_type=entry_type, key=key, fields=fields)
        if not atomic_write_text(bib_path, text + "\n"):
            raise OSError(f"Failed to write bib file for {key}")

        if is_new:
            now = datetime.now(UTC).isoformat()
            if not self._save_meta(key, {"added_at": now}):
                logging.warning("save_fields: failed to write meta.json for %s", key)

        # Sync index
        self.db_index.upsert(key, self)

        return True

    def save_fields_auto_key(
        self, key: str, entry_type: str, fields: dict[str, str]
    ) -> str:
        """Write *fields* and re-key the paper when author/year/title change.

        The key is regenerated via :func:`build_key` from the (merged) fields.
        When the new key differs, the paper directory is renamed and every
        association is re-synced (bib entry key, labels.json, inbox.db
        ``library_key`` and the SQLite index) per ``docs/key-conventions.md``
        §5.  Returns the final (possibly new) key.

        The rename is a single atomic directory move within ``papers/``; the
        record content (bib, notes, files, ai-data, meta.json) moves intact.
        The directory name is the paper's identity, so a failed ``meta.bib``
        write is rolled back (rename and label remap undone) and raised rather
        than left half applied.  Label/inbox/index remaps after the write
        cannot be rolled back; a failure there leaves the record at the new
        path with a stale reference, which the caller's ``db_index.upsert``-on-
        read and the next edit reconcile.
        """
        _validate_key(key)
        new_key = build_key(
            surname_of(fields.get("author", "")), year_of(fields), fields.get("title", "")
        )
        if not new_key or new_key == key:
            self._save_fields_or_raise(key, entry_type, fields)
            return key

        final_key = _resolve_unique_key(new_key, self.papers_dir)
        if final_key == key:
            # Collision resolution swallowed the change (e.g. old key already
            # had a ``_N`` suffix); just write in place.
            self._save_fields_or_raise(key, entry_type, fields)
            return key

        # Move the whole paper directory (atomic within the same parent dir).
        old_dir = self.key_dir(key)
        new_dir = self.key_dir(final_key)
        old_dir.rename(new_dir)

        # Re-map labels first so the index upsert below reads the labels under
        # the new key (upsert derives them from labels.json).
        self.labels.remap_paper_key(key, final_key)

        # Rewrite meta.bib with the new key + merged fields; this also upserts
        # the new key into the index (with its labels).
        try:
            saved = self.save_fields(final_key, entry_type, fields, overwrite=True)
        except OSError:
            self._rollback_rekey(key, final_key)
            raise
        if not saved:
            self._rollback_rekey(key, final_key)
            raise OSError(
                f"Could not write meta.bib for {final_key}; paper stays at {key}"
            )

        self._remap_inbox_library_key(key, final_key)
        self.db_index.delete(key)
        return final_key

    def _save_fields_or_raise(
        self, key: str, entry_type: str, fields: dict[str, str]
    ) -> None:
        """Write fields in place, raising instead of reporting a lost edit."""
        if not self.save_fields(key, entry_type, fields, overwrite=True):
            raise OSError(f"Could not write meta.bib for {key}")

    def _rollback_rekey(self, old_key: str, new_key: str) -> None:
        """Undo the rename and label remap of a failed re-key.

        Best effort: if the move back fails too, the record keeps the new
        directory name and the ``meta.bib`` write is retried by the next edit,
        so the state is logged rather than raised over the original error.
        """
        try:
            self.labels.remap_paper_key(new_key, old_key)
            self.key_dir(new_key).rename(self.key_dir(old_key))
        except (OSError, ValueError):
            logging.exception(
                "rekey: rollback of %s -> %s failed; record may be split",
                new_key,
                old_key,
            )

    def _remap_inbox_library_key(self, old_key: str, new_key: str) -> None:
        """Update ``inbox.db`` rows that reference *old_key* to *new_key*."""
        inbox_db = self.root / "inbox.db"
        if not inbox_db.exists():
            return
        try:
            conn = sqlite3.connect(str(inbox_db))
        except sqlite3.Error as exc:  # pragma: no cover - unreadable database
            logging.warning("rekey: cannot open inbox.db: %s", exc)
            return
        try:
            conn.execute("PRAGMA busy_timeout=30000")
            conn.execute(
                "UPDATE entries SET library_key=? WHERE library_key=?",
                (new_key, old_key),
            )
            conn.commit()
        except sqlite3.Error as exc:
            logging.warning(
                "rekey: failed to remap inbox.db library_key %s -> %s: %s",
                old_key,
                new_key,
                exc,
            )
        finally:
            conn.close()

    def _remap_inbox_rule_labels(self, old_name: str, new_name: str) -> None:
        """Follow a label rename into the inbox rules that target it.

        Rules store a label *name*, so renaming a label silently strands every
        rule that points at it: the rule stops labelling and later re-creates
        the old path by hand.  Mirror of ``_remap_inbox_library_key``: the same
        "update the other SQLite store directly" pattern, failures logged and
        never raised because ``labels.json`` is already written and is the
        authoritative store.
        """
        inbox_db = self.root / "inbox.db"
        if not inbox_db.exists():
            return
        old_prefix = old_name + "/"
        try:
            conn = sqlite3.connect(str(inbox_db))
        except sqlite3.Error as exc:  # pragma: no cover - unreadable database
            logging.warning("rename_label: cannot open inbox.db: %s", exc)
            return
        try:
            conn.execute("PRAGMA busy_timeout=30000")
            table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='rules'"
            ).fetchone()
            if table is None:
                return
            # Match in Python, not with LIKE: label names contain ``_`` and
            # ``%``, which LIKE would treat as wildcards and would rewrite
            # unrelated rules.
            updates = []
            for rule_id, label_name in conn.execute("SELECT id, label_name FROM rules"):
                if not label_name:
                    continue
                if label_name == old_name:
                    updates.append((new_name, rule_id))
                elif label_name.startswith(old_prefix):
                    updates.append((new_name + label_name[len(old_name) :], rule_id))
            if updates:
                conn.executemany("UPDATE rules SET label_name = ? WHERE id = ?", updates)
                conn.commit()
        except sqlite3.Error as exc:
            logging.warning(
                "rename_label: failed to update inbox rules %s -> %s: %s",
                old_name,
                new_name,
                exc,
            )
        finally:
            conn.close()

    def _clear_inbox_rule_labels(self, names: set[str]) -> None:
        """Drop a deleted label (and its descendants) from the inbox rules.

        The delete counterpart of :meth:`_remap_inbox_rule_labels`: a rule that
        keeps a deleted name would either mint the label again at add-to-library
        time or fail rule validation on its next edit.  The rule itself is kept
        and only loses its target label, so the saved query is not destroyed.
        """
        if not names:
            return
        inbox_db = self.root / "inbox.db"
        if not inbox_db.exists():
            return
        try:
            conn = sqlite3.connect(str(inbox_db))
        except sqlite3.Error as exc:  # pragma: no cover - unreadable database
            logging.warning("delete_label: cannot open inbox.db: %s", exc)
            return
        try:
            conn.execute("PRAGMA busy_timeout=30000")
            table = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='rules'"
            ).fetchone()
            if table is None:
                return
            # Exact comparison, never ``LIKE``: label names may contain ``_``
            # and ``%``, which would match unrelated rules as wildcards.
            cleared = [
                (rule_id,)
                for rule_id, label_name in conn.execute("SELECT id, label_name FROM rules")
                if label_name in names
            ]
            if cleared:
                conn.executemany("UPDATE rules SET label_name = '' WHERE id = ?", cleared)
                conn.commit()
                logging.info(
                    "delete_label: cleared the label target of %d inbox rule(s)",
                    len(cleared),
                )
        except sqlite3.Error as exc:
            logging.warning("delete_label: failed to update inbox rules: %s", exc)
        finally:
            conn.close()

    def load(self, key: str, labels: list[str] | None = None) -> PaperRecord | None:
        """Load one paper record.

        ``labels`` lets bulk callers pass an already-loaded label list, so a
        full-library scan parses ``labels.json`` once instead of per paper.
        """
        bib_path = self.bib_file_path(key)
        if not bib_path.exists():
            return None

        raw = bib_path.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        if not entries:
            return None

        entry = entries[0]
        meta = self._load_meta(key)
        added_at = meta.get("added_at")
        # Legacy papers may predate added_at tracking.  Derive it from the
        # .bib mtime without writing meta.json on a read path.
        if added_at is None and bib_path.exists():
            added_at = datetime.fromtimestamp(bib_path.stat().st_mtime, tz=UTC).isoformat()

        # Backward compat: translate the legacy "starred" label in memory.
        # The underlying labels.json/meta.json are left untouched on read.
        star = meta.get("star")
        # The directory name is authoritative.  A legacy/externally imported
        # bib entry key may drift from it; addressing by the bib key here
        # would desync labels and the SQLite index from the API routes
        # (docs/key-conventions.md).
        if labels is None:
            labels = self.get_paper_labels(key)
        if star is None and "starred" in labels:
            star = "yellow"
        labels = [label for label in labels if label != "starred"]
        return PaperRecord(
            key=key,
            entry_type=entry.entry_type,
            fields=entry.fields,
            raw_bib=entry.raw,
            directory=self.key_dir(key),
            labels=labels,
            star=star,
            added_at=added_at,
            last_read_at=meta.get("last_read_at"),
            urls=urls_from_fields_and_meta(entry.fields, meta),
        )

    def get_urls(self, key: str) -> list[str]:
        """Return the paper's associated URLs (primary first)."""
        fields = self._read_fields(key)
        if fields is None:
            return []
        return urls_from_fields_and_meta(fields, self._load_meta(key))

    def set_urls(self, key: str, urls: list[str] | object) -> bool:
        """Replace a paper's URL list, keeping the BibTeX ``url`` primary.

        The first URL is written to ``meta.bib`` so existing single-URL
        readers keep working; the rest go to ``meta.json`` as ``urls``.
        Empty input clears both.
        """
        normalized = normalize_urls(urls)
        rec = self.load(key)
        if rec is None:
            return False
        primary, extras = split_urls(normalized)
        fields = dict(rec.fields)
        if primary:
            fields["url"] = primary
        else:
            fields.pop("url", None)
        if not self.save_fields(key, rec.entry_type, fields, overwrite=True):
            return False
        with self._meta_lock:
            meta = self._load_meta(key)
            if extras:
                meta["urls"] = extras
            else:
                meta.pop("urls", None)
            saved = self._save_meta(key, meta)
            if not saved:
                logging.warning("set_urls: failed to write meta.json for %s", key)
        if saved:
            self.db_index.upsert(key, self)
        return saved

    def add_url(self, key: str, url: str) -> bool:
        """Associate *url* with the paper unless it is already present."""
        url = (url or "").strip()
        if not url:
            return False
        current = self.get_urls(key)
        if url in current:
            return True
        return self.set_urls(key, [*current, url])

    def find_key_by_identifier(
        self, pmid: str | None = None, doi: str | None = None
    ) -> str | None:
        """Return the key of the library paper matching *pmid* or *doi*.

        PMIDs are matched exactly; DOIs are normalized (lower-cased, trailing
        dot and DOI URL prefix stripped) before comparison.  The SQLite
        identity index is used when it is ready, with a filesystem scan as a
        fallback so the lookup also works while the index is rebuilding.

        Returns ``None`` when neither identifier is given or no paper matches.
        """
        pmid_clean = (pmid or "").strip()
        doi_clean = normalize_doi(doi)
        if not pmid_clean and not doi_clean:
            return None

        if self.db_index.is_ready():
            pmids, dois = self.db_index.identifier_index()
            if pmid_clean and pmid_clean in pmids:
                return pmids[pmid_clean]
            if doi_clean:
                # Re-normalize indexed DOIs so a stored URL prefix cannot hide
                # a match against a bare DOI.
                return {normalize_doi(d): k for d, k in dois.items()}.get(doi_clean)
            return None

        for key in self.list_keys():
            fields = self._read_fields(key)
            if fields is None:
                continue
            if pmid_clean and (fields.get("pmid") or "").strip() == pmid_clean:
                return key
            if doi_clean and normalize_doi(fields.get("doi")) == doi_clean:
                return key
        return None

    def find_key_by_url(self, url: str) -> str | None:
        """Return the key of the library paper stored for *url*, if any.

        Used by the browser-extension bridge: a page without a DOI or PMID has
        no identifier to deduplicate on, so re-sending the same tab must not
        create a second entry.  The SQLite index is used when it is ready, with
        a filesystem scan as a fallback.
        """
        url_clean = (url or "").strip()
        if not url_clean:
            return None

        if self.db_index.is_ready():
            for row in self.db_index.identifier_rows():
                if url_clean in row.get("urls", []) or row["url"] == url_clean:
                    return row["key"]
            return None

        for key in self.list_keys():
            fields = self._read_fields(key)
            if fields is None:
                continue
            if url_clean in urls_from_fields_and_meta(fields, self._load_meta(key)):
                return key
        return None

    def _read_fields(self, key: str) -> dict | None:
        """Read only the BibTeX fields of a paper (cheap, no label/meta I/O)."""
        bib_path = self.bib_file_path(key)
        if not bib_path.exists():
            return None
        try:
            entries = parse_entries(bib_path.read_text(encoding="utf-8"))
        except OSError:
            return None
        return entries[0].fields if entries else None

    def citation_candidates(self) -> list[dict]:
        """Return ``[{key, pmid, doi, arxiv}]`` for papers that can be refreshed.

        Only papers carrying a PMID, DOI, or arXiv ID can be looked up.  The
        SQLite identity index is used when it is ready (one pass, no file I/O),
        with a filesystem scan as a fallback.
        """
        if self.db_index.is_ready():
            rows = self.db_index.identifier_rows()
            return sorted(
                (row for row in rows if row["pmid"] or row["doi"] or row["arxiv"]),
                key=lambda cand: cand["key"],
            )

        candidates: list[dict] = []
        for key in self.list_keys():
            fields = self._read_fields(key) or {}
            pmid = (fields.get("pmid") or "").strip()
            doi = normalize_doi(fields.get("doi"))
            arxiv = arxiv_from_fields(fields)
            if pmid or doi or arxiv:
                candidates.append(
                    {"key": key, "pmid": pmid, "doi": doi, "arxiv": arxiv}
                )
        return candidates

    def iter_records(self) -> list[PaperRecord]:
        # Preload labels once: ``load()`` would otherwise parse the whole
        # labels.json for every paper in the library.  A corrupt labels.json
        # must not break the read path: list the papers unlabelled instead.
        try:
            labels_map = self.labels.paper_labels_map()
        except LabelsDataError:
            logging.warning(
                "iter_records: labels.json unreadable; listing papers without labels"
            )
            labels_map = {}
        result: list[PaperRecord] = []
        for key in self.list_keys():
            item = self.load(key, labels=labels_map.get(key, []))
            if item is not None:
                result.append(item)
        return result

    def search(
        self,
        query: str | None = None,
        year: str | None = None,
        entry_type: str | None = None,
        author: str | None = None,
        title: str | None = None,
        label: str | None = None,
        preset: str | None = None,
    ) -> list[PaperRecord]:
        return self.search_svc.search_filesystem(
            query=query,
            year=year,
            entry_type=entry_type,
            author=author,
            title=title,
            label=label,
            preset=preset,
        )

    # ── Labels (delegated to LabelManager) ────────────────────────

    def list_labels(self) -> list[LabelInfo]:
        """List all labels with paper counts."""
        return self.labels.list_labels(repo=self)

    def update_label_color(self, name: str, color: str | None) -> bool:
        return self.labels.update_label_color(name, color)

    def update_label_text_color(self, name: str, color: str | None) -> bool:
        """Set (or clear) a label's paper-list row-text colour."""
        return self.labels.update_label_text_color(name, color)

    def create_label(self, name: str) -> bool:
        return self.labels.create_label(name)

    def check_label_name(self, name: str) -> list[str]:
        """Return label-policy violations for *name* (see ``label_policy.py``)."""
        return self.labels.check_label_name(name)

    def existing_label_names(self) -> set[str]:
        """Return every label name currently in the store."""
        return self.labels.existing_label_names()

    def rename_label(self, old_name: str, new_name: str) -> bool:
        """Rename a label (and its descendants), then follow it everywhere.

        The follow-up writes run only after ``labels.json`` was written, so a
        failure there leaves stale references instead of a half-renamed store:
        inbox rules that target the label (``inbox.db``), and the label policy
        (``label_policy.json``) that whitelists roots and rule roots.  Both are
        best effort and logged; ``labels.json`` stays authoritative.
        """
        if not self.labels.rename_label(old_name, new_name):
            return False
        self._remap_inbox_rule_labels(old_name, new_name)
        remap_policy_labels(self.root, old_name, new_name)
        return True

    def delete_label(self, name: str) -> bool:
        """Delete a label and its descendants, clearing inbox rules that use them.

        Rules keep their query and only lose the label target: keeping a
        deleted name would re-create it at add-to-library time.
        """
        prefix = name + "/"
        removed = {
            existing
            for existing in self.labels.existing_label_names()
            if existing == name or existing.startswith(prefix)
        }
        if not self.labels.delete_label(name):
            return False
        self._clear_inbox_rule_labels(removed)
        return True

    def get_paper_labels(self, key: str) -> list[str]:
        return self.labels.get_paper_labels(key)

    def add_paper_label(self, key: str, label: str) -> bool:
        return self.labels.add_paper_label(key, label)

    def remove_paper_label(self, key: str, label: str) -> bool:
        return self.labels.remove_paper_label(key, label)

    def search_by_date_range(
        self, date_from: str | None = None, date_to: str | None = None
    ) -> list[PaperRecord]:
        return self.search_svc.search_by_date_range(date_from, date_to)

    def search_by_star(self) -> list[PaperRecord]:
        return self.search_svc.search_by_star()

    def set_star(self, key: str, color: str) -> bool:
        """Set the star color for a paper. Returns True if saved."""
        with self._meta_lock:
            meta = self._load_meta(key)
            if not meta and not self._meta_json_path(key).parent.exists():
                return False
            meta["star"] = color
            saved = self._save_meta(key, meta)
            # Also remove legacy "starred" label if present
            if saved:
                self.remove_paper_label(key, "starred")
        if saved:
            self.db_index.upsert(key, self)
        return saved

    def remove_star(self, key: str) -> bool:
        """Remove the star from a paper. Returns True if saved."""
        with self._meta_lock:
            meta = self._load_meta(key)
            if not meta:
                return False
            meta.pop("star", None)
            saved = self._save_meta(key, meta)
        if saved:
            self.db_index.upsert(key, self)
        return saved

    def search_recent_added(self, days: int = 30) -> list[PaperRecord]:
        return self.search_svc.search_recent_added(days)

    def search_recent_read(self, days: int = 30) -> list[PaperRecord]:
        return self.search_svc.search_recent_read(days)

    def update_last_read(self, key: str) -> bool:
        """Update the last_read_at timestamp for a paper. Returns True on success."""
        if not self.exists(key):
            return False
        with self._meta_lock:
            meta = self._load_meta(key)
            meta["last_read_at"] = datetime.now(UTC).isoformat()
            # Backfill added_at from bib file before saving, so we never lose it
            if "added_at" not in meta:
                bib_path = self.bib_file_path(key)
                if bib_path.exists():
                    mtime = datetime.fromtimestamp(bib_path.stat().st_mtime, tz=UTC)
                    meta["added_at"] = mtime.isoformat()
            saved = self._save_meta(key, meta)
        if saved:
            self.db_index.upsert(key, self)
        return saved

    # ── Trash (delegated to TrashManager) ──────────────────────────

    def trash_key_dir(self, key: str) -> Path:
        return self.trash.trash_key_dir(key)

    def list_trashed_keys(self) -> list[str]:
        return self.trash.list_trashed_keys()

    def trashed_library_keys(self) -> set[str]:
        return self.trash.trashed_library_keys()

    def trash_paper(self, key: str) -> str | None:
        return self.trash.trash_paper(key)

    def restore_paper(self, key: str) -> str | None:
        return self.trash.restore_paper(key)

    def delete_paper_permanently(self, key: str) -> bool:
        return self.trash.delete_paper_permanently(key)

    def empty_trash(self) -> EmptyTrashResult:
        return self.trash.empty_trash()

    def load_trashed(self, key: str) -> PaperRecord | None:
        return self.trash.load_trashed(key)

    def iter_trashed_records(self) -> list[PaperRecord]:
        return self.trash.iter_trashed_records()

    # ── File management (delegated to FileManager) ───────────────

    def save_file(
        self,
        key: str,
        filename: str,
        data: bytes,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        return self.files.save_file(key, filename, data, display_name, description)

    def save_stream(
        self,
        key: str,
        filename: str,
        stream,
        *,
        size_limit: int | None = None,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        return self.files.save_stream(
            key,
            filename,
            stream,
            size_limit=size_limit,
            display_name=display_name,
            description=description,
        )

    def update_file_meta(
        self,
        key: str,
        filename: str,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict | None:
        return self.files.update_file_meta(key, filename, display_name, description)

    def delete_file(self, key: str, filename: str) -> bool:
        return self.files.delete_file(key, filename)

    def get_body_file(self, key: str) -> dict | None:
        return self.files.get_body_file(key)

    def list_files(self, key: str) -> list[dict]:
        return self.files.list_files(key)

    def reorder_files(self, key: str, ordered_names: list[str]) -> list[dict]:
        return self.files.reorder_files(key, ordered_names)

    def attach_file(self, key: str, source_path: Path, output_name: str | None = None) -> Path:
        return self.files.attach_file(key, source_path, output_name)

    # ── AI data ───────────────────────────────────────────

    def ai_data_file(self, key: str) -> Path:
        return self.key_dir(key) / "ai-data.json"

    def load_ai_data(self, key: str) -> dict:
        """Load persisted AI data (translations, summaries, chat)."""
        return self._load_json_guarded(self.ai_data_file(key))

    def save_ai_data(self, key: str, data: dict) -> bool:
        """Save AI data for a paper. Merges with existing data.

        Raises ``FileNotFoundError`` when the paper does not exist, so a
        mistyped key cannot create an orphan (and invisible) paper directory.
        """
        if not self.exists(key):
            raise FileNotFoundError(f"Paper not found: {key}")
        with self._ai_lock:
            existing = self.load_ai_data(key)
            existing.update(data)
            saved = write_json(self.ai_data_file(key), existing)
        if saved:
            self.db_index.sync_ai_data(key, self)
        return saved

    def update_ai_data(self, key: str, mutate) -> dict:
        """Read-modify-write ``ai-data.json`` under a single lock.

        Callers must not load and then save the document themselves: two
        interleaved read-modify-write cycles would drop one another's changes
        (for example, concurrent annotation autosaves for different files).
        Raises ``FileNotFoundError`` when the paper does not exist.
        """
        if not self.exists(key):
            raise FileNotFoundError(f"Paper not found: {key}")
        with self._ai_data_rw_lock:
            data = self.load_ai_data(key)
            mutate(data)
            self.save_ai_data(key, data)
            return data

    def import_bib_file(self, bib_file: Path, overwrite: bool = False) -> ImportResult:
        if not bib_file.exists() or not bib_file.is_file():
            raise FileNotFoundError(f"Bib file not found: {bib_file}")

        content = bib_file.read_text(encoding="utf-8")
        entries = parse_entries(content)

        imported = 0
        skipped = 0
        errors: list[str] = []

        for idx, entry in enumerate(entries, start=1):
            try:
                # Imported keys are normalized to the frozen spec; if nothing
                # survives (e.g. CJK-only keys), reconstruct from the entry.
                normalized = finalize_key(entry.key)
                if not normalized:
                    normalized = build_key(
                        "", entry.fields.get("year", ""), entry.fields.get("title", "")
                    )
                if normalized != entry.key:
                    entry = BibEntry(
                        entry_type=entry.entry_type,
                        key=normalized,
                        fields=entry.fields,
                        raw=build_entry_text(entry.entry_type, normalized, entry.fields),
                    )
                ok = self.save_entry(entry, overwrite=overwrite)
                if ok:
                    imported += 1
                else:
                    skipped += 1
            except Exception as exc:  # noqa: BLE001
                errors.append(f"entry#{idx} key={entry.key}: {exc}")

        return ImportResult(imported=imported, skipped=skipped, errors=errors)

    def export_bib_file(
        self,
        output_file: Path,
        query: str | None = None,
        year: str | None = None,
        author: str | None = None,
        title: str | None = None,
        label: str | None = None,
        keys: list[str] | None = None,
    ) -> int:
        if keys:
            selected: list[PaperRecord] = []
            for key in keys:
                rec = self.load(key)
                if rec is not None:
                    selected.append(rec)
        else:
            selected = self.search(query=query, year=year, author=author, title=title, label=label)

        text = "\n\n".join(rec.raw_bib.strip() for rec in selected).strip()
        if not atomic_write_text(output_file, (text + "\n") if text else ""):
            raise OSError(f"Failed to write bib export: {output_file}")
        return len(selected)
