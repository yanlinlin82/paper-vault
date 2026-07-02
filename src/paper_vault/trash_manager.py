"""Trash management for Paper Vault.

Handles moving papers to/from the trash directory, restoring, and
permanently deleting trashed papers.

Usage::

    from paper_vault.trash_manager import TrashManager

    tm = TrashManager(repo)
    tm.trash_paper("smith2024")
    tm.restore_paper("smith2024")
"""

from __future__ import annotations

import json
import shutil
from datetime import UTC, datetime
from pathlib import Path

from .bibtex import parse_entries
from .models import PaperRecord


class TrashManager:
    """Manage the trash lifecycle for papers.

    Owns the I/O for the ``trash/`` directory that was previously on
    ``PaperRepository``.
    """

    def __init__(self, repo) -> None:
        self._repo = repo

    # ── Listing ───────────────────────────────────────────────────

    def list_trashed_keys(self) -> list[str]:
        """Return sorted list of directory keys in the trash."""
        if not self._repo.trash_dir.exists():
            return []
        return sorted(item.name for item in self._repo.trash_dir.iterdir() if item.is_dir())

    def trash_key_dir(self, key: str) -> Path:
        """Return the trash directory path for a key."""
        return self._repo.trash_dir / key

    # ── Trash ─────────────────────────────────────────────────────

    def trash_paper(self, key: str) -> str | None:
        """Move a paper from ``papers/`` to ``trash/``.

        If a paper with the same key already exists in trash, appends
        a letter suffix to make the trashed key unique.

        Returns the (possibly modified) trashed key on success,
        or None if the source paper does not exist.
        """
        src = self._repo.key_dir(key)
        if not src.exists():
            return None

        from .repository import _resolve_unique_key

        trash_key = _resolve_unique_key(key, self._repo.trash_dir)

        dst = self._repo.trash_dir / trash_key
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))

        now = datetime.now(UTC).isoformat()
        trash_meta_path = self._repo.trash_dir / trash_key / "meta.json"
        trash_meta: dict[str, object] = {}
        if trash_meta_path.exists():
            try:
                trash_meta = json.loads(trash_meta_path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                pass
        trash_meta["deleted_at"] = now
        trash_meta_path.write_text(
            json.dumps(trash_meta, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

        self._repo.db_index.delete(key)
        return trash_key

    # ── Restore ───────────────────────────────────────────────────

    def _resolve_trash_key_by_bib_key(self, bib_key: str) -> str | None:
        """Search trash directories for one whose bib key matches.

        When a paper is trashed and the directory was renamed
        (e.g. ``abc`` became ``abca`` because ``abc`` already
        existed in trash), the directory name differs from the
        bib key.  This helper scans all trash directories to
        find the right one.
        """
        for candidate in self.list_trashed_keys():
            rec = self.load_trashed(candidate)
            if rec is not None and rec.key == bib_key:
                return candidate
        return None

    def restore_paper(self, key: str) -> str | None:
        """Move a paper from ``trash/`` back to ``papers/``.

        If a paper with the same key already exists in the library,
        appends a letter suffix to make the key unique.

        Returns the (possibly modified) key on success, or None on failure.
        """
        src = self._repo.trash_dir / key
        if not src.exists():
            resolved = self._resolve_trash_key_by_bib_key(key)
            if resolved is None:
                return None
            key = resolved
            src = self._repo.trash_dir / key

        from .repository import _resolve_unique_key

        target_key = _resolve_unique_key(key, self._repo.papers_dir)

        dst = self._repo.key_dir(target_key)
        dst.parent.mkdir(parents=True, exist_ok=True)

        bib_file = src / "meta.bib"
        if bib_file.exists():
            raw = bib_file.read_text(encoding="utf-8")
            entries = parse_entries(raw)
            if entries:
                bib_key = entries[0].key
                if bib_key != target_key:
                    raw = raw.replace(f"{{{bib_key},", f"{{{target_key},", 1)
                    bib_file.write_text(raw, encoding="utf-8")

        shutil.move(str(src), str(dst))
        self._repo.db_index.upsert(target_key, self._repo)
        return target_key

    # ── Load trashed records ──────────────────────────────────────

    def load_trashed(self, key: str) -> PaperRecord | None:
        """Load a trashed paper record."""
        meta = self._repo.trash_dir / key / "meta.bib"
        if not meta.exists():
            return None
        raw = meta.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        if not entries:
            return None
        entry = entries[0]

        star = None
        deleted_at = None
        trash_meta_file = self._repo.trash_dir / key / "meta.json"
        if trash_meta_file.exists():
            try:
                trash_meta = json.loads(trash_meta_file.read_text(encoding="utf-8"))
                star = trash_meta.get("star")
                deleted_at = trash_meta.get("deleted_at")
            except (json.JSONDecodeError, OSError):
                pass

        return PaperRecord(
            key=entry.key,
            entry_type=entry.entry_type,
            fields=entry.fields,
            raw_bib=entry.raw,
            directory=self._repo.trash_dir / key,
            star=star,
            deleted_at=deleted_at,
        )

    def iter_trashed_records(self) -> list[PaperRecord]:
        """Iterate over all trashed paper records."""
        result: list[PaperRecord] = []
        for key in self.list_trashed_keys():
            rec = self.load_trashed(key)
            if rec is not None:
                result.append(rec)
        return result

    # ── Permanent deletion ────────────────────────────────────────

    def delete_paper_permanently(self, key: str) -> bool:
        """Permanently delete a paper from ``trash/``.

        Returns True on success.
        """
        src = self._repo.trash_dir / key
        if not src.exists():
            return False
        shutil.rmtree(src)
        self._repo.db_index.delete(key)
        return True

    def empty_trash(self) -> int:
        """Permanently delete all trashed papers.

        Returns the count of deleted papers.
        """
        count = 0
        for key in self.list_trashed_keys():
            shutil.rmtree(self._repo.trash_dir / key)
            self._repo.db_index.delete(key)
            count += 1
        return count
