"""Tests for the AI module (mocked API calls)."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

from paper_vault.ai import batch_translate, check_config, summarize_paper, translate_title_abstract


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


class TestBatchTranslate:
    """Batch translation, skipping already-translated entries."""

    def test_skips_already_translated(self) -> None:
        repo = MagicMock()
        repo.load_ai_data.return_value = {
            "translate": {"result": {"title": "已有标题", "abstract": "已有摘要"}}
        }

        results, errors = batch_translate(repo=repo, keys=["paper1"])

        assert len(results) == 1
        assert results[0]["key"] == "paper1"
        assert results[0]["skipped"] is True
        assert len(errors) == 0
        repo.load.assert_not_called()

    @patch("paper_vault.ai.translate_title_abstract")
    def test_translates_new_entry(self, mock_translate) -> None:
        mock_translate.return_value = {
            "title": "翻译标题",
            "abstract": "翻译摘要",
        }
        repo = MagicMock()
        # No existing translation
        repo.load_ai_data.return_value = {}
        record = MagicMock()
        record.fields = {"title": "Original Title", "abstract": "Original abstract."}
        repo.load.return_value = record

        results, errors = batch_translate(repo=repo, keys=["paper1"])

        assert len(results) == 1
        assert results[0]["key"] == "paper1"
        assert results[0].get("skipped") is None
        assert results[0]["translated_title"] == "翻译标题"
        assert results[0]["translated_abstract"] == "翻译摘要"
        assert len(errors) == 0
        mock_translate.assert_called_once_with(
            title="Original Title",
            abstract="Original abstract.",
            target_lang="zh",
        )

    def test_paper_not_found(self) -> None:
        repo = MagicMock()
        repo.load_ai_data.return_value = {}
        repo.load.return_value = None

        results, errors = batch_translate(repo=repo, keys=["paper1"])

        assert len(results) == 0
        assert len(errors) == 1
        assert errors[0]["key"] == "paper1"
        assert errors[0]["error"] == "Paper not found"

    def test_no_title_or_abstract(self) -> None:
        repo = MagicMock()
        repo.load_ai_data.return_value = {}
        record = MagicMock()
        record.fields = {}
        repo.load.return_value = record

        results, errors = batch_translate(repo=repo, keys=["paper1"])

        assert len(results) == 0
        assert len(errors) == 1
        assert errors[0]["key"] == "paper1"
        assert errors[0]["error"] == "Paper has no title or abstract"

    @patch("paper_vault.ai.translate_title_abstract")
    def test_partial_existing_translation_not_skipped(self, mock_translate) -> None:
        """A paper with only title translation (no abstract) should still be translated."""
        mock_translate.return_value = {
            "title": "新翻译标题",
            "abstract": "新翻译摘要",
        }
        repo = MagicMock()
        # Only title exists, missing abstract
        repo.load_ai_data.return_value = {
            "translate": {"result": {"title": "已有标题", "abstract": ""}}
        }
        record = MagicMock()
        record.fields = {"title": "Title", "abstract": "Abstract."}
        repo.load.return_value = record

        results, errors = batch_translate(repo=repo, keys=["paper1"])

        assert len(results) == 1
        assert results[0].get("skipped") is None
        mock_translate.assert_called_once()

    @patch("paper_vault.ai.translate_title_abstract")
    def test_api_error(self, mock_translate) -> None:
        mock_translate.side_effect = RuntimeError("API failed")
        repo = MagicMock()
        repo.load_ai_data.return_value = {}
        record = MagicMock()
        record.fields = {"title": "Title", "abstract": "Abstract."}
        repo.load.return_value = record

        results, errors = batch_translate(repo=repo, keys=["paper1"])

        assert len(results) == 0
        assert len(errors) == 1
        assert errors[0]["key"] == "paper1"
        assert "API failed" in errors[0]["error"]

    def test_mixed_keys(self) -> None:
        """Process multiple keys: some skipped, some translated, some errored."""
        repo = MagicMock()

        def load_ai_data_side_effect(key: str) -> dict:
            if key == "existing":
                return {"translate": {"result": {"title": "有", "abstract": "有"}}}
            return {}

        repo.load_ai_data.side_effect = load_ai_data_side_effect

        def load_side_effect(key: str):
            if key == "existing":
                return None  # should not be reached due to skip
            if key == "new":
                record = MagicMock()
                record.fields = {"title": "Title", "abstract": "Abstract."}
                return record
            if key == "missing":
                return None
            return None

        repo.load.side_effect = load_side_effect

        with patch("paper_vault.ai.translate_title_abstract") as mock_translate:
            mock_translate.return_value = {
                "title": "翻译标题",
                "abstract": "翻译摘要",
            }
            results, errors = batch_translate(repo=repo, keys=["existing", "new", "missing"])

        assert len(results) == 2
        assert results[0]["key"] == "existing"
        assert results[0]["skipped"] is True
        assert results[1]["key"] == "new"
        assert results[1].get("skipped") is None

        assert len(errors) == 1
        assert errors[0]["key"] == "missing"
        assert errors[0]["error"] == "Paper not found"
