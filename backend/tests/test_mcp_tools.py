from __future__ import annotations

import base64

import pytest

from paper_vault import mcp_server
from paper_vault.client import ApiError


class FakeMCP:
    def __init__(self) -> None:
        self.tools: dict[str, object] = {}
        self.annotations: dict[str, object] = {}
        self.registrations: list[str] = []

    def tool(self, **kwargs):
        def decorator(function):
            self.registrations.append(function.__name__)
            self.tools[function.__name__] = function
            self.annotations[function.__name__] = kwargs.get("annotations")
            return function

        return decorator


class FakeClient:
    def __init__(self) -> None:
        self.calls: list[tuple[str, tuple, dict]] = []

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.calls.append((name, args, kwargs))
            if name == "lookup":
                return {"title": "T", "author": "A", "year": "2020"}
            if name == "inbox_get":
                return {"title": "T", "abstract": "A"}
            if name == "list_papers":
                return {"items": [], "total": 0}
            if name == "ui_screenshot":
                return {
                    "mime": "image/png",
                    "data_base64": base64.b64encode(b"png").decode(),
                }
            return {"status": "ok"}

        return method


class FakeImage:
    def __init__(self, data: bytes, format: str) -> None:
        self.data = data
        self.format = format


TOOL_ARGS: dict[str, dict] = {
    "add_paper": {"fields": {"title": "T"}},
    "ai_chat": {"key": "k", "question": "q"},
    "ai_config": {},
    "ai_interpret": {"key": "k"},
    "ai_summarize": {"key": "k"},
    "ai_translate": {"key": "k"},
    "ai_translate_batch": {"keys": ["k"]},
    "ai_translate_text": {"text": "x"},
    "citations_cancel": {},
    "citations_get": {"key": "k"},
    "citations_locate": {"pmid": "1"},
    "citations_progress": {},
    "citations_refresh": {"key": "k"},
    "citations_refresh_all": {},
    "citations_stats": {},
    "create_label": {"name": "L"},
    "delete_annotations": {"key": "k", "filename": "f", "confirm": True},
    "delete_file": {"key": "k", "filename": "f", "confirm": True},
    "delete_label": {"name": "L", "confirm": True},
    "delete_papers": {"keys": ["k"], "confirm": True},
    "download_pdfs": {"keys": ["k"]},
    "duplicates_apply_correction": {"key": "k", "field": "doi", "value": "x"},
    "duplicates_dismiss": {"keys": ["k"]},
    "duplicates_merge": {"keys": ["k"], "fields": {}, "confirm": True},
    "duplicates_merge_batch": {"groups": [["k", "j"]], "confirm": True},
    "duplicates_merge_plan": {"keys": ["k"]},
    "duplicates_scan": {},
    "duplicates_undismiss": {"keys": ["k"]},
    "duplicates_verify": {"keys": ["k"]},
    "empty_trash": {"confirm": True},
    "extract_page_metadata": {"url": "http://x"},
    "get_ai_data": {"key": "k"},
    "get_annotations": {"key": "k", "filename": "f"},
    "get_config": {},
    "get_inbox_note": {"key": "k"},
    "get_notes": {"key": "k"},
    "get_paper": {"key": "k"},
    "import_pdf": {"path": "/tmp/x.pdf"},
    "inbox_add_to_library": {"entry_id": 1},
    "inbox_archive": {"entry_id": 1},
    "inbox_fetch": {},
    "inbox_fetch_cancel": {"task_id": "t"},
    "inbox_fetch_status": {"task_id": "t"},
    "inbox_get": {"entry_id": 1},
    "inbox_get_labels": {"entry_id": 1},
    "inbox_list": {},
    "inbox_mark_read": {"entry_id": 1},
    "inbox_rule_create": {"rule_type": "keyword", "value": "x"},
    "inbox_rule_delete": {"rule_id": 1, "confirm": True},
    "inbox_rule_update": {"rule_id": 1, "rule_type": "keyword", "value": "x"},
    "inbox_rules": {},
    "inbox_scan_records": {},
    "inbox_set_labels": {"entry_id": 1, "labels": ["L"]},
    "inbox_stats": {},
    "inbox_translate": {"entry_id": 1},
    "label_papers": {"keys": ["k"], "labels": ["L"], "action": "add"},
    "library_calendar": {},
    "library_stats": {},
    "list_files": {"key": "k"},
    "list_labels": {},
    "list_resources": {"key": "k"},
    "list_trash": {},
    "paper_position": {"key": "k"},
    "pdf_text": {"key": "k"},
    "pdf_note_create": {
        "key": "k",
        "page": 1,
        "selected_text": "s",
        "translated_text": "t",
    },
    "pdf_note_delete": {"key": "k", "note_id": "n", "confirm": True},
    "pdf_note_update": {"key": "k", "note_id": "n", "translated_text": "t"},
    "reindex": {},
    "reindex_progress": {},
    "rename_label": {"name": "L", "new_name": "M"},
    "reorder_files": {"key": "k", "names": ["a", "b"]},
    "restore_papers": {"keys": ["k"]},
    "save_annotations": {"key": "k", "filename": "f", "data": {}},
    "search_papers": {},
    "set_inbox_max_age": {"years": 3},
    "set_inbox_note": {"key": "k", "content": "x"},
    "set_label_color": {"name": "L", "color": "#fff"},
    "set_notes": {"key": "k", "content": "x"},
    "set_pubmed_data_dir": {"path": "/p"},
    "set_star": {"key": "k", "color": "yellow"},
    "touch_paper": {"key": "k"},
    "trash_papers": {"keys": ["k"]},
    "trash_stats": {},
    "ui_activate_tab": {"key": "library"},
    "ui_close_tabs": {"mode": "all"},
    "ui_focus_window": {},
    "ui_navigate": {"view": "library"},
    "ui_open_paper": {"key": "k"},
    "ui_reload": {},
    "ui_screenshot": {},
    "ui_set_filter": {"query": "x"},
    "ui_set_preview": {"visible": True},
    "ui_set_selection": {"keys": ["k"]},
    "ui_set_theme": {"theme": "dark"},
    "ui_show_dialog": {"name": "about"},
    "ui_snapshot": {},
    "ui_state": {},
    "ui_toast": {"message": "m"},
    "ui_wait_idle": {},
    "update_file": {"key": "k", "filename": "f"},
    "update_paper": {"key": "k", "fields": {"title": "T"}},
    "upload_file": {"key": "k", "path": "/tmp/x"},
}

EXPECTED_METHOD = {name: name for name in TOOL_ARGS}
EXPECTED_METHOD.update(
    {
        "search_papers": "list_papers",
        "library_stats": "stats",
        "library_calendar": "calendar",
        "list_resources": "resources",
        "add_paper": "create_paper",
        "trash_papers": "trash_paper",
        "restore_papers": "restore_paper",
        "delete_papers": "delete_paper",
        "download_pdfs": "batch_download",
        "label_papers": "batch_labels",
        "duplicates_merge_plan": "duplicates_plan",
        "inbox_fetch_status": "inbox_fetch_progress",
        "set_pubmed_data_dir": "set_pubmed_dir",
        "extract_page_metadata": "page_extract",
        "inbox_translate": "inbox_translate_title",
        "ui_navigate": "ui_command",
        "ui_open_paper": "ui_command",
        "ui_activate_tab": "ui_command",
        "ui_close_tabs": "ui_command",
        "ui_set_filter": "ui_command",
        "ui_set_selection": "ui_command",
        "ui_set_preview": "ui_command",
        "ui_set_theme": "ui_command",
        "ui_show_dialog": "ui_command",
        "ui_toast": "ui_command",
        "ui_reload": "ui_command",
        "ui_focus_window": "ui_command",
    }
)

DESTRUCTIVE = {
    "delete_annotations",
    "delete_file",
    "delete_label",
    "delete_papers",
    "duplicates_merge",
    "duplicates_merge_batch",
    "empty_trash",
    "inbox_rule_delete",
    "pdf_note_delete",
}

UI_COMMANDS = {
    "ui_navigate": "navigate",
    "ui_open_paper": "open_paper",
    "ui_activate_tab": "activate_tab",
    "ui_close_tabs": "close_tabs",
    "ui_set_filter": "set_filter",
    "ui_set_selection": "set_selection",
    "ui_set_preview": "set_preview",
    "ui_set_theme": "set_theme",
    "ui_show_dialog": "show_dialog",
    "ui_toast": "toast",
    "ui_reload": "reload",
    "ui_focus_window": "focus_window",
}


@pytest.fixture
def registered(monkeypatch):
    monkeypatch.setattr(mcp_server, "_load_image_class", lambda: FakeImage)
    mcp = FakeMCP()
    client = FakeClient()
    mcp_server.register_tools(mcp, client)
    return mcp, client


def test_every_tool_is_registered_and_exercised(registered):
    mcp, client = registered
    assert set(mcp.tools) == set(TOOL_ARGS)

    for name, kwargs in TOOL_ARGS.items():
        client.calls.clear()
        mcp.tools[name](**kwargs)
        assert client.calls, f"{name} made no client call"
        methods = [call[0] for call in client.calls]
        assert EXPECTED_METHOD[name] in methods, (name, client.calls)
        # Only the best-effort UI reload nudge may follow the business call.
        tail = methods[methods.index(EXPECTED_METHOD[name]) + 1 :]
        assert set(tail) <= {"ui_command"}, (name, client.calls)


def test_expected_failures_reach_the_model(registered):
    """A crashed tool shows only "Error executing tool <name>".

    The MCP SDK withholds the reason for any exception that is not its own
    ``ToolError``, which left the agent guessing when ``ui_navigate`` was given
    ``view="labels"``. Every anticipated failure must arrive as a readable tool
    error instead.
    """
    tool_error = mcp_server._load_tool_error_class()
    mcp, _client = registered

    with pytest.raises(tool_error) as excinfo:
        mcp.tools["delete_papers"](keys=["k"])
    assert "confirm=true" in str(excinfo.value)

    class FailingClient(FakeClient):
        def __getattr__(self, name):
            if name == "list_papers":
                raise ApiError(
                    "invalid_argument",
                    "view must be one of ['calendar', 'inbox', 'library']",
                )
            return super().__getattr__(name)

    failing = FakeMCP()
    mcp_server.register_tools(failing, FailingClient())
    with pytest.raises(tool_error) as excinfo:
        failing.tools["search_papers"](query="x")
    assert "invalid_argument" in str(excinfo.value)
    assert "view must be one of" in str(excinfo.value)


def test_ui_reload_scope_covers_every_write_tool(registered):
    mcp, _client = registered
    classified = mcp_server.UI_RELOAD_SCOPE.keys() | mcp_server.UI_RELOAD_SKIP.keys()
    unclassified = mcp_server._REGISTERED_WRITE_TOOLS - classified
    assert not unclassified, sorted(unclassified)
    for name, reason in mcp_server.UI_RELOAD_SKIP.items():
        assert name in mcp_server._REGISTERED_WRITE_TOOLS, name
        assert isinstance(reason, str) and reason.strip(), name
        assert name not in mcp_server.UI_RELOAD_SCOPE, name
    assert set(mcp_server.UI_RELOAD_SCOPE.values()) <= {
        "library",
        "inbox",
        "all",
        "trash",
    }


def test_library_writes_ask_the_ui_to_reload(registered):
    """A write through MCP leaves the sidebar counts and list behind.

    The renderer never learns about a paper added by an agent unless the tool
    nudges the UI channel (docs/agent-interfaces.md §6.5), so every write that
    changes what the library shows must enqueue a ``reload``.
    """
    mcp, client = registered
    assert mcp_server.UI_RELOAD_SCOPE, "the reload map must not be empty"
    for name, scope in sorted(mcp_server.UI_RELOAD_SCOPE.items()):
        assert name in TOOL_ARGS, f"{name} is not exercised by this test"
        client.calls.clear()
        mcp.tools[name](**TOOL_ARGS[name])
        reloads = [
            call
            for call in client.calls
            if call[0] == "ui_command" and call[1][0] == "reload"
        ]
        assert len(reloads) == 1, (name, client.calls)
        assert reloads[0][1][1] == {"scope": scope}, name
        assert client.calls[-1][0] == "ui_command", name


def test_skipped_write_tools_leave_reload_to_the_caller(registered):
    mcp, client = registered
    for name in sorted(mcp_server.UI_RELOAD_SKIP):
        assert name in TOOL_ARGS, f"{name} is not exercised by this test"
        client.calls.clear()
        mcp.tools[name](**TOOL_ARGS[name])
        reloads = [
            call
            for call in client.calls
            if call[0] == "ui_command" and call[1][0] == "reload"
        ]
        assert not reloads, (name, client.calls)


def test_read_only_tools_never_ask_the_ui_to_reload(registered):
    mcp, client = registered
    for name in mcp.tools:
        # ``ui_*`` tools address the UI directly; ``ui_reload`` is the explicit
        # reload command, everything else in that group is not a reload.
        if name in mcp_server.UI_RELOAD_SCOPE or name.startswith("ui_"):
            continue
        client.calls.clear()
        mcp.tools[name](**TOOL_ARGS[name])
        assert not [
            call
            for call in client.calls
            if call[0] == "ui_command" and call[1][0] == "reload"
        ], name


def test_a_failed_reload_does_not_fail_the_write(registered):
    """The reload is best effort: the write result must still come back."""
    mcp, client = registered

    def unavailable(*_args, **_kwargs):
        raise ApiError("unavailable", "queue busy")

    client.ui_command = unavailable
    assert mcp.tools["add_paper"](fields={"title": "T"}) == {"status": "ok"}


def test_no_tool_is_registered_twice(registered):
    mcp, _client = registered
    assert len(mcp.registrations) == len(set(mcp.registrations))


def test_annotation_hints(registered):
    """Tool hints are attached through ``mcp.types.ToolAnnotations``.

    That class ships with the optional ``agent`` extra, so without it the
    registration simply omits the hints and there is nothing to assert.
    """
    pytest.importorskip("mcp.types")
    mcp, _client = registered

    assert mcp.annotations["search_papers"].read_only_hint is True
    assert mcp.annotations["get_paper"].read_only_hint is True
    assert mcp.annotations["ui_state"].read_only_hint is True
    assert mcp.annotations["ui_screenshot"].read_only_hint is True

    for name in DESTRUCTIVE:
        assert mcp.annotations[name].destructive_hint is True, name

    assert mcp.annotations["update_paper"].idempotent_hint is True
    assert mcp.annotations["set_star"].idempotent_hint is True
    assert mcp.annotations["ui_open_paper"].idempotent_hint is True

    assert mcp.annotations["add_paper"].open_world_hint is True
    assert mcp.annotations["download_pdfs"].open_world_hint is True
    assert mcp.annotations["ai_translate"].open_world_hint is True
    assert mcp.annotations["inbox_fetch"].open_world_hint is True


def test_destructive_tools_require_confirmation(registered):
    tool_error = mcp_server._load_tool_error_class()
    mcp, _client = registered
    for name in DESTRUCTIVE:
        args = {k: v for k, v in TOOL_ARGS[name].items() if k != "confirm"}
        with pytest.raises(tool_error) as excinfo:
            mcp.tools[name](**args)
        assert "confirm=true" in str(excinfo.value)


def test_ui_tools_map_to_the_right_command(registered):
    mcp, client = registered
    for name, command_type in UI_COMMANDS.items():
        client.calls.clear()
        mcp.tools[name](**TOOL_ARGS[name])
        assert client.calls[-1][0] == "ui_command", name
        assert client.calls[-1][1][0] == command_type, (name, client.calls)


def test_get_paper_include_fetches_sections(registered):
    mcp, client = registered
    client.calls.clear()
    mcp.tools["get_paper"](key="k", include=["notes", "files", "ai"])
    assert [call[0] for call in client.calls] == [
        "get_paper",
        "get_notes",
        "list_files",
        "get_ai_data",
    ]


def test_add_paper_from_identifier_looks_up_then_creates(registered):
    mcp, client = registered
    client.calls.clear()
    mcp.tools["add_paper"](identifier="10.1000/x")
    methods = [call[0] for call in client.calls]
    # create_paper is the write; the trailing ui_command is the reload nudge.
    assert methods[:2] == ["lookup", "create_paper"]


def test_set_star_without_color_removes_the_star(registered):
    mcp, client = registered
    client.calls.clear()
    mcp.tools["set_star"](key="k", color=None)
    assert "remove_star" in [call[0] for call in client.calls]


def test_ui_screenshot_returns_image_content(registered):
    mcp, client = registered
    client.calls.clear()
    image = mcp.tools["ui_screenshot"]()
    assert isinstance(image, FakeImage)
    assert client.calls[-1][0] == "ui_screenshot"
