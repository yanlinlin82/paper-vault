"""Shared HTTP client with retry logic for Paper Vault.

Provides JSON/XML fetching with automatic retry on rate limits (429)
and transient network errors, using exponential backoff.

Usage::

    from paper_vault.http_client import fetch_json, fetch_xml

    data = fetch_json("https://api.crossref.org/works/10.1000/test")
    xml_text = fetch_xml("https://export.arxiv.org/oai2?verb=GetRecord")
"""

from __future__ import annotations

import json
import logging
import time
import urllib.error
import urllib.request
from typing import Any

from .constants import USER_AGENT

logger = logging.getLogger(__name__)

_RETRY_DELAYS = [1, 2, 4, 8]  # seconds, for 429/503 responses

# Upper bound for a JSON/XML response body. Metadata APIs answer in kilobytes;
# this only rejects a hostile or broken endpoint before it exhausts memory.
MAX_RESPONSE_BYTES = 8 * 1024 * 1024

# 429 = rate limited; 503 = server busy / S3 SlowDown
_RETRYABLE_STATUS = (429, 503)


def fetch_json(url: str, *, retries: int | None = None) -> dict[str, Any]:
    """Fetch a JSON response from *url* with retry on 429/network errors.

    *retries* caps the number of attempts for callers where a slow
    enhancement (an optional OA lookup) must not stall the main action.
    """
    return _fetch_with_retry(url, parser="json", retries=retries)


def fetch_xml(url: str, *, retries: int | None = None) -> str:
    """Fetch an XML response from *url* with retry on 429/network errors."""
    return _fetch_with_retry(url, parser="xml", retries=retries)


def _retry_after_seconds(exc: urllib.error.HTTPError) -> int | None:
    """Return the ``Retry-After`` value in seconds (capped at 15), or ``None``."""
    value = exc.headers.get("Retry-After") if exc.headers else None
    if not value:
        return None
    try:
        return min(int(value), 15)
    except ValueError:
        return None


def _fetch_with_retry(
    url: str,
    parser: str = "json",
    retries: int | None = None,
) -> dict[str, Any] | str:
    """Fetch *url* with automatic retry on 429 (rate limit) and 503 (S3 SlowDown).

    Uses exponential backoff (1s, 2s, 4s).  If the response includes a
    ``Retry-After`` header, that value is used instead (capped at 15s).

    *retries* caps the number of attempts, so a caller for which the fetch is
    an optional enhancement can spend a single round-trip (see
    ``oa_sources``); ``None`` keeps the full budget.

    The wait is applied only when another attempt follows, so the delay can
    never become negative even when the server asks to retry sooner than the
    current backoff step.
    """
    last_exc: Exception | None = None
    delays = _RETRY_DELAYS[: max(1, retries)] if retries else _RETRY_DELAYS
    attempts = len(delays)

    for attempt, delay in enumerate(delays):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read(MAX_RESPONSE_BYTES + 1)
                if len(raw) > MAX_RESPONSE_BYTES:
                    raise ValueError(
                        f"Response from {url.split('?')[0]} exceeds "
                        f"{MAX_RESPONSE_BYTES} bytes"
                    )
                data = raw.decode("utf-8")
                if parser == "xml":
                    return data
                return json.loads(data)
        except urllib.error.HTTPError as exc:
            last_exc = exc
            if exc.code not in _RETRYABLE_STATUS:
                raise
            wait = _retry_after_seconds(exc)
            if wait is None:
                wait = delay
            logger.info(
                "Rate limited or server busy (HTTP %s) on %s, retrying in %ds (attempt %d/%d)",
                exc.code,
                url.split("?")[0],
                wait,
                attempt + 1,
                attempts,
            )
            if attempt + 1 < attempts:
                time.sleep(wait)
            continue
        except (urllib.error.URLError, OSError) as exc:
            last_exc = exc
            logger.info(
                "Network error on %s, retrying in %ds (attempt %d/%d): %s",
                url.split("?")[0],
                delay,
                attempt + 1,
                attempts,
                exc,
            )
            if attempt + 1 < attempts:
                time.sleep(delay)
            continue

    raise urllib.error.HTTPError(
        url=url,
        code=429,
        msg="Rate limited after all retries"
        if isinstance(last_exc, urllib.error.HTTPError)
        and last_exc.code in _RETRYABLE_STATUS
        else "Request failed",
        hdrs={},
        fp=None,
    ) from last_exc
