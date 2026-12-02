from __future__ import annotations

import json

import pytest

from paper_vault import cli
from paper_vault.instance import Instance


class FakeClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, object]] = []

    def list_papers(self, **params):
        self.calls.append(("list_papers", params))
        return {"items": [{"key": "k1", "title": "One"}], "total": 1}

    def delete_paper(self, key: str):
        self.calls.append(("delete_paper", key))
        return {"status": "ok"}

    def get_config(self):
        return {"version": "1.0", "localDataDirHost": "/data", "localDataDir": "/data"}

    def ui_snapshot(self):
        return {"renderer_connected": True, "pending": 0}


@pytest.fixture
def fake(monkeypatch):
    client = FakeClient()
    monkeypatch.setattr(
        cli,
        "discover",
        lambda **_kwargs: Instance(
            api_url="http://127.0.0.1:1", api_token=None, source="test"
        ),
    )
    monkeypatch.setattr(cli, "PaperVaultClient", lambda *_a, **_k: client)
    return client


def test_json_output(fake, capsys):
    assert cli.main(["papers", "list", "--json"]) == 0

    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["data"]["total"] == 1
    assert fake.calls[0][0] == "list_papers"


def test_human_output(fake, capsys):
    assert cli.main(["papers", "list"]) == 0
    out = capsys.readouterr().out
    assert "k1" in out
    assert "One" in out


def test_delete_requires_yes(fake, capsys):
    assert cli.main(["papers", "delete", "k1"]) == 2
    assert fake.calls == []
    assert "confirm" in capsys.readouterr().err


def test_delete_with_yes(fake):
    assert cli.main(["papers", "delete", "k1", "--yes"]) == 0
    assert fake.calls == [("delete_paper", "k1")]


def test_status(fake, capsys):
    assert cli.main(["status", "--json"]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["data"]["version"] == "1.0"
    assert payload["data"]["source"] == "test"
    assert payload["data"]["renderer_connected"] is True


def test_usage_error_exit_code(monkeypatch):
    monkeypatch.setattr(
        cli,
        "discover",
        lambda **_kwargs: Instance(
            api_url="http://127.0.0.1:1", api_token=None, source="test"
        ),
    )
    monkeypatch.setattr(cli, "PaperVaultClient", lambda *_a, **_k: FakeClient())
    assert cli.main(["papers", "update", "k1", "--field", "bad"]) == 2
