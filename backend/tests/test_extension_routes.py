"""Tests for the browser-extension bridge (``/api/extension/*``).

Covers the second authentication channel (a stable extension token, accepted
for this prefix only) and the add-from-page flow: identifier lookup, the
page-level fallback, deduplication against the library, and label policy.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from paper_vault import ui_bus
from paper_vault.api import app
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.repository import PaperRepository

TOKEN_HEADER = "X-Paper-Vault-Token"
EXTENSION_TOKEN = "extension-secret"
LAUNCH_TOKEN = "launch-secret"
#: A syntactically valid Chrome extension origin (32 characters from [a-p]).
EXTENSION_ORIGIN = "chrome-extension://" + "abcdefghijklmnop" * 2


@pytest.fixture(autouse=True)
def _reset_bus():
    ui_bus.reset_bus()
    yield
    ui_bus.reset_bus()


@pytest.fixture
def ctx(tmp_path, monkeypatch):
    """A real repository behind the app, with both tokens configured."""
    monkeypatch.setenv("PAPER_VAULT_API_TOKEN", LAUNCH_TOKEN)
    monkeypatch.setenv("PAPER_VAULT_EXTENSION_TOKEN", EXTENSION_TOKEN)
    repo = PaperRepository(tmp_path)
    repo.init_layout()
    with patch("paper_vault.api.get_repo", return_value=repo):
        yield SimpleNamespace(client=TestClient(app), repo=repo)


def _entry(key: str, **fields) -> BibEntry:
    return BibEntry(
        entry_type="article",
        key=key,
        fields=fields,
        raw=build_entry_text("article", key, fields),
    )


def _set_current_label(client: TestClient, label: str) -> None:
    response = client.put(
        "/api/ui/state",
        json={"view": "library", "filters": {"labels": [label]}},
        headers={TOKEN_HEADER: LAUNCH_TOKEN},
    )
    assert response.status_code == 200


# ── authentication ────────────────────────────────────────────────


def test_ping_answers_without_a_token(ctx) -> None:
    response = ctx.client.get("/api/extension/ping")

    assert response.status_code == 200
    assert response.json()["app"] == "paper-vault"


def test_extension_token_is_accepted_for_extension_routes_only(ctx) -> None:
    headers = {TOKEN_HEADER: EXTENSION_TOKEN}

    assert ctx.client.get("/api/extension/state", headers=headers).status_code == 200
    assert ctx.client.get("/api/trash/stats", headers=headers).status_code == 401


def test_launch_token_still_works_on_extension_routes(ctx) -> None:
    response = ctx.client.get(
        "/api/extension/state", headers={TOKEN_HEADER: LAUNCH_TOKEN}
    )

    assert response.status_code == 200


def test_extension_route_requires_a_token(ctx) -> None:
    assert ctx.client.get("/api/extension/state").status_code == 401


def test_extension_origin_is_allowed_for_extension_routes_only(ctx) -> None:
    headers = {TOKEN_HEADER: EXTENSION_TOKEN, "Origin": EXTENSION_ORIGIN}

    assert ctx.client.get("/api/extension/state", headers=headers).status_code == 200

    rejected = ctx.client.get(
        "/api/trash/stats",
        headers={TOKEN_HEADER: LAUNCH_TOKEN, "Origin": EXTENSION_ORIGIN},
    )
    assert rejected.status_code == 403


def test_extension_origin_without_token_is_rejected(ctx) -> None:
    response = ctx.client.get(
        "/api/extension/state", headers={"Origin": EXTENSION_ORIGIN}
    )

    assert response.status_code == 401


# ── state ─────────────────────────────────────────────────────────


def test_state_reports_the_current_directory(ctx) -> None:
    _set_current_label(ctx.client, "ML/Transformers")

    state = ctx.client.get(
        "/api/extension/state", headers={TOKEN_HEADER: EXTENSION_TOKEN}
    ).json()

    assert state["label"] == "ML/Transformers"
    assert state["renderer_connected"] is True


def test_state_without_a_renderer_reports_no_label(ctx) -> None:
    state = ctx.client.get(
        "/api/extension/state", headers={TOKEN_HEADER: EXTENSION_TOKEN}
    ).json()

    assert state["label"] == ""
    assert state["renderer_connected"] is False


# ── add from page ─────────────────────────────────────────────────


def _add(ctx, **payload):
    return ctx.client.post(
        "/api/extension/add",
        json=payload,
        headers={TOKEN_HEADER: EXTENSION_TOKEN},
    )


def test_add_uses_the_page_doi_and_the_current_directory(ctx) -> None:
    assert ctx.repo.labels.create_label("ML")
    _set_current_label(ctx.client, "ML")
    entry = _entry(
        "doe_2024_graph",
        title="Graph Networks",
        author="Doe, Jane",
        year="2024",
        doi="10.1000/xyz",
    )

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(
            ctx,
            url="https://example.org/article",
            title="ignored page title",
            doi="10.1000/xyz",
        )

    body = response.json()
    assert response.status_code == 200
    assert body["status"] == "created"
    assert body["source"] == "doi"
    assert body["key"] == "doe_2024_graph_networks"
    assert body["label"] == "ML"

    record = ctx.repo.load(body["key"])
    assert record is not None
    assert record.fields["title"] == "Graph Networks"
    assert record.fields["url"] == "https://example.org/article"
    assert ctx.repo.get_paper_labels(body["key"]) == ["ML"]
    assert ctx.repo.find_key_by_identifier(doi="10.1000/xyz") == body["key"]


def test_add_falls_back_to_a_page_entry(ctx) -> None:
    response = _add(
        ctx,
        url="https://example.org/blog/post",
        title="A blog post about papers",
        authors=["Jane Doe"],
        year="2023",
    )

    body = response.json()
    assert response.status_code == 200
    assert body["source"] == "page"
    record = ctx.repo.load(body["key"])
    assert record.entry_type == "misc"
    assert record.fields["title"] == "A blog post about papers"
    assert record.fields["author"] == "Jane Doe"
    assert record.fields["url"] == "https://example.org/blog/post"


def test_add_reuses_an_existing_paper(ctx) -> None:
    ctx.repo.save_fields(
        "doe_2024_graph",
        "article",
        {"title": "Graph Networks", "doi": "10.1000/xyz"},
    )
    entry = _entry("doe_2024_graph", title="Graph Networks", doi="10.1000/xyz")

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(ctx, url="https://example.org/a", doi="10.1000/xyz")

    body = response.json()
    assert body["status"] == "exists"
    assert body["key"] == "doe_2024_graph"
    assert ctx.repo.list_keys() == ["doe_2024_graph"]


def test_add_reuses_a_page_entry_by_url(ctx) -> None:
    """A page without an identifier must not be added twice."""
    first = _add(ctx, url="https://example.org/blog/post", title="A blog post")
    second = _add(ctx, url="https://example.org/blog/post", title="A blog post")

    assert first.json()["status"] == "created"
    assert second.json()["status"] == "exists"
    assert second.json()["key"] == first.json()["key"]
    assert len(ctx.repo.list_keys()) == 1


def test_add_skips_an_unknown_label_instead_of_creating_it(ctx) -> None:
    entry = _entry("doe_2024_graph", title="Graph Networks", doi="10.1000/xyz")

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(ctx, url="https://example.org/a", doi="10.1000/xyz", label="Nope")

    body = response.json()
    assert body["label"] is None
    assert body["skipped_label"] == "Nope"
    assert ctx.repo.get_paper_labels("doe_2024_graph") == []
    assert "Nope" not in ctx.repo.existing_label_names()


def test_explicit_label_wins_over_the_current_directory(ctx) -> None:
    assert ctx.repo.labels.create_label("Inbox")
    assert ctx.repo.labels.create_label("Reading")
    _set_current_label(ctx.client, "Inbox")
    entry = _entry("doe_2024_graph", title="Graph Networks", doi="10.1000/xyz")

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(
            ctx, url="https://example.org/a", doi="10.1000/xyz", label="Reading"
        )

    assert response.json()["label"] == "Reading"
    assert ctx.repo.get_paper_labels(response.json()["key"]) == ["Reading"]


def test_add_requires_an_identifier_or_url(ctx) -> None:
    response = _add(ctx, title="Only a title")

    assert response.status_code == 400


def test_add_resolves_an_identifier_embedded_in_the_url(ctx) -> None:
    entry = _entry("doe_2024_graph", title="Graph Networks", doi="10.1000/xyz")

    with (
        patch(
            "paper_vault.extension_routes.match_url",
            return_value=("doi", "10.1000/xyz"),
        ),
        patch("paper_vault.extension_routes.lookup_id", return_value=entry),
    ):
        response = _add(ctx, url="https://doi.org/10.1000/xyz")

    body = response.json()
    assert body["source"] == "url-id"
    assert ctx.repo.load(body["key"]) is not None
    assert ctx.repo.load(body["key"]).fields["doi"] == "10.1000/xyz"


def test_add_falls_back_to_the_page_when_the_lookup_fails(ctx) -> None:
    def boom(_identifier):
        raise ValueError("not an identifier")

    with patch("paper_vault.extension_routes.lookup_id", side_effect=boom):
        response = _add(
            ctx,
            url="https://example.org/a",
            title="Graph Networks",
            doi="10.1000/xyz",
        )

    body = response.json()
    assert body["source"] == "page"
    # The identifier the page reported is kept even without a lookup hit.
    record = ctx.repo.load(body["key"])
    assert record.fields["doi"] == "10.1000/xyz"
    assert record.entry_type == "article"


def test_add_returns_unprocessable_when_no_metadata_is_available(ctx) -> None:
    def boom(_identifier):
        raise ValueError("not an identifier")

    with patch("paper_vault.extension_routes.lookup_id", side_effect=boom):
        response = _add(ctx, doi="10.1000/xyz")

    assert response.status_code == 422


def test_add_downloads_the_pdf_only_on_request(ctx) -> None:
    entry = _entry("doe_2024_graph", title="Graph Networks", doi="10.1000/xyz")

    with (
        patch("paper_vault.extension_routes.lookup_id", return_value=entry),
        patch(
            "paper_vault.api.download_paper_pdf", return_value={"status": "ok"}
        ) as download,
    ):
        created = _add(ctx, url="https://example.org/a", doi="10.1000/xyz")
        assert created.json()["pdf"] is False
        assert download.call_count == 0

        fetched = _add(
            ctx, url="https://example.org/a", doi="10.1000/xyz", download_pdf=True
        )
        assert fetched.json()["status"] == "exists"
        assert fetched.json()["pdf"] is True
        assert download.call_count == 1


def test_add_does_not_download_over_an_attached_pdf(ctx) -> None:
    saved = ctx.repo.save_fields(
        "doe_2024_graph",
        "article",
        {
            "title": "Graph Networks",
            "doi": "10.1000/xyz",
            "url": "https://example.org/a",
        },
    )
    assert saved is True
    files_dir = ctx.repo.files_dir("doe_2024_graph")
    files_dir.mkdir(parents=True, exist_ok=True)
    (files_dir / "fulltext.pdf").write_bytes(b"%PDF-1.4")

    with (
        patch(
            "paper_vault.extension_routes.lookup_id",
            return_value=_entry(
                "doe_2024_graph", title="Graph Networks", doi="10.1000/xyz"
            ),
        ),
        patch("paper_vault.api.download_paper_pdf") as download,
    ):
        response = _add(
            ctx, url="https://example.org/a", doi="10.1000/xyz", download_pdf=True
        )

    body = response.json()
    assert body["pdf"] is False
    # The popup says why nothing arrived, instead of staying silent.
    assert body["pdf_skipped"] == "has-pdf"
    assert download.call_count == 0


def test_add_asks_before_merging_a_thin_record(ctx) -> None:
    """An incomplete record wins nothing until the user answers."""
    ctx.repo.save_fields(
        "doe_2024_graph", "article", {"title": "Graph Networks", "doi": "10.1000/xyz"}
    )
    entry = _entry(
        "doe_2024_graph",
        title="Graph Networks",
        doi="10.1000/xyz",
        journal="Journal of Graphs",
        abstract="We study graphs.",
    )

    with (
        patch("paper_vault.extension_routes.lookup_id", return_value=entry),
        patch("paper_vault.api.download_paper_pdf") as download,
    ):
        response = _add(
            ctx, url="https://example.org/a", doi="10.1000/xyz", merge=None
        )

    body = response.json()
    assert body["status"] == "exists"
    assert body["needs_merge"] is True
    assert body["key"] == "doe_2024_graph"
    assert [change["field"] for change in body["changes"]] == [
        "abstract",
        "journal",
        "url",
    ]
    assert body["changes"][0]["label"] == "摘要"
    assert body["changes"][0]["stored"] == ""
    # Nothing was written and no PDF was fetched before the answer.
    assert "journal" not in ctx.repo.load("doe_2024_graph").fields
    assert download.call_count == 0


def test_add_merges_metadata_when_the_user_agrees(ctx) -> None:
    """A stale identifier is refreshed; the rest of the record is topped up.

    The record is reached through its PMID, since its DOI is the thing the
    page corrects.
    """
    ctx.repo.save_fields(
        "doe_2024_graph",
        "article",
        {
            "title": "Graph Networks",
            "pmid": "12345678",
            "doi": "10.1000/old",
            "note": "keep me",
        },
    )
    entry = _entry(
        "doe_2024_graph",
        title="Graph Networks",
        pmid="12345678",
        doi="10.1000/new",
        journal="Journal of Graphs",
        abstract="We study graphs.",
        year="2024",
    )

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(
            ctx,
            url="https://example.org/a",
            pmid="12345678",
            merge=True,
        )

    body = response.json()
    assert body["status"] == "exists"
    assert "needs_merge" not in body
    assert [entry["field"] for entry in body["merged"]] == [
        "abstract",
        "doi",
        "journal",
        "url",
        "year",
    ]
    assert body["merged"][1]["label"] == "DOI"

    fields = ctx.repo.load("doe_2024_graph").fields
    assert fields["doi"] == "10.1000/new"
    assert fields["journal"] == "Journal of Graphs"
    assert fields["abstract"] == "We study graphs."
    assert fields["year"] == "2024"
    # The stored display title and unrelated fields survive the merge.
    assert fields["title"] == "Graph Networks"
    assert fields["note"] == "keep me"
    # The fresh DOI is findable, so the next add from that page hits this paper.
    assert ctx.repo.find_key_by_identifier(doi="10.1000/new") == "doe_2024_graph"


def test_add_keeps_the_record_as_it_is_when_the_user_declines(ctx) -> None:
    ctx.repo.save_fields(
        "doe_2024_graph",
        "article",
        {"title": "Graph Networks", "doi": "10.1000/xyz"},
    )
    entry = _entry(
        "doe_2024_graph",
        title="Graph Networks",
        doi="10.1000/xyz",
        journal="Journal of Graphs",
    )

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(ctx, url="https://example.org/a", doi="10.1000/xyz", merge=False)

    body = response.json()
    assert body["status"] == "exists"
    assert body["merged"] == []
    assert "journal" not in ctx.repo.load("doe_2024_graph").fields


def test_merge_does_not_rewrite_an_equivalent_doi(ctx) -> None:
    """A DOI the page spells differently is no reason to answer needs_merge."""
    ctx.repo.save_fields(
        "doe_2024_graph",
        "article",
        {
            "title": "Graph Networks",
            "doi": "10.1000/xyz",
            "url": "https://example.org/a",
        },
    )
    entry = _entry(
        "doe_2024_graph",
        title="Graph Networks",
        doi="https://doi.org/10.1000/XYZ",
    )

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(ctx, url="https://example.org/a", doi="10.1000/xyz")

    body = response.json()
    assert "needs_merge" not in body
    assert body["merged"] == []
    assert ctx.repo.load("doe_2024_graph").fields["doi"] == "10.1000/xyz"


def test_add_reports_a_missing_doi_instead_of_a_silent_pdf_skip(ctx) -> None:
    """The extension's PDF request cannot work without a DOI to resolve."""
    ctx.repo.save_fields(
        "example_2024_a_blog_post",
        "misc",
        {"title": "A blog post", "url": "https://example.org/blog/post"},
    )

    with patch("paper_vault.api.download_paper_pdf") as download:
        response = _add(
            ctx,
            url="https://example.org/blog/post",
            title="A blog post",
            download_pdf=True,
        )

    body = response.json()
    assert body["status"] == "exists"
    assert body["pdf"] is False
    assert body["pdf_skipped"] == "no-doi"
    assert download.call_count == 0


def test_a_merge_reloads_the_library(ctx) -> None:
    ctx.repo.save_fields(
        "doe_2024_graph", "article", {"title": "Graph Networks", "doi": "10.1000/xyz"}
    )
    entry = _entry(
        "doe_2024_graph",
        title="Graph Networks",
        doi="10.1000/xyz",
        journal="Journal of Graphs",
    )

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        _add(ctx, url="https://example.org/a", doi="10.1000/xyz", merge=True)

    snapshot = ui_bus.get_bus().snapshot()
    types = [command["type"] for command in snapshot["commands"]]
    assert "reload" in types


def test_add_notifies_the_desktop_window(ctx) -> None:
    entry = _entry("doe_2024_graph", title="Graph Networks", doi="10.1000/xyz")

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        _add(ctx, url="https://example.org/a", doi="10.1000/xyz")

    snapshot = ui_bus.get_bus().snapshot()
    types = [command["type"] for command in snapshot["commands"]]
    assert "toast" in types
    assert "reload" in types


def test_add_associates_additional_url_with_existing_paper(ctx) -> None:
    ctx.repo.save_fields(
        "doe_2024_graph",
        "article",
        {
            "title": "Graph Networks",
            "doi": "10.1000/xyz",
            "url": "https://example.org/a",
        },
    )
    entry = _entry(
        "doe_2024_graph", title="Graph Networks", doi="10.1000/xyz"
    )

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(
            ctx,
            url="https://example.org/b",
            doi="10.1000/xyz",
            merge=None,
        )

    assert response.json()["needs_merge"] is True
    assert [change["field"] for change in response.json()["changes"]] == ["url"]

    with patch("paper_vault.extension_routes.lookup_id", return_value=entry):
        response = _add(
            ctx,
            url="https://example.org/b",
            doi="10.1000/xyz",
            merge=True,
        )

    body = response.json()
    assert body["status"] == "exists"
    assert [change["field"] for change in body["merged"]] == ["url"]
    record = ctx.repo.load("doe_2024_graph")
    assert record is not None
    assert record.urls == ["https://example.org/a", "https://example.org/b"]
    assert record.fields["url"] == "https://example.org/a"
    assert ctx.repo.find_key_by_url("https://example.org/b") == "doe_2024_graph"
    assert ctx.repo.find_key_by_url("https://example.org/a") == "doe_2024_graph"
