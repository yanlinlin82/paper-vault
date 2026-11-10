"""PMC Cloud Service (AWS S3) access for PMC full-text retrieval.

As of August 2026 the legacy PMC Article Datasets distribution services
(FTP Service files, the PMC OA Web Service API, and the legacy Cloud
Service files on AWS) are no longer available. They are replaced by the
PMC Cloud Service: a world-readable S3 bucket organised by article
version::

    s3://pmc-oa-opendata/PMC12855588.1/PMC12855588.1.pdf
    s3://pmc-oa-opendata/metadata/PMC12855588.1.json

The bucket can be read anonymously over HTTPS (no AWS account required).
Requests are paced locally (see :func:`throttle`) and retried on 429/503
responses so batch downloads do not trip the bucket's rate limiting.
See https://pmc.ncbi.nlm.nih.gov/tools/pmcaws/ for full documentation.
"""

from __future__ import annotations

import logging
import re
import threading
import time
import urllib.error
import xml.etree.ElementTree as ET
from typing import Any

from paper_vault import http_client

logger = logging.getLogger(__name__)


class PmcCloudUnavailableError(RuntimeError):
    """Raised when PMC Cloud Service cannot answer (as opposed to a 404)."""

PMC_S3_BASE = "https://pmc-oa-opendata.s3.amazonaws.com"
PMC_S3_PREFIX = "s3://pmc-oa-opendata/"

# Minimum interval between PMC Cloud Service requests. The bucket reports
# rate limiting with HTTP 503 (SlowDown); pacing requests locally avoids
# triggering it during batch downloads.
MIN_REQUEST_INTERVAL = 0.2  # seconds
_last_request_time = 0.0
_throttle_lock = threading.Lock()

# Matches a CommonPrefix like "PMC12855588.1/" from the S3 list API.
_PREFIX_RE = re.compile(r"^PMC(\d+)\.(\d+)/$")


def throttle() -> None:
    """Enforce a minimum interval between PMC Cloud Service requests.

    Call before issuing a request to the bucket; concurrent callers are
    serialised so the pacing holds under parallel downloads.
    """
    global _last_request_time
    with _throttle_lock:
        now = time.monotonic()
        wait = MIN_REQUEST_INTERVAL - (now - _last_request_time)
        if wait > 0:
            time.sleep(wait)
        _last_request_time = time.monotonic()


def resolve_pdf_url(pmcid: str) -> str | None:
    """Return the HTTPS URL of the article PDF in the PMC Cloud Service.

    Articles are stored under ``PMC<accession>.<version>/`` prefixes. The
    JSON metadata object for version 1 is tried first; when it is missing
    (multi-version articles without a version 1, or network hiccups), the
    S3 list API is used to discover the available versions.

    Returns ``None`` when the article is not in the dataset or has no PDF.
    """
    accession = pmcid.replace("PMC", "").strip()
    if not accession.isdigit():
        logger.warning("Invalid PMCID %r", pmcid)
        return None

    meta = _fetch_metadata(accession, version=1)
    if meta is None:
        for version in _list_versions(accession):
            if version == 1:
                continue
            meta = _fetch_metadata(accession, version=version)
            if meta is not None:
                break

    if meta is None:
        logger.info("PMC%s not found in PMC Cloud Service", accession)
        return None

    pdf_url = (meta.get("pdf_url") or "").strip()
    if not pdf_url:
        logger.info("PMC%s has no PDF in PMC Cloud Service", accession)
        return None
    return _s3_url_to_https(pdf_url)


def _fetch_metadata(accession: str, version: int) -> dict[str, Any] | None:
    """Fetch the JSON metadata object for one article version.

    Returns ``None`` when the object does not exist or cannot be parsed.
    """
    url = f"{PMC_S3_BASE}/metadata/PMC{accession}.{version}.json"
    throttle()
    try:
        return http_client.fetch_json(url)
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            return None
        logger.warning(
            "PMC Cloud Service metadata fetch failed (HTTP %s): %s", exc.code, url
        )
        raise PmcCloudUnavailableError(f"HTTP {exc.code} for {url}") from exc
    except (urllib.error.URLError, OSError, ValueError) as exc:
        logger.warning("PMC Cloud Service metadata fetch failed for %s: %s", url, exc)
        raise PmcCloudUnavailableError(str(exc)) from exc


def _list_versions(accession: str) -> list[int]:
    """List the available version numbers for an accession ID via S3 list API."""
    url = f"{PMC_S3_BASE}/?list-type=2&prefix=PMC{accession}.&delimiter=%2F"
    throttle()
    try:
        body = http_client.fetch_xml(url)
    except (urllib.error.HTTPError, urllib.error.URLError, OSError) as exc:
        logger.warning(
            "PMC Cloud Service version listing failed for PMC%s: %s", accession, exc
        )
        return []

    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        logger.warning(
            "PMC Cloud Service returned invalid XML for version listing of PMC%s",
            accession,
        )
        return []

    ns = {"s3": "http://s3.amazonaws.com/doc/2006-03-01/"}
    versions: list[int] = []
    for prefix_el in root.findall(".//s3:CommonPrefixes/s3:Prefix", ns):
        m = _PREFIX_RE.match(prefix_el.text or "")
        if m and m.group(1) == accession:
            versions.append(int(m.group(2)))
    return sorted(versions)


def _s3_url_to_https(url: str) -> str:
    """Convert a ``s3://pmc-oa-opendata/...`` URL to an anonymous HTTPS URL."""
    if url.startswith(PMC_S3_PREFIX):
        return f"{PMC_S3_BASE}/{url[len(PMC_S3_PREFIX):]}"
    return url
