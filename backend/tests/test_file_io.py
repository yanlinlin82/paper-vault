"""Tests for the atomic file I/O helpers."""

from __future__ import annotations

import json
import stat

from paper_vault.file_io import atomic_write_text, write_json


class TestAtomicWriteText:
    def test_creates_file_with_content(self, tmp_path):
        target = tmp_path / "a" / "b.txt"

        assert atomic_write_text(target, "hello") is True
        assert target.read_text(encoding="utf-8") == "hello"

    def test_creates_missing_parent_dirs(self, tmp_path):
        target = tmp_path / "deep" / "nested" / "file.txt"

        assert atomic_write_text(target, "x") is True
        assert target.exists()

    def test_overwrite_replaces_content(self, tmp_path):
        target = tmp_path / "file.txt"
        atomic_write_text(target, "old")

        assert atomic_write_text(target, "new") is True
        assert target.read_text(encoding="utf-8") == "new"

    def test_no_temp_files_left_behind(self, tmp_path):
        target = tmp_path / "file.txt"

        atomic_write_text(target, "data")

        leftovers = [p.name for p in tmp_path.iterdir() if p.name != "file.txt"]
        assert leftovers == []

    def test_returns_false_when_target_is_directory(self, tmp_path):
        # os.replace(tmp, dir) fails; the helper must report failure and clean up.
        target = tmp_path / "adir"
        target.mkdir()

        assert atomic_write_text(target, "data") is False
        assert target.is_dir()
        # No temp file should remain after the failed replace.
        assert [p.name for p in tmp_path.iterdir() if p.name != "adir"] == []


class TestWriteJson:
    def test_round_trips_data(self, tmp_path):
        target = tmp_path / "data.json"
        data = {"star": "yellow", "n": 3}

        assert write_json(target, data) is True
        assert json.loads(target.read_text(encoding="utf-8")) == data

    def test_default_mode_is_not_world_writable(self, tmp_path):
        target = tmp_path / "data.json"

        assert write_json(target, {"a": 1}) is True

        mode = stat.S_IMODE(target.stat().st_mode)
        assert mode == 0o644
        assert mode & 0o002 == 0

    def test_explicit_owner_only_mode_is_applied(self, tmp_path):
        target = tmp_path / "config.json"

        assert write_json(target, {"deepseek": {}}, mode=0o600) is True

        assert stat.S_IMODE(target.stat().st_mode) == 0o600

    def test_keeps_unicode_unescaped_and_trailing_newline(self, tmp_path):
        target = tmp_path / "data.json"

        write_json(target, {"title": "中文标题"})

        raw = target.read_text(encoding="utf-8")
        assert "中文标题" in raw
        assert raw.endswith("\n")
