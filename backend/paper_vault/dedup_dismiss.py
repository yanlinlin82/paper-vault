"""Persistence for duplicate groups the user marked as "not a duplicate".

The scanner can group two papers on a shared identifier that is wrong on one
of them (a common import defect).  Dismissing such a group keeps it out of the
pending-merge list the reviewer would otherwise see on every scan.

A group is identified by its sorted member keys, so dismissing ``(a, b)``
hides exactly that group.  A later paper joining the group produces the
signature ``a|b|c`` and is shown again, because the new member still needs
review; renaming a paper also changes its key and therefore the signature.
Both are accepted costs of keeping the store a plain, readable JSON file.
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Iterable
from datetime import UTC, datetime
from pathlib import Path

from .file_io import write_json

logger = logging.getLogger(__name__)

_DISMISSED_FILE = "duplicates_dismissed.json"


def group_signature(keys: Iterable[str]) -> str:
    """Return the stable identity of a group: its sorted, de-duplicated keys."""
    return "|".join(sorted({str(key).strip() for key in keys if str(key).strip()}))


class DismissedGroups:
    """Store the signatures of duplicate groups marked "not a duplicate".

    The file lives at ``<data>/duplicates_dismissed.json`` and maps a
    signature to ``{"keys": [...], "dismissed_at": "..."}``.  Writes are
    serialized per process and atomic; reads tolerate a missing or corrupt
    file, so deleting the file resets every dismissal.
    """

    def __init__(self, root: Path) -> None:
        self.root = root
        self._lock = threading.RLock()

    def _path(self) -> Path:
        return self.root / _DISMISSED_FILE

    def load(self) -> dict[str, dict]:
        path = self._path()
        if not path.exists():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            logger.warning("duplicates_dismissed.json unreadable; ignoring: %s", exc)
            return {}
        if not isinstance(data, dict):
            return {}
        return {key: value for key, value in data.items() if isinstance(value, dict)}

    def signatures(self) -> set[str]:
        """Return every dismissed group signature."""
        return set(self.load())

    def dismiss(self, keys: Iterable[str]) -> dict:
        """Persist a dismissal for *keys* and return the stored entry."""
        ordered = sorted({str(key).strip() for key in keys if str(key).strip()})
        entry = {
            "keys": ordered,
            "dismissed_at": datetime.now(UTC).isoformat(),
        }
        with self._lock:
            data = self.load()
            data[group_signature(ordered)] = entry
            if not write_json(self._path(), data):
                raise OSError("Could not write duplicates_dismissed.json")
        return entry

    def undismiss(self, keys: Iterable[str]) -> bool:
        """Remove a dismissal; return ``True`` when one was removed."""
        signature = group_signature(keys)
        with self._lock:
            data = self.load()
            if signature not in data:
                return False
            del data[signature]
            if not write_json(self._path(), data):
                raise OSError("Could not write duplicates_dismissed.json")
        return True
