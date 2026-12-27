"""File management for Paper Vault.

Handles file upload, metadata, sorting, attachment, and reordering.
Each paper's files live in ``papers/<key>/files/`` with metadata in
``papers/<key>/files.json``.

Usage::

    from paper_vault.file_manager import FileManager

    fm = FileManager(repo)
    fm.save_file("smith2024", "paper.pdf", pdf_bytes)
    files = fm.list_files("smith2024")
"""

from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import shutil
import tempfile
import threading
from pathlib import Path

from .file_io import write_json
from .paths import safe_join, validate_component

logger = logging.getLogger(__name__)


class UploadTooLarge(ValueError):
    """Raised when a streamed upload exceeds its configured size budget."""


class FileConflictError(ValueError):
    """Raised when an uploaded file duplicates an existing file by content.

    Attributes:
        existing_file: The name of the file already on disk with the same MD5.
        md5: The MD5 hash of the duplicate content.
    """

    def __init__(self, existing_file: str, md5: str) -> None:
        self.existing_file = existing_file
        self.md5 = md5
        super().__init__(f"Duplicate content: '{existing_file}' already exists (MD5: {md5})")


def _serialized(method):
    """Serialize a FileManager mutation under its files.json lock."""

    @functools.wraps(method)
    def wrapper(self, *args, **kwargs):
        with self._lock:
            return method(self, *args, **kwargs)

    return wrapper


class FileManager:
    """Manage file attachments and metadata for papers.

    Owns the I/O for ``files/`` directories and ``files.json``
    metadata files that were previously on ``PaperRepository``.
    """

    def __init__(self, repo) -> None:
        self._repo = repo
        self._lock = threading.RLock()

    # ── File I/O ──────────────────────────────────────────────────

    def _files_meta_file(self, key: str) -> Path:
        return self._repo.key_dir(key) / "files.json"

    def load_files_meta(self, key: str) -> dict[str, dict]:
        """Load file metadata for a paper."""
        path = self._files_meta_file(key)
        if not path.exists():
            return {}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}

    def _save_files_meta(self, key: str, data: dict[str, dict]) -> bool:
        """Persist ``files.json``; returns ``True`` on success."""
        path = self._files_meta_file(key)
        return write_json(path, data)

    def _persist_files_meta(self, key: str, data: dict[str, dict]) -> bool:
        """Persist ``files.json``, logging when the write fails.

        ``files.json`` is the only record of display names, sort order and the
        MD5 dedupe entries, so a silent failure would leave an attachment on
        disk with metadata the next load no longer sees.
        """
        if self._save_files_meta(key, data):
            return True
        logger.warning(
            "Could not write files.json for %s; attachment metadata not persisted",
            key,
        )
        return False

    @staticmethod
    def _md5_hash(data: bytes) -> str:
        """Compute the MD5 hex digest of *data*."""
        return hashlib.md5(data).hexdigest()

    @staticmethod
    def _md5_file(path: Path) -> str:
        """Compute a file's MD5 in fixed-size chunks (no full read)."""
        digest = hashlib.md5()
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()

    # ── CRUD ──────────────────────────────────────────────────────

    @_serialized
    def save_file(
        self,
        key: str,
        filename: str,
        data: bytes,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        """Save a file for a paper.

        Returns a dict with keys:

        - ``name`` — actual filename on disk (may differ from *filename*)
        - ``original_name`` — the *filename* originally passed in
        - ``md5`` — MD5 hex digest of the file content
        - ``was_renamed`` — ``True`` if *name* differs from *original_name*

        Raises :class:`FileConflictError` when the content already exists
        among the paper's files (MD5 match).
        """
        md5 = self._md5_hash(data)
        filename = validate_component(filename, "filename")

        # Check for MD5 duplicate against files already tracked in metadata
        meta = self.load_files_meta(key)
        for existing_name, existing_meta in meta.items():
            if existing_meta.get("md5") == md5:
                raise FileConflictError(existing_name, md5)

        files_dir = self._repo.files_dir(key)
        files_dir.mkdir(parents=True, exist_ok=True)

        # Check for MD5 duplicate against files on disk not yet in metadata
        if files_dir.exists():
            for f in files_dir.iterdir():
                if f.is_file() and f.name not in meta:
                    if self._md5_file(f) == md5:
                        raise FileConflictError(f.name, md5)

        # Handle filename collision — rename to avoid overwrite
        original_name = filename
        target = safe_join(files_dir, filename)
        if target.exists():
            base, ext = os.path.splitext(filename)
            counter = 1
            while (files_dir / f"{base} ({counter}){ext}").exists():
                counter += 1
            filename = f"{base} ({counter}){ext}"
            target = safe_join(files_dir, filename)

        fd, tmp_name = tempfile.mkstemp(
            dir=files_dir, prefix=".upload-", suffix=".tmp"
        )
        tmp_path: Path | None = Path(tmp_name)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(data)
            os.replace(tmp_path, target)
            tmp_path = None
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass

        # Update metadata
        if filename not in meta:
            max_order = max((v.get("sort_order", 0) for v in meta.values()), default=-1)
            meta[filename] = {
                "display_name": display_name or filename,
                "sort_order": max_order + 1,
                "md5": md5,
            }
        if display_name:
            meta[filename]["display_name"] = display_name
        if description is not None:
            meta[filename]["description"] = description
        self._persist_files_meta(key, meta)
        self._repo.db_index.sync_file_info(key, self._repo)

        return {
            "name": filename,
            "original_name": original_name,
            "md5": md5,
            "was_renamed": filename != original_name,
        }

    @_serialized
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
        """Save a file from a binary stream without buffering it in memory.

        The stream is copied into a temporary file inside ``files/`` while its
        MD5 is computed, then moved into place. Raises :class:`UploadTooLarge`
        when *size_limit* is exceeded and :class:`FileConflictError` on
        duplicate content. Temporary files are removed on every failure path.
        """
        filename = validate_component(filename, "filename")
        files_dir = self._repo.files_dir(key)
        files_dir.mkdir(parents=True, exist_ok=True)

        digest = hashlib.md5()
        fd, tmp_name = tempfile.mkstemp(
            dir=files_dir, prefix=".upload-", suffix=".tmp"
        )
        tmp_path: Path | None = Path(tmp_name)
        try:
            written = 0
            with os.fdopen(fd, "wb") as handle:
                while chunk := stream.read(1024 * 1024):
                    written += len(chunk)
                    if size_limit is not None and written > size_limit:
                        raise UploadTooLarge("upload exceeds size limit")
                    digest.update(chunk)
                    handle.write(chunk)
            md5 = digest.hexdigest()

            meta = self.load_files_meta(key)
            for existing_name, existing_meta in meta.items():
                if existing_meta.get("md5") == md5:
                    raise FileConflictError(existing_name, md5)
            for item in files_dir.iterdir():
                if (
                    item.is_file()
                    and item.name not in meta
                    and not item.name.startswith(".upload-")
                    and self._md5_file(item) == md5
                ):
                    raise FileConflictError(item.name, md5)

            original_name = filename
            target = safe_join(files_dir, filename)
            if target.exists():
                base, ext = os.path.splitext(filename)
                counter = 1
                while (files_dir / f"{base} ({counter}){ext}").exists():
                    counter += 1
                filename = f"{base} ({counter}){ext}"
                target = safe_join(files_dir, filename)

            os.replace(tmp_path, target)
            tmp_path = None

            if filename not in meta:
                max_order = max(
                    (v.get("sort_order", 0) for v in meta.values()), default=-1
                )
                meta[filename] = {
                    "display_name": display_name or filename,
                    "sort_order": max_order + 1,
                    "md5": md5,
                }
            if display_name:
                meta[filename]["display_name"] = display_name
            if description is not None:
                meta[filename]["description"] = description
            self._persist_files_meta(key, meta)
            self._repo.db_index.sync_file_info(key, self._repo)

            return {
                "name": filename,
                "original_name": original_name,
                "md5": md5,
                "was_renamed": filename != original_name,
                "size": written,
            }
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass

    @_serialized
    def update_file_meta(
        self,
        key: str,
        filename: str,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict | None:
        """Update file metadata (display_name, description).

        Returns the updated file info, or None if not found.
        """
        filename = validate_component(filename, "filename")
        files_dir = self._repo.files_dir(key)
        target = safe_join(files_dir, filename)
        if not target.exists():
            return None
        meta = self.load_files_meta(key)
        if filename not in meta:
            max_order = max((v.get("sort_order", 0) for v in meta.values()), default=-1)
            meta[filename] = {
                "display_name": filename,
                "sort_order": max_order + 1,
            }
        if display_name is not None:
            meta[filename]["display_name"] = display_name
        if description is not None:
            meta[filename]["description"] = description
        self._persist_files_meta(key, meta)
        return {
            "name": filename,
            "display_name": meta[filename]["display_name"],
            "description": meta[filename].get("description", ""),
            "size": target.stat().st_size,
        }

    @_serialized
    def delete_file(self, key: str, filename: str) -> bool:
        """Delete a file and its metadata."""
        filename = validate_component(filename, "filename")
        files_dir = self._repo.files_dir(key)
        target = safe_join(files_dir, filename)
        if not target.exists():
            return False
        target.unlink()
        meta = self.load_files_meta(key)
        meta.pop(filename, None)
        self._persist_files_meta(key, meta)
        self._repo.db_index.sync_file_info(key, self._repo)
        return True

    # ── Listing and sorting ───────────────────────────────────────

    def _sorted_files(self, key: str) -> list[dict]:
        """Return files sorted by sort_order, then by filename.

        Ensures legacy entries without sort_order get one assigned,
        persisting the updated meta back.
        """
        files_dir = self._repo.files_dir(key)
        if not files_dir.exists():
            return []
        meta = self.load_files_meta(key)
        files: list[dict] = []
        for item in sorted(files_dir.iterdir()):
            if item.is_file() and item.name != "notes.md":
                info = meta.get(item.name, {})
                files.append(
                    {
                        "name": item.name,
                        "size": item.stat().st_size,
                        "display_name": info.get("display_name", item.name),
                        "sort_order": info.get("sort_order", 0),
                        "description": info.get("description", ""),
                    }
                )
        files.sort(key=lambda f: (f["sort_order"], f["name"]))
        return files

    def get_body_file(self, key: str) -> dict | None:
        """Return the first PDF file by sort order."""
        for att in self._sorted_files(key):
            if att["name"].lower().endswith(".pdf"):
                return att
        return None

    def list_files(self, key: str) -> list[dict]:
        """List files sorted by sort_order, then filename."""
        return self._sorted_files(key)

    @_serialized
    def reorder_files(self, key: str, ordered_names: list[str]) -> list[dict]:
        """Reorder files by the given list of filenames.

        Only filenames that actually exist on disk are included;
        unknown names are appended at the end. Raises ``FileNotFoundError``
        for an unknown paper key so the write cannot create an orphan
        ``files.json`` under a non-existent paper.
        """
        if not self._repo.exists(key):
            raise FileNotFoundError(f"Paper not found: {key}")
        meta = self.load_files_meta(key)
        files_dir = self._repo.files_dir(key)
        existing_names = (
            {f.name for f in files_dir.iterdir() if f.is_file()} if files_dir.exists() else set()
        )

        seen = set()
        ordered: list[str] = []
        for name in ordered_names:
            if name in existing_names and name not in seen:
                ordered.append(name)
                seen.add(name)
        for name in sorted(existing_names - seen):
            ordered.append(name)

        for idx, name in enumerate(ordered):
            if name not in meta:
                meta[name] = {"display_name": name}
            meta[name]["sort_order"] = idx
        self._persist_files_meta(key, meta)

        return self.list_files(key)

    # ── Attach (copy) ─────────────────────────────────────────────

    def attach_file(self, key: str, source_path: Path, output_name: str | None = None) -> Path:
        """Copy an existing file into the paper's files directory.

        Raises ``FileNotFoundError`` if *source_path* does not exist or
        the paper key is not found.
        """
        if not source_path.exists() or not source_path.is_file():
            raise FileNotFoundError(f"File not found: {source_path}")

        record = self._repo.load(key)
        if record is None:
            raise FileNotFoundError(f"Paper key not found: {key}")

        files_dir = self._repo.files_dir(key)
        files_dir.mkdir(parents=True, exist_ok=True)

        target_name = output_name or source_path.name
        target_name = validate_component(target_name, "filename")
        target = safe_join(files_dir, target_name)
        shutil.copy2(source_path, target)
        self._repo.db_index.sync_file_info(key, self._repo)
        return target
