"""Tests for library-wide duplicate detection and merging (`dedup.py`)."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.dedup import (
    DuplicateMergeError,
    build_merge_preview,
    find_duplicate_groups,
    identity_tokens,
    merge_papers,
    merge_suggested_groups,
    normalize_title,
)
from paper_vault.file_io import write_json
from paper_vault.repository import PaperRepository


def _make_entry(
    key: str,
    title: str,
    author: str = "Smith",
    year: str = "2024",
    **extra: str,
) -> BibEntry:
    fields = {"title": title, "author": author, "year": year, **extra}
    raw = build_entry_text("article", key, fields)
    return BibEntry(entry_type="article", key=key, fields=fields, raw=raw)


def _make_repo(tmp_path: Path) -> PaperRepository:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    return repo


# ── Normalisation ────────────────────────────────────────────────


def test_normalize_title_strips_case_markup_and_punctuation() -> None:
    assert normalize_title("Deep {Learning}: A Review.") == "deep learning a review"
    assert normalize_title("<i>RNA</i>-seq analysis") == "rna seq analysis"
    assert normalize_title(None) == ""


def test_identity_tokens_include_strong_and_weak_keys() -> None:
    row = {
        "pmid": " 123 ",
        "doi": "https://doi.org/10.1/ABC.",
        "title": "A Very Distinctive Title Indeed",
        "year": "2020",
    }
    tokens = identity_tokens(row)

    assert ("pmid", "123") in tokens
    assert ("doi", "10.1/abc") in tokens
    assert ("title", "a very distinctive title indeed|2020") in tokens


def test_short_title_is_not_a_weak_key() -> None:
    assert identity_tokens({"title": "Editorial", "year": "2020"}) == []


def test_title_without_year_is_not_a_weak_key() -> None:
    assert identity_tokens({"title": "A Very Distinctive Title Indeed"}) == []


def test_sentinel_pmids_are_not_identifiers() -> None:
    for bad in ["0", "0000", "1000000221", "abc", "-1", "12.3", ""]:
        assert ("pmid", bad) not in identity_tokens({"pmid": bad})

    # A leading label is tolerated, but the value itself must still be valid.
    assert identity_tokens({"pmid": "PMID: 123"}) == [("pmid", "123")]
    assert identity_tokens({"pmid": "PMID: 0"}) == []


# ── Detection ────────────────────────────────────────────────────


def test_groups_by_pmid_and_transitive_doi(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "First Paper Title", pmid="111"))
    repo.save_entry(
        _make_entry("b2024", "Second Paper Title", pmid="111", doi="10.1/x")
    )
    # Shares a DOI with b, but a different PMID: still the same work.
    repo.save_entry(_make_entry("c2024", "Third Paper Title", doi="10.1/x"))

    groups = find_duplicate_groups(repo)

    assert len(groups) == 1
    group = groups[0]
    assert group["confidence"] == "high"
    assert sorted(m["key"] for m in group["members"]) == ["a2024", "b2024", "c2024"]


def test_title_year_group_has_low_confidence(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("d2024", "A Comprehensive Study of Neural Networks"))
    repo.save_entry(_make_entry("e2024", "A Comprehensive Study of Neural Networks"))

    groups = find_duplicate_groups(repo)

    assert len(groups) == 1
    assert groups[0]["confidence"] == "low"
    assert {m["key"] for m in groups[0]["members"]} == {"d2024", "e2024"}


def test_short_titles_are_not_grouped(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("f2020", "Editorial"))
    repo.save_entry(_make_entry("g2020", "Editorial"))

    assert find_duplicate_groups(repo) == []


def test_sentinel_pmid_does_not_group_unrelated_papers(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Deep learning for protein structure", pmid="0"))
    repo.save_entry(_make_entry("b2024", "Soil carbon sequestration review", pmid="0"))

    assert find_duplicate_groups(repo) == []


def test_mismatched_titles_downgrade_a_shared_identifier(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(
        _make_entry("a2024", "Deep learning for protein structure prediction", pmid="123")
    )
    repo.save_entry(
        _make_entry("b2024", "A review of soil carbon sequestration methods", pmid="123")
    )

    groups = find_duplicate_groups(repo)

    assert len(groups) == 1
    assert groups[0]["confidence"] == "low"
    assert groups[0]["warnings"]
    assert "123" in groups[0]["warnings"][0]


def test_corroborating_titles_keep_high_confidence(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(
        _make_entry(
            "a2024",
            "Conserved pan cancer microenvironment subtypes predict response",
            pmid="34019806",
        )
    )
    repo.save_entry(
        _make_entry(
            "b2024",
            "Conserved pan-cancer microenvironment subtypes predict response to immunotherapy",
            pmid="34019806",
        )
    )

    groups = find_duplicate_groups(repo)

    assert len(groups) == 1
    assert groups[0]["confidence"] == "high"
    assert groups[0]["warnings"] == []


def test_no_duplicates_returns_empty(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("h2024", "Completely Unique Work", pmid="1"))
    repo.save_entry(_make_entry("i2024", "Another Unique Work", pmid="2"))

    assert find_duplicate_groups(repo) == []


def test_detection_uses_the_index_when_ready(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "First Paper Title", pmid="111"))
    repo.save_entry(_make_entry("b2024", "Second Paper Title", pmid="111"))
    repo.db_index.rebuild(repo)

    rows = {row["key"]: row for row in repo.db_index.dedup_rows()}
    assert rows["a2024"]["pmid"] == "111"

    groups = find_duplicate_groups(repo)
    assert len(groups) == 1
    assert {m["key"] for m in groups[0]["members"]} == {"a2024", "b2024"}


# ── Merge preview ────────────────────────────────────────────────


def test_preview_returns_sources_and_suggested_fields(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Deep Learning", pmid="111"))
    repo.save_entry(
        _make_entry("b2024", "Deep Learning for Science", pmid="111", journal="Nature")
    )
    repo.files.save_file("a2024", "a.pdf", b"%PDF-a")
    repo.save_ai_data(
        "a2024",
        {
            "chat": {"messages": [{"role": "user", "content": "hi"}], "strict": False},
            "annotations": {"a.pdf": {"formatVersion": 1, "annotations": []}},
        },
    )

    plan = build_merge_preview(repo, ["a2024", "b2024"])

    assert [source["key"] for source in plan["sources"]] == ["a2024", "b2024"]
    assert plan["sources"][0]["ai"]["chat"] == 1
    assert plan["sources"][0]["ai"]["annotations"] == 1
    assert [f["name"] for f in plan["sources"][0]["files"]] == ["a.pdf"]

    suggested = plan["suggested"]
    # Longest free-text value wins, so the full title is preferred.
    assert suggested["fields"]["title"] == "Deep Learning for Science"
    assert suggested["fields"]["journal"] == "Nature"
    assert suggested["key"]
    assert suggested["entry_type"] == "article"


# ── Merging ──────────────────────────────────────────────────────


def _two_duplicates(repo: PaperRepository) -> None:
    repo.save_entry(
        _make_entry("a2024", "Deep Learning", author="Smith, John", pmid="111")
    )
    repo.save_entry(
        _make_entry(
            "b2024",
            "Deep Learning for Science",
            author="Smith, John and Lee, Ann",
            pmid="111",
            journal="Nature",
        )
    )


def test_merge_creates_new_entry_and_trashes_sources(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)

    result = merge_papers(
        repo,
        ["a2024", "b2024"],
        "article",
        {"title": "Deep Learning for Science", "author": "Smith, John", "year": "2024"},
    )

    new_key = result["key"]
    assert new_key not in {"a2024", "b2024"}
    assert repo.exists(new_key)
    assert not repo.exists("a2024")
    assert not repo.exists("b2024")
    assert {item["key"] for item in result["trashed"]} == {"a2024", "b2024"}
    assert sorted(t["trash_key"] for t in result["trashed"]) == ["a2024", "b2024"]

    rec = repo.load(new_key)
    assert rec is not None
    assert rec.fields["title"] == "Deep Learning for Science"
    assert rec.fields["author"] == "Smith, John"
    assert rec.fields["year"] == "2024"
    # Only the chosen fields are written: no stale journal from b.
    assert "journal" not in rec.fields


def test_merge_desired_key_is_finalised_and_unique(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)

    result = merge_papers(
        repo,
        ["a2024", "b2024"],
        "article",
        {"title": "Deep Learning", "author": "Smith", "year": "2024"},
        desired_key="Smith 2024 Deep Learned!",
    )

    assert result["key"].startswith("smith_2024")


def test_merge_copies_files_and_dedupes_by_content(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.files.save_file("a2024", "paper.pdf", b"%PDF-same", display_name="Paper")
    repo.files.save_file("b2024", "paper.pdf", b"%PDF-same")
    repo.files.save_file("b2024", "supp.pdf", b"%PDF-supp")

    result = merge_papers(
        repo, ["a2024", "b2024"], "article", {"title": "T", "author": "S", "year": "2024"}
    )

    assert result["files"] == {"copied": 2, "skipped": 1}
    files = repo.list_files(result["key"])
    assert [f["name"] for f in files] == ["paper.pdf", "supp.pdf"]
    assert files[0]["display_name"] == "Paper"


def test_merge_copies_only_selected_files(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.files.save_file("a2024", "a.pdf", b"%PDF-a")
    repo.files.save_file("b2024", "b.pdf", b"%PDF-b")

    result = merge_papers(
        repo,
        ["a2024", "b2024"],
        "article",
        {"title": "T", "author": "S", "year": "2024"},
        files=[{"key": "b2024", "name": "b.pdf"}],
    )

    assert result["files"] == {"copied": 1, "skipped": 0}
    assert [f["name"] for f in repo.list_files(result["key"])] == ["b.pdf"]


def test_merge_invalid_file_leaves_no_new_paper(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    before = set(repo.list_keys())

    with pytest.raises(DuplicateMergeError):
        merge_papers(
            repo,
            ["a2024", "b2024"],
            "article",
            {"title": "T"},
            files=[{"key": "a2024", "name": "missing.pdf"}],
        )

    assert set(repo.list_keys()) == before


def test_merge_copies_ai_data_and_annotations(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.files.save_file("a2024", "paper.pdf", b"%PDF-same")
    repo.files.save_file("b2024", "paper.pdf", b"%PDF-same")
    repo.files.save_file("b2024", "supp.pdf", b"%PDF-supp")

    repo.save_ai_data(
        "a2024",
        {
            "translate": {"result": {"title": "标题", "abstract": "摘要"}},
            "chat": {"messages": [{"role": "user", "content": "hi"}], "strict": False},
            "annotations": {
                "paper.pdf": {
                    "formatVersion": 1,
                    "annotations": [{"id": "a1", "page": 1}],
                }
            },
            "pdfNotes": [{"id": "n1", "pageNumber": 1, "selectedText": "x"}],
        },
    )
    repo.save_ai_data(
        "b2024",
        {
            "chat": {"messages": [{"role": "assistant", "content": "hello"}], "strict": True},
            "annotations": {
                "paper.pdf": {
                    "formatVersion": 1,
                    "annotations": [{"id": "b1", "page": 2}],
                },
                "supp.pdf": {
                    "formatVersion": 1,
                    "annotations": [{"id": "c1", "page": 1}],
                },
            },
        },
    )

    result = merge_papers(
        repo, ["a2024", "b2024"], "article", {"title": "T", "author": "S", "year": "2024"}
    )
    ai = repo.load_ai_data(result["key"])

    assert ai["translate"]["result"]["title"] == "标题"
    assert len(ai["chat"]["messages"]) == 2
    assert ai["chat"]["strict"] is True
    assert set(ai["annotations"]) == {"paper.pdf", "supp.pdf"}
    # Annotations for the deduplicated file land on the surviving copy.
    paper_ids = {ann["id"] for ann in ai["annotations"]["paper.pdf"]["annotations"]}
    assert paper_ids == {"a1", "b1"}
    assert [note["id"] for note in ai["pdfNotes"]] == ["n1"]
    assert result["ai"] == {
        "translate": True,
        "summary": False,
        "interpret": False,
        "chat": 2,
        "annotations": 2,
        "pdf_notes": 1,
    }


def test_merge_can_skip_ai_categories(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.save_ai_data(
        "a2024",
        {
            "chat": {"messages": [{"role": "user", "content": "hi"}], "strict": False},
            "translate": {"result": {"title": "x", "abstract": "y"}},
        },
    )

    merge_papers(
        repo,
        ["a2024", "b2024"],
        "article",
        {"title": "T", "author": "S", "year": "2024"},
        ai_options={"chat": False, "translate": False},
    )

    new_keys = set(repo.list_keys()) - {"a2024", "b2024"}
    ai = repo.load_ai_data(next(iter(new_keys)))
    assert "chat" not in ai
    assert "translate" not in ai


def test_merge_copies_labels_notes_star_and_added_at(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.create_label("nlp")
    repo.add_paper_label("b2024", "nlp")
    repo.set_star("b2024", "red")
    repo.save_notes("a2024", "alpha notes")
    repo.save_notes("b2024", "beta notes")
    repo.update_meta("a2024", {"added_at": "2020-01-01T00:00:00+00:00"})
    repo.update_meta("b2024", {"added_at": "2021-01-01T00:00:00+00:00"})

    result = merge_papers(
        repo, ["a2024", "b2024"], "article", {"title": "T", "author": "S", "year": "2024"}
    )

    new_key = result["key"]
    assert result["labels"] == ["nlp"]
    assert repo.get_paper_labels(new_key) == ["nlp"]
    assert repo.load(new_key).star == "red"

    notes = repo.notes_file(new_key).read_text(encoding="utf-8")
    assert "alpha notes" in notes and "beta notes" in notes

    meta = repo._load_meta(new_key)
    assert meta["added_at"] == "2020-01-01T00:00:00+00:00"


def test_merge_preserves_labels_from_every_source(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    for key in ["a2024", "b2024", "c2024"]:
        repo.save_entry(_make_entry(key, "Deep Learning for Science", pmid="111"))
    for name in ["alpha", "beta", "gamma", "delta"]:
        repo.create_label(name)
    repo.add_paper_label("a2024", "alpha")
    repo.add_paper_label("a2024", "beta")
    repo.add_paper_label("b2024", "beta")
    repo.add_paper_label("b2024", "gamma")
    repo.add_paper_label("c2024", "delta")

    result = merge_papers(
        repo,
        ["a2024", "b2024", "c2024"],
        "article",
        {"title": "Deep Learning for Science", "author": "Smith", "year": "2024"},
    )

    # The union of every source's labels, in source order, without duplicates.
    assert result["labels"] == ["alpha", "beta", "gamma", "delta"]
    assert repo.get_paper_labels(result["key"]) == [
        "alpha",
        "beta",
        "gamma",
        "delta",
    ]


def test_merge_records_a_label_missing_from_the_library(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.create_label("orphan")
    repo.add_paper_label("a2024", "orphan")

    # Simulate an inconsistent store: the paper keeps the association while
    # the label itself is gone from the library-wide list.
    data = repo.labels.load_labels_data()
    data["labels"] = [name for name in data["labels"] if name != "orphan"]
    assert write_json(repo.root / "labels.json", data)

    result = merge_papers(
        repo,
        ["a2024", "b2024"],
        "article",
        {"title": "T", "author": "S", "year": "2024"},
    )

    assert any("orphan" in error for error in result["errors"])
    assert "orphan" not in result["labels"]


def test_merge_updates_the_search_index(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.db_index.rebuild(repo)

    result = merge_papers(
        repo, ["a2024", "b2024"], "article", {"title": "T", "author": "S", "year": "2024"}
    )

    indexed = {row["key"] for row in repo.db_index.dedup_rows()}
    assert result["key"] in indexed
    assert "a2024" not in indexed
    assert "b2024" not in indexed


def test_merge_rejects_non_duplicates(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Completely Unique Work", pmid="1"))
    repo.save_entry(_make_entry("b2024", "Another Unique Work", pmid="2"))

    with pytest.raises(DuplicateMergeError):
        merge_papers(repo, ["a2024", "b2024"], "article", {"title": "T"})

    assert repo.exists("a2024")
    assert repo.exists("b2024")


def test_merge_rejects_missing_paper(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Deep Learning for Science", pmid="111"))

    with pytest.raises(DuplicateMergeError):
        merge_papers(repo, ["a2024", "missing"], "article", {"title": "T"})


def test_merge_rejects_a_single_key(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Deep Learning for Science", pmid="111"))

    with pytest.raises(DuplicateMergeError):
        merge_papers(repo, ["a2024"], "article", {"title": "T"})


# ── Batch merge ──────────────────────────────────────────────────


def test_merge_suggested_groups_merges_eligible_groups(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.save_entry(
        _make_entry("c2024", "Another Duplicate Work on Neural Networks", pmid="222")
    )
    repo.save_entry(
        _make_entry("d2024", "Another Duplicate Work on Neural Networks", pmid="222")
    )
    repo.files.save_file("a2024", "paper.pdf", b"%PDF-a")

    results = merge_suggested_groups(
        repo, [["a2024", "b2024"], ["c2024", "d2024"]]
    )

    assert len(results) == 2
    assert all("error" not in result for result in results)
    assert len({result["key"] for result in results}) == 2
    assert not repo.exists("a2024") and not repo.exists("b2024")
    assert not repo.exists("c2024") and not repo.exists("d2024")

    merged_a = next(result for result in results if "a2024" in result["keys"])
    rec = repo.load(merged_a["key"])
    assert rec is not None
    # The suggested (longest) title is used, and all files are copied.
    assert rec.fields["title"] == "Deep Learning for Science"
    assert [f["name"] for f in repo.list_files(merged_a["key"])] == ["paper.pdf"]


def test_merge_suggested_groups_merges_low_confidence_groups(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("d2024", "A Comprehensive Study of Neural Networks"))
    repo.save_entry(_make_entry("e2024", "A Comprehensive Study of Neural Networks"))

    results = merge_suggested_groups(repo, [["d2024", "e2024"]])

    # A title+year group without identifier warnings is accepted for the batch.
    assert "error" not in results[0]
    assert results[0]["key"]
    assert not repo.exists("d2024")
    assert not repo.exists("e2024")


def test_merge_suggested_groups_skips_warned_groups(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(
        _make_entry("a2024", "Deep learning for protein structure prediction", pmid="123")
    )
    repo.save_entry(
        _make_entry("b2024", "A review of soil carbon sequestration methods", pmid="123")
    )

    results = merge_suggested_groups(repo, [["a2024", "b2024"]])

    assert results[0]["error"]
    assert "review" in results[0]["error"].lower()
    assert repo.exists("a2024")
    assert repo.exists("b2024")


def test_merge_suggested_groups_keeps_going_after_a_failure(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)
    repo.save_entry(
        _make_entry("w2024", "Deep learning for protein structure prediction", pmid="777")
    )
    repo.save_entry(
        _make_entry("x2024", "A review of soil carbon sequestration methods", pmid="777")
    )

    results = merge_suggested_groups(repo, [["w2024", "x2024"], ["a2024", "b2024"]])

    assert results[0]["error"]
    assert "error" not in results[1]
    assert not repo.exists("a2024")
    assert not repo.exists("b2024")


# ── REST routing ─────────────────────────────────────────────────


def test_api_lists_duplicates_without_shadowing(tmp_path: Path) -> None:
    """`/api/papers/duplicates` must not be captured by `/api/papers/{key}`."""
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "First Paper Title", pmid="111"))
    repo.save_entry(_make_entry("b2024", "Second Paper Title", pmid="111"))

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        resp = client.get("/api/papers/duplicates")

    assert resp.status_code == 200
    body = resp.json()
    assert body["group_count"] == 1
    assert body["groups"][0]["warnings"] == []
    assert {m["key"] for m in body["groups"][0]["members"]} == {"a2024", "b2024"}


def test_api_plan_and_merge(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        plan = client.post(
            "/api/papers/duplicates/plan", json={"keys": ["a2024", "b2024"]}
        )
        assert plan.status_code == 200
        assert len(plan.json()["sources"]) == 2

        resp = client.post(
            "/api/papers/duplicates/merge",
            json={
                "keys": ["a2024", "b2024"],
                "entry_type": "article",
                "fields": {"title": "Merged", "author": "Smith", "year": "2024"},
            },
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["paper"]["key"] == body["key"]
    assert body["paper"]["title"] == "Merged"
    assert not repo.exists("a2024")
    assert not repo.exists("b2024")


def test_api_merge_rejects_non_duplicates(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    repo.save_entry(_make_entry("a2024", "Completely Unique Work", pmid="1"))
    repo.save_entry(_make_entry("b2024", "Another Unique Work", pmid="2"))

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        resp = client.post(
            "/api/papers/duplicates/merge",
            json={
                "keys": ["a2024", "b2024"],
                "fields": {"title": "Merged"},
            },
        )

    assert resp.status_code == 400
    assert "error" in resp.json()


def test_api_merge_batch(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _two_duplicates(repo)

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        resp = client.post(
            "/api/papers/duplicates/merge-batch",
            json={"groups": [["a2024", "b2024"]]},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["merged"] == 1
    assert body["failed"] == 0
    assert body["results"][0]["key"]
    assert not repo.exists("a2024")
    assert not repo.exists("b2024")


def test_api_merge_batch_rejects_bad_payload(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        resp = client.post("/api/papers/duplicates/merge-batch", json={"groups": []})

    assert resp.status_code == 400
    assert "error" in resp.json()
