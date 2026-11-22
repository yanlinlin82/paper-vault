from __future__ import annotations

import json
import os
import shlex
import subprocess
from dataclasses import dataclass
from pathlib import Path

from .constants import DEFAULT_DEEPSEEK_MODEL


@dataclass(slots=True)
class DeepSeekConfig:
    """Resolved DeepSeek API configuration."""

    api_key: str
    source: str  # "direct" or "command"
    model: str = DEFAULT_DEEPSEEK_MODEL  # model name, configurable via deepseek.model
    # Full-text excerpt budget (chars) attached to chat/interpret requests.
    max_context_chars: int = 8000  # configurable via deepseek.max_context_chars


# Only known secret-manager CLIs may be invoked from config.  A restored or
# shared config file must not be able to run an arbitrary local program.
_ALLOWED_KEY_COMMANDS = frozenset(
    {"pass", "secret-tool", "op", "security", "keyring", "bw"}
)


def resolve_api_key_command(command: str) -> list[str]:
    """Parse and validate ``deepseek.api_key_command``.

    Raises ``RuntimeError`` for anything outside the allowlist so a config
    file cannot become a generic command-execution vector.
    """
    argv = shlex.split(command)
    if not argv:
        raise RuntimeError("api_key_command is empty")
    program = argv[0]
    if program not in _ALLOWED_KEY_COMMANDS:
        allowed = ", ".join(sorted(_ALLOWED_KEY_COMMANDS))
        raise RuntimeError(
            f"Refusing to run {program!r} from api_key_command: only {allowed} "
            "are allowed. Put the key in deepseek.api_key instead."
        )
    return argv


def _default_config_paths() -> list[Path]:
    """Return config file locations in priority order.

    1. $PAPER_VAULT_CONFIG_PATH (explicit override)
    2. ./config.json (project root)
    3. ~/.config/paper-vault/config.json (user global fallback)
    """
    env_path = os.getenv("PAPER_VAULT_CONFIG_PATH")
    if env_path:
        return [Path(env_path).resolve()]
    return [
        Path("config.json").resolve(),
        Path.home() / ".config" / "paper-vault" / "config.json",
    ]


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

    model = (ds.get("model") or "").strip() or DEFAULT_DEEPSEEK_MODEL

    max_context_chars = _parse_max_context_chars(ds.get("max_context_chars"))

    # 1. Direct key
    direct_key = (ds.get("api_key") or "").strip()
    if direct_key:
        return DeepSeekConfig(
            api_key=direct_key,
            source="direct",
            model=model,
            max_context_chars=max_context_chars,
        )

    # 2. Command-based key (e.g. "pass show api/deepseek")
    command = (ds.get("api_key_command") or "").strip()
    if command:
        try:
            result = subprocess.run(
                resolve_api_key_command(command),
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
            return DeepSeekConfig(
                api_key=key,
                source=f"command: {command}",
                model=model,
                max_context_chars=max_context_chars,
            )
        except subprocess.TimeoutExpired as e:
            raise RuntimeError(f"Command timed out: {command}") from e

    return None


def _parse_max_context_chars(value: object) -> int:
    """Parse deepseek.max_context_chars, falling back to the default (8000)."""
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 8000
    return parsed if parsed > 0 else 8000
