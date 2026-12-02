from __future__ import annotations

import threading
import time

import pytest

from paper_vault.ui_bus import BusyError, UiBus


def test_state_snapshot():
    bus = UiBus()
    assert bus.get_state() is None

    state = bus.set_state({"view": "library"})
    assert state["seq"] == 1
    assert state["renderer_connected"] is True

    assert bus.get_state()["view"] == "library"


def test_enqueue_claim_complete():
    bus = UiBus()
    command = bus.enqueue("open_paper", {"key": "k"})
    assert command["status"] == "queued"

    claimed = bus.claim(wait=0)
    assert claimed["id"] == command["id"]
    assert claimed["status"] == "claimed"

    done = bus.complete(command["id"], ok=True, result={"key": "k"})
    assert done["status"] == "done"
    assert bus.get(command["id"])["result"] == {"key": "k"}
    assert bus.claim(wait=0) is None


def test_enqueue_is_idempotent_by_id():
    bus = UiBus()
    first = bus.enqueue("reload", {}, command_id="fixed")
    second = bus.enqueue("reload", {}, command_id="fixed")
    assert first["id"] == second["id"]
    assert bus.snapshot()["pending"] == 1


def test_reload_coalesces_and_widens_scope():
    bus = UiBus()
    bus.enqueue("reload", {"scope": "library"})
    bus.enqueue("reload", {"scope": "trash"})

    snapshot = bus.snapshot()
    assert snapshot["pending"] == 1
    assert snapshot["commands"][0]["args"]["scope"] == "trash"


def test_queue_limit():
    bus = UiBus(max_commands=1)
    bus.enqueue("reload", {})
    with pytest.raises(BusyError):
        bus.enqueue("toast", {"message": "x"})


def test_ttl_expires():
    bus = UiBus(default_ttl=0.01)
    command = bus.enqueue("toast", {"message": "x"})
    time.sleep(0.02)

    assert bus.get(command["id"])["status"] == "expired"
    assert bus.claim(wait=0) is None


def test_lease_requeues_then_expires():
    bus = UiBus(lease_seconds=0.01, max_attempts=2)
    command = bus.enqueue("toast", {"message": "x"})

    assert bus.claim(wait=0)["status"] == "claimed"
    time.sleep(0.02)
    assert bus.get(command["id"])["status"] == "queued"

    assert bus.claim(wait=0)["status"] == "claimed"
    time.sleep(0.02)
    assert bus.get(command["id"])["status"] == "expired"


def test_wait_for_returns_terminal_result():
    bus = UiBus()
    command = bus.enqueue("toast", {"message": "x"})
    threading.Timer(
        0.05, lambda: bus.complete(command["id"], ok=True, result={"ok": True})
    ).start()

    result = bus.wait_for(command["id"], 1000)
    assert result["status"] == "done"
    assert result["result"] == {"ok": True}


def test_wait_for_timeout_returns_pending():
    bus = UiBus()
    command = bus.enqueue("toast", {"message": "x"})
    result = bus.wait_for(command["id"], 10)
    assert result["status"] == "queued"


def test_wait_idle():
    bus = UiBus()
    assert bus.wait_idle(10) is True

    bus.enqueue("toast", {"message": "x"})
    assert bus.wait_idle(10) is False


def test_cancel():
    bus = UiBus()
    command = bus.enqueue("toast", {"message": "x"})
    assert bus.cancel(command["id"])["status"] == "cancelled"
    assert bus.claim(wait=0) is None
