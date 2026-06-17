from __future__ import annotations

import json
import os
import shlex
import subprocess
from dataclasses import dataclass
from pathlib import Path


@dataclass(slots=True)
class DeepSeekConfig:
    """Resolved DeepSeek API configuration."""

    api_key: str
    source: str  # "direct" or "command"
    model: str = "deepseek-v4-flash"  # model name, configurable via deepseek.model


@dataclass(slots=True)
class Settings:
    data_dir: Path
    config_path: Path


def _default_config_paths() -> list[Path]:
    """Return config file locations in priority order.

    1. $PAPER_VAULT_CONFIG_PATH (explicit override)
    2. ./config.json (project root - shared by Docker and Electron)
    3. ~/.config/paper-vault/config.json (user global fallback)
    """
    env_path = os.getenv("PAPER_VAULT_CONFIG_PATH")
    if env_path:
        return [Path(env_path).resolve()]
    return [
        Path("config.json").resolve(),
        Path.home() / ".config" / "paper-vault" / "config.json",
    ]


def get_settings() -> Settings:
    data_dir = Path(os.getenv("PAPER_VAULT_DATA_DIR", "data"))
    config_path = _default_config_paths()[0]
    return Settings(data_dir=data_dir, config_path=config_path)


def find_config_file() -> Path | None:
    """Walk config paths in priority order and return the first that exists."""
    for p in _default_config_paths():
        if p.exists():
            return p
    return None


def load_deepseek_config() -> DeepSeekConfig | None:
    """Load and resolve the DeepSeek API key from the global config file.

    Resolution order:
      1. 'api_key' field – use direct string value.
      2. 'api_key_command' field – run command, capture stdout.

    Returns None when the config file is missing or no key is configured.
    """
    config_path = find_config_file()
    if config_path is None:
        return None

    try:
        raw = json.loads(config_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return None

    ds = raw.get("deepseek") or {}
    if not ds:
        return None

    model = (ds.get("model") or "").strip() or "deepseek-v4-flash"

    # 1. Direct key
    direct_key = (ds.get("api_key") or "").strip()
    if direct_key:
        return DeepSeekConfig(api_key=direct_key, source="direct", model=model)

    # 2. Command-based key (e.g. "pass show api/deepseek")
    command = (ds.get("api_key_command") or "").strip()
    if command:
        try:
            result = subprocess.run(
                shlex.split(command),
                capture_output=True,
                text=True,
                timeout=30,
            )
            if result.returncode != 0:
                raise RuntimeError(
                    f"Command exited with code {result.returncode}: {result.stderr.strip()}"
                )
            key = result.stdout.strip()
            if not key:
                raise RuntimeError("Command produced empty output")
            return DeepSeekConfig(api_key=key, source=f"command: {command}", model=model)
        except subprocess.TimeoutExpired as e:
            raise RuntimeError(f"Command timed out: {command}") from e

    return None
