"""MCP server exposing Paper Vault to AI agents.

Run with ``paper-vault mcp`` or the ``paper-vault-mcp`` console script.  The
server speaks stdio, discovers the running app through ``instance.json``, and
maps each tool to one REST call.  It never writes data directly.
"""

from __future__ import annotations

import base64
import functools
import logging
import re
from pathlib import Path
from typing import Any

from paper_vault.client import ApiError, PaperVaultClient
from paper_vault.instance import discover

#: Write tools whose success changes what the library shows, mapped to the
#: ``reload`` scope the renderer needs.  A paper added through MCP is invisible
#: to the running app until it refetches, and the renderer has no other way to
#: learn about the write (``docs/agent-interfaces.md`` §6.5).  Read-only tools
#: must stay out of this map: they have nothing to refetch.
UI_RELOAD_SCOPE: dict[str, str] = {
    # Library writes change the paper list, rows, notes/files, PDF notes,
    # annotations or cached AI data shown in the library and open tabs.
    "add_paper": "library",
    "update_paper": "library",
    "import_pdf": "library",
    "label_papers": "library",
    "create_label": "library",
    "set_label_color": "library",
    "set_star": "library",
    "upload_file": "library",
    "delete_file": "library",
    "download_pdfs": "library",
    "touch_paper": "library",
    "set_notes": "library",
    "set_inbox_note": "library",
    "update_file": "library",
    "reorder_files": "library",
    "save_annotations": "library",
    "delete_annotations": "library",
    "pdf_note_create": "library",
    "pdf_note_update": "library",
    "pdf_note_delete": "library",
    "ai_translate": "library",
    "ai_translate_batch": "library",
    "ai_summarize": "library",
    "ai_interpret": "library",
    "citations_refresh": "library",
    "duplicates_apply_correction": "library",
    "duplicates_dismiss": "library",
    "duplicates_undismiss": "library",
    # Inbox writes change entry state, labels, translations or rules rendered
    # only by the inbox view.
    "inbox_mark_read": "inbox",
    "inbox_archive": "inbox",
    "inbox_set_labels": "inbox",
    "inbox_translate": "inbox",
    "inbox_rule_create": "inbox",
    "inbox_rule_update": "inbox",
    "inbox_rule_delete": "inbox",
    # Renaming or deleting a label rewrites the inbox rules that target it, so
    # the rules editor needs a fetch too, not just the library list.
    "rename_label": "all",
    "delete_label": "all",
    # Moving an inbox entry into the library changes both the library list and
    # the inbox entry state, so both scopes reload.
    "inbox_add_to_library": "all",
    # Paper membership moves between the library and the trash.
    "trash_papers": "all",
    "restore_papers": "all",
    "delete_papers": "all",
    "empty_trash": "all",
    "duplicates_merge": "all",
    "duplicates_merge_batch": "all",
}

#: Write tools that intentionally do not enqueue an automatic reload, mapped to
#: the reason.  Long-running jobs leave the explicit ``ui reload`` to the
#: caller; the remaining entries either poll/cancel work or never persist data.
UI_RELOAD_SKIP: dict[str, str] = {
    # Long-running background jobs: the caller runs `ui reload` when done.
    "reindex": "long-running background job; the caller reloads explicitly",
    "inbox_fetch": "long-running background scan; the caller reloads explicitly",
    "citations_refresh_all": (
        "long-running background refresh; the caller reloads explicitly"
    ),
    # Progress/cancel endpoints do not change visible data.
    "inbox_fetch_status": "progress polling only; does not change visible data",
    "inbox_fetch_cancel": "cancel request only; progress is polled separately",
    "citations_cancel": "cancel request only; does not change visible data",
    # Configuration setters are read when the matching dialog opens.
    "set_pubmed_data_dir": "configuration only; read when the inbox dialog opens",
    "set_inbox_max_age": "configuration only; read when the inbox dialog opens",
    # Return-only tools do not persist anything.
    "ai_translate_text": "pure text translation; does not persist anything",
    "ai_chat": "returns an answer only; the UI explicitly saves chat history",
    "extract_page_metadata": "returns metadata only; does not persist anything",
}

_REGISTERED_WRITE_TOOLS: frozenset[str] = frozenset()

_IDENTIFIER_FIELDS = (
    "title",
    "author",
    "year",
    "journal",
    "doi",
    "pmid",
    "pmc",
    "eprint",
    "archiveprefix",
    "url",
    "volume",
    "number",
    "pages",
    "publisher",
    "abstract",
)


def main(transport: str = "stdio") -> None:
    server_class = _load_server_class()

    instance = discover()
    client = PaperVaultClient(instance.api_url, instance.api_token)
    server = server_class("paper-vault")
    register_tools(server, client)
    server.run(transport=transport)


def _load_server_class():
    """Return ``FastMCP`` on mcp 1.x or ``MCPServer`` on mcp 2.x."""
    try:
        from mcp.server.fastmcp import FastMCP

        return FastMCP
    except ImportError:
        try:
            from mcp.server.mcpserver import MCPServer
        except ImportError as exc:
            raise SystemExit(
                "The MCP server requires the 'agent' extra: "
                "uv sync --extra agent"
            ) from exc
        return MCPServer


def _load_tool_error_class():
    """Return the SDK's ``ToolError`` for either mcp major version.

    A tool that raises anything else is a *crash* to the SDK: the model only
    sees ``Error executing tool <name>`` and the reason is withheld. Raising
    ``ToolError`` instead returns ``is_error=true`` with our message.
    """
    try:
        from mcp.server.fastmcp.exceptions import ToolError

        return ToolError
    except ImportError:
        from mcp.server.mcpserver.exceptions import ToolError

        return ToolError


def _load_image_class():
    """Return the SDK's image content helper for either mcp major version."""
    try:
        from mcp.server.fastmcp import Image

        return Image
    except ImportError:
        from mcp.server.mcpserver import Image

        return Image


def register_tools(mcp: Any, client: PaperVaultClient) -> None:
    """Register every tool.  Kept separate so tests can inspect the server."""

    global _REGISTERED_WRITE_TOOLS

    # ── papers: read ──────────────────────────────────────────────

    def search_papers(
        query: str = "",
        label: str = "",
        year: str = "",
        type: str = "",
        preset: str = "",
        limit: int = 20,
        offset: int = 0,
        sort_by: str = "added_at",
        sort_dir: str = "desc",
    ) -> dict:
        """Search or list papers.

        `query` is a full-text query.  Filters are optional.  Returns
        `{items, total}`; use `limit`/`offset` for pagination.
        """
        return client.list_papers(
            query=query or None,
            label=label or None,
            year=year or None,
            type=type or None,
            preset=preset or None,
            limit=min(max(limit, 1), 200),
            offset=max(offset, 0),
            sort_by=sort_by,
            sort_dir=sort_dir,
        )

    def get_paper(key: str, include: list[str] | None = None) -> dict:
        """Return one paper.

        `include` may contain `notes`, `inbox_note`, `files`, `resources`,
        `ai`.  Without it only the metadata is returned.
        """
        paper = client.get_paper(key)
        data: dict[str, Any] = {"paper": paper}
        wanted = set(include or [])
        if "notes" in wanted:
            data["notes"] = client.get_notes(key).get("content", "")
        if "inbox_note" in wanted:
            data["inbox_note"] = client.get_inbox_note(key).get("content", "")
        if "files" in wanted:
            data["files"] = client.list_files(key)
        if "resources" in wanted:
            data["resources"] = client.resources(key)
        if "ai" in wanted:
            data["ai"] = client.get_ai_data(key)
        return data

    def paper_position(
        key: str, sort_by: str = "added_at", sort_dir: str = "desc"
    ) -> dict:
        """Return the paper's zero-based position in the library sort order."""
        return client.paper_position(key, sort_by=sort_by, sort_dir=sort_dir)

    def library_stats() -> dict:
        """Return library totals by year and type, plus starred count."""
        return client.stats()

    def library_calendar(year: int | None = None, source: str = "papers") -> dict:
        """Return day-level added-at counts (source: papers/inbox/archived)."""
        return client.calendar(year=year, source=source)

    def list_trash() -> list:
        """List papers currently in the trash."""
        return client.list_trash()

    def trash_stats() -> dict:
        """Return the number of papers in the trash."""
        return client.trash_stats()

    # ── papers: write ─────────────────────────────────────────────

    def add_paper(
        identifier: str | None = None,
        fields: dict[str, str] | None = None,
        bib_path: str | None = None,
        download_pdf: bool = False,
        urls: list[str] | None = None,
    ) -> dict:
        """Add a paper from an identifier, a BibTeX file, or metadata fields.

        Provide exactly one of `identifier`, `fields`, or `bib_path`.
        `identifier` accepts a DOI, arXiv ID, PMID, PMCID, or URL.
        """
        if bib_path:
            text = Path(bib_path).read_text(encoding="utf-8")
            match = re.search(r"@\w+\s*\{\s*([^,\s]+)\s*,", text)
            return client.create_paper(
                key=match.group(1) if match else None,
                raw_bib=text,
                download_pdf=download_pdf,
            )

        if identifier:
            meta = client.lookup(identifier)
            candidates = meta.get("candidates")
            if candidates:
                meta = candidates[0]
            if meta.get("requires_browser"):
                raise ValueError(
                    meta.get("browser_message") or "The page requires a browser"
                )
            if meta.get("url_fallback"):
                raise ValueError(
                    "The URL has no extractable identifier; add the paper manually"
                )
            fields = {
                name: meta[name] for name in _IDENTIFIER_FIELDS if meta.get(name)
            }
            return client.create_paper(fields=fields, download_pdf=download_pdf)

        if fields:
            return client.create_paper(
                fields=fields, download_pdf=download_pdf, urls=urls
            )

        raise ValueError("Provide identifier, fields, or bib_path")

    def update_paper(
        key: str,
        fields: dict[str, str],
        entry_type: str | None = None,
        urls: list[str] | None = None,
    ) -> dict:
        """Merge `fields` into a paper.  Empty strings clear a field.

        `urls` replaces the paper's associated URL list (first = primary).
        """
        return client.update_paper(
            key, fields=fields, entry_type=entry_type, urls=urls
        )

    def trash_papers(keys: list[str]) -> list:
        """Move papers to the trash.  Reversible."""
        return [client.trash_paper(key) for key in keys]

    def restore_papers(keys: list[str]) -> list:
        """Restore papers from the trash."""
        return [client.restore_paper(key) for key in keys]

    def delete_papers(keys: list[str], confirm: bool = False) -> list:
        """Permanently delete papers from the trash.

        Destructive: requires `confirm=true`.
        """
        if not confirm:
            raise ValueError(
                f"This permanently deletes {len(keys)} paper(s); pass confirm=true"
            )
        return [client.delete_paper(key) for key in keys]

    def empty_trash(confirm: bool = False) -> dict:
        """Permanently delete everything in the trash.

        Destructive: requires `confirm=true`.
        """
        if not confirm:
            raise ValueError("This empties the trash; pass confirm=true")
        return client.empty_trash()

    def download_pdfs(keys: list[str]) -> dict:
        """Download PDFs for up to 100 papers (existing PDFs are skipped)."""
        if len(keys) > 100:
            raise ValueError("At most 100 keys per call")
        return client.batch_download(keys)

    def import_pdf(path: str) -> dict:
        """Import a local PDF as a new paper, resolving metadata if possible."""
        return client.import_pdf(path)

    def touch_paper(key: str) -> dict:
        """Mark a paper as recently read."""
        return client.touch_paper(key)

    # ── labels / stars / notes ────────────────────────────────────

    def list_labels() -> list:
        """List labels with paper counts and colours."""
        return client.list_labels()

    def create_label(name: str) -> dict:
        """Create a label.  Hierarchies use `/` (e.g. `topic/crispr`)."""
        return client.create_label(name)

    def rename_label(name: str, new_name: str) -> dict:
        """Rename a label and its descendants."""
        return client.rename_label(name, new_name)

    def set_label_color(name: str, color: str | None, target: str = "badge") -> dict:
        """Set a label colour. `target`: "badge" (dot) or "text" (row text)."""
        return client.set_label_color(name, color, target)

    def delete_label(name: str, confirm: bool = False) -> dict:
        """Delete a label and its descendants.

        Destructive: requires `confirm=true`.
        """
        if not confirm:
            raise ValueError(
                f"This deletes label {name!r} and its descendants; pass confirm=true"
            )
        return client.delete_label(name)

    def label_papers(
        keys: list[str], labels: list[str], action: str = "add"
    ) -> dict:
        """Add or remove labels on papers in one atomic batch.

        `action` is `add` or `remove`.
        """
        if action not in {"add", "remove"}:
            raise ValueError("action must be 'add' or 'remove'")
        operations = [
            {"key": key, "label": label, "action": action}
            for key in keys
            for label in labels
        ]
        return client.batch_labels(operations)

    def set_star(key: str, color: str | None = None) -> dict:
        """Set a star colour, or remove the star when `color` is null."""
        if color is None:
            return client.remove_star(key)
        return client.set_star(key, color)

    def get_notes(key: str) -> dict:
        """Return the paper's Markdown notes."""
        return client.get_notes(key)

    def set_notes(key: str, content: str) -> dict:
        """Replace the paper's Markdown notes."""
        return client.set_notes(key, content)

    def get_inbox_note(key: str) -> dict:
        """Return the paper's inbox note."""
        return client.get_inbox_note(key)

    def set_inbox_note(key: str, content: str) -> dict:
        """Replace the paper's inbox note."""
        return client.set_inbox_note(key, content)

    # ── files / annotations ───────────────────────────────────────

    def list_files(key: str) -> list:
        """List a paper's attachments."""
        return client.list_files(key)

    def list_resources(key: str) -> dict:
        """Return attachments plus `has_annotations` flags."""
        return client.resources(key)

    def pdf_text(key: str, max_chars: int = 8000, pages: str = "") -> dict:
        """Return plain text extracted from the paper's PDF.

        `pages` accepts 1-based ranges such as `1-3,7`; omit it to read from
        the start until `max_chars` is reached. Text carries `[p.N]` markers
        so a passage can be cited by page.  Returns `{text, pages_read,
        total_pages, truncated}`.
        """
        budget = min(max(max_chars, 500), 40_000)
        return client.pdf_text(key, max_chars=budget, pages=pages or None)

    def upload_file(
        key: str,
        path: str,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        """Upload a local file as an attachment."""
        return client.upload_file(
            key, path, display_name=display_name, description=description
        )

    def update_file(
        key: str,
        filename: str,
        display_name: str | None = None,
        description: str | None = None,
    ) -> dict:
        """Update an attachment's display name or description."""
        return client.update_file(
            key, filename, display_name=display_name, description=description
        )

    def reorder_files(key: str, names: list[str]) -> dict:
        """Reorder attachments by the given filename order."""
        return client.reorder_files(key, names)

    def delete_file(key: str, filename: str, confirm: bool = False) -> dict:
        """Delete an attachment.  Destructive: requires `confirm=true`."""
        if not confirm:
            raise ValueError(
                f"This deletes {filename!r} from {key}; pass confirm=true"
            )
        return client.delete_file(key, filename)

    def get_annotations(key: str, filename: str) -> dict:
        """Return stored PDF annotations for one file."""
        return client.get_annotations(key, filename)

    def save_annotations(key: str, filename: str, data: dict) -> dict:
        """Replace stored PDF annotations for one file."""
        return client.save_annotations(key, filename, data)

    def delete_annotations(
        key: str, filename: str, confirm: bool = False
    ) -> dict:
        """Delete stored PDF annotations.  Destructive: requires confirm=true."""
        if not confirm:
            raise ValueError(
                f"This deletes annotations for {filename!r}; pass confirm=true"
            )
        return client.delete_annotations(key, filename)

    # ── AI ────────────────────────────────────────────────────────

    def ai_config() -> dict:
        """Report whether a DeepSeek key is configured."""
        return client.ai_config()

    def ai_translate(key: str, target_lang: str = "zh") -> dict:
        """Translate the paper's title and abstract (cached)."""
        return client.ai_translate(key, target_lang)

    def ai_translate_text(text: str, target_lang: str = "Chinese") -> dict:
        """Translate arbitrary text."""
        return client.ai_translate_text(text, target_lang)

    def ai_translate_batch(keys: list[str], target_lang: str = "zh") -> dict:
        """Translate several papers' titles and abstracts."""
        return client.ai_translate_batch(keys, target_lang)

    def ai_summarize(key: str) -> dict:
        """Generate a structured summary (motivation/method/results/conclusion)."""
        return client.ai_summarize(key)

    def ai_interpret(key: str, detail: str = "standard") -> dict:
        """Generate a structured first-read interpretation.

        `detail` is `brief`, `standard`, or `detailed`.
        """
        return client.ai_interpret(key, detail=detail)

    def ai_chat(
        key: str,
        question: str,
        mode: str = "free",
        strict: bool = False,
    ) -> dict:
        """Ask a paper-aware question.  `mode` is free/figure/table/rewrite/verify."""
        return client.ai_chat(key, question, mode=mode, strict=strict)

    def get_ai_data(key: str) -> dict:
        """Return persisted AI data (translations, summary, interpret, chat)."""
        return client.get_ai_data(key)

    def pdf_note_create(
        key: str, page: int, selected_text: str, translated_text: str
    ) -> dict:
        """Create a PDF translation note."""
        return client.pdf_note_create(key, page, selected_text, translated_text)

    def pdf_note_delete(key: str, note_id: str, confirm: bool = False) -> dict:
        """Delete a PDF translation note.  Destructive: requires confirm=true."""
        if not confirm:
            raise ValueError(
                f"This deletes PDF note {note_id!r}; pass confirm=true"
            )
        return client.pdf_note_delete(key, note_id)

    def pdf_note_update(key: str, note_id: str, translated_text: str) -> dict:
        """Update a PDF translation note's translated text."""
        return client.pdf_note_update(key, note_id, translated_text)

    # ── inbox ─────────────────────────────────────────────────────

    def inbox_stats() -> dict:
        """Return inbox entry counts."""
        return client.inbox_stats()

    def inbox_list(
        status: str = "all",
        query: str = "",
        archived: str = "",
        limit: int = 20,
        offset: int = 0,
    ) -> dict:
        """List inbox entries.  `status` is all/unread/read."""
        return client.inbox_list(
            status=status,
            query=query,
            limit=min(max(limit, 1), 200),
            offset=max(offset, 0),
            archived=archived,
        )

    def inbox_get(entry_id: int) -> dict:
        """Return one inbox entry."""
        return client.inbox_get(entry_id)

    def inbox_mark_read(entry_id: int, read: bool = True) -> dict:
        """Mark an inbox entry read or unread."""
        return client.inbox_mark_read(entry_id, read)

    def inbox_archive(entry_id: int, archived: bool = True) -> dict:
        """Archive or unarchive an inbox entry."""
        return client.inbox_archive(entry_id, archived)

    def inbox_get_labels(entry_id: int) -> dict:
        """Return the labels that will move to the library with this entry."""
        return client.inbox_get_labels(entry_id)

    def inbox_set_labels(entry_id: int, labels: list[str]) -> dict:
        """Set the labels carried into the library with this entry."""
        return client.inbox_set_labels(entry_id, labels)

    def inbox_translate(entry_id: int, part: str = "title") -> dict:
        """Translate an entry's title or abstract (`part`: title/abstract)."""
        entry = client.inbox_get(entry_id)
        if part == "abstract":
            return client.inbox_translate_abstract(
                entry_id, entry.get("abstract", "")
            )
        return client.inbox_translate_title(entry_id, entry.get("title", ""))

    def inbox_add_to_library(entry_id: int, note: str = "") -> dict:
        """Add an inbox entry to the library.

        Applies the entry's labels that already exist in the label store and
        returns the ones it had to skip in `skipped_labels` (labels are never
        created as a side effect)."""
        return client.inbox_add_to_library(entry_id, note)

    def inbox_rules() -> dict:
        """List inbox rules."""
        return client.inbox_rules()

    def inbox_rule_create(
        rule_type: str, value: str, label_name: str = "", memo: str = ""
    ) -> dict:
        """Create an inbox rule (keyword/author/affiliation/journal/cite).

        `label_name` must be an existing label: rules reference labels, they
        never create them."""
        return client.inbox_rule_create(rule_type, value, label_name, memo)

    def inbox_rule_update(
        rule_id: int,
        rule_type: str,
        value: str,
        label_name: str = "",
        memo: str = "",
    ) -> dict:
        """Update an inbox rule."""
        return client.inbox_rule_update(
            rule_id, rule_type, value, label_name, memo
        )

    def inbox_rule_delete(rule_id: int, confirm: bool = False) -> dict:
        """Delete an inbox rule.  Destructive: requires `confirm=true`."""
        if not confirm:
            raise ValueError(f"This deletes rule {rule_id}; pass confirm=true")
        return client.inbox_rule_delete(rule_id)

    def inbox_fetch(
        since_days: int | None = 3,
        date_from: str | None = None,
        date_to: str | None = None,
        force_rescan: bool = False,
    ) -> dict:
        """Start a PubMed inbox scan and return a task id."""
        return client.inbox_fetch(
            since_days=since_days,
            date_from=date_from,
            date_to=date_to,
            force_rescan=force_rescan,
        )

    def inbox_fetch_status(task_id: str) -> dict:
        """Return scan progress and logs."""
        return client.inbox_fetch_progress(task_id)

    def inbox_fetch_cancel(task_id: str) -> dict:
        """Cancel a running scan."""
        return client.inbox_fetch_cancel(task_id)

    def inbox_scan_records() -> list:
        """Return recent scan records."""
        return client.inbox_scan_records()

    # ── citations / duplicates ────────────────────────────────────

    def citations_get(key: str) -> dict:
        """Return stored references and citations for a paper."""
        return client.citations_get(key)

    def citations_refresh(key: str) -> dict:
        """Fetch fresh references/citations from OpenAlex for one paper."""
        return client.citations_refresh(key)

    def citations_refresh_all(force: bool = False) -> dict:
        """Start a background refresh of the whole library."""
        return client.citations_refresh_all(force=force)

    def citations_progress() -> dict:
        """Return batch citation refresh progress."""
        return client.citations_progress()

    def citations_cancel() -> dict:
        """Stop the batch refresh after the current paper."""
        return client.citations_cancel()

    def citations_stats() -> dict:
        """Return stored citation-graph counters."""
        return client.citations_stats()

    def citations_locate(pmid: str | None = None, doi: str | None = None) -> dict:
        """Find a library paper by PMID or DOI."""
        return client.citations_locate(pmid=pmid, doi=doi)

    def duplicates_scan(include_dismissed: bool = False) -> dict:
        """Scan the library for duplicate groups."""
        return client.duplicates_scan(include_dismissed)

    def duplicates_verify(keys: list[str]) -> dict:
        """Resolve a group's identifiers against external records."""
        return client.duplicates_verify(keys)

    def duplicates_merge_plan(keys: list[str]) -> dict:
        """Return sources and a suggested merged result for a group."""
        return client.duplicates_plan(keys)

    def duplicates_merge(
        keys: list[str],
        fields: dict[str, str],
        key: str | None = None,
        entry_type: str | None = None,
        confirm: bool = False,
    ) -> dict:
        """Create a merged paper and trash the sources.

        Destructive: requires `confirm=true`.
        """
        if not confirm:
            raise ValueError(
                "This merges papers and trashes the sources; pass confirm=true"
            )
        payload: dict[str, Any] = {"keys": keys, "fields": fields}
        if key:
            payload["key"] = key
        if entry_type:
            payload["entry_type"] = entry_type
        return client.duplicates_merge(payload)

    def duplicates_merge_batch(
        groups: list[list[str]], confirm: bool = False
    ) -> dict:
        """Merge several groups using the backend's suggested values.

        Destructive: requires `confirm=true`.
        """
        if not confirm:
            raise ValueError(
                "This merges every group and trashes its sources; pass confirm=true"
            )
        return client.duplicates_merge_batch(groups)

    def duplicates_dismiss(keys: list[str]) -> dict:
        """Mark a detected group as “not a duplicate”."""
        return client.duplicates_dismiss(keys)

    def duplicates_undismiss(keys: list[str]) -> dict:
        """Restore a dismissed group."""
        return client.duplicates_undismiss(keys)

    def duplicates_apply_correction(key: str, field: str, value: str) -> dict:
        """Apply one identifier correction suggested by duplicates_verify."""
        return client.duplicates_apply_correction(key, field, value)

    # ── config / index / pages ────────────────────────────────────

    def get_config() -> dict:
        """Return runtime configuration (never secrets)."""
        return client.get_config()

    def set_pubmed_data_dir(path: str) -> dict:
        """Set the PubMed data directory used by inbox scans."""
        return client.set_pubmed_dir(path)

    def set_inbox_max_age(years: int) -> dict:
        """Set the inbox max paper age in years (0 disables the limit)."""
        return client.set_inbox_max_age(years)

    def reindex() -> dict:
        """Start a background rebuild of the search index."""
        return client.reindex()

    def reindex_progress() -> dict:
        """Return search-index rebuild progress."""
        return client.reindex_progress()

    def extract_page_metadata(url: str) -> dict:
        """Extract citation metadata from a web page URL."""
        return client.page_extract(url)

    # ── UI presentation channel ───────────────────────────────────

    def ui_state() -> dict:
        """Return the renderer's current view, filters, tabs, and theme."""
        return client.ui_state()

    def ui_snapshot() -> dict:
        """Return UI connection and command-queue diagnostics."""
        return client.ui_snapshot()

    def _ui(
        command_type: str,
        args: dict[str, Any],
        wait_ms: int = 5000,
    ) -> dict:
        return client.ui_command(command_type, args, wait_ms=wait_ms)

    def ui_navigate(
        view: str,
        labels: list[str] | None = None,
        year: str | None = None,
        type: str | None = None,
        preset: str | None = None,
        query: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        sort_by: str | None = None,
        sort_dir: str | None = None,
        selected_key: str | None = None,
    ) -> dict:
        """Switch the visible view and optionally apply filters."""
        filters = {
            key: value
            for key, value in {
                "labels": labels,
                "year": year,
                "type": type,
                "preset": preset,
                "query": query,
                "date_from": date_from,
                "date_to": date_to,
                "sort_by": sort_by,
                "sort_dir": sort_dir,
            }.items()
            if value is not None
        }
        payload: dict[str, Any] = {"view": view}
        if filters:
            payload["filters"] = filters
        if selected_key is not None:
            payload["selected_key"] = selected_key
        return _ui("navigate", payload)

    def ui_open_paper(key: str, sidebar_tab: str | None = None) -> dict:
        """Open or activate a paper tab, optionally focusing a sidebar tab."""
        payload: dict[str, Any] = {"key": key}
        if sidebar_tab:
            payload["sidebar_tab"] = sidebar_tab
        return _ui("open_paper", payload, wait_ms=10000)

    def ui_activate_tab(key: str) -> dict:
        """Activate a tab by paper key, or `library` for the home tab."""
        return _ui("activate_tab", {"key": key})

    def ui_close_tabs(mode: str, key: str | None = None) -> dict:
        """Close tabs: mode is one/others/right/all."""
        payload: dict[str, Any] = {"mode": mode}
        if key is not None:
            payload["key"] = key
        return _ui("close_tabs", payload)

    def ui_set_filter(
        labels: list[str] | None = None,
        year: str | None = None,
        type: str | None = None,
        preset: str | None = None,
        query: str | None = None,
        date_from: str | None = None,
        date_to: str | None = None,
        sort_by: str | None = None,
        sort_dir: str | None = None,
        label_include_sub: bool | None = None,
    ) -> dict:
        """Replace the library filter/sort state."""
        payload = {
            key: value
            for key, value in {
                "labels": labels,
                "year": year,
                "type": type,
                "preset": preset,
                "query": query,
                "date_from": date_from,
                "date_to": date_to,
                "sort_by": sort_by,
                "sort_dir": sort_dir,
                "label_include_sub": label_include_sub,
            }.items()
            if value is not None
        }
        return _ui("set_filter", payload)

    def ui_set_selection(keys: list[str]) -> dict:
        """Set the checked rows in the paper list."""
        return _ui("set_selection", {"keys": keys})

    def ui_set_preview(
        visible: bool | None = None, position: str | None = None
    ) -> dict:
        """Show/hide the preview panel and set its position (right/bottom)."""
        payload = {
            key: value
            for key, value in {"visible": visible, "position": position}.items()
            if value is not None
        }
        return _ui("set_preview", payload)

    def ui_set_theme(theme: str) -> dict:
        """Set the theme: light, dark, or system."""
        return _ui("set_theme", {"theme": theme})

    def ui_show_dialog(name: str, args: dict | None = None) -> dict:
        """Open a known dialog (add-paper, label-manager, about, ...)."""
        payload: dict[str, Any] = {"name": name}
        if args:
            payload["args"] = args
        return _ui("show_dialog", payload)

    def ui_toast(message: str, level: str | None = None) -> dict:
        """Show a transient message (level: info/warning/error)."""
        payload: dict[str, Any] = {"message": message}
        if level:
            payload["level"] = level
        return _ui("toast", payload)

    def ui_reload(scope: str = "all") -> dict:
        """Reload visible data (library/trash/inbox/stats/all)."""
        return _ui("reload", {"scope": scope})

    def ui_wait_idle(timeout_ms: int = 5000) -> dict:
        """Wait until the UI command queue is empty."""
        return client.ui_wait_idle(timeout_ms)

    def ui_screenshot() -> Any:
        """Capture the app window and return it as an image."""
        result = client.ui_screenshot()
        data = base64.b64decode(result["data_base64"])
        try:
            return _load_image_class()(data=data, format="png")
        except Exception:
            return {
                "mime": result.get("mime", "image/png"),
                "data_base64": result["data_base64"],
                "width": result.get("width"),
                "height": result.get("height"),
            }

    def ui_focus_window() -> dict:
        """Bring the application window to the front."""
        return _ui("focus_window", {})

    # ── registration ──────────────────────────────────────────────

    read_only = {
        search_papers,
        get_paper,
        paper_position,
        library_stats,
        library_calendar,
        list_trash,
        trash_stats,
        list_labels,
        get_notes,
        get_inbox_note,
        list_files,
        list_resources,
        pdf_text,
        get_annotations,
        ai_config,
        get_ai_data,
        inbox_stats,
        inbox_list,
        inbox_get,
        inbox_get_labels,
        inbox_rules,
        inbox_scan_records,
        citations_get,
        citations_progress,
        citations_stats,
        citations_locate,
        duplicates_scan,
        duplicates_verify,
        duplicates_merge_plan,
        get_config,
        reindex_progress,
        ui_state,
        ui_snapshot,
        ui_wait_idle,
        ui_screenshot,
    }
    destructive = {
        delete_papers,
        empty_trash,
        delete_label,
        delete_file,
        delete_annotations,
        inbox_rule_delete,
        duplicates_merge,
        duplicates_merge_batch,
        pdf_note_delete,
    }
    idempotent = {
        update_paper,
        set_star,
        set_notes,
        set_inbox_note,
        update_file,
        reorder_files,
        save_annotations,
        inbox_set_labels,
        inbox_rule_update,
        duplicates_dismiss,
        duplicates_undismiss,
        duplicates_apply_correction,
        set_pubmed_data_dir,
        set_inbox_max_age,
        ui_navigate,
        ui_open_paper,
        ui_activate_tab,
        ui_close_tabs,
        ui_set_filter,
        ui_set_selection,
        ui_set_preview,
        ui_set_theme,
        ui_show_dialog,
        ui_toast,
        ui_reload,
        ui_focus_window,
    }
    open_world = {
        add_paper,
        download_pdfs,
        import_pdf,
        ai_translate,
        ai_translate_text,
        ai_translate_batch,
        ai_summarize,
        ai_interpret,
        ai_chat,
        citations_refresh,
        citations_refresh_all,
        inbox_fetch,
        extract_page_metadata,
    }
    plain = {
        trash_papers,
        restore_papers,
        create_label,
        rename_label,
        set_label_color,
        label_papers,
        upload_file,
        touch_paper,
        inbox_mark_read,
        inbox_archive,
        inbox_translate,
        inbox_add_to_library,
        inbox_rule_create,
        reindex,
        pdf_note_create,
        pdf_note_update,
        inbox_fetch_status,
        inbox_fetch_cancel,
        citations_cancel,
    }

    _REGISTERED_WRITE_TOOLS = frozenset(
        function.__name__
        for function in destructive | idempotent | open_world | plain
        if function not in read_only and not function.__name__.startswith("ui_")
    )
    unclassified = sorted(
        name
        for name in _REGISTERED_WRITE_TOOLS
        if name not in UI_RELOAD_SCOPE and name not in UI_RELOAD_SKIP
    )
    if unclassified:
        raise RuntimeError(
            "MCP write tools missing from UI_RELOAD_SCOPE/UI_RELOAD_SKIP: "
            + ", ".join(unclassified)
        )

    tool_error = _load_tool_error_class()

    def anticipated(function: Any) -> Any:
        """Report expected failures as a tool error the model can read.

        Without this, an invalid argument (say ``view="labels"``) reaches the
        client as ``Error executing tool ui_navigate`` with the reason dropped,
        and an agent has no way to correct itself.
        """

        @functools.wraps(function)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            try:
                return function(*args, **kwargs)
            except ApiError as exc:
                raise tool_error(f"{exc.code}: {exc}") from exc
            except (ValueError, KeyError) as exc:
                raise tool_error(str(exc)) from exc

        return wrapper

    def with_reload(function: Any) -> Any:
        """Wrap a library write so it asks the renderer to refetch afterwards."""
        scope = UI_RELOAD_SCOPE.get(getattr(function, "__name__", ""))
        if scope is None:
            return function

        @functools.wraps(function)
        def wrapper(*args: Any, **kwargs: Any) -> Any:
            result = function(*args, **kwargs)
            _notify_ui_reload(client, scope)
            return result

        return wrapper

    for function in read_only:
        _register(mcp, with_reload(anticipated(function)), read_only=True)
    for function in destructive:
        _register(mcp, with_reload(anticipated(function)), destructive=True)
    for function in idempotent:
        _register(mcp, with_reload(anticipated(function)), idempotent=True)
    for function in open_world:
        _register(mcp, with_reload(anticipated(function)), open_world=True)
    for function in plain:
        _register(mcp, with_reload(anticipated(function)))


def _notify_ui_reload(client: PaperVaultClient, scope: str) -> None:
    """Ask the running renderer to refetch *scope*, best effort.

    The nudge runs after the data write already succeeded, so a missing
    renderer, a full command queue or a dropped connection costs the refresh,
    never the write.
    """
    try:
        client.ui_command("reload", {"scope": scope}, wait_ms=0)
    except ApiError as exc:
        logging.info("mcp: UI reload nudge failed (%s); the write still succeeded", exc)


def _register(
    mcp: Any,
    function: Any,
    *,
    read_only: bool = False,
    destructive: bool = False,
    idempotent: bool = False,
    open_world: bool = False,
) -> None:
    kwargs: dict[str, Any] = {}
    try:
        from mcp.types import ToolAnnotations

        kwargs["annotations"] = ToolAnnotations(
            readOnlyHint=read_only,
            destructiveHint=destructive,
            idempotentHint=idempotent,
            openWorldHint=open_world,
        )
    except Exception:
        pass

    try:
        mcp.tool(**kwargs)(function)
    except TypeError:
        kwargs.pop("annotations", None)
        mcp.tool(**kwargs)(function)


if __name__ == "__main__":  # pragma: no cover
    main()
