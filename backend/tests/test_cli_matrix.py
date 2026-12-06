from __future__ import annotations

import base64
import json

import pytest

from paper_vault import cli
from paper_vault.client import ApiError
from paper_vault.instance import Instance, InstanceUnavailable


class RecordingClient:
    def __init__(self, raise_error: Exception | None = None) -> None:
        self.calls: list[tuple[str, tuple, dict]] = []
        self.raise_error = raise_error

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.calls.append((name, args, kwargs))
            if self.raise_error is not None:
                raise self.raise_error
            if name == "list_papers":
                return {"items": [{"key": "k1"}], "total": 1}
            if name == "lookup":
                return {"title": "T", "author": "A", "year": "2020"}
            if name == "inbox_get":
                return {"title": "T", "abstract": "A"}
            if name == "get_config":
                return {"version": "1.0", "localDataDirHost": "/data"}
            if name == "ui_snapshot":
                return {"renderer_connected": True, "pending": 0}
            if name == "ui_screenshot":
                return {
                    "mime": "image/png",
                    "data_base64": base64.b64encode(b"png").decode(),
                }
            return {"status": "ok"}

        return method


@pytest.fixture
def fake(monkeypatch):
    client = RecordingClient()
    monkeypatch.setattr(
        cli,
        "discover",
        lambda **_kwargs: Instance(
            api_url="http://127.0.0.1:1", api_token=None, source="test"
        ),
    )
    monkeypatch.setattr(cli, "PaperVaultClient", lambda *_a, **_k: client)
    return client


def test_cli_subcommand_matrix(fake, tmp_path):
    notes = tmp_path / "notes.md"
    notes.write_text("body", encoding="utf-8")
    fields = tmp_path / "fields.json"
    fields.write_text(json.dumps({"title": "T"}), encoding="utf-8")
    bib = tmp_path / "paper.bib"
    bib.write_text("@article{k1, title={T}}", encoding="utf-8")
    labels = tmp_path / "labels.json"
    labels.write_text(
        json.dumps([{"key": "k", "label": "L", "action": "add"}]),
        encoding="utf-8",
    )
    annotations = tmp_path / "annotations.json"
    annotations.write_text("{}", encoding="utf-8")
    merge_fields = tmp_path / "merge-fields.json"
    merge_fields.write_text(json.dumps({"title": "T"}), encoding="utf-8")
    groups = tmp_path / "groups.json"
    groups.write_text(json.dumps([["k1", "k2"]]), encoding="utf-8")
    upload = tmp_path / "file.pdf"
    upload.write_bytes(b"%PDF-1.4")

    cases = [
        (["papers", "list"], "list_papers"),
        (["papers", "get", "k"], "get_paper"),
        (["papers", "position", "k"], "paper_position"),
        (["papers", "lookup", "10.1000/x"], "lookup"),
        (["papers", "add", "--doi", "10.1000/x"], "create_paper"),
        (["papers", "add", "--bib", str(bib)], "create_paper"),
        (["papers", "add", "--fields", str(fields)], "create_paper"),
        (["papers", "update", "k", "--title", "T"], "update_paper"),
        (["papers", "import-pdf", str(upload)], "import_pdf"),
        (["papers", "download", "k"], "batch_download"),
        (["papers", "touch", "k"], "touch_paper"),
        (["papers", "calendar"], "calendar"),
        (["papers", "trash", "k"], "trash_paper"),
        (["papers", "restore", "k"], "restore_paper"),
        (["papers", "delete", "k", "--yes"], "delete_paper"),
        (["trash", "list"], "list_trash"),
        (["trash", "stats"], "trash_stats"),
        (["trash", "empty", "--yes"], "empty_trash"),
        (["labels", "list"], "list_labels"),
        (["labels", "create", "L"], "create_label"),
        (["labels", "rename", "L", "M"], "rename_label"),
        (["labels", "color", "L", "#fff"], "set_label_color"),
        (["labels", "delete", "L", "--yes"], "delete_label"),
        (["labels", "add", "k", "L"], "add_label"),
        (["labels", "remove", "k", "L"], "remove_label"),
        (["labels", "batch", str(labels)], "batch_labels"),
        (["star", "set", "k", "yellow"], "set_star"),
        (["star", "clear", "k"], "remove_star"),
        (["notes", "get", "k"], "get_notes"),
        (["notes", "set", "k", "--file", str(notes)], "set_notes"),
        (["notes", "inbox-get", "k"], "get_inbox_note"),
        (["notes", "inbox-set", "k", "--file", str(notes)], "set_inbox_note"),
        (["files", "list", "k"], "list_files"),
        (["files", "resources", "k"], "resources"),
        (["files", "pdf-text", "k", "--pages", "1-2"], "pdf_text"),
        (["files", "upload", "k", str(upload)], "upload_file"),
        (["files", "update", "k", "f.pdf", "--display-name", "F"], "update_file"),
        (["files", "reorder", "k", "a", "b"], "reorder_files"),
        (["files", "delete", "k", "f.pdf", "--yes"], "delete_file"),
        (["annotations", "get", "k", "f.pdf"], "get_annotations"),
        (
            ["annotations", "set", "k", "f.pdf", "--file", str(annotations)],
            "save_annotations",
        ),
        (["annotations", "delete", "k", "f.pdf", "--yes"], "delete_annotations"),
        (["ai", "config"], "ai_config"),
        (["ai", "translate", "k"], "ai_translate"),
        (["ai", "translate-text", "x"], "ai_translate_text"),
        (["ai", "translate-batch", "k"], "ai_translate_batch"),
        (["ai", "summarize", "k"], "ai_summarize"),
        (["ai", "interpret", "k"], "ai_interpret"),
        (["ai", "chat", "k", "--question", "q"], "ai_chat"),
        (["ai", "data", "k"], "get_ai_data"),
        (
            [
                "ai",
                "pdf-note",
                "k",
                "1",
                "--selected",
                "s",
                "--translated",
                "t",
            ],
            "pdf_note_create",
        ),
        (["ai", "pdf-note-delete", "k", "n"], "pdf_note_delete"),
        (
            ["ai", "pdf-note-update", "k", "n", "--translated", "t"],
            "pdf_note_update",
        ),
        (["inbox", "stats"], "inbox_stats"),
        (["inbox", "list"], "inbox_list"),
        (["inbox", "get", "1"], "inbox_get"),
        (["inbox", "read", "1"], "inbox_mark_read"),
        (["inbox", "unread", "1"], "inbox_mark_read"),
        (["inbox", "archive", "1"], "inbox_archive"),
        (["inbox", "unarchive", "1"], "inbox_archive"),
        (["inbox", "labels", "1"], "inbox_get_labels"),
        (["inbox", "labels", "1", "--set", "L"], "inbox_set_labels"),
        (["inbox", "translate", "1"], "inbox_translate_title"),
        (["inbox", "add-to-library", "1"], "inbox_add_to_library"),
        (["inbox", "records"], "inbox_scan_records"),
        (["inbox", "progress", "t"], "inbox_fetch_progress"),
        (["inbox", "cancel", "t"], "inbox_fetch_cancel"),
        (["inbox", "fetch"], "inbox_fetch"),
        (["inbox", "rules", "list"], "inbox_rules"),
        (
            ["inbox", "rules", "create", "--type", "keyword", "--value", "x"],
            "inbox_rule_create",
        ),
        (
            [
                "inbox",
                "rules",
                "update",
                "1",
                "--type",
                "keyword",
                "--value",
                "x",
            ],
            "inbox_rule_update",
        ),
        (["inbox", "rules", "delete", "1", "--yes"], "inbox_rule_delete"),
        (["citations", "stats"], "citations_stats"),
        (["citations", "locate", "--pmid", "1"], "citations_locate"),
        (["citations", "get", "k"], "citations_get"),
        (["citations", "refresh", "k"], "citations_refresh"),
        (["citations", "refresh-all"], "citations_refresh_all"),
        (["citations", "progress"], "citations_progress"),
        (["citations", "cancel"], "citations_cancel"),
        (["duplicates", "scan"], "duplicates_scan"),
        (["duplicates", "verify", "k"], "duplicates_verify"),
        (["duplicates", "plan", "k"], "duplicates_plan"),
        (
            [
                "duplicates",
                "merge",
                "k",
                "--fields",
                str(merge_fields),
                "--yes",
            ],
            "duplicates_merge",
        ),
        (
            ["duplicates", "merge-batch", str(groups), "--yes"],
            "duplicates_merge_batch",
        ),
        (["duplicates", "dismiss", "k"], "duplicates_dismiss"),
        (["duplicates", "undismiss", "k"], "duplicates_undismiss"),
        (
            ["duplicates", "apply-fix", "k", "--field", "doi", "--value", "x"],
            "duplicates_apply_correction",
        ),
        (["config", "get"], "get_config"),
        (["config", "set-pubmed-dir", "/p"], "set_pubmed_dir"),
        (["config", "set-inbox-max-age", "3"], "set_inbox_max_age"),
        (["stats"], "stats"),
        (["reindex"], "reindex"),
        (["ui", "state"], "ui_state"),
        (["ui", "snapshot"], "ui_snapshot"),
        (["ui", "wait"], "ui_wait_idle"),
        (["ui", "screenshot", "-o", str(tmp_path / "shot.png")], "ui_screenshot"),
    ]

    for argv, expected in cases:
        fake.calls.clear()
        code = cli.main(argv)
        assert code == 0, (argv, fake.calls)
        assert fake.calls, argv
        assert fake.calls[-1][0] == expected, (argv, fake.calls)

    fake.calls.clear()
    assert cli.main(["status"]) == 0
    assert [call[0] for call in fake.calls] == ["get_config", "ui_snapshot"]


def test_cli_ui_commands(fake):
    cases = [
        (["ui", "navigate", "--view", "library"], "navigate"),
        (["ui", "open", "k"], "open_paper"),
        (["ui", "close", "--all"], "close_tabs"),
        (["ui", "activate", "--tab", "library"], "activate_tab"),
        (["ui", "filter", "--query", "x"], "set_filter"),
        (["ui", "select", "k"], "set_selection"),
        (["ui", "preview", "--show"], "set_preview"),
        (["ui", "theme", "dark"], "set_theme"),
        (["ui", "dialog", "about"], "show_dialog"),
        (["ui", "toast", "m"], "toast"),
        (["ui", "reload"], "reload"),
        (["ui", "focus"], "focus_window"),
    ]

    for argv, command_type in cases:
        fake.calls.clear()
        assert cli.main(argv) == 0, argv
        assert fake.calls[-1][0] == "ui_command", argv
        assert fake.calls[-1][1][0] == command_type, (argv, fake.calls)


@pytest.mark.parametrize(
    ("code", "exit_code"),
    [
        ("not_found", 3),
        ("conflict", 4),
        ("unavailable", 5),
        ("unauthorized", 6),
    ],
)
def test_api_error_exit_codes(monkeypatch, code, exit_code):
    client = RecordingClient(ApiError(code, "x"))
    monkeypatch.setattr(
        cli,
        "discover",
        lambda **_kwargs: Instance(
            api_url="http://127.0.0.1:1", api_token=None, source="test"
        ),
    )
    monkeypatch.setattr(cli, "PaperVaultClient", lambda *_a, **_k: client)
    assert cli.main(["papers", "list"]) == exit_code


def test_instance_unavailable_exit_code(monkeypatch):
    def fail(**_kwargs):
        raise InstanceUnavailable("no instance", "unavailable")

    monkeypatch.setattr(cli, "discover", fail)
    assert cli.main(["papers", "list"]) == 5


def test_destructive_command_without_yes_does_not_call(fake, capsys):
    assert cli.main(["papers", "delete", "k"]) == 2
    assert fake.calls == []
    assert "confirm" in capsys.readouterr().err
