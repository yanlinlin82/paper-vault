"""Calendar counts honour the same combinable filters as the paper list."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.inbox_store import InboxStore
from paper_vault.repository import PaperRepository


def _make_repo(tmp_path: Path) -> PaperRepository:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    return repo


def _add(
    repo: PaperRepository,
    key: str,
    title: str,
    *,
    entry_type: str = "article",
    labels: tuple[str, ...] = (),
    added_at: str,
    last_read_at: str | None = None,
    star: str | None = None,
) -> None:
    repo.save_fields(
        key,
        entry_type,
        {"title": title, "author": "A", "year": "2024"},
        overwrite=True,
    )
    for label in labels:
        repo.create_label(label)
        repo.add_paper_label(key, label)
    meta: dict[str, str] = {"added_at": added_at}
    if last_read_at is not None:
        meta["last_read_at"] = last_read_at
    if star is not None:
        meta["star"] = star
    repo.update_meta(key, meta)


@contextmanager
def _client(repo: PaperRepository, inbox_store: InboxStore | None = None):
    with patch("paper_vault.api.get_repo", return_value=repo):
        if inbox_store is None:
            yield TestClient(app)
        else:
            with patch(
                "paper_vault.api.get_inbox_store", return_value=inbox_store
            ):
                yield TestClient(app)


def _calendar(client: TestClient, **params) -> dict[str, int]:
    response = client.get("/api/papers/calendar", params=params)
    assert response.status_code == 200
    return response.json()


def test_calendar_applies_combined_filters(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    recent = datetime.now(UTC).isoformat()
    old = "2020-01-01T00:00:00+00:00"
    _add(
        repo,
        "p1",
        "Alpha learning",
        labels=("topic/a",),
        added_at="2025-01-10T09:00:00+00:00",
        star="yellow",
        last_read_at=recent,
    )
    _add(
        repo,
        "p2",
        "Alpha review",
        labels=("topic/a",),
        added_at="2025-01-10T10:00:00+00:00",
        last_read_at=recent,
    )
    _add(
        repo,
        "p3",
        "Alpha learning",
        entry_type="book",
        labels=("topic/a",),
        added_at="2025-01-11T09:00:00+00:00",
        star="yellow",
    )
    _add(
        repo,
        "p4",
        "Beta learning",
        labels=("topic/a",),
        added_at="2025-01-12T09:00:00+00:00",
        star="yellow",
    )
    _add(
        repo,
        "p5",
        "Alpha learning",
        labels=("topic/b",),
        added_at="2025-01-13T09:00:00+00:00",
        star="yellow",
    )
    _add(
        repo,
        "p6",
        "Alpha learning",
        labels=("topic/a",),
        added_at="2025-01-14T09:00:00+00:00",
        last_read_at=old,
    )
    repo.db_index.rebuild(repo)

    with _client(repo) as client:
        combined = _calendar(
            client,
            year=2025,
            source="papers",
            query="alpha",
            type="article",
            preset="starred",
            label="topic/a",
        )
        recent_read = _calendar(
            client,
            year=2025,
            query="alpha",
            type="article",
            preset="recent_read",
            label="topic/a",
        )

    assert combined == {"2025-01-10": 1}
    assert recent_read == {"2025-01-10": 2}


def test_calendar_multi_label_and_sub_label(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    _add(
        repo,
        "parent",
        "Parent",
        labels=("topic",),
        added_at="2025-02-01T09:00:00+00:00",
    )
    _add(
        repo,
        "child",
        "Child",
        labels=("topic/nlp",),
        added_at="2025-02-02T09:00:00+00:00",
    )
    _add(
        repo,
        "grandchild",
        "Grandchild",
        labels=("topic/nlp/llm",),
        added_at="2025-02-03T09:00:00+00:00",
    )
    _add(
        repo,
        "other",
        "Other",
        labels=("topic/cv",),
        added_at="2025-02-04T09:00:00+00:00",
    )
    _add(
        repo,
        "both",
        "Both",
        labels=("topic/nlp", "status/done"),
        added_at="2025-02-05T09:00:00+00:00",
    )
    _add(
        repo,
        "unrelated",
        "Unrelated",
        labels=("status/done",),
        added_at="2025-02-06T09:00:00+00:00",
    )
    repo.db_index.rebuild(repo)

    with _client(repo) as client:
        exact = _calendar(client, year=2025, label="topic")
        with_sub = _calendar(
            client, year=2025, label="topic", label_include_sub="true"
        )
        multi_and = _calendar(
            client,
            year=2025,
            label="topic,status/done",
            label_include_sub="true",
        )

    assert exact == {"2025-02-01": 1}
    assert with_sub == {
        "2025-02-01": 1,
        "2025-02-02": 1,
        "2025-02-03": 1,
        "2025-02-04": 1,
        "2025-02-05": 1,
    }
    assert multi_and == {"2025-02-05": 1}

    # Direct index calls keep label/keys semantics without going through the route.
    assert repo.db_index.calendar_counts(label="topic/nlp,status/done") == {
        "2025-02-05": 1
    }
    assert repo.db_index.calendar_counts(label="topic", label_include_sub=True) == {
        "2025-02-01": 1,
        "2025-02-02": 1,
        "2025-02-03": 1,
        "2025-02-04": 1,
        "2025-02-05": 1,
    }


def test_calendar_filesystem_fallback_applies_filters(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    recent = datetime.now(UTC).isoformat()
    _add(
        repo,
        "p1",
        "Alpha learning",
        labels=("topic/nlp", "status/done"),
        added_at="2025-03-01T09:00:00+00:00",
        star="yellow",
        last_read_at=recent,
    )
    _add(
        repo,
        "p2",
        "Alpha review",
        labels=("topic/nlp",),
        added_at="2025-03-02T09:00:00+00:00",
        last_read_at=recent,
    )
    _add(
        repo,
        "p3",
        "Alpha methods",
        entry_type="book",
        labels=("topic/nlp", "status/done"),
        added_at="2025-03-03T09:00:00+00:00",
        star="yellow",
    )
    _add(
        repo,
        "p4",
        "Alpha beta",
        labels=("topic",),
        added_at="2025-03-04T09:00:00+00:00",
        star="yellow",
    )
    _add(
        repo,
        "p5",
        "Alpha gamma",
        labels=("topic/cv", "status/done"),
        added_at="2025-03-05T09:00:00+00:00",
        star="yellow",
    )
    _add(
        repo,
        "p6",
        "Beta delta",
        labels=("topic/nlp", "status/done"),
        added_at="2025-03-06T09:00:00+00:00",
        star="yellow",
    )
    assert not repo.db_index.is_ready()

    with _client(repo) as client:
        combined = _calendar(
            client,
            year=2025,
            query="alpha",
            type="article",
            preset="starred",
            label="topic/nlp,status/done",
        )
        with_sub = _calendar(
            client,
            year=2025,
            query="alpha",
            type="article",
            preset="starred",
            label="topic,status/done",
            label_include_sub="true",
        )
        recent_read = _calendar(
            client,
            year=2025,
            query="alpha",
            type="article",
            preset="recent_read",
            label="topic/nlp",
        )
        no_terms = _calendar(client, year=2025, query="***")

    assert combined == {"2025-03-01": 1}
    assert with_sub == {"2025-03-01": 1, "2025-03-05": 1}
    assert recent_read == {"2025-03-01": 1, "2025-03-02": 1}
    assert no_terms == {}


def test_calendar_inbox_sources_ignore_paper_filters(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    store = InboxStore(tmp_path / "inbox")
    store.upsert_entry(
        {
            "pmid": "111",
            "title": "Inbox alpha",
            "created_at": "2025-04-01T08:00:00+00:00",
        }
    )
    store.upsert_entry(
        {
            "pmid": "222",
            "title": "Inbox beta",
            "created_at": "2025-04-02T08:00:00+00:00",
        }
    )
    store.upsert_entry(
        {
            "pmid": "222",
            "archived_at": "2025-04-03T09:00:00+00:00",
        }
    )
    paper_filters = {
        "label": "missing",
        "type": "book",
        "preset": "starred",
        "query": "***",
        "label_include_sub": "true",
    }

    with _client(repo, store) as client:
        inbox = _calendar(client, year=2025, source="inbox", **paper_filters)
        archived = _calendar(
            client, year=2025, source="archived", **paper_filters
        )

    assert inbox == {"2025-04-01": 1}
    assert archived == {"2025-04-03": 1}
