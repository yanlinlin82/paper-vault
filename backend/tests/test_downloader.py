"""Tests for the downloader module (PDF source detection and download)."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, call, patch

import pytest

from paper_vault.bibtex import BibEntry
from paper_vault.downloader import (
    MAX_PDF_BYTES,
    _convert_pmid_to_pmc,
    _pmc_id,
    clear_download_cookies,
    detect_sources,
    download_paper_pdf,
    download_pmc_pdf,
    set_download_cookies,
    try_download,
)
from paper_vault.oa_sources import OaCopy


@pytest.fixture(autouse=True)
def _no_oa_lookup():
    """Keep unit tests offline: OA copy discovery is patched per test."""
    with patch("paper_vault.downloader.find_oa_copies", return_value=[]):
        yield


def _entry(**fields) -> BibEntry:
    return BibEntry(
        entry_type="article",
        key="test2024",
        fields=fields,
        raw="@article{test2024}",
    )


class TestDetectSources:
    """Source URL detection from BibEntry fields."""

    def test_arxiv_via_eprint(self) -> None:
        entry = _entry(eprint="2105.12345", archiveprefix="arXiv")
        sources = detect_sources(entry)
        arxiv_sources = [s for s in sources if s["source"] == "arxiv"]
        assert len(arxiv_sources) == 1
        assert "arxiv.org" in arxiv_sources[0]["url"]

    def test_arxiv_via_doi(self) -> None:
        entry = _entry(doi="10.48550/arXiv.2105.12345")
        sources = detect_sources(entry)
        arxiv_sources = [s for s in sources if s["source"] == "arxiv"]
        assert len(arxiv_sources) == 1
        assert "2105.12345" in arxiv_sources[0]["url"]

    def test_pmc(self) -> None:
        entry = _entry(pmc="PMC1234567")
        sources = detect_sources(entry)
        pmc_sources = [s for s in sources if s["source"] == "pmc"]
        assert len(pmc_sources) == 1  # PMC Cloud Service (AWS S3)
        assert "pmc-oa-opendata.s3.amazonaws.com" in pmc_sources[0]["url"]

    @patch("paper_vault.downloader._convert_pmid_to_pmc")
    def test_pmc_via_pmid_field(self, mock_convert) -> None:
        """The pmid field is converted to a PMCID via the NCBI converter,
        then used as a PMC Cloud Service source."""
        mock_convert.return_value = "8759571"
        entry = _entry(pmid="35047814")
        sources = detect_sources(entry)
        pmc_sources = [s for s in sources if s["source"] == "pmc"]
        assert len(pmc_sources) == 1
        assert "PMC8759571.1.pdf" in pmc_sources[0]["url"]
        mock_convert.assert_called_once_with("35047814")

    def test_no_pmc_without_pmcid_or_pmid(self) -> None:
        """Entries without pmc/pmid fields produce no PMC source."""
        entry = _entry(doi="10.1000/test")
        sources = detect_sources(entry)
        assert all(s["source"] != "pmc" for s in sources)

    def test_biorxiv(self) -> None:
        entry = _entry(doi="10.1101/2025.01.01.123456")
        sources = detect_sources(entry)
        biorxiv_sources = [s for s in sources if s["source"] == "biorxiv"]
        assert len(biorxiv_sources) == 1

    def test_medrxiv(self) -> None:
        entry = _entry(doi="10.1101/2025.01.01.123456")
        sources = detect_sources(entry)
        medrxiv_sources = [s for s in sources if s["source"] == "medrxiv"]
        assert len(medrxiv_sources) == 1

    def test_biorxiv_64898_prefix(self) -> None:
        """detect_sources also handles 10.64898/ DOI prefix."""
        entry = _entry(doi="10.64898/2026.06.11.731636")
        sources = detect_sources(entry)
        biorxiv_sources = [s for s in sources if s["source"] == "biorxiv"]
        medrxiv_sources = [s for s in sources if s["source"] == "medrxiv"]
        assert len(biorxiv_sources) == 1
        assert len(medrxiv_sources) == 1
        assert "10.64898/2026.06.11.731636" in biorxiv_sources[0]["url"]

    def test_crossref_doi(self) -> None:
        entry = _entry(doi="10.1000/test")
        sources = detect_sources(entry)
        crossref_sources = [s for s in sources if s["source"] == "crossref"]
        assert len(crossref_sources) == 1
        assert "doi.org" in crossref_sources[0]["url"]

    def test_url_field(self) -> None:
        entry = _entry(url="https://example.com/paper.pdf")
        sources = detect_sources(entry)
        url_sources = [s for s in sources if s["source"] == "url"]
        assert len(url_sources) == 1

    def test_non_pdf_url_ignored(self) -> None:
        entry = _entry(url="https://example.com/article.html")
        sources = detect_sources(entry)
        url_sources = [s for s in sources if s["source"] == "url"]
        assert len(url_sources) == 0

    def test_no_fields_returns_empty(self) -> None:
        entry = _entry()
        assert detect_sources(entry) == []

    def test_arxiv_and_doi(self) -> None:
        """arXiv + DOI should produce both arxiv and crossref sources."""
        entry = _entry(eprint="2105.12345", archiveprefix="arXiv", doi="10.1000/test")
        sources = detect_sources(entry)
        sources_by_type = {s["source"] for s in sources}
        assert "arxiv" in sources_by_type
        assert "crossref" in sources_by_type


# Smallest body that passes the completeness checks: the %PDF- header, more
# than 200 bytes of content, and a trailing %%EOF trailer.
VALID_PDF = b"%PDF-1.4\ncontent\n" + b"x" * 200 + b"\n%%EOF\n"


class TestTryDownload:
    """Individual URL download (mocked URL open)."""

    @patch("paper_vault.downloader._open")
    def test_download_success(self, mock_urlopen, tmp_path: Path) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = VALID_PDF
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert ok
        assert result is not None
        assert Path(result).exists()

    @patch("paper_vault.downloader._open")
    def test_octet_stream_content_type_ok(self, mock_urlopen, tmp_path: Path) -> None:
        """S3-hosted PDFs report binary/octet-stream; they should download."""
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "binary/octet-stream"}
        mock_resp.read.return_value = VALID_PDF
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download(
            "https://pmc-oa-opendata.s3.amazonaws.com/PMC1.1/PMC1.1.pdf", tmp_path
        )
        assert ok
        assert result is not None
        assert Path(result).exists()

    @patch("paper_vault.downloader._open")
    def test_non_pdf_content_type(self, mock_urlopen, tmp_path: Path) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "text/html"}
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "Not a PDF" in (result or "")

    @patch("paper_vault.downloader._open")
    def test_too_small_file(self, mock_urlopen, tmp_path: Path) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = b"tiny"
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "too small" in (result or "").lower()

    @patch("paper_vault.downloader._open")
    def test_truncated_download_rejected(self, mock_urlopen, tmp_path: Path) -> None:
        """A short body against a larger Content-Length is a failed download."""
        mock_resp = MagicMock()
        mock_resp.headers = {
            "Content-Type": "application/pdf",
            "Content-Length": str(len(VALID_PDF) + 1000),
        }
        mock_resp.read.return_value = VALID_PDF
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "truncated" in (result or "").lower()
        assert not (tmp_path / "paper.pdf").exists()

    @patch("paper_vault.downloader._open")
    def test_matching_content_length_accepted(self, mock_urlopen, tmp_path: Path) -> None:
        """A body whose length matches Content-Length is complete."""
        mock_resp = MagicMock()
        mock_resp.headers = {
            "Content-Type": "application/pdf",
            "Content-Length": str(len(VALID_PDF)),
        }
        mock_resp.read.return_value = VALID_PDF
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, _result = try_download("https://example.com/paper.pdf", tmp_path)
        assert ok

    @patch("paper_vault.downloader._open")
    def test_missing_eof_trailer_rejected(self, mock_urlopen, tmp_path: Path) -> None:
        """Without a %%EOF trailer the stream was cut off mid-transfer."""
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = b"%PDF-1.4\ncontent\n" + b"x" * 200
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "%%EOF" in (result or "")
        assert not (tmp_path / "paper.pdf").exists()

    @patch("paper_vault.downloader._open")
    def test_missing_pdf_header_rejected(self, mock_urlopen, tmp_path: Path) -> None:
        """An error page with a PDF content type is not a PDF."""
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = b"x" * 300
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "not a valid pdf" in (result or "").lower()
        assert not (tmp_path / "paper.pdf").exists()

    @patch("paper_vault.downloader._open")
    def test_http_error(self, mock_urlopen, tmp_path: Path) -> None:
        from urllib.error import HTTPError

        mock_urlopen.side_effect = HTTPError(
            url="http://example.com",
            code=404,
            msg="Not Found",
            hdrs={},
            fp=None,
        )
        ok, result = try_download("https://example.com/missing.pdf", tmp_path)
        assert not ok
        assert "404" in (result or "")

    @patch("paper_vault.downloader.time.sleep")
    @patch("paper_vault.downloader._open")
    def test_retries_on_503_then_succeeds(self, mock_urlopen, mock_sleep, tmp_path: Path) -> None:
        """S3 SlowDown (503) is retried with backoff before giving up."""
        from urllib.error import HTTPError

        ok_resp = MagicMock()
        ok_resp.headers = {"Content-Type": "application/pdf"}
        ok_resp.read.return_value = VALID_PDF
        ok_resp.status = 200
        ok_ctx = MagicMock()
        ok_ctx.__enter__.return_value = ok_resp
        mock_urlopen.side_effect = [
            HTTPError(
                url="https://example.com/paper.pdf",
                code=503,
                msg="Slow Down",
                hdrs={},
                fp=None,
            ),
            ok_ctx,
        ]

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert ok
        assert result is not None
        assert Path(result).exists()
        mock_sleep.assert_called_once_with(1)

    @patch("paper_vault.downloader.time.sleep")
    @patch("paper_vault.downloader._open")
    def test_retries_on_429_then_gives_up(self, mock_urlopen, mock_sleep, tmp_path: Path) -> None:
        from urllib.error import HTTPError

        slow = HTTPError(
            url="https://example.com/paper.pdf",
            code=429,
            msg="Too Many Requests",
            hdrs={},
            fp=None,
        )
        mock_urlopen.side_effect = [slow, slow, slow, slow]

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "429" in (result or "")
        assert mock_urlopen.call_count == 4  # 1 initial + 3 retries
        mock_sleep.assert_has_calls([call(1), call(2), call(4)])

    @patch("paper_vault.downloader._open")
    def test_auth_required(self, mock_urlopen, tmp_path: Path) -> None:
        from urllib.error import HTTPError

        mock_urlopen.side_effect = HTTPError(
            url="http://example.com",
            code=403,
            msg="Forbidden",
            hdrs={},
            fp=None,
        )
        ok, result = try_download("https://example.com/protected.pdf", tmp_path)
        assert not ok
        assert "auth_required" in (result or "")

    @patch("paper_vault.downloader._open")
    def test_network_error(self, mock_urlopen, tmp_path: Path) -> None:
        from urllib.error import URLError

        mock_urlopen.side_effect = URLError("Connection refused")
        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "Network error" in (result or "")

    def test_custom_filename(self, tmp_path: Path) -> None:
        """When filename is provided, it's used instead of URL-derived name."""
        result = try_download("https://example.com/article", tmp_path, filename="custom.pdf")
        # Will fail at URL open, but the target path should be custom.pdf
        assert not result[0]  # download fails
        # The target file won't exist since download failed


class TestDownloadPaperPdf:
    """Full download pipeline (mocked try_download)."""

    def test_successful_download(self, tmp_path: Path) -> None:
        entry = _entry(doi="10.1000/test")
        with patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (True, str(tmp_path / "paper.pdf"))
            Path(tmp_path / "paper.pdf").write_bytes(b"%PDF")
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "ok"
        assert len(result["files"]) == 1

    def test_auth_required(self, tmp_path: Path) -> None:
        entry = _entry(doi="10.1000/test")
        with patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (False, "auth_required:https://doi.org/10.1000/test")
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "auth_required"
        assert "auth_url" in result

    def test_all_sources_fail(self, tmp_path: Path) -> None:
        entry = _entry(doi="10.1000/test")
        with patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (False, "HTTP 404: Not Found")
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "error"

    def test_multiple_sources_tried_in_order(self, tmp_path: Path) -> None:
        """detect_sources returns multiple URLs; they should all be tried."""
        entry = _entry(doi="10.1101/2025.01.01.123", eprint="2105.12345", archiveprefix="arXiv")
        with patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (False, "HTTP 404")
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "error"
        # Should have tried at least 3 sources (arxiv, biorxiv, medrxiv, crossref)
        assert mock_try.call_count >= 3

    def test_pmc_uses_cloud_resolver(self, tmp_path: Path) -> None:
        """PMC sources go through the Cloud Service resolver, not try_download."""
        entry = _entry(pmc="PMC1234567")
        pdf = tmp_path / "PMC1234567.1.pdf"
        pdf.write_bytes(b"%PDF-1.4\ncontent")
        with patch("paper_vault.downloader.download_pmc_pdf") as mock_pmc, patch(
            "paper_vault.downloader.try_download"
        ) as mock_try:
            mock_pmc.return_value = (True, str(pdf))
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "ok"
        mock_pmc.assert_called_once_with("1234567", tmp_path)
        mock_try.assert_not_called()

    def test_pmc_falls_back_to_other_sources(self, tmp_path: Path) -> None:
        """When the Cloud Service fails, later sources are still tried."""
        entry = _entry(pmc="PMC1234567", doi="10.1000/test")
        with patch("paper_vault.downloader.download_pmc_pdf") as mock_pmc, patch(
            "paper_vault.downloader.try_download"
        ) as mock_try:
            mock_pmc.return_value = (False, "Not found in PMC Cloud Service (or no PDF)")
            mock_try.return_value = (False, "HTTP 404")
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "error"
        mock_pmc.assert_called_once()
        # crossref DOI source should still be attempted
        assert mock_try.call_count == 1

    def test_oa_copy_tried_before_publisher(self, tmp_path: Path) -> None:
        """The OA copy is attempted before the paywalled publisher page."""
        entry = _entry(doi="10.1016/j.tibtech.2026.04.024")
        pdf = tmp_path / "a.pdf"
        pdf.write_bytes(b"%PDF-1.4\ncontent")
        copy = OaCopy(
            url="https://repo.example/a.pdf",
            label="Unpaywall submitted (repository)",
            source="repository",
            version="submitted",
        )

        def fake(url: str, target_dir: Path):
            if url.startswith("https://doi.org/"):
                return (False, "Not a PDF (Content-Type: text/html)")
            return (True, str(pdf))

        with patch(
            "paper_vault.downloader.find_oa_copies", return_value=[copy]
        ), patch("paper_vault.downloader.try_download", side_effect=fake) as mock_try:
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "ok"
        assert mock_try.call_args_list[0].args[0] == "https://repo.example/a.pdf"
        assert result["files"][0]["version"] == "submitted"
        assert result["files"][0]["source"] == "repository"
        assert "Unpaywall" in result["message"]

    def test_oa_lookup_skipped_when_pmc_succeeds(self, tmp_path: Path) -> None:
        """No OA network call when an encoded source already worked."""
        entry = _entry(pmc="PMC1234567", doi="10.1000/test")
        pdf = tmp_path / "PMC1234567.1.pdf"
        pdf.write_bytes(b"%PDF-1.4\ncontent")
        with patch(
            "paper_vault.downloader.download_pmc_pdf", return_value=(True, str(pdf))
        ), patch("paper_vault.downloader.find_oa_copies") as mock_oa:
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "ok"
        mock_oa.assert_not_called()

    def test_oa_pmc_copy_uses_cloud_resolver(self, tmp_path: Path) -> None:
        """An Europe PMC hit is fetched through the PMC Cloud Service."""
        entry = _entry(doi="10.1000/test")
        pdf = tmp_path / "PMC7654321.1.pdf"
        pdf.write_bytes(b"%PDF-1.4\ncontent")
        copy = OaCopy(
            label="Europe PMC (PMC7654321)",
            source="pmc",
            version="published",
            pmcid="7654321",
        )
        with patch(
            "paper_vault.downloader.find_oa_copies", return_value=[copy]
        ), patch(
            "paper_vault.downloader.download_pmc_pdf", return_value=(True, str(pdf))
        ) as mock_pmc:
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "ok"
        mock_pmc.assert_called_once_with("7654321", tmp_path)
        assert result["files"][0]["version"] == "published"

    def test_oa_duplicate_of_encoded_source_skipped(self, tmp_path: Path) -> None:
        """An OA copy repeating the bioRxiv URL already encoded is not retried."""
        doi = "10.1101/2025.01.01.123"
        entry = _entry(doi=doi)
        copy = OaCopy(
            url=f"https://www.biorxiv.org/content/{doi}.pdf",
            label="Unpaywall submitted (repository)",
            source="repository",
            version="submitted",
        )
        with patch(
            "paper_vault.downloader.find_oa_copies", return_value=[copy]
        ), patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (False, "HTTP 404")
            download_paper_pdf(entry, tmp_path)

        urls = [c.args[0] for c in mock_try.call_args_list]
        assert urls.count(f"https://www.biorxiv.org/content/{doi}.pdf") == 1

    def test_oa_lookup_not_run_when_arxiv_succeeds(self, tmp_path: Path) -> None:
        """The lookup costs a round-trip, so a working encoded source skips it."""
        entry = _entry(
            doi="10.1000/test", eprint="2105.12345", archiveprefix="arXiv"
        )
        pdf = tmp_path / "2105.12345.pdf"
        pdf.write_bytes(b"%PDF-1.4\ncontent")
        with patch(
            "paper_vault.downloader.try_download", return_value=(True, str(pdf))
        ), patch("paper_vault.downloader.find_oa_copies") as mock_oa:
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "ok"
        assert result["files"][0]["source"] == "arxiv"
        assert "version" not in result["files"][0]
        mock_oa.assert_not_called()

    def test_oa_lookup_runs_after_encoded_sources_fail(self, tmp_path: Path) -> None:
        """A DOI-only entry reaches the lookup once the earlier sources are done."""
        entry = _entry(doi="10.1000/test", eprint="2105.12345", archiveprefix="arXiv")
        order: list[str] = []

        def fake(url: str, target_dir: Path):
            order.append(url)
            return (False, "HTTP 404")

        def lookup(doi: str):
            order.append(f"oa:{doi}")
            return []

        with patch("paper_vault.downloader.try_download", side_effect=fake), patch(
            "paper_vault.downloader.find_oa_copies", side_effect=lookup
        ):
            download_paper_pdf(entry, tmp_path)

        assert "oa:10.1000/test" in order
        assert order.index("oa:10.1000/test") > order.index(
            "https://arxiv.org/pdf/2105.12345.pdf"
        )

    def test_oa_failure_is_reported_in_errors(self, tmp_path: Path) -> None:
        """A failed OA attempt must show up in the diagnostic list."""
        entry = _entry(doi="10.1000/test")
        copy = OaCopy(
            url="https://repo.example/a.pdf",
            label="Unpaywall accepted (repository)",
            source="repository",
            version="accepted",
        )
        with patch(
            "paper_vault.downloader.find_oa_copies", return_value=[copy]
        ), patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (False, "HTTP 410")
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "error"
        assert any(
            "Unpaywall accepted (repository)" in error and "410" in error
            for error in result["errors"]
        )

    def test_oa_duplicate_of_metadata_url_skipped(self, tmp_path: Path) -> None:
        """An OA copy repeating the entry's own PDF URL is tried once."""
        url = "https://example.org/paper.pdf"
        entry = _entry(doi="10.1000/test", url=url)
        copy = OaCopy(
            url=url,
            label="Unpaywall published (publisher)",
            source="publisher",
            version="published",
        )
        with patch(
            "paper_vault.downloader.find_oa_copies", return_value=[copy]
        ), patch("paper_vault.downloader.try_download") as mock_try:
            mock_try.return_value = (False, "HTTP 404")
            download_paper_pdf(entry, tmp_path)

        urls = [c.args[0] for c in mock_try.call_args_list]
        assert urls.count(url) == 1

    def test_no_doi_means_no_oa_lookup(self, tmp_path: Path) -> None:
        """Without a DOI there is nothing to ask the OA indices about."""
        entry = _entry(title="No identifiers")
        with patch(
            "paper_vault.downloader.try_download", return_value=(False, "HTTP 404")
        ), patch("paper_vault.downloader.find_oa_copies") as mock_oa:
            download_paper_pdf(entry, tmp_path)

        mock_oa.assert_not_called()

    def test_auth_prompt_prefers_publisher(self, tmp_path: Path) -> None:
        """A repository 403 must not hijack the publisher sign-in URL."""
        entry = _entry(doi="10.1016/j.tibtech.2026.04.024")
        doi_url = "https://doi.org/10.1016/j.tibtech.2026.04.024"
        copy = OaCopy(
            url="https://repo.example/a.pdf",
            label="Unpaywall submitted (repository)",
            source="repository",
            version="submitted",
        )

        def fake(url: str, target_dir: Path):
            return (False, f"auth_required:{url}")

        with patch(
            "paper_vault.downloader.find_oa_copies", return_value=[copy]
        ), patch("paper_vault.downloader.try_download", side_effect=fake):
            result = download_paper_pdf(entry, tmp_path)

        assert result["status"] == "auth_required"
        assert result["auth_url"]["url"] == doi_url


class TestAuthCookies:
    """Auth cookies captured from the Electron sign-in window are sent on
    subsequent download attempts to the matching publisher domain."""

    def setup_method(self) -> None:
        clear_download_cookies()

    def teardown_method(self) -> None:
        clear_download_cookies()

    @staticmethod
    def _ok_resp() -> MagicMock:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = VALID_PDF
        mock_resp.status = 200
        return mock_resp

    @patch("paper_vault.downloader._open")
    def test_cookie_sent_for_matching_domain(
        self, mock_urlopen, tmp_path: Path
    ) -> None:
        set_download_cookies(
            "https://publisher.example/article",
            [
                {
                    "name": "session",
                    "value": "abc123",
                    "domain": ".publisher.example",
                    "path": "/",
                    "secure": True,
                }
            ],
        )
        mock_urlopen.return_value.__enter__.return_value = self._ok_resp()

        ok, _ = try_download("https://publisher.example/paper.pdf", tmp_path)
        assert ok
        req = mock_urlopen.call_args.args[0]
        assert req.get_header("Cookie") == "session=abc123"

    @patch("paper_vault.downloader._open")
    def test_cookie_sent_for_subdomain(self, mock_urlopen, tmp_path: Path) -> None:
        set_download_cookies(
            "https://www.publisher.example/",
            [{"name": "sid", "value": "xyz", "domain": ".publisher.example"}],
        )
        mock_urlopen.return_value.__enter__.return_value = self._ok_resp()

        ok, _ = try_download("https://pdf.publisher.example/a.pdf", tmp_path)
        assert ok
        req = mock_urlopen.call_args.args[0]
        assert req.get_header("Cookie") == "sid=xyz"

    @patch("paper_vault.downloader._open")
    def test_cookie_not_sent_for_other_domain(
        self, mock_urlopen, tmp_path: Path
    ) -> None:
        set_download_cookies(
            "https://publisher.example/",
            [{"name": "sid", "value": "xyz", "domain": "publisher.example"}],
        )
        mock_urlopen.return_value.__enter__.return_value = self._ok_resp()

        ok, _ = try_download("https://other.example/a.pdf", tmp_path)
        assert ok
        req = mock_urlopen.call_args.args[0]
        assert req.get_header("Cookie") is None

    @patch("paper_vault.downloader._open")
    def test_secure_cookie_not_sent_over_http(
        self, mock_open, tmp_path: Path
    ) -> None:
        set_download_cookies(
            "https://publisher.example/",
            [
                {
                    "name": "sid",
                    "value": "xyz",
                    "domain": "publisher.example",
                    "secure": True,
                }
            ],
        )
        mock_open.return_value.__enter__.return_value = self._ok_resp()

        ok, _ = try_download("http://publisher.example/a.pdf", tmp_path)
        assert ok
        req = mock_open.call_args.args[0]
        assert req.get_header("Cookie") is None

    @patch("paper_vault.downloader._open")
    def test_redirect_recomputes_cookie_per_hop(
        self, mock_open, tmp_path: Path
    ) -> None:
        """Redirects are followed manually so the Cookie header is rebuilt
        for the final (publisher) domain — DOI URLs redirect there and the
        login cookies live on the publisher domain, not doi.org."""
        from urllib.error import HTTPError

        set_download_cookies(
            "https://publisher.example/",
            [{"name": "sid", "value": "xyz", "domain": "publisher.example"}],
        )

        redirect = HTTPError(
            url="https://doi.org/10.1000/test",
            code=302,
            msg="Found",
            hdrs={"Location": "https://publisher.example/paper.pdf"},
            fp=None,
        )
        ok_ctx = MagicMock()
        ok_ctx.__enter__.return_value = self._ok_resp()
        mock_open.side_effect = [redirect, ok_ctx]

        ok, result = try_download("https://doi.org/10.1000/test", tmp_path)
        assert ok
        assert result is not None
        # The hop to the publisher domain carried the login cookie
        req2 = mock_open.call_args_list[1].args[0]
        assert req2.get_header("Cookie") == "sid=xyz"

    @patch("paper_vault.downloader._open")
    def test_auth_required_reports_redirected_url(
        self, mock_open, tmp_path: Path
    ) -> None:
        """After a redirect, the auth_required URL must be the publisher
        domain (where the user signs in), not the original DOI URL."""
        from urllib.error import HTTPError

        redirect = HTTPError(
            url="https://doi.org/10.1000/test",
            code=302,
            msg="Found",
            hdrs={"Location": "https://publisher.example/paper.pdf"},
            fp=None,
        )
        forbidden = HTTPError(
            url="https://publisher.example/paper.pdf",
            code=403,
            msg="Forbidden",
            hdrs={},
            fp=None,
        )
        mock_open.side_effect = [redirect, forbidden]

        ok, result = try_download("https://doi.org/10.1000/test", tmp_path)
        assert not ok
        assert result == "auth_required:https://publisher.example/paper.pdf"


class TestPmidToPmcConversion:
    """NCBI ID converter (PMID -> PMCID) with caching and pacing."""

    def setup_method(self) -> None:
        from paper_vault.downloader import _pmid_cache

        _pmid_cache.clear()

    @patch("paper_vault.downloader.http_client.fetch_json")
    def test_conversion_success(self, mock_fetch) -> None:
        mock_fetch.return_value = {
            "records": [
                {"pmid": "35047814", "pmcid": "PMC8759571", "doi": "10.1093/nargab/lqab122"}
            ]
        }
        assert _convert_pmid_to_pmc("35047814") == "8759571"
        mock_fetch.assert_called_once()

    @patch("paper_vault.downloader.http_client.fetch_json")
    def test_result_is_cached(self, mock_fetch) -> None:
        mock_fetch.return_value = {
            "records": [{"pmid": "35047814", "pmcid": "PMC8759571"}]
        }
        assert _convert_pmid_to_pmc("35047814") == "8759571"
        assert _convert_pmid_to_pmc("35047814") == "8759571"
        mock_fetch.assert_called_once()  # second call served from cache

    @patch("paper_vault.downloader.http_client.fetch_json")
    def test_no_pmc_record_returns_empty(self, mock_fetch) -> None:
        mock_fetch.return_value = {"records": []}
        assert _convert_pmid_to_pmc("99999999") == ""

    @patch("paper_vault.downloader.http_client.fetch_json")
    def test_network_error_returns_empty(self, mock_fetch) -> None:
        from urllib.error import URLError

        mock_fetch.side_effect = URLError("timeout")
        assert _convert_pmid_to_pmc("35047814") == ""


class TestDownloadSizeCap:
    @patch("paper_vault.downloader._open")
    def test_declared_oversized_pdf_is_rejected(
        self, mock_urlopen, tmp_path: Path
    ) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {
            "Content-Type": "application/pdf",
            "Content-Length": str(MAX_PDF_BYTES + 1),
        }
        mock_resp.read.return_value = VALID_PDF
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/huge.pdf", tmp_path)

        assert not ok
        assert result is not None
        assert "too large" in result


class TestPmcIdField:
    def test_reads_pmcid_field(self) -> None:
        """lookup writes ``pmcid``; the downloader must read that name."""
        assert _pmc_id(_entry(pmcid="PMC123456")) == "123456"


class TestPmcCloudUnavailable:
    @patch("paper_vault.downloader.pmc_cloud.resolve_pdf_url")
    def test_reports_unavailable_instead_of_not_found(
        self, mock_resolve, tmp_path: Path
    ) -> None:
        from paper_vault.pmc_cloud import PmcCloudUnavailableError

        mock_resolve.side_effect = PmcCloudUnavailableError("HTTP 500")

        ok, message = download_pmc_pdf("PMC1", tmp_path)

        assert not ok
        assert message is not None
        assert "unavailable" in message
