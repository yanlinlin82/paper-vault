"""Tests for the PMC Cloud Service module (AWS S3 full-text access)."""

from __future__ import annotations

from unittest.mock import patch
from urllib.error import HTTPError

import pytest

import paper_vault.pmc_cloud
from paper_vault.pmc_cloud import resolve_pdf_url


@pytest.fixture(autouse=True)
def _reset_throttle() -> None:
    """Reset the request-pacing state so tests do not sleep between runs."""
    paper_vault.pmc_cloud._last_request_time = 0.0
    yield


def _http_404() -> HTTPError:
    return HTTPError(
        url="https://pmc-oa-opendata.s3.amazonaws.com/",
        code=404,
        msg="Not Found",
        hdrs={},
        fp=None,
    )


class TestResolvePdfUrl:
    """PDF URL resolution from PMC Cloud Service metadata (mocked network)."""

    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    def test_version_one_metadata(self, mock_fetch) -> None:
        mock_fetch.return_value = {
            "pmcid": "PMC12855588",
            "version": 1,
            "pdf_url": "s3://pmc-oa-opendata/PMC12855588.1/PMC12855588.1.pdf?md5=abc",
        }
        url = resolve_pdf_url("PMC12855588")
        assert url == (
            "https://pmc-oa-opendata.s3.amazonaws.com/PMC12855588.1/"
            "PMC12855588.1.pdf?md5=abc"
        )
        mock_fetch.assert_called_once_with(
            "https://pmc-oa-opendata.s3.amazonaws.com/metadata/PMC12855588.1.json"
        )

    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    @patch("paper_vault.pmc_cloud.http_client.fetch_xml")
    def test_falls_back_to_version_listing(self, mock_xml, mock_fetch) -> None:
        """Version 1 metadata missing; versions discovered via S3 list API."""
        mock_fetch.side_effect = [_http_404(), {"version": 2, "pdf_url": "s3://pmc-oa-opendata/PMC11370360.2/PMC11370360.2.pdf"}]
        mock_xml.return_value = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
            "<CommonPrefixes><Prefix>PMC11370360.1/</Prefix></CommonPrefixes>"
            "<CommonPrefixes><Prefix>PMC11370360.2/</Prefix></CommonPrefixes>"
            "</ListBucketResult>"
        )
        url = resolve_pdf_url("PMC11370360")
        assert url == "https://pmc-oa-opendata.s3.amazonaws.com/PMC11370360.2/PMC11370360.2.pdf"
        mock_xml.assert_called_once()

    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    def test_no_pdf_in_metadata(self, mock_fetch) -> None:
        mock_fetch.return_value = {"pmcid": "PMC1234567", "pdf_url": None}
        assert resolve_pdf_url("PMC1234567") is None

    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    def test_metadata_not_found(self, mock_fetch) -> None:
        mock_fetch.side_effect = _http_404()
        assert resolve_pdf_url("PMC9999999") is None

    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    def test_metadata_network_error(self, mock_fetch) -> None:
        from urllib.error import URLError

        mock_fetch.side_effect = URLError("Connection refused")
        with pytest.raises(paper_vault.pmc_cloud.PmcCloudUnavailableError):
            resolve_pdf_url("PMC1234567")

    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    def test_metadata_server_error(self, mock_fetch) -> None:
        mock_fetch.side_effect = HTTPError("https://example.com", 500, "boom", {}, None)
        with pytest.raises(paper_vault.pmc_cloud.PmcCloudUnavailableError):
            resolve_pdf_url("PMC1234567")

    def test_invalid_pmcid(self) -> None:
        assert resolve_pdf_url("not-a-pmcid") is None

    @patch("paper_vault.pmc_cloud.time.sleep")
    @patch("paper_vault.pmc_cloud.http_client.fetch_json")
    def test_requests_are_throttled(self, mock_fetch, mock_sleep) -> None:
        """Consecutive resolves pace requests to avoid bursting the service."""
        mock_fetch.return_value = {
            "pmcid": "PMC1",
            "pdf_url": "s3://pmc-oa-opendata/PMC1.1/PMC1.1.pdf",
        }
        resolve_pdf_url("PMC1")
        resolve_pdf_url("PMC1")
        # The second resolve must have slept to enforce the minimum interval.
        mock_sleep.assert_called()
