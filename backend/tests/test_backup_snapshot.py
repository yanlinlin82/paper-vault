"""End-to-end tests for ``scripts/backup-split.sh`` snapshot mode.

The script mirrors the snapshot strategy of ``my-scripts/git-repos``: one
generation per run, digest skip when nothing changed, verify before ``latest``
advances, read-only verified generations, and hour/day/week/month retention.
"""

from __future__ import annotations

import os
import sqlite3
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "backup-split.sh"


def _make_data(tmp_path: Path) -> tuple[Path, Path]:
    data = tmp_path / "data"
    (data / "papers" / "K1" / "files").mkdir(parents=True)
    (data / "papers" / "K1" / "meta.json").write_text("{}\n", encoding="utf-8")
    (data / "papers" / "K1" / "files" / "paper.pdf").write_bytes(b"pdf-bytes")
    (data / "labels.json").write_text('["A"]\n', encoding="utf-8")
    (data / "citations.json").write_text("{}\n", encoding="utf-8")
    conn = sqlite3.connect(data / "inbox.db")
    conn.execute("CREATE TABLE entries (id INTEGER PRIMARY KEY)")
    conn.execute("INSERT INTO entries VALUES (1)")
    conn.commit()
    conn.close()
    config = tmp_path / "config.json"
    config.write_text('{"key": "not-a-real-key"}\n', encoding="utf-8")
    return data, config


def _run(
    data: Path,
    config: Path,
    backup: Path,
    home: Path,
    *extra: str,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    full_env = os.environ.copy()
    full_env["HOME"] = str(home)
    full_env.pop("XDG_CONFIG_HOME", None)
    if env:
        full_env.update(env)
    return subprocess.run(
        [
            "bash",
            str(SCRIPT),
            "--data-dir",
            str(data),
            "--backup-root",
            str(backup),
            "--config",
            str(config),
            "--no-electron",
            *extra,
        ],
        env=full_env,
        text=True,
        capture_output=True,
        check=False,
    )


def _generations(backup: Path) -> list[Path]:
    sdir = backup / "snapshots"
    return sorted(p for p in sdir.iterdir() if p.is_dir() and not p.is_symlink())


def test_snapshot_creates_verified_generation_then_skips(tmp_path: Path) -> None:
    data, config = _make_data(tmp_path)
    backup = tmp_path / "usb"
    backup.mkdir()
    home = tmp_path / "home"

    first = _run(data, config, backup, home)
    assert first.returncode == 0, first.stderr
    gens = _generations(backup)
    assert len(gens) == 1
    snap = gens[0]
    assert (snap / ".verified").exists()
    assert (backup / "snapshots" / "latest").is_symlink()
    assert (snap / "core" / "labels.json").read_text() == '["A"]\n'
    attachment = snap / "attachments" / "papers" / "K1" / "files" / "paper.pdf"
    assert attachment.read_bytes() == b"pdf-bytes"
    assert (snap / "core" / "inbox.db").exists()
    assert not (snap / "core" / "index.db").exists()
    assert not os.access(snap, os.W_OK)

    second = _run(data, config, backup, home)
    assert second.returncode == 0, second.stderr
    assert "SKIPPED-NO-CHANGE" in second.stderr
    assert len(_generations(backup)) == 1
    assert "SKIPPED-NO-CHANGE" in (backup / "logs" / "last-check").read_text()

    deep = _run(data, config, backup, home, "--deep-check")
    assert deep.returncode == 0, deep.stderr
    assert "problems=0" in deep.stderr


def test_new_generation_hardlinks_unchanged_files(tmp_path: Path) -> None:
    data, config = _make_data(tmp_path)
    backup = tmp_path / "usb"
    backup.mkdir()
    home = tmp_path / "home"

    assert _run(data, config, backup, home).returncode == 0
    first = _generations(backup)[0]
    attachment = Path("attachments/papers/K1/files/paper.pdf")
    first_inodes = {
        "attachment": (first / attachment).stat().st_ino,
        "inbox": (first / "core/inbox.db").stat().st_ino,
    }

    (data / "labels.json").write_text('["A","B"]\n', encoding="utf-8")
    change = _run(data, config, backup, home)
    assert change.returncode == 0, change.stderr
    gens = _generations(backup)
    assert len(gens) == 2
    second = gens[-1]
    assert second.is_symlink() is False
    assert (backup / "snapshots" / "latest").resolve() == second.resolve()
    assert (second / attachment).stat().st_ino == first_inodes["attachment"]
    assert (second / "core/inbox.db").stat().st_ino == first_inodes["inbox"]
    assert (second / "core/labels.json").read_text() == '["A","B"]\n'


def test_snapshot_skips_when_backup_root_missing(tmp_path: Path) -> None:
    data, config = _make_data(tmp_path)
    backup = tmp_path / "usb-not-mounted"
    result = _run(data, config, backup, tmp_path / "home")
    assert result.returncode == 0, result.stderr
    assert "SKIPPED-NO-DISK" in result.stderr
    assert not backup.exists()


def test_retention_keeps_policy_and_unverified(tmp_path: Path) -> None:
    data, config = _make_data(tmp_path)
    backup = tmp_path / "usb"
    backup.mkdir()
    home = tmp_path / "home"
    sdir = backup / "snapshots"
    sdir.mkdir()
    old_verified = ["2025-11-10-0100", "2025-12-01-0100", "2025-12-15-0100", "2025-12-22-0100"]
    for name in old_verified:
        (sdir / name).mkdir()
        (sdir / name / ".verified").touch()
    unverified = "2025-12-29-0100"
    (sdir / unverified).mkdir()

    (data / "labels.json").write_text('["changed"]\n', encoding="utf-8")
    result = _run(
        data,
        config,
        backup,
        home,
        env={
            "PAPER_VAULT_BACKUP_KEEP_HOURLY": "1",
            "PAPER_VAULT_BACKUP_KEEP_DAILY": "1",
            "PAPER_VAULT_BACKUP_KEEP_WEEKLY": "1",
            "PAPER_VAULT_BACKUP_KEEP_MONTHLY": "1",
        },
    )
    assert result.returncode == 0, result.stderr
    assert not (sdir / "2025-11-10-0100").exists()
    assert not (sdir / "2025-12-01-0100").exists()
    assert (sdir / "2025-12-15-0100").exists()
    assert (sdir / "2025-12-22-0100").exists()
    assert (sdir / unverified).exists()
    assert len(_generations(backup)) == 4
