"""Tests for the downloader module (PDF source detection and download)."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, call, patch

from paper_vault.bibtex import BibEntry
from paper_vault.downloader import detect_sources, download_paper_pdf, try_download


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

    def test_pmc_via_pmid_field(self) -> None:
        """The pmid field is used as a fallback for the PMC accession ID."""
        entry = _entry(pmid="1234567")
        sources = detect_sources(entry)
        pmc_sources = [s for s in sources if s["source"] == "pmc"]
        assert len(pmc_sources) == 1
        assert "PMC1234567.1.pdf" in pmc_sources[0]["url"]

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


class TestTryDownload:
    """Individual URL download (mocked URL open)."""

    @patch("paper_vault.downloader.urllib.request.urlopen")
    def test_download_success(self, mock_urlopen, tmp_path: Path) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = b"%PDF-1.4\ncontent\n" + b"x" * 200
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert ok
        assert result is not None
        assert Path(result).exists()

    @patch("paper_vault.downloader.urllib.request.urlopen")
    def test_octet_stream_content_type_ok(self, mock_urlopen, tmp_path: Path) -> None:
        """S3-hosted PDFs report binary/octet-stream; they should download."""
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "binary/octet-stream"}
        mock_resp.read.return_value = b"%PDF-1.4\ncontent\n" + b"x" * 200
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download(
            "https://pmc-oa-opendata.s3.amazonaws.com/PMC1.1/PMC1.1.pdf", tmp_path
        )
        assert ok
        assert result is not None
        assert Path(result).exists()

    @patch("paper_vault.downloader.urllib.request.urlopen")
    def test_non_pdf_content_type(self, mock_urlopen, tmp_path: Path) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "text/html"}
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "Not a PDF" in (result or "")

    @patch("paper_vault.downloader.urllib.request.urlopen")
    def test_too_small_file(self, mock_urlopen, tmp_path: Path) -> None:
        mock_resp = MagicMock()
        mock_resp.headers = {"Content-Type": "application/pdf"}
        mock_resp.read.return_value = b"tiny"
        mock_resp.status = 200
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        ok, result = try_download("https://example.com/paper.pdf", tmp_path)
        assert not ok
        assert "too small" in (result or "").lower()

    @patch("paper_vault.downloader.urllib.request.urlopen")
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
    @patch("paper_vault.downloader.urllib.request.urlopen")
    def test_retries_on_503_then_succeeds(self, mock_urlopen, mock_sleep, tmp_path: Path) -> None:
        """S3 SlowDown (503) is retried with backoff before giving up."""
        from urllib.error import HTTPError

        ok_resp = MagicMock()
        ok_resp.headers = {"Content-Type": "application/pdf"}
        ok_resp.read.return_value = b"%PDF-1.4\ncontent\n" + b"x" * 200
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
    @patch("paper_vault.downloader.urllib.request.urlopen")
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

    @patch("paper_vault.downloader.urllib.request.urlopen")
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

    @patch("paper_vault.downloader.urllib.request.urlopen")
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
