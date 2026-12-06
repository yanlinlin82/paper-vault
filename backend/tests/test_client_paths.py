# ruff: noqa: E501 - the endpoint matrix is a wide data table.
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qsl, urlsplit

import pytest

from paper_vault.client import PaperVaultClient


class Handler(BaseHTTPRequestHandler):
    def _handle(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length) if length else b""
        parsed = urlsplit(self.path)
        self.server.records.append(
            {
                "method": self.command,
                "path": parsed.path,
                "query": dict(parse_qsl(parsed.query)),
                "body": body,
                "content_type": self.headers.get("Content-Type", ""),
            }
        )

        if parsed.path == "/api/papers/k" and self.command == "GET":
            return self._json(200, {"title": "T", "abstract": "A"})
        if parsed.path == "/api/papers/pdfkey/download":
            data = b"%PDF-1.4"
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if parsed.path == "/api/ui/commands/next":
            return self._json(200, {"command": None})
        if parsed.path == "/api/ui/commands" and self.command == "POST":
            return self._json(
                200,
                {
                    "id": "c",
                    "status": "done",
                    "result": {"data_base64": "cG5n", "mime": "image/png"},
                },
            )
        return self._json(200, {"status": "ok"})

    do_GET = _handle
    do_POST = _handle
    do_PUT = _handle
    do_DELETE = _handle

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
def server():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    httpd.records = []
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield SimpleNamespace(
            url=f"http://127.0.0.1:{httpd.server_address[1]}",
            records=httpd.records,
        )
    finally:
        httpd.shutdown()
        httpd.server_close()


def _cases(tmp_path):
    file = tmp_path / "f.pdf"
    file.write_bytes(b"%PDF-1.4")
    return [
        ("list_papers", lambda c: c.list_papers(query="x"), "GET", "/api/papers", {"query": "x"}, False),
        ("get_paper", lambda c: c.get_paper("k"), "GET", "/api/papers/k", {}, False),
        ("lookup", lambda c: c.lookup("10.1/x"), "POST", "/api/papers/lookup", {}, False),
        (
            "create_paper",
            lambda c: c.create_paper(fields={"title": "T", "author": "A", "year": "2024"}),
            "POST",
            "/api/papers",
            {},
            False,
        ),
        ("update_paper", lambda c: c.update_paper("k", fields={"title": "T"}), "PUT", "/api/papers/k", {}, False),
        ("import_pdf", lambda c: c.import_pdf(file), "POST", "/api/papers/import-pdf", {}, True),
        ("download_pdf", lambda c: c.download_pdf("k"), "POST", "/api/papers/k/download", {}, False),
        ("batch_download", lambda c: c.batch_download(["k"]), "POST", "/api/papers/batch-download", {}, False),
        ("touch_paper", lambda c: c.touch_paper("k"), "POST", "/api/papers/k/touch", {}, False),
        ("paper_position", lambda c: c.paper_position("k"), "GET", "/api/papers/position", {"key": "k"}, False),
        ("calendar", lambda c: c.calendar(year=2024), "GET", "/api/papers/calendar", {"year": "2024"}, False),
        ("stats", lambda c: c.stats(), "GET", "/api/stats", {}, False),
        ("trash_paper", lambda c: c.trash_paper("k"), "POST", "/api/papers/k/trash", {}, False),
        ("list_trash", lambda c: c.list_trash(), "GET", "/api/trash", {}, False),
        ("restore_paper", lambda c: c.restore_paper("k"), "POST", "/api/trash/k/restore", {}, False),
        ("delete_paper", lambda c: c.delete_paper("k"), "DELETE", "/api/trash/k", {}, False),
        ("empty_trash", lambda c: c.empty_trash(), "POST", "/api/trash/empty", {}, False),
        ("trash_stats", lambda c: c.trash_stats(), "GET", "/api/trash/stats", {}, False),
        ("list_labels", lambda c: c.list_labels(), "GET", "/api/labels", {}, False),
        ("create_label", lambda c: c.create_label("L"), "POST", "/api/labels", {}, False),
        ("rename_label", lambda c: c.rename_label("L", "M"), "POST", "/api/labels/rename", {}, False),
        ("set_label_color", lambda c: c.set_label_color("L", "#fff"), "POST", "/api/labels/color", {}, False),
        ("delete_label", lambda c: c.delete_label("L"), "POST", "/api/labels/delete", {}, False),
        ("add_label", lambda c: c.add_label("k", "L"), "POST", "/api/papers/k/labels", {}, False),
        ("remove_label", lambda c: c.remove_label("k", "L"), "POST", "/api/papers/k/labels/remove", {}, False),
        ("batch_labels", lambda c: c.batch_labels([{"key": "k", "label": "L", "action": "add"}]), "POST", "/api/papers/labels/batch", {}, False),
        ("set_star", lambda c: c.set_star("k", "yellow"), "POST", "/api/papers/k/star", {}, False),
        ("remove_star", lambda c: c.remove_star("k"), "DELETE", "/api/papers/k/star", {}, False),
        ("get_notes", lambda c: c.get_notes("k"), "GET", "/api/papers/k/notes", {}, False),
        ("set_notes", lambda c: c.set_notes("k", "x"), "PUT", "/api/papers/k/notes", {}, False),
        ("get_inbox_note", lambda c: c.get_inbox_note("k"), "GET", "/api/papers/k/inbox-note", {}, False),
        ("set_inbox_note", lambda c: c.set_inbox_note("k", "x"), "PUT", "/api/papers/k/inbox-note", {}, False),
        ("list_files", lambda c: c.list_files("k"), "GET", "/api/papers/k/files", {}, False),
        ("resources", lambda c: c.resources("k"), "GET", "/api/papers/k/resources", {}, False),
        (
            "pdf_text",
            lambda c: c.pdf_text("k", max_chars=1200, pages="1-2"),
            "GET",
            "/api/papers/k/pdf-text",
            {"max_chars": "1200", "pages": "1-2"},
            False,
        ),
        ("upload_file", lambda c: c.upload_file("k", file), "POST", "/api/papers/k/files", {}, True),
        ("update_file", lambda c: c.update_file("k", "f.pdf"), "PUT", "/api/papers/k/files/f.pdf", {}, False),
        ("reorder_files", lambda c: c.reorder_files("k", ["a", "b"]), "PUT", "/api/papers/k/files/reorder", {}, False),
        ("delete_file", lambda c: c.delete_file("k", "f.pdf"), "DELETE", "/api/papers/k/files/f.pdf", {}, False),
        ("get_annotations", lambda c: c.get_annotations("k", "f.pdf"), "GET", "/api/annotations/k/f.pdf", {}, False),
        ("save_annotations", lambda c: c.save_annotations("k", "f.pdf", {}), "PUT", "/api/annotations/k/f.pdf", {}, False),
        ("delete_annotations", lambda c: c.delete_annotations("k", "f.pdf"), "DELETE", "/api/annotations/k/f.pdf", {}, False),
        ("ai_config", lambda c: c.ai_config(), "GET", "/api/ai/config", {}, False),
        ("ai_translate", lambda c: c.ai_translate("k"), "POST", "/api/ai/translate", {}, False),
        ("ai_translate_text", lambda c: c.ai_translate_text("x"), "POST", "/api/ai/translate-text", {}, False),
        ("ai_translate_batch", lambda c: c.ai_translate_batch(["k"]), "POST", "/api/ai/translate-batch", {}, False),
        ("ai_summarize", lambda c: c.ai_summarize("k"), "POST", "/api/ai/summarize", {}, False),
        ("ai_interpret", lambda c: c.ai_interpret("k"), "POST", "/api/ai/interpret", {}, False),
        ("ai_chat", lambda c: c.ai_chat("k", "q"), "POST", "/api/ai/chat", {}, False),
        ("get_ai_data", lambda c: c.get_ai_data("k"), "GET", "/api/ai/data/k", {}, False),
        ("pdf_note_create", lambda c: c.pdf_note_create("k", 1, "s", "t"), "POST", "/api/ai/pdf-note", {}, False),
        ("pdf_note_delete", lambda c: c.pdf_note_delete("k", "n"), "POST", "/api/ai/pdf-note/delete", {}, False),
        ("pdf_note_update", lambda c: c.pdf_note_update("k", "n", "t"), "POST", "/api/ai/pdf-note/update", {}, False),
        ("inbox_stats", lambda c: c.inbox_stats(), "GET", "/api/inbox/stats", {}, False),
        ("inbox_list", lambda c: c.inbox_list(status="unread", limit=5), "GET", "/api/inbox/entries", {"status": "unread", "limit": "5"}, False),
        ("inbox_get", lambda c: c.inbox_get(1), "GET", "/api/inbox/entries/1", {}, False),
        ("inbox_mark_read", lambda c: c.inbox_mark_read(1, True), "POST", "/api/inbox/entries/1/mark-read", {}, False),
        ("inbox_mark_unread", lambda c: c.inbox_mark_read(1, False), "POST", "/api/inbox/entries/1/restore", {}, False),
        ("inbox_archive", lambda c: c.inbox_archive(1, True), "POST", "/api/inbox/entries/1/archive", {}, False),
        ("inbox_unarchive", lambda c: c.inbox_archive(1, False), "POST", "/api/inbox/entries/1/unarchive", {}, False),
        ("inbox_get_labels", lambda c: c.inbox_get_labels(1), "GET", "/api/inbox/entries/1/labels", {}, False),
        ("inbox_set_labels", lambda c: c.inbox_set_labels(1, ["L"]), "PUT", "/api/inbox/entries/1/labels", {}, False),
        ("inbox_translate_title", lambda c: c.inbox_translate_title(1, "t"), "POST", "/api/inbox/entries/1/translate-title", {}, False),
        ("inbox_translate_abstract", lambda c: c.inbox_translate_abstract(1, "a"), "POST", "/api/inbox/entries/1/translate-abstract", {}, False),
        ("inbox_add_to_library", lambda c: c.inbox_add_to_library(1, "n"), "POST", "/api/inbox/entries/1/add-to-library", {}, False),
        ("inbox_rules", lambda c: c.inbox_rules(), "GET", "/api/inbox/rules", {}, False),
        ("inbox_rule_create", lambda c: c.inbox_rule_create("keyword", "x"), "POST", "/api/inbox/rules", {}, False),
        ("inbox_rule_update", lambda c: c.inbox_rule_update(1, "keyword", "x"), "PUT", "/api/inbox/rules/1", {}, False),
        ("inbox_rule_delete", lambda c: c.inbox_rule_delete(1), "DELETE", "/api/inbox/rules/1", {}, False),
        ("inbox_fetch", lambda c: c.inbox_fetch(), "POST", "/api/inbox/fetch", {}, False),
        ("inbox_fetch_progress", lambda c: c.inbox_fetch_progress("t"), "GET", "/api/inbox/fetch-progress/t", {}, False),
        ("inbox_fetch_cancel", lambda c: c.inbox_fetch_cancel("t"), "POST", "/api/inbox/fetch-cancel/t", {}, False),
        ("inbox_fetch_cleanup", lambda c: c.inbox_fetch_cleanup("t"), "POST", "/api/inbox/fetch-cleanup/t", {}, False),
        ("inbox_scan_records", lambda c: c.inbox_scan_records(), "GET", "/api/inbox/scan-records", {}, False),
        ("citations_get", lambda c: c.citations_get("k"), "GET", "/api/citations/k", {}, False),
        ("citations_refresh", lambda c: c.citations_refresh("k"), "POST", "/api/citations/k/refresh", {}, False),
        ("citations_refresh_all", lambda c: c.citations_refresh_all(False), "POST", "/api/citations/refresh-all", {}, False),
        ("citations_refresh_all_force", lambda c: c.citations_refresh_all(True), "POST", "/api/citations/refresh-all", {"force": "true"}, False),
        ("citations_progress", lambda c: c.citations_progress(), "GET", "/api/citations/refresh-all/progress", {}, False),
        ("citations_cancel", lambda c: c.citations_cancel(), "POST", "/api/citations/refresh-all/cancel", {}, False),
        ("citations_stats", lambda c: c.citations_stats(), "GET", "/api/citations/stats", {}, False),
        ("citations_locate", lambda c: c.citations_locate(pmid="1"), "GET", "/api/citations/locate", {"pmid": "1"}, False),
        ("duplicates_scan", lambda c: c.duplicates_scan(), "GET", "/api/papers/duplicates", {"include_dismissed": "false"}, False),
        ("duplicates_verify", lambda c: c.duplicates_verify(["k"]), "POST", "/api/papers/duplicates/verify", {}, False),
        ("duplicates_plan", lambda c: c.duplicates_plan(["k"]), "POST", "/api/papers/duplicates/plan", {}, False),
        ("duplicates_merge", lambda c: c.duplicates_merge({"keys": ["k"], "fields": {}}), "POST", "/api/papers/duplicates/merge", {}, False),
        ("duplicates_merge_batch", lambda c: c.duplicates_merge_batch([["k", "j"]]), "POST", "/api/papers/duplicates/merge-batch", {}, False),
        ("duplicates_dismiss", lambda c: c.duplicates_dismiss(["k"]), "POST", "/api/papers/duplicates/dismiss", {}, False),
        ("duplicates_undismiss", lambda c: c.duplicates_undismiss(["k"]), "POST", "/api/papers/duplicates/undismiss", {}, False),
        ("duplicates_apply_correction", lambda c: c.duplicates_apply_correction("k", "doi", "x"), "POST", "/api/papers/duplicates/verify/apply", {}, False),
        ("get_config", lambda c: c.get_config(), "GET", "/api/config", {}, False),
        ("set_pubmed_dir", lambda c: c.set_pubmed_dir("/p"), "POST", "/api/config/pubmed-data-dir", {}, False),
        ("set_inbox_max_age", lambda c: c.set_inbox_max_age(3), "POST", "/api/config/inbox-max-age", {}, False),
        ("reindex", lambda c: c.reindex(), "POST", "/api/reindex", {}, False),
        ("reindex_progress", lambda c: c.reindex_progress(), "GET", "/api/reindex/progress", {}, False),
        ("page_extract", lambda c: c.page_extract("http://x"), "POST", "/api/pages/extract", {}, False),
        ("ui_state", lambda c: c.ui_state(), "GET", "/api/ui/state", {}, False),
        ("ui_snapshot", lambda c: c.ui_snapshot(), "GET", "/api/ui/snapshot", {}, False),
        ("ui_report_state", lambda c: c.ui_report_state({"view": "library"}), "PUT", "/api/ui/state", {}, False),
        ("ui_command", lambda c: c.ui_command("toast", {"message": "m"}), "POST", "/api/ui/commands", {}, False),
        ("ui_next_command", lambda c: c.ui_next_command(0), "GET", "/api/ui/commands/next", {"wait": "0"}, False),
        ("ui_get_command", lambda c: c.ui_get_command("c"), "GET", "/api/ui/commands/c", {}, False),
        ("ui_complete_command", lambda c: c.ui_complete_command("c", ok=True), "POST", "/api/ui/commands/c/result", {}, False),
        ("ui_cancel_command", lambda c: c.ui_cancel_command("c"), "POST", "/api/ui/commands/c/cancel", {}, False),
        ("ui_wait_idle", lambda c: c.ui_wait_idle(10), "GET", "/api/ui/idle", {"timeout_ms": "10"}, False),
        ("ui_screenshot", lambda c: c.ui_screenshot(), "POST", "/api/ui/commands", {}, False),
    ]


def test_client_endpoint_matrix(server, tmp_path):
    client = PaperVaultClient(server.url)
    for name, call, method, path, query, multipart in _cases(tmp_path):
        server.records.clear()
        call(client)
        assert server.records, f"{name} made no request"
        last = server.records[-1]
        assert (last["method"], last["path"]) == (method, path), (name, last)
        for key, value in query.items():
            assert last["query"].get(key) == value, (name, last)
        if multipart:
            assert last["content_type"].startswith("multipart/form-data"), name


def test_download_pdf_bytes(server):
    client = PaperVaultClient(server.url)
    assert client.download_pdf_bytes("pdfkey").startswith(b"%PDF")


def test_ui_screenshot_decodes_payload(server):
    client = PaperVaultClient(server.url)
    result = client.ui_screenshot()
    assert result["mime"] == "image/png"
    assert result["data_base64"] == "cG5n"
