"""Tests for the lookup module (DOI/arXiv/PubMed/PMCID)."""

from __future__ import annotations

from unittest.mock import patch
from urllib.error import HTTPError, URLError

import pytest

from paper_vault.bibtex import BibEntry
from paper_vault.lookup import (
    _arxiv_generate_key,
    _arxiv_lookup_via_abs_page,
    _arxiv_type_to_bib,
    _clean_text,
    _crossref_message_to_entry,
    _generate_key,
    _map_crossref_type,
    detect_id_type,
    lookup_arxiv,
    lookup_doi,
    lookup_id,
    lookup_pmcid,
    lookup_pmid,
)


class TestDetectIdType:
    """ID pattern detection."""

    def test_detect_doi(self) -> None:
        assert detect_id_type("10.1000/xyz123") == ("doi", "10.1000/xyz123")

    def test_detect_arxiv_new(self) -> None:
        assert detect_id_type("2105.12345") == ("arxiv", "2105.12345")

    def test_detect_arxiv_old(self) -> None:
        assert detect_id_type("astro-ph/9901001") == ("arxiv", "astro-ph/9901001")

    def test_detect_arxiv_with_prefix(self) -> None:
        assert detect_id_type("arXiv:2105.12345") == ("arxiv", "2105.12345")

    def test_detect_pmcid(self) -> None:
        assert detect_id_type("PMC1234567") == ("pmcid", "PMC1234567")

    def test_detect_pmid(self) -> None:
        assert detect_id_type("12345678") == ("pmid", "12345678")

    def test_detect_short_pmid_is_not_pmid(self) -> None:
        assert detect_id_type("12345") is None  # < 6 digits

    def test_detect_arxiv_doi(self) -> None:
        assert detect_id_type("10.48550/arXiv.2606.20677") == (
            "arxiv",
            "2606.20677",
        )

    def test_detect_arxiv_doi_with_version(self) -> None:
        assert detect_id_type("10.48550/arXiv.2606.20677v1") == (
            "arxiv",
            "2606.20677v1",
        )

    def test_detect_arxiv_doi_old_style(self) -> None:
        assert detect_id_type("10.48550/arXiv.physics/0004057") == (
            "arxiv",
            "physics/0004057",
        )

    def test_detect_invalid(self) -> None:
        assert detect_id_type("") is None
        assert detect_id_type("not-an-id") is None
        assert detect_id_type("10.123") is None  # no slash


class TestCrossrefMessageToEntry:
    """Convert CrossRef message to BibEntry."""

    def test_basic_entry(self) -> None:
        message = {
            "title": ["Test Paper"],
            "author": [{"given": "John", "family": "Smith"}],
            "issued": {"date-parts": [[2024]]},
            "container-title": ["Test Journal"],
            "DOI": "10.1000/test",
            "type": "journal-article",
        }
        entry = _crossref_message_to_entry(message)
        assert entry.key == "smith_2024_test_paper"
        assert entry.entry_type == "article"
        assert entry.fields["title"] == "Test Paper"
        assert entry.fields["author"] == "Smith, John"
        assert entry.fields["year"] == "2024"

    def test_multiple_authors(self) -> None:
        message = {
            "title": ["Multi Author"],
            "author": [
                {"given": "Alice", "family": "Lee"},
                {"given": "Bob", "family": "Chen"},
            ],
            "issued": {"date-parts": [[2023]]},
            "DOI": "10.1000/multi",
            "type": "journal-article",
        }
        entry = _crossref_message_to_entry(message)
        assert entry.fields["author"] == "Lee, Alice and Chen, Bob"

    def test_strips_html_from_abstract(self) -> None:
        message = {
            "title": ["Paper"],
            "author": [{"given": "John", "family": "Smith"}],
            "issued": {"date-parts": [[2024]]},
            "DOI": "10.1000/test",
            "type": "journal-article",
            "abstract": "<p>This is <b>important</b>.</p>",
        }
        entry = _crossref_message_to_entry(message)
        assert "important" in entry.fields.get("abstract", "")

    def test_missing_title(self) -> None:
        message = {
            "author": [{"given": "Jane", "family": "Doe"}],
            "issued": {"date-parts": [[2025]]},
            "DOI": "10.1000/no-title",
            "type": "journal-article",
        }
        entry = _crossref_message_to_entry(message)
        assert entry.key == "doe_2025_paper"


class TestGenerateKey:
    """BibTeX key generation from CrossRef message."""

    def test_with_author_and_year(self) -> None:
        msg = {"author": [{"family": "Smith"}], "issued": {"date-parts": [[2024]]}}
        assert _generate_key(msg) == "smith_2024_paper"

    def test_no_year_falls_back_to_unknown(self) -> None:
        msg = {"author": [{"family": "Smith"}], "DOI": "10.1000/fallback"}
        assert _generate_key(msg) == "smith_unknown_paper"

    def test_no_author_falls_back_to_unknown(self) -> None:
        msg = {"issued": {"date-parts": [[2024]]}, "DOI": "10.1000/test123"}
        assert _generate_key(msg) == "unknown_2024_paper"


class TestMapCrossrefType:
    """CrossRef type → BibTeX type mapping."""

    def test_known_types(self) -> None:
        assert _map_crossref_type("journal-article") == "article"
        assert _map_crossref_type("book-chapter") == "incollection"
        assert _map_crossref_type("proceedings-article") == "inproceedings"
        assert _map_crossref_type("thesis") == "phdthesis"

    def test_unknown_defaults_to_article(self) -> None:
        assert _map_crossref_type("unknown-type") == "article"
        assert _map_crossref_type("") == "article"


class TestArxivHelpers:
    """arXiv-specific helpers."""

    def test_type_to_bib(self) -> None:
        assert _arxiv_type_to_bib("article") == "article"
        assert _arxiv_type_to_bib("book") == "book"

    def test_generate_key(self) -> None:
        key = _arxiv_generate_key(["Smith"], "2024", "A Test Paper Title")
        assert key == "smith_2024_test_paper_title"


class TestCleanText:
    """HTML cleaning."""

    def test_strips_tags(self) -> None:
        assert _clean_text("<p>Hello <b>World</b></p>") == "Hello World"

    def test_decodes_entities(self) -> None:
        assert _clean_text("a &amp; b &lt; c") == "a & b < c"

    def test_strips_whitespace(self) -> None:
        assert _clean_text("  hello  ") == "hello"

    def test_empty(self) -> None:
        assert _clean_text("") == ""


class _FakeResponse:
    """Minimal context-manager response for ``urlopen`` patches."""

    def __init__(self, payload: bytes) -> None:
        self._payload = payload

    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, *args: object) -> bool:
        return False

    def read(self) -> bytes:
        return self._payload


class TestLookupDoi:
    """DOI lookup (mocked network)."""

    @patch("paper_vault.lookup.fetch_json")
    def test_lookup_doi(self, mock_fetch) -> None:
        mock_fetch.return_value = {
            "message": {
                "title": ["DOI Paper"],
                "author": [{"given": "Jane", "family": "Doe"}],
                "issued": {"date-parts": [[2025]]},
                "DOI": "10.1000/doi-paper",
                "type": "journal-article",
            }
        }
        entry = lookup_doi("10.1000/doi-paper")
        assert entry.key == "doe_2025_paper"
        assert entry.fields["title"] == "DOI Paper"
        mock_fetch.assert_called_once()

    @patch("paper_vault.lookup.fetch_json")
    def test_lookup_doi_network_error(self, mock_fetch) -> None:
        from urllib.error import HTTPError

        mock_fetch.side_effect = HTTPError(
            url="http://example.com",
            code=404,
            msg="Not Found",
            hdrs={},
            fp=None,
        )
        import pytest

        with pytest.raises(HTTPError):
            lookup_doi("10.1000/nonexistent")


class TestLookupArxiv:
    """arXiv lookup (mocked network)."""

    @patch("paper_vault.lookup.fetch_xml", side_effect=Exception("API down"))
    @patch("paper_vault.lookup._arxiv_lookup_via_abs_page")
    def test_lookup_arxiv(self, mock_abs, mock_xml) -> None:
        mock_abs.return_value = BibEntry(
            entry_type="article",
            key="smith2024",
            fields={"title": "ArXiv Paper", "author": "Smith, J", "year": "2024"},
            raw="@article{smith2024, title={ArXiv Paper}}",
        )
        entry = lookup_arxiv("2105.12345")
        assert entry.key == "smith2024"
        assert entry.fields["title"] == "ArXiv Paper"
        mock_abs.assert_called_once_with("2105.12345")


class TestLookupDoiVersionRetry:
    def test_lookup_doi_retries_without_version(self) -> None:
        """A versioned DOI that CrossRef rejects is retried without the suffix."""
        message = {"title": ["T"], "DOI": "10.1000/x"}
        with patch(
            "paper_vault.lookup.fetch_json",
            side_effect=[
                HTTPError("u", 404, "not found", {}, None),
                {"message": message},
            ],
        ) as mock_fetch:
            entry = lookup_doi("10.1000/xv2")

        assert entry.fields["doi"] == "10.1000/x"
        assert mock_fetch.call_args_list[1].args[0].endswith("10.1000%2Fx")


class TestLookupArxivFallback:
    """The arXiv API failure path falls back to scraping the abs page."""

    def test_lookup_arxiv_falls_back_to_html(self) -> None:
        entry = BibEntry(
            entry_type="article", key="k", fields={"title": "T"}, raw=""
        )
        with (
            patch("paper_vault.lookup.fetch_xml", side_effect=URLError("down")),
            patch(
                "paper_vault.lookup._arxiv_lookup_via_abs_page", return_value=entry
            ) as mock_abs,
        ):
            assert lookup_arxiv("2105.12345") is entry

        mock_abs.assert_called_once_with("2105.12345")

    def test_abs_page_scraper_builds_entry(self) -> None:
        html = (
            '<meta name="citation_title" content="A Paper">'
            '<meta name="citation_author" content="Lee A">'
            '<meta name="citation_author" content="Kim B">'
            '<meta name="citation_date" content="2024-01-02">'
            '<meta name="citation_abstract" content="Some &#39;text&#39;">'
        )
        with patch(
            "paper_vault.lookup.urllib.request.urlopen",
            return_value=_FakeResponse(html.encode("utf-8")),
        ):
            entry = _arxiv_lookup_via_abs_page("2105.12345")

        assert entry.fields["title"] == "A Paper"
        assert entry.fields["author"] == "Lee A and Kim B"
        assert entry.fields["year"] == "2024"
        assert entry.fields["eprint"] == "2105.12345"
        assert entry.fields["abstract"] == "Some 'text'"


class TestLookupPmid:
    """PubMed ID lookup (mocked network)."""

    @patch("paper_vault.lookup.lookup_doi")
    @patch("paper_vault.lookup._ncbi_fetch_summary")
    @patch("paper_vault.lookup.fetch_xml")
    def test_lookup_pmid(self, mock_xml, mock_summary, mock_lookup_doi) -> None:
        mock_xml.return_value = """<?xml version="1.0"?>
        <eSummaryResult>
          <DocSum>
            <Id>12345678</Id>
            <Item Name="PubDate">2024 Jan 1</Item>
            <Item Name="Title">Test PubMed Paper</Item>
            <Item Name="AuthorList">Smith J, Doe J</Item>
            <Item Name="FullJournalName">Test Journal</Item>
            <Item Name="Volume">10</Item>
            <Item Name="Issue">2</Item>
            <Item Name="Pages">100-110</Item>
            <Item Name="DOI">10.1000/pmid-test</Item>
          </DocSum>
        </eSummaryResult>"""
        mock_lookup_doi.return_value = BibEntry(
            entry_type="article",
            key="smith2024",
            fields={"title": "Test PubMed Paper", "author": "Smith, J", "year": "2024"},
            raw="@article{smith2024}",
        )
        entry = lookup_pmid("12345678")
        assert entry.fields["title"] == "Test PubMed Paper"
        assert "Smith" in entry.fields.get("author", "")

    @patch("paper_vault.lookup._ncbi_fetch_summary")
    def test_lookup_pmid_empty(self, mock_summary) -> None:
        mock_summary.return_value = {}
        # An empty summary means the PMID does not resolve; building a
        # titleless record would silently corrupt the library.
        with pytest.raises(ValueError, match="No PubMed record"):
            lookup_pmid("99999999")


class TestLookupPmcid:
    """PMC ID lookup (mocked network)."""

    @patch("paper_vault.lookup._ncbi_fetch_summary")
    def test_lookup_pmcid(self, mock_summary) -> None:
        mock_summary.return_value = {
            "title": "PMC Paper",
            "authors": [{"name": "Lee A"}],
            "pubdate": "2024",
            "source": "PMC Journal",
            "articleids": [],
        }
        entry = lookup_pmcid("PMC12345678")
        assert entry.fields["title"] == "PMC Paper"
        assert "Lee" in entry.fields.get("author", "")


class TestLookupPmcidDelegation:
    def test_pmcid_delegates_to_pmid_when_no_doi(self) -> None:
        summary = {"articleids": [{"idtype": "pubmed", "value": "999"}]}
        sentinel = BibEntry(
            entry_type="article", key="k", fields={"title": "T"}, raw=""
        )
        with (
            patch("paper_vault.lookup._ncbi_fetch_summary", return_value=summary),
            patch("paper_vault.lookup.lookup_pmid", return_value=sentinel) as mock_pmid,
        ):
            assert lookup_pmcid("PMC1") is sentinel

        mock_pmid.assert_called_once_with("999")


class TestNcbiSummaryFallback:
    """The direct-summary fallback must keep all bibliographic fields."""

    SUMMARY = {
        "title": "Fallback Paper",
        "authors": [{"name": "Lee A"}],
        "pubdate": "2024 Mar",
        "source": "Fallback Journal",
        "volume": "10",
        "issue": "2",
        "pages": "100-110",
        "doi": "10.1000/fallback",
    }

    def test_pmid_fallback_carries_volume_issue_pages_and_doi(self) -> None:
        with patch(
            "paper_vault.lookup._ncbi_fetch_summary", return_value=self.SUMMARY
        ):
            entry = lookup_pmid("12345678")

        assert entry.fields["pmid"] == "12345678"
        assert entry.fields["volume"] == "10"
        assert entry.fields["number"] == "2"
        assert entry.fields["pages"] == "100-110"
        assert entry.fields["doi"] == "10.1000/fallback"

    def test_pmcid_fallback_carries_volume_issue_pages_and_doi(self) -> None:
        summary = {**self.SUMMARY, "articleids": []}
        with patch("paper_vault.lookup._ncbi_fetch_summary", return_value=summary):
            entry = lookup_pmcid("PMC1234567")

        assert entry.fields["pmcid"] == "PMC1234567"
        assert entry.fields["volume"] == "10"
        assert entry.fields["number"] == "2"
        assert entry.fields["pages"] == "100-110"
        assert entry.fields["doi"] == "10.1000/fallback"


class TestLookupId:
    """Unified ID dispatcher."""

    @patch("paper_vault.lookup.lookup_doi")
    def test_lookup_id_doi(self, mock_doi) -> None:
        from paper_vault.bibtex import BibEntry

        mock_doi.return_value = BibEntry(entry_type="article", key="test2024", fields={}, raw="")
        entry = lookup_id("10.1000/some-doi")
        assert entry.key == "test2024"

    @patch("paper_vault.lookup.lookup_arxiv")
    def test_lookup_id_arxiv(self, mock_arxiv) -> None:
        from paper_vault.bibtex import BibEntry

        mock_arxiv.return_value = BibEntry(entry_type="article", key="arxiv2024", fields={}, raw="")
        entry = lookup_id("2105.12345")
        assert entry.key == "arxiv2024"

    def test_lookup_id_unknown(self) -> None:
        import pytest

        with pytest.raises(ValueError, match="Unrecognised ID"):
            lookup_id("not-an-id")


class TestNcbiErrorPayload:
    """NCBI returns HTTP 200 with an ``error`` payload for unknown IDs."""

    def test_pmid_error_payload_raises_instead_of_building_empty_entry(self) -> None:
        payload = {
            "result": {
                "999999999": {"error": "cannot get document summary"},
                "uids": [],
            }
        }
        with patch("paper_vault.lookup.fetch_json", return_value=payload):
            with pytest.raises(ValueError, match="No PubMed record"):
                lookup_pmid("999999999")

    def test_pmcid_error_payload_raises_instead_of_building_empty_entry(self) -> None:
        payload = {
            "result": {
                "999999999": {"error": "cannot get document summary"},
                "uids": [],
            }
        }
        with patch("paper_vault.lookup.fetch_json", return_value=payload):
            with pytest.raises(ValueError, match="No PMC record"):
                lookup_pmcid("PMC999999999")


class TestIdentifierRetention:
    """A CrossRef resolution must keep the identifier the user supplied."""

    def test_pmid_survives_a_crossref_resolution(self) -> None:
        entry = BibEntry(
            entry_type="article", key="resolved", fields={"title": "T"}, raw=""
        )
        summary = {"articleids": [{"idtype": "doi", "value": "10.1000/x"}]}
        with (
            patch("paper_vault.lookup._ncbi_fetch_summary", return_value=summary),
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
        ):
            result = lookup_pmid("12345678")

        assert result.fields["pmid"] == "12345678"

    def test_pmcid_survives_a_crossref_resolution(self) -> None:
        entry = BibEntry(
            entry_type="article", key="resolved", fields={"title": "T"}, raw=""
        )
        summary = {"articleids": [{"idtype": "doi", "value": "10.1000/x"}]}
        with (
            patch("paper_vault.lookup._ncbi_fetch_summary", return_value=summary),
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
        ):
            result = lookup_pmcid("PMC1234567")

        assert result.fields["pmcid"] == "PMC1234567"


class TestAbstractBackfill:
    """lookup_id backfills an abstract the primary lookup lacks."""

    def test_missing_abstract_is_filled_and_bib_rebuilt(self) -> None:
        entry = BibEntry(
            entry_type="article",
            key="k",
            fields={"title": "T", "doi": "10.1016/x"},
            raw="@article{k, title = {T}}",
        )
        with (
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
            patch(
                "paper_vault.lookup.fetch_abstract", return_value="An abstract."
            ) as mock_abstract,
        ):
            result = lookup_id("10.1016/x")

        mock_abstract.assert_called_once_with(doi="10.1016/x", pmid="")
        assert result.fields["abstract"] == "An abstract."
        assert "abstract = {An abstract.}" in result.raw

    def test_existing_abstract_skips_the_backfill(self) -> None:
        entry = BibEntry(
            entry_type="article",
            key="k",
            fields={"title": "T", "doi": "10.1016/x", "abstract": "Already there."},
            raw="",
        )
        with (
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
            patch("paper_vault.lookup.fetch_abstract") as mock_abstract,
        ):
            result = lookup_id("10.1016/x")

        mock_abstract.assert_not_called()
        assert result.fields["abstract"] == "Already there."

    def test_entry_without_identifier_skips_the_backfill(self) -> None:
        entry = BibEntry(entry_type="article", key="k", fields={"title": "T"}, raw="")
        with (
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
            patch("paper_vault.lookup.fetch_abstract") as mock_abstract,
        ):
            result = lookup_id("10.1016/x")

        mock_abstract.assert_not_called()
        assert "abstract" not in result.fields

    def test_empty_backfill_leaves_the_entry_untouched(self) -> None:
        entry = BibEntry(
            entry_type="article", key="k", fields={"doi": "10.1016/x"}, raw="raw"
        )
        with (
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
            patch("paper_vault.lookup.fetch_abstract", return_value=""),
        ):
            result = lookup_id("10.1016/x")

        assert "abstract" not in result.fields
        assert result.raw == "raw"

    def test_pmid_lookup_passes_the_pmid_to_the_backfill(self) -> None:
        entry = BibEntry(
            entry_type="article",
            key="k",
            fields={"title": "T", "doi": "10.1016/x"},
            raw="",
        )
        summary = {"articleids": [{"idtype": "doi", "value": "10.1016/x"}]}
        with (
            patch("paper_vault.lookup._ncbi_fetch_summary", return_value=summary),
            patch("paper_vault.lookup.lookup_doi", return_value=entry),
            patch(
                "paper_vault.lookup.fetch_abstract", return_value="A."
            ) as mock_abstract,
        ):
            result = lookup_id("43240561")

        mock_abstract.assert_called_once_with(doi="10.1016/x", pmid="43240561")
        assert result.fields["abstract"] == "A."

    def test_arxiv_lookup_does_not_use_the_backfill(self) -> None:
        entry = BibEntry(
            entry_type="article",
            key="a",
            fields={"title": "T", "eprint": "2105.12345"},
            raw="",
        )
        with (
            patch("paper_vault.lookup.lookup_arxiv", return_value=entry),
            patch("paper_vault.lookup.fetch_abstract") as mock_abstract,
        ):
            lookup_id("2105.12345")

        mock_abstract.assert_not_called()
