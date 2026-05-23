from __future__ import annotations

import shutil
from pathlib import Path

from .bibtex import BibEntry, parse_entries


class PaperRepository:
    """Repository for paper data with trash support."""

    def __init__(self, root: Path) -> None:
        self.papers_dir = root / "papers"
        self.trash_dir = root / "trash"

    # ── Active papers ──────────────────────────────────────────────

    def list_keys(self) -> list[str]:
        if not self.papers_dir.exists():
            return []
        return sorted(item.name for item in self.papers_dir.iterdir() if item.is_dir())

    def meta_file(self, key: str) -> Path:
        return self.papers_dir / key / "meta.bib"

    def attachments_dir(self, key: str) -> Path:
        return self.papers_dir / key / "attachments"

    def load(self, key: str) -> BibEntry | None:
        meta = self.meta_file(key)
        if not meta.exists():
            return None
        raw = meta.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        return entries[0] if entries else None

    def save_entry(self, entry: BibEntry) -> bool:
        """Save a BibEntry to the papers directory. Returns True."""
        key_dir = self.papers_dir / entry.key
        key_dir.mkdir(parents=True, exist_ok=True)
        meta = key_dir / "meta.bib"
        meta.write_text(entry.raw.strip() + "\n", encoding="utf-8")
        return True

    def save_attachment(self, key: str, filename: str, data: bytes) -> Path:
        attach_dir = self.attachments_dir(key)
        attach_dir.mkdir(parents=True, exist_ok=True)
        target = attach_dir / filename
        target.write_bytes(data)
        return target

    def list_attachments(self, key: str) -> list[dict]:
        attach_dir = self.attachments_dir(key)
        if not attach_dir.exists():
            return []
        files: list[dict] = []
        for item in sorted(attach_dir.iterdir()):
            if item.is_file():
                files.append(
                    {
                        "name": item.name,
                        "size": item.stat().st_size,
                    }
                )
        return files

    def iter_records(self) -> list[dict]:
        result: list[dict] = []
        for key in self.list_keys():
            entry = self.load(key)
            if entry is not None:
                result.append(_entry_to_dict(key, entry, self))
        return result

    def search(self, query: str | None = None, **filters: str | None) -> list[dict]:
        q = (query or "").lower().strip()
        year_f = (filters.get("year") or "").lower().strip()
        author_f = (filters.get("author") or "").lower().strip()
        title_f = (filters.get("title") or "").lower().strip()

        records = self.iter_records()
        matched: list[dict] = []
        for rec in records:
            haystack = "\n".join(
                [
                    rec["key"],
                    rec.get("title", ""),
                    rec.get("author", ""),
                    rec.get("year", ""),
                    rec.get("raw_bib", ""),
                ]
            ).lower()

            if q and q not in haystack:
                continue
            if year_f and year_f not in rec.get("year", "").lower():
                continue
            if author_f and author_f not in rec.get("author", "").lower():
                continue
            if title_f and title_f not in rec.get("title", "").lower():
                continue
            matched.append(rec)

        return matched

    # ── Trash ──────────────────────────────────────────────────────

    def trash_key_dir(self, key: str) -> Path:
        return self.trash_dir / key

    def load_trashed(self, key: str) -> BibEntry | None:
        meta = self.trash_dir / key / "meta.bib"
        if not meta.exists():
            return None
        raw = meta.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        return entries[0] if entries else None

    def list_trashed_keys(self) -> list[str]:
        if not self.trash_dir.exists():
            return []
        return sorted(item.name for item in self.trash_dir.iterdir() if item.is_dir())

    def iter_trashed_records(self) -> list[dict]:
        result: list[dict] = []
        for key in self.list_trashed_keys():
            entry = self.load_trashed(key)
            if entry is not None:
                result.append(_trashed_entry_to_dict(key, entry, self))
        return result

    def trash_paper(self, key: str) -> bool:
        """Move a paper from papers/ to trash/. Returns True on success."""
        src = self.papers_dir / key
        if not src.exists():
            return False
        dst = self.trash_dir / key
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return True

    def restore_paper(self, key: str) -> bool:
        """Move a paper from trash/ back to papers/. Returns True on success."""
        src = self.trash_dir / key
        if not src.exists():
            return False
        dst = self.papers_dir / key
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        return True

    def delete_paper_permanently(self, key: str) -> bool:
        """Permanently delete a paper from trash/. Returns True on success."""
        src = self.trash_dir / key
        if not src.exists():
            return False
        shutil.rmtree(src)
        return True

    def empty_trash(self) -> int:
        """Permanently delete all trashed papers. Returns count deleted."""
        count = 0
        for key in self.list_trashed_keys():
            shutil.rmtree(self.trash_dir / key)
            count += 1
        return count


def _entry_to_dict(key: str, entry: BibEntry, repo: PaperRepository) -> dict:
    return {
        "key": entry.key,
        "entry_type": entry.entry_type,
        **entry.fields,
        "raw_bib": entry.raw,
        "attachments": repo.list_attachments(key),
    }


def _trashed_entry_to_dict(key: str, entry: BibEntry, repo: PaperRepository) -> dict:
    attach_dir = repo.trash_dir / key / "attachments"
    files: list[dict] = []
    if attach_dir.exists():
        for item in sorted(attach_dir.iterdir()):
            if item.is_file():
                files.append({"name": item.name, "size": item.stat().st_size})
    return {
        "key": entry.key,
        "entry_type": entry.entry_type,
        **entry.fields,
        "raw_bib": entry.raw,
        "attachments": files,
    }
