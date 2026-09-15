"""Thread-safe progress tracker for long-running background tasks.

Shared by the search-index rebuild (`db_index`) and the citation-graph batch
refresh (`citations`); both expose the same snapshot shape to the frontend
poll endpoints.  Extracted from `db_index` when a second task needed it.
"""

from __future__ import annotations

import threading
import time


class TaskProgress:
    """Thread-safe progress tracker (status: idle | building | ready | error)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.status = "idle"  # idle | building | ready | error
        self.total = 0
        self.current = 0
        self.phase = ""
        self.error: str | None = None
        self.started_at: float | None = None
        self.elapsed: float = 0.0

    def snapshot(self) -> dict:
        with self._lock:
            pct = round(self.current / self.total * 100, 1) if self.total > 0 else 0.0
            return {
                "status": self.status,
                "total": self.total,
                "current": self.current,
                "percent": pct,
                "phase": self.phase,
                "error": self.error,
                "elapsed": round(self.elapsed, 1),
            }

    def _update(self, status=None, total=None, current=None, phase=None):
        with self._lock:
            if status is not None:
                self.status = status
            if total is not None:
                self.total = total
            if current is not None:
                self.current = current
            if phase is not None:
                self.phase = phase
            if self.started_at is not None:
                self.elapsed = time.time() - self.started_at

    def reset(self) -> None:
        """Reset progress to idle, clearing any previous state."""
        with self._lock:
            self.status = "idle"
            self.total = 0
            self.current = 0
            self.phase = ""
            self.error = None
            self.started_at = None
            self.elapsed = 0.0

    def start(self, total: int) -> None:
        with self._lock:
            self.status = "building"
            self.total = total
            self.current = 0
            self.phase = "scanning"
            self.error = None
            self.started_at = time.time()
            self.elapsed = 0.0

    def advance(self, n: int = 1) -> None:
        self._update(current=self.current + n)

    def set_phase(self, phase: str) -> None:
        """Update the human-readable phase text (e.g. the current paper key)."""
        self._update(phase=phase)

    def finish(self) -> None:
        self._update(status="ready", current=self.total, phase="done")

    def stop(self, phase: str = "cancelled") -> None:
        """Mark the task finished early, keeping the progress reached so far."""
        self._update(status="ready", phase=phase)

    def fail(self, msg: str) -> None:
        with self._lock:
            self.status = "error"
            self.error = msg
            if self.started_at is not None:
                self.elapsed = time.time() - self.started_at
