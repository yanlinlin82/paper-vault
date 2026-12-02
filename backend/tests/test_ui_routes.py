from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from paper_vault import ui_bus
from paper_vault.api import app


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.delenv("PAPER_VAULT_API_TOKEN", raising=False)
    ui_bus.reset_bus()


@pytest.fixture
def client():
    return TestClient(app)


def test_state_roundtrip(client):
    assert client.get("/api/ui/state").json() == {
        "renderer_connected": False,
        "seq": 0,
    }

    response = client.put("/api/ui/state", json={"view": "trash"})
    assert response.status_code == 200
    assert response.json()["view"] == "trash"
    assert response.json()["renderer_connected"] is True

    state = client.get("/api/ui/state").json()
    assert state["view"] == "trash"
    assert state["renderer_connected"] is True


def test_rejects_unknown_command(client):
    response = client.post("/api/ui/commands", json={"type": "rm_rf", "args": {}})
    assert response.status_code == 400
    assert "Unknown UI command" in response.json()["error"]


def test_rejects_missing_required_arg(client):
    response = client.post(
        "/api/ui/commands", json={"type": "open_paper", "args": {}}
    )
    assert response.status_code == 400
    assert "key" in response.json()["error"]


def test_command_queue_roundtrip(client):
    response = client.post(
        "/api/ui/commands",
        json={"type": "open_paper", "args": {"key": "k"}, "wait_ms": 0},
    )
    command = response.json()
    assert command["status"] == "queued"

    claimed = client.get("/api/ui/commands/next?wait=0").json()["command"]
    assert claimed["id"] == command["id"]
    assert claimed["status"] == "claimed"

    completed = client.post(
        f"/api/ui/commands/{command['id']}/result",
        json={"ok": True, "result": {"key": "k"}},
    )
    assert completed.status_code == 200
    assert completed.json()["status"] == "done"

    fetched = client.get(f"/api/ui/commands/{command['id']}").json()
    assert fetched["result"] == {"key": "k"}


def test_wait_ms_times_out_as_pending(client):
    response = client.post(
        "/api/ui/commands",
        json={"type": "toast", "args": {"message": "hi"}, "wait_ms": 20},
    )
    assert response.json()["status"] == "queued"


def test_cancel(client):
    command = client.post(
        "/api/ui/commands", json={"type": "toast", "args": {"message": "hi"}}
    ).json()
    response = client.post(f"/api/ui/commands/{command['id']}/cancel")
    assert response.json()["status"] == "cancelled"


def test_idle(client):
    assert client.get("/api/ui/idle?timeout_ms=10").json() == {"idle": True}


def test_token_required(monkeypatch):
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "secret")
    guarded = TestClient(app)

    assert guarded.get("/api/ui/state").status_code == 401
    assert (
        guarded.get(
            "/api/ui/state", headers={"X-Paper-Vault-Token": "secret"}
        ).status_code
        == 200
    )
