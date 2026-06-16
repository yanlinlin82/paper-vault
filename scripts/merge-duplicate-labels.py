#!/usr/bin/env python3
"""
Manual fix script: deduplicate label names in labels.json.

Finds and handles two types of duplicates:

1. Exact duplicates (same full-path string appears multiple times in
   the "labels" array) — simply removes the extras.

2. Case-insensitive duplicates (e.g. "Deep Learning" / "deep learning")
   — merges their paper references into one canonical name.

Usage:
    python scripts/merge-duplicate-labels.py [--data-dir DIR] [--dry-run]

Defaults to ~/.local/share/paper-vault/labels.json (matching the Electron
app). Pass --dry-run to preview without modifying anything.
"""

import argparse
import json
import os
import sys
from collections import defaultdict

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(SCRIPT_DIR)

# Match Electron / API default (api.py): honour PAPER_VAULT_DATA_DIR env, else ~/.local/share/paper-vault.
_XDG_DEFAULT = os.path.join(os.path.expanduser("~"), ".local", "share", "paper-vault")
DEFAULT_DATA_DIR = os.getenv("PAPER_VAULT_DATA_DIR", _XDG_DEFAULT)


def load_labels(data_dir: str) -> dict:
    path = os.path.join(data_dir, "labels.json")
    if not os.path.exists(path):
        print(f"ERROR: {path} not found.")
        sys.exit(1)
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def save_labels(data_dir: str, data: dict) -> None:
    path = os.path.join(data_dir, "labels.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print(f"Written: {path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Deduplicate label names in labels.json.")
    parser.add_argument(
        "--data-dir",
        default=DEFAULT_DATA_DIR,
        help=f"Path to data directory (default: {DEFAULT_DATA_DIR})",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Only report duplicates, do not modify anything.",
    )
    args = parser.parse_args()

    data = load_labels(args.data_dir)
    labels: list[str] = data.get("labels", [])
    paper_labels: dict[str, list[str]] = data.get("paper_labels", {})

    print(f"Loaded {len(labels)} labels, {len(paper_labels)} papers with labels.\n")

    # ---- Step 1: exact duplicates (same string appears >1x) ----
    seen_exact: dict[str, int] = {}
    exact_duplicates: list[str] = []
    for lbl in labels:
        seen_exact[lbl] = seen_exact.get(lbl, 0) + 1
        if seen_exact[lbl] == 2:
            exact_duplicates.append(lbl)

    # ---- Step 2: case-insensitive duplicates (different strings) ----
    unique_labels = list(dict.fromkeys(labels))  # deduped for grouping
    groups: dict[str, list[str]] = defaultdict(list)
    for lbl in unique_labels:
        groups[lbl.lower()].append(lbl)
    ci_dup_groups = {k: v for k, v in groups.items() if len(v) > 1}

    # Count how many papers use each label
    counts: dict[str, int] = defaultdict(int)
    for lbls in paper_labels.values():
        for lbl in lbls:
            counts[lbl] += 1

    rename_map: dict[str, str] = {}  # old_name -> canonical_name
    drop_exact: set[str] = set()  # exact duplicate entries to remove

    # ---- Report exact duplicates ----
    if exact_duplicates:
        print("=== Exact duplicates (same name appears more than once) ===")
        for lbl in exact_duplicates:
            n = seen_exact[lbl]
            print(f"  {lbl!r}  appears {n}x  ({counts.get(lbl, 0)} papers)")
            # Keep one, drop the rest
            for _ in range(n - 1):
                drop_exact.add(lbl)
            # Map extra entries to themselves (no rename needed, just dedup)
        print()

    # ---- Report case-insensitive duplicates ----
    if ci_dup_groups:
        print("=== Case-insensitive duplicates (same name, different casing) ===")
        for key_lower, candidates in ci_dup_groups.items():
            canonical = max(candidates, key=lambda x: (counts.get(x, 0), x))
            others = [c for c in candidates if c != canonical]
            print(f"  Canonical:  {canonical!r}  ({counts.get(canonical, 0)} papers)")
            for o in others:
                print(f"  Merge into: {o!r}  ({counts.get(o, 0)} papers)")
                rename_map[o] = canonical
        print()

    total_issues = len(exact_duplicates) + len(rename_map)
    if total_issues == 0:
        print("No duplicates found — the labels list is clean.")
        return

    total_papers_affected = len(
        {k for k, v in paper_labels.items() if any(lbl in rename_map for lbl in v)}
    )

    affected_info = ""
    if rename_map:
        affected_info = f"\n  ~{total_papers_affected} paper(s) will have labels renamed."
    if drop_exact:
        affected_info += (
            f"\n  {len(drop_exact)} exact duplicate entry(ies) will be removed"
            f" from the labels list."
        )

    print(f"Summary: {total_issues} issue(s) found.{affected_info}\n")

    if args.dry_run:
        print("[DRY RUN] No changes made.")
        return

    # ---- Apply fix ----
    # 1. Rename paper labels for case-insensitive merges
    if rename_map:
        for paper_key in list(paper_labels.keys()):
            lbls = paper_labels[paper_key]
            updated = [rename_map.get(lbl, lbl) for lbl in lbls]
            # Deduplicate inline
            seen: set[str] = set()
            deduped: list[str] = []
            for lbl in updated:
                if lbl not in seen:
                    seen.add(lbl)
                    deduped.append(lbl)
            paper_labels[paper_key] = deduped

    # 2. Clean up the master labels list
    clean_labels: list[str] = []
    seen_clean: set[str] = set()
    for lbl in labels:
        # Map to canonical name
        canonical = rename_map.get(lbl, lbl)
        if canonical not in seen_clean:
            seen_clean.add(canonical)
            clean_labels.append(canonical)
        # else: skip duplicates (both exact and merged)

    data["labels"] = sorted(clean_labels)
    data["paper_labels"] = paper_labels

    save_labels(args.data_dir, data)

    removed = len(labels) - len(clean_labels)
    print(f"\nDone. Labels list: {len(labels)} -> {len(clean_labels)} ({removed} removed).")


if __name__ == "__main__":
    main()
