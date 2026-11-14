"""Regression tests for API authentication and origin/host restrictions."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

import paper_vault.api as api
from paper_vault.api import app
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.repository import PaperRepository

TOKEN_HEADER = "X-Paper-Vault-Token"


@pytest.fixture
def client() -> TestClient:
    repo = MagicMock()
    repo.list_trashed_keys.return_value = []
    with patch("paper_vault.api.get_repo", return_value=repo):
        yield TestClient(app)


def test_requires_token_when_configured(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")

    assert client.get("/api/trash/stats").status_code == 401
    assert (
        client.get(
            "/api/trash/stats", headers={TOKEN_HEADER: "wrong"}
        ).status_code
        == 401
    )
    assert (
        client.get(
            "/api/trash/stats", headers={TOKEN_HEADER: "secret"}
        ).status_code
        == 200
    )


def test_no_token_env_keeps_local_requests_working(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("PAPER_VAULT_API_TOKEN", raising=False)

    assert client.get("/api/trash/stats").status_code == 200


def test_rejects_untrusted_host(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")

    response = client.get(
        "/api/trash/stats",
        headers={"Host": "evil.example", TOKEN_HEADER: "secret"},
    )

    assert response.status_code == 403


def test_rejects_untrusted_origin(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")

    response = client.get(
        "/api/trash/stats",
        headers={"Origin": "http://evil.example", TOKEN_HEADER: "secret"},
    )

    assert response.status_code == 403


def test_allows_local_origin_with_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")
    origin = "http://localhost:5173"

    response = client.get(
        "/api/trash/stats",
        headers={"Origin": origin, TOKEN_HEADER: "secret"},
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin


def test_preflight_does_not_require_token(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")
    origin = "http://localhost:5173"

    response = client.options(
        "/api/trash/stats",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": TOKEN_HEADER,
        },
    )

    assert response.status_code in (200, 204)
    assert response.headers["access-control-allow-origin"] == origin


def test_file_route_accepts_query_token(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Direct PDF/image URLs cannot send headers, so /api/files accepts ?token."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    key_dir = repo.key_dir("demo")
    key_dir.mkdir()
    (key_dir / "meta.bib").write_text("@article{demo,\n  title = {T},\n}\n", encoding="utf-8")
    files_dir = repo.files_dir("demo")
    files_dir.mkdir()
    (files_dir / "paper.pdf").write_bytes(b"%PDF-1.4 test")

    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")
    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)
        assert client.get("/api/files/demo/paper.pdf").status_code == 401
        assert (
            client.get("/api/files/demo/paper.pdf?token=secret").status_code
            == 200
        )


def test_query_token_is_only_accepted_for_file_route(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")

    assert client.get("/api/trash/stats?token=secret").status_code == 401


def test_preflight_allows_file_origin(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")

    response = client.options(
        "/api/trash/stats",
        headers={
            "Origin": "null",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": TOKEN_HEADER,
        },
    )

    assert response.status_code in (200, 204)
    assert response.headers["access-control-allow-origin"] == "null"


def _request_as(addr: tuple[str, int], headers: dict[str, str] | None = None):
    """Issue GET /api/trash/stats from a specific client address."""
    import asyncio

    import httpx

    transport = httpx.ASGITransport(app=app, client=addr)

    async def run():
        async with httpx.AsyncClient(
            transport=transport, base_url="http://127.0.0.1"
        ) as client:
            return await client.get("/api/trash/stats", headers=headers or {})

    return asyncio.run(run())


def test_no_token_rejects_non_loopback_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Without a token, a forged Host header must not admit remote clients."""
    monkeypatch.delenv("PAPER_VAULT_API_TOKEN", raising=False)
    repo = MagicMock()
    repo.list_trashed_keys.return_value = []
    with patch("paper_vault.api.get_repo", return_value=repo):
        response = _request_as(("10.0.0.5", 4444))

    assert response.status_code == 401


def test_no_token_allows_loopback_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("PAPER_VAULT_API_TOKEN", raising=False)
    repo = MagicMock()
    repo.list_trashed_keys.return_value = []
    with patch("paper_vault.api.get_repo", return_value=repo):
        response = _request_as(("127.0.0.1", 4444))

    assert response.status_code == 200


def test_file_route_accepts_only_the_file_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Direct file URLs use a file-scoped token, not the full API token."""
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    key = "demo_2024_test"
    fields = {"title": "Test", "author": "Doe, Jane", "year": "2024"}
    repo.save_entry(
        BibEntry(
            entry_type="article",
            key=key,
            fields=fields,
            raw=build_entry_text("article", key, fields),
        )
    )
    files_dir = repo.files_dir(key)
    files_dir.mkdir(parents=True, exist_ok=True)
    (files_dir / "paper.pdf").write_bytes(b"%PDF-1.4 test")

    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "api-secret")
    monkeypatch.setenv("PAPER_VAULT_FILE_TOKEN", "file-secret")

    with patch("paper_vault.api.get_repo", return_value=repo):
        client = TestClient(app)

        assert (
            client.get(f"/api/files/{key}/paper.pdf?token=file-secret").status_code
            == 200
        )
        # The API token must not be usable as a query token on file routes.
        assert (
            client.get(f"/api/files/{key}/paper.pdf?token=api-secret").status_code
            == 401
        )
        assert client.get(f"/api/files/{key}/paper.pdf").status_code == 401
        # Header auth still works for the same route.
        assert (
            client.get(
                f"/api/files/{key}/paper.pdf", headers={TOKEN_HEADER: "api-secret"}
            ).status_code
            == 200
        )


class TestSignedFileUrls:
    """Direct file URLs use a short-lived, path-scoped signature."""

    def test_mint_and_verify_round_trip(self) -> None:
        path = "/api/files/key/paper.pdf"
        token = api.mint_file_url_token(path)

        assert api.verify_file_url_token(path, token)

    def test_wrong_path_is_rejected(self) -> None:
        token = api.mint_file_url_token("/api/files/key/paper.pdf")

        assert not api.verify_file_url_token("/api/files/key/other.pdf", token)

    def test_expired_token_is_rejected(self, monkeypatch: pytest.MonkeyPatch) -> None:
        token = api.mint_file_url_token("/api/files/key/paper.pdf")
        monkeypatch.setattr(api.time, "time", lambda: 10**12)

        assert not api.verify_file_url_token("/api/files/key/paper.pdf", token)

    def test_malformed_tokens_are_rejected(self) -> None:
        assert not api.verify_file_url_token("/x", "no-dot")
        assert not api.verify_file_url_token("/x", "abc.def")

    def test_endpoint_token_authorizes_only_that_file(
        self, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        repo = PaperRepository(tmp_path / "data")
        repo.init_layout()
        key = "demo_2024_test"
        fields = {"title": "Test", "author": "Doe, Jane", "year": "2024"}
        repo.save_entry(
            BibEntry(
                entry_type="article",
                key=key,
                fields=fields,
                raw=build_entry_text("article", key, fields),
            )
        )
        files_dir = repo.files_dir(key)
        files_dir.mkdir(parents=True, exist_ok=True)
        (files_dir / "paper.pdf").write_bytes(b"%PDF-1.4 test")

        monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "api-secret")
        monkeypatch.setenv("PAPER_VAULT_FILE_TOKEN", "file-secret")

        with patch("paper_vault.api.get_repo", return_value=repo):
            client = TestClient(app)
            response = client.post(
                f"/api/files/{key}/paper.pdf/url",
                headers={TOKEN_HEADER: "api-secret"},
            )

            assert response.status_code == 200
            token = response.json()["token"]
            assert (
                client.get(f"/api/files/{key}/paper.pdf?token={token}").status_code
                == 200
            )
            # The signed token is scoped to file routes only.
            assert (
                client.get(f"/api/trash/stats?token={token}").status_code == 401
            )

            expired = api.mint_file_url_token(f"/api/files/{key}/paper.pdf")
            monkeypatch.setattr(api.time, "time", lambda: 10**12)
            assert (
                client.get(
                    f"/api/files/{key}/paper.pdf?token={expired}"
                ).status_code
                == 401
            )
