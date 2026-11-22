"""Tests for the scripts/zotero migration and exploration helpers."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

import pytest

from paper_vault.bibtex import parse_entries

SCRIPTS_DIR = Path(__file__).resolve().parents[2] / "scripts"


def _load_script(module_name: str, filename: str) -> ModuleType:
    spec = importlib.util.spec_from_file_location(module_name, SCRIPTS_DIR / filename)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


import_zotero = _load_script("import_zotero_script", "import-zotero.py")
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


class TestSanitizeBibtexValue:
    def test_balanced_groups_are_preserved(self) -> None:
        assert (
            import_zotero.sanitize_bibtex_value("The {DNA} helix")
            == "The {DNA} helix"
        )

    def test_unmatched_closing_brace_is_dropped(self) -> None:
        assert import_zotero.sanitize_bibtex_value("COVID-19}") == "COVID-19"

    def test_unmatched_opening_brace_is_dropped(self) -> None:
        assert import_zotero.sanitize_bibtex_value("COVID-{19") == "COVID-19"

    def test_mixed_unbalanced_input_stays_balanced(self) -> None:
        assert import_zotero.sanitize_bibtex_value("A {B and C") == "A B and C"
        assert import_zotero.sanitize_bibtex_value("{a{b}c") == "{ab}c"


class TestBuildBibtexEntry:
    def test_unbalanced_title_still_parses(self) -> None:
        text = import_zotero.build_bibtex_entry(
            "doe_2024_covid",
            "journalArticle",
            {"title": "COVID-{19 and more", "date": "2024"},
            [],
        )

        entries = parse_entries(text)

        assert len(entries) == 1
        assert entries[0].fields["title"] == "COVID-19 and more"


class TestHardlinkFile:
    def test_links_and_reports_success(self, tmp_path: Path) -> None:
        source = tmp_path / "source.bin"
        source.write_bytes(b"data")
        target = tmp_path / "target.bin"

        assert import_zotero.hardlink_file(str(source), target, False) is True
        assert target.read_bytes() == b"data"

    def test_missing_source_reports_failure(self, tmp_path: Path) -> None:
        assert (
            import_zotero.hardlink_file(
                str(tmp_path / "missing.bin"), tmp_path / "target.bin", False
            )
            is False
        )


class TestCollectionCycleGuard:
    @pytest.mark.parametrize("module", [import_zotero, explore_zotero])
    def test_parent_cycle_terminates(self, module: ModuleType) -> None:
        cols = {
            1: {"name": "A", "parentID": 2},
            2: {"name": "B", "parentID": 1},
        }

        paths = module.build_collection_path_map(cols)

        assert set(paths) == {1, 2}
