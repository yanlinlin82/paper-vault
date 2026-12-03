from __future__ import annotations

import logging
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

from paper_vault import http_client, pmc_cloud
from paper_vault.bibtex import BibEntry
from paper_vault.constants import USER_AGENT
from paper_vault.oa_sources import find_oa_copies

logger = logging.getLogger(__name__)

# 429 = rate limited; 503 = server busy / S3 SlowDown
_RETRYABLE_STATUS = (429, 503)
_RETRY_DELAYS = (1, 2, 4)  # seconds, exponential backoff

# Completeness checks for downloaded PDFs. A connection that drops mid-transfer
# can still deliver more than any error page; writing that body would store a
# PDF that no reader can open.
_PDF_HEADER = b"%PDF-"
_PDF_TRAILER = b"%%EOF"
_PDF_HEADER_SCAN = 1024  # readers tolerate junk before the %PDF- header
_PDF_TRAILER_SCAN = 4096  # %%EOF may be followed by a little trailing junk

# Reject implausibly large downloads before buffering them in memory.
MAX_PDF_BYTES = 200 * 1024 * 1024

# Cookies captured from the Electron auth window after the user signs in.
# Keyed by the domain the cookies belong to; applied to matching download
# URLs on subsequent attempts. In-memory only: session cookies naturally
# expire when the app restarts.
_auth_cookies: dict[str, list[dict[str, Any]]] = {}
_auth_cookies_lock = threading.Lock()

# PMID -> PMCID cache from the NCBI ID converter. PMIDs and PMCIDs are
# different identifier systems; converting once per PMID avoids repeated
# network calls (and NCBI rate limits) during batch downloads.
_PMID_CONVERT_URL = (
    "https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/v1.0/"
    "?ids={pmid}&format=json&tool=papervault&email=paper-vault%40example.com"
)
_PMID_CONVERT_INTERVAL = 0.4  # seconds (~2.5 req/s, NCBI allows ~3 req/s)
_pmid_cache: dict[str, str] = {}
_pmid_lock = threading.Lock()
_last_pmid_convert = 0.0


def _convert_pmid_to_pmc(pmid: str) -> str:
    """Convert a PMID to a numeric PMCID via the NCBI ID converter.

    Returns "" when the PMID has no PMC counterpart or the lookup fails
    (network error, rate limit). Results are cached per PMID and requests
    are paced to respect NCBI's rate limits.
    """
    global _last_pmid_convert
    with _pmid_lock:
        if pmid in _pmid_cache:
            return _pmid_cache[pmid]
        wait = _PMID_CONVERT_INTERVAL - (time.monotonic() - _last_pmid_convert)
        if wait > 0:
            time.sleep(wait)
        _last_pmid_convert = time.monotonic()
    try:
        data = http_client.fetch_json(_PMID_CONVERT_URL.format(pmid=pmid))
    except (urllib.error.HTTPError, urllib.error.URLError, OSError, ValueError):
        return ""
    pmcid = ""
    for rec in data.get("records") or []:
        if str(rec.get("pmid", "")) == pmid:
            pmcid = (rec.get("pmcid") or "").replace("PMC", "")
            break
    if pmcid:
        with _pmid_lock:
            _pmid_cache[pmid] = pmcid
    return pmcid


def set_download_cookies(url: str, cookies: list[dict[str, Any]]) -> None:
    """Store cookies for *url*'s domain, to be sent on later download attempts.

    ``cookies`` are the raw cookie records returned by the Electron session
    (``name``/``value``/``domain``/``path``/``secure``). Only non-empty
    name/value pairs are kept, and the leading ``.`` of the domain is
    stripped so sub-domain matching works.
    """
    domain = (urlparse(url).hostname or "").lower()
    if not domain:
        return
    normalized = [
        {
            "name": c.get("name", ""),
            "value": c.get("value", ""),
            "domain": (c.get("domain") or "").lstrip(".").lower(),
            "path": c.get("path") or "/",
            "secure": bool(c.get("secure")),
        }
        for c in cookies
        if c.get("name") and c.get("value") is not None
    ]
    with _auth_cookies_lock:
        _auth_cookies[domain] = normalized


def clear_download_cookies() -> None:
    """Drop all stored auth cookies (used by tests and the API)."""
    with _auth_cookies_lock:
        _auth_cookies.clear()


def _cookie_header(url: str) -> str:
    """Build a ``Cookie`` header for *url* from the stored auth cookies.

    A cookie applies when its domain matches the request host or is a
    parent domain of it. Secure cookies are only sent over HTTPS.
    """
    try:
        parsed = urlparse(url)
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower()
    if not host:
        return ""
    is_https = parsed.scheme == "https"
    parts: list[str] = []
    with _auth_cookies_lock:
        for cookies in _auth_cookies.values():
            for c in cookies:
                domain = c.get("domain") or ""
                if domain and (host == domain or host.endswith("." + domain)):
                    if c.get("secure") and not is_https:
                        continue
                    parts.append(f"{c['name']}={c['value']}")
    return "; ".join(parts)


# 3xx codes handled manually in try_download so that the Cookie header is
# recomputed for every hop (login cookies live on the final publisher domain,
# not on the DOI domain we usually start from).
_REDIRECT_STATUS = (301, 302, 303, 307, 308)
_MAX_REDIRECTS = 6


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Redirect handler that never follows redirects (we do it manually)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _open(req: urllib.request.Request, timeout: int = 60):
    """Thin wrapper around the no-redirect opener (patchable in tests)."""
    return _opener.open(req, timeout=timeout)


def _make_request(url: str) -> urllib.request.Request:
    """Build a request for *url*, attaching any auth cookies for its domain."""
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/pdf, */*",
    }
    cookie_header = _cookie_header(url)
    if cookie_header:
        headers["Cookie"] = cookie_header
    return urllib.request.Request(url, headers=headers)


def detect_sources(entry: BibEntry) -> list[dict[str, str]]:
    """Return download candidates ordered by likelihood of success.

    Each candidate has keys: ``url``, ``label``, ``source``.
    """
    doi = (entry.fields.get("doi") or "").strip()
    sources: list[dict[str, str]] = []

    # 1. arXiv -------------------------------------------------------------
    eprint = (entry.fields.get("eprint") or "").strip()
    archive = (entry.fields.get("archiveprefix") or "").strip().lower()
    if eprint and archive == "arxiv":
        sources.append(
            {
                "url": f"https://arxiv.org/pdf/{eprint}.pdf",
                "label": "arXiv",
                "source": "arxiv",
            }
        )
    elif doi.startswith("10.48550/"):
        arxiv_id = doi.replace("10.48550/arXiv.", "").replace("10.48550/arxiv.", "")
        if arxiv_id:
            sources.append(
                {
                    "url": f"https://arxiv.org/pdf/{arxiv_id}.pdf",
                    "label": "arXiv",
                    "source": "arxiv",
                }
            )

    # 2. PMC ----------------------------------------------------------------
    pmc_id = _pmc_id(entry)
    if pmc_id:
        # PMC Cloud Service (AWS S3); most articles are version 1. The real
        # version is resolved at download time (see download_pmc_pdf).
        sources.append(
            {
                "url": f"{pmc_cloud.PMC_S3_BASE}/PMC{pmc_id}.1/PMC{pmc_id}.1.pdf",
                "label": "PubMed Central (Cloud Service)",
                "source": "pmc",
            }
        )

    # 3. bioRxiv / medRxiv -------------------------------------------------
    if doi.startswith("10.1101/") or doi.startswith("10.64898/"):
        sources.append(
            {
                "url": f"https://www.biorxiv.org/content/{doi}.pdf",
                "label": "bioRxiv",
                "source": "biorxiv",
            }
        )
        sources.append(
            {
                "url": f"https://www.medrxiv.org/content/{doi}.pdf",
                "label": "medRxiv",
                "source": "medrxiv",
            }
        )

    # 4. CrossRef content-negotiation --------------------------------------
    if doi:
        sources.append(
            {
                "url": f"https://doi.org/{doi}",
                "label": "DOI",
                "source": "crossref",
            }
        )

    # 5. URL from metadata -------------------------------------------------
    url_field = (entry.fields.get("url") or "").strip()
    if url_field and url_field.lower().endswith(".pdf"):
        sources.append(
            {
                "url": url_field,
                "label": "URL (metadata)",
                "source": "url",
            }
        )

    return sources


def _pmc_id(entry: BibEntry) -> str:
    """Return the numeric PMC accession ID from a BibEntry, or "" if unknown.

    Uses the ``pmc`` field when present; otherwise converts the ``pmid``
    via the NCBI ID converter (PMIDs and PMCIDs are different systems —
    treating a PMID as a PMCID yields a non-existent object).
    """
    pmc = (entry.fields.get("pmcid") or entry.fields.get("pmc") or "").strip()
    if pmc:
        return pmc.replace("PMC", "")
    pmid = (entry.fields.get("pmid") or "").strip()
    if not pmid:
        return ""
    return _convert_pmid_to_pmc(pmid)


def download_pmc_pdf(pmcid: str, target_dir: Path) -> tuple[bool, str | None]:
    """Download a PMC article PDF via the PMC Cloud Service (AWS S3).

    The dataset is organised by article version, so the PDF URL is resolved
    from the versioned JSON metadata object first (see ``pmc_cloud``).
    """
    try:
        pdf_url = pmc_cloud.resolve_pdf_url(pmcid)
    except pmc_cloud.PmcCloudUnavailableError as exc:
        return (False, f"PMC Cloud Service unavailable: {exc}")
    if pdf_url is None:
        return (False, "Not found in PMC Cloud Service (or no PDF)")
    pmc_cloud.throttle()
    return try_download(pdf_url, target_dir)


def _content_length(headers: Any) -> int | None:
    """Return the declared body length, or None when absent or malformed."""
    raw = headers.get("Content-Length") if headers else None
    try:
        return int(raw) if raw is not None else None
    except (TypeError, ValueError):
        return None


def _validate_pdf(data: bytes, declared_length: int | None) -> str | None:
    """Return an error message when *data* is not a complete PDF, else None."""
    if declared_length is not None and len(data) != declared_length:
        return f"Truncated download ({len(data)} of {declared_length} bytes)"
    if _PDF_HEADER not in data[:_PDF_HEADER_SCAN]:
        return "Not a valid PDF (missing %PDF header)"
    if _PDF_TRAILER not in data[-_PDF_TRAILER_SCAN:]:
        return "Not a valid PDF (truncated: missing %%EOF trailer)"
    return None


def try_download(
    url: str,
    target_dir: Path,
    filename: str | None = None,
) -> tuple[bool, str | None]:
    """Download a PDF from *url* into *target_dir*.

    Returns ``(ok, path_or_error)``.

    If auth is required, returns ``(False, "auth_required:{url}")``
    so the caller knows which URL to open for authentication.
    """
    target_dir.mkdir(parents=True, exist_ok=True)

    if filename is None:
        fname = url.split("/")[-1].split("?")[0]
        if not fname.endswith(".pdf"):
            fname = url.replace("https://", "").replace("/", "_") + ".pdf"
    else:
        fname = filename

    target = target_dir / fname

    # Follow redirects manually (up to _MAX_REDIRECTS hops) so the Cookie
    # header is recomputed for each hop. DOI URLs redirect to the publisher
    # domain, and the login cookies live there, not on doi.org.
    current_url = url
    for _ in range(_MAX_REDIRECTS):
        req = _make_request(current_url)

        attempts = len(_RETRY_DELAYS) + 1
        for attempt in range(attempts):
            try:
                with _open(req, timeout=60) as resp:
                    ct = (resp.headers.get("Content-Type") or "").lower()
                    # S3-hosted objects (e.g. the PMC Cloud Service) report PDFs as
                    # binary/octet-stream, so treat those as acceptable.
                    is_binary = ct in ("application/octet-stream", "binary/octet-stream")
                    if resp.status == 200 and "pdf" not in ct and not is_binary:
                        return (False, f"Not a PDF (Content-Type: {ct})")

                    data = resp.read(MAX_PDF_BYTES + 1)
                    if len(data) > MAX_PDF_BYTES:
                        return (False, f"PDF too large (> {MAX_PDF_BYTES} bytes)")
                    if len(data) < 200:
                        return (False, "File too small (likely an error page)")

                    declared = _content_length(resp.headers)
                    if declared is not None and declared > MAX_PDF_BYTES:
                        return (False, f"PDF too large ({declared} bytes)")

                    error = _validate_pdf(data, declared)
                    if error:
                        logger.warning(
                            "Rejected incomplete PDF from %s: %s", current_url, error
                        )
                        return (False, error)

                    target.write_bytes(data)
                    return (True, str(target))
            except urllib.error.HTTPError as exc:
                if exc.code in _REDIRECT_STATUS:
                    location = exc.headers.get("Location") if exc.headers else None
                    if not location:
                        return (False, f"HTTP {exc.code}: {exc.reason}")
                    next_url = urljoin(current_url, location)
                    if next_url == current_url:
                        return (False, f"HTTP {exc.code}: redirect loop")
                    current_url = next_url
                    break  # follow the redirect (outer loop recomputes cookies)
                if exc.code in (401, 403):
                    # Report the URL that actually demanded auth (after
                    # redirects) so the sign-in window opens the right site.
                    return (False, f"auth_required:{current_url}")
                if exc.code in _RETRYABLE_STATUS and attempt < len(_RETRY_DELAYS):
                    delay = _RETRY_DELAYS[attempt]
                    logger.info(
                        "Rate limited or server busy (HTTP %s) on %s, retrying in %ds",
                        exc.code,
                        current_url,
                        delay,
                    )
                    time.sleep(delay)
                    continue
                return (False, f"HTTP {exc.code}: {exc.reason}")
            except urllib.error.URLError as exc:
                return (False, f"Network error: {exc.reason}")
            except Exception as exc:
                return (False, f"Error: {exc}")
        else:
            # Retry attempts exhausted for this URL (no redirect occurred)
            return (False, "Error: download failed")

    return (False, "Error: too many redirects")


def _iter_candidates(entry: BibEntry) -> Iterator[dict[str, str]]:
    """Yield download candidates in the order they should be tried.

    Open-access copies are resolved lazily, right before the publisher
    landing page: the lookup costs a network round-trip, so it only runs
    once the sources encoded in the entry have all failed.
    """
    pmc_id = _pmc_id(entry)
    doi = (entry.fields.get("doi") or "").strip()
    seen: set[str] = set()

    def emit(candidate: dict[str, str]) -> dict[str, str] | None:
        key = candidate.get("pmcid") or candidate["url"]
        if not key or key in seen:
            return None
        seen.add(key)
        return candidate

    for src in detect_sources(entry):
        if src["source"] == "pmc":
            if pmc_id:
                candidate = emit({**src, "pmcid": pmc_id})
                if candidate:
                    yield candidate
            continue

        if src["source"] == "crossref" and doi:
            for copy in find_oa_copies(doi):
                candidate = emit(
                    {
                        "url": copy.url,
                        "label": copy.label,
                        "source": copy.source,
                        "version": copy.version,
                        "pmcid": copy.pmcid,
                    }
                )
                if candidate:
                    yield candidate

        candidate = emit(src)
        if candidate:
            yield candidate


def download_paper_pdf(entry: BibEntry, target_dir: Path) -> dict[str, Any]:
    """Try all known download sources for *entry*.

    Returns one of::

        {"status": "ok",  "files": [{"name": ..., "source": ..., "label": ...}], "message": ...}
        {"status": "auth_required", "auth_url": {...}, "message": ...}
        {"status": "error", "errors": [...], "message": ...}
    """
    sources = _iter_candidates(entry)
    preferred_auth_url: dict[str, str] | None = None
    errors: list[str] = []

    for src in sources:
        if src.get("pmcid"):
            ok, result = download_pmc_pdf(src["pmcid"], target_dir)
        else:
            ok, result = try_download(src["url"], target_dir)
        if ok:
            file_info = {
                "name": Path(result).name,
                "source": src["source"],
                "label": src["label"],
            }
            if src.get("version"):
                file_info["version"] = src["version"]
            return {
                "status": "ok",
                "files": [file_info],
                "message": f"Downloaded from {src['label']}",
            }
        if result and result.startswith("auth_required:"):
            # A repository 403 is not a sign-in we can offer; prefer the
            # publisher URL when one asks for authentication.
            if preferred_auth_url is None or src["source"] == "crossref":
                preferred_auth_url = {
                    "url": result.split(":", 1)[1],
                    "source": src["source"],
                    "label": src["label"],
                }
        errors.append(f"{src['label']}: {result or 'failed'}")

    if preferred_auth_url:
        return {
            "status": "auth_required",
            "auth_url": preferred_auth_url,
            "errors": errors,
            "message": (
                f"Authentication required – open {preferred_auth_url['label']} "
                "in the popup, then retry."
            ),
        }

    return {
        "status": "error",
        "files": [],
        "errors": errors,
        "message": "Could not download PDF from any source.",
    }
