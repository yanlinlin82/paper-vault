"""Tests for InboxStore SQLite connection handling."""

from __future__ import annotations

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
