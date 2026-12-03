"""Open-access copy discovery for paywalled DOIs.

``detect_sources`` only knows what the BibTeX entry encodes.  A paywalled
DOI often still has a legal open-access copy — in a preprint server, an
institutional repository, or PMC — that only an OA index knows about.  This
module resolves those copies at download time so the downloader can try them
before falling back to the publisher landing page.

Sources:

* Unpaywall (needs a contact address, see :func:`unpaywall_email`)
* Europe PMC (a PMCID routes through the PMC Cloud Service)

Copies come back published → accepted → submitted, so the version of record
wins over a preprint when both are reachable.
"""

from __future__ import annotations

import json
import logging
import os
import re
import urllib.error
import urllib.parse
from dataclasses import dataclass

from paper_vault import http_client
from paper_vault.config import find_config_file

logger = logging.getLogger(__name__)

UNPAYWALL_API = "https://api.unpaywall.org/v2/{doi}?email={email}"
EUROPEPMC_SEARCH = (
    "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
    "?query=DOI%3A%22{doi}%22&format=json&resultType=core&pageSize=1"
)

# Unpaywall asks for a contact address and rejects requests without one.
# Never ship a placeholder: without an address the lookup is skipped.
EMAIL_ENV = "PAPER_VAULT_UNPAYWALL_EMAIL"
_EMAIL_CONFIG_KEY = ("download", "unpaywall_email")

# One attempt per index: an OA lookup is an enhancement, not the download
# itself, so it must not spend the full retry budget when offline.
_LOOKUP_RETRIES = 1

_VERSION_RANK = {"published": 0, "accepted": 1, "submitted": 2}
_HOST_RANK = {"publisher": 0, "pmc": 1, "repository": 2}
_VERSION_NAMES = {
    "publishedVersion": "published",
    "acceptedVersion": "accepted",
    "submittedVersion": "submitted",
}

# A PMC article page is not a PDF URL, but the accession ID lets the
# downloader use the PMC Cloud Service instead of scraping the page.
_PMC_URL_RE = re.compile(
    r"(?:pmc\.ncbi\.nlm\.nih\.gov/articles/|europepmc\.org/article/)(PMC\d+)",
    re.IGNORECASE,
)

# A PDF may be served under a token or a version query string, so the suffix
# test has to ignore ``?``/``#`` tails.
_PDF_URL_RE = re.compile(r"\.pdf(?:[?#].*)?$", re.IGNORECASE)


@dataclass(frozen=True)
class OaCopy:
    """One open-access copy of a paper.

    ``pmcid`` is set for PMC copies, which the downloader fetches through the
    PMC Cloud Service instead of ``url``.
    """

    url: str = ""
    label: str = ""
    source: str = ""
    version: str = ""
    pmcid: str = ""

    @property
    def sort_key(self) -> tuple[int, int]:
        return (
            _VERSION_RANK.get(self.version, len(_VERSION_RANK)),
            _HOST_RANK.get(self.source, len(_HOST_RANK)),
        )


def unpaywall_email() -> str:
    """Return the contact address for Unpaywall, or "" when unconfigured.

    Order: ``PAPER_VAULT_UNPAYWALL_EMAIL``, then ``download.unpaywall_email``
    in ``config.json``.  An empty result disables the Unpaywall lookup; the
    Europe PMC lookup needs no address and still runs.
    """
    from_env = os.getenv(EMAIL_ENV, "").strip()
    if from_env:
        return from_env

    path = find_config_file()
    if path is None:
        return ""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return ""
    section = raw.get(_EMAIL_CONFIG_KEY[0]) if isinstance(raw, dict) else None
    if not isinstance(section, dict):
        return ""
    return str(section.get(_EMAIL_CONFIG_KEY[1]) or "").strip()


def find_oa_copies(doi: str) -> list[OaCopy]:
    """Return OA copies of *doi*, best version first.

    Network failures degrade to an empty list: an unreachable index must not
    turn a download attempt into an exception.
    """
    doi = (doi or "").strip()
    if not doi:
        return []

    copies = _from_unpaywall(doi) + _from_europepmc(doi)

    seen: set[str] = set()
    unique: list[OaCopy] = []
    for copy in sorted(copies, key=lambda c: c.sort_key):
        key = copy.pmcid or copy.url
        if not key or key in seen:
            continue
        seen.add(key)
        unique.append(copy)
    return unique


def _from_unpaywall(doi: str) -> list[OaCopy]:
    email = unpaywall_email()
    if not email:
        logger.debug("Skipping Unpaywall lookup: %s is not set", EMAIL_ENV)
        return []
    url = UNPAYWALL_API.format(
        doi=urllib.parse.quote(doi, safe=""), email=urllib.parse.quote(email)
    )
    try:
        payload = http_client.fetch_json(url, retries=_LOOKUP_RETRIES)
    except (urllib.error.URLError, OSError, ValueError, TypeError) as exc:
        logger.info("Unpaywall lookup failed for %s: %s", doi, exc)
        return []
    if not isinstance(payload, dict) or not payload.get("is_oa"):
        return []

    copies: list[OaCopy] = []
    for location in payload.get("oa_locations") or []:
        if not isinstance(location, dict):
            continue
        pdf_url = _pdf_url(location)
        if pdf_url:
            version = _VERSION_NAMES.get(str(location.get("version") or ""), "")
            host = str(location.get("host_type") or "")
            copies.append(
                OaCopy(
                    url=pdf_url,
                    label=f"Unpaywall {version or 'OA'} ({host or 'unknown host'})",
                    source=host,
                    version=version,
                )
            )
            continue

        pmcid = _pmcid_from_url(str(location.get("url") or ""))
        if pmcid:
            copies.append(
                OaCopy(
                    label=f"Unpaywall → PMC{pmcid}",
                    source="pmc",
                    version="published",
                    pmcid=pmcid,
                )
            )
    return copies


def _from_europepmc(doi: str) -> list[OaCopy]:
    url = EUROPEPMC_SEARCH.format(doi=urllib.parse.quote(doi, safe=""))
    try:
        payload = http_client.fetch_json(url, retries=_LOOKUP_RETRIES)
    except (urllib.error.URLError, OSError, ValueError, TypeError) as exc:
        logger.info("Europe PMC lookup failed for %s: %s", doi, exc)
        return []
    if not isinstance(payload, dict):
        return []
    result_list = payload.get("resultList")
    records = result_list.get("result") if isinstance(result_list, dict) else None
    if not isinstance(records, list) or not records:
        return []
    record = records[0]
    if not isinstance(record, dict):
        return []

    pmcid = str(record.get("pmcid") or "").replace("PMC", "").strip()
    if not pmcid or str(record.get("isOpenAccess") or "").upper() != "Y":
        return []
    # PMC holds the publisher's published version for OA articles.
    return [
        OaCopy(
            label=f"Europe PMC (PMC{pmcid})",
            source="pmc",
            version="published",
            pmcid=pmcid,
        )
    ]


def _pdf_url(location: dict) -> str:
    """Return a downloadable PDF URL from one Unpaywall location, or "".

    ``url_for_pdf`` is trusted as-is: Unpaywall documents it as a link to the
    file, and it frequently carries a token or a version query string that a
    naive ``.endswith(".pdf")`` test would reject.  The generic ``url`` field
    is a landing page far more often than not, so it is only accepted when it
    still looks like a PDF after stripping the query string.

    Even a wrong guess is cheap: :func:`try_download` verifies the PDF header
    and trailer, so an HTML answer fails the attempt instead of being stored.
    """
    explicit = str(location.get("url_for_pdf") or "").strip()
    if _is_http_url(explicit):
        return explicit

    generic = str(location.get("url") or "").strip()
    if _is_http_url(generic) and _PDF_URL_RE.search(generic):
        return generic
    return ""


def _is_http_url(url: str) -> bool:
    """Reject empty, scheme-less and non-HTTP locations."""
    return url.lower().startswith(("http://", "https://"))


def _pmcid_from_url(url: str) -> str:
    """Return the numeric PMCID when *url* is a PMC article page, else ""."""
    match = _PMC_URL_RE.search(url)
    return match.group(1).replace("PMC", "") if match else ""
