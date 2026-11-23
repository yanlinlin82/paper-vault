"""Process-wide provider registry for the repository and the inbox store.

The REST layer never constructs these objects itself: it asks this registry,
which builds each one lazily on first use and caches it for the process
lifetime.

Why a registry instead of module-level globals in ``api.py``:

- the construction sites live in one place, so tests can reset or replace them
  without reaching into private names;
- the factories are callables supplied by ``api.py``, so monkeypatching
  ``paper_vault.api.PaperRepository`` or ``DATA_DIR`` still takes effect on the
  next lookup.

``configure()`` must run before the first lookup; ``reset()`` drops the cached
instances so the next lookup rebuilds them from the current factories.
"""

from __future__ import annotations

import logging
import sys
import threading
import time
from collections.abc import Callable

from paper_vault.inbox_store import InboxStore
from paper_vault.repository import PaperRepository

_repo: PaperRepository | None = None
_inbox_store: InboxStore | None = None
# True once the initial filesystem scan and index check have run.
_init_done = False
_reindex_thread: threading.Thread | None = None

_repo_lock = threading.Lock()
_init_lock = threading.Lock()

_repo_factory: Callable[[], PaperRepository] | None = None
_inbox_factory: Callable[[], InboxStore] | None = None


def configure(
    *,
    repo_factory: Callable[[], PaperRepository],
    inbox_factory: Callable[[], InboxStore],
) -> None:
    """Wire the factories. Called once, by ``paper_vault.api`` at import time."""
    global _repo_factory, _inbox_factory
    _repo_factory = repo_factory
    _inbox_factory = inbox_factory


def reset() -> None:
    """Forget the cached instances and the one-time init flag.

    Tests call this so the next lookup rebuilds from the current factories.
    A running rebuild thread is left alone; it only touches the instance it
    was started for.
    """
    global _repo, _inbox_store, _init_done, _reindex_thread
    with _repo_lock:
        _repo = None
        _inbox_store = None
        _init_done = False
        _reindex_thread = None


def set_repo(repo: PaperRepository) -> None:
    """Install *repo* and mark initialisation done, skipping the first scan."""
    global _repo, _init_done
    with _repo_lock:
        _repo = repo
        _init_done = True


def set_inbox_store(store: InboxStore) -> None:
    """Install *store* in place of the lazily built one."""
    global _inbox_store
    with _repo_lock:
        _inbox_store = store


def get_inbox_store() -> InboxStore:
    """Return the inbox store, building it on first use."""
    global _inbox_store
    with _repo_lock:
        if _inbox_store is None:
            _inbox_store = _build_inbox()
        return _inbox_store


def get_repo() -> PaperRepository:
    """Return the repository, initialising it once on first use.

    Creating the instance only takes the instance lock; the filesystem scan and
    index check run under a separate one-time guard so a first request cannot
    hold the instance lock while walking tens of thousands of directories.
    """
    global _repo, _init_done
    with _repo_lock:
        if _repo is None:
            _repo = _build_repo()
        repo = _repo

    if _init_done:
        return repo

    with _init_lock:
        if not _init_done:
            repo.init_layout()
            db = repo.db_index
            needs_rebuild = db.ensure_index(repo)
            _init_done = True
            if needs_rebuild:
                trigger_rebuild_async(repo, db)
    return repo


def trigger_rebuild_async(repo: PaperRepository, db) -> None:
    """Start the index rebuild in a background thread, at most one at a time."""
    global _reindex_thread
    if _reindex_thread and _reindex_thread.is_alive():
        return

    # Reset stale progress (e.g. "ready" from a previous run) immediately so
    # the frontend poll never sees a completed status after initiating a new
    # rebuild.
    db.progress.reset()

    def _rebuild_worker():
        try:
            print("  [index] Starting rebuild...", file=sys.stderr)
            t0 = time.time()
            db.rebuild(repo)
            elapsed = time.time() - t0
            print(f"  [index] Rebuild complete in {elapsed:.1f}s", file=sys.stderr)
        except Exception:
            logging.exception("Index rebuild failed")
            print("  [index] Rebuild FAILED", file=sys.stderr)

    _reindex_thread = threading.Thread(target=_rebuild_worker, daemon=True)
    _reindex_thread.start()


def _build_repo() -> PaperRepository:
    if _repo_factory is None:
        raise RuntimeError("providers.configure() must be called before get_repo()")
    return _repo_factory()


def _build_inbox() -> InboxStore:
    if _inbox_factory is None:
        raise RuntimeError(
            "providers.configure() must be called before get_inbox_store()"
        )
    return _inbox_factory()
