"""Tests for InboxStore SQLite connection handling."""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from pathlib import Path

from paper_vault.inbox_store import InboxStore


def test_connection_sets_busy_timeout(tmp_path: Path) -> None:
    """Every connection must wait for locks instead of failing fast.

    A 30 s busy timeout matches the rest of the application
    (``repository._remap_inbox_library_key``); SQLite's default is only
    5 s, which is too short under concurrent API writes.
    """
    store = InboxStore(tmp_path / "data")
    conn = store._conn()
    try:
        assert conn.execute("PRAGMA busy_timeout").fetchone()[0] == 30000
    finally:
        conn.close()


def test_concurrent_writes_from_two_threads(tmp_path: Path) -> None:
    """Two threads writing through their own connections both succeed."""
    store = InboxStore(tmp_path / "data")
    store.warmup()
    errors: list[BaseException] = []

    def worker(index: int) -> None:
        try:
            store.add_excluded_ids(str(index), "", key=f"k{index}")
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    pmids, _dois = store.get_excluded_ids()
    assert errors == []
    assert pmids == {str(i) for i in range(8)}


def _blocking_writer(db_path: str, started: threading.Event, release: threading.Event) -> None:
    conn = sqlite3.connect(db_path)
    conn.execute("BEGIN IMMEDIATE")
    started.set()
    release.wait(timeout=5)
    conn.commit()
    conn.close()


def test_write_waits_for_concurrent_transaction(tmp_path: Path) -> None:
    """A write waits out another connection's immediate transaction."""
    store = InboxStore(tmp_path / "data")
    store.warmup()

    started = threading.Event()
    release = threading.Event()
    blocker = threading.Thread(
        target=_blocking_writer,
        args=(str(tmp_path / "data" / "inbox.db"), started, release),
    )
    blocker.start()
    started.wait(timeout=5)

    timer = threading.Timer(0.2, release.set)
    timer.start()
    try:
        store.add_excluded_ids("", "10.1/x")
    finally:
        release.set()
        timer.cancel()
        blocker.join()

    _pmids, dois = store.get_excluded_ids()
    assert "10.1/x" in dois


def test_empty_store_counts_are_zero(tmp_path: Path) -> None:
    """An empty table must report 0, not NULL, from the aggregate query."""
    store = InboxStore(tmp_path / "data")

    assert store.get_counts() == {
        "total": 0,
        "unread": 0,
        "inbox_total": 0,
        "archived_total": 0,
    }
    assert store.get_read_counts() == {
        "all_total": 0,
        "unread_total": 0,
        "read_total": 0,
    }


def test_pmid_less_entries_dedupe_on_doi(tmp_path: Path) -> None:
    """A PMID-less record must not be inserted again on every rescan."""
    store = InboxStore(tmp_path / "data")
    entry = {
        "pmid": "",
        "doi": "10.1000/ABC.",
        "title": "Paper",
        "source": "pubmed26n0001",
    }

    store.upsert_entry(entry)
    store.upsert_entry({**entry, "source": "pubmed26n0002"})

    _entries, total = store.list_entries(limit=10)
    assert total == 1


def test_delete_entries_by_pmids_keeps_library_entries(tmp_path: Path) -> None:
    """PubMed DeleteCitation removes inbox rows, but not library-linked ones."""
    store = InboxStore(tmp_path / "data")
    store.upsert_entry({"pmid": "111", "title": "Remove me"})
    kept = store.upsert_entry({"pmid": "222", "title": "Keep me"})
    store.mark_added_to_library(kept, "keeper_2024_paper")

    removed = store.delete_entries_by_pmids({"111", "222"})

    assert removed == 1
    entries, total = store.list_entries(limit=10)
    assert total == 1
    assert entries[0]["pmid"] == "222"


def test_rule_label_search_is_shared_by_listing_and_counts(tmp_path: Path) -> None:
    """The list/count search predicates must agree, including rule labels."""
    store = InboxStore(tmp_path / "data")
    rule_id = store.create_rule("keyword", "crispr", label_name="gene editing")
    matched = store.upsert_entry(
        {
            "pmid": "111",
            "title": "A paper",
            "matched_rule_ids": f"[{rule_id}]",
        }
    )
    store.upsert_entry({"pmid": "222", "title": "Unrelated"})

    rows, total = store.list_entries(query="gene editing", limit=10)
    counts = store.get_read_counts(query="gene editing")

    assert total == 1
    assert [row["id"] for row in rows] == [matched]
    assert counts["all_total"] == 1
    assert counts["unread_total"] == 1


def test_migration_skips_malformed_legacy_rows(
    tmp_path: Path, caplog
) -> None:
    """One bad legacy row must not wedge every inbox request."""
    data = tmp_path / "data"
    data.mkdir()
    (data / "rules.json").write_text(
        json.dumps(
            {
                "rules": [
                    {"id": 1, "type": "keyword", "value": "crispr"},
                    {"type": "keyword", "value": "no id"},
                ]
            }
        ),
        encoding="utf-8",
    )
    (data / "entries.json").write_text(
        json.dumps(
            {
                "entries": [
                    {"id": 10, "pmid": "111", "title": "Good"},
                    {"title": "Missing id"},
                ]
            }
        ),
        encoding="utf-8",
    )

    store = InboxStore(data)
    with caplog.at_level(logging.WARNING):
        entries, total = store.list_entries(limit=10)
        rules = store.list_rules()

    assert total == 1
    assert entries[0]["pmid"] == "111"
    assert len(rules) == 1
    assert "skipping malformed" in caplog.text


def test_rule_lifecycle(tmp_path: Path) -> None:
    store = InboxStore(tmp_path / "data")
    rule_id = store.create_rule("keyword", "crispr", label_name="gene", memo="m")

    assert store.update_rule(rule_id, value="base editing", label_name="editing")
    rules = store.list_rules()
    assert rules[0]["value"] == "base editing"
    assert rules[0]["label_name"] == "editing"

    assert store.delete_rule(rule_id)
    assert store.list_rules() == []


def test_entry_state_transitions(tmp_path: Path) -> None:
    store = InboxStore(tmp_path / "data")
    entry_id = store.upsert_entry({"pmid": "1", "title": "T"})

    assert store.mark_read(entry_id)
    entry = store.get_entry(entry_id)
    assert entry is not None and entry["is_read"] == 1 and entry["read_at"]

    assert store.archive_entry(entry_id)
    assert store.get_entry(entry_id)["archived_at"] is not None
    assert store.unarchive_entry(entry_id)
    assert store.get_entry(entry_id)["archived_at"] is None

    assert store.restore_entry(entry_id)
    entry = store.get_entry(entry_id)
    assert entry["is_read"] == 0 and entry["read_at"] is None

    assert store.update_translation(entry_id, translated_title="标题")
    assert store.get_entry(entry_id)["translated_title"] == "标题"


def test_excluded_ids_roundtrip(tmp_path: Path) -> None:
    store = InboxStore(tmp_path / "data")
    store.add_excluded_ids("111", "10.1000/ABC.")

    pmids, dois = store.get_excluded_ids()

    assert pmids == {"111"}
    assert dois == {"10.1000/abc"}


def test_scan_records_and_rule_file_scans(tmp_path: Path) -> None:
    store = InboxStore(tmp_path / "data")
    store.upsert_scan_record("pubmed26n0001", 10, 2, True, rule_hash="h")
    store.upsert_scan_record("pubmed26n0001", 20, 3, False, rule_hash="h")

    records = store.list_scan_records()
    assert len(records) == 1
    assert records[0]["num_articles"] == 20
    assert records[0]["success"] == 0

    store.record_rule_file_scans("pubmed26n0001", [(1, "h1"), (2, "h2")])
    assert store.get_rule_file_scans("pubmed26n0001", [1, 2, 3]) == {
        1: "h1",
        2: "h2",
    }


def test_text_search_matches_title_and_abstract(tmp_path: Path) -> None:
    """Plain text search spans title and abstract in both list and counts."""
    store = InboxStore(tmp_path / "data")
    store.upsert_entry({"pmid": "1", "title": "Deep learning"})
    store.upsert_entry({"pmid": "2", "title": "Other", "abstract": "deep learning"})
    store.upsert_entry({"pmid": "3", "title": "Nope"})

    _rows, total = store.list_entries(query="deep learning", limit=10)

    assert total == 2
    assert store.get_read_counts(query="deep learning")["all_total"] == 2


def test_get_rule_returns_one_rule_or_none(tmp_path: Path) -> None:
    """The update endpoint needs the current rule to tell a stale label from a
    changed one, so the store exposes a single-rule read."""
    store = InboxStore(tmp_path / "data")
    rule_id = store.create_rule("keyword", "crispr", label_name="topic/x", memo="m")

    rule = store.get_rule(rule_id)
    assert rule is not None
    assert (rule["type"], rule["value"], rule["label_name"], rule["memo"]) == (
        "keyword",
        "crispr",
        "topic/x",
        "m",
    )
    assert store.get_rule(rule_id + 999) is None


def test_entry_search_treats_wildcards_literally(tmp_path: Path) -> None:
    """``_`` in a search term is literal, not a LIKE wildcard.

    The free-text columns are matched with an escaped LIKE; without escaping,
    searching for ``a_b`` also returns an entry titled ``aXb``.
    """
    store = InboxStore(tmp_path / "data")
    store.warmup()
    store.upsert_entry({"pmid": "1", "title": "a_b study"})
    store.upsert_entry({"pmid": "2", "title": "aXb study"})

    rows, total = store.list_entries(query="a_b")

    assert total == 1
    assert [row["pmid"] for row in rows] == ["1"]
