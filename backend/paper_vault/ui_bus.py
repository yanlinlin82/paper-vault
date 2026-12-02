"""In-memory UI state snapshot and command queue.

The React renderer reports its presentation state and long-polls for commands;
external clients (CLI, MCP) enqueue commands and read the result.  Nothing here
touches the paper data on disk: business writes always go through the REST API.

The queue is intentionally small and bounded.  It is a presentation channel,
not an event bus.
"""

from __future__ import annotations

import threading
import time
import uuid
from datetime import UTC, datetime

TERMINAL_STATUSES = frozenset({"done", "error", "expired", "cancelled"})


class BusyError(RuntimeError):
    """The command queue is full."""

    code = "busy"


class UiBus:
    """Thread-safe snapshot store and command queue."""

    def __init__(
        self,
        *,
        max_commands: int = 100,
        default_ttl: float = 30.0,
        lease_seconds: float = 30.0,
        connected_ttl: float = 15.0,
        max_attempts: int = 2,
        history: int = 200,
    ) -> None:
        self._cv = threading.Condition()
        self._state: dict | None = None
        self._state_at = 0.0
        self._seq = 0
        self._commands: dict[str, dict] = {}
        self._order: list[str] = []

        self.max_commands = max_commands
        self.default_ttl = default_ttl
        self.lease_seconds = lease_seconds
        self.connected_ttl = connected_ttl
        self.max_attempts = max_attempts
        self.history = history

    # ── state snapshot ────────────────────────────────────────────

    def set_state(self, state: dict) -> dict:
        """Store a renderer snapshot and refresh the heartbeat."""
        with self._cv:
            self._seq += 1
            self._state = {
                **state,
                "seq": self._seq,
                "updated_at": _now_iso(),
            }
            self._state_at = time.monotonic()
            self._cv.notify_all()
            return self._state_with_connection()

    def get_state(self) -> dict | None:
        """Return the latest snapshot, or ``None`` before the first report."""
        with self._cv:
            if self._state is None:
                return None
            return self._state_with_connection()

    def _state_with_connection(self) -> dict:
        assert self._state is not None
        return {
            **self._state,
            "renderer_connected": self._connected(),
        }

    def _connected(self) -> bool:
        return (time.monotonic() - self._state_at) < self.connected_ttl

    # ── commands ──────────────────────────────────────────────────

    def enqueue(
        self,
        type: str,  # noqa: A002 - the wire field is named "type"
        args: dict | None = None,
        *,
        command_id: str | None = None,
        ttl_ms: int | None = None,
    ) -> dict:
        """Queue one command.

        A repeated ``command_id`` returns the existing command, so retries are
        idempotent.  ``reload`` commands without an explicit id are merged into
        a single pending command, widening its scope.
        """
        with self._cv:
            now = time.time()
            self._prune_locked(now)

            if command_id and command_id in self._commands:
                return _public(self._commands[command_id])

            if type == "reload" and command_id is None:
                merged = self._merge_reload_locked(args or {})
                if merged is not None:
                    return _public(merged)

            if self._pending_count_locked() >= self.max_commands:
                raise BusyError(
                    f"UI command queue is full ({self.max_commands} pending)"
                )

            ttl = self.default_ttl if not ttl_ms or ttl_ms <= 0 else ttl_ms / 1000.0
            ttl = min(ttl, 300.0)
            command = {
                "id": command_id or f"ui_{uuid.uuid4().hex}",
                "type": type,
                "args": args or {},
                "created_at": _iso(now),
                "expires_at": _iso(now + ttl),
                "status": "queued",
                "claimed_at": None,
                "lease_until": None,
                "result": None,
                "error": None,
                "attempts": 0,
                "_expires_ts": now + ttl,
                "_lease_ts": 0.0,
            }
            self._commands[command["id"]] = command
            self._order.append(command["id"])
            self._cv.notify_all()
            return _public(command)

    def _merge_reload_locked(self, args: dict) -> dict | None:
        scope = _reload_scope(args.get("scope"))
        for command_id in self._order:
            command = self._commands[command_id]
            if command["type"] != "reload" or command["status"] != "queued":
                continue
            merged_scope = _merge_scope(
                _reload_scope(command["args"].get("scope")), scope
            )
            command["args"] = {"scope": merged_scope}
            return command
        return None

    def claim(self, wait: float = 20.0) -> dict | None:
        """Claim the next queued command, waiting up to *wait* seconds."""
        deadline = time.monotonic() + max(0.0, min(wait, 25.0))
        with self._cv:
            while True:
                now = time.time()
                self._prune_locked(now)
                command = self._next_queued_locked()
                if command is not None:
                    command["status"] = "claimed"
                    command["claimed_at"] = _iso(now)
                    command["lease_until"] = _iso(now + self.lease_seconds)
                    command["_lease_ts"] = now + self.lease_seconds
                    return _public(command)

                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None
                self._cv.wait(remaining)

    def complete(
        self,
        command_id: str,
        *,
        ok: bool,
        result: dict | None = None,
        error: dict | None = None,
    ) -> dict | None:
        """Record a renderer result.  Completing a terminal command is a no-op."""
        with self._cv:
            command = self._commands.get(command_id)
            if command is None:
                return None
            if command["status"] in TERMINAL_STATUSES:
                return _public(command)
            command["status"] = "done" if ok else "error"
            command["result"] = result
            command["error"] = error
            command["_expires_ts"] = time.time() + self.history
            self._cv.notify_all()
            return _public(command)

    def cancel(self, command_id: str) -> dict | None:
        with self._cv:
            command = self._commands.get(command_id)
            if command is None:
                return None
            if command["status"] not in TERMINAL_STATUSES:
                command["status"] = "cancelled"
                self._cv.notify_all()
            return _public(command)

    def get(self, command_id: str) -> dict | None:
        with self._cv:
            self._prune_locked(time.time())
            command = self._commands.get(command_id)
            return _public(command) if command else None

    def wait_for(self, command_id: str, wait_ms: int) -> dict | None:
        """Block until *command_id* reaches a terminal status or times out."""
        timeout = max(0, min(int(wait_ms), 30000)) / 1000.0
        deadline = time.monotonic() + timeout
        with self._cv:
            while True:
                command = self._commands.get(command_id)
                if command is None:
                    return None
                if command["status"] in TERMINAL_STATUSES:
                    return _public(command)
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return _public(command)
                self._cv.wait(remaining)

    def wait_idle(self, timeout_ms: int = 5000) -> bool:
        """Return whether the queue becomes empty within *timeout_ms*."""
        timeout = max(0, min(int(timeout_ms), 30000)) / 1000.0
        deadline = time.monotonic() + timeout
        with self._cv:
            while True:
                self._prune_locked(time.time())
                if self._pending_count_locked() == 0:
                    return True
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                self._cv.wait(remaining)

    def snapshot(self) -> dict:
        """Return connection, queue and recent-command state for diagnostics."""
        with self._cv:
            self._prune_locked(time.time())
            counts: dict[str, int] = {}
            for command in self._commands.values():
                counts[command["status"]] = counts.get(command["status"], 0) + 1
            return {
                "renderer_connected": self._connected(),
                "state_seq": self._seq,
                "pending": self._pending_count_locked(),
                "counts": counts,
                "commands": [
                    _public(self._commands[command_id])
                    for command_id in self._order[-20:]
                    if command_id in self._commands
                ],
            }

    # ── internals (caller holds the lock) ─────────────────────────

    def _pending_count_locked(self) -> int:
        return sum(
            1
            for command in self._commands.values()
            if command["status"] not in TERMINAL_STATUSES
        )

    def _next_queued_locked(self) -> dict | None:
        for command_id in self._order:
            command = self._commands.get(command_id)
            if command and command["status"] == "queued":
                return command
        return None

    def _prune_locked(self, now: float) -> None:
        """Expire stale commands, requeue abandoned leases, trim history."""
        for command in self._commands.values():
            status = command["status"]
            if status == "queued" and now >= command["_expires_ts"]:
                command["status"] = "expired"
                continue
            if status != "claimed":
                continue
            if now < command["_lease_ts"]:
                continue
            command["attempts"] += 1
            if command["attempts"] >= self.max_attempts:
                command["status"] = "expired"
            else:
                # The renderer likely crashed mid-command: retry once.
                command["status"] = "queued"
                command["claimed_at"] = None
                command["lease_until"] = None
                command["_lease_ts"] = 0.0

        terminal = [
            command_id
            for command_id in self._order
            if self._commands.get(command_id, {}).get("status") in TERMINAL_STATUSES
        ]
        if len(terminal) <= self.history:
            return
        drop = set(terminal[: len(terminal) - self.history])
        for command_id in drop:
            self._commands.pop(command_id, None)
        self._order = [cid for cid in self._order if cid not in drop]


def _public(command: dict) -> dict:
    return {key: value for key, value in command.items() if not key.startswith("_")}


def _reload_scope(value: object) -> str:
    return value if value in {"library", "trash", "inbox", "stats", "all"} else "all"


def _merge_scope(left: str, right: str) -> str:
    if left == right:
        return left
    if "all" in (left, right):
        return "all"
    return right


def _iso(timestamp: float) -> str:
    return datetime.fromtimestamp(timestamp, UTC).isoformat()


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


_bus = UiBus()


def get_bus() -> UiBus:
    return _bus


def reset_bus() -> None:
    """Replace the process-wide bus (tests only)."""
    global _bus
    _bus = UiBus()
