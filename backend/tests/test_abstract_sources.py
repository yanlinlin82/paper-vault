"""Abstract backfill from free metadata APIs (mocked network)."""

from __future__ import annotations

import urllib.error
from unittest.mock import patch

from paper_vault.abstract_sources import fetch_abstract

DOI = "10.1016/j.molcel.2026.12.005"
PMID = "43240561"

EFETCH_XML = """<?xml version="1.0"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation>
      <Article>
        <Abstract>
          <AbstractText Label="BACKGROUND">Some background.</AbstractText>
          <AbstractText Label="RESULTS">Some <i>results</i>.</AbstractText>
        </Abstract>
      </Article>
    </MedlineCitation>
  </PubmedArticle>
</PubmedArticleSet>"""


def _europepmc_payload(abstract_text: str) -> dict:
    return {"resultList": {"result": [{"abstractText": abstract_text}]}}


class TestEuropePmcSource:
    def test_abstract_is_returned_and_doi_is_queried(self) -> None:
        payload = _europepmc_payload("An abstract.")
        with patch(
            "paper_vault.abstract_sources.http_client.fetch_json",
            return_value=payload,
        ) as mock_fetch:
            assert fetch_abstract(doi=DOI) == "An abstract."

        url = mock_fetch.call_args.args[0]
        assert "resultType=core" in url
        assert "DOI%3A%22" in url
        assert "10.1016%2Fj.molcel.2026.12.005" in url

    def test_pmid_query_uses_ext_id(self) -> None:
        payload = _europepmc_payload("An abstract.")
        with patch(
            "paper_vault.abstract_sources.http_client.fetch_json",
            return_value=payload,
        ) as mock_fetch:
            assert fetch_abstract(pmid=PMID) == "An abstract."

        url = mock_fetch.call_args.args[0]
        assert "EXT_ID%3A43240561" in url or "43240561" in url

    def test_markup_is_stripped_from_the_abstract(self) -> None:
        payload = _europepmc_payload('<h4>Background</h4>An &amp; <b>abstract</b>.')
        with patch(
            "paper_vault.abstract_sources.http_client.fetch_json",
            return_value=payload,
        ):
            assert fetch_abstract(doi=DOI) == "Background An & abstract."


class TestPubMedSource:
    def test_falls_back_to_pubmed_efetch_when_europepmc_is_empty(self) -> None:
        def fake_json(url: str, **_kwargs: object) -> dict:
            if "europepmc" in url:
                return {"resultList": {"result": []}}
            return {"esearchresult": {"idlist": [PMID]}}

        with (
            patch(
                "paper_vault.abstract_sources.http_client.fetch_json",
                side_effect=fake_json,
            ),
            patch(
                "paper_vault.abstract_sources.http_client.fetch_xml",
                return_value=EFETCH_XML,
            ) as mock_xml,
        ):
            abstract = fetch_abstract(doi=DOI)

        assert abstract == "BACKGROUND: Some background. RESULTS: Some results."
        efetch_url = mock_xml.call_args.args[0]
        assert "efetch" in efetch_url
        assert f"id={PMID}" in efetch_url

    def test_known_pmid_skips_esearch(self) -> None:
        def fake_json(url: str, **_kwargs: object) -> dict:
            if "europepmc" in url:
                return {"resultList": {"result": []}}
            raise AssertionError("esearch must not be called when a PMID is known")

        with (
            patch(
                "paper_vault.abstract_sources.http_client.fetch_json",
                side_effect=fake_json,
            ),
            patch(
                "paper_vault.abstract_sources.http_client.fetch_xml",
                return_value=EFETCH_XML,
            ),
        ):
            assert fetch_abstract(pmid=PMID).startswith("BACKGROUND:")

    def test_no_pmid_for_doi_yields_empty_string(self) -> None:
        def fake_json(url: str, **_kwargs: object) -> dict:
            if "europepmc" in url:
                return {"resultList": {"result": []}}
            return {"esearchresult": {"idlist": []}}

        with (
            patch(
                "paper_vault.abstract_sources.http_client.fetch_json",
                side_effect=fake_json,
            ),
            patch(
                "paper_vault.abstract_sources.http_client.fetch_xml",
                side_effect=AssertionError("efetch must not be called without a PMID"),
            ),
        ):
            assert fetch_abstract(doi=DOI) == ""

    def test_malformed_efetch_xml_yields_empty_string(self) -> None:
        with (
            patch(
                "paper_vault.abstract_sources.http_client.fetch_json",
                return_value={"resultList": {"result": []}},
            ),
            patch(
                "paper_vault.abstract_sources.http_client.fetch_xml",
                return_value="<PubmedArticleSet><broken>",
            ),
        ):
            assert fetch_abstract(pmid=PMID) == ""

    def test_esearch_passes_tool_parameter(self) -> None:
        def fake_json(url: str, **_kwargs: object) -> dict:
            if "europepmc" in url:
                return {"resultList": {"result": []}}
            return {"esearchresult": {"idlist": [PMID]}}

        with (
            patch(
                "paper_vault.abstract_sources.http_client.fetch_json",
                side_effect=fake_json,
            ) as mock_json,
            patch(
                "paper_vault.abstract_sources.http_client.fetch_xml",
                return_value=EFETCH_XML,
            ),
        ):
            fetch_abstract(doi=DOI)

        esearch_url = mock_json.call_args_list[-1].args[0]
        assert "tool=paper-vault" in esearch_url


class TestChainBehaviour:
    def test_no_identifier_makes_no_request(self) -> None:
        with patch(
            "paper_vault.abstract_sources.http_client.fetch_json",
            side_effect=AssertionError("no request expected"),
        ):
            assert fetch_abstract() == ""

    def test_network_failure_in_every_source_returns_empty(self) -> None:
        failure = urllib.error.URLError("offline")
        with patch(
            "paper_vault.abstract_sources.http_client.fetch_json",
            side_effect=failure,
        ):
            assert fetch_abstract(doi=DOI) == ""

    def test_first_source_wins_and_second_is_not_called(self) -> None:
        payload = _europepmc_payload("Europe PMC abstract.")
        with patch(
            "paper_vault.abstract_sources.http_client.fetch_json",
            return_value=payload,
        ) as mock_fetch:
            assert fetch_abstract(doi=DOI) == "Europe PMC abstract."

        assert mock_fetch.call_count == 1
