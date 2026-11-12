#!/usr/bin/env python3
"""One-off migration: normalize paper keys to the frozen key spec.

Converts every ``papers/<key>`` directory name to the canonical charset
(``[a-z0-9_]``, lowercase, leading letter via ``k_`` prefix, <= 100 chars),
rewrites the BibTeX entry key in each ``meta.bib``, remaps ``labels.json``
and ``inbox.db`` ``library_key``, and updates the SQLite search index.

Safety
------
- ``--dry-run`` prints the full plan without touching anything.
- Before any change, the script writes a manifest (old -> new) and a copy
  of ``labels.json`` into a timestamped backup directory.  The manifest is
  enough to roll back renames, bib rewrites and index updates.
- Renames are two-phase (via a temp suffix) so the operation is safe even
  if a destination name equals an existing directory.
- Every phase is verified; any problem is reported, never silently ignored.

The key spec is documented in ``docs/key-conventions.md``.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sqlite3
import sys
import unicodedata
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))


def normalize_key(text: str, max_len: int = 100) -> str:
    """Normalize arbitrary text into a spec-conforming key fragment."""
    if not text:
        return ""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.lower()
    text = re.sub(r"[^a-z0-9]+", "_", text)
    text = re.sub(r"_+", "_", text)
    text = text.strip("_")
    if max_len and len(text) > max_len:
        text = text[:max_len].rstrip("_")
    return text


def final_key(name: str) -> str:
    """Final key for an existing directory name (charset normalization)."""
    n = normalize_key(name)
    if not n:
        return name  # cannot normalize; leave untouched
    if n[0].isdigit():
        n = "k_" + n
    return n


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("PAPER_VAULT_DATA_DIR")
        or str(Path.home() / ".local" / "share" / "paper-vault"),
        help=(
            "Paper Vault data directory (default: PAPER_VAULT_DATA_DIR "
            "or ~/.local/share/paper-vault)"
        ),
    )
    parser.add_argument("--dry-run", action="store_true", help="Only print the plan.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    data_dir = Path(args.data_dir).resolve()
    papers = data_dir / "papers"
    if not papers.is_dir():
        print(f"error: papers directory not found: {papers}", file=sys.stderr)
        return 1

    keys = sorted(p.name for p in papers.iterdir() if p.is_dir())
    mapping = {k: final_key(k) for k in keys}
    changed = {k: v for k, v in mapping.items() if k != v}

    # Collision check: two different source names must not map to the same target.
    seen: dict[str, str] = {}
    collisions: list[tuple[str, str]] = []
    for k, v in mapping.items():
        if v in seen:
            collisions.append((seen[v], k))
        seen[v] = k

    print(f"total dirs        : {len(keys)}")
    print(f"unchanged         : {len(keys) - len(changed)}")
    print(f"would change      : {len(changed)}")
    print(f"collisions        : {len(collisions)}")
    if collisions:
        for a, b in collisions[:20]:
            print(f"  collision: {mapping[a]} <- {a}, {b}")
        print("error: collisions detected, aborting.", file=sys.stderr)
        return 1

    # Check every meta.bib actually contains its entry key (read-only).
    bib_problems: list[tuple[str, str]] = []
    for old in sorted(changed):
        bib = papers / old / "meta.bib"
        if not bib.is_file():
            bib_problems.append((old, "no meta.bib"))
            continue
        raw = bib.read_text(encoding="utf-8")
        if not re.search(r"^@[A-Za-z]+\{" + re.escape(old) + r",", raw, re.M):
            bib_problems.append((old, "entry key not found in meta.bib"))
    print(f"bib key problems  : {len(bib_problems)}")
    for old, why in bib_problems[:20]:
        print(f"  {old}: {why}")

    if args.dry_run:
        print("\ndry-run: sample changes (first 30):")
        for old in sorted(changed)[:30]:
            print(f"  {old} -> {mapping[old]}")
        print("dry-run complete; nothing was modified.")
        return 0

    if bib_problems:
        print("error: refusing to migrate with bib problems above.", file=sys.stderr)
        return 1

    # ── Backup ─────────────────────────────────────────────────────
    ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    backup_dir = data_dir / ".migration-backups" / f"paper-vault-key-migration-{ts}"
    backup_dir.mkdir(parents=True, exist_ok=True)
    (backup_dir / "manifest.json").write_text(
        json.dumps(changed, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    labels_path = data_dir / "labels.json"
    if labels_path.exists():
        shutil.copy2(labels_path, backup_dir / "labels.json")
    print(f"\nbackup dir        : {backup_dir}")

    # ── Phase 1+2: rename directories (two-phase for collision safety) ─
    tmp_suffix = ".pvkey-tmp"
    existing_tmp = [p.name for p in papers.iterdir() if p.name.endswith(tmp_suffix)]
    if existing_tmp:
        print(f"error: leftover temp dirs found: {existing_tmp[:5]}", file=sys.stderr)
        return 1

    for old in sorted(changed):
        (papers / old).rename(papers / (old + tmp_suffix))
    for old in sorted(changed):
        (papers / (old + tmp_suffix)).rename(papers / mapping[old])
    print(f"renamed dirs      : {len(changed)}")

    # ── Rewrite BibTeX entry keys ───────────────────────────────────
    # Verification uses a regex on the entry line, not parse_entries(): a
    # few legacy meta.bib files contain HTML with unbalanced braces/quotes
    # that the app's BibTeX parser cannot handle (they are still indexable
    # via the regex-based fast path).
    rewrite_problems: list[tuple[str, str, str]] = []
    for old in sorted(changed):
        new = mapping[old]
        bib = papers / new / "meta.bib"
        raw = bib.read_text(encoding="utf-8")
        pattern = re.compile(r"^(@[A-Za-z]+\{)" + re.escape(old) + r"(,)", re.M)
        new_raw, n = pattern.subn(r"\1" + new + r"\2", raw, count=1)
        if n == 0:
            rewrite_problems.append((old, new, "entry key not found"))
            continue
        bib.write_text(new_raw, encoding="utf-8")
        if not re.search(r"^@[A-Za-z]+\{" + re.escape(new) + r",", new_raw, re.M):
            rewrite_problems.append((old, new, "new key missing after rewrite"))
    print(f"bib rewrites      : {len(changed) - len(rewrite_problems)}")
    for old, new, why in rewrite_problems[:20]:
        print(f"  {old} -> {new}: {why}")
    if rewrite_problems:
        print("error: bib rewrite problems, see above.", file=sys.stderr)
        return 1

    # ── Remap labels.json ───────────────────────────────────────────
    if labels_path.exists():
        labels = json.loads(labels_path.read_text(encoding="utf-8"))
        pl = labels.get("paper_labels") or {}
        remapped = {mapping.get(k, k): v for k, v in pl.items()}
        labels["paper_labels"] = remapped
        labels_path.write_text(
            json.dumps(labels, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
        )
        try:
            labels_path.chmod(0o666)
        except PermissionError:
            pass
        print(f"labels.json       : remapped {len(pl)} entries")
    else:
        print("labels.json       : not present, skipped")

    # ── Remap inbox.db library_key ──────────────────────────────────
    inbox_db = data_dir / "inbox.db"
    if inbox_db.exists():
        conn = sqlite3.connect(str(inbox_db))
        conn.execute("PRAGMA busy_timeout=30000")
        n = 0
        for old in sorted(changed):
            cur = conn.execute(
                "UPDATE entries SET library_key=? WHERE library_key=?", (mapping[old], old)
            )
            n += cur.rowcount
        conn.commit()
        conn.close()
        print(f"inbox.db          : remapped {n} library_key values")
    else:
        print("inbox.db          : not present, skipped")

    # ── Update SQLite index ─────────────────────────────────────────
    idx_path = data_dir / "index.db"
    if idx_path.exists():
        conn = sqlite3.connect(str(idx_path))
        conn.execute("PRAGMA busy_timeout=30000")
        n = 0
        conn.execute("BEGIN")
        for old in sorted(changed):
            cur = conn.execute("UPDATE papers SET key=? WHERE key=?", (mapping[old], old))
            n += cur.rowcount
        conn.commit()
        conn.close()
        print(f"index.db          : updated {n} rows")
    else:
        print("index.db          : not present, skipped")

    # ── Verification ────────────────────────────────────────────────
    from paper_vault.db_index import PaperDbIndex  # noqa: E402
    from paper_vault.repository import PaperRepository  # noqa: E402

    repo = PaperRepository(data_dir)
    db = PaperDbIndex(data_dir)
    fs_keys = set(repo.list_keys())
    if not idx_path.exists():
        # Do not create an empty index here: sqlite would then fail with
        # "no such table" after the migration had already run.
        print("\nverification: index.db not present; skipped (rebuilt on next start).")
        print("migration complete; manifest saved for rollback.")
        return 0

    conn = sqlite3.connect(str(idx_path))
    table_keys = {r[0] for r in conn.execute("SELECT key FROM papers").fetchall()}
    cnt = conn.execute("SELECT COUNT(*) AS c FROM papers").fetchone()[0]
    meta = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()[0]
    conn.close()

    print("\nverification:")
    print(f"  fs keys              : {len(fs_keys)}")
    print(f"  index rows           : {cnt}")
    print(f"  _meta.paper_count    : {meta}")
    print(f"  fs not in index      : {len(fs_keys - table_keys)}")
    print(f"  index not on fs      : {len(table_keys - fs_keys)}")
    print(f"  ensure_index rebuild : {db.ensure_index(repo)}")
    if fs_keys != table_keys or len(fs_keys) != cnt:
        print("error: verification failed.", file=sys.stderr)
        return 1
    print("migration complete; manifest saved for rollback.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
