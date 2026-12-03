"""Tests for open-access copy discovery (Unpaywall, Europe PMC)."""

from __future__ import annotations

import json
import urllib.error
from pathlib import Path
from unittest.mock import patch

import pytest

from paper_vault import oa_sources
from paper_vault.oa_sources import OaCopy, find_oa_copies, unpaywall_email

UNPAYWALL_PAYLOAD = {
    "is_oa": True,
    "oa_locations": [
        {
            "host_type": "repository",
            "version": "submittedVersion",
            "url_for_pdf": "https://www.biorxiv.org/content/10.1101/2025.01.01.full.pdf",
            "url": "https://www.biorxiv.org/content/10.1101/2025.01.01v1",
        },
        {
            "host_type": "publisher",
            "version": "publishedVersion",
            "url_for_pdf": "https://publisher.example/article.pdf",
        },
        {
            "host_type": "repository",
            "version": "acceptedVersion",
            "url": "https://repo.example/landing-page",
        },
    ],
}


def _epmc(*records: dict) -> dict:
    return {"resultList": {"result": list(records)}}


class TestUnpaywallEmail:
    def test_environment_wins(self, monkeypatch, tmp_path: Path) -> None:
        config = tmp_path / "config.json"
        config.write_text(json.dumps({"download": {"unpaywall_email": "file@example.com"}}))
        monkeypatch.setenv(oa_sources.EMAIL_ENV, "env@example.com")
        monkeypatch.setattr(oa_sources, "find_config_file", lambda: config)

        assert unpaywall_email() == "env@example.com"

    def test_config_file_fallback(self, monkeypatch, tmp_path: Path) -> None:
        config = tmp_path / "config.json"
        config.write_text(json.dumps({"download": {"unpaywall_email": "file@example.com"}}))
        monkeypatch.delenv(oa_sources.EMAIL_ENV, raising=False)
        monkeypatch.setattr(oa_sources, "find_config_file", lambda: config)

        assert unpaywall_email() == "file@example.com"

    def test_unconfigured(self, monkeypatch) -> None:
        monkeypatch.delenv(oa_sources.EMAIL_ENV, raising=False)
        monkeypatch.setattr(oa_sources, "find_config_file", lambda: None)

        assert unpaywall_email() == ""

    def test_unreadable_config(self, monkeypatch, tmp_path: Path) -> None:
        config = tmp_path / "config.json"
        config.write_text("{not json")
        monkeypatch.delenv(oa_sources.EMAIL_ENV, raising=False)
        monkeypatch.setattr(oa_sources, "find_config_file", lambda: config)

        assert unpaywall_email() == ""


class TestFindOaCopies:
    def test_empty_doi(self) -> None:
        assert find_oa_copies("") == []

    def test_skips_unpaywall_without_email(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = _epmc()
            find_oa_copies("10.1000/test")

        urls = [c.args[0] for c in fetch.call_args_list]
        assert all("unpaywall" not in u for u in urls)
        assert any("europepmc" in u for u in urls)

    def test_orders_published_first(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [UNPAYWALL_PAYLOAD, _epmc()]
            copies = find_oa_copies("10.1000/test")

        assert [c.version for c in copies] == ["published", "submitted"]
        assert copies[0].url == "https://publisher.example/article.pdf"
        assert copies[0].label.startswith("Unpaywall published")

    def test_rejects_landing_pages(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [UNPAYWALL_PAYLOAD, _epmc()]
            copies = find_oa_copies("10.1000/test")

        assert all(c.url.endswith(".pdf") for c in copies)

    def test_not_open_access(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [{"is_oa": False}, _epmc()]
            assert find_oa_copies("10.1000/test") == []

    def test_network_error_is_swallowed(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = urllib.error.URLError("offline")
            assert find_oa_copies("10.1000/test") == []

    def test_europepmc_pmc_copy(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        record = {"pmcid": "PMC1234567", "isOpenAccess": "Y"}
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = _epmc(record)
            copies = find_oa_copies("10.1000/test")

        assert len(copies) == 1
        assert copies[0].pmcid == "1234567"
        assert copies[0].source == "pmc"
        assert copies[0].url == ""

    def test_europepmc_subscription_only(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        record = {"pmcid": "PMC1234567", "isOpenAccess": "N"}
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = _epmc(record)
            assert find_oa_copies("10.1000/test") == []

    def test_deduplicates_by_url(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        payload = {
            "is_oa": True,
            "oa_locations": [
                {"host_type": "repository", "version": "submittedVersion",
                 "url_for_pdf": "https://repo.example/a.pdf"},
                {"host_type": "repository", "version": "submittedVersion",
                 "url_for_pdf": "https://repo.example/a.pdf"},
            ],
        }
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [payload, _epmc()]
            copies = find_oa_copies("10.1000/test")

        assert [c.url for c in copies] == ["https://repo.example/a.pdf"]

    def test_unpaywall_pmc_page_becomes_pmcid(self, monkeypatch) -> None:
        """A PMC article page is converted to a PMCID, not downloaded as HTML."""
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        payload = {
            "is_oa": True,
            "oa_locations": [
                {
                    "host_type": "repository",
                    "version": "submittedVersion",
                    "url": "https://pmc.ncbi.nlm.nih.gov/articles/PMC13135121/",
                }
            ],
        }
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [payload, _epmc()]
            copies = find_oa_copies("10.1000/test")

        assert len(copies) == 1
        assert copies[0].pmcid == "13135121"
        assert copies[0].source == "pmc"
        assert copies[0].url == ""

    def test_sort_key_prefers_publisher(self) -> None:
        published = OaCopy(url="a.pdf", source="repository", version="published")
        submitted = OaCopy(url="b.pdf", source="publisher", version="submitted")

        assert published.sort_key < submitted.sort_key


class TestLocationParsing:
    """Which Unpaywall locations become a download candidate.

    ``url_for_pdf`` is a file link by contract and often carries a token or a
    version in the query string, so it must not be rejected for "not ending in
    .pdf"; the generic ``url`` field usually is a landing page and must be.
    """

    def _copies(self, monkeypatch, *locations: dict):
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        payload = {"is_oa": True, "oa_locations": list(locations)}
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [payload, _epmc()]
            return find_oa_copies("10.1000/test")

    def test_url_for_pdf_with_query_string_is_accepted(self, monkeypatch) -> None:
        copies = self._copies(
            monkeypatch,
            {
                "host_type": "publisher",
                "version": "publishedVersion",
                "url_for_pdf": "https://publisher.example/get?doi=10.1000/test&type=pdf",
            },
        )

        assert [c.url for c in copies] == [
            "https://publisher.example/get?doi=10.1000/test&type=pdf"
        ]

    def test_pdf_suffix_before_a_query_string_is_accepted(self, monkeypatch) -> None:
        copies = self._copies(
            monkeypatch,
            {
                "host_type": "repository",
                "version": "acceptedVersion",
                "url": "https://repo.example/paper.PDF?download=1",
            },
        )

        assert [c.url for c in copies] == ["https://repo.example/paper.PDF?download=1"]

    def test_non_http_location_is_rejected(self, monkeypatch) -> None:
        assert (
            self._copies(
                monkeypatch,
                {
                    "host_type": "repository",
                    "version": "publishedVersion",
                    "url_for_pdf": "ftp://repo.example/a.pdf",
                },
                {
                    "host_type": "repository",
                    "version": "publishedVersion",
                    "url": "repo.example/a.pdf",
                },
            )
            == []
        )

    def test_location_without_any_url_is_rejected(self, monkeypatch) -> None:
        assert (
            self._copies(
                monkeypatch,
                {"host_type": "repository", "version": "submittedVersion"},
            )
            == []
        )

    def test_non_dict_locations_are_skipped(self, monkeypatch) -> None:
        copies = self._copies(
            monkeypatch,
            "https://repo.example/a.pdf",  # type: ignore[arg-type]
            {
                "host_type": "repository",
                "version": "publishedVersion",
                "url_for_pdf": "https://repo.example/b.pdf",
            },
        )

        assert [c.url for c in copies] == ["https://repo.example/b.pdf"]


class TestMalformedPayloads:
    """An index that answers with an unexpected shape means "no OA copy"."""

    def test_unpaywall_payload_is_not_an_object(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.side_effect = [["not", "an", "object"], _epmc()]
            assert find_oa_copies("10.1000/test") == []

    def test_europepmc_payload_is_not_an_object(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = "not an object"
            assert find_oa_copies("10.1000/test") == []

    def test_europepmc_result_list_is_malformed(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = {"resultList": "nope"}
            assert find_oa_copies("10.1000/test") == []

    def test_europepmc_record_is_not_an_object(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = {"resultList": {"result": ["PMC1"]}}
            assert find_oa_copies("10.1000/test") == []

    def test_europepmc_missing_access_flag(self, monkeypatch) -> None:
        monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "")
        with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
            fetch.return_value = _epmc({"pmcid": "PMC1234567"})
            assert find_oa_copies("10.1000/test") == []


@pytest.mark.parametrize("doi", ["10.1016/j.tibtech.2026.04.024"])
def test_lookups_never_raise(doi: str, monkeypatch) -> None:
    """Both indices failing must look like "no OA copy", not an exception."""
    monkeypatch.setattr(oa_sources, "unpaywall_email", lambda: "me@example.com")
    with patch("paper_vault.oa_sources.http_client.fetch_json") as fetch:
        fetch.side_effect = ValueError("bad json")
        assert find_oa_copies(doi) == []
