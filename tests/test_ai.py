"""Tests for the AI module (mocked API calls)."""

from __future__ import annotations

from unittest.mock import patch

from paper_vault.ai import check_config, summarize_paper, translate_title_abstract


class TestCheckConfig:
    """DeepSeek configuration check."""

    @patch("paper_vault.ai.load_deepseek_config")
    def test_configured(self, mock_cfg) -> None:
        from paper_vault.config import DeepSeekConfig

        mock_cfg.return_value = DeepSeekConfig(api_key="sk-test", source="direct")
        result = check_config()
        assert result["configured"] is True
        assert result["source"] == "direct"

    @patch("paper_vault.ai.load_deepseek_config")
    def test_not_configured(self, mock_cfg) -> None:
        mock_cfg.return_value = None
        result = check_config()
        assert result["configured"] is False
        assert result["source"] is None


class TestTranslateTitleAbstract:
    """Title/abstract translation."""

    @patch("paper_vault.ai._call_deepseek")
    def test_translate_success(self, mock_call) -> None:
        mock_call.return_value = '{"title": "测试标题", "abstract": "测试摘要"}'
        result = translate_title_abstract("Test Title", "Test abstract.")
        assert result["title"] == "测试标题"
        assert result["abstract"] == "测试摘要"

    @patch("paper_vault.ai._call_deepseek")
    def test_translate_invalid_json_fallback(self, mock_call) -> None:
        mock_call.return_value = "Raw response text"
        result = translate_title_abstract("Title", "Abstract.")
        assert result["title"] == ""
        assert "Raw response" in result["abstract"]


class TestSummarizePaper:
    """Paper summarization."""

    @patch("paper_vault.ai._call_deepseek")
    def test_summarize(self, mock_call) -> None:
        mock_call.return_value = "Summary text here."
        result = summarize_paper("Test Title", "Test abstract.")
        assert result == "Summary text here."
        mock_call.assert_called_once()
