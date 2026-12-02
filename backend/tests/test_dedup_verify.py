"""Tests for duplicate-group dismissal and identifier verification."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.dedup import (
    DuplicateMergeError,
    dismiss_group,
    find_duplicate_groups,
)
from paper_vault.dedup_verify import (
    Resolved,
    apply_correction,
    verify_group,
)
from paper_vault.repository import PaperRepository

# The real-world pair that motivated this feature: the shared PMID belongs to
# the Genome Research paper, not the (2017) mapping/phasing paper.
_SIMPSON_PMID = "22156294"
_SIMPSON_DOI = "10.1101/gr.126953.111"
_SIMPSON_TITLE = (
    "Efficient de novo assembly of large genomes using compressed data structures"
)
_CRETU_DOI = "10.1093/bioinformatics/btx123"
_CRETU_TITLE = (
    "Mapping and phasing of structural variation in patient genomes "
    "using nanopore sequencing"
)


class FakeResolver:
    """Return canned resolutions keyed by identifier; ``None`` when unknown."""

    def __init__(self, records: dict[str, Resolved | None]) -> None:
        self.records = records

    def resolve(self, identifier: str) -> Resolved | None:
        return self.records.get(identifier)


def _make_entry(key: str, title: str, **extra: str) -> BibEntry:
    fields = {"title": title, "author": "Smith", "year": "2024", **extra}
    raw = build_entry_text("article", key, fields)
    return BibEntry(entry_type="article", key=key, fields=fields, raw=raw)


def _make_repo(tmp_path: Path) -> PaperRepository:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    return repo


def _wrong_pmid_pair(repo: PaperRepository) -> None:
    repo.save_entry(
        _make_entry(
            "cretu_stancu_2017_mapping_phasing_structural",
            _CRETU_TITLE,
            pmid=_SIMPSON_PMID,
            doi=_CRETU_DOI,
        )
    )
    repo.save_entry(
        _make_entry(
            "simpson_2012_efficient_novo_assembly",
            _SIMPSON_TITLE,
            pmid=_SIMPSON_PMID,
            doi=_SIMPSON_DOI,
        )
    )


def _simpson_resolution() -> Resolved:
    return Resolved(
        title=_SIMPSON_TITLE,
        doi=_SIMPSON_DOI,
        pmid=_SIMPSON_PMID,
        pmcid="PMC3242470",
    )


# ── Dismissal ────────────────────────────────────────────────────


def test_dismiss_hides_group_and_restore_brings_it_back(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)
    assert len(find_duplicate_groups(repo)) == 1

    dismiss_group(repo, ["simpson_2012_efficient_novo_assembly"])

    assert find_duplicate_groups(repo) == []
    shown = find_duplicate_groups(repo, include_dismissed=True)
    assert len(shown) == 1
    assert shown[0]["dismissed"] is True

    assert repo.dismissed.undismiss([m["key"] for m in shown[0]["members"]])
    assert len(find_duplicate_groups(repo)) == 1


def test_dismiss_rejects_unrelated_keys(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Completely unique work", pmid="1"))
    repo.save_entry(_make_entry("b2024", "Another unique work", pmid="2"))

    with pytest.raises(DuplicateMergeError):
        dismiss_group(repo, ["a2024", "b2024"])


def test_a_later_member_reappears_after_dismissal(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "First paper title here", pmid="111"))
    repo.save_entry(_make_entry("b2024", "Second paper title here", pmid="111"))
    dismiss_group(repo, ["a2024", "b2024"])

    # A third paper joining the group changes the signature: still reviewed.
    repo.save_entry(_make_entry("c2024", "Third paper title here", pmid="111"))

    groups = find_duplicate_groups(repo)
    assert len(groups) == 1
    assert groups[0]["dismissed"] is False


# ── Verification ─────────────────────────────────────────────────


def test_verify_flags_wrong_pmid_belonging_to_other_member(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)

    resolver = FakeResolver(
        {
            _SIMPSON_PMID: _simpson_resolution(),
            _SIMPSON_DOI: _simpson_resolution(),
            _CRETU_DOI: Resolved(title=_CRETU_TITLE, doi=_CRETU_DOI),
        }
    )
    result = verify_group(
        repo,
        ["cretu_stancu_2017_mapping_phasing_structural",
         "simpson_2012_efficient_novo_assembly"],
        resolver=resolver,
    )

    by_key = {member["key"]: member for member in result["members"]}
    cretu = by_key["cretu_stancu_2017_mapping_phasing_structural"]
    simpson = by_key["simpson_2012_efficient_novo_assembly"]

    pmid_check = next(c for c in cretu["checks"] if c["field"] == "pmid")
    assert pmid_check["status"] == "mismatch"
    assert pmid_check["matches_member"] == "simpson_2012_efficient_novo_assembly"
    assert cretu["verdict"] == "suspect"

    assert simpson["verdict"] == "ok"

    assert result["likely_not_duplicates"] is True
    assert result["belongs_to"][0]["other"] == "simpson_2012_efficient_novo_assembly"

    clear = next(s for s in cretu["suggestions"] if s["field"] == "pmid")
    assert clear["action"] == "clear"


def test_verify_proposes_canonical_pmid_from_matching_doi(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", _CRETU_TITLE, doi=_CRETU_DOI))
    repo.save_entry(_make_entry("b2024", _SIMPSON_TITLE, doi=_SIMPSON_DOI))

    resolver = FakeResolver(
        {
            _CRETU_DOI: Resolved(
                title=_CRETU_TITLE, doi=_CRETU_DOI, pmid="27717383"
            ),
            _SIMPSON_DOI: _simpson_resolution(),
        }
    )
    result = verify_group(repo, ["a2024", "b2024"], resolver=resolver)

    by_key = {member["key"]: member for member in result["members"]}
    sets = [s for s in by_key["a2024"]["suggestions"] if s["field"] == "pmid"]
    assert sets and sets[0]["action"] == "set"
    assert sets[0]["value"] == "27717383"


def test_verify_all_unresolved_is_inconclusive(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)

    result = verify_group(
        repo,
        ["cretu_stancu_2017_mapping_phasing_structural",
         "simpson_2012_efficient_novo_assembly"],
        resolver=FakeResolver({}),
    )

    assert result["mismatch_count"] == 0
    assert result["unverified_count"] == 2
    assert result["likely_not_duplicates"] is False
    assert all(not member["suggestions"] for member in result["members"])


def test_apply_correction_clears_and_sets_without_renaming(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)

    apply_correction(
        repo, "cretu_stancu_2017_mapping_phasing_structural", "pmid", ""
    )
    record = repo.load("cretu_stancu_2017_mapping_phasing_structural")
    assert record is not None
    assert "pmid" not in record.fields
    assert repo.exists("cretu_stancu_2017_mapping_phasing_structural")

    apply_correction(
        repo, "cretu_stancu_2017_mapping_phasing_structural", "pmid", "27717383"
    )
    record = repo.load("cretu_stancu_2017_mapping_phasing_structural")
    assert record is not None
    assert record.fields["pmid"] == "27717383"


def test_apply_correction_rejects_non_identifier_field(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)

    with pytest.raises(DuplicateMergeError):
        apply_correction(
            repo, "cretu_stancu_2017_mapping_phasing_structural", "title", "x"
        )


# ── API ──────────────────────────────────────────────────────────


def test_api_dismiss_undismiss_and_dismissed_listing(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        keys = ["cretu_stancu_2017_mapping_phasing_structural",
                "simpson_2012_efficient_novo_assembly"]

        dismissed = client.post("/api/papers/duplicates/dismiss", json={"keys": keys})
        assert dismissed.status_code == 200

        listing = client.get("/api/papers/duplicates").json()
        assert listing["group_count"] == 0

        shown = client.get(
            "/api/papers/duplicates", params={"include_dismissed": "true"}
        ).json()
        assert shown["group_count"] == 1
        assert shown["dismissed_count"] == 1

        restored = client.post("/api/papers/duplicates/undismiss", json={"keys": keys})
        assert restored.status_code == 200
        assert restored.json()["undismissed"] is True

        assert client.get("/api/papers/duplicates").json()["group_count"] == 1


def test_api_verify_and_apply(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)
    resolver = FakeResolver(
        {
            _SIMPSON_PMID: _simpson_resolution(),
            _SIMPSON_DOI: _simpson_resolution(),
            _CRETU_DOI: Resolved(title=_CRETU_TITLE, doi=_CRETU_DOI),
        }
    )
    keys = ["cretu_stancu_2017_mapping_phasing_structural",
            "simpson_2012_efficient_novo_assembly"]

    with (
        patch("paper_vault.api.get_repo", return_value=repo),
        patch("paper_vault.dedup_verify.IdentifierResolver", return_value=resolver),
    ):
        client = TestClient(app)
        verified = client.post("/api/papers/duplicates/verify", json={"keys": keys})
        assert verified.status_code == 200
        assert verified.json()["likely_not_duplicates"] is True

        applied = client.post(
            "/api/papers/duplicates/verify/apply",
            json={
                "key": "cretu_stancu_2017_mapping_phasing_structural",
                "field": "pmid",
                "value": "",
            },
        )
        assert applied.status_code == 200
        assert applied.json()["value"] == ""


def test_api_apply_rejects_bad_payload(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _wrong_pmid_pair(repo)

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        resp = client.post("/api/papers/duplicates/verify/apply", json={})
        assert resp.status_code == 400
