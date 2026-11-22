"""Configuration REST endpoints.

Extracted from ``api.py`` as part of the domain split. ``LOCAL_DATA_DIR`` is
read lazily from ``paper_vault.api`` so tests can patch it and so importing
this module cannot create a cycle with ``api.py`` (which includes the router).
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from paper_vault import __version__
from paper_vault.config import find_config_file
from paper_vault.file_io import write_json

config_router = APIRouter(prefix="/api", tags=["config"])


@config_router.get("/config")
def get_config():
    from paper_vault.api import LOCAL_DATA_DIR

    pubmed_dir = ""
    max_age_years = 3
    config_path = find_config_file()
    if config_path and config_path.exists():
        try:
            raw = json.loads(config_path.read_text(encoding="utf-8"))
            pubmed_dir = (raw.get("pubmed_data_dir") or "").strip()
            inbox_cfg = raw.get("inbox") or {}
            try:
                max_age_years = int(inbox_cfg.get("max_age_years", 3))
            except (TypeError, ValueError):
                max_age_years = 3
            if max_age_years < 0:
                max_age_years = 0
        except (json.JSONDecodeError, OSError):
            pass
    return {
        "localDataDir": LOCAL_DATA_DIR,
        "localDataDirHost": str(Path(LOCAL_DATA_DIR).resolve()) if LOCAL_DATA_DIR else "",
        "canOpenFolder": bool(LOCAL_DATA_DIR),
        "version": __version__,
        "pubmedDataDir": pubmed_dir,
        "inboxMaxAgeYears": max_age_years,
    }


def _load_config_for_write(config_path: Path):
    """Read ``config.json`` for a mutating update.

    Returns ``(raw, None)`` on success or ``(None, error_response)`` on
    failure.  A read failure aborts the write: starting from ``{}`` would
    silently erase unrelated keys such as ``deepseek.api_key``.
    """
    try:
        raw = (
            json.loads(config_path.read_text(encoding="utf-8"))
            if config_path.exists()
            else {}
        )
        if not isinstance(raw, dict):
            raise ValueError("config.json must contain a JSON object")
    except (json.JSONDecodeError, OSError, ValueError) as exc:
        return None, JSONResponse(
            {"error": f"Cannot read config.json: {exc}"}, status_code=500
        )
    return raw, None


@config_router.post("/config/pubmed-data-dir")
def set_pubmed_data_dir(data: dict):
    """Set pubmed_data_dir in config.json."""
    config_path = find_config_file()
    if config_path is None:
        return JSONResponse({"error": "Config file not found"}, status_code=400)
    raw, error = _load_config_for_write(config_path)
    if error is not None:
        return error

    new_dir = (data.get("pubmed_data_dir") or "").strip()
    raw["pubmed_data_dir"] = new_dir
    if not write_json(config_path, raw, mode=0o600):
        return JSONResponse({"error": "Failed to write config.json"}, status_code=500)
    return {"success": True, "pubmed_data_dir": new_dir}


@config_router.post("/config/inbox-max-age")
def set_inbox_max_age(data: dict):
    """Set inbox.max_age_years in config.json (0 = no age limit)."""
    config_path = find_config_file()
    if config_path is None:
        return JSONResponse({"error": "Config file not found"}, status_code=400)
    raw, error = _load_config_for_write(config_path)
    if error is not None:
        return error

    try:
        years = max(0, int(data.get("max_age_years", 3)))
    except (TypeError, ValueError):
        return JSONResponse(
            {"error": "max_age_years must be a non-negative integer"}, status_code=400
        )
    inbox_cfg = dict(raw.get("inbox") or {})
    inbox_cfg["max_age_years"] = years
    raw["inbox"] = inbox_cfg
    if not write_json(config_path, raw, mode=0o600):
        return JSONResponse({"error": "Failed to write config.json"}, status_code=500)
    return {"success": True, "max_age_years": years}
