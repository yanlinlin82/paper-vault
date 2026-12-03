"""Tests for the shared HTTP client retry logic."""

from __future__ import annotations

import urllib.error
from email.message import Message
from unittest.mock import patch

import pytest

from paper_vault import http_client


class _Response:
    """Minimal context-manager stand-in for ``urlopen``'s response."""

    def __init__(self, body: bytes) -> None:
        self._body = body

    def read(self, size: int = -1) -> bytes:
        if size < 0:
            return self._body
        return self._body[:size]

    def __enter__(self) -> _Response:
        return self

    def __exit__(self, *exc) -> bool:
        return False


def _http_error(code: int, retry_after: str | None = None) -> urllib.error.HTTPError:
    headers = Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError("https://example.com", code, "error", headers, None)


class TestRetryAfter:
    """``Retry-After`` handling must never produce a negative sleep."""

    def test_short_retry_after_never_sleeps_negative(self) -> None:
        # Retry-After: 0 asks for less than the normal backoff.  The old
        # implementation computed sleep(wait - delay) == -1 and raised
        # ValueError, turning a recoverable 429 into a hard failure.
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=[_http_error(429, "0"), _Response(b'{"ok": true}')],
            ),
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            assert http_client.fetch_json("https://example.com") == {"ok": True}

        assert sleep.call_args_list
        assert all(call.args[0] >= 0 for call in sleep.call_args_list)

    def test_retry_after_is_honoured_when_larger(self) -> None:
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=[_http_error(503, "5"), _Response(b"<x/>")],
            ),
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            assert http_client.fetch_xml("https://example.com") == "<x/>"

        assert [call.args[0] for call in sleep.call_args_list] == [5]


class TestRetryExhaustion:
    def test_gives_up_after_all_attempts(self) -> None:
        errors = [_http_error(429) for _ in http_client._RETRY_DELAYS]
        with (
            patch("paper_vault.http_client.urllib.request.urlopen", side_effect=errors),
            patch("paper_vault.http_client.time.sleep"),
        ):
            with pytest.raises(urllib.error.HTTPError) as excinfo:
                http_client.fetch_json("https://example.com")

        assert excinfo.value.code == 429

    def test_non_retryable_status_raises_immediately(self) -> None:
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=_http_error(404),
            ) as urlopen,
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            with pytest.raises(urllib.error.HTTPError) as excinfo:
                http_client.fetch_json("https://example.com")

        assert excinfo.value.code == 404
        assert urlopen.call_count == 1
        sleep.assert_not_called()

    def test_network_error_is_retried(self) -> None:
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=[
                    urllib.error.URLError("boom"),
                    _Response(b'{"ok": true}'),
                ],
            ),
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            assert http_client.fetch_json("https://example.com") == {"ok": True}

        assert [call.args[0] for call in sleep.call_args_list] == [1]


class TestRetryBudget:
    """A caller can cap the attempts when the fetch is only an enhancement."""

    def test_single_attempt_when_retries_is_one(self) -> None:
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=_http_error(503),
            ) as urlopen,
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            with pytest.raises(urllib.error.HTTPError):
                http_client.fetch_json("https://example.com", retries=1)

        assert urlopen.call_count == 1
        sleep.assert_not_called()

    def test_two_attempts_when_retries_is_two(self) -> None:
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=[
                    _http_error(429),
                    _Response(b'{"ok": true}'),
                ],
            ) as urlopen,
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            assert http_client.fetch_json("https://example.com", retries=2) == {
                "ok": True
            }

        assert urlopen.call_count == 2
        assert [call.args[0] for call in sleep.call_args_list] == [1]

    def test_retries_beyond_the_backoff_list_is_capped(self) -> None:
        """Asking for more attempts than configured cannot sleep forever."""
        errors = [_http_error(429) for _ in range(len(http_client._RETRY_DELAYS) + 5)]
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen", side_effect=errors
            ) as urlopen,
            patch("paper_vault.http_client.time.sleep"),
        ):
            with pytest.raises(urllib.error.HTTPError):
                http_client.fetch_json("https://example.com", retries=99)

        assert urlopen.call_count == len(http_client._RETRY_DELAYS)

    def test_retry_after_still_honoured_with_a_cap(self) -> None:
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=[_http_error(429, "7"), _Response(b"<x/>")],
            ),
            patch("paper_vault.http_client.time.sleep") as sleep,
        ):
            assert http_client.fetch_xml("https://example.com", retries=2) == "<x/>"

        assert [call.args[0] for call in sleep.call_args_list] == [7]


class TestResponseSizeCap:
    def test_oversized_response_is_rejected(self) -> None:
        oversized = b"x" * (http_client.MAX_RESPONSE_BYTES + 1)
        with (
            patch(
                "paper_vault.http_client.urllib.request.urlopen",
                side_effect=[_Response(oversized)],
            ),
            patch("paper_vault.http_client.time.sleep"),
        ):
            with pytest.raises(ValueError, match="exceeds"):
                http_client.fetch_json("https://example.com")
