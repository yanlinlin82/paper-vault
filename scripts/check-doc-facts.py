#!/usr/bin/env python3
"""Check that repository paths named in the documentation still exist.

Docs drift silently when a script or a module is renamed: a review of this tree
found ``scripts/setup-pdfjs.sh`` still referenced in three files long after it
had become ``scripts/prepare-pdfjs.sh``.  Renames are exactly the case a human
reviewer cannot keep up with, and exactly the case a two-second check catches.

Only *path-shaped* references are verified — a token that starts with a source
directory (``scripts/``, ``backend/``, ``frontend/src/``, …).  Bare filenames are
deliberately ignored: the docs legitimately name per-paper data files
(``meta.json``), generated files and modules that were removed on purpose
(``doi.py``), so checking them would produce noise instead of signal.  Counts and
prose are not checked either; they belong to review, not to CI.

Generated or untracked trees (``vendor/``, build output, ``data/``) are skipped;
see ``GENERATED_PREFIXES``.

Usage:
    uv run python scripts/check-doc-facts.py [--root DIR]

Exit status is 1 when a referenced path is missing.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

#: Documents always scanned, in addition to every ``docs/*.md``.
EXTRA_DOCUMENTS = ("README.md", "AGENTS.md", ".gitignore")

#: Directory prefixes that are generated, downloaded or user data.
GENERATED_PREFIXES = (
    "data/",
    "out/",
    "release/",
    "logs/",
    "test-results/",
    ".vite/",
    "node_modules/",
    "frontend/public/vendor/",
    "frontend/public/pdf.worker.min.mjs",
    "frontend/dist/",
    "backend/paper_vault/static/vendor/",
    "frontend/tsconfig.tsbuildinfo",
)

#: Directory prefixes whose contents are repository source.
SOURCE_PREFIXES = (
    "scripts/",
    "chrome-extension/",
    "agent/",
    "backend/",
    "frontend/",
    "electron/",
    "shared/",
    "tests/",
    "assets/",
    "docs/",
)

_BACKTICK_RE = re.compile(r"`([^`\n]+)`")
#: Bare prose mention of a script ("run scripts/backup-split.sh").  The
#: extension is required so prose such as "inline scripts/styles" is not read
#: as a path.
_SCRIPT_MENTION_RE = re.compile(r"(?<![\w/.-])(scripts/[\w./-]*\.(?:sh|py))")
_REJECT_CHARS = set("<>*{}$|=`\\%")
_TRAILING_PUNCTUATION = ".,;:)]}'\""


def _iter_documents(root: Path) -> list[Path]:
    paths = [root / name for name in EXTRA_DOCUMENTS]
    docs_dir = root / "docs"
    if docs_dir.is_dir():
        paths.extend(sorted(docs_dir.glob("*.md")))
    return [path for path in paths if path.is_file()]


def _candidate_tokens(text: str) -> set[str]:
    """Return the path-shaped tokens *text* mentions."""
    tokens = set(_SCRIPT_MENTION_RE.findall(text))
    for chunk in _BACKTICK_RE.findall(text):
        for word in re.split(r"[\s,;]+", chunk):
            tokens.add(word)
    return tokens


def _is_checkable(token: str) -> bool:
    """True when *token* is a repo-relative path whose existence can be checked."""
    if not token or len(token) > 200:
        return False
    if any(char in token for char in _REJECT_CHARS):
        return False
    if token.startswith(("/", "~", "http:", "https:", "www.")):
        return False
    if token.startswith(GENERATED_PREFIXES):
        return False
    return token.startswith(SOURCE_PREFIXES)


def _normalise(token: str) -> str:
    return token.rstrip(_TRAILING_PUNCTUATION)


def check(root: Path) -> list[tuple[str, str]]:
    """Return ``[(document, missing_path)]`` for every stale reference."""
    missing: list[tuple[str, str]] = []
    for document in _iter_documents(root):
        text = document.read_text(encoding="utf-8")
        for token in sorted(_candidate_tokens(text)):
            path = _normalise(token)
            if not _is_checkable(path):
                continue
            if not (root / path).exists():
                missing.append((str(document.relative_to(root)), path))
    return missing


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parent.parent,
        help="Repository root (default: the parent of this script's directory).",
    )
    args = parser.parse_args()

    missing = check(args.root.resolve())
    if not missing:
        return 0

    print(f"doc facts: {len(missing)} referenced path(s) do not exist", file=sys.stderr)
    for document, path in missing:
        print(f"  {document}: {path}", file=sys.stderr)
    print(
        "Fix the document, or add the prefix to GENERATED_PREFIXES if the path "
        "is build output.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
