"""Tests for the migration/maintenance helpers under ``scripts/``."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

SCRIPTS_DIR = Path(__file__).resolve().parents[2] / "scripts"


def _load_script(module_name: str, filename: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(module_name, SCRIPTS_DIR / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


explore_zotero = _load_script("explore_zotero_script", "explore-zotero.py")
normalize_paper_keys = _load_script(
    "normalize_paper_keys_script", "normalize-paper-keys.py"
)


class TestNormalizeKeyScript:
    """The migration must use the same key rules as the application."""

    def test_final_key_matches_backend_rules(self) -> None:
        from paper_vault.repository import finalize_key

        for name in (
            "My Paper 2024",
            "2024paper",
            "Étude über",
            "蛋白质组学",
            "A" * 120,
            "9" * 100,
        ):
            assert normalize_paper_keys.final_key(name) == (finalize_key(name) or name)


class TestCollectionCycleGuard:
    def test_parent_cycle_terminates(self) -> None:
        cols = {
            1: {"name": "A", "parentID": 2},
            2: {"name": "B", "parentID": 1},
        }

        paths = explore_zotero.build_collection_path_map(cols)

        assert set(paths) == {1, 2}
