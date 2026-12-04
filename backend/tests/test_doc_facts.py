"""Tests for ``scripts/check-doc-facts.py``.

The checker is a CI gate, so it needs its own guard: a bug that makes it pass
unconditionally would silently drop the protection it exists for.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "check-doc-facts.py"


def _run(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True,
        text=True,
        check=False,
    )


def test_repository_documentation_facts_hold() -> None:
    """Every repository path named in the docs exists right now."""
    result = _run()

    assert result.returncode == 0, result.stderr


def test_reports_a_renamed_script(tmp_path: Path) -> None:
    """A stale path is reported — the ``setup-pdfjs`` → ``prepare-pdfjs`` case."""
    (tmp_path / "docs").mkdir()
    (tmp_path / "scripts").mkdir()
    (tmp_path / "scripts" / "prepare-pdfjs.sh").write_text("#!/bin/sh\n", encoding="utf-8")
    (tmp_path / "docs" / "dev-workflow.md").write_text(
        "bash scripts/setup-pdfjs.sh\n", encoding="utf-8"
    )

    result = _run("--root", str(tmp_path))

    assert result.returncode == 1
    assert "docs/dev-workflow.md: scripts/setup-pdfjs.sh" in result.stderr


def test_ignores_generated_paths_and_bare_filenames(tmp_path: Path) -> None:
    """Generated trees and data-file names are not repository facts."""
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "architecture.md").write_text(
        "`frontend/public/vendor/pdfjs/inject/` and `meta.json` and `doi.py`\n",
        encoding="utf-8",
    )

    result = _run("--root", str(tmp_path))

    assert result.returncode == 0, result.stderr
