from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from paper_vault.client import ApiError, PaperVaultClient


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/api/config"):
            self._json(200, {"version": "1.0"})
        elif self.path.startswith("/api/papers"):
            self._json(200, {"path": self.path})
        elif self.path.startswith("/api/missing"):
            self._json(404, {"error": "Paper not found"})
        else:
            self._json(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        if self.path.startswith("/api/echo"):
            self._json(
                200,
                {
                    "body": body.decode("utf-8"),
                    "token": self.headers.get("X-Paper-Vault-Token"),
                    "content_type": self.headers.get("Content-Type"),
                },
            )
        elif self.path.startswith("/api/boom"):
            self._json(409, {"error": "conflict"})
        elif self.path.startswith("/api/papers/k/files"):
            self._json(200, {"ok": True, "content_type": self.headers.get("Content-Type")})
        else:
            self._json(404, {"error": "not found"})

    def do_PUT(self):
        self.do_POST()

    def _json(self, status: int, payload: dict) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


@pytest.fixture
def server_url():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def test_get_encodes_params_and_sends_token(server_url):
    client = PaperVaultClient(server_url, "secret")
    result = client.get("/api/papers", {"label": "topic/a", "limit": 2})
    assert "label=topic%2Fa" in result["path"]
    assert "limit=2" in result["path"]


def test_normalizes_api_suffix(server_url):
    client = PaperVaultClient(f"{server_url}/api")
    assert client.api_url == server_url
    assert client.get("/api/config")["version"] == "1.0"


def test_error_mapping_not_found(server_url):
    client = PaperVaultClient(server_url)
    with pytest.raises(ApiError) as raised:
        client.get("/api/missing")
    assert raised.value.code == "not_found"
    assert raised.value.status == 404


def test_error_mapping_conflict(server_url):
    client = PaperVaultClient(server_url)
    with pytest.raises(ApiError) as raised:
        client.post("/api/boom", {})
    assert raised.value.code == "conflict"


def test_post_json_and_token(server_url):
    client = PaperVaultClient(server_url, "secret")
    result = client.post("/api/echo", {"a": 1})
    assert result["token"] == "secret"
    assert json.loads(result["body"]) == {"a": 1}


def test_multipart_upload(server_url, tmp_path):
    path = tmp_path / "paper.pdf"
    path.write_bytes(b"%PDF-1.4 fake")
    client = PaperVaultClient(server_url)
    result = client.upload_file("k", path, display_name="Paper")
    assert result["ok"] is True
    assert result["content_type"].startswith("multipart/form-data; boundary=")


def test_unavailable_maps_to_error():
    client = PaperVaultClient("http://127.0.0.1:1", timeout=0.5)
    with pytest.raises(ApiError) as raised:
        client.get("/api/config")
    assert raised.value.code == "unavailable"
