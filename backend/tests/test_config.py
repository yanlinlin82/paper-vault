"""Tests for the config module."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from paper_vault.config import find_config_file, load_deepseek_config


class TestFindConfigFile:
    """Config file discovery."""

    def test_no_config_returns_none(self, tmp_path: Path) -> None:
        with patch("paper_vault.config._default_config_paths") as mock_paths:
            mock_paths.return_value = [tmp_path / "nonexistent.json"]
            assert find_config_file() is None

    def test_finds_existing_config(self, tmp_path: Path) -> None:
        cfg = tmp_path / "config.json"
        cfg.write_text('{"deepseek": {"api_key": "sk-test"}}')
        with patch("paper_vault.config._default_config_paths") as mock_paths:
            mock_paths.return_value = [cfg]
            result = find_config_file()
            assert result == cfg


class TestLoadDeepSeekConfig:
    """DeepSeek config loading."""

    def test_direct_key(self, tmp_path: Path) -> None:
        cfg = tmp_path / "config.json"
        cfg.write_text('{"deepseek": {"api_key": "sk-test-key"}}')
        with patch("paper_vault.config.find_config_file", return_value=cfg):
            result = load_deepseek_config()
            assert result is not None
            assert result.api_key == "sk-test-key"
            assert result.source == "direct"

    def test_missing_deepseek_section(self, tmp_path: Path) -> None:
        cfg = tmp_path / "config.json"
        cfg.write_text("{}")
        with patch("paper_vault.config.find_config_file", return_value=cfg):
            assert load_deepseek_config() is None

    def test_command_key(self, tmp_path: Path) -> None:
        cfg = tmp_path / "config.json"
        cfg.write_text('{"deepseek": {"api_key_command": "echo sk-cmd-key"}}')
        with patch("paper_vault.config.find_config_file", return_value=cfg):
            result = load_deepseek_config()
            assert result is not None
            assert result.api_key == "sk-cmd-key"
            assert "command" in result.source
