"""Standard-library REST client shared by the CLI and the MCP server.

The client deliberately has no third-party dependency: the CLI must work in a
plain ``uv sync`` environment.  Every call carries the per-launch
``X-Paper-Vault-Token`` when one was discovered.
"""

from __future__ import annotations

import json
import secrets
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen

from paper_vault.authors import first_author_family
from paper_vault.instance import TOKEN_HEADER
from paper_vault.repository import build_key


class ApiError(RuntimeError):
    """A REST call failed with a mapped, agent-friendly error code."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        status: int | None = None,
        details: dict | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.details = details or {}


class PaperVaultClient:
    """Thin HTTP client for the Paper Vault REST API."""

    def __init__(
        self,
        api_url: str,
        api_token: str | None = None,
        *,
        timeout: float = 30.0,
    ) -> None:
        base = api_url.strip().rstrip("/")
        if base.endswith("/api"):
            base = base[: -len("/api")]
        self.api_url = base
        self.api_token = api_token
        self.timeout = timeout

    # ── transport ─────────────────────────────────────────────────

    def _url(self, path: str, params: dict | None = None) -> str:
        url = f"{self.api_url}{path}"
        query = _encode_params(params or {})
        return f"{url}?{query}" if query else url

    def _raw(
        self,
        method: str,
        path: str,
        *,
        params: dict | None = None,
        json_body: Any = None,
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> tuple[bytes, Any]:
        headers = {"Accept": "application/json"}
        if self.api_token:
            headers[TOKEN_HEADER] = self.api_token
        if json_body is not None:
            body = json.dumps(json_body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif content_type:
            headers["Content-Type"] = content_type

        request = Request(
            self._url(path, params),
            data=body,
            headers=headers,
            method=method,
        )
        try:
            with urlopen(request, timeout=self.timeout) as response:
                return response.read(), response.headers
        except HTTPError as exc:
            raw = exc.read()
            raise _api_error(exc.code, raw) from None
        except (URLError, TimeoutError, OSError) as exc:
            raise ApiError(
                "unavailable",
                f"Cannot reach Paper Vault at {self.api_url}: {exc}",
            ) from None

    def _json(self, method: str, path: str, **kwargs: Any) -> Any:
        raw, _headers = self._raw(method, path, **kwargs)
        if not raw:
            return None
        try:
            return json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ApiError(
                "internal",
                f"Invalid JSON from {path}: {exc}",
                details={"body": raw[:500].decode("utf-8", "replace")},
            ) from None

    def get(self, path: str, params: dict | None = None) -> Any:
        return self._json("GET", path, params=params)

    def post(self, path: str, json_body: Any = None) -> Any:
        return self._json("POST", path, json_body=json_body)

    def put(self, path: str, json_body: Any = None) -> Any:
        return self._json("PUT", path, json_body=json_body)

    def delete(self, path: str, params: dict | None = None) -> Any:
        return self._json("DELETE", path, params=params)

    # ── papers ────────────────────────────────────────────────────

    def list_papers(self, **params: Any) -> dict:
        return self.get("/api/papers", params=params)

    def get_paper(self, key: str) -> dict:
        return self.get(f"/api/papers/{_key(key)}")

    def lookup(self, identifier: str) -> dict:
        return self.post("/api/papers/lookup", {"id": identifier})

    def create_paper(
        self,
        *,
        key: str | None = None,
        entry_type: str = "article",
        fields: dict | None = None,
        raw_bib: str | None = None,
        download_pdf: bool = False,
        authors: list | None = None,
        urls: list[str] | None = None,
    ) -> dict:
        fields = dict(fields or {})
        if not key and fields:
            key = build_key(
                first_author_family(fields.get("author", "")),
                str(fields.get("year", "")),
                fields.get("title", ""),
            )
        payload: dict[str, Any] = {
            "key": key,
            "entry_type": entry_type,
            "fields": fields,
            "raw_bib": raw_bib or "",
            "download_pdf": download_pdf,
        }
        if authors is not None:
            payload["authors"] = authors
        if urls is not None:
            payload["urls"] = urls
        return self.post("/api/papers", payload)

    def update_paper(
        self,
        key: str,
        *,
        fields: dict | None = None,
        entry_type: str | None = None,
        authors: list | None = None,
        urls: list[str] | None = None,
    ) -> dict:
        payload: dict[str, Any] = {}
        if fields is not None:
            payload["fields"] = fields
        if entry_type is not None:
            payload["entry_type"] = entry_type
        if authors is not None:
            payload["authors"] = authors
        if urls is not None:
            payload["urls"] = urls
        return self.put(f"/api/papers/{_key(key)}", payload)

    def import_pdf(self, path: str | Path) -> dict:
        file_path = Path(path)
        body, content_type = _multipart(
            {}, "file", file_path.name, file_path.read_bytes()
        )
        return self._json(
            "POST",
            "/api/papers/import-pdf",
            body=body,
            content_type=content_type,
        )

    def download_pdf(self, key: str) -> dict:
        raw, headers = self._raw("POST", f"/api/papers/{_key(key)}/download")
        content_type = headers.get("Content-Type", "")
        if "application/pdf" in content_type:
            return {
                "status": "ok",
                "downloaded": True,
                "bytes": len(raw),
                "content_type": content_type,
            }
        return json.loads(raw) if raw else {"status": "ok"}

    def download_pdf_bytes(self, key: str) -> bytes:
        raw, headers = self._raw("POST", f"/api/papers/{_key(key)}/download")
        if "application/pdf" not in headers.get("Content-Type", ""):
            raise ApiError(
                "not_found",
                f"No local PDF for {key}",
                details={"response": _decode(raw)},
            )
        return raw

    def batch_download(self, keys: list[str]) -> dict:
        return self.post("/api/papers/batch-download", {"keys": keys})

    def touch_paper(self, key: str) -> dict:
        return self.post(f"/api/papers/{_key(key)}/touch")

    def paper_position(
        self, key: str, *, sort_by: str | None = None, sort_dir: str | None = None
    ) -> dict:
        return self.get(
            "/api/papers/position",
            {"key": key, "sort_by": sort_by, "sort_dir": sort_dir},
        )

    def calendar(self, **params: Any) -> dict:
        return self.get("/api/papers/calendar", params=params)

    def stats(self) -> dict:
        return self.get("/api/stats")

    # ── trash ─────────────────────────────────────────────────────

    def trash_paper(self, key: str) -> dict:
        return self.post(f"/api/papers/{_key(key)}/trash")

    def list_trash(self) -> list:
        return self.get("/api/trash")

    def restore_paper(self, key: str) -> dict:
        return self.post(f"/api/trash/{_key(key)}/restore")

    def delete_paper(self, key: str) -> dict:
        return self.delete(f"/api/trash/{_key(key)}")

    def empty_trash(self) -> dict:
        return self.post("/api/trash/empty")

    def trash_stats(self) -> dict:
        return self.get("/api/trash/stats")

    # ── labels and stars ──────────────────────────────────────────

    def list_labels(self) -> list:
        return self.get("/api/labels")

    def create_label(self, name: str) -> dict:
        return self.post("/api/labels", {"name": name})

    def rename_label(self, name: str, new_name: str) -> dict:
        return self.post("/api/labels/rename", {"name": name, "new_name": new_name})

    def set_label_color(
        self, name: str, color: str | None, target: str = "badge"
    ) -> dict:
        """Set a label colour; ``target`` is ``"badge"`` or ``"text"``."""
        return self.post(
            "/api/labels/color", {"name": name, "color": color, "target": target}
        )

    def delete_label(self, name: str) -> dict:
        return self.post("/api/labels/delete", {"name": name})

    def add_label(self, key: str, label: str) -> dict:
        return self.post(f"/api/papers/{_key(key)}/labels", {"label": label})

    def remove_label(self, key: str, label: str) -> dict:
        return self.post(
            f"/api/papers/{_key(key)}/labels/remove", {"label": label}
        )

    def batch_labels(self, operations: list[dict]) -> dict:
        return self.post("/api/papers/labels/batch", {"operations": operations})

    def set_star(self, key: str, color: str) -> dict:
        return self.post(f"/api/papers/{_key(key)}/star", {"color": color})

    def remove_star(self, key: str) -> dict:
        return self.delete(f"/api/papers/{_key(key)}/star")

    # ── notes ─────────────────────────────────────────────────────

    def get_notes(self, key: str) -> dict:
        return self.get(f"/api/papers/{_key(key)}/notes")

    def set_notes(self, key: str, content: str) -> dict:
        return self.put(f"/api/papers/{_key(key)}/notes", {"content": content})

    def get_inbox_note(self, key: str) -> dict:
        return self.get(f"/api/papers/{_key(key)}/inbox-note")

    def set_inbox_note(self, key: str, content: str) -> dict:
        return self.put(f"/api/papers/{_key(key)}/inbox-note", {"content": content})

    # ── files and annotations ─────────────────────────────────────

    def list_files(self, key: str) -> list:
        return self.get(f"/api/papers/{_key(key)}/files")

    def resources(self, key: str) -> dict:
        return self.get(f"/api/papers/{_key(key)}/resources")

    def pdf_text(
        self,
        key: str,
        *,
        max_chars: int = 8000,
        pages: str | None = None,
    ) -> dict:
        """Return extracted PDF text; ``pages`` is a 1-based range spec."""
        params: dict[str, Any] = {"max_chars": max_chars}
        if pages:
            params["pages"] = pages
        return self.get(f"/api/papers/{_key(key)}/pdf-text", params=params)

    def upload_file(
        self,
        key: str,
        path: str | Path,
        *,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        file_path = Path(path)
        fields = {}
        if display_name is not None:
            fields["display_name"] = display_name
        if description is not None:
            fields["description"] = description
        body, content_type = _multipart(
            fields, "file", file_path.name, file_path.read_bytes()
        )
        return self._json(
            "POST",
            f"/api/papers/{_key(key)}/files",
            body=body,
            content_type=content_type,
        )

    def update_file(
        self,
        key: str,
        filename: str,
        *,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        payload: dict[str, Any] = {}
        if display_name is not None:
            payload["display_name"] = display_name
        if description is not None:
            payload["description"] = description
        return self.put(
            f"/api/papers/{_key(key)}/files/{_file(filename)}", payload
        )

    def reorder_files(self, key: str, names: list[str]) -> dict:
        return self.put(
            f"/api/papers/{_key(key)}/files/reorder",
            {"ordered_names": names},
        )

    def delete_file(self, key: str, filename: str) -> dict:
        return self.delete(f"/api/papers/{_key(key)}/files/{_file(filename)}")

    def get_annotations(self, key: str, filename: str) -> dict:
        return self.get(f"/api/annotations/{_key(key)}/{_file(filename)}")

    def save_annotations(self, key: str, filename: str, data: dict) -> dict:
        return self.put(f"/api/annotations/{_key(key)}/{_file(filename)}", data)

    def delete_annotations(self, key: str, filename: str) -> dict:
        return self.delete(f"/api/annotations/{_key(key)}/{_file(filename)}")

    # ── AI ────────────────────────────────────────────────────────

    def ai_config(self) -> dict:
        return self.get("/api/ai/config")

    def _paper_context(self, key: str) -> tuple[str, str]:
        paper = self.get_paper(key)
        return paper.get("title", ""), paper.get("abstract", "") or ""

    def ai_translate(self, key: str, target_lang: str = "zh") -> dict:
        title, abstract = self._paper_context(key)
        return self.post(
            "/api/ai/translate",
            {
                "key": key,
                "title": title,
                "abstract": abstract,
                "target_lang": target_lang,
            },
        )

    def ai_translate_text(self, text: str, target_lang: str = "Chinese") -> dict:
        return self.post(
            "/api/ai/translate-text",
            {"text": text, "target_lang": target_lang},
        )

    def ai_translate_batch(self, keys: list[str], target_lang: str = "zh") -> dict:
        return self.post(
            "/api/ai/translate-batch",
            {"keys": keys, "target_lang": target_lang},
        )

    def ai_summarize(
        self,
        key: str,
        *,
        title: str | None = None,
        abstract: str | None = None,
        content: str | None = None,
    ) -> dict:
        ctx_title, ctx_abstract = self._paper_context(key)
        return self.post(
            "/api/ai/summarize",
            {
                "key": key,
                "title": title or ctx_title,
                "abstract": abstract if abstract is not None else ctx_abstract,
                "content": content or "",
            },
        )

    def ai_interpret(
        self,
        key: str,
        *,
        title: str | None = None,
        abstract: str | None = None,
        detail: str = "standard",
    ) -> dict:
        ctx_title, ctx_abstract = self._paper_context(key)
        return self.post(
            "/api/ai/interpret",
            {
                "key": key,
                "title": title or ctx_title,
                "abstract": abstract if abstract is not None else ctx_abstract,
                "detail": detail,
            },
        )

    def ai_chat(
        self,
        key: str,
        question: str,
        *,
        title: str | None = None,
        abstract: str | None = None,
        history: list[dict] | None = None,
        mode: str = "free",
        strict: bool = False,
        attached_text: str = "",
        images: list[dict] | None = None,
        style_examples: list[str] | None = None,
        constraints: str = "",
    ) -> dict:
        ctx_title, ctx_abstract = self._paper_context(key)
        return self.post(
            "/api/ai/chat",
            {
                "key": key,
                "title": title or ctx_title,
                "abstract": abstract if abstract is not None else ctx_abstract,
                "history": history or [],
                "question": question,
                "mode": mode,
                "strict": strict,
                "attached_text": attached_text,
                "images": images or [],
                "style_examples": style_examples or [],
                "constraints": constraints,
            },
        )

    def get_ai_data(self, key: str) -> dict:
        return self.get(f"/api/ai/data/{_key(key)}")

    def pdf_note_create(
        self, key: str, page: int, selected_text: str, translated_text: str
    ) -> dict:
        return self.post(
            "/api/ai/pdf-note",
            {
                "key": key,
                "pageNumber": page,
                "selectedText": selected_text,
                "translatedText": translated_text,
            },
        )

    def pdf_note_delete(self, key: str, note_id: str) -> dict:
        return self.post(
            "/api/ai/pdf-note/delete", {"key": key, "noteId": note_id}
        )

    def pdf_note_update(self, key: str, note_id: str, translated_text: str) -> dict:
        return self.post(
            "/api/ai/pdf-note/update",
            {
                "key": key,
                "noteId": note_id,
                "translatedText": translated_text,
            },
        )

    # ── inbox ─────────────────────────────────────────────────────

    def inbox_stats(self) -> dict:
        return self.get("/api/inbox/stats")

    def inbox_list(
        self,
        *,
        status: str = "all",
        query: str = "",
        limit: int = 200,
        offset: int = 0,
        archived: str = "",
        sort_by: str = "default",
    ) -> dict:
        return self.get(
            "/api/inbox/entries",
            {
                "status": status,
                "query": query,
                "limit": limit,
                "offset": offset,
                "archived": archived,
                "sort_by": sort_by,
            },
        )

    def inbox_get(self, entry_id: int) -> dict:
        return self.get(f"/api/inbox/entries/{entry_id}")

    def inbox_mark_read(self, entry_id: int, read: bool = True) -> dict:
        action = "mark-read" if read else "restore"
        return self.post(f"/api/inbox/entries/{entry_id}/{action}")

    def inbox_archive(self, entry_id: int, archived: bool = True) -> dict:
        action = "archive" if archived else "unarchive"
        return self.post(f"/api/inbox/entries/{entry_id}/{action}")

    def inbox_get_labels(self, entry_id: int) -> dict:
        return self.get(f"/api/inbox/entries/{entry_id}/labels")

    def inbox_set_labels(self, entry_id: int, labels: list[str]) -> dict:
        return self.put(
            f"/api/inbox/entries/{entry_id}/labels", {"labels": labels}
        )

    def inbox_translate_title(self, entry_id: int, title: str) -> dict:
        return self.post(
            f"/api/inbox/entries/{entry_id}/translate-title", {"title": title}
        )

    def inbox_translate_abstract(self, entry_id: int, abstract: str) -> dict:
        return self.post(
            f"/api/inbox/entries/{entry_id}/translate-abstract",
            {"abstract": abstract},
        )

    def inbox_add_to_library(self, entry_id: int, note: str = "") -> dict:
        return self.post(
            f"/api/inbox/entries/{entry_id}/add-to-library", {"note": note}
        )

    def inbox_rules(self) -> dict:
        return self.get("/api/inbox/rules")

    def inbox_rule_create(
        self, rule_type: str, value: str, label_name: str = "", memo: str = ""
    ) -> dict:
        return self.post(
            "/api/inbox/rules",
            {
                "type": rule_type,
                "value": value,
                "label_name": label_name,
                "memo": memo,
            },
        )

    def inbox_rule_update(
        self,
        rule_id: int,
        rule_type: str,
        value: str,
        label_name: str = "",
        memo: str = "",
    ) -> dict:
        return self.put(
            f"/api/inbox/rules/{rule_id}",
            {
                "type": rule_type,
                "value": value,
                "label_name": label_name,
                "memo": memo,
            },
        )

    def inbox_rule_delete(self, rule_id: int) -> dict:
        return self.delete(f"/api/inbox/rules/{rule_id}")

    def inbox_fetch(
        self,
        *,
        since_days: int | None = 3,
        date_from: str | None = None,
        date_to: str | None = None,
        rule_ids: list[int] | None = None,
        force_rescan: bool = False,
    ) -> dict:
        return self.post(
            "/api/inbox/fetch",
            {
                "since_days": since_days,
                "date_from": date_from,
                "date_to": date_to,
                "rule_ids": rule_ids,
                "force_rescan": force_rescan,
            },
        )

    def inbox_fetch_progress(self, task_id: str) -> dict:
        return self.get(f"/api/inbox/fetch-progress/{task_id}")

    def inbox_fetch_cancel(self, task_id: str) -> dict:
        return self.post(f"/api/inbox/fetch-cancel/{task_id}")

    def inbox_fetch_cleanup(self, task_id: str) -> dict:
        return self.post(f"/api/inbox/fetch-cleanup/{task_id}")

    def inbox_scan_records(self) -> list:
        return self.get("/api/inbox/scan-records")

    # ── citations ─────────────────────────────────────────────────

    def citations_get(self, key: str) -> dict:
        return self.get(f"/api/citations/{_key(key)}")

    def citations_refresh(self, key: str) -> dict:
        return self.post(f"/api/citations/{_key(key)}/refresh")

    def citations_refresh_all(self, force: bool = False) -> dict:
        return self.post("/api/citations/refresh-all", None) if not force else self._json(
            "POST", "/api/citations/refresh-all", params={"force": True}
        )

    def citations_progress(self) -> dict:
        return self.get("/api/citations/refresh-all/progress")

    def citations_cancel(self) -> dict:
        return self.post("/api/citations/refresh-all/cancel")

    def citations_stats(self) -> dict:
        return self.get("/api/citations/stats")

    def citations_locate(
        self, *, pmid: str | None = None, doi: str | None = None
    ) -> dict:
        return self.get("/api/citations/locate", {"pmid": pmid, "doi": doi})

    # ── duplicates ────────────────────────────────────────────────

    def duplicates_scan(self, include_dismissed: bool = False) -> dict:
        return self.get(
            "/api/papers/duplicates",
            {"include_dismissed": include_dismissed},
        )

    def duplicates_verify(self, keys: list[str]) -> dict:
        return self.post("/api/papers/duplicates/verify", {"keys": keys})

    def duplicates_plan(self, keys: list[str]) -> dict:
        return self.post("/api/papers/duplicates/plan", {"keys": keys})

    def duplicates_merge(self, payload: dict) -> dict:
        return self.post("/api/papers/duplicates/merge", payload)

    def duplicates_merge_batch(self, groups: list[list[str]]) -> dict:
        return self.post(
            "/api/papers/duplicates/merge-batch", {"groups": groups}
        )

    def duplicates_dismiss(self, keys: list[str]) -> dict:
        return self.post("/api/papers/duplicates/dismiss", {"keys": keys})

    def duplicates_undismiss(self, keys: list[str]) -> dict:
        return self.post("/api/papers/duplicates/undismiss", {"keys": keys})

    def duplicates_apply_correction(
        self, key: str, field: str, value: str
    ) -> dict:
        return self.post(
            "/api/papers/duplicates/verify/apply",
            {"key": key, "field": field, "value": value},
        )

    # ── config and index ──────────────────────────────────────────

    def get_config(self) -> dict:
        return self.get("/api/config")

    def set_pubmed_dir(self, path: str) -> dict:
        return self.post("/api/config/pubmed-data-dir", {"pubmed_data_dir": path})

    def set_inbox_max_age(self, years: int) -> dict:
        return self.post("/api/config/inbox-max-age", {"max_age_years": years})

    def reindex(self) -> dict:
        return self.post("/api/reindex")

    def reindex_progress(self) -> dict:
        return self.get("/api/reindex/progress")

    def page_extract(self, url: str) -> dict:
        return self.post("/api/pages/extract", {"url": url})

    # ── UI presentation channel ───────────────────────────────────

    def ui_state(self) -> dict:
        return self.get("/api/ui/state")

    def ui_snapshot(self) -> dict:
        return self.get("/api/ui/snapshot")

    def ui_report_state(self, state: dict) -> dict:
        return self.put("/api/ui/state", state)

    def ui_command(
        self,
        command_type: str,
        args: dict | None = None,
        *,
        wait_ms: int = 0,
        ttl_ms: int = 30000,
        command_id: str | None = None,
    ) -> dict:
        payload: dict[str, Any] = {
            "type": command_type,
            "args": args or {},
            "ttl_ms": ttl_ms,
            "wait_ms": wait_ms,
        }
        if command_id:
            payload["id"] = command_id
        return self.post("/api/ui/commands", payload)

    def ui_next_command(self, wait: float = 20.0) -> dict | None:
        return self.get("/api/ui/commands/next", {"wait": wait}).get("command")

    def ui_get_command(self, command_id: str) -> dict:
        return self.get(f"/api/ui/commands/{_key(command_id)}")

    def ui_complete_command(
        self,
        command_id: str,
        *,
        ok: bool,
        result: dict | None = None,
        error: dict | None = None,
    ) -> dict:
        return self.post(
            f"/api/ui/commands/{_key(command_id)}/result",
            {"ok": ok, "result": result, "error": error},
        )

    def ui_cancel_command(self, command_id: str) -> dict:
        return self.post(f"/api/ui/commands/{_key(command_id)}/cancel")

    def ui_wait_idle(self, timeout_ms: int = 5000) -> dict:
        return self.get("/api/ui/idle", {"timeout_ms": timeout_ms})

    def ui_screenshot(self, timeout_ms: int = 10000) -> dict:
        """Run the capture command and return its image payload."""
        command = self.ui_command("capture", wait_ms=timeout_ms)
        if command.get("status") != "done":
            raise ApiError(
                "unavailable",
                f"Screenshot command did not complete ({command.get('status')})",
                details={"command": command},
            )
        result = command.get("result") or {}
        if not result.get("data_base64"):
            raise ApiError(
                "unavailable",
                "Renderer did not return image data",
                details={"command": command},
            )
        return result


def _api_error(status: int, raw: bytes) -> ApiError:
    payload: dict[str, Any] = {}
    try:
        decoded = json.loads(raw) if raw else {}
        if isinstance(decoded, dict):
            payload = decoded
    except json.JSONDecodeError:
        pass

    message = payload.get("error") or f"HTTP {status}"
    if not isinstance(message, str):
        message = str(message)
    return ApiError(
        _error_code(status),
        message,
        status=status,
        details=payload if len(payload) > 1 else {},
    )


def _error_code(status: int) -> str:
    if status in (400, 422):
        return "invalid_argument"
    if status in (401, 403):
        return "unauthorized"
    if status == 404:
        return "not_found"
    if status == 409:
        return "conflict"
    if status == 429:
        return "busy"
    if status >= 500:
        return "internal"
    return "http_error"


def _encode_params(params: dict) -> str:
    encoded: dict[str, str] = {}
    for key, value in params.items():
        if value is None:
            continue
        if isinstance(value, bool):
            encoded[key] = "true" if value else "false"
        elif isinstance(value, (list, tuple)):
            encoded[key] = ",".join(str(item) for item in value)
        else:
            encoded[key] = str(value)
    return urlencode(encoded)


def _key(value: str) -> str:
    return quote(value, safe="")


def _file(value: str) -> str:
    return quote(value, safe="/")


def _multipart(
    fields: dict[str, str],
    file_field: str,
    filename: str,
    data: bytes,
) -> tuple[bytes, str]:
    boundary = f"----PaperVault{secrets.token_hex(16)}"
    chunks: list[bytes] = []
    for name, value in fields.items():
        if value is None:
            continue
        chunks.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n"
            ).encode()
        )
    safe_name = filename.replace('"', "%22").replace("\r", "").replace("\n", "")
    chunks.append(
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{file_field}"; '
            f'filename="{safe_name}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
    )
    chunks.append(data)
    chunks.append(f"\r\n--{boundary}--\r\n".encode())
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _decode(raw: bytes) -> str:
    return raw[:1000].decode("utf-8", "replace")
