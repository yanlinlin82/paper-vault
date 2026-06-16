from __future__ import annotations

import itertools
import json
import shutil
import string
from datetime import UTC, datetime
from pathlib import Path

from .bibtex import BibEntry, build_entry_text, parse_entries
from .db_index import PaperDbIndex
from .models import ImportResult, LabelInfo, PaperRecord


def _parse_urldate(urldate: str) -> str:
    """Convert Zotero urldate (e.g. 2026-03-30) to ISO-8601 datetime."""
    date = urldate.strip().split("T", 1)[0]
    return f"{date}T00:00:00+00:00"


class PaperRepository:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.papers_dir = self.root / "papers"
        self.trash_dir = self.root / "trash"
        self.db_index = PaperDbIndex(self.root)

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

    @staticmethod
    def _letter_suffixes() -> itertools.chain[str]:
        """Generate letter suffixes: a, b, ..., z, aa, ab, ..., zz, aaa, ..."""
        letters = string.ascii_lowercase
        # Chain single letters, then 2-letter, then 3-letter, then 4-letter
        # 26 + 26^2 + 26^3 + 26^4 = 475,254 variants — more than enough
        return itertools.chain.from_iterable(
            ("".join(tpl) for tpl in itertools.product(letters, repeat=n)) for n in range(1, 5)
        )

    def _resolve_unique_key(self, base_key: str, parent_dir: Path) -> str:
        """Find the next available unique key by appending letter suffixes.

        If *base_key* itself is available (i.e. ``parent_dir / base_key``
        does not exist), returns it unchanged.  Otherwise tries
        ``base_key + 'a'``, ``'b'``, …, ``'z'``, ``'aa'``, ``'ab'``, …

        Also checks for legacy numeric suffixes (``-1``, ``-2``, …) to
        avoid any collision with existing data from an earlier version.
        """
        if not (parent_dir / base_key).exists():
            return base_key
        for suffix in self._letter_suffixes():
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

    def resolve_unique_paper_key(self, key: str) -> str:
        """Return a unique paper key by resolving conflicts in the
        ``papers/`` directory via letter-suffix disambiguation.

        This is intended for use by the create-paper API so that
        new papers never trigger a "Paper already exists" error.
        """
        return self._resolve_unique_key(key, self.papers_dir)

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

    def attach_file(self, key: str, source_path: Path, output_name: str | None = None) -> Path:
        if not source_path.exists() or not source_path.is_file():
            raise FileNotFoundError(f"File not found: {source_path}")

        record = self.load(key)
        if record is None:
            raise FileNotFoundError(f"Paper key not found: {key}")

        files_dir = self.files_dir(key)
        files_dir.mkdir(parents=True, exist_ok=True)

        target_name = output_name or source_path.name
        target = files_dir / target_name
        shutil.copy2(source_path, target)
        return target

    # ── Labels ─────────────────────────────────────────────────────

    def _labels_file(self) -> Path:
        return self.root / "labels.json"

    def _load_labels_data(self) -> dict:
        path = self._labels_file()
        if not path.exists():
            return {"labels": [], "paper_labels": {}}
        try:
            import json

            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {"labels": [], "paper_labels": {}}

    def _save_labels_data(self, data: dict) -> None:
        import json

        self._labels_file().write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    def _normalise_label_data(self, data: dict) -> bool:
        """Strip whitespace from all label names and deduplicate.
        Returns True if data was modified."""
        modified = False
        labels: list[str] = data.get("labels", [])
        # Normalise path segments AND deduplicate
        cleaned: list[str] = []
        seen: set[str] = set()
        for name in labels:
            normalised = "/".join(s.strip() for s in name.split("/") if s.strip())
            if normalised != "starred" and normalised not in seen:
                seen.add(normalised)
                cleaned.append(normalised)
        if cleaned != labels:
            data["labels"] = cleaned
            modified = True

        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        for key in list(paper_labels.keys()):
            orig = paper_labels[key]
            normalised = ["/".join(s.strip() for s in lbl.split("/") if s.strip()) for lbl in orig]
            deduped = list(dict.fromkeys(normalised))
            if deduped != orig:
                paper_labels[key] = deduped
                modified = True
            if not deduped:
                del paper_labels[key]
                modified = True

        label_colors: dict = data.get("label_colors", {})
        stripped_colors = {k.strip(): v for k, v in label_colors.items()}
        if set(stripped_colors.keys()) != set(label_colors.keys()):
            data["label_colors"] = stripped_colors
            modified = True

        return modified

    def list_labels(self) -> list[LabelInfo]:
        """List all labels with paper counts. Excludes reserved label 'starred'."""
        data = self._load_labels_data()
        if self._normalise_label_data(data):
            import logging
            import threading

            logging.warning("list_labels: normalised whitespace in label data, saving.")
            self._save_labels_data(data)
            # Labels changed — rebuild index asynchronously so stored
            # label names match the normalised versions used in queries.
            repo = self

            def _rebuild_worker():
                repo.db_index.rebuild(repo)

            t = threading.Thread(target=_rebuild_worker, daemon=True)
            t.start()

        label_names: list[str] = data.get("labels", [])
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        label_colors: dict[str, str] = data.get("label_colors", {})

        counts: dict[str, int] = {}
        for lbls in paper_labels.values():
            for lbl in lbls:
                if lbl != "starred":
                    counts[lbl] = counts.get(lbl, 0) + 1

        # Deduplicate labels to prevent duplicates in sidebar tree
        seen: set[str] = set()
        deduped: list[str] = []
        for name in label_names:
            if name != "starred" and name not in seen:
                seen.add(name)
                deduped.append(name)

        return [
            LabelInfo(
                name=name,
                count=counts.get(name, 0),
                color=label_colors.get(name),
            )
            for name in sorted(deduped)
        ]

    def update_label_color(self, name: str, color: str | None) -> bool:
        """Set or clear the persisted color for a label. Returns False if label doesn't exist."""
        data = self._load_labels_data()
        labels: list[str] = data.get("labels", [])
        if name not in labels:
            return False
        label_colors: dict[str, str] = data.get("label_colors", {})
        if color:
            label_colors[name] = color
        else:
            label_colors.pop(name, None)
        data["label_colors"] = label_colors
        self._save_labels_data(data)
        return True

    def create_label(self, name: str) -> bool:
        """Create a new label. Returns False if invalid, already exists, or reserved."""
        name = name.strip()
        if not name or name == "starred":
            return False
        data = self._load_labels_data()
        labels: list[str] = data.get("labels", [])
        name_lower = name.lower()
        for existing in labels:
            if existing.lower() == name_lower:
                return False
        labels.append(name)
        data["labels"] = sorted(labels, key=str.lower)
        self._save_labels_data(data)
        return True

    def rename_label(self, old_name: str, new_name: str) -> bool:
        """Rename a label. Returns False if old_name doesn't exist or new_name already exists."""
        data = self._load_labels_data()
        labels: list[str] = data.get("labels", [])
        new_lower = new_name.lower()
        name_conflict = any(lbl != old_name and lbl.lower() == new_lower for lbl in labels)
        if old_name not in labels or name_conflict:
            return False
        labels.remove(old_name)
        labels.append(new_name)
        data["labels"] = sorted(labels, key=str.lower)

        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        for key in paper_labels:
            if old_name in paper_labels[key]:
                paper_labels[key].remove(old_name)
                paper_labels[key].append(new_name)
        self._save_labels_data(data)
        return True

    def delete_label(self, name: str) -> bool:
        """Delete a label and remove it from all papers."""
        data = self._load_labels_data()
        labels: list[str] = data.get("labels", [])
        if name not in labels:
            return False
        labels.remove(name)
        data["labels"] = sorted(labels)

        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        for key in list(paper_labels):
            if name in paper_labels[key]:
                paper_labels[key].remove(name)
        self._save_labels_data(data)
        return True

    def get_paper_labels(self, key: str) -> list[str]:
        """Get the labels for a specific paper."""
        data = self._load_labels_data()
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        return paper_labels.get(key, [])

    def add_paper_label(self, key: str, label: str) -> bool:
        """Add a label to a paper. Returns False if label doesn't exist or already applied."""
        data = self._load_labels_data()
        labels: list[str] = data.get("labels", [])
        if label not in labels:
            return False
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        current = paper_labels.get(key, [])
        if label in current:
            return False
        current.append(label)
        paper_labels[key] = current
        self._save_labels_data(data)
        self.db_index.upsert(key, self)
        return True

    def remove_paper_label(self, key: str, label: str) -> bool:
        """Remove a label from a paper. Returns False if label not applied."""
        data = self._load_labels_data()
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        current = paper_labels.get(key, [])
        if label not in current:
            return False
        current.remove(label)
        if current:
            paper_labels[key] = current
        else:
            paper_labels.pop(key, None)
        self._save_labels_data(data)
        self.db_index.upsert(key, self)
        return True

    def search_by_label(self, label: str) -> list[PaperRecord]:
        """Get all papers that have a specific label."""
        data = self._load_labels_data()
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        matching_keys = [k for k, v in paper_labels.items() if label in v]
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

    # ── Trash ──────────────────────────────────────────────────────

    def trash_key_dir(self, key: str) -> Path:
        return self.trash_dir / key

    def list_trashed_keys(self) -> list[str]:
        if not self.trash_dir.exists():
            return []
        return sorted(item.name for item in self.trash_dir.iterdir() if item.is_dir())

    def trash_paper(self, key: str) -> str | None:
        """Move a paper from papers/ to trash/.

        If a paper with the same key already exists in trash, appends
        a letter suffix (``a``, ``b``, …, ``z``, ``aa``, ``ab``, …) to
        make the trashed key unique so that previous trashed copies are
        not overwritten.

        Returns the (possibly modified) trashed key on success,
        or None if the source paper does not exist.
        """
        src = self.key_dir(key)
        if not src.exists():
            return None

        # Resolve unique trash key via letter-suffix disambiguation
        trash_key = self._resolve_unique_key(key, self.trash_dir)

        dst = self.trash_dir / trash_key
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(src), str(dst))
        # Save deleted_at timestamp
        now = datetime.now(UTC).isoformat()
        trash_meta_path = self.trash_dir / trash_key / "meta.json"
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
        # Sync index: remove from active papers
        self.db_index.delete(key)
        return trash_key

    def _resolve_trash_key_by_bib_key(self, bib_key: str) -> str | None:
        """Search trash directories for one whose bib key matches.

        When a paper is trashed and the directory was renamed
        (e.g. ``abc-1`` because ``abc`` already existed in trash),
        the directory name differs from the bib key.  This helper
        scans all trash directories to find the right one.
        """
        for candidate in self.list_trashed_keys():
            rec = self.load_trashed(candidate)
            if rec is not None and rec.key == bib_key:
                return candidate
        return None

    def restore_paper(self, key: str) -> str | None:
        """Move a paper from trash/ back to papers/.

        If a paper with the same key already exists in the library,
        appends a letter suffix (``a``, ``b``, …, ``z``, ``aa``,
        ``ab``, …) to make the key unique.  The ``meta.bib`` inside
        the trashed directory is updated to reflect the new key.

        Returns the (possibly modified) key on success, or None on failure.
        """
        src = self.trash_dir / key
        if not src.exists():
            # The given key may be a bib key that differs from the
            # directory name (e.g. bib key "abc" in directory "abca").
            resolved = self._resolve_trash_key_by_bib_key(key)
            if resolved is None:
                return None
            key = resolved
            src = self.trash_dir / key

        # Resolve unique key via letter-suffix disambiguation
        target_key = self._resolve_unique_key(key, self.papers_dir)

        dst = self.key_dir(target_key)
        dst.parent.mkdir(parents=True, exist_ok=True)

        # Ensure the bib key inside meta.bib matches the new directory key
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
        # Sync index: add back to active papers
        self.db_index.upsert(target_key, self)
        return target_key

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

    def load_trashed(self, key: str) -> PaperRecord | None:
        """Load a trashed paper record."""
        meta = self.trash_dir / key / "meta.bib"
        if not meta.exists():
            return None
        raw = meta.read_text(encoding="utf-8")
        entries = parse_entries(raw)
        if not entries:
            return None
        entry = entries[0]
        # Load star and deleted_at from meta.json if it exists in trash
        star = None
        deleted_at = None
        trash_meta_file = self.trash_dir / key / "meta.json"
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
            directory=self.trash_dir / key,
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

    # ── File metadata (files.json) ────────────────────────────

    def _files_meta_file(self, key: str) -> Path:
        return self.key_dir(key) / "files.json"

    def _load_files_meta(self, key: str) -> dict[str, dict]:
        path = self._files_meta_file(key)
        if not path.exists():
            return {}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}

    def _save_files_meta(self, key: str, data: dict[str, dict]) -> None:
        path = self._files_meta_file(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
        try:
            path.chmod(0o666)
        except PermissionError:
            pass

    def save_file(
        self,
        key: str,
        filename: str,
        data: bytes,
        display_name: str | None = None,
        description: str | None = None,
    ) -> Path:
        """Save a file for a paper."""
        files_dir = self.files_dir(key)
        files_dir.mkdir(parents=True, exist_ok=True)
        target = files_dir / filename
        target.write_bytes(data)
        # Update metadata
        meta = self._load_files_meta(key)
        if filename not in meta:
            max_order = max((v.get("sort_order", 0) for v in meta.values()), default=-1)
            meta[filename] = {
                "display_name": display_name or filename,
                "sort_order": max_order + 1,
            }
        if display_name:
            meta[filename]["display_name"] = display_name
        if description is not None:
            meta[filename]["description"] = description
        self._save_files_meta(key, meta)
        self.db_index.sync_file_info(key, self)
        return target

    def update_file_meta(
        self,
        key: str,
        filename: str,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict | None:
        """Update file metadata (display_name, description).
        Returns the updated file info, or None if not found."""
        files_dir = self.files_dir(key)
        target = files_dir / filename
        if not target.exists():
            return None
        meta = self._load_files_meta(key)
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
        self._save_files_meta(key, meta)
        return {
            "name": filename,
            "display_name": meta[filename]["display_name"],
            "description": meta[filename].get("description", ""),
            "size": target.stat().st_size,
        }

    def delete_file(self, key: str, filename: str) -> bool:
        """Delete a file and its metadata."""
        files_dir = self.files_dir(key)
        target = files_dir / filename
        if not target.exists():
            return False
        target.unlink()
        meta = self._load_files_meta(key)
        meta.pop(filename, None)
        self._save_files_meta(key, meta)
        self.db_index.sync_file_info(key, self)
        return True

    def _sorted_files(self, key: str) -> list[dict]:
        """Return files sorted by sort_order, then by filename.

        Ensures legacy entries without sort_order get one assigned,
        persisting the updated meta back.
        """
        files_dir = self.files_dir(key)
        if not files_dir.exists():
            return []
        meta = self._load_files_meta(key)
        needs_save = False
        files: list[dict] = []
        for item in sorted(files_dir.iterdir()):
            if item.is_file() and item.name != "notes.md":
                info = meta.get(item.name, {})
                if "sort_order" not in info:
                    info["sort_order"] = 0
                    needs_save = True
                files.append(
                    {
                        "name": item.name,
                        "size": item.stat().st_size,
                        "display_name": info.get("display_name", item.name),
                        "sort_order": info["sort_order"],
                        "description": info.get("description", ""),
                    }
                )
        if needs_save:
            self._save_files_meta(key, meta)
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

    def reorder_files(self, key: str, ordered_names: list[str]) -> list[dict]:
        """Reorder files by the given list of filenames.

        Only filenames that actually exist on disk are included;
        unknown names are appended at the end.
        """
        meta = self._load_files_meta(key)
        files_dir = self.files_dir(key)
        existing_names = (
            {f.name for f in files_dir.iterdir() if f.is_file()} if files_dir.exists() else set()
        )

        # Build the ordered list: known names first, then any leftovers
        seen = set()
        ordered: list[str] = []
        for name in ordered_names:
            if name in existing_names and name not in seen:
                ordered.append(name)
                seen.add(name)
        for name in sorted(existing_names - seen):
            ordered.append(name)

        # Update sort_order
        for idx, name in enumerate(ordered):
            if name not in meta:
                meta[name] = {"display_name": name}
            meta[name]["sort_order"] = idx
        self._save_files_meta(key, meta)

        return self.list_files(key)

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
