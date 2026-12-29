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

import errno
import json
import logging
import os
import shutil
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .bibtex import build_entry_text, parse_entries
from .file_io import atomic_write_text, write_json
from .models import PaperRecord
from .paper_urls import urls_from_fields_and_meta
from .paths import InvalidPathError, validate_key

logger = logging.getLogger(__name__)

# Root for metadata snapshots taken right before permanent deletion.  It lives
# inside ``trash/`` but starts with a dot, so ``list_trashed_keys`` (which
# validates names) never treats it as a trashed paper.
_SNAPSHOT_DIRNAME = ".snapshots"

# Small per-paper files copied into the snapshot.  Attachments are listed in
# ``manifest.json`` but not copied: duplicating multi-gigabyte PDFs on every
# delete would silently double the data directory's disk usage.  Full
# attachment protection remains the job of the external backup
# (``scripts/backup-split.sh``).
_SNAPSHOT_FILES = ("meta.bib", "meta.json", "files.json", "notes.md", "ai-data.json")

# Keep the most recent deletion snapshots; older ones are pruned so the
# safety net cannot grow without bound.
_MAX_SNAPSHOTS = 200


@dataclass(frozen=True)
class EmptyTrashResult:
    """Outcome of a sweep: how many papers went, and which ones could not."""

    deleted: int
    failed: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return not self.failed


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

        keys: list[str] = []
        for item in self._repo.trash_dir.iterdir():
            if not item.is_dir():
                continue
            # Dot-prefixed directories are internal state (e.g. the
            # ``.snapshots`` deletion safety net), never trashed papers.
            if item.name.startswith("."):
                continue
            try:
                validate_key(item.name)
            except InvalidPathError:
                continue
            keys.append(item.name)
        return sorted(keys)

    def trashed_library_keys(self) -> set[str]:
        """Return the library key of every trashed paper.

        The trash directory name can differ from the key recorded in
        ``meta.bib`` (a name collision adds a suffix), and ``labels.json`` is
        keyed by the bib key.
        """
        keys: set[str] = set()
        for candidate in self.list_trashed_keys():
            bib = self.trash_key_dir(candidate) / "meta.bib"
            if not bib.exists():
                continue
            try:
                entries = parse_entries(bib.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            keys.add(entries[0].key if entries else candidate)
        return keys

    def trash_key_dir(self, key: str) -> Path:
        """Return the trash directory path for a validated key."""
        validated = validate_key(key)
        # Keep internal dot-prefixed directories out of the trash API.
        if validated.startswith("."):
            raise InvalidPathError(f"Invalid trash key: {key!r}")
        return self._repo.trash_dir / validated

    # ── Trash ─────────────────────────────────────────────────────

    def trash_paper(self, key: str) -> str | None:
        """Move a paper from ``papers/`` to ``trash/``.

        If a paper with the same key already exists in trash, appends
        a letter suffix to make the trashed key unique.

        Returns the (possibly modified) trashed key on success,
        or None if the source paper does not exist.
        """
        src = self._repo.key_dir(key)
        # Match ``list_keys``: only a directory with ``meta.bib`` is a paper.
        # A leftover directory (interrupted import, manual cleanup) must not
        # be moved into the trash as if it were one.
        if not (src / "meta.bib").exists():
            return None

        trash_key, dst = self._move_into_trash(src, key)

        now = datetime.now(UTC).isoformat()
        trash_meta_path = dst / "meta.json"
        trash_meta: dict[str, object] = {}
        if trash_meta_path.exists():
            try:
                trash_meta = json.loads(trash_meta_path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                pass
        trash_meta["deleted_at"] = now

        # Keep the labels with the trashed entry so restore can bring them
        # back, and drop them from the live store so sidebar counts stay right.
        try:
            labels = self._repo.get_paper_labels(key)
        except (OSError, RuntimeError):
            labels = []
            logger.warning("trash_paper: labels unreadable for %s; leaving them", key)
        if not isinstance(labels, list):
            labels = []
        if labels:
            trash_meta["labels"] = labels

        if not write_json(trash_meta_path, trash_meta):
            logger.error(
                "trash_paper: failed to write meta.json for %s; deleted_at may be missing",
                trash_key,
            )
        elif labels:
            try:
                self._repo.labels.remove_paper_key(key)
            except (OSError, RuntimeError) as exc:
                logger.warning(
                    "trash_paper: could not detach labels for %s: %s", key, exc
                )

        self._repo.db_index.delete(key)
        return trash_key

    def _move_into_trash(self, src: Path, key: str) -> tuple[str, Path]:
        """Move *src* into the trash, reserving a free name in the same step.

        ``os.rename`` both reserves the name and moves the directory, so two
        writers racing on the same key cannot both win: the loser sees
        ``EEXIST``/``ENOTEMPTY`` and retries with the next suffix. Pre-checking
        with ``_resolve_unique_key`` and then moving left a window in which the
        target could appear.
        """
        from .repository import _candidate_keys

        self._repo.trash_dir.mkdir(parents=True, exist_ok=True)

        for candidate in _candidate_keys(key):
            dst = self.trash_key_dir(candidate)
            try:
                os.rename(src, dst)
            except OSError as exc:
                if exc.errno in (errno.EEXIST, errno.ENOTEMPTY):
                    continue
                if exc.errno == errno.EXDEV:
                    # Renaming across mounts cannot work; fall back to
                    # copy+delete once the name is known to be free.
                    if dst.exists():
                        continue
                    shutil.move(str(src), str(dst))
                else:
                    raise
            return candidate, dst

        raise OSError(f"no free trash key for {key!r}")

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
            bib_path = self.trash_key_dir(candidate) / "meta.bib"
            if not bib_path.exists():
                continue
            try:
                raw = bib_path.read_text(encoding="utf-8")
                entries = parse_entries(raw)
            except (OSError, ValueError):
                continue
            if entries and entries[0].key == bib_key:
                return candidate
        return None

    def restore_paper(self, key: str) -> str | None:
        """Move a paper from ``trash/`` back to ``papers/``.

        If a paper with the same key already exists in the library,
        appends a letter suffix to make the key unique.

        Returns the (possibly modified) key on success, or None on failure.
        """
        src = self.trash_key_dir(key)
        if not src.exists():
            resolved = self._resolve_trash_key_by_bib_key(key)
            if resolved is None:
                return None
            key = resolved
            src = self.trash_key_dir(key)

        from .repository import _resolve_unique_key

        target_key = _resolve_unique_key(key, self._repo.papers_dir)

        dst = self._repo.key_dir(target_key)
        dst.parent.mkdir(parents=True, exist_ok=True)

        bib_file = src / "meta.bib"
        if bib_file.exists():
            raw = bib_file.read_text(encoding="utf-8")
            entries = parse_entries(raw)
            if entries:
                entry = entries[0]
                if entry.key != target_key:
                    rewritten = (
                        build_entry_text(entry.entry_type, target_key, entry.fields)
                        + "\n"
                    )
                    if not atomic_write_text(bib_file, rewritten):
                        # The directory name is the paper's identity, so abort
                        # before the move rather than restoring a paper whose
                        # bib key disagrees with its directory.
                        logger.error(
                            "restore_paper: could not rewrite the bib key for %s",
                            key,
                        )
                        return None

        restored_labels: list[str] = []
        trash_meta_file = src / "meta.json"
        if trash_meta_file.exists():
            try:
                trash_meta = json.loads(trash_meta_file.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                trash_meta = {}
            raw_labels = trash_meta.get("labels")
            if isinstance(raw_labels, list):
                restored_labels = [
                    label
                    for label in raw_labels
                    if isinstance(label, str) and label.strip()
                ]
                trash_meta.pop("labels", None)
                write_json(trash_meta_file, trash_meta)

        shutil.move(str(src), str(dst))
        self._repo.db_index.upsert(target_key, self._repo)

        # A trashed paper carries its labels in meta.json; re-apply them to the
        # restored (possibly re-keyed) paper.
        for label in restored_labels:
            try:
                self._repo.add_paper_label(target_key, label)
            except (OSError, RuntimeError) as exc:
                logger.warning(
                    "restore_paper: could not restore label %r for %s: %s",
                    label,
                    target_key,
                    exc,
                )
        return target_key

    # ── Load trashed records ──────────────────────────────────────

    def load_trashed(self, key: str) -> PaperRecord | None:
        """Load a trashed paper record."""
        base = self.trash_key_dir(key)
        meta = base / "meta.bib"
        if not meta.exists():
            return None
        raw = meta.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        if not entries:
            return None
        entry = entries[0]

        star = None
        deleted_at = None
        trash_meta: dict = {}
        trash_meta_file = base / "meta.json"
        if trash_meta_file.exists():
            try:
                trash_meta = json.loads(trash_meta_file.read_text(encoding="utf-8"))
                star = trash_meta.get("star")
                deleted_at = trash_meta.get("deleted_at")
            except (json.JSONDecodeError, OSError):
                pass

        # The trash directory name is authoritative so that the record
        # key always addresses the on-disk location.
        return PaperRecord(
            key=key,
            entry_type=entry.entry_type,
            fields=entry.fields,
            raw_bib=entry.raw,
            directory=base,
            star=star,
            deleted_at=deleted_at,
            urls=urls_from_fields_and_meta(entry.fields, trash_meta),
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

    def _snapshot_root(self) -> Path:
        return self._repo.trash_dir / _SNAPSHOT_DIRNAME

    def _snapshot_before_delete(self, src: Path, key: str) -> Path:
        """Copy the small per-paper metadata before *src* is removed.

        Raises ``OSError`` when the snapshot cannot be written so that the
        caller can abort the delete rather than removing data unprotected.
        """
        root = self._snapshot_root()
        root.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")
        dest = root / f"{stamp}-{key}"
        suffix = 1
        while dest.exists():
            dest = root / f"{stamp}-{key}-{suffix}"
            suffix += 1
        dest.mkdir()

        for name in _SNAPSHOT_FILES:
            source = src / name
            if source.is_file():
                shutil.copy2(source, dest / name)

        attachments: list[dict[str, object]] = []
        files_dir = src / "files"
        if files_dir.exists():
            for item in sorted(files_dir.iterdir()):
                if item.is_file():
                    attachments.append({"name": item.name, "size": item.stat().st_size})

        if not write_json(
            dest / "manifest.json",
            {
                "key": key,
                "deleted_at": datetime.now(UTC).isoformat(),
                "attachments": attachments,
            },
        ):
            # The documented contract is "a failed snapshot aborts the delete";
            # an incomplete snapshot must not be mistaken for protection.
            raise OSError(f"Failed to write snapshot manifest for {key}")
        self._prune_snapshots()
        return dest

    def _prune_snapshots(self) -> None:
        """Keep only the newest ``_MAX_SNAPSHOTS`` deletion snapshots."""
        root = self._snapshot_root()
        if not root.exists():
            return
        snapshots = sorted(p for p in root.iterdir() if p.is_dir())
        excess = len(snapshots) - _MAX_SNAPSHOTS
        if excess <= 0:
            return
        for old in snapshots[:excess]:
            try:
                shutil.rmtree(old)
            except OSError:
                logging.exception("Failed to prune deletion snapshot %s", old)

    def delete_paper_permanently(self, key: str) -> bool:
        """Permanently delete a paper from ``trash/``.

        The key is validated and the resolved target must stay below the
        trash directory; this guards against ``rmtree`` escaping via ``..``
        or a symlinked trash entry.
        """
        src = self.trash_key_dir(key)
        trash_root = self._repo.trash_dir.resolve()
        resolved = src.resolve()

        try:
            resolved.relative_to(trash_root)
        except ValueError as exc:
            raise InvalidPathError(f"Trash entry escapes trash directory: {key!r}") from exc
        if resolved == trash_root:
            raise InvalidPathError(f"Refusing to delete the trash directory itself: {key!r}")
        if src.is_symlink():
            raise InvalidPathError(f"Refusing to delete a symlinked trash entry: {key!r}")
        if not resolved.exists():
            return False

        # The label store is keyed by the bib key, which may differ from the
        # directory name when a trash collision added a suffix.
        library_key: str | None = None
        bib_path = resolved / "meta.bib"
        if bib_path.exists():
            try:
                entries = parse_entries(bib_path.read_text(encoding="utf-8"))
                if entries:
                    library_key = entries[0].key
            except (OSError, ValueError):
                library_key = None

        # Protect against accidental deletion before removing anything.
        self._snapshot_before_delete(resolved, key)

        shutil.rmtree(resolved)

        # The key may have been reused by a live paper since this entry was
        # trashed; deleting its index row would then hide the live paper.
        try:
            live = self._repo.exists(key)
        except (OSError, ValueError):
            live = True
        if not live:
            self._repo.db_index.delete(key)

        # A legacy trash entry can still own associations in labels.json; drop
        # them unless a live paper has since taken the same key.
        if library_key:
            try:
                live = self._repo.exists(library_key)
            except (OSError, ValueError):
                live = True
            if not live:
                try:
                    self._repo.labels.remove_paper_key(library_key)
                except (OSError, RuntimeError) as exc:
                    logger.warning(
                        "delete_paper_permanently: could not drop labels for %s: %s",
                        library_key,
                        exc,
                    )
        return True

    def empty_trash(self) -> EmptyTrashResult:
        """Permanently delete all trashed papers.

        Papers that cannot be deleted are skipped and reported in the result
        instead of aborting the whole sweep.
        """
        deleted = 0
        failed: list[str] = []
        for key in self.list_trashed_keys():
            try:
                if self.delete_paper_permanently(key):
                    deleted += 1
            except (OSError, InvalidPathError):
                logger.exception("Failed to delete trashed paper %s", key)
                failed.append(key)
        return EmptyTrashResult(deleted=deleted, failed=failed)
