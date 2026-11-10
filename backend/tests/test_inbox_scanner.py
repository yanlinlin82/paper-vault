"""Tests for the inbox scanner's deduplication layers.

Covers:
- Layer 2: papers already in the library (matched by PMID or normalized DOI)
  are skipped instead of being inserted as new inbox entries.
- Layer 3: rules created/updated after a file's mtime do not apply to that
  file unless force_rescan is set (prevents historical floods).
"""

from __future__ import annotations

import gzip
import os
from datetime import datetime, timedelta
from pathlib import Path

from paper_vault.inbox_scanner import InboxScanner
from paper_vault.inbox_store import InboxStore

_ARTICLE = """<?xml version="1.0" encoding="UTF-8"?>
<PubmedArticleSet>
  <PubmedArticle>
    <MedlineCitation Status="MEDLINE" Owner="NLM">
      <PMID Version="1">{pmid}</PMID>
      <Article PubModel="Print">
        <Journal>
          <Title>Test Journal</Title>
          <JournalIssue>
            <PubDate><Year>{year}</Year><Month>Jan</Month><Day>1</Day></PubDate>
          </JournalIssue>
        </Journal>
        <ArticleTitle>Deep Learning for Genome Analysis</ArticleTitle>
        <ELocationID EIdType="doi" ValidYN="Y">{doi}</ELocationID>
        <Abstract><AbstractText>Deep learning methods.</AbstractText></Abstract>
        <AuthorList>
          <Author>
            <ForeName>John</ForeName>
            <LastName>Smith</LastName>
          </Author>
        </AuthorList>
        <Language>eng</Language>
      </Article>
    </MedlineCitation>
    <PubmedData>
      <ArticleIdList>
        <ArticleId IdType="pubmed">{pmid}</ArticleId>
        <ArticleId IdType="doi">{doi}</ArticleId>
      </ArticleIdList>
    </PubmedData>
  </PubmedArticle>
</PubmedArticleSet>
"""


def _article_body(pmid: str = "12345678", doi: str = "10.1000/test.123", year: str = "2024") -> str:
    return _ARTICLE.format(pmid=pmid, doi=doi, year=year)


def _write_source(tmp_path: Path, source: str, body: str, mtime: datetime) -> Path:
    """Write a gz PubMed XML file under updatefiles/ with a fixed mtime."""
    folder = tmp_path / "updatefiles"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{source}.xml.gz"
    with gzip.open(path, "wt", encoding="utf-8") as fh:
        fh.write(body)
    ts = mtime.timestamp()
    os.utime(path, (ts, ts))
    return path


def _rule(rule_id: int, rule_type: str = "keyword", value: str = "deep learning") -> dict:
    return {"id": rule_id, "type": rule_type, "value": value, "label_name": ""}


class TestLibraryDedup:
    """Layer 2: papers already in the library never become new inbox entries."""

    def _scan(self, tmp_path: Path, library_pmids=None, library_dois=None, source="pubmed26n0001"):
        store = InboxStore(tmp_path / "data")
        body = _article_body()
        _write_source(tmp_path, source, body, datetime.now())
        scanner = InboxScanner(
            store, library_pmids=library_pmids, library_dois=library_dois
        )
        result = scanner.scan_file(
            str(tmp_path), source, [_rule(1)], rule_hashes={1: "hash"}
        )
        return store, result

    def test_pmid_in_library_skipped(self, tmp_path: Path) -> None:
        store, result = self._scan(
            tmp_path, library_pmids={"12345678": "smith2024"}, library_dois={}
        )
        assert result["matched"] == 1
        assert result["skipped_in_library"] == 1
        assert store.list_entries(limit=10)[0] == []

    def test_doi_in_library_skipped(self, tmp_path: Path) -> None:
        # DOI stored with different case/trailing dot must still match
        store, result = self._scan(
            tmp_path, library_pmids={}, library_dois={"10.1000/test.123": "smith2024"}
        )
        assert result["skipped_in_library"] == 1
        assert store.list_entries(limit=10)[0] == []

    def test_not_in_library_inserted(self, tmp_path: Path) -> None:
        store, result = self._scan(tmp_path, library_pmids={}, library_dois={})
        assert result["matched"] == 1
        assert result["skipped_in_library"] == 0
        entries, total = store.list_entries(limit=10)
        assert total == 1
        assert entries[0]["pmid"] == "12345678"

    def test_existing_entry_still_updated_even_if_in_library(self, tmp_path: Path) -> None:
        """An entry that already exists (previously recommended) is updated in
        place rather than skipped, so state like is_read is preserved."""
        store = InboxStore(tmp_path / "data")
        store.upsert_entry(
            {
                "pmid": "12345678",
                "doi": "10.1000/test.123",
                "title": "Old Title",
                "source": "pubmed26n0000",
            }
        )
        store.mark_read(1)
        body = _article_body()
        _write_source(tmp_path, "pubmed26n0001", body, datetime.now())
        scanner = InboxScanner(store, library_pmids={"12345678": "smith2024"})
        result = scanner.scan_file(
            str(tmp_path), "pubmed26n0001", [_rule(1)], rule_hashes={1: "hash"}
        )
        assert result["matched"] == 1
        assert result["skipped_in_library"] == 0
        entries, total = store.list_entries(limit=10)
        assert total == 1
        assert entries[0]["title"] == "Deep Learning for Genome Analysis"
        assert entries[0]["is_read"] == 1  # read state preserved


class TestTrashExclusion:
    """Layer 3: papers that were ever trashed are never recommended again."""

    def _scan(self, tmp_path: Path, excluded_pmids=None, excluded_dois=None):
        store = InboxStore(tmp_path / "data")
        _write_source(tmp_path, "pubmed26n0001", _article_body(), datetime.now())
        scanner = InboxScanner(
            store, excluded_pmids=excluded_pmids, excluded_dois=excluded_dois
        )
        result = scanner.scan_file(
            str(tmp_path), "pubmed26n0001", [_rule(1)], rule_hashes={1: "hash"}
        )
        return store, result

    def test_excluded_pmid_skipped(self, tmp_path: Path) -> None:
        store, result = self._scan(tmp_path, excluded_pmids={"12345678"})
        assert result["matched"] == 1
        assert result["skipped_excluded"] == 1
        assert store.list_entries(limit=10)[0] == []

    def test_excluded_doi_skipped(self, tmp_path: Path) -> None:
        store, result = self._scan(tmp_path, excluded_dois={"10.1000/test.123"})
        assert result["skipped_excluded"] == 1
        assert store.list_entries(limit=10)[0] == []

    def test_not_excluded_inserted(self, tmp_path: Path) -> None:
        store, result = self._scan(tmp_path)
        assert result["skipped_excluded"] == 0
        assert store.list_entries(limit=10)[1] == 1

    def test_existing_entry_still_updated(self, tmp_path: Path) -> None:
        """An entry that already exists is updated in place even if the paper
        was later trashed (the blacklist only blocks new inserts)."""
        store = InboxStore(tmp_path / "data")
        store.upsert_entry({"pmid": "12345678", "title": "Old", "source": "pubmed26n0000"})
        _write_source(tmp_path, "pubmed26n0001", _article_body(), datetime.now())
        scanner = InboxScanner(store, excluded_pmids={"12345678"})
        result = scanner.scan_file(
            str(tmp_path), "pubmed26n0001", [_rule(1)], rule_hashes={1: "hash"}
        )
        assert result["skipped_excluded"] == 0
        entries, total = store.list_entries(limit=10)
        assert total == 1
        assert entries[0]["title"] == "Deep Learning for Genome Analysis"


class TestMaxAgeGate:
    """Layer 4: papers older than max_age_years are not recommended."""

    def _scan(self, tmp_path: Path, year: int, max_age_years: int):
        store = InboxStore(tmp_path / "data")
        _write_source(
            tmp_path, "pubmed26n0001", _article_body(year=str(year)), datetime.now()
        )
        scanner = InboxScanner(store, max_age_years=max_age_years)
        result = scanner.scan_file(
            str(tmp_path), "pubmed26n0001", [_rule(1)], rule_hashes={1: "hash"}
        )
        return store, result

    def test_old_paper_skipped(self, tmp_path: Path) -> None:
        now_year = datetime.now().year
        store, result = self._scan(tmp_path, now_year - 5, max_age_years=3)
        assert result["matched"] == 1
        assert result["skipped_old"] == 1
        assert store.list_entries(limit=10)[0] == []

    def test_recent_paper_inserted(self, tmp_path: Path) -> None:
        now_year = datetime.now().year
        store, result = self._scan(tmp_path, now_year - 1, max_age_years=3)
        assert result["skipped_old"] == 0
        assert store.list_entries(limit=10)[1] == 1

    def test_disabled_gate_accepts_old_paper(self, tmp_path: Path) -> None:
        now_year = datetime.now().year
        store, result = self._scan(tmp_path, now_year - 5, max_age_years=0)
        assert result["skipped_old"] == 0
        assert store.list_entries(limit=10)[1] == 1


class TestExcludedIdsStore:
    """InboxStore blacklist persistence for trashed papers."""

    def test_add_and_get(self, tmp_path: Path) -> None:
        store = InboxStore(tmp_path / "data")
        store.add_excluded_ids(pmid="111", doi="10.1/A.", key="smith2024")
        store.add_excluded_ids(pmid="222", doi="", key="doe2020")
        pmids, dois = store.get_excluded_ids()
        assert pmids == {"111", "222"}
        assert dois == {"10.1/a"}  # normalized: lowercase, trailing dot stripped

    def test_duplicate_add_is_idempotent(self, tmp_path: Path) -> None:
        store = InboxStore(tmp_path / "data")
        store.add_excluded_ids(pmid="111", doi="")
        store.add_excluded_ids(pmid="111", doi="")
        pmids, dois = store.get_excluded_ids()
        assert pmids == {"111"}

    def test_empty_ids_noop(self, tmp_path: Path) -> None:
        store = InboxStore(tmp_path / "data")
        store.add_excluded_ids(pmid="", doi="")
        pmids, dois = store.get_excluded_ids()
        assert pmids == set() and dois == set()


class TestRuleCutoff:
    """Layer 3: new/changed rules only apply to files downloaded after them."""

    def _scan(self, tmp_path: Path, mtime: datetime, cutoff: str | None, force_rescan: bool):
        store = InboxStore(tmp_path / "data")
        body = _article_body()
        _write_source(tmp_path, "pubmed26n0001", body, mtime)
        scanner = InboxScanner(store)
        return scanner.scan_file(
            str(tmp_path),
            "pubmed26n0001",
            [_rule(1)],
            force_rescan=force_rescan,
            rule_hashes={1: "hash"},
            rule_cutoffs={1: cutoff} if cutoff else None,
        )

    def test_old_file_excluded_for_new_rule(self, tmp_path: Path) -> None:
        # File downloaded long ago; rule created recently -> rule not applied
        old_mtime = datetime.now() - timedelta(days=365)
        cutoff = datetime.now().isoformat()
        result = self._scan(tmp_path, old_mtime, cutoff, force_rescan=False)
        assert result["skipped"] is True  # nothing pending for this file
        assert result["matched"] == 0

    def test_file_after_rule_still_matches(self, tmp_path: Path) -> None:
        cutoff = (datetime.now() - timedelta(days=2)).isoformat()
        result = self._scan(tmp_path, datetime.now(), cutoff, force_rescan=False)
        assert result["matched"] == 1

    def test_no_cutoff_applies_to_all_files(self, tmp_path: Path) -> None:
        result = self._scan(tmp_path, datetime.now(), None, force_rescan=False)
        assert result["matched"] == 1

    def test_force_rescan_overrides_cutoff(self, tmp_path: Path) -> None:
        old_mtime = datetime.now() - timedelta(days=365)
        cutoff = datetime.now().isoformat()
        result = self._scan(tmp_path, old_mtime, cutoff, force_rescan=True)
        assert result["matched"] == 1

    def test_rule_cutoff_helper(self) -> None:
        from paper_vault.inbox_scanner import _rule_active_for_file

        mtime = datetime(2024, 6, 1, 12, 0, 0)
        assert _rule_active_for_file("", mtime) is True
        assert _rule_active_for_file(None, mtime) is True
        assert _rule_active_for_file("2020-01-01T00:00:00", mtime) is True
        assert _rule_active_for_file("2024-06-10T00:00:00", mtime) is False
        # 1-day buffer: rule created on the same day as the file still applies
        assert _rule_active_for_file("2024-06-01T18:00:00", mtime) is True
        # UTC timestamp is converted to local time before comparison
        assert _rule_active_for_file("2024-06-10T00:00:00+00:00", mtime) is False
        # Malformed cutoff degrades to "active"
        assert _rule_active_for_file("not-a-date", mtime) is True


class TestCorruptSource:
    """A truncated .xml.gz is skipped so the rest of the scan can continue."""

    def _write_truncated_source(self, tmp_path: Path, source: str) -> None:
        """Write a gz whose XML is cut off before it closes (mid-stream).

        Mimics an interrupted download: the gzip stream is intact but the
        XML ends inside a tag, which makes libxml2 raise XMLSyntaxError.
        """
        folder = tmp_path / "updatefiles"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / f"{source}.xml.gz"
        body = _article_body()
        with gzip.open(path, "wt", encoding="utf-8") as fh:
            # Cut inside the final closing tag
            fh.write(body[: body.index("</PubmedArticleSet>") + 5])

    def test_scan_file_reports_corrupt(self, tmp_path: Path) -> None:
        store = InboxStore(tmp_path / "data")
        self._write_truncated_source(tmp_path, "pubmed26n0001")
        scanner = InboxScanner(store)
        logs: list[str] = []
        result = scanner.scan_file(
            str(tmp_path),
            "pubmed26n0001",
            [_rule(1)],
            log_callback=logs.append,
        )
        assert result["corrupt"] is True
        assert result["skipped"] is False
        assert result["matched"] == 0
        assert any("unreadable" in line for line in logs)
        # No scan record is written, so a later run retries once re-downloaded
        assert store.get_rule_file_scans("pubmed26n0001", [1]) == {}

    def test_scan_all_continues_past_corrupt_file(self, tmp_path: Path) -> None:
        store = InboxStore(tmp_path / "data")
        self._write_truncated_source(tmp_path, "pubmed26n0001")
        _write_source(tmp_path, "pubmed26n0002", _article_body(), datetime.now())
        scanner = InboxScanner(store)
        result = scanner.scan_all(str(tmp_path), [_rule(1)], rule_hashes={1: "hash"})
        assert result["corrupt_files"] == 1
        assert result["matched"] == 1
        assert store.list_entries(limit=10)[1] == 1


class TestMissingPubYear:
    """An article without a parseable date must not abort the whole scan."""

    def test_article_without_date_is_inserted_with_zero_year(self, tmp_path: Path) -> None:
        store = InboxStore(tmp_path / "data")
        body = _article_body().replace(
            "<PubDate><Year>2024</Year><Month>Jan</Month><Day>1</Day></PubDate>",
            "",
        )
        _write_source(tmp_path, "pubmed26n0001", body, datetime.now())
        scanner = InboxScanner(store, max_age_years=3)

        result = scanner.scan_file(
            str(tmp_path), "pubmed26n0001", [_rule(1)], rule_hashes={1: "hash"}
        )

        assert result["matched"] == 1
        entries, total = store.list_entries(limit=10)
        assert total == 1
        assert entries[0]["pub_year"] == 0
