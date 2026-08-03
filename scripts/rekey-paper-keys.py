#!/usr/bin/env python3
"""One-off migration: re-key ID-style paper directories.

Former import-ID keys (digit-led IDs renamed to ``k_...``, or 8-char
Zotero item keys like ``qp7c6i27``) are reconstructed as readable keys
per the frozen convention (``surname_year_titlewords``,
``docs/key-conventions.md``) using each paper's own meta.bib metadata.
The original key is preserved in a ``note`` field inside meta.bib for
worst-case recovery.  The script then renames the directories, rewrites
the BibTeX entry keys, and remaps labels.json / inbox.db / index.db.

Safety
------
- ``--dry-run`` prints the full plan without touching anything.
- A manifest (old -> new) and a copy of ``labels.json`` are written to a
  timestamped backup dir before any change; the manifest is enough to
  roll back renames, bib rewrites and index updates.
- Renames are two-phase (temp suffix) so destination collisions are safe.
- Every phase is verified; problems are reported, never silently ignored.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sqlite3
import sys
from datetime import UTC, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
from paper_vault.bibtex import parse_entries  # noqa: E402
from paper_vault.repository import build_key  # noqa: E402

_FIELD_RE = re.compile(r"^\s*(\w+)\s*=\s*\{?([^}]*)\}?\s*,", re.MULTILINE)


def extract_fields(raw: str) -> dict[str, str]:
    """Extract bib fields; fall back to regex for unparseable legacy files."""
    try:
        entries = parse_entries(raw)
        if entries:
            return entries[0].fields
    except Exception:
        pass
    fields: dict[str, str] = {}
    for m in _FIELD_RE.finditer(raw):
        fields[m.group(1).lower()] = m.group(2).strip()
    return fields


# ID keys: 8-character alphanumeric strings (Zotero item keys) plus any
# remaining legacy ``k_``-prefixed keys (e.g. ``k_2002_...`` from papers
# whose author field is an initial-swap like ``K, Nakai``).
_ID_KEY_RE = re.compile(r"[a-z0-9]{8}")


def is_id_key(k: str) -> bool:
    return bool(_ID_KEY_RE.fullmatch(k)) or k.startswith("k_")


def _given_family_surname(name: str) -> str:
    """Family name from a 'Given ... Family' segment.

    The last token is normally the family; a single-letter last token is
    an initial, so the preceding token(s) are the family (e.g. ``Tanaka K``
    -> ``Tanaka``).
    """
    tokens = name.split()
    if not tokens:
        return ""
    if len(tokens) >= 2 and len(tokens[-1]) == 1:
        return " ".join(tokens[:-1])
    return tokens[-1]


def surname_of(author: str) -> str:
    """First author's family name.

    Handles ``Family, Given and ...`` (BibTeX standard), single-author
    ``Family, Given``, and legacy comma-separated lists without ``and``
    (e.g. ``K Thorlund, J Haggstrom, ...`` where each segment is
    ``Given Family``).  A single-letter "family" (e.g. ``K, Nakai``) is
    almost always an initial-swap artifact, so the given name is used
    instead.  (Multi-word families in ``Family, Given`` like ``van der
    Waals`` are only disambiguated from comma-lists when no space is
    present in the first segment.)
    """
    author = (author or "").strip()
    if not author:
        return ""
    first = re.split(r"\s+and\s+", author)[0].strip() if " and " in author else author
    if "," not in first:
        return _given_family_surname(first)
    seg = first.split(",")[0].strip()
    if " " in seg:
        # Comma-separated list segment ("Given Family, ...") rather than
        # "Family, Given" with a multi-word family; the observed legacy
        # files use this form (e.g. "K Cibulskis, MS Lawrence, ...").
        return _given_family_surname(seg)
    # "Family, Given" with a one-word family.
    if len(seg) == 1:
        given = first.split(",", 1)[1].strip()
        return given or seg
    return seg


def year_of(fields: dict[str, str]) -> str:
    y = (fields.get("year") or "").strip()
    m = re.match(r"(\d{4})", y)
    if m:
        return m.group(1)
    d = (fields.get("date") or "").strip()
    m = re.match(r"(\d{4})", d)
    return m.group(1) if m else ""


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("PAPER_VAULT_DATA_DIR")
        or str(Path.home() / ".local" / "share" / "paper-vault"),
        help="Paper Vault data directory",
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

    all_keys = sorted(p.name for p in papers.iterdir() if p.is_dir())
    id_keys = [k for k in all_keys if is_id_key(k)]
    print(f"total dirs        : {len(all_keys)}")
    print(f"ID-style keys     : {len(id_keys)}")
    if not id_keys:
        print("nothing to re-key.")
        return 0

    # Build old -> new mapping with deterministic collision resolution.
    taken = set(all_keys)
    mapping: dict[str, str] = {}
    suffix_count = 0
    missing_meta: list[str] = []
    for k in sorted(id_keys):
        bib = papers / k / "meta.bib"
        if not bib.is_file():
            missing_meta.append(k)
            continue
        fields = extract_fields(bib.read_text(encoding="utf-8"))
        base = build_key(
            surname_of(fields.get("author", "")),
            year_of(fields),
            fields.get("title", ""),
        )
        if base == k:
            continue  # already a constructed key; leave untouched
        cand = base
        n = 1
        while cand in taken:
            cand = f"{base}_{n}"
            n += 1
            suffix_count += 1
        mapping[k] = cand
        taken.add(cand)

    print(f"missing meta.bib  : {len(missing_meta)}")
    print(f"needs _N suffix   : {suffix_count}")
    conform = all(re.fullmatch(r"[a-z0-9_]+", v) and not v[0].isdigit() for v in mapping.values())
    print(f"final keys conform: {conform}")

    if args.dry_run:
        print("\ndry-run: sample re-keys (first 30):")
        for old in sorted(mapping)[:30]:
            print(f"  {old} -> {mapping[old]}")
        print("dry-run complete; nothing was modified.")
        return 0

    # ── Backup ─────────────────────────────────────────────────────
    ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    backup_dir = Path("/tmp") / f"paper-vault-rekey-{ts}"
    backup_dir.mkdir(parents=True, exist_ok=True)
    (backup_dir / "manifest.json").write_text(
        json.dumps(mapping, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    labels_path = data_dir / "labels.json"
    if labels_path.exists():
        shutil.copy2(labels_path, backup_dir / "labels.json")
    print(f"\nbackup dir        : {backup_dir}")

    # ── Phase 1+2: rename directories ──────────────────────────────
    tmp_suffix = ".pvkey-tmp"
    if any(p.name.endswith(tmp_suffix) for p in papers.iterdir()):
        print("error: leftover temp dirs found.", file=sys.stderr)
        return 1
    for old in sorted(mapping):
        (papers / old).rename(papers / (old + tmp_suffix))
    for old in sorted(mapping):
        (papers / (old + tmp_suffix)).rename(papers / mapping[old])
    print(f"renamed dirs      : {len(mapping)}")

    # ── Rewrite BibTeX entry keys ──────────────────────────────────
    rewrite_problems: list[tuple[str, str, str]] = []
    for old in sorted(mapping):
        new = mapping[old]
        bib = papers / new / "meta.bib"
        raw = bib.read_text(encoding="utf-8")
        pattern = re.compile(r"^(@[A-Za-z]+\{)" + re.escape(old) + r"(,)", re.M)
        new_raw, n = pattern.subn(r"\1" + new + r"\2", raw, count=1)
        if n == 0:
            rewrite_problems.append((old, new, "entry key not found"))
            continue
        # Preserve the original key for worst-case recovery (BibTeX allows
        # arbitrary fields; the app renders it as a regular metadata field).
        note = f"  note = {{Original key: {old}}},"
        new_raw = re.sub(
            r"^(@[A-Za-z]+\{" + re.escape(new) + r",)\n",
            r"\1\n" + note + "\n",
            new_raw,
            count=1,
            flags=re.M,
        )
        if f"Original key: {old}" not in new_raw:
            rewrite_problems.append((old, new, "note field not inserted"))
            continue
        bib.write_text(new_raw, encoding="utf-8")
        if not re.search(r"^@[A-Za-z]+\{" + re.escape(new) + r",", new_raw, re.M):
            rewrite_problems.append((old, new, "new key missing after rewrite"))
    print(f"bib rewrites      : {len(mapping) - len(rewrite_problems)}")
    for old, new, why in rewrite_problems[:20]:
        print(f"  {old} -> {new}: {why}")
    if rewrite_problems:
        print("error: bib rewrite problems, see above.", file=sys.stderr)
        return 1

    # ── Remap labels.json ──────────────────────────────────────────
    if labels_path.exists():
        labels = json.loads(labels_path.read_text(encoding="utf-8"))
        pl = labels.get("paper_labels") or {}
        labels["paper_labels"] = {mapping.get(k, k): v for k, v in pl.items()}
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

    # ── Remap inbox.db library_key ─────────────────────────────────
    inbox_db = data_dir / "inbox.db"
    if inbox_db.exists():
        conn = sqlite3.connect(str(inbox_db))
        conn.execute("PRAGMA busy_timeout=30000")
        lk = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT library_key FROM entries WHERE library_key != ''"
            ).fetchall()
        ]
        conn.execute("BEGIN")
        n = 0
        for old in lk:
            new = mapping.get(old)
            if new and new != old:
                cur = conn.execute(
                    "UPDATE entries SET library_key=? WHERE library_key=?", (new, old)
                )
                n += cur.rowcount
        conn.commit()
        conn.close()
        print(f"inbox.db          : remapped {n} library_key values")
    else:
        print("inbox.db          : not present, skipped")

    # ── Update SQLite index ────────────────────────────────────────
    idx_path = data_dir / "index.db"
    if idx_path.exists():
        conn = sqlite3.connect(str(idx_path))
        conn.execute("PRAGMA busy_timeout=30000")
        conn.execute("BEGIN")
        n = 0
        for old, new in mapping.items():
            cur = conn.execute("UPDATE papers SET key=? WHERE key=?", (new, old))
            n += cur.rowcount
        conn.commit()
        conn.close()
        print(f"index.db          : updated {n} rows")
    else:
        print("index.db          : not present, skipped")

    # ── Verification ───────────────────────────────────────────────
    from paper_vault.db_index import PaperDbIndex  # noqa: E402
    from paper_vault.repository import PaperRepository  # noqa: E402

    repo = PaperRepository(data_dir)
    db = PaperDbIndex(data_dir)
    fs_keys = set(repo.list_keys())
    conn = sqlite3.connect(str(idx_path))
    table = {r[0] for r in conn.execute("SELECT key FROM papers").fetchall()}
    cnt = conn.execute("SELECT COUNT(*) FROM papers").fetchone()[0]
    meta = conn.execute("SELECT paper_count FROM _meta LIMIT 1").fetchone()[0]
    conn.close()

    print("\nverification:")
    print(f"  fs keys              : {len(fs_keys)}")
    print(f"  index rows           : {cnt}")
    print(f"  _meta.paper_count    : {meta}")
    print(f"  fs not in index      : {len(fs_keys - table)}")
    print(f"  index not on fs      : {len(table - fs_keys)}")
    print(f"  ensure_index rebuild : {db.ensure_index(repo)}")
    if fs_keys != table or len(fs_keys) != cnt:
        print("error: verification failed.", file=sys.stderr)
        return 1
    print("re-key complete; manifest saved for rollback.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
