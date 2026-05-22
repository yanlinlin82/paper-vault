from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(slots=True)
class PaperRecord:
    key: str
    entry_type: str
    fields: dict[str, str]
    raw_bib: str
    directory: Path


@dataclass(slots=True)
class ImportResult:
    imported: int
    skipped: int
    errors: list[str]
