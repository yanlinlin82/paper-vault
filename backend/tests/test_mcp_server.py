from __future__ import annotations

import importlib.util

import pytest

from paper_vault import mcp_server


class FakeMCP:
    def __init__(self) -> None:
        self.tools: dict[str, object] = {}

    def tool(self, **_kwargs):
        def decorator(function):
            self.tools[function.__name__] = function
            return function

        return decorator


class FakeClient:
    def list_papers(self, **params):
        return {"items": [], "total": 0, "params": params}


def test_register_tools_exposes_core_and_ui_surface():
    mcp = FakeMCP()
    mcp_server.register_tools(mcp, FakeClient())

    assert "search_papers" in mcp.tools
    assert "get_paper" in mcp.tools
    assert "add_paper" in mcp.tools
    assert "label_papers" in mcp.tools
    assert "delete_papers" in mcp.tools
    assert "ui_state" in mcp.tools
    assert "ui_open_paper" in mcp.tools
    assert "ui_screenshot" in mcp.tools


def test_destructive_tools_require_confirmation():
    tool_error = mcp_server._load_tool_error_class()
    mcp = FakeMCP()
    mcp_server.register_tools(mcp, FakeClient())

    with pytest.raises(tool_error):
        mcp.tools["delete_papers"](["k"])
    with pytest.raises(tool_error):
        mcp.tools["empty_trash"]()
    with pytest.raises(tool_error):
        mcp.tools["delete_file"]("k", "a.pdf")


def test_search_papers_delegates_to_client():
    mcp = FakeMCP()
    mcp_server.register_tools(mcp, FakeClient())

    result = mcp.tools["search_papers"](query="crispr", limit=5)
    assert result["total"] == 0
    assert result["params"]["query"] == "crispr"
    assert result["params"]["limit"] == 5


@pytest.mark.skipif(
    importlib.util.find_spec("mcp") is not None,
    reason="mcp is installed; the missing-dependency path does not apply",
)
def test_main_without_mcp_exits_with_hint():
    with pytest.raises(SystemExit) as raised:
        mcp_server.main()
    assert "agent" in str(raised.value)
