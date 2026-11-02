"""Regression tests for path traversal at the REST API boundary."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from paper_vault.api import app
from paper_vault.repository import PaperRepository


def _make_paper(repo: PaperRepository, key: str) -> None:
    key_dir = repo.key_dir(key)
    key_dir.mkdir(parents=True, exist_ok=True)
    (key_dir / "meta.bib").write_text(
        f"@article{{{key},\n  title = {{Test}},\n}}\n",
        encoding="utf-8",
    )


@patch("paper_vault.api.get_repo")
def test_serve_file_rejects_filename_traversal(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    files_dir = tmp_path / "data" / "papers" / "demo" / "files"
    files_dir.mkdir(parents=True)
    secret = tmp_path / "data" / "secret.txt"
    secret.write_text("secret", encoding="utf-8")

    repo = MagicMock()
    repo.files_dir.return_value = files_dir
    mock_get_repo.return_value = repo

    client = TestClient(app)
    response = client.get("/api/files/demo/%2e%2e%2f%2e%2e%2f%2e%2e%2fsecret.txt")

    assert response.status_code in (400, 404)
    assert response.text != "secret"


@patch("paper_vault.api.get_repo")
def test_serve_file_rejects_absolute_filename(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    files_dir = tmp_path / "data" / "papers" / "demo" / "files"
    files_dir.mkdir(parents=True)

    repo = MagicMock()
    repo.files_dir.return_value = files_dir
    mock_get_repo.return_value = repo

    client = TestClient(app)
    response = client.get("/api/files/demo/%2Fetc%2Fhostname")

    assert response.status_code in (400, 404)


@patch("paper_vault.api.get_repo")
def test_serve_file_rejects_key_traversal(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    secret = tmp_path / "data" / "secret.txt"
    secret.write_text("secret", encoding="utf-8")
    mock_get_repo.return_value = repo

    client = TestClient(app)
    response = client.get("/api/files/%2e%2e/secret.txt")

    assert response.status_code in (400, 404)
    assert response.text != "secret"


@patch("paper_vault.api.get_repo")
def test_upload_rejects_filename_traversal(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    _make_paper(repo, "demo")
    escaped = tmp_path / "data" / "papers" / "escape.txt"
    mock_get_repo.return_value = repo

    client = TestClient(app)
    response = client.post(
        "/api/papers/demo/files",
        files={"file": ("../../escape.txt", b"payload", "text/plain")},
    )

    assert response.status_code == 400
    assert not escaped.exists()


@patch("paper_vault.api.get_repo")
def test_permanent_delete_rejects_traversal_key(
    mock_get_repo: MagicMock, tmp_path: Path
) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.trash_dir.mkdir(exist_ok=True)
    (repo.trash_dir / "victim").mkdir()
    keeper = repo.papers_dir / "keep"
    keeper.mkdir()
    (keeper / "meta.bib").write_text("@article{keep,\n  title = {K},\n}\n", encoding="utf-8")
    mock_get_repo.return_value = repo

    client = TestClient(app)
    response = client.delete("/api/trash/%2e%2e")

    assert response.status_code in (400, 404)
    assert keeper.exists()
