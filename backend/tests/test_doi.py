from __future__ import annotations

from pathlib import Path
from unittest.mock import Mock, patch

from paper_vault.doi import (
    _build_fields,
    _generate_key,
    _get_entry_type,
    get_bib_entry_from_doi,
    is_doi,
    try_download_pdf,
)


class TestIsDoi:
    def test_valid_doi(self) -> None:
        assert is_doi("10.1101/2025.07.31.667797") is True
        assert is_doi("10.1000/xyz123") is True
        assert is_doi("10.1038/s41586-024-07123-4") is True

    def test_invalid_doi(self) -> None:
        assert is_doi("") is False
        assert is_doi("not-a-doi") is False
        assert is_doi("doi:10.1000/test") is False
        assert is_doi("10.123") is False  # missing slash


class TestGenerateKey:
    def test_with_author_and_year(self) -> None:
        message = {
            "author": [{"family": "Smith", "given": "John"}],
            "published-print": {"date-parts": [[2024]]},
        }
        assert _generate_key(message) == "smith2024"

    def test_no_author_falls_back_to_doi_suffix(self) -> None:
        message = {
            "DOI": "10.1000/some-resource-123",
        }
        key = _generate_key(message)
        assert "unknown" not in key
        assert len(key) > 0

    def test_no_date_falls_back(self) -> None:
        message = {
            "author": [{"family": "Lee", "given": "Alice"}],
        }
        key = _generate_key(message)
        assert "lee" not in key  # no year, falls back to DOI


class TestBuildFields:
    def test_basic_fields(self) -> None:
        message = {
            "title": ["My Paper Title"],
            "author": [{"given": "John", "family": "Smith"}],
            "published-print": {"date-parts": [[2024, 6, 15]]},
            "container-title": ["Nature"],
            "DOI": "10.1000/test",
            "URL": "https://doi.org/10.1000/test",
            "volume": "42",
            "issue": "3",
            "page": "100-110",
            "publisher": "Some Publisher",
            "abstract": "This is an abstract.",
        }
        fields = _build_fields(message)
        assert fields["title"] == "My Paper Title"
        assert fields["author"] == "Smith, John"
        assert fields["year"] == "2024"
        assert fields["journal"] == "Nature"
        assert fields["doi"] == "10.1000/test"
        assert fields["url"] == "https://doi.org/10.1000/test"
        assert fields["volume"] == "42"
        assert fields["number"] == "3"
        assert fields["pages"] == "100-110"
        assert fields["publisher"] == "Some Publisher"
        assert fields["abstract"] == "This is an abstract."

    def test_multiple_authors(self) -> None:
        message = {
            "author": [
                {"given": "Alice", "family": "Lee"},
                {"given": "Bob", "family": "Chen"},
            ],
        }
        fields = _build_fields(message)
        assert fields["author"] == "Lee, Alice and Chen, Bob"


class TestGetEntryType:
    def test_mapping(self) -> None:
        assert _get_entry_type({"type": "journal-article"}) == "article"
        assert _get_entry_type({"type": "book-chapter"}) == "incollection"
        assert _get_entry_type({"type": "book"}) == "book"
        assert _get_entry_type({"type": "proceedings-article"}) == "inproceedings"
        assert _get_entry_type({"type": "report"}) == "techreport"
        assert _get_entry_type({"type": "thesis"}) == "phdthesis"
        assert _get_entry_type({"type": "posted-content"}) == "article"
        assert _get_entry_type({"type": "unknown-type"}) == "article"
        assert _get_entry_type({}) == "article"


class TestGetBibEntryFromDoi:
    @patch("paper_vault.doi._fetch_json")
    def test_success(self, mock_fetch: Mock) -> None:
        mock_fetch.return_value = {
            "message": {
                "title": ["A Great Paper"],
                "author": [{"given": "Jane", "family": "Doe"}],
                "issued": {"date-parts": [[2025]]},
                "container-title": ["A Journal"],
                "DOI": "10.1000/great-paper",
                "URL": "https://doi.org/10.1000/great-paper",
                "type": "journal-article",
            }
        }

        entry = get_bib_entry_from_doi("10.1000/great-paper")
        assert entry.key == "doe2025"
        assert entry.entry_type == "article"
        assert entry.fields["title"] == "A Great Paper"
        assert entry.fields["doi"] == "10.1000/great-paper"
        assert "@article{doe2025," in entry.raw

    @patch("paper_vault.doi._fetch_json")
    def test_api_error(self, mock_fetch: Mock) -> None:
        from urllib.error import HTTPError

        mock_fetch.side_effect = HTTPError(
            url="http://example.com",
            code=404,
            msg="Not Found",
            hdrs={},
            fp=None,  # type: ignore[arg-type]
        )

        import pytest

        with pytest.raises(HTTPError):
            get_bib_entry_from_doi("10.1000/nonexistent")


class TestTryDownloadPdf:
    @patch("paper_vault.doi.fetch_doi_metadata")
    @patch("paper_vault.doi.urllib.request.urlopen")
    def test_download_success(
        self, mock_urlopen: Mock, mock_fetch_meta: Mock, tmp_path: Path
    ) -> None:
        # Mock CrossRef metadata returning no PDF links
        mock_fetch_meta.return_value = {}

        # Mock the URL open response with PDF content
        mock_response = Mock()
        mock_response.headers = {"Content-Type": "application/pdf"}
        mock_response.read.return_value = b"%PDF-1.4\n%% mock content\n" + b"x" * 200
        mock_urlopen.return_value.__enter__.return_value = mock_response

        result = try_download_pdf("10.1000/test", tmp_path)
        assert result is not None
        assert result.exists()
        assert result.read_bytes() == mock_response.read.return_value

    @patch("paper_vault.doi.fetch_doi_metadata")
    @patch("paper_vault.doi.urllib.request.urlopen")
    def test_not_a_pdf_response(
        self, mock_urlopen: Mock, mock_fetch_meta: Mock, tmp_path: Path
    ) -> None:
        mock_fetch_meta.return_value = {}

        # Non-PDF content type returned
        mock_response = Mock()
        mock_response.headers = {"Content-Type": "text/html"}
        mock_urlopen.return_value.__enter__.return_value = mock_response

        result = try_download_pdf("10.1000/test", tmp_path)
        assert result is None

    @patch("paper_vault.doi.fetch_doi_metadata")
    @patch("paper_vault.doi.urllib.request.urlopen")
    def test_download_failure(
        self, mock_urlopen: Mock, mock_fetch_meta: Mock, tmp_path: Path
    ) -> None:
        from urllib.error import HTTPError

        mock_fetch_meta.return_value = {}
        mock_urlopen.side_effect = HTTPError(
            url="http://example.com",
            code=403,
            msg="Forbidden",
            hdrs={},
            fp=None,  # type: ignore[arg-type]
        )

        result = try_download_pdf("10.1000/test", tmp_path)
        assert result is None
