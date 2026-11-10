"""Atomic file I/O shared by the data layer.

Metadata files (``meta.json``, ``files.json``, ``ai-data.json``, ``meta.bib``,
``config.json``) are read-modify-written by several code paths.  Writing them
in place means a crash mid-write leaves a truncated file behind, and a
concurrent reader can observe a half-written document.  Both hazards are
removed by writing to a uniquely named sibling temp file and moving it onto
the target with :func:`os.replace`, which is atomic on POSIX filesystems.

All helpers return ``True`` on success and ``False`` on failure (logged) so
callers can decide whether the primary operation should be rolled back,
matching the existing ``_save_meta`` contract.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
from pathlib import Path
from typing import Any

logger = logging.getLogger("paper_vault.file_io")

# Data files are readable by the owning user's group but not world-writable.
# Sensitive files (config.json) are written with a narrower mode by their caller.
DEFAULT_FILE_MODE = 0o644


def atomic_write_text(
    path: Path | str,
    text: str,
    *,
    mode: int | None = DEFAULT_FILE_MODE,
) -> bool:
    """Write *text* to *path* atomically.

    The content is written to a temp file in the target directory and then
    renamed onto *path*, so a reader never sees a partially written file and a
    crash cannot truncate the previous content.  Returns ``True`` on success.
    """
    path = Path(path)
    tmp_name: str | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
        )
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(tmp_name, path)
        tmp_name = None
    except OSError:
        logger.warning("atomic_write_text failed for %s", path, exc_info=True)
        if tmp_name is not None:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
        return False

    if mode is not None:
        try:
            path.chmod(mode)
        except OSError:
            # Non-fatal: can't chmod a file owned by another user.
            pass
    return True


def write_json(
    path: Path | str,
    data: Any,
    *,
    mode: int | None = DEFAULT_FILE_MODE,
    indent: int = 2,
) -> bool:
    """Serialize *data* to *path* atomically as UTF-8 JSON. Returns success."""
    text = json.dumps(data, indent=indent, ensure_ascii=False) + "\n"
    return atomic_write_text(path, text, mode=mode)
