from __future__ import annotations

import itertools
import json
import string
from datetime import UTC, datetime
from pathlib import Path

from .bibtex import BibEntry, build_entry_text, parse_entries
from .db_index import PaperDbIndex
from .file_manager import FileManager
from .label_manager import LabelManager
from .models import ImportResult, LabelInfo, PaperRecord
from .trash_manager import TrashManager


def _parse_urldate(urldate: str) -> str:
    """Convert Zotero urldate (e.g. 2026-03-30) to ISO-8601 datetime."""
    date = urldate.strip().split("T", 1)[0]
    return f"{date}T00:00:00+00:00"


def _letter_suffixes() -> itertools.chain[str]:
    """Generate letter suffixes: a, b, ..., z, aa, ab, ..., zz, aaa, ..."""
    letters = string.ascii_lowercase
    return itertools.chain.from_iterable(
        ("".join(tpl) for tpl in itertools.product(letters, repeat=n)) for n in range(1, 5)
    )


def _resolve_unique_key(base_key: str, parent_dir: Path) -> str:
    """Find the next available unique key by appending letter suffixes.

    If *base_key* itself is available (i.e. ``parent_dir / base_key``
    does not exist), returns it unchanged.  Otherwise tries
    ``base_key + 'a'``, ``'b'``, …, ``'z'``, ``'aa'``, ``'ab'``, …

    Also checks for legacy numeric suffixes (``-1``, ``-2``, …) to
    avoid any collision with existing data from an earlier version.
    """
    if not (parent_dir / base_key).exists():
        return base_key
    for suffix in _letter_suffixes():
        candidate = f"{base_key}{suffix}"
        if not (parent_dir / candidate).exists():
            return candidate
    # Ultimate fallback (practically unreachable)
    counter = 1
    while True:
        candidate = f"{base_key}-{counter}"
        if not (parent_dir / candidate).exists():
            return candidate
        counter += 1


class PaperRepository:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.papers_dir = self.root / "papers"
        self.trash_dir = self.root / "trash"
        self.db_index = PaperDbIndex(self.root)
        self.labels = LabelManager(self)
        self.files = FileManager(self)
        self.trash = TrashManager(self)

    # ── Paper metadata (meta.json) ────────────────────────────

    def _meta_file(self, key: str) -> Path:
        return self.key_dir(key) / "meta.json"

    def _load_meta(self, key: str) -> dict:
        path = self._meta_file(key)
        if not path.exists():
            return {}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}

    def _save_meta(self, key: str, data: dict) -> bool:
        """Save meta.json for a paper. Returns True on success."""
        path = self._meta_file(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.write_text(
                json.dumps(data, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            # Make file readable/writable by all users (electron + docker coexistence)
            try:
                path.chmod(0o666)
            except PermissionError:
                pass  # Non-fatal: can't chmod file owned by another user
            return True
        except PermissionError:
            return False

    # ───────────────────────────────────────────────────────────

    def init_layout(self) -> None:
        self.papers_dir.mkdir(parents=True, exist_ok=True)

    def key_dir(self, key: str) -> Path:
        return self.papers_dir / key

    def meta_file(self, key: str) -> Path:
        return self.key_dir(key) / "meta.bib"

    def files_dir(self, key: str) -> Path:
        return self.key_dir(key) / "files"

    def notes_file(self, key: str) -> Path:
        """Path to the notes markdown file for a paper."""
        return self.key_dir(key) / "notes.md"

    def list_keys(self) -> list[str]:
        if not self.papers_dir.exists():
            return []
        keys = [item.name for item in self.papers_dir.iterdir() if item.is_dir()]
        return sorted(keys)

    def exists(self, key: str) -> bool:
        return self.meta_file(key).exists()

    def resolve_unique_paper_key(self, key: str) -> str:
        """Return a unique paper key by resolving conflicts in the
        ``papers/`` directory via letter-suffix disambiguation.

        This is intended for use by the create-paper API so that
        new papers never trigger a "Paper already exists" error.
        """
        return _resolve_unique_key(key, self.papers_dir)

    def save_entry(self, entry: BibEntry, overwrite: bool = True) -> bool:
        key_dir = self.key_dir(entry.key)
        key_dir.mkdir(parents=True, exist_ok=True)
        meta_file = self.meta_file(entry.key)

        is_new = not meta_file.exists()

        if meta_file.exists() and not overwrite:
            return False

        meta_file.write_text(entry.raw.strip() + "\n", encoding="utf-8")

        # Set added_at timestamp for new papers
        if is_new:
            now = datetime.now(UTC).isoformat()
            self._save_meta(entry.key, {"added_at": now})

        # Sync index
        self.db_index.upsert(entry.key, self)

        return True

    def update_meta(self, key: str, data: dict) -> bool:
        """Merge data into the paper's meta.json."""
        meta = self._load_meta(key)
        meta.update(data)
        saved = self._save_meta(key, meta)
        if saved:
            self.db_index.upsert(key, self)
        return saved

    def save_fields(
        self, key: str, entry_type: str, fields: dict[str, str], overwrite: bool = True
    ) -> bool:
        key_dir = self.key_dir(key)
        key_dir.mkdir(parents=True, exist_ok=True)
        meta_file = self.meta_file(key)

        is_new = not meta_file.exists()

        if meta_file.exists() and not overwrite:
            return False

        text = build_entry_text(entry_type=entry_type, key=key, fields=fields)
        meta_file.write_text(text + "\n", encoding="utf-8")

        if is_new:
            now = datetime.now(UTC).isoformat()
            self._save_meta(key, {"added_at": now})

        # Sync index
        self.db_index.upsert(key, self)

        return True

    def load(self, key: str) -> PaperRecord | None:
        meta_file = self.meta_file(key)
        if not meta_file.exists():
            return None

        raw = meta_file.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        if not entries:
            return None

        entry = entries[0]
        meta = self._load_meta(key)
        added_at = meta.get("added_at")
        # Backfill added_at for papers created before tracking was added.
        # Use the .bib file mtime — it reflects the original creation time
        # and is never touched by update_last_read.
        if added_at is None:
            bib_file = meta_file
            if bib_file.exists():
                mtime = datetime.fromtimestamp(bib_file.stat().st_mtime, tz=UTC)
                added_at = mtime.isoformat()
                meta["added_at"] = added_at
                self._save_meta(key, meta)
        # Backward compat: if paper has "starred" label, migrate to star field
        star = meta.get("star")
        labels = self.get_paper_labels(entry.key)
        if star is None and "starred" in labels:
            star = "yellow"
            meta["star"] = star
            self._save_meta(key, meta)
            self.remove_paper_label(key, "starred")
            labels = self.get_paper_labels(entry.key)
        return PaperRecord(
            key=entry.key,
            entry_type=entry.entry_type,
            fields=entry.fields,
            raw_bib=entry.raw,
            directory=self.key_dir(key),
            labels=labels,
            star=star,
            added_at=added_at,
            last_read_at=meta.get("last_read_at"),
        )

    def iter_records(self) -> list[PaperRecord]:
        result: list[PaperRecord] = []
        for key in self.list_keys():
            item = self.load(key)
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
        query_l = (query or "").lower().strip()
        year_l = (year or "").lower().strip()
        author_l = (author or "").lower().strip()
        title_l = (title or "").lower().strip()
        entry_type_l = (entry_type or "").lower().strip()
        label_l = (label or "").strip()

        if label_l:
            records = self.search_by_label(label_l)
        elif preset == "starred":
            records = self.search_by_star()
        elif preset == "recent_added":
            records = self.search_recent_added()
        elif preset == "recent_read":
            records = self.search_recent_read()
        else:
            records = self.iter_records()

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
                import re

                yr = (rec.fields.get("year") or "").lower()
                if not yr:
                    date = rec.fields.get("date", "")
                    m = re.match(r"\d{4}", date)
                    if m:
                        yr = m.group()
                if yr:
                    if year_l not in yr:
                        continue
                elif year_l != "unknown":
                    continue
            if author_l and author_l not in rec.fields.get("author", "").lower():
                continue
            if entry_type_l and entry_type_l != rec.entry_type.lower():
                continue
            if title_l and title_l not in rec.fields.get("title", "").lower():
                continue
            matched.append(rec)

        return matched

    # ── Labels (delegated to LabelManager) ────────────────────────

    def list_labels(self) -> list[LabelInfo]:
        """List all labels with paper counts."""
        return self.labels.list_labels(repo=self)

    def update_label_color(self, name: str, color: str | None) -> bool:
        return self.labels.update_label_color(name, color)

    def create_label(self, name: str) -> bool:
        return self.labels.create_label(name)

    def rename_label(self, old_name: str, new_name: str) -> bool:
        return self.labels.rename_label(old_name, new_name)

    def delete_label(self, name: str) -> bool:
        return self.labels.delete_label(name)

    def get_paper_labels(self, key: str) -> list[str]:
        return self.labels.get_paper_labels(key)

    def add_paper_label(self, key: str, label: str) -> bool:
        return self.labels.add_paper_label(key, label)

    def remove_paper_label(self, key: str, label: str) -> bool:
        return self.labels.remove_paper_label(key, label)

    def search_by_label(self, label: str) -> list[PaperRecord]:
        matching_keys = self.labels.search_matching_keys(label)
        if not matching_keys:
            return []
        return [rec for rec in self.iter_records() if rec.key in matching_keys]

    def search_by_date_range(
        self, date_from: str | None = None, date_to: str | None = None
    ) -> list[PaperRecord]:
        """Get papers added within a date range (ISO-8601 date strings, inclusive)."""
        result: list[PaperRecord] = []
        for rec in self.iter_records():
            if not rec.added_at:
                continue
            try:
                added = rec.added_at[:10]  # YYYY-MM-DD
                if date_from and added < date_from:
                    continue
                if date_to and added > date_to:
                    continue
                result.append(rec)
            except (ValueError, TypeError):
                pass
        return result

    def search_by_star(self) -> list[PaperRecord]:
        """Get all papers that are starred."""
        result: list[PaperRecord] = []
        for rec in self.iter_records():
            if rec.star:
                result.append(rec)
        return result

    def set_star(self, key: str, color: str) -> bool:
        """Set the star color for a paper. Returns True if saved."""
        meta = self._load_meta(key)
        if not meta and not self._meta_file(key).parent.exists():
            return False
        meta["star"] = color
        saved = self._save_meta(key, meta)
        # Also remove legacy "starred" label if present
        if saved:
            self.remove_paper_label(key, "starred")
            self.db_index.upsert(key, self)
        return saved

    def remove_star(self, key: str) -> bool:
        """Remove the star from a paper. Returns True if saved."""
        meta = self._load_meta(key)
        if not meta:
            return False
        meta.pop("star", None)
        saved = self._save_meta(key, meta)
        if saved:
            self.db_index.upsert(key, self)
        return saved

    def search_recent_added(self, days: int = 30) -> list[PaperRecord]:
        """Get papers added within the last N days."""
        from datetime import timedelta

        cutoff = datetime.now(UTC) - timedelta(days=days)
        result: list[PaperRecord] = []
        for rec in self.iter_records():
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
        from datetime import timedelta

        cutoff = datetime.now(UTC) - timedelta(days=days)
        result: list[PaperRecord] = []
        for rec in self.iter_records():
            if rec.last_read_at:
                try:
                    read_at = datetime.fromisoformat(rec.last_read_at)
                    if read_at >= cutoff:
                        result.append(rec)
                except (ValueError, TypeError):
                    pass
        return result

    def update_last_read(self, key: str) -> bool:
        """Update the last_read_at timestamp for a paper. Returns True on success."""
        meta = self._load_meta(key)
        meta["last_read_at"] = datetime.now(UTC).isoformat()
        # Backfill added_at from bib file before saving, so we never lose it
        if "added_at" not in meta:
            bib_file = self.meta_file(key)
            if bib_file.exists():
                mtime = datetime.fromtimestamp(bib_file.stat().st_mtime, tz=UTC)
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

    def trash_paper(self, key: str) -> str | None:
        return self.trash.trash_paper(key)

    def restore_paper(self, key: str) -> str | None:
        return self.trash.restore_paper(key)

    def delete_paper_permanently(self, key: str) -> bool:
        return self.trash.delete_paper_permanently(key)

    def empty_trash(self) -> int:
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
    ) -> Path:
        return self.files.save_file(key, filename, data, display_name, description)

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
        path = self.ai_data_file(key)
        if not path.exists():
            return {}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}

    def save_ai_data(self, key: str, data: dict) -> bool:
        """Save AI data for a paper. Merges with existing data."""
        existing = self.load_ai_data(key)
        existing.update(data)
        path = self.ai_data_file(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.write_text(
                json.dumps(existing, indent=2, ensure_ascii=False) + "\n",
                encoding="utf-8",
            )
            try:
                path.chmod(0o666)
            except PermissionError:
                pass
            self.db_index.sync_ai_data(key, self)
            return True
        except PermissionError:
            return False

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

        output_file.parent.mkdir(parents=True, exist_ok=True)
        text = "\n\n".join(rec.raw_bib.strip() for rec in selected).strip()
        output_file.write_text((text + "\n") if text else "", encoding="utf-8")
        return len(selected)
