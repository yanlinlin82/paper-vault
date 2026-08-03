from __future__ import annotations

import logging
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from paper_vault import pmc_cloud
from paper_vault.bibtex import BibEntry

logger = logging.getLogger(__name__)

USER_AGENT = "PaperVault/0.1.0 (mailto:paper-vault@example.com)"

# 429 = rate limited; 503 = server busy / S3 SlowDown
_RETRYABLE_STATUS = (429, 503)
_RETRY_DELAYS = (1, 2, 4)  # seconds, exponential backoff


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
    """Return the numeric PMC accession ID from a BibEntry, or "" if absent."""
    pmc = (entry.fields.get("pmc") or entry.fields.get("pmid") or "").strip()
    return pmc.replace("PMC", "").replace("PMC", "")


def download_pmc_pdf(pmcid: str, target_dir: Path) -> tuple[bool, str | None]:
    """Download a PMC article PDF via the PMC Cloud Service (AWS S3).

    The dataset is organised by article version, so the PDF URL is resolved
    from the versioned JSON metadata object first (see ``pmc_cloud``).
    """
    pdf_url = pmc_cloud.resolve_pdf_url(pmcid)
    if pdf_url is None:
        return (False, "Not found in PMC Cloud Service (or no PDF)")
    pmc_cloud.throttle()
    return try_download(pdf_url, target_dir)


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

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/pdf, */*",
        },
    )

    attempts = len(_RETRY_DELAYS) + 1
    for attempt in range(attempts):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                ct = (resp.headers.get("Content-Type") or "").lower()
                # S3-hosted objects (e.g. the PMC Cloud Service) report PDFs as
                # binary/octet-stream, so treat those as acceptable.
                is_binary = ct in ("application/octet-stream", "binary/octet-stream")
                if resp.status == 200 and "pdf" not in ct and not is_binary:
                    return (False, f"Not a PDF (Content-Type: {ct})")

                data = resp.read()
                if len(data) < 200:
                    return (False, "File too small (likely an error page)")

                target.write_bytes(data)
                return (True, str(target))
        except urllib.error.HTTPError as exc:
            if exc.code in (401, 403):
                return (False, f"auth_required:{url}")
            if exc.code in _RETRYABLE_STATUS and attempt < len(_RETRY_DELAYS):
                delay = _RETRY_DELAYS[attempt]
                logger.info(
                    "Rate limited or server busy (HTTP %s) on %s, retrying in %ds",
                    exc.code,
                    url,
                    delay,
                )
                time.sleep(delay)
                continue
            return (False, f"HTTP {exc.code}: {exc.reason}")
        except urllib.error.URLError as exc:
            return (False, f"Network error: {exc.reason}")
        except Exception as exc:
            return (False, f"Error: {exc}")

    return (False, "Error: download failed")


def download_paper_pdf(entry: BibEntry, target_dir: Path) -> dict[str, Any]:
    """Try all known download sources for *entry*.

    Returns one of::

        {"status": "ok",  "files": [{"name": ..., "source": ..., "label": ...}], "message": ...}
        {"status": "auth_required", "auth_url": {...}, "message": ...}
        {"status": "error", "errors": [...], "message": ...}
    """
    sources = detect_sources(entry)
    pmc_id = _pmc_id(entry)
    preferred_auth_url: dict[str, str] | None = None
    errors: list[str] = []

    for src in sources:
        if src["source"] == "pmc" and pmc_id:
            ok, result = download_pmc_pdf(pmc_id, target_dir)
        else:
            ok, result = try_download(src["url"], target_dir)
        if ok:
            return {
                "status": "ok",
                "files": [
                    {"name": Path(result).name, "source": src["source"], "label": src["label"]}
                ],
                "message": f"Downloaded from {src['label']}",
            }
        if result and result.startswith("auth_required:"):
            if preferred_auth_url is None:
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
