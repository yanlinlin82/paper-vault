"""Tests for the provider registry that owns the repository singletons."""

from __future__ import annotations

import types
from unittest.mock import MagicMock

import pytest

from paper_vault import providers


@pytest.fixture(autouse=True)
def clean_registry():
    providers.reset()
    yield
    providers.reset()


def _repo(needs_rebuild: bool = False) -> MagicMock:
    repo = MagicMock()
    repo.db_index.ensure_index.return_value = needs_rebuild
    return repo


def _configure(monkeypatch, repo_factory, inbox_factory=None):
    monkeypatch.setattr(providers, "_repo_factory", repo_factory)
    monkeypatch.setattr(
        providers, "_inbox_factory", inbox_factory or (lambda: MagicMock())
    )


def test_get_repo_builds_and_initialises_once(monkeypatch) -> None:
    repo = _repo()
    factory = MagicMock(return_value=repo)
    _configure(monkeypatch, factory)

    assert providers.get_repo() is repo
    assert providers.get_repo() is repo

    factory.assert_called_once_with()
    repo.init_layout.assert_called_once()
    repo.db_index.ensure_index.assert_called_once_with(repo)


def test_reset_drops_the_cached_repo(monkeypatch) -> None:
    factory = MagicMock(side_effect=lambda: _repo())
    _configure(monkeypatch, factory)

    first = providers.get_repo()
    providers.reset()
    second = providers.get_repo()

    assert first is not second
    assert factory.call_count == 2


def test_set_repo_skips_the_initial_scan(monkeypatch) -> None:
    factory = MagicMock()
    _configure(monkeypatch, factory)
    repo = _repo()

    providers.set_repo(repo)

    assert providers.get_repo() is repo
    factory.assert_not_called()
    repo.init_layout.assert_not_called()
    repo.db_index.ensure_index.assert_not_called()


def test_first_lookup_triggers_one_rebuild(monkeypatch) -> None:
    repo = _repo(needs_rebuild=True)
    _configure(monkeypatch, MagicMock(return_value=repo))
    rebuild = MagicMock()
    monkeypatch.setattr(providers, "trigger_rebuild_async", rebuild)

    providers.get_repo()
    providers.get_repo()

    rebuild.assert_called_once_with(repo, repo.db_index)


def test_missing_factory_is_reported(monkeypatch) -> None:
    monkeypatch.setattr(providers, "_repo_factory", None)
    monkeypatch.setattr(providers, "_inbox_factory", None)

    with pytest.raises(RuntimeError, match="configure"):
        providers.get_repo()
    with pytest.raises(RuntimeError, match="configure"):
        providers.get_inbox_store()


def test_inbox_store_is_cached_and_replaceable(monkeypatch) -> None:
    built = MagicMock()
    factory = MagicMock(return_value=built)
    _configure(monkeypatch, MagicMock(return_value=_repo()), factory)

    assert providers.get_inbox_store() is built
    assert providers.get_inbox_store() is built
    factory.assert_called_once_with()

    replacement = MagicMock()
    providers.set_inbox_store(replacement)
    assert providers.get_inbox_store() is replacement

    providers.reset()
    assert providers.get_inbox_store() is built
    assert factory.call_count == 2


class _FakeThread:
    instances: list[_FakeThread] = []

    def __init__(self, *, target, daemon):
        self.target = target
        self.daemon = daemon
        self.started = False
        _FakeThread.instances.append(self)

    def start(self) -> None:
        self.started = True

    def is_alive(self) -> bool:
        return True


def test_trigger_rebuild_is_single_flight(monkeypatch) -> None:
    _FakeThread.instances = []
    monkeypatch.setattr(providers, "threading", types.SimpleNamespace(Thread=_FakeThread))
    repo = MagicMock()
    db = MagicMock()

    providers.trigger_rebuild_async(repo, db)
    providers.trigger_rebuild_async(repo, db)

    assert db.progress.reset.call_count == 1
    assert len(_FakeThread.instances) == 1
    assert _FakeThread.instances[0].started
    assert _FakeThread.instances[0].daemon


def test_rebuild_worker_calls_rebuild(monkeypatch) -> None:
    _FakeThread.instances = []
    monkeypatch.setattr(providers, "threading", types.SimpleNamespace(Thread=_FakeThread))
    repo = MagicMock()
    db = MagicMock()

    providers.trigger_rebuild_async(repo, db)
    _FakeThread.instances[0].target()

    db.rebuild.assert_called_once_with(repo)
