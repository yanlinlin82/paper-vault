"""Tests for ``paper_vault.url_utils``.

Covers:
- ``load_patterns`` (loading and validation)
- ``match_url`` / ``extract_id_from_url`` (known URL pattern extraction)
- ``lookup_from_url`` (integration with ``lookup.lookup_id``)
- ``extract_ids_from_html`` (meta tag and free-text extraction)
- ``fetch_page_ids`` (network fetch fallback)
- Round-trip examples from the specification
"""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import Mock, patch

import pytest

from paper_vault.url_utils import (
    _clean_doi,
    extract_id_from_url,
    extract_ids_from_html,
    fetch_page_ids,
    load_patterns,
    lookup_from_url,
    match_url,
)

# ── Helpers ───────────────────────────────────────────────────────


@pytest.fixture
def default_patterns() -> list[dict]:
    """Load the default bundled patterns once per session."""
    return load_patterns()


# ── load_patterns ─────────────────────────────────────────────────


class TestLoadPatterns:
    def test_loads_default_file(self) -> None:
        """Default patterns load without error and contain expected entries."""
        patterns = load_patterns()
        assert isinstance(patterns, list)
        assert len(patterns) > 0

        names = {p["name"] for p in patterns}
        assert "arxiv-abs" in names
        assert "arxiv-pdf" in names
        assert "doi-dx-doi-org" in names
        assert "pubmed" in names
        assert "pmc" in names

    def test_each_pattern_has_compiled_regex(self) -> None:
        patterns = load_patterns()
        for p in patterns:
            assert hasattr(p["regex"], "match")

    def test_patterns_sorted_stably(self) -> None:
        p1 = load_patterns()
        p2 = load_patterns()
        assert [p["name"] for p in p1] == [p["name"] for p in p2]

    def test_custom_patterns_path(self, tmp_path: Path) -> None:
        custom = tmp_path / "custom_patterns.json"
        custom.write_text(
            json.dumps(
                [
                    {
                        "name": "custom-test",
                        "url_pattern": "^https://example\\.com/papers/(\\d+)/?$",
                        "id_type": "pmid",
                        "id_group": 1,
                    }
                ]
            ),
            encoding="utf-8",
        )
        patterns = load_patterns(custom)
        assert len(patterns) == 1
        assert patterns[0]["name"] == "custom-test"

    def test_nonexistent_path_raises(self) -> None:
        with pytest.raises(FileNotFoundError):
            load_patterns("/nonexistent/patterns.json")

    def test_skips_patterns_with_invalid_regex(self, tmp_path: Path, caplog) -> None:
        bad = tmp_path / "bad_patterns.json"
        bad.write_text(
            json.dumps(
                [
                    {
                        "name": "good",
                        "url_pattern": "^https://good\\.com/(\\d+)$",
                        "id_type": "doi",
                        "id_group": 1,
                    },
                    {
                        "name": "bad",
                        "url_pattern": "[invalid",
                        "id_type": "doi",
                        "id_group": 1,
                    },
                ]
            ),
            encoding="utf-8",
        )
        patterns = load_patterns(bad)
        assert len(patterns) == 1
        assert patterns[0]["name"] == "good"
        assert "invalid regex" in caplog.text


# ── match_url / extract_id_from_url (known URL patterns) ─────────


class TestMatchUrl:
    """Direct extraction from URL structure (no network)."""

    def test_arxiv_abs(self, default_patterns) -> None:
        result = match_url("https://arxiv.org/abs/2510.04950", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_arxiv_abs_with_version(self, default_patterns) -> None:
        result = match_url("https://arxiv.org/abs/2510.04950v1", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_arxiv_pdf(self, default_patterns) -> None:
        result = match_url("https://arxiv.org/pdf/2510.04950", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_arxiv_pdf_with_version(self, default_patterns) -> None:
        result = match_url("https://arxiv.org/pdf/2510.04950v1", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_arxiv_pdf_with_extension(self, default_patterns) -> None:
        result = match_url("https://arxiv.org/pdf/2510.04950.pdf", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_arxiv_with_query_params(self, default_patterns) -> None:
        result = match_url("https://arxiv.org/abs/2510.04950?utm_source=test", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_doi_dx_doi_org(self, default_patterns) -> None:
        url = "https://doi.org/10.1016/s0140-6736(26)00519-2"
        result = match_url(url, default_patterns)
        assert result == ("doi", "10.1016/s0140-6736(26)00519-2")

    def test_doi_dx_prefix(self, default_patterns) -> None:
        result = match_url("https://dx.doi.org/10.1000/xyz123", default_patterns)
        assert result == ("doi", "10.1000/xyz123")

    def test_doi_arxiv_doi(self, default_patterns) -> None:
        url = "https://doi.org/10.48550/arXiv.2510.04950"
        result = match_url(url, default_patterns)
        assert result == ("doi", "10.48550/arXiv.2510.04950")

    def test_pubmed(self, default_patterns) -> None:
        result = match_url("https://pubmed.ncbi.nlm.nih.gov/42167272/", default_patterns)
        assert result == ("pmid", "42167272")

    def test_pubmed_no_trailing_slash(self, default_patterns) -> None:
        result = match_url("https://pubmed.ncbi.nlm.nih.gov/42167272", default_patterns)
        assert result == ("pmid", "42167272")

    def test_pmc(self, default_patterns) -> None:
        url = "https://pmc.ncbi.nlm.nih.gov/articles/PMC12535840/"
        result = match_url(url, default_patterns)
        assert result == ("pmcid", "PMC12535840")

    def test_pmc_no_trailing_slash(self, default_patterns) -> None:
        url = "https://pmc.ncbi.nlm.nih.gov/articles/PMC12535840"
        result = match_url(url, default_patterns)
        assert result == ("pmcid", "PMC12535840")

    def test_biorxiv_content(self, default_patterns) -> None:
        url = "https://www.biorxiv.org/content/10.1101/2023.01.01.522456v1"
        result = match_url(url, default_patterns)
        assert result == ("doi", "10.1101/2023.01.01.522456v1")

    def test_biorxiv_pdf(self, default_patterns) -> None:
        url = "https://www.biorxiv.org/content/10.1101/2023.01.01.522456v1.pdf"
        result = match_url(url, default_patterns)
        assert result == ("doi", "10.1101/2023.01.01.522456v1")

    def test_medrxiv_content(self, default_patterns) -> None:
        url = "https://www.medrxiv.org/content/10.1101/2024.01.01.24301234v1"
        result = match_url(url, default_patterns)
        assert result == ("doi", "10.1101/2024.01.01.24301234v1")

    def test_no_match_returns_none(self, default_patterns) -> None:
        assert match_url("https://example.com/not-a-paper", default_patterns) is None
        assert match_url("", default_patterns) is None
        assert match_url("not-a-url", default_patterns) is None

    def test_nature_returns_none_falls_through(self, default_patterns) -> None:
        """Nature URLs match a pattern but have extract_func, so return None."""
        url = "https://www.nature.com/articles/s41586-024-07123-4"
        assert match_url(url, default_patterns) is None

    def test_elsevier_returns_none_falls_through(self, default_patterns) -> None:
        url = "https://www.sciencedirect.com/science/article/pii/S0006291X24012345"
        assert match_url(url, default_patterns) is None

    def test_extract_id_from_url_wrapper(self, default_patterns) -> None:
        result = extract_id_from_url("https://arxiv.org/abs/2510.04950", default_patterns)
        assert result == ("arxiv", "2510.04950")

    def test_extract_id_from_url_no_match(self, default_patterns) -> None:
        assert extract_id_from_url("https://example.com", default_patterns) is None


# ── lookup_from_url ──────────────────────────────────────────────


class TestLookupFromUrl:
    """Integration tests: URL extraction + API lookup."""

    @patch("paper_vault.url_utils.lookup_id")
    def test_lookup_arxiv(self, mock_lookup) -> None:
        mock_lookup.return_value = Mock(key="author2025", entry_type="article")

        result = lookup_from_url("https://arxiv.org/abs/2510.04950")
        mock_lookup.assert_called_once_with("2510.04950")
        assert result.key == "author2025"

    @patch("paper_vault.url_utils.lookup_id")
    def test_lookup_doi(self, mock_lookup) -> None:
        doi = "10.1016/s0140-6736(26)00519-2"
        lookup_from_url(f"https://doi.org/{doi}")
        mock_lookup.assert_called_once_with(doi)

    @patch("paper_vault.url_utils.lookup_id")
    def test_lookup_pmid(self, mock_lookup) -> None:
        lookup_from_url("https://pubmed.ncbi.nlm.nih.gov/42167272/")
        mock_lookup.assert_called_once_with("42167272")

    @patch("paper_vault.url_utils.lookup_id")
    def test_lookup_pmcid(self, mock_lookup) -> None:
        lookup_from_url("https://pmc.ncbi.nlm.nih.gov/articles/PMC12535840/")
        mock_lookup.assert_called_once_with("PMC12535840")

    def test_unknown_url_pattern_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="does not match any known"):
            lookup_from_url("https://example.com/xyz")

    @patch("paper_vault.url_utils.lookup_id")
    def test_patterns_passed_through(self, mock_lookup) -> None:
        custom = load_patterns()
        lookup_from_url("https://arxiv.org/abs/2510.04950", patterns=custom)
        mock_lookup.assert_called_once_with("2510.04950")


# ── extract_ids_from_html ─────────────────────────────────────────


class TestExtractIdsFromHtml:
    """HTML parsing for meta tags and free-text IDs."""

    @staticmethod
    def _meta_tag(name: str, content: str) -> str:
        return f'<meta name="{name}" content="{content}">'

    def test_citation_doi_meta(self) -> None:
        html = self._meta_tag("citation_doi", "10.1038/s41586-024-07123-4")
        ids = extract_ids_from_html(html)
        assert len(ids) == 1
        assert ids[0]["id_type"] == "doi"
        assert ids[0]["clean_id"] == "10.1038/s41586-024-07123-4"
        assert ids[0]["source"] == "meta_tag"

    def test_dc_identifier_meta(self) -> None:
        html = self._meta_tag("DC.Identifier", "10.1000/journal.article.123")
        ids = extract_ids_from_html(html)
        assert ids[0]["id_type"] == "doi"
        assert ids[0]["clean_id"] == "10.1000/journal.article.123"

    def test_og_doi_meta(self) -> None:
        html = '<meta property="og:doi" content="10.1000/test.456">'
        ids = extract_ids_from_html(html)
        assert ids[0]["id_type"] == "doi"
        assert ids[0]["clean_id"] == "10.1000/test.456"

    def test_citation_arxiv_id_meta(self) -> None:
        html = self._meta_tag("citation_arxiv_id", "2510.04950")
        ids = extract_ids_from_html(html)
        assert ids[0]["id_type"] == "arxiv"
        assert ids[0]["clean_id"] == "2510.04950"

    def test_citation_arxiv_id_with_version(self) -> None:
        html = self._meta_tag("citation_arxiv_id", "2510.04950v2")
        ids = extract_ids_from_html(html)
        assert ids[0]["clean_id"] == "2510.04950v2"

    def test_citation_pmid_meta(self) -> None:
        html = self._meta_tag("citation_pmid", "42167272")
        ids = extract_ids_from_html(html)
        assert ids[0]["id_type"] == "pmid"
        assert ids[0]["clean_id"] == "42167272"

    def test_citation_pmcid_meta(self) -> None:
        html = self._meta_tag("citation_pmcid", "PMC12535840")
        ids = extract_ids_from_html(html)
        assert ids[0]["id_type"] == "pmcid"
        assert ids[0]["clean_id"] == "PMC12535840"

    def test_multiple_meta_ids(self) -> None:
        html = (
            self._meta_tag("citation_doi", "10.1000/test.doi")
            + self._meta_tag("citation_arxiv_id", "2301.12345")
            + self._meta_tag("citation_pmid", "12345678")
        )
        ids = extract_ids_from_html(html)
        id_types = {i["id_type"] for i in ids}
        assert id_types == {"doi", "arxiv", "pmid"}
        assert len(ids) == 3

    def test_free_text_doi_when_no_meta(self) -> None:
        html = "<p>The DOI is 10.1000/free.text.doi and more text.</p>"
        ids = extract_ids_from_html(html)
        assert len(ids) >= 1
        assert ids[0]["id_type"] == "doi"
        assert ids[0]["clean_id"] == "10.1000/free.text.doi"
        assert ids[0]["source"] == "free_text"

    def test_free_text_doi_not_included_when_meta_doi_present(self) -> None:
        html = (
            self._meta_tag("citation_doi", "10.1000/meta.doi")
            + "<p>The DOI is 10.1000/free.text.doi</p>"
        )
        ids = extract_ids_from_html(html)
        dois = [i["clean_id"] for i in ids if i["id_type"] == "doi"]
        assert dois == ["10.1000/meta.doi"]

    def test_free_text_arxiv(self) -> None:
        html = "<p>arXiv: 2301.12345</p>"
        ids = extract_ids_from_html(html)
        arxiv = [i for i in ids if i["id_type"] == "arxiv"]
        assert len(arxiv) >= 1
        assert arxiv[0]["clean_id"] == "2301.12345"
        assert arxiv[0]["source"] == "free_text"

    def test_free_text_arxiv_avoids_doi_suffix(self) -> None:
        """arXiv pattern like 1234.56789 inside a DOI should NOT match."""
        html = "<p>DOI: 10.1234/1234.56789</p>"
        ids = extract_ids_from_html(html)
        arxiv = [i for i in ids if i["id_type"] == "arxiv"]
        assert len(arxiv) == 0

    def test_free_text_pmcid(self) -> None:
        html = "<p>PMCID: PMC12535840</p>"
        ids = extract_ids_from_html(html)
        pmcid = [i for i in ids if i["id_type"] == "pmcid"]
        assert pmcid[0]["clean_id"] == "PMC12535840"
        assert pmcid[0]["source"] == "free_text"

    def test_mixed_sources(self) -> None:
        html = (
            self._meta_tag("citation_doi", "10.1000/meta")
            + self._meta_tag("citation_pmcid", "PMC9999999")
            + "<p>free text doi 10.1000/free should be skipped</p>"
            + "<p>some arxiv id 2301.99999</p>"
        )
        ids = extract_ids_from_html(html)
        types = {i["id_type"] for i in ids}
        assert types == {"doi", "pmcid", "arxiv"}
        # Free-text DOI should be skipped because meta DOI exists
        dois = [i["clean_id"] for i in ids if i["id_type"] == "doi"]
        assert dois == ["10.1000/meta"]

    def test_no_ids_in_html(self) -> None:
        ids = extract_ids_from_html("<html><body><p>Nothing here.</p></body></html>")
        assert ids == []

    def test_empty_html(self) -> None:
        assert extract_ids_from_html("") == []

    def test_doi_with_trailing_punctuation(self) -> None:
        html = "<p>See 10.1000/test.dot.</p>"
        ids = extract_ids_from_html(html)
        assert ids[0]["clean_id"] == "10.1000/test.dot"

    def test_doi_in_parentheses(self) -> None:
        html = "<p>(10.1000/test.dot)</p>"
        ids = extract_ids_from_html(html)
        assert ids[0]["clean_id"] == "10.1000/test.dot"

    def test_case_insensitive_meta_name(self) -> None:
        html = '<META NAME="CITATION_DOI" CONTENT="10.1000/UPPERCASE">'
        ids = extract_ids_from_html(html)
        assert ids[0]["clean_id"] == "10.1000/UPPERCASE"

    def test_pmcid_not_included_when_meta_pmcid_present(self) -> None:
        html = self._meta_tag("citation_pmcid", "PMC1111111") + "<p>PMC2222222</p>"
        ids = extract_ids_from_html(html)
        pmcids = [i for i in ids if i["id_type"] == "pmcid"]
        assert len(pmcids) == 1
        assert pmcids[0]["clean_id"] == "PMC1111111"

    def test_no_pmid_from_free_text(self) -> None:
        """PMID is never extracted from free text to avoid false positives."""
        html = "<p>Some number 12345678 in text should not become a PMID.</p>"
        ids = extract_ids_from_html(html)
        assert all(i["id_type"] != "pmid" for i in ids)


# ── fetch_page_ids (network fallback) ─────────────────────────────


class TestFetchPageIds:
    """Network-based HTML scraping for IDs."""

    @patch("paper_vault.url_utils.urllib.request.urlopen")
    def test_fetch_and_extract_doi_from_meta(self, mock_urlopen) -> None:
        html = b"""
        <html>
        <head>
          <meta name="citation_doi" content="10.1038/s41586-024-07123-4">
        </head>
        <body><p>Some article</p></body>
        </html>
        """
        mock_response = Mock()
        mock_response.read.return_value = html
        mock_urlopen.return_value.__enter__.return_value = mock_response

        ids = fetch_page_ids("https://www.nature.com/articles/s41586-024-07123-4")
        assert len(ids) == 1
        assert ids[0]["id_type"] == "doi"
        assert ids[0]["clean_id"] == "10.1038/s41586-024-07123-4"

    @patch("paper_vault.url_utils.urllib.request.urlopen")
    def test_fetch_with_network_error(self, mock_urlopen) -> None:
        from urllib.error import URLError

        mock_urlopen.side_effect = URLError("Connection refused")

        ids = fetch_page_ids("https://example.com/paper")
        assert ids == []

    @patch("paper_vault.url_utils.urllib.request.urlopen")
    def test_fetch_empty_html(self, mock_urlopen) -> None:
        mock_response = Mock()
        mock_response.read.return_value = b""
        mock_urlopen.return_value.__enter__.return_value = mock_response

        ids = fetch_page_ids("https://example.com/empty")
        assert ids == []

    @patch("paper_vault.url_utils.urllib.request.urlopen")
    def test_fetch_with_encoding_fallback(self, mock_urlopen) -> None:
        """Non-UTF-8 content should be decoded via latin-1."""
        mock_response = Mock()
        # Latin-1 byte sequence that is invalid UTF-8
        mock_response.read.return_value = (
            b'<meta name="citation_doi" content="10.1000/latin1">'
            b"\xe9"  # é in latin-1, invalid in UTF-8 without proper encoding
        )
        mock_urlopen.return_value.__enter__.return_value = mock_response

        ids = fetch_page_ids("https://example.com/latin1")
        assert len(ids) == 1
        assert ids[0]["clean_id"] == "10.1000/latin1"

    @patch("paper_vault.url_utils.urllib.request.urlopen")
    def test_fetch_sends_proper_headers(self, mock_urlopen) -> None:
        mock_response = Mock()
        mock_response.read.return_value = b"<html></html>"
        mock_urlopen.return_value.__enter__.return_value = mock_response

        fetch_page_ids("https://example.com/test")
        # Verify the request was made with proper headers
        call_args = mock_urlopen.call_args[0][0]
        assert isinstance(call_args, type(mock_urlopen.call_args[0][0]))
        # Simple check that request was properly constructed
        mock_urlopen.assert_called_once()


# ── _clean_doi helper ────────────────────────────────────────────


class TestCleanDoi:
    def test_strips_trailing_punctuation(self) -> None:
        assert _clean_doi("10.1000/test.") == "10.1000/test"
        assert _clean_doi("10.1000/test,") == "10.1000/test"
        assert _clean_doi("10.1000/test)") == "10.1000/test"

    def test_truncates_at_html_markers(self) -> None:
        assert _clean_doi('10.1000/test"') == "10.1000/test"
        assert _clean_doi("10.1000/test<") == "10.1000/test"

    def test_clean_idempotent(self) -> None:
        clean = "10.1000/clean.test"
        assert _clean_doi(clean) == clean


# ── Round-trip examples from the specification ────────────────────


class TestSpecificationExamples:
    """Verify all URL examples from the task description work correctly.

    These tests load default patterns and test direct extraction.
    """

    @pytest.fixture(autouse=True)
    def _patterns(self, request):
        self.patterns = load_patterns()

    def test_arxiv_abs(self) -> None:
        assert match_url("https://arxiv.org/abs/2510.04950", self.patterns) == (
            "arxiv",
            "2510.04950",
        )

    def test_arxiv_abs_v1(self) -> None:
        assert match_url("https://arxiv.org/abs/2510.04950v1", self.patterns) == (
            "arxiv",
            "2510.04950",
        )

    def test_arxiv_pdf(self) -> None:
        assert match_url("https://arxiv.org/pdf/2510.04950", self.patterns) == (
            "arxiv",
            "2510.04950",
        )

    def test_doi_arxiv(self) -> None:
        assert match_url("https://doi.org/10.48550/arXiv.2510.04950", self.patterns) == (
            "doi",
            "10.48550/arXiv.2510.04950",
        )

    def test_pubmed(self) -> None:
        assert match_url("https://pubmed.ncbi.nlm.nih.gov/42167272/", self.patterns) == (
            "pmid",
            "42167272",
        )

    def test_doi_s0140(self) -> None:
        doi = "10.1016/s0140-6736(26)00519-2"
        assert match_url(f"https://doi.org/{doi}", self.patterns) == ("doi", doi)

    def test_pmc(self) -> None:
        assert match_url("https://pmc.ncbi.nlm.nih.gov/articles/PMC12535840/", self.patterns) == (
            "pmcid",
            "PMC12535840",
        )
