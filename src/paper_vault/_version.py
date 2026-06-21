"""Compute a dynamic version from the git repository.

Logic:
  1. If a semver tag (e.g., v1.2.0) exists on the current HEAD, use that.
  2. Otherwise, find the latest semver tag reachable from HEAD.
     - Count commits from that tag to HEAD (m) → version = v<tag_components>.m
  3. If no tag exists at all → version = v0.0.<total_commit_count>
  4. If the working tree has uncommitted changes → append "-dev"
"""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

_SEMVER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")


def _run_git(*args: str) -> str | None:
    try:
        return subprocess.run(
            ["git"] + list(args),
            capture_output=True,
            text=True,
            timeout=5,
            cwd=str(Path(__file__).resolve().parent),
        ).stdout.strip()
    except (subprocess.SubprocessError, FileNotFoundError):
        return None


def _is_dirty() -> bool:
    out = _run_git("status", "--porcelain")
    return bool(out and out.strip())


def _latest_semver_tag() -> str | None:
    """Return the latest semver tag reachable from HEAD, or None."""
    out = _run_git("tag", "--sort=-creatordate", "--merged", "HEAD")
    if not out:
        return None
    for tag in out.splitlines():
        if _SEMVER_RE.match(tag):
            return tag
    return None


def _commits_since(tag: str) -> int:
    out = _run_git("rev-list", "--count", f"{tag}..HEAD")
    if not out:
        return 0
    return int(out)


def _total_commits() -> int:
    out = _run_git("rev-list", "--count", "HEAD")
    if not out:
        return 0
    return int(out)


def compute_version() -> str:
    """Return a version string like ``v0.0.61`` or ``v1.2.3-dev``.

    When packaged (e.g., in an AppImage), git is unavailable so the version
    is read from the ``PAPER_VAULT_VERSION`` environment variable instead.
    This env var is set by the Electron main process from
    ``app.getVersion()``, which receives the correct value from
    electron-builder via ``extraMetadata.version``.
    """

    # In packaged builds, Electron passes the correct version via env var
    env_version = os.environ.get("PAPER_VAULT_VERSION")
    if env_version:
        # Prepend "v" if missing for consistency with git-derived versions
        if not env_version.startswith("v"):
            env_version = f"v{env_version}"
        return env_version

    tag = _latest_semver_tag()

    if tag:
        m = _commits_since(tag)
        # Use tag's major.minor, patch = m
        match = _SEMVER_RE.match(tag)
        assert match is not None
        major, minor, _ = match.groups()
        version = f"v{major}.{minor}.{m}"
    else:
        n = _total_commits()
        version = f"v0.0.{n}"

    if _is_dirty():
        version += "-dev"

    return version


__version__ = compute_version()
