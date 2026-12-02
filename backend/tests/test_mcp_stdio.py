from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

pytest.importorskip("mcp")

from mcp import ClientSession, StdioServerParameters  # noqa: E402
from mcp.client.stdio import stdio_client  # noqa: E402

from paper_vault import instance as instance_mod  # noqa: E402


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/api/config"):
            self._json({"version": "1.0", "localDataDir": "/tmp"})
        else:
            self._json({"status": "ok"})

    def _json(self, payload: dict) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


@pytest.fixture
def backend():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def _result_text(result) -> str:
    return "\n".join(
        item.text
        for item in result.content
        if getattr(item, "type", "") == "text"
    )


def test_mcp_stdio_handshake(backend, tmp_path):
    instance_file = tmp_path / "instance.json"
    instance_mod.write_instance(
        api_url=backend,
        api_token=None,
        pid=os.getpid(),
        data_dir=str(tmp_path),
        path=instance_file,
    )

    backend_dir = str(Path(__file__).resolve().parents[1])
    env = {**os.environ}
    env.pop("PAPER_VAULT_API_URL", None)
    env.pop("PAPER_VAULT_API_TOKEN", None)
    env["PAPER_VAULT_INSTANCE_FILE"] = str(instance_file)
    env["PYTHONPATH"] = backend_dir + os.pathsep + env.get("PYTHONPATH", "")

    params = StdioServerParameters(
        command=sys.executable,
        args=["-c", "from paper_vault.mcp_server import main; main()"],
        env=env,
    )

    async def run():
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()

                listed = await session.list_tools()
                names = {tool.name for tool in listed.tools}
                assert len(names) >= 90
                assert "get_config" in names
                assert "ui_open_paper" in names

                result = await session.call_tool("get_config", {})
                assert not getattr(result, "isError", False)
                text = _result_text(result)
                assert "1.0" in text, text

    asyncio.run(run())
