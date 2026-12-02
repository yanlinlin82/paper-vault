from __future__ import annotations

import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from paper_vault import instance as inst


def test_instance_file_path_override(monkeypatch, tmp_path):
    target = tmp_path / "instance.json"
    monkeypatch.setenv("PAPER_VAULT_INSTANCE_FILE", str(target))
    assert inst.instance_file_path() == target


def test_instance_file_path_runtime(monkeypatch, tmp_path):
    monkeypatch.delenv("PAPER_VAULT_INSTANCE_FILE", raising=False)
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path))
    assert inst.instance_file_path() == tmp_path / "paper-vault" / "instance.json"


def test_instance_file_path_state_fallback(monkeypatch, tmp_path):
    monkeypatch.delenv("PAPER_VAULT_INSTANCE_FILE", raising=False)
    monkeypatch.delenv("XDG_RUNTIME_DIR", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    expected = tmp_path / ".local" / "state" / "paper-vault" / "instance.json"
    assert inst.instance_file_path() == expected


def test_write_and_read_instance(tmp_path):
    path = tmp_path / "state" / "instance.json"
    inst.write_instance(
        api_url="http://127.0.0.1:1234/api",
        api_token="token",
        pid=os.getpid(),
        data_dir="/data",
        version="1.2.3",
        path=path,
    )

    assert (path.stat().st_mode & 0o777) == 0o600
    doc = inst.read_instance(path)
    assert doc["api_url"] == "http://127.0.0.1:1234"
    assert doc["api_token"] == "token"
    assert doc["schema"] == inst.SCHEMA
    assert doc["pid"] == os.getpid()


def test_read_instance_missing(tmp_path):
    assert inst.read_instance(tmp_path / "absent.json") is None


def test_read_instance_rejects_foreign_file(tmp_path):
    path = tmp_path / "instance.json"
    path.write_text("{}", encoding="utf-8")
    with pytest.raises(inst.InstanceUnavailable):
        inst.read_instance(path)


def test_pid_alive():
    assert inst.pid_alive(os.getpid())
    assert not inst.pid_alive(999_999_999)


def test_discover_environment_override(monkeypatch):
    monkeypatch.setenv("PAPER_VAULT_API_URL", "http://127.0.0.1:9999/api")
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "abc")
    resolved = inst.discover(probe=False)
    assert resolved.api_url == "http://127.0.0.1:9999"
    assert resolved.api_token == "abc"
    assert resolved.source == "environment"


def test_discover_instance_file(monkeypatch, tmp_path):
    path = tmp_path / "instance.json"
    inst.write_instance(
        api_url="http://127.0.0.1:4321",
        api_token="token",
        pid=os.getpid(),
        path=path,
    )
    monkeypatch.delenv("PAPER_VAULT_API_URL", raising=False)
    monkeypatch.delenv("PAPER_VAULT_API_TOKEN", raising=False)

    resolved = inst.discover(instance_file=path, probe=False)
    assert resolved.api_url == "http://127.0.0.1:4321"
    assert resolved.api_token == "token"
    assert resolved.source == "instance-file"


def test_discover_stale_pid(tmp_path):
    path = tmp_path / "instance.json"
    inst.write_instance(
        api_url="http://127.0.0.1:4321",
        api_token="token",
        pid=999_999_999,
        path=path,
    )
    with pytest.raises(inst.InstanceUnavailable):
        inst.discover(instance_file=path, probe=False)


def test_discover_development_default(monkeypatch):
    monkeypatch.delenv("PAPER_VAULT_API_URL", raising=False)
    monkeypatch.delenv("PAPER_VAULT_API_TOKEN", raising=False)
    monkeypatch.setenv("PAPER_VAULT_INSTANCE_FILE", "/nonexistent/instance.json")

    resolved = inst.discover(probe=False)
    assert resolved.api_url == f"http://127.0.0.1:{inst.DEFAULT_PORT}"
    assert resolved.source == "development-default"


def test_read_instance_rejects_corrupt_json(tmp_path):
    path = tmp_path / "instance.json"
    path.write_text("not json", encoding="utf-8")

    with pytest.raises(inst.InstanceUnavailable):
        inst.read_instance(path)


def test_explicit_arguments_override_environment(monkeypatch):
    monkeypatch.setenv("PAPER_VAULT_API_URL", "http://127.0.0.1:1111")
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", "from-env")

    resolved = inst.discover(
        api_url="http://127.0.0.1:2222", api_token="from-arg", probe=False
    )
    assert resolved.api_url == "http://127.0.0.1:2222"
    assert resolved.api_token == "from-arg"
    assert resolved.source == "arguments"


def test_probe_connection_refused_is_unavailable():
    with pytest.raises(inst.InstanceUnavailable) as raised:
        inst.discover(api_url="http://127.0.0.1:1", probe=True, timeout=0.5)
    assert raised.value.code == "unavailable"


class _StatusHandler(BaseHTTPRequestHandler):
    status = 401

    def do_GET(self):
        self.send_response(self.status)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"error": "no"}')

    def log_message(self, *_args):
        pass


def _serve_status(status: int):
    handler = type("StatusHandler", (_StatusHandler,), {"status": status})
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.mark.parametrize("status", [401, 403])
def test_probe_auth_failure_is_unauthorized(status):
    server = _serve_status(status)
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}"
        with pytest.raises(inst.InstanceUnavailable) as raised:
            inst.discover(api_url=url, probe=True, timeout=1)
        assert raised.value.code == "unauthorized"
    finally:
        server.shutdown()
        server.server_close()
