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
    star: str | None = None  # star color: yellow, orange, red, purple, blue, green
    added_at: str | None = None  # ISO-8601 timestamp of creation
    last_read_at: str | None = None  # ISO-8601 timestamp of last read
    deleted_at: str | None = None  # ISO-8601 timestamp when moved to trash
    urls: list[str] = field(default_factory=list)  # primary URL first


@dataclass(slots=True)
class ImportResult:
    imported: int
    skipped: int
    errors: list[str]


@dataclass(slots=True)
class LabelInfo:
    name: str
    count: int
    color: str | None = None  # persisted color, None = auto-assign by frontend
    count_with_sub: int = 0  # unique papers for label + all sub-labels
    #: Palette name used to colour the paper-list row text of papers carrying
    #: this label.  ``None`` means "badge only" (the default).
    text_color: str | None = None
