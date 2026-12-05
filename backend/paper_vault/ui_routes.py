"""REST endpoints for the UI presentation channel.

Business writes never go through this module.  It only carries a bounded,
whitelisted set of presentation commands between external clients and the
React renderer, plus the renderer's own state snapshot.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from paper_vault import ui_bus

ui_router = APIRouter(prefix="/api/ui", tags=["ui"])

_VIEWS = {"library", "trash", "calendar", "inbox", "inbox-archived"}
_SIDEBAR_TABS = {
    "abstract",
    "info",
    "edit",
    "files",
    "notes",
    "ai",
    "citations",
    "bibtex",
}
_CLOSE_MODES = {"one", "others", "right", "all"}
_THEMES = {"light", "dark", "system"}
_PREVIEW_POSITIONS = {"right", "bottom"}
_DIALOGS = {
    "add-paper",
    "label-manager",
    "label-create",
    "batch-label",
    "batch-download",
    "about",
    "browser-extension",
    "shortcuts",
    "locate",
    "citation-refresh",
    "reindex",
    "duplicates",
}
_RELOAD_SCOPES = {"library", "trash", "inbox", "stats", "all"}
_TOAST_LEVELS = {"info", "warning", "error"}


class UiStateReport(BaseModel):
    """Renderer snapshot.  Unknown extra keys are ignored by Pydantic."""

    view: str = "library"
    filters: dict[str, Any] = {}
    sort: dict[str, Any] = {}
    selected_key: str | None = None
    checked_keys: list[str] = []
    open_tabs: list[dict[str, Any]] = []
    active_tab: str = "library"
    preview: dict[str, Any] = {}
    theme: str = "system"
    dialogs: list[str] = []
    counts: dict[str, Any] = {}


class CommandRequest(BaseModel):
    id: str | None = None
    type: str
    args: dict[str, Any] = {}
    ttl_ms: int = 30000
    wait_ms: int = 0


class CommandResult(BaseModel):
    ok: bool
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None


@ui_router.get("/state")
def get_ui_state() -> dict:
    state = ui_bus.get_bus().get_state()
    if state is None:
        return {"renderer_connected": False, "seq": 0}
    return state


@ui_router.put("/state")
def report_ui_state(report: UiStateReport) -> dict:
    return ui_bus.get_bus().set_state(report.model_dump())


@ui_router.get("/snapshot")
def ui_snapshot() -> dict:
    """Queue diagnostics for the CLI/MCP and for debugging."""
    return ui_bus.get_bus().snapshot()


@ui_router.post("/commands")
def create_ui_command(req: CommandRequest):
    error = _validate_command(req.type, req.args)
    if error is not None:
        return JSONResponse({"error": error}, status_code=400)

    try:
        command = ui_bus.get_bus().enqueue(
            req.type,
            req.args,
            command_id=req.id,
            ttl_ms=req.ttl_ms,
        )
    except ui_bus.BusyError as exc:
        return JSONResponse({"error": str(exc)}, status_code=429)

    if req.wait_ms > 0:
        command = ui_bus.get_bus().wait_for(command["id"], req.wait_ms) or command
    return command


@ui_router.get("/commands/next")
def next_ui_command(wait: float = Query(20.0, ge=0, le=25)) -> dict:
    """Long-poll for the next command.  Returns ``{"command": null}`` on timeout."""
    return {"command": ui_bus.get_bus().claim(wait)}


@ui_router.get("/commands/{command_id}")
def get_ui_command(command_id: str):
    command = ui_bus.get_bus().get(command_id)
    if command is None:
        return JSONResponse({"error": "Command not found"}, status_code=404)
    return command


@ui_router.post("/commands/{command_id}/result")
def complete_ui_command(command_id: str, body: CommandResult):
    command = ui_bus.get_bus().complete(
        command_id,
        ok=body.ok,
        result=body.result,
        error=body.error,
    )
    if command is None:
        return JSONResponse({"error": "Command not found"}, status_code=404)
    return command


@ui_router.post("/commands/{command_id}/cancel")
def cancel_ui_command(command_id: str):
    command = ui_bus.get_bus().cancel(command_id)
    if command is None:
        return JSONResponse({"error": "Command not found"}, status_code=404)
    return command


@ui_router.get("/idle")
def ui_idle(timeout_ms: int = Query(5000, ge=0, le=30000)) -> dict:
    return {"idle": ui_bus.get_bus().wait_idle(timeout_ms)}


def _validate_command(command_type: str, args: dict[str, Any]) -> str | None:
    """Return a human-readable error, or ``None`` when the command is valid."""
    if command_type == "navigate":
        return _one_of(args, "view", _VIEWS, required=True)

    if command_type == "open_paper":
        error = _non_empty(args, "key", required=True)
        if error:
            return error
        if "sidebar_tab" in args and args["sidebar_tab"] not in _SIDEBAR_TABS:
            return f"sidebar_tab must be one of {sorted(_SIDEBAR_TABS)}"
        return None

    if command_type == "activate_tab":
        return _non_empty(args, "key", required=True)

    if command_type == "close_tabs":
        error = _one_of(args, "mode", _CLOSE_MODES, required=True)
        if error:
            return error
        if args["mode"] != "all":
            return _non_empty(args, "key", required=True)
        return None

    if command_type == "set_filter":
        return _validate_filter(args)

    if command_type == "set_selection":
        return _string_list(args, "keys", required=True)

    if command_type == "set_preview":
        if "visible" in args and not isinstance(args["visible"], bool):
            return "visible must be a boolean"
        if "position" in args and args["position"] not in _PREVIEW_POSITIONS:
            return f"position must be one of {sorted(_PREVIEW_POSITIONS)}"
        return None

    if command_type == "set_theme":
        return _one_of(args, "theme", _THEMES, required=True)

    if command_type == "show_dialog":
        return _one_of(args, "name", _DIALOGS, required=True)

    if command_type == "toast":
        error = _non_empty(args, "message", required=True)
        if error:
            return error
        if "level" in args and args["level"] not in _TOAST_LEVELS:
            return f"level must be one of {sorted(_TOAST_LEVELS)}"
        return None

    if command_type == "reload":
        if "scope" in args and args["scope"] not in _RELOAD_SCOPES:
            return f"scope must be one of {sorted(_RELOAD_SCOPES)}"
        return None

    if command_type in {"capture", "focus_window"}:
        return None

    return f"Unknown UI command type: {command_type!r}"


def _validate_filter(args: dict[str, Any]) -> str | None:
    error = _string_list(args, "labels", required=False)
    if error:
        return error
    for key in (
        "year",
        "type",
        "preset",
        "query",
        "date_from",
        "date_to",
        "sort_by",
        "sort_dir",
    ):
        if key in args and args[key] is not None and not isinstance(args[key], str):
            return f"{key} must be a string or null"
    if "label_include_sub" in args and not isinstance(
        args["label_include_sub"], bool
    ):
        return "label_include_sub must be a boolean"
    return None


def _one_of(
    args: dict[str, Any],
    key: str,
    allowed: set[str],
    *,
    required: bool,
) -> str | None:
    value = args.get(key)
    if value is None:
        return f"{key} is required" if required else None
    if value not in allowed:
        return f"{key} must be one of {sorted(allowed)}"
    return None


def _non_empty(args: dict[str, Any], key: str, *, required: bool) -> str | None:
    value = args.get(key)
    if value is None:
        return f"{key} is required" if required else None
    if not isinstance(value, str) or not value.strip():
        return f"{key} must be a non-empty string"
    return None


def _string_list(
    args: dict[str, Any], key: str, *, required: bool
) -> str | None:
    value = args.get(key)
    if value is None:
        return f"{key} is required" if required else None
    if not isinstance(value, list) or not all(
        isinstance(item, str) for item in value
    ):
        return f"{key} must be a list of strings"
    return None
