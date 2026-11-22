"""Tests for the AI module (mocked API calls)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

import pytest
from fastapi.testclient import TestClient

from paper_vault.ai import (
    _call_deepseek,
    _check_quotes,
    batch_translate,
    chat_about_paper,
    check_config,
    get_fulltext_for_key,
    interpret_paper,
    summarize_paper,
    translate_title_abstract,
)
from paper_vault.api import app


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

class TestInterpretPaper:
    """Structured interpretation + follow-up suggestions."""

    @patch("paper_vault.ai._call_deepseek")
    def test_parses_json_response(self, mock_call) -> None:
        mock_call.return_value = json.dumps(
            {
                "interpretation": "# 解读\n\n## 背景\n...",
                "suggestions": ["创新点?", "为什么选X?"],
            }
        )
        result = interpret_paper("Title", "Abstract", "Full text")
        assert result["interpretation"] == "# 解读\n\n## 背景\n..."
        assert result["suggestions"] == ["创新点?", "为什么选X?"]

    @patch("paper_vault.ai._call_deepseek")
    def test_fallback_on_unparseable_response(self, mock_call) -> None:
        mock_call.return_value = "plain text answer"
        result = interpret_paper("Title", "Abstract")
        assert result["interpretation"] == "plain text answer"
        assert len(result["suggestions"]) == 4

    @patch("paper_vault.ai._call_deepseek")
    def test_detail_instruction_in_prompt(self, mock_call) -> None:
        mock_call.return_value = json.dumps({"interpretation": "x", "suggestions": []})
        interpret_paper("T", "A", detail="brief")
        system = mock_call.call_args.args[0][0]["content"]
        assert "concise" in system

    @patch("paper_vault.ai._call_deepseek")
    def test_filters_non_string_suggestions(self, mock_call) -> None:
        mock_call.return_value = json.dumps(
            {"interpretation": "ok", "suggestions": ["a", 42, None, "", "b"]}
        )
        result = interpret_paper("T", "A")
        assert result["suggestions"] == ["a", "b"]


class TestChatAboutPaper:
    """Intent-aware chat with full-text context and quote verification."""

    @patch("paper_vault.ai._call_deepseek")
    def test_returns_answer_dict(self, mock_call) -> None:
        mock_call.return_value = "好的"
        result = chat_about_paper("Title", "Abstract", [], "问题")
        assert result == {"answer": "好的", "warning": None}

    @patch("paper_vault.ai._call_deepseek")
    def test_paper_content_included(self, mock_call) -> None:
        mock_call.return_value = "x"
        chat_about_paper("Title", "Abstract", [], "q", content="FULLTEXT")
        messages = mock_call.call_args.args[0]
        joined = "\n".join(m["content"] for m in messages)
        assert "FULLTEXT" in joined
        assert "Abstract" in joined

    @patch("paper_vault.ai._call_deepseek")
    def test_rewrite_mode_injects_style_and_constraints(self, mock_call) -> None:
        mock_call.return_value = "rewritten"
        chat_about_paper(
            "T",
            "A",
            [],
            "写一段评论",
            mode="rewrite",
            style_examples=("样例1", "样例2"),
            constraints="缩减到 1/3",
        )
        joined = "\n".join(m["content"] for m in mock_call.call_args.args[0])
        assert "样例1" in joined
        assert "样例2" in joined
        assert "缩减到 1/3" in joined

    @patch("paper_vault.ai._call_deepseek")
    def test_strict_suffix_applied(self, mock_call) -> None:
        mock_call.return_value = "x"
        chat_about_paper("T", "A", [], "q", strict=True)
        system = mock_call.call_args.args[0][0]["content"]
        assert "Only answer based on the provided paper content" in system

    @patch("paper_vault.ai._call_deepseek")
    def test_history_capped(self, mock_call) -> None:
        mock_call.return_value = "x"
        history = [
            {"role": "user" if i % 2 == 0 else "assistant", "content": str(i)}
            for i in range(40)
        ]
        chat_about_paper("T", "A", history, "q")
        messages = mock_call.call_args.args[0]
        # 3 fixed (system/paper/ack) + capped history (<=12) + question
        assert len(messages) <= 3 + 12 + 1

    @patch("paper_vault.ai._call_deepseek")
    def test_verify_mode_flags_missing_quote(self, mock_call) -> None:
        mock_call.return_value = '模型声称"这段原文内容完全不存在于正文之中"'
        result = chat_about_paper(
            "T", "A", [], "q", mode="verify", content="真实的原文内容在这里"
        )
        assert result["warning"] is not None
        assert "这段原文内容完全不存在于正文之中" in result["warning"]

    @patch("paper_vault.ai._call_deepseek")
    def test_verify_mode_accepts_real_quote(self, mock_call) -> None:
        mock_call.return_value = '答案是"真实的原文内容在这里"。'
        result = chat_about_paper(
            "T", "A", [], "q", mode="verify", content="真实的原文内容在这里"
        )
        assert result["warning"] is None

    @patch("paper_vault.ai._call_deepseek")
    def test_images_become_content_blocks(self, mock_call) -> None:
        """Images are attached to the final user message as OpenAI content blocks."""
        mock_call.return_value = "看到了"
        images = [
            {"mime": "image/png", "data": "QUJD"},
            {"mime": "image/webp", "data": "REVG"},
        ]
        chat_about_paper("T", "A", [], "图中是什么?", images=images)
        last = mock_call.call_args.args[0][-1]
        assert last["role"] == "user"
        assert isinstance(last["content"], list)
        assert last["content"][0] == {"type": "text", "text": "图中是什么?"}
        assert last["content"][1] == {
            "type": "image_url",
            "image_url": {"url": "data:image/png;base64,QUJD"},
        }
        assert last["content"][2]["image_url"]["url"] == "data:image/webp;base64,REVG"

    @patch("paper_vault.ai._call_deepseek")
    def test_images_rejects_unsupported_mime(self, mock_call) -> None:
        with pytest.raises(ValueError, match="Unsupported image type"):
            chat_about_paper(
                "T", "A", [], "q", images=[{"mime": "image/bmp", "data": "xx"}]
            )

    @patch("paper_vault.ai._call_deepseek")
    def test_without_images_content_stays_string(self, mock_call) -> None:
        mock_call.return_value = "x"
        chat_about_paper("T", "A", [], "q")
        last = mock_call.call_args.args[0][-1]
        assert last["content"] == "q"


class TestGetFulltextForKey:
    """PDF full-text extraction with per-file cache."""

    def test_no_pdf_returns_empty(self) -> None:
        repo = MagicMock()
        repo.files_dir.return_value = MagicMock()
        with patch("paper_vault.ai.find_pdf_file", return_value=None):
            assert get_fulltext_for_key(repo, "k1") == ""

    def test_extracts_and_caches(self, tmp_path) -> None:
        pdf = tmp_path / "paper.pdf"
        pdf.write_bytes(b"dummy")
        repo = MagicMock()
        with (
            patch("paper_vault.ai.find_pdf_file", return_value=pdf),
            patch(
                "paper_vault.ai.extract_text_from_pdf", return_value="TEXT"
            ) as mock_extract,
        ):
            assert get_fulltext_for_key(repo, "k1") == "TEXT"
            assert get_fulltext_for_key(repo, "k1") == "TEXT"
        mock_extract.assert_called_once()

    def test_invalid_key_returns_empty(self) -> None:
        repo = MagicMock()
        repo.files_dir.side_effect = ValueError("bad key")
        assert get_fulltext_for_key(repo, "bad/key") == ""


class TestAiEndpoints:
    """New AI endpoints wired into the FastAPI app."""

    def test_interpret_endpoint(self) -> None:
        repo = MagicMock()
        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch(
                "paper_vault.ai_routes.get_fulltext_for_key", return_value="FULL"
            ),
            patch(
                "paper_vault.ai_routes.interpret_paper",
                return_value={"interpretation": "I", "suggestions": ["S1"]},
            ) as mock_interpret,
        ):
            client = TestClient(app)
            resp = client.post(
                "/api/ai/interpret",
                json={"key": "k1", "title": "T", "abstract": "A"},
            )
        assert resp.status_code == 200
        data = resp.json()
        assert data["interpretation"] == "I"
        assert data["suggestions"] == ["S1"]
        mock_interpret.assert_called_once()
        saved = repo.save_ai_data.call_args.args[1]["interpret"]
        assert saved["interpretation"] == "I"

    def test_chat_endpoint_forwards_mode_and_content(self) -> None:
        repo = MagicMock()
        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.ai_routes.get_fulltext_for_key", return_value="FULL"),
            patch(
                "paper_vault.ai_routes.chat_about_paper",
                return_value={"answer": "A", "warning": None},
            ) as mock_chat,
        ):
            client = TestClient(app)
            resp = client.post(
                "/api/ai/chat",
                json={
                    "key": "k1",
                    "title": "T",
                    "question": "q",
                    "mode": "rewrite",
                    "strict": True,
                    "style_examples": ["ex"],
                    "constraints": "短一点",
                },
            )
        assert resp.status_code == 200
        assert resp.json() == {"answer": "A", "warning": None}
        assert mock_chat.call_args.kwargs["mode"] == "rewrite"
        assert mock_chat.call_args.kwargs["strict"] is True
        assert mock_chat.call_args.kwargs["content"] == "FULL"
        assert mock_chat.call_args.kwargs["style_examples"] == ("ex",)
        assert mock_chat.call_args.kwargs["constraints"] == "短一点"

    def test_chat_endpoint_backward_compatible(self) -> None:
        """Requests without the new fields still work."""
        repo = MagicMock()
        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.ai_routes.get_fulltext_for_key", return_value=""),
            patch(
                "paper_vault.ai_routes.chat_about_paper",
                return_value={"answer": "A", "warning": None},
            ) as mock_chat,
        ):
            client = TestClient(app)
            resp = client.post(
                "/api/ai/chat", json={"key": "k1", "title": "T", "question": "q"}
            )
        assert resp.status_code == 200
        assert mock_chat.call_args.kwargs["mode"] == "free"
        assert mock_chat.call_args.kwargs["strict"] is False

    def test_chat_endpoint_forwards_images(self) -> None:
        repo = MagicMock()
        images = [{"mime": "image/png", "data": "QUJD"}]
        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.ai_routes.get_fulltext_for_key", return_value=""),
            patch(
                "paper_vault.ai_routes.chat_about_paper",
                return_value={"answer": "A", "warning": None},
            ) as mock_chat,
        ):
            client = TestClient(app)
            resp = client.post(
                "/api/ai/chat",
                json={"key": "k1", "title": "T", "question": "q", "images": images},
            )
        assert resp.status_code == 200
        assert mock_chat.call_args.kwargs["images"] == images

    def test_chat_endpoint_without_images_passes_none(self) -> None:
        repo = MagicMock()
        with (
            patch("paper_vault.api.get_repo", return_value=repo),
            patch("paper_vault.ai_routes.get_fulltext_for_key", return_value=""),
            patch(
                "paper_vault.ai_routes.chat_about_paper",
                return_value={"answer": "A", "warning": None},
            ) as mock_chat,
        ):
            client = TestClient(app)
            resp = client.post(
                "/api/ai/chat", json={"key": "k1", "title": "T", "question": "q"}
            )
        assert resp.status_code == 200
        assert mock_chat.call_args.kwargs["images"] is None

    def test_chat_save_endpoint(self) -> None:
        repo = MagicMock()
        with patch("paper_vault.api.get_repo", return_value=repo):
            client = TestClient(app)
            resp = client.post(
                "/api/ai/chat/save",
                json={
                    "key": "k1",
                    "messages": [{"role": "user", "content": "hi"}],
                    "strict": True,
                },
            )
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}
        saved = repo.save_ai_data.call_args.args[1]["chat"]
        assert saved["messages"] == [{"role": "user", "content": "hi"}]
        assert saved["strict"] is True
        assert "updated_at" in saved


class TestBatchTranslateMixedKeys:
    """Batch translation over multiple keys (skipped / translated / errored)."""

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


class TestQuoteVerification:
    def test_curly_quotes_are_checked(self) -> None:
        answer = "He said “this passage is entirely absent” here."

        missing = _check_quotes(answer, "something else entirely")

        assert len(missing) == 1


class TestDeepSeekRetry:
    @patch("paper_vault.ai.time.sleep")
    @patch("paper_vault.ai.urllib.request.urlopen")
    def test_retries_on_rate_limit(self, mock_urlopen, mock_sleep) -> None:
        error = HTTPError("https://api.deepseek.com", 429, "rate limited", {}, None)
        response = MagicMock()
        response.read.return_value = json.dumps(
            {"choices": [{"message": {"content": "ok"}}]}
        ).encode("utf-8")
        response.__enter__.return_value = response
        mock_urlopen.side_effect = [error, response]

        config = SimpleNamespace(api_key="k", model="m", max_context_chars=100)
        with patch("paper_vault.ai._get_config", return_value=config):
            answer = _call_deepseek([{"role": "user", "content": "hi"}])

        assert answer == "ok"
        assert mock_urlopen.call_count == 2
        mock_sleep.assert_called_once()

    @patch("paper_vault.ai.time.sleep")
    @patch("paper_vault.ai.urllib.request.urlopen")
    def test_retry_network_error_becomes_runtime_error(
        self, mock_urlopen, mock_sleep
    ) -> None:
        rate_limited = HTTPError("https://api.deepseek.com", 429, "rate", {}, None)
        mock_urlopen.side_effect = [rate_limited, URLError("connection dropped")]

        config = SimpleNamespace(api_key="k", model="m", max_context_chars=100)
        with patch("paper_vault.ai._get_config", return_value=config):
            with pytest.raises(RuntimeError, match="request failed"):
                _call_deepseek([{"role": "user", "content": "hi"}])
