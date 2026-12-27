"""Tests for the filesystem fallback used while the index is rebuilding."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.repository import PaperRepository


def _add(
    repo: PaperRepository,
    key: str,
    title: str,
    year: str,
    label: str | None = None,
) -> None:
    repo.save_fields(
        key,
        "article",
        {"title": title, "author": "Author", "year": year},
    )
    if label:
        repo.create_label(label)
        repo.add_paper_label(key, label)


def test_fallback_applies_api_filters(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    _add(repo, "alpha", "Alpha Study", "2024", "topic")
    _add(repo, "beta", "Beta Study", "2023")
    assert not repo.db_index.is_ready()

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)

        assert client.get("/api/papers").json()["total"] == 2
        assert client.get("/api/papers?query=Alpha").json()["total"] == 1
        assert client.get("/api/papers?label=topic").json()["total"] == 1
        assert client.get("/api/papers?year=2024").json()["total"] == 1


def test_fallback_survives_corrupt_labels_json(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    _add(repo, "alpha", "Alpha Study", "2024")
    (repo.root / "labels.json").write_text("{not valid json", encoding="utf-8")
    assert not repo.db_index.is_ready()

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app, raise_server_exceptions=False)
        resp = client.get("/api/papers?label=topic")

        assert resp.status_code == 200
        assert resp.json()["total"] == 1
