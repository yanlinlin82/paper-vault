"""Backfill a missing abstract from free metadata APIs.

The primary metadata lookup does not always yield an abstract: Elsevier
(DOI prefix ``10.1016``) does not deposit abstracts with Crossref, so a
Crossref record for one of its journals has no ``abstract`` field, and an
OpenAlex record for the same DOI may lack its abstract too.  The free
abstract sources are tried one at a time and the first abstract found is
returned:

1. Europe PMC REST search (``resultType=core``), by DOI or PMID.
2. PubMed ``efetch`` XML; the PMID is resolved through ``esearch`` by DOI
   when only a DOI is known.

Every attempt is a single round trip, and a source that fails or has
nothing is logged and skipped, so an abstract lookup never breaks the
metadata lookup it supports.
"""

from __future__ import annotations

import html
import logging
import re
import urllib.error
import urllib.parse
from xml.etree import ElementTree

from paper_vault import http_client
from paper_vault.oa_sources import unpaywall_email

logger = logging.getLogger(__name__)

EUROPEPMC_SEARCH = "https://www.ebi.ac.uk/europepmc/webservices/rest/search"
NCBI_ESEARCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi"
NCBI_EFETCH = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi"
NCBI_TOOL = "paper-vault"

# One attempt per source: an abstract is an enhancement, not the lookup
# itself, so an unreachable source must not spend the full retry budget.
_LOOKUP_RETRIES = 1

_TAG_RE = re.compile(r"<[^>]+>")
_SPACE_RE = re.compile(r"\s+")

# A source failure is skipped, never raised: malformed XML, an HTTP error,
# a timeout and unexpected JSON shapes all must leave the caller with "".
_SOURCE_ERRORS = (
    urllib.error.URLError,
    OSError,
    ValueError,
    TypeError,
    KeyError,
    ElementTree.ParseError,
)


def fetch_abstract(*, doi: str = "", pmid: str = "") -> str:
    """Return an abstract for *doi* or *pmid* from the first source that has one.

    Returns ``""`` when no source yields an abstract and never raises for a
    network or parsing failure.
    """
    doi = (doi or "").strip()
    pmid = (pmid or "").strip()
    if not doi and not pmid:
        return ""

    for name, source in (
        ("Europe PMC", _from_europepmc),
        ("PubMed", _from_pubmed),
    ):
        try:
            abstract = source(doi=doi, pmid=pmid)
        except _SOURCE_ERRORS as exc:
            logger.info(
                "Abstract lookup via %s failed for doi=%r pmid=%r: %s",
                name,
                doi,
                pmid,
                exc,
            )
            continue
        if abstract:
            logger.info(
                "Abstract lookup via %s succeeded for doi=%r pmid=%r",
                name,
                doi,
                pmid,
            )
            return abstract
    return ""


def _from_europepmc(*, doi: str, pmid: str) -> str:
    """Return the Europe PMC abstract for *doi* (or *pmid*), or ``""``."""
    query = f'DOI:"{doi}"' if doi else f"EXT_ID:{pmid} AND SRC:MED"
    url = EUROPEPMC_SEARCH + "?" + urllib.parse.urlencode(
        {"query": query, "format": "json", "resultType": "core", "pageSize": 1}
    )
    payload = http_client.fetch_json(url, retries=_LOOKUP_RETRIES)
    result_list = payload.get("resultList") if isinstance(payload, dict) else None
    records = result_list.get("result") if isinstance(result_list, dict) else None
    if not isinstance(records, list) or not records:
        return ""
    record = records[0]
    if not isinstance(record, dict):
        return ""
    return _clean_abstract(str(record.get("abstractText") or ""))


def _from_pubmed(*, doi: str, pmid: str) -> str:
    """Return the PubMed ``efetch`` abstract for *pmid* (or *doi*), or ``""``."""
    if not pmid:
        pmid = _resolve_pmid(doi)
        if not pmid:
            return ""
    url = _ncbi_url(
        NCBI_EFETCH,
        {"db": "pubmed", "id": pmid, "rettype": "abstract", "retmode": "xml"},
    )
    xml_text = http_client.fetch_xml(url, retries=_LOOKUP_RETRIES)
    return _pubmed_abstract(xml_text)


def _resolve_pmid(doi: str) -> str:
    """Return the first PubMed ID for *doi*, or ``""``."""
    url = _ncbi_url(
        NCBI_ESEARCH, {"db": "pubmed", "term": f"{doi}[doi]", "retmode": "json"}
    )
    payload = http_client.fetch_json(url, retries=_LOOKUP_RETRIES)
    result = payload.get("esearchresult") if isinstance(payload, dict) else None
    ids = result.get("idlist") if isinstance(result, dict) else None
    if not isinstance(ids, list) or not ids:
        return ""
    return str(ids[0])


def _ncbi_url(base: str, params: dict[str, str]) -> str:
    """Attach the NCBI ``tool`` (and configured contact ``email``) parameters."""
    query = {**params, "tool": NCBI_TOOL}
    email = unpaywall_email()
    if email:
        query["email"] = email
    return base + "?" + urllib.parse.urlencode(query)


def _pubmed_abstract(xml_text: str) -> str:
    """Join the ``AbstractText`` sections of a PubMed efetch document."""
    try:
        root = ElementTree.fromstring(xml_text)
    except ElementTree.ParseError as exc:
        logger.info("PubMed efetch returned unparsable XML: %s", exc)
        return ""
    parts: list[str] = []
    for node in root.iter("AbstractText"):
        text = _clean_abstract("".join(node.itertext()))
        if not text:
            continue
        label = (node.get("Label") or "").strip()
        parts.append(f"{label}: {text}" if label else text)
    return " ".join(parts)


def _clean_abstract(text: str) -> str:
    """Strip markup, decode entities and collapse whitespace."""
    text = _SPACE_RE.sub(" ", html.unescape(_TAG_RE.sub(" ", text))).strip()
    return re.sub(r"\s+([.,;:!?])", r"\1", text)

