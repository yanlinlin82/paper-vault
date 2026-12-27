"""Label management for Paper Vault.

Labels are persisted in a ``labels.json`` file at the root of the
data directory.  This module handles label CRUD, paper-label
associations, and colour persistence.

Usage::

    from paper_vault.label_manager import LabelManager

    mgr = LabelManager(root=Path("data"), db_index=repo.db_index)
    mgr.create_label("deep-learning")
    mgr.add_paper_label("smith2024", "deep-learning")
    labels = mgr.list_labels()
"""

from __future__ import annotations

import json
import logging
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX platforms
    fcntl = None  # type: ignore[assignment]

from .file_io import write_json
from .label_policy import LabelPolicy, load_policy, validate_label_path
from .models import LabelInfo

logger = logging.getLogger(__name__)


class LabelsDataError(RuntimeError):
    """Raised when ``labels.json`` exists but cannot be read or parsed.

    Returning an empty store in that case would let the next mutating call
    overwrite the real file with an empty one, destroying every label and
    paper-label association.  Callers must fix or restore the file instead.
    """


class LabelManager:
    """Manage label definitions and paper-label associations.

    Owns the I/O for ``labels.json``.  Exposes all label CRUD +
    paper-label mapping operations that were previously on
    ``PaperRepository``.

    Accepts a ``PaperRepository`` reference so that label mutations
    can sync the DB index via ``repo.db_index.upsert()``.
    """

    def __init__(self, repo, policy: LabelPolicy | None = None) -> None:
        self._repo = repo
        self._write_lock = threading.Lock()
        # ``None`` means "read <data>/label_policy.json on demand", so a policy
        # edit takes effect without restarting the backend.  Tests pin an
        # explicit policy instead of writing a file.
        self._explicit_policy = policy

    @contextmanager
    def _file_lock(self) -> Iterator[None]:
        """Serialize ``labels.json`` read-modify-write across processes.

        The in-process ``_write_lock`` covers threads; this advisory
        ``flock`` covers a second process (a CLI script or another backend)
        sharing the same data directory. Readers still rely on atomic writes.
        """
        if fcntl is None:  # pragma: no cover - non-POSIX
            yield
            return
        lock_path = self._repo.root / "labels.json.lock"
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with lock_path.open("a+") as handle:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)

    # ── File I/O ──────────────────────────────────────────────────

    def _labels_file(self) -> Path:
        return self._repo.root / "labels.json"

    def load_labels_data(self) -> dict:
        """Load the raw labels data from disk.

        Returns a dict with keys ``labels`` (list of label names),
        ``paper_labels`` (dict of key → list[str]), and optionally
        ``label_colors`` (dict of name → color string) and
        ``label_text_colors`` (dict of name → palette name, see
        :meth:`update_label_text_color`).
        """
        path = self._labels_file()
        if not path.exists():
            return {"labels": [], "paper_labels": {}}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            logger.error("labels.json is corrupt; refusing to overwrite it: %s", exc)
            raise LabelsDataError(
                "labels.json is corrupt; fix or restore the file before retrying"
            ) from exc
        except OSError as exc:
            logger.error("Could not read labels.json: %s", exc)
            raise LabelsDataError(f"Could not read labels.json: {exc}") from exc
        if not isinstance(data, dict):
            raise LabelsDataError("labels.json must contain a JSON object")
        return data

    def _save_labels_data(self, data: dict) -> None:
        """Persist labels data to disk atomically."""
        path = self._labels_file()
        if not write_json(path, data):
            raise OSError(f"Failed to write {path}")

    # ── Data normalisation ───────────────────────────────────────

    def normalise_labels(self, data: dict) -> bool:
        """Strip whitespace from all label names and deduplicate.

        Returns True if *data* was modified (caller should persist).
        """
        modified = False
        labels: list[str] = data.get("labels", [])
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

        text_colors: dict = data.get("label_text_colors", {})
        stripped_text_colors = {k.strip(): v for k, v in text_colors.items()}
        if set(stripped_text_colors.keys()) != set(text_colors.keys()):
            data["label_text_colors"] = stripped_text_colors
            modified = True

        return modified

    # ── CRUD ──────────────────────────────────────────────────────

    def policy(self) -> LabelPolicy:
        """Return the effective label policy (file-backed unless injected)."""
        if self._explicit_policy is not None:
            return self._explicit_policy
        return load_policy(self._repo.root)

    def check_label_name(self, name: str, *, skip_depth_check: bool = False) -> list[str]:
        """Return policy violations for *name*; an empty list means allowed.

        Callers that need to explain a rejection (the REST layer) use this
        directly; :meth:`create_label` and :meth:`rename_label` re-run it so a
        script bypassing the API cannot slip a rejected name into the store.
        """
        return validate_label_path(
            name.strip(), self.policy(), skip_depth_check=skip_depth_check
        )

    def _has_existing_branch(self, path: str) -> bool:
        """True when *path* is an existing label or an implicit group header.

        The parent of a label is often not itself a label (``a/b/c`` can exist
        without ``a/b``), so a plain set lookup is not enough.
        """
        if not path:
            return False
        prefix = path + "/"
        return any(
            name == path or name.startswith(prefix)
            for name in self.existing_label_names()
        )

    def _depth_is_legacy(self, name: str) -> bool:
        """True when *name* only inherits the depth of an existing branch."""
        parent = name.rsplit("/", 1)[0] if "/" in name else ""
        return self._has_existing_branch(parent)
        return validate_label_path(name.strip(), self.policy())

    def existing_label_names(self) -> set[str]:
        """Return every label name in the store as a set."""
        data = self.load_labels_data()
        return {name for name in data.get("labels", []) if name != "starred"}

    def list_labels(self, repo=None) -> list[LabelInfo]:
        """List all labels with paper counts.

        Excludes the reserved label ``starred``.  Legacy whitespace is
        normalised in memory only; listing a label must not rewrite
        ``labels.json`` or start an index rebuild.
        """
        with self._write_lock:
            data = self.load_labels_data()
            self.normalise_labels(data)

        label_names: list[str] = data.get("labels", [])
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        label_colors: dict[str, str] = data.get("label_colors", {})
        label_text_colors: dict[str, str] = data.get("label_text_colors", {})

        # A trashed paper keeps its associations (so restore can bring them
        # back) but must not contribute to the sidebar counts.
        trashed: set[str] = set()
        if repo is not None:
            try:
                trashed = repo.trashed_library_keys()
            except (OSError, ValueError):
                trashed = set()

        counts: dict[str, int] = {}
        for key, lbls in paper_labels.items():
            if key in trashed:
                continue
            for lbl in lbls:
                if lbl != "starred":
                    counts[lbl] = counts.get(lbl, 0) + 1

        seen: set[str] = set()
        deduped: list[str] = []
        for name in label_names:
            if name != "starred" and name not in seen:
                seen.add(name)
                deduped.append(name)

        # Build label -> set of paper keys for efficient sub-label counting
        label_to_papers: dict[str, set[str]] = {}
        for key, lbls in paper_labels.items():
            if key in trashed:
                continue
            for lbl in lbls:
                if lbl != "starred":
                    label_to_papers.setdefault(lbl, set()).add(key)

        # Compute count_with_sub: unique papers matching label or any sub-label
        count_with_sub: dict[str, int] = {}
        for name in deduped:
            direct = label_to_papers.get(name, set())
            prefix = name + "/"
            sub_papers: set[str] = set()
            for lbl, pkeys in label_to_papers.items():
                if lbl.startswith(prefix):
                    sub_papers.update(pkeys)
            count_with_sub[name] = len(direct | sub_papers)

        return [
            LabelInfo(
                name=name,
                count=counts.get(name, 0),
                color=label_colors.get(name),
                count_with_sub=count_with_sub.get(name, 0),
                text_color=label_text_colors.get(name),
            )
            for name in sorted(deduped)
        ]

    def update_label_color(self, name: str, color: str | None) -> bool:
        """Set or clear the persisted colour for a label.

        Returns False if the label doesn't exist.
        """
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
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

    def update_label_text_color(self, name: str, color: str | None) -> bool:
        """Set or clear the row-text colour of a label.

        A label with a row-text colour makes the paper-list rows of the papers
        carrying it take that colour.  ``color`` is a palette name
        (``labelColors.ts``) or ``None`` to go back to plain rows.  Separate
        from :meth:`update_label_color`, which colours the badge/dot.

        Returns False if the label doesn't exist.
        """
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
            labels: list[str] = data.get("labels", [])
            if name not in labels:
                return False
            text_colors: dict[str, str] = data.get("label_text_colors", {})
            if color:
                text_colors[name] = color
            else:
                text_colors.pop(name, None)
            if text_colors:
                data["label_text_colors"] = text_colors
            else:
                data.pop("label_text_colors", None)
            self._save_labels_data(data)
        return True

    def create_label(self, name: str) -> bool:
        """Create a new label.

        Returns False if the name is empty, already exists, is the reserved
        name ``starred``, or violates the label policy (see
        ``label_policy.py``).  The reason is logged; REST callers use
        :meth:`check_label_name` to report it to the user.
        """
        name = name.strip()
        if not name or name == "starred":
            return False
        errors = self.check_label_name(name, skip_depth_check=self._depth_is_legacy(name))
        if errors:
            logger.warning("create_label rejected %r: %s", name, "; ".join(errors))
            return False
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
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
        """Rename a label and all its sub-labels.

        Example: renaming "xxx" to "yyy" also renames "xxx/aaa" to
        "yyy/aaa" and "xxx/bbb/ccc" to "yyy/bbb/ccc".

        If *old_name* itself doesn't exist as a label (e.g. it is an
        implicit group header derived from its children), sub-labels
        that start with "old_name/" are still renamed to "new_name/".

        Returns False if there are no labels to rename, the new name violates
        the label policy, or any target name conflicts with an existing label.

        A rename that keeps the path at its current depth is accepted even when
        the tree is deeper than the policy limit: legacy branches (imported
        Zotero collections can be ten levels deep) must stay editable while
        they are being reorganised.  Only *deepening* past the limit is refused.
        """
        new_name = new_name.strip()
        new_depth = len(new_name.split("/"))
        old_depth = len(old_name.strip().split("/"))
        errors = self.check_label_name(
            new_name,
            skip_depth_check=new_depth <= old_depth or self._depth_is_legacy(new_name),
        )
        if errors:
            logger.warning("rename_label rejected target %r: %s", new_name, "; ".join(errors))
            return False
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
            labels: list[str] = data.get("labels", [])

            prefix = old_name + "/"
            to_rename: list[tuple[str, str]] = []
            for lbl in labels:
                if lbl == old_name:
                    to_rename.append((lbl, new_name))
                elif lbl.startswith(prefix):
                    suffix = lbl[len(prefix) :]
                    to_rename.append((lbl, f"{new_name}/{suffix}"))

            if not to_rename:
                return False

            # Check target name conflicts: none of the new names should
            # collide with an existing label that is NOT being renamed.
            new_names = {n for _, n in to_rename}
            existing = set(labels) - {o for o, _ in to_rename}
            if new_names & existing:
                return False

            # Build new labels list
            renamed = {o: n for o, n in to_rename}
            new_labels = [renamed.get(lab, lab) for lab in labels]
            data["labels"] = sorted(new_labels, key=str.lower)

            # Update paper-label associations
            paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
            affected_keys: list[str] = []
            for key in list(paper_labels):
                original = paper_labels[key]
                updated = [renamed.get(lab, lab) for lab in original]
                if updated != original:
                    affected_keys.append(key)
                    paper_labels[key] = updated

            # Update color mapping
            label_colors: dict[str, str] = data.get("label_colors", {})
            for old_lbl, new_lbl in to_rename:
                if old_lbl in label_colors:
                    label_colors[new_lbl] = label_colors.pop(old_lbl)

            label_text_colors: dict[str, str] = data.get("label_text_colors", {})
            for old_lbl, new_lbl in to_rename:
                if old_lbl in label_text_colors:
                    label_text_colors[new_lbl] = label_text_colors.pop(old_lbl)

            self._save_labels_data(data)

        # Sync DB index for all affected papers (outside lock to avoid deadlock)
        for key in affected_keys:
            try:
                self._repo.db_index.upsert(
                    key, self._repo, labels=paper_labels.get(key, [])
                )
            except Exception:
                logging.warning("rename_label: failed to update index for %s", key)

        return True

    def delete_label(self, name: str) -> bool:
        """Delete a label and all its sub-labels, removing them from all papers.

        Returns False if the label doesn't exist.
        Also updates the DB index for all affected papers.
        """
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
            labels: list[str] = data.get("labels", [])
            if name not in labels:
                return False

            # Collect this label and all sub-labels
            prefix = name + "/"
            to_delete = {name} | {lab for lab in labels if lab.startswith(prefix)}

            remaining = [lab for lab in labels if lab not in to_delete]
            data["labels"] = sorted(remaining)

            # Remove the deleted labels from all paper associations
            paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
            affected_keys: list[str] = []
            for key in list(paper_labels):
                original = paper_labels[key]
                filtered = [lab for lab in original if lab not in to_delete]
                if len(filtered) != len(original):
                    affected_keys.append(key)
                if filtered:
                    paper_labels[key] = filtered
                else:
                    del paper_labels[key]

            # Also clean up stored colors for deleted labels
            label_colors: dict[str, str] = data.get("label_colors", {})
            for lbl in to_delete:
                label_colors.pop(lbl, None)

            label_text_colors: dict[str, str] = data.get("label_text_colors", {})
            for lbl in to_delete:
                label_text_colors.pop(lbl, None)
            if not label_text_colors:
                data.pop("label_text_colors", None)

            self._save_labels_data(data)

        # Sync DB index for all affected papers (outside lock to avoid deadlock)
        for key in affected_keys:
            try:
                self._repo.db_index.upsert(
                    key, self._repo, labels=paper_labels.get(key, [])
                )
            except Exception:
                logging.warning("delete_label: failed to update index for %s", key)

        return True

    def apply_batch(self, operations) -> dict[str, str]:
        """Apply a batch of label add/remove operations atomically.

        ``operations`` is an iterable of objects exposing ``key``,
        ``label`` and ``action`` (``"add"`` or ``"remove"``).  The whole
        read-modify-write of ``labels.json`` happens under
        ``self._write_lock`` and is persisted once, so concurrent batch
        requests cannot lose each other's writes.

        Returns a mapping of ``"{key}/{label}"`` to a per-operation
        result string (``"ok"`` or an ``"error: ..."`` message).
        """
        results: dict[str, str] = {}
        affected_keys: set[str] = set()

        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
            labels_list: list[str] = data.get("labels", [])
            paper_labels: dict[str, list[str]] = data.get("paper_labels", {})

            for op in operations:
                key = op.key
                label = op.label
                current = paper_labels.get(key, [])

                if op.action == "add":
                    if not self._repo.exists(key):
                        results[f"{key}/{label}"] = "error: paper not found"
                        continue
                    if label not in labels_list:
                        results[f"{key}/{label}"] = "error: label not found"
                        continue
                    if label not in current:
                        new_list = list(current)
                        new_list.append(label)
                        paper_labels[key] = new_list
                        affected_keys.add(key)
                    results[f"{key}/{label}"] = "ok"
                elif op.action == "remove":
                    if label in current:
                        new_list = [x for x in current if x != label]
                        if new_list:
                            paper_labels[key] = new_list
                        else:
                            paper_labels.pop(key, None)
                        affected_keys.add(key)
                    results[f"{key}/{label}"] = "ok"
                else:
                    results[f"{key}/{label}"] = f"error: unknown action '{op.action}'"

            data["paper_labels"] = paper_labels
            self._save_labels_data(data)

        # Sync DB index for all affected papers (outside lock to avoid deadlock)
        for key in affected_keys:
            try:
                self._repo.db_index.upsert(
                    key, self._repo, labels=paper_labels.get(key, [])
                )
            except Exception:
                logging.warning("apply_batch: failed to update index for %s", key)

        return results

    # ── Paper-label association ───────────────────────────────────

    def get_paper_labels(self, key: str) -> list[str]:
        """Get the labels for a specific paper."""
        data = self.load_labels_data()
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
        return paper_labels.get(key, [])

    def paper_labels_map(self) -> dict[str, list[str]]:
        """Return the whole key -> labels mapping in one file read.

        Bulk callers (``iter_records``, label rename/delete) use this to avoid
        re-parsing ``labels.json`` once per paper.
        """
        data = self.load_labels_data()
        return data.get("paper_labels", {})

    def remove_paper_key(self, key: str) -> bool:
        """Drop every label association for *key*.

        Trashing keeps the associations (restore brings them back); this is
        for a paper that is leaving the library for good.
        """
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
            paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
            if key not in paper_labels:
                return False
            del paper_labels[key]
            data["paper_labels"] = paper_labels
            self._save_labels_data(data)
        return True

    def remap_paper_key(self, old_key: str, new_key: str) -> None:
        """Re-map a paper-label association from *old_key* to *new_key*.

        Used when a paper is re-keyed so ``labels.json`` stays consistent
        with the filesystem.  No-op when the old key has no association.
        """
        if old_key == new_key:
            return
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
            paper_labels: dict[str, list[str]] = data.get("paper_labels", {})
            if old_key in paper_labels:
                paper_labels[new_key] = paper_labels.pop(old_key)
                data["paper_labels"] = paper_labels
                self._save_labels_data(data)

    def add_paper_label(self, key: str, label: str) -> bool:
        """Add a label to a paper.

        Returns False if the label doesn't exist or is already applied.
        Syncs the DB index after modification.
        """
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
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
        self._repo.db_index.upsert(
            key, self._repo, labels=paper_labels.get(key, [])
        )
        return True

    def remove_paper_label(self, key: str, label: str) -> bool:
        """Remove a label from a paper.

        Returns False if the label is not applied to the paper.
        Syncs the DB index after modification.
        """
        with self._write_lock, self._file_lock():
            data = self.load_labels_data()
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
        self._repo.db_index.upsert(
            key, self._repo, labels=paper_labels.get(key, [])
        )
        return True

    def search_matching_keys(self, label: str) -> set[str]:
        """Return the set of paper keys that have a specific label."""
        return self.matching_keys(label)

    def matching_keys(self, spec: str, include_sub: bool = False) -> set[str]:
        """Return the paper keys kept by a label filter spec.

        ``spec`` may hold several comma-separated labels, combined with AND.
        ``include_sub`` also matches sub-labels (``ai`` covers ``ai/nlp``).
        Names are compared in their normalised form (path segments trimmed),
        which is what the sidebar displays and what the search index stores.

        This reads ``labels.json``, the source of truth for associations.  The
        index's ``labels`` column is only a cache and can lag behind external
        edits, so filtering must not be answered from it.
        """
        targets = [
            _normalise_label_name(target)
            for target in spec.split(",")
            if target.strip()
        ]
        if not targets:
            return set()

        data = self.load_labels_data()
        paper_labels: dict[str, list[str]] = data.get("paper_labels", {})

        matched: set[str] | None = None
        for target in targets:
            kept = {
                key
                for key, labels in paper_labels.items()
                if any(_label_matches(label, target, include_sub) for label in labels)
            }
            matched = kept if matched is None else matched & kept
        return matched or set()


def _normalise_label_name(name: str) -> str:
    """Trim every path segment of a label name (``"a / b"`` → ``"a/b"``)."""
    return "/".join(part.strip() for part in name.split("/") if part.strip())


def _label_matches(label: str, target: str, include_sub: bool) -> bool:
    """Return True when *label* is *target* itself or one of its descendants."""
    label = _normalise_label_name(label)
    if label == target:
        return True
    return include_sub and label.startswith(target + "/")
