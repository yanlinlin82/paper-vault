"""Shared constants must stay in sync with the package metadata."""

from __future__ import annotations

from paper_vault import __version__, downloader, http_client, lookup, url_utils
from paper_vault.config import DeepSeekConfig
from paper_vault.constants import DEFAULT_DEEPSEEK_MODEL, USER_AGENT


def test_user_agent_embeds_the_package_version() -> None:
    assert USER_AGENT.startswith(f"PaperVault/{__version__} ")


def test_http_modules_share_one_user_agent() -> None:
    assert http_client.USER_AGENT == USER_AGENT
    assert lookup.USER_AGENT == USER_AGENT
    assert url_utils.USER_AGENT == USER_AGENT
    assert downloader.USER_AGENT == USER_AGENT


def test_default_model_follows_the_project_rule() -> None:
    """The configured model must be the current name, not a legacy variant."""
    assert DEFAULT_DEEPSEEK_MODEL == "deepseek-flash"


def test_deepseek_config_defaults_to_the_shared_model() -> None:
    cfg = DeepSeekConfig(api_key="k", source="direct")
    assert cfg.model == DEFAULT_DEEPSEEK_MODEL
