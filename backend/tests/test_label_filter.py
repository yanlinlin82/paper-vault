"""Label filtering resolves label → papers from ``labels.json``.

The SQLite index copies every paper's labels into a ``labels`` column.  That
copy goes stale whenever ``labels.json`` is rewritten outside the running app
(a bulk reorganisation script, a second instance, a restored backup), while the
sidebar counts keep coming from ``labels.json``.  The mismatch is invisible to
the reader and made every label click answer "No papers", so the filter must
take the association from ``labels.json`` (the source of truth) and use the
index only for the paper rows.
"""

from __future__ import annotations

import json
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.repository import PaperRepository


def _make_repo(tmp_path: Path) -> PaperRepository:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    return repo


def _add(
    repo: PaperRepository,
    key: str,
    title: str,
    labels: tuple[str, ...] = (),
) -> None:
    repo.save_fields(key, "article", {"title": title, "author": "A", "year": "2024"})
    for label in labels:
        repo.create_label(label)
        repo.add_paper_label(key, label)


def _write_labels(repo: PaperRepository, paper_labels: dict[str, list[str]]) -> None:
    """Rewrite labels.json the way an external script would: no index sync."""
    names = sorted({label for labels in paper_labels.values() for label in labels})
    (repo.root / "labels.json").write_text(
        json.dumps({"labels": names, "paper_labels": paper_labels}),
        encoding="utf-8",
    )


@contextmanager
def _client(repo: PaperRepository):
    with patch("paper_vault.api.get_repo", return_value=repo):
        yield TestClient(app)


def _list(client: TestClient, **params) -> dict:
    return client.get("/api/papers", params=params).json()


def test_label_filter_follows_labels_json_when_the_index_is_stale(
    tmp_path: Path,
) -> None:
    """A paper labelled outside the app is selectable by its label."""
    repo = _make_repo(tmp_path)
    _add(repo, "alpha", "Alpha study", ("topic/a",))
    _add(repo, "beta", "Beta study")
    repo.db_index.rebuild(repo)
    assert repo.db_index.is_ready()

    # The index still says "beta" carries no label.
    _write_labels(repo, {"alpha": ["topic/a"], "beta": ["topic/a"]})

    with _client(repo) as client:
        data = _list(client, label="topic/a")

    assert {item["key"] for item in data["items"]} == {"alpha", "beta"}
    assert data["total"] == 2


def test_label_filter_ignores_associations_dropped_in_labels_json(
    tmp_path: Path,
) -> None:
    """A label removed outside the app no longer returns its papers."""
    repo = _make_repo(tmp_path)
    _add(repo, "alpha", "Alpha study", ("topic/a",))
    repo.db_index.rebuild(repo)

    # The index still says "alpha" carries the label.
    _write_labels(repo, {})

    with _client(repo) as client:
        data = _list(client, label="topic/a")

    assert data["items"] == []
    assert data["total"] == 0


def test_label_filter_include_sub_follows_labels_json(tmp_path: Path) -> None:
    """``label_include_sub`` takes the label tree from labels.json too."""
    repo = _make_repo(tmp_path)
    _add(repo, "alpha", "Alpha study", ("topic",))
    _add(repo, "beta", "Beta study", ("topic/nlp",))
    _add(repo, "gamma", "Gamma study")
    repo.db_index.rebuild(repo)

    # "gamma" is only labelled outside the app.
    _write_labels(
        repo,
        {"alpha": ["topic"], "beta": ["topic/nlp"], "gamma": ["topic/nlp/llm"]},
    )

    with _client(repo) as client:
        exact = _list(client, label="topic")
        with_sub = _list(client, label="topic", label_include_sub="true")
        missing = _list(client, label="topic/llm", label_include_sub="true")

    assert {item["key"] for item in exact["items"]} == {"alpha"}
    assert {item["key"] for item in with_sub["items"]} == {"alpha", "beta", "gamma"}
    assert missing["items"] == []


def test_label_filter_multiple_labels_are_combined_with_and(tmp_path: Path) -> None:
    """``label=a,b`` keeps only papers that carry both labels."""
    repo = _make_repo(tmp_path)
    _add(repo, "both", "Both study", ("a", "b"))
    _add(repo, "only_a", "Only A study", ("a",))
    repo.db_index.rebuild(repo)
    _write_labels(repo, {"both": ["a", "b"], "only_a": ["a"]})

    with _client(repo) as client:
        data = _list(client, label="a,b")

    assert {item["key"] for item in data["items"]} == {"both"}


def test_label_filter_survives_a_corrupt_labels_json(tmp_path: Path) -> None:
    """A broken labels.json must not turn the paper list into an error page.

    The label endpoints report the corruption; the list degrades to the index
    answer instead of failing outright.
    """
    repo = _make_repo(tmp_path)
    _add(repo, "alpha", "Alpha study", ("topic/a",))
    repo.db_index.rebuild(repo)
    (repo.root / "labels.json").write_text("{not json", encoding="utf-8")

    with _client(repo) as client:
        response = client.get("/api/papers", params={"label": "topic/a"})

    assert response.status_code == 200
    assert response.json()["total"] == 1
