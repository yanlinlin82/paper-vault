"""Tests for the Electron state path used by ``scripts/backup-split.sh``."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "backup-split.sh"


def _write_harness(tmp_path: Path) -> Path:
    """Create a copy of the script that only invokes ``copy_electron_state``."""
    text = SCRIPT.read_text(encoding="utf-8")
    body = text.rsplit('main "$@"', 1)[0]
    assert body != text, "backup-split.sh must end with a main \"$@\" call"

    harness = tmp_path / "copy-electron-state.sh"
    harness.write_text(
        body
        + '\nDRY_RUN=1\nDO_ELECTRON=1\nWITH_COOKIES=0\n'
        + 'copy_electron_state "$1"\n',
        encoding="utf-8",
    )
    return harness


def _run_harness(
    harness: Path,
    tmp_path: Path,
    *,
    home: Path,
    xdg_config_home: Path | None,
) -> subprocess.CompletedProcess[str]:
    out = tmp_path / "aux-out"
    out.mkdir(exist_ok=True)
    env = os.environ.copy()
    env["HOME"] = str(home)
    if xdg_config_home is None:
        env.pop("XDG_CONFIG_HOME", None)
    else:
        env["XDG_CONFIG_HOME"] = str(xdg_config_home)
    return subprocess.run(
        ["bash", str(harness), str(out)],
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def test_electron_state_resolves_xdg_config_home(tmp_path: Path) -> None:
    harness = _write_harness(tmp_path)

    home = tmp_path / "home"
    (home / ".config" / "paper-vault").mkdir(parents=True)
    (home / ".config" / "paper-vault" / "window-state.json").write_text(
        "{}\n", encoding="utf-8"
    )
    xdg = tmp_path / "xdg-config"
    (xdg / "paper-vault").mkdir(parents=True)
    (xdg / "paper-vault" / "ui-state.json").write_text("{}\n", encoding="utf-8")

    result = _run_harness(
        harness, tmp_path, home=home, xdg_config_home=xdg
    )

    assert result.returncode == 0, result.stderr
    assert "would archive Electron state: ui-state.json" in result.stderr
    assert "window-state.json" not in result.stderr


def test_electron_state_falls_back_to_home_config(tmp_path: Path) -> None:
    harness = _write_harness(tmp_path)

    home = tmp_path / "home"
    state_dir = home / ".config" / "paper-vault"
    state_dir.mkdir(parents=True)
    (state_dir / "ui-state.json").write_text("{}\n", encoding="utf-8")

    result = _run_harness(
        harness, tmp_path, home=home, xdg_config_home=None
    )

    assert result.returncode == 0, result.stderr
    assert "would archive Electron state: ui-state.json" in result.stderr
