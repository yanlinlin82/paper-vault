"""Discovery of a running Paper Vault instance.

The Electron shell starts the Python backend on a random free port and mints a
per-launch API token.  External clients (CLI, MCP server) cannot guess either,
so the shell publishes them in a small JSON file with ``0600`` permissions.

This module owns the file format and the client-side resolution order; the
Electron main process mirrors the path rules in ``electron/main.ts``.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

SCHEMA = 1
APP_NAME = "paper-vault"
TOKEN_HEADER = "X-Paper-Vault-Token"
DEFAULT_PORT = 8000


class InstanceUnavailable(RuntimeError):
    """No usable Paper Vault instance could be found."""

    def __init__(self, message: str, code: str = "unavailable") -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class Instance:
    """A resolved backend endpoint."""

    api_url: str
    api_token: str | None = None
    pid: int | None = None
    data_dir: str | None = None
    source: str = "unknown"


def instance_file_path() -> Path:
    """Return the discovery file path.

    Order: explicit override, XDG runtime dir, then the user state dir.
    """
    override = os.getenv("PAPER_VAULT_INSTANCE_FILE")
    if override:
        return Path(override).expanduser()

    runtime = os.getenv("XDG_RUNTIME_DIR")
    if runtime:
        return Path(runtime) / APP_NAME / "instance.json"

    return Path.home() / ".local" / "state" / APP_NAME / "instance.json"


def write_instance(
    *,
    api_url: str,
    api_token: str | None,
    pid: int | None = None,
    data_dir: str | None = None,
    version: str = "0.0.0",
    path: Path | None = None,
) -> Path:
    """Atomically write the discovery file with owner-only permissions."""
    target = path or instance_file_path()
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)

    payload = {
        "schema": SCHEMA,
        "app": APP_NAME,
        "version": version,
        "pid": pid if pid is not None else os.getpid(),
        "api_url": _normalize_base(api_url),
        "api_token": api_token,
        "data_dir": data_dir or "",
        "started_at": _now_iso(),
    }

    tmp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, target)
    return target


def read_instance(path: Path | None = None) -> dict | None:
    """Read and validate the discovery file, or return ``None`` when absent."""
    target = path or instance_file_path()
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (json.JSONDecodeError, OSError) as exc:
        raise InstanceUnavailable(
            f"Cannot read instance file {target}: {exc}", code="unavailable"
        ) from None

    if not isinstance(raw, dict) or raw.get("app") != APP_NAME:
        raise InstanceUnavailable(
            f"Not a Paper Vault instance file: {target}", code="unavailable"
        )
    if raw.get("schema") != SCHEMA:
        raise InstanceUnavailable(
            f"Unsupported instance schema {raw.get('schema')!r} in {target}",
            code="unavailable",
        )
    if not raw.get("api_url"):
        raise InstanceUnavailable(
            f"Instance file {target} has no api_url", code="unavailable"
        )
    return raw


def pid_alive(pid: int | None) -> bool:
    """Return whether *pid* exists and is signalable (POSIX)."""
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False
    return True


def discover(
    *,
    api_url: str | None = None,
    api_token: str | None = None,
    instance_file: str | Path | None = None,
    probe: bool = True,
    timeout: float = 3.0,
) -> Instance:
    """Resolve the running instance.

    Resolution order:

    1. explicit ``api_url`` / ``api_token`` arguments;
    2. ``PAPER_VAULT_API_URL`` / ``PAPER_VAULT_API_TOKEN``;
    3. the discovery file (explicit path, env override, or default);
    4. the development default ``http://127.0.0.1:8000``.

    With ``probe=True`` the result is checked with ``GET /api/config`` so a
    stale file fails loudly instead of producing connection errors later.
    """
    explicit_url = api_url or os.getenv("PAPER_VAULT_API_URL")
    explicit_token = api_token or os.getenv("PAPER_VAULT_API_TOKEN")

    if explicit_url:
        resolved = Instance(
            api_url=_normalize_base(explicit_url),
            api_token=explicit_token,
            source="arguments" if api_url else "environment",
        )
        if probe:
            _probe(resolved, timeout)
        return resolved

    path = Path(instance_file).expanduser() if instance_file else None
    doc = read_instance(path)

    if doc is not None:
        pid = doc.get("pid")
        if pid is not None and not pid_alive(pid):
            raise InstanceUnavailable(
                f"Paper Vault process {pid} is no longer running "
                f"(stale instance file {path or instance_file_path()})",
                code="unavailable",
            )
        resolved = Instance(
            api_url=_normalize_base(doc["api_url"]),
            api_token=explicit_token or doc.get("api_token"),
            pid=pid,
            data_dir=doc.get("data_dir") or None,
            source="instance-file",
        )
        if probe:
            _probe(resolved, timeout)
        return resolved

    # Development fallback: a standalone backend on the conventional port.
    resolved = Instance(
        api_url=f"http://127.0.0.1:{DEFAULT_PORT}",
        api_token=explicit_token,
        source="development-default",
    )
    if probe:
        _probe(resolved, timeout)
    return resolved


def _normalize_base(url: str) -> str:
    base = url.strip().rstrip("/")
    if base.endswith("/api"):
        base = base[: -len("/api")]
    return base


def _probe(instance: Instance, timeout: float) -> None:
    request = urllib.request.Request(
        f"{instance.api_url}/api/config", method="GET"
    )
    if instance.api_token:
        request.add_header(TOKEN_HEADER, instance.api_token)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if response.status != 200:
                raise InstanceUnavailable(
                    f"Paper Vault at {instance.api_url} returned "
                    f"HTTP {response.status}",
                    code="unavailable",
                )
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise InstanceUnavailable(
                "Paper Vault rejected the API token "
                f"(HTTP {exc.code}); the instance may have restarted",
                code="unauthorized",
            ) from None
        raise InstanceUnavailable(
            f"Paper Vault at {instance.api_url} returned HTTP {exc.code}",
            code="unavailable",
        ) from None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise InstanceUnavailable(
            f"Cannot reach Paper Vault at {instance.api_url}: {exc}",
            code="unavailable",
        ) from None


def _now_iso() -> str:
    from datetime import UTC, datetime

    return datetime.now(UTC).isoformat()
