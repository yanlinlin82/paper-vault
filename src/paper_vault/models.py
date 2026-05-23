from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path


@dataclass(slots=True)
class PaperRecord:
    key: str
    entry_type: str
    fields: dict[str, str]
    raw_bib: str
    directory: Path
    labels: list[str] = field(default_factory=list)


@dataclass(slots=True)
class ImportResult:
    imported: int
    skipped: int
    errors: list[str]


@dataclass(slots=True)
class LabelInfo:
    name: str
    count: int
