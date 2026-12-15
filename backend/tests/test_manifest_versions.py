import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"


def _package_version() -> str:
    return json.loads((FRONTEND / "package.json").read_text(encoding="utf-8"))["version"]


def _lockfile() -> dict:
    return json.loads((FRONTEND / "package-lock.json").read_text(encoding="utf-8"))


def test_frontend_lockfile_root_version_matches_package_json() -> None:
    assert _lockfile()["version"] == _package_version()


def test_frontend_lockfile_package_entry_version_matches_package_json() -> None:
    assert _lockfile()["packages"][""]["version"] == _package_version()
