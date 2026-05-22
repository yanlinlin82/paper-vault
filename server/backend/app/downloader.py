from __future__ import annotations

import logging
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .bibtex import BibEntry

logger = logging.getLogger(__name__)

USER_AGENT = "PaperVault/0.1.0 (mailto:paper-vault@example.com)"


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
    pmc = (entry.fields.get("pmc") or entry.fields.get("pmid") or "").strip()
    if pmc:
        pmc_id = pmc.replace("PMC", "").replace("PMC", "")
        if pmc_id:
            sources.append(
                {
                    "url": f"https://www.ncbi.nlm.nih.gov/pmc/articles/PMC{pmc_id}/pdf/",
                    "label": "PubMed Central",
                    "source": "pmc",
                }
            )
            sources.append(
                {
                    "url": f"https://www.ncbi.nlm.nih.gov/pmc/articles/PMC{pmc_id}/pdf/main.pdf",
                    "label": "PubMed Central (main)",
                    "source": "pmc",
                }
            )

    # 3. bioRxiv / medRxiv -------------------------------------------------
    if doi.startswith("10.1101/"):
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

    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            ct = (resp.headers.get("Content-Type") or "").lower()
            if "pdf" not in ct and resp.status == 200:
                return (False, f"Not a PDF (Content-Type: {ct})")

            data = resp.read()
            if len(data) < 200:
                return (False, "File too small (likely an error page)")

            target.write_bytes(data)
            return (True, str(target))
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            return (False, f"auth_required:{url}")
        return (False, f"HTTP {exc.code}: {exc.reason}")
    except urllib.error.URLError as exc:
        return (False, f"Network error: {exc.reason}")
    except Exception as exc:
        return (False, f"Error: {exc}")


def download_paper_pdf(entry: BibEntry, target_dir: Path) -> dict[str, Any]:
    """Try all known download sources for *entry*.

    Returns one of::

        {"status": "ok",  "files": [{"name": ..., "source": ..., "label": ...}], "message": ...}
        {"status": "auth_required", "auth_url": {...}, "message": ...}
        {"status": "error", "errors": [...], "message": ...}
    """
    sources = detect_sources(entry)
    preferred_auth_url: dict[str, str] | None = None
    errors: list[str] = []

    for src in sources:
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
                # Remember the *first* auth-requiring source as the one to
                # open in the popup; this gives the user a single target.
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
            "message": f"Authentication required – open {preferred_auth_url['label']} in the popup, then retry.",
        }

    return {
        "status": "error",
        "files": [],
        "errors": errors,
        "message": "Could not download PDF from any source.",
    }
