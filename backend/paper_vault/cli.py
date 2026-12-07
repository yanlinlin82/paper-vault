"""``paper-vault`` command-line interface.

Every command is a thin wrapper over :class:`paper_vault.client.PaperVaultClient`;
the CLI never writes data directly.  Only the standard library is used, so it
works in a plain ``uv sync`` environment.
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

from paper_vault.client import ApiError, PaperVaultClient
from paper_vault.instance import InstanceUnavailable, discover

EXIT_USAGE = 2
EXIT_NOT_FOUND = 3
EXIT_CONFLICT = 4
EXIT_UNAVAILABLE = 5
EXIT_UNAUTHORIZED = 6

_EXIT_CODES = {
    "invalid_argument": EXIT_USAGE,
    "not_found": EXIT_NOT_FOUND,
    "conflict": EXIT_CONFLICT,
    "unavailable": EXIT_UNAVAILABLE,
    "unauthorized": EXIT_UNAUTHORIZED,
    "busy": EXIT_CONFLICT,
}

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


class CliError(RuntimeError):
    def __init__(self, message: str, code: str = "invalid_argument") -> None:
        super().__init__(message)
        self.code = code


def _common_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--api-url", default=argparse.SUPPRESS)
    common.add_argument("--api-token", default=argparse.SUPPRESS)
    common.add_argument("--instance-file", default=argparse.SUPPRESS)
    common.add_argument("--json", action="store_true", default=argparse.SUPPRESS)
    common.add_argument("--quiet", action="store_true", default=argparse.SUPPRESS)
    common.add_argument("--no-color", action="store_true", default=argparse.SUPPRESS)
    common.add_argument(
        "--timeout", type=float, default=argparse.SUPPRESS
    )
    common.add_argument(
        "--refresh-ui",
        action=argparse.BooleanOptionalAction,
        default=argparse.SUPPRESS,
    )
    return common


COMMON = _common_parser()


def _add(
    subparsers: argparse._SubParsersAction, name: str, **kwargs: Any
) -> argparse.ArgumentParser:
    return subparsers.add_parser(name, parents=[COMMON], **kwargs)


def _add_yes(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--yes",
        action="store_true",
        help="Confirm a destructive operation",
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="paper-vault",
        description="Operate a running Paper Vault instance.",
    )
    parser.add_argument("--api-url", default=None)
    parser.add_argument("--api-token", default=None)
    parser.add_argument("--instance-file", default=None)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--quiet", action="store_true")
    parser.add_argument("--no-color", action="store_true")
    parser.add_argument("--timeout", type=float, default=30.0)
    parser.add_argument(
        "--refresh-ui",
        action=argparse.BooleanOptionalAction,
        default=True,
    )

    sub = parser.add_subparsers(dest="command", required=True)
    _add(sub, "status", help="Show the discovered instance and renderer state")

    # ── papers ────────────────────────────────────────────────────
    papers = _add(sub, "papers", help="Paper operations")
    papers_sub = papers.add_subparsers(dest="action", required=True)

    p = _add(papers_sub, "list")
    p.add_argument("--query")
    p.add_argument("--label")
    p.add_argument("--year")
    p.add_argument("--type")
    p.add_argument("--preset")
    p.add_argument("--date-from")
    p.add_argument("--date-to")
    p.add_argument("--sort", dest="sort_by")
    p.add_argument("--dir", dest="sort_dir", choices=["asc", "desc"])
    p.add_argument("--limit", type=int, default=200)
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--labels-with-sub", action="store_true")
    p.set_defaults(handler=_cmd_papers_list)

    p = _add(papers_sub, "get")
    p.add_argument("key")
    p.set_defaults(handler=_cmd_papers_get)

    p = _add(papers_sub, "position")
    p.add_argument("key")
    p.add_argument("--sort", dest="sort_by")
    p.add_argument("--dir", dest="sort_dir", choices=["asc", "desc"])
    p.set_defaults(handler=_cmd_papers_position)

    p = _add(papers_sub, "lookup")
    p.add_argument("identifier")
    p.set_defaults(handler=_cmd_papers_lookup)

    p = _add(papers_sub, "add")
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument("--doi")
    source.add_argument("--arxiv")
    source.add_argument("--pmid")
    source.add_argument("--pmcid")
    source.add_argument("--url")
    source.add_argument("--bib", metavar="FILE")
    source.add_argument("--fields", metavar="FILE")
    p.add_argument("--download", action="store_true")
    p.set_defaults(handler=_cmd_papers_add)

    p = _add(papers_sub, "update")
    p.add_argument("key")
    p.add_argument("--field", action="append", default=[], metavar="K=V")
    for name in ("title", "author", "year", "journal", "doi", "abstract", "url"):
        p.add_argument(f"--{name}")
    p.add_argument("--entry-type")
    p.set_defaults(handler=_cmd_papers_update)

    p = _add(papers_sub, "import-pdf")
    p.add_argument("path")
    p.set_defaults(handler=_cmd_papers_import_pdf)

    p = _add(papers_sub, "download")
    p.add_argument("keys", nargs="*")
    p.add_argument("--all", action="store_true")
    p.set_defaults(handler=_cmd_papers_download)

    p = _add(papers_sub, "touch")
    p.add_argument("key")
    p.set_defaults(handler=_cmd_papers_touch)

    p = _add(papers_sub, "calendar")
    p.add_argument("--year", type=int)
    p.add_argument("--source", default="papers")
    p.add_argument("--label")
    p.set_defaults(handler=_cmd_papers_calendar)

    p = _add(papers_sub, "trash")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=_cmd_papers_trash)

    p = _add(papers_sub, "restore")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=_cmd_papers_restore)

    p = _add(papers_sub, "delete")
    p.add_argument("keys", nargs="+")
    _add_yes(p)
    p.set_defaults(handler=_cmd_papers_delete)

    # ── trash ─────────────────────────────────────────────────────
    trash = _add(sub, "trash", help="Trash operations")
    trash_sub = trash.add_subparsers(dest="action", required=True)
    _add(trash_sub, "list").set_defaults(handler=lambda a, c: c.list_trash())
    _add(trash_sub, "stats").set_defaults(handler=lambda a, c: c.trash_stats())
    p = _add(trash_sub, "empty")
    _add_yes(p)
    p.set_defaults(handler=_cmd_trash_empty)

    # ── labels ────────────────────────────────────────────────────
    labels = _add(sub, "labels", help="Label operations")
    labels_sub = labels.add_subparsers(dest="action", required=True)
    _add(labels_sub, "list").set_defaults(handler=lambda a, c: c.list_labels())

    p = _add(labels_sub, "create")
    p.add_argument("name")
    p.set_defaults(handler=lambda a, c: c.create_label(a.name))

    p = _add(labels_sub, "rename")
    p.add_argument("name")
    p.add_argument("new_name")
    p.set_defaults(handler=lambda a, c: c.rename_label(a.name, a.new_name))

    p = _add(labels_sub, "color")
    p.add_argument("name")
    p.add_argument("color")
    p.add_argument(
        "--text",
        action="store_true",
        help="Colour the paper-list row text instead of the badge",
    )
    p.set_defaults(handler=_cmd_labels_color)

    p = _add(labels_sub, "delete")
    p.add_argument("name")
    _add_yes(p)
    p.set_defaults(handler=_cmd_labels_delete)

    p = _add(labels_sub, "add")
    p.add_argument("key")
    p.add_argument("labels", nargs="+")
    p.set_defaults(handler=_cmd_labels_add)

    p = _add(labels_sub, "remove")
    p.add_argument("key")
    p.add_argument("labels", nargs="+")
    p.set_defaults(handler=_cmd_labels_remove)

    p = _add(labels_sub, "batch")
    p.add_argument("file")
    p.set_defaults(handler=_cmd_labels_batch)

    # ── star ──────────────────────────────────────────────────────
    star = _add(sub, "star", help="Star operations")
    star_sub = star.add_subparsers(dest="action", required=True)
    p = _add(star_sub, "set")
    p.add_argument("key")
    p.add_argument("color")
    p.set_defaults(handler=lambda a, c: c.set_star(a.key, a.color))
    p = _add(star_sub, "clear")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=_cmd_star_clear)

    # ── notes ─────────────────────────────────────────────────────
    notes = _add(sub, "notes", help="Note operations")
    notes_sub = notes.add_subparsers(dest="action", required=True)
    p = _add(notes_sub, "get")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.get_notes(a.key))
    p = _add(notes_sub, "set")
    p.add_argument("key")
    p.add_argument("--file")
    p.set_defaults(handler=_cmd_notes_set)
    p = _add(notes_sub, "inbox-get")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.get_inbox_note(a.key))
    p = _add(notes_sub, "inbox-set")
    p.add_argument("key")
    p.add_argument("--file")
    p.set_defaults(handler=_cmd_notes_inbox_set)

    # ── files ─────────────────────────────────────────────────────
    files = _add(sub, "files", help="Attachment operations")
    files_sub = files.add_subparsers(dest="action", required=True)
    p = _add(files_sub, "list")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.list_files(a.key))
    p = _add(files_sub, "resources")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.resources(a.key))
    p = _add(files_sub, "pdf-text")
    p.add_argument("key")
    p.add_argument("--max-chars", type=int, default=8000)
    p.add_argument("--pages", default="", help="1-based ranges, e.g. 1-3,7")
    p.set_defaults(
        handler=lambda a, c: c.pdf_text(
            a.key, max_chars=a.max_chars, pages=a.pages or None
        )
    )
    p = _add(files_sub, "upload")
    p.add_argument("key")
    p.add_argument("path")
    p.add_argument("--display-name")
    p.add_argument("--description")
    p.set_defaults(handler=_cmd_files_upload)
    p = _add(files_sub, "update")
    p.add_argument("key")
    p.add_argument("name")
    p.add_argument("--display-name")
    p.add_argument("--description")
    p.set_defaults(handler=_cmd_files_update)
    p = _add(files_sub, "reorder")
    p.add_argument("key")
    p.add_argument("names", nargs="+")
    p.set_defaults(handler=lambda a, c: c.reorder_files(a.key, a.names))
    p = _add(files_sub, "delete")
    p.add_argument("key")
    p.add_argument("name")
    _add_yes(p)
    p.set_defaults(handler=_cmd_files_delete)

    # ── annotations ───────────────────────────────────────────────
    ann = _add(sub, "annotations", help="PDF annotation operations")
    ann_sub = ann.add_subparsers(dest="action", required=True)
    p = _add(ann_sub, "get")
    p.add_argument("key")
    p.add_argument("filename")
    p.set_defaults(handler=lambda a, c: c.get_annotations(a.key, a.filename))
    p = _add(ann_sub, "set")
    p.add_argument("key")
    p.add_argument("filename")
    p.add_argument("--file", required=True)
    p.set_defaults(handler=_cmd_annotations_set)
    p = _add(ann_sub, "delete")
    p.add_argument("key")
    p.add_argument("filename")
    _add_yes(p)
    p.set_defaults(handler=_cmd_annotations_delete)

    # ── ai ────────────────────────────────────────────────────────
    ai = _add(sub, "ai", help="AI operations")
    ai_sub = ai.add_subparsers(dest="action", required=True)
    _add(ai_sub, "config").set_defaults(handler=lambda a, c: c.ai_config())
    p = _add(ai_sub, "translate")
    p.add_argument("key")
    p.add_argument("--lang", default="zh")
    p.set_defaults(handler=lambda a, c: c.ai_translate(a.key, a.lang))
    p = _add(ai_sub, "translate-text")
    p.add_argument("text")
    p.add_argument("--lang", default="Chinese")
    p.set_defaults(handler=lambda a, c: c.ai_translate_text(a.text, a.lang))
    p = _add(ai_sub, "translate-batch")
    p.add_argument("keys", nargs="+")
    p.add_argument("--lang", default="zh")
    p.set_defaults(handler=lambda a, c: c.ai_translate_batch(a.keys, a.lang))
    p = _add(ai_sub, "summarize")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.ai_summarize(a.key))
    p = _add(ai_sub, "interpret")
    p.add_argument("key")
    p.add_argument("--detail", default="standard")
    p.set_defaults(handler=lambda a, c: c.ai_interpret(a.key, detail=a.detail))
    p = _add(ai_sub, "chat")
    p.add_argument("key")
    p.add_argument("--question", required=True)
    p.add_argument("--mode", default="free")
    p.add_argument("--strict", action="store_true")
    p.add_argument("--attached-text", default="")
    p.set_defaults(handler=_cmd_ai_chat)
    p = _add(ai_sub, "data")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.get_ai_data(a.key))
    p = _add(ai_sub, "pdf-note")
    p.add_argument("key")
    p.add_argument("page", type=int)
    p.add_argument("--selected", required=True)
    p.add_argument("--translated", required=True)
    p.set_defaults(handler=_cmd_pdf_note_create)
    p = _add(ai_sub, "pdf-note-delete")
    p.add_argument("key")
    p.add_argument("note_id")
    p.set_defaults(handler=lambda a, c: c.pdf_note_delete(a.key, a.note_id))
    p = _add(ai_sub, "pdf-note-update")
    p.add_argument("key")
    p.add_argument("note_id")
    p.add_argument("--translated", required=True)
    p.set_defaults(handler=_cmd_pdf_note_update)

    # ── inbox ─────────────────────────────────────────────────────
    inbox = _add(sub, "inbox", help="PubMed inbox operations")
    inbox_sub = inbox.add_subparsers(dest="action", required=True)
    _add(inbox_sub, "stats").set_defaults(handler=lambda a, c: c.inbox_stats())
    p = _add(inbox_sub, "list")
    p.add_argument("--status", default="all")
    p.add_argument("--query", default="")
    p.add_argument("--archived", default="")
    p.add_argument("--limit", type=int, default=200)
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--sort-by", default="default")
    p.set_defaults(handler=_cmd_inbox_list)
    p = _add(inbox_sub, "get")
    p.add_argument("entry_id", type=int)
    p.set_defaults(handler=lambda a, c: c.inbox_get(a.entry_id))
    p = _add(inbox_sub, "read")
    p.add_argument("entry_id", type=int)
    p.set_defaults(handler=lambda a, c: c.inbox_mark_read(a.entry_id, True))
    p = _add(inbox_sub, "unread")
    p.add_argument("entry_id", type=int)
    p.set_defaults(handler=lambda a, c: c.inbox_mark_read(a.entry_id, False))
    p = _add(inbox_sub, "archive")
    p.add_argument("entry_id", type=int)
    p.set_defaults(handler=lambda a, c: c.inbox_archive(a.entry_id, True))
    p = _add(inbox_sub, "unarchive")
    p.add_argument("entry_id", type=int)
    p.set_defaults(handler=lambda a, c: c.inbox_archive(a.entry_id, False))
    p = _add(inbox_sub, "labels")
    p.add_argument("entry_id", type=int)
    p.add_argument("--set", dest="labels", nargs="*")
    p.set_defaults(handler=_cmd_inbox_labels)
    p = _add(inbox_sub, "translate")
    p.add_argument("entry_id", type=int)
    p.add_argument("--title", action="store_true")
    p.add_argument("--abstract", action="store_true")
    p.add_argument("--text")
    p.set_defaults(handler=_cmd_inbox_translate)
    p = _add(inbox_sub, "add-to-library")
    p.add_argument("entry_id", type=int)
    p.add_argument("--note", default="")
    p.set_defaults(handler=lambda a, c: c.inbox_add_to_library(a.entry_id, a.note))
    p = _add(inbox_sub, "records")
    p.set_defaults(handler=lambda a, c: c.inbox_scan_records())
    p = _add(inbox_sub, "progress")
    p.add_argument("task_id")
    p.set_defaults(handler=lambda a, c: c.inbox_fetch_progress(a.task_id))
    p = _add(inbox_sub, "cancel")
    p.add_argument("task_id")
    p.set_defaults(handler=lambda a, c: c.inbox_fetch_cancel(a.task_id))
    p = _add(inbox_sub, "fetch")
    p.add_argument("--since-days", type=int, default=3)
    p.add_argument("--date-from")
    p.add_argument("--date-to")
    p.add_argument("--rule-id", action="append", type=int)
    p.add_argument("--force", action="store_true")
    p.add_argument("--wait", action="store_true")
    p.set_defaults(handler=_cmd_inbox_fetch)

    rules = _add(inbox_sub, "rules")
    rules_sub = rules.add_subparsers(dest="rules_action", required=True)
    _add(rules_sub, "list").set_defaults(handler=lambda a, c: c.inbox_rules())
    p = _add(rules_sub, "create")
    p.add_argument("--type", required=True)
    p.add_argument("--value", required=True)
    p.add_argument("--label", default="")
    p.add_argument("--memo", default="")
    p.set_defaults(handler=_cmd_inbox_rule_create)
    p = _add(rules_sub, "update")
    p.add_argument("rule_id", type=int)
    p.add_argument("--type", required=True)
    p.add_argument("--value", required=True)
    p.add_argument("--label", default="")
    p.add_argument("--memo", default="")
    p.set_defaults(handler=_cmd_inbox_rule_update)
    p = _add(rules_sub, "delete")
    p.add_argument("rule_id", type=int)
    _add_yes(p)
    p.set_defaults(handler=_cmd_inbox_rule_delete)

    # ── citations ─────────────────────────────────────────────────
    cit = _add(sub, "citations", help="Citation graph operations")
    cit_sub = cit.add_subparsers(dest="action", required=True)
    _add(cit_sub, "stats").set_defaults(handler=lambda a, c: c.citations_stats())
    p = _add(cit_sub, "locate")
    p.add_argument("--pmid")
    p.add_argument("--doi")
    p.set_defaults(handler=lambda a, c: c.citations_locate(pmid=a.pmid, doi=a.doi))
    p = _add(cit_sub, "get")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.citations_get(a.key))
    p = _add(cit_sub, "refresh")
    p.add_argument("key")
    p.set_defaults(handler=lambda a, c: c.citations_refresh(a.key))
    p = _add(cit_sub, "refresh-all")
    p.add_argument("--force", action="store_true")
    p.add_argument("--wait", action="store_true")
    p.set_defaults(handler=_cmd_citations_refresh_all)
    _add(cit_sub, "progress").set_defaults(
        handler=lambda a, c: c.citations_progress()
    )
    _add(cit_sub, "cancel").set_defaults(handler=lambda a, c: c.citations_cancel())

    # ── duplicates ────────────────────────────────────────────────
    dup = _add(sub, "duplicates", help="Duplicate detection and merge")
    dup_sub = dup.add_subparsers(dest="action", required=True)
    p = _add(dup_sub, "scan")
    p.add_argument("--include-dismissed", action="store_true")
    p.set_defaults(handler=_cmd_duplicates_scan)
    p = _add(dup_sub, "verify")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=lambda a, c: c.duplicates_verify(a.keys))
    p = _add(dup_sub, "plan")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=lambda a, c: c.duplicates_plan(a.keys))
    p = _add(dup_sub, "merge")
    p.add_argument("keys", nargs="+")
    p.add_argument("--fields", required=True, metavar="FILE")
    p.add_argument("--key")
    p.add_argument("--entry-type")
    _add_yes(p)
    p.set_defaults(handler=_cmd_duplicates_merge)
    p = _add(dup_sub, "merge-batch")
    p.add_argument("file", metavar="FILE")
    _add_yes(p)
    p.set_defaults(handler=_cmd_duplicates_merge_batch)
    p = _add(dup_sub, "dismiss")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=lambda a, c: c.duplicates_dismiss(a.keys))
    p = _add(dup_sub, "undismiss")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=lambda a, c: c.duplicates_undismiss(a.keys))
    p = _add(dup_sub, "apply-fix")
    p.add_argument("key")
    p.add_argument("--field", required=True)
    p.add_argument("--value", required=True)
    p.set_defaults(handler=_cmd_duplicates_apply_fix)

    # ── config / stats / reindex ──────────────────────────────────
    config = _add(sub, "config", help="Runtime configuration")
    config_sub = config.add_subparsers(dest="action", required=True)
    _add(config_sub, "get").set_defaults(handler=lambda a, c: c.get_config())
    p = _add(config_sub, "set-pubmed-dir")
    p.add_argument("path")
    p.set_defaults(handler=lambda a, c: c.set_pubmed_dir(a.path))
    p = _add(config_sub, "set-inbox-max-age")
    p.add_argument("years", type=int)
    p.set_defaults(handler=lambda a, c: c.set_inbox_max_age(a.years))

    _add(sub, "stats").set_defaults(handler=lambda a, c: c.stats())
    p = _add(sub, "reindex")
    p.add_argument("--wait", action="store_true")
    p.set_defaults(handler=_cmd_reindex)

    # ── ui ────────────────────────────────────────────────────────
    ui = _add(sub, "ui", help="Control the running interface")
    ui_sub = ui.add_subparsers(dest="action", required=True)
    _add(ui_sub, "state").set_defaults(handler=lambda a, c: c.ui_state())
    _add(ui_sub, "snapshot").set_defaults(handler=lambda a, c: c.ui_snapshot())

    p = _add(ui_sub, "navigate")
    p.add_argument("--view", required=True)
    p.add_argument("--label", action="append", default=[])
    p.add_argument("--year")
    p.add_argument("--type")
    p.add_argument("--preset")
    p.add_argument("--query")
    p.add_argument("--date-from")
    p.add_argument("--date-to")
    p.add_argument("--sort-by")
    p.add_argument("--sort-dir", choices=["asc", "desc"])
    p.add_argument("--labels-with-sub", action="store_true")
    p.add_argument("--selected-key")
    p.set_defaults(handler=_cmd_ui_navigate)

    p = _add(ui_sub, "open")
    p.add_argument("key")
    p.add_argument("--sidebar-tab")
    p.set_defaults(handler=_cmd_ui_open)

    p = _add(ui_sub, "close")
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--tab")
    group.add_argument("--others")
    group.add_argument("--right")
    group.add_argument("--all", action="store_true")
    p.set_defaults(handler=_cmd_ui_close)

    p = _add(ui_sub, "activate")
    p.add_argument("--tab", required=True)
    p.set_defaults(handler=lambda a, c: c.ui_command("activate_tab", {"key": a.tab}))

    p = _add(ui_sub, "filter")
    p.add_argument("--label", action="append", default=[])
    p.add_argument("--year")
    p.add_argument("--type")
    p.add_argument("--preset")
    p.add_argument("--query")
    p.add_argument("--date-from")
    p.add_argument("--date-to")
    p.add_argument("--sort-by")
    p.add_argument("--sort-dir", choices=["asc", "desc"])
    p.add_argument("--labels-with-sub", action="store_true")
    p.set_defaults(handler=_cmd_ui_filter)

    p = _add(ui_sub, "select")
    p.add_argument("keys", nargs="+")
    p.set_defaults(handler=lambda a, c: c.ui_command("set_selection", {"keys": a.keys}))

    p = _add(ui_sub, "preview")
    p.add_argument("--show", action="store_true")
    p.add_argument("--hide", action="store_true")
    p.add_argument("--position", choices=["right", "bottom"])
    p.set_defaults(handler=_cmd_ui_preview)

    p = _add(ui_sub, "theme")
    p.add_argument("theme", choices=["light", "dark", "system"])
    p.set_defaults(handler=lambda a, c: c.ui_command("set_theme", {"theme": a.theme}))

    p = _add(ui_sub, "dialog")
    p.add_argument("name")
    p.add_argument("--arg", action="append", default=[], metavar="K=V")
    p.set_defaults(handler=_cmd_ui_dialog)

    p = _add(ui_sub, "toast")
    p.add_argument("message")
    p.add_argument("--level", choices=["info", "warning", "error"])
    p.set_defaults(handler=_cmd_ui_toast)

    p = _add(ui_sub, "reload")
    p.add_argument(
        "--scope", choices=["library", "trash", "inbox", "stats", "all"], default="all"
    )
    p.set_defaults(handler=lambda a, c: c.ui_command("reload", {"scope": a.scope}))

    p = _add(ui_sub, "screenshot")
    p.add_argument("-o", "--output", required=True)
    p.set_defaults(handler=_cmd_ui_screenshot)

    p = _add(ui_sub, "wait")
    p.add_argument("--wait-seconds", type=float, default=5.0)
    p.set_defaults(handler=_cmd_ui_wait)

    _add(ui_sub, "focus").set_defaults(
        handler=lambda a, c: c.ui_command("focus_window", {})
    )

    # ── mcp ───────────────────────────────────────────────────────
    p = _add(sub, "mcp", help="Run the MCP server on stdio")
    p.add_argument("--transport", default="stdio")
    p.set_defaults(handler=_cmd_mcp)

    return parser


# ── handlers ──────────────────────────────────────────────────────


def _cmd_papers_list(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.list_papers(
        query=args.query,
        label=args.label,
        year=args.year,
        type=args.type,
        preset=args.preset,
        date_from=args.date_from,
        date_to=args.date_to,
        sort_by=args.sort_by,
        sort_dir=args.sort_dir,
        limit=args.limit,
        offset=args.offset,
        label_include_sub=args.labels_with_sub or None,
    )


def _cmd_papers_get(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.get_paper(args.key)


def _cmd_papers_position(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.paper_position(
        args.key, sort_by=args.sort_by, sort_dir=args.sort_dir
    )


def _cmd_papers_lookup(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.lookup(args.identifier)


def _cmd_papers_add(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    if args.bib:
        text = Path(args.bib).read_text(encoding="utf-8")
        match = re.search(r"@\w+\s*\{\s*([^,\s]+)\s*,", text)
        key = match.group(1) if match else None
        return client.create_paper(
            key=key, raw_bib=text, download_pdf=args.download
        )

    if args.fields:
        fields = _read_json(args.fields)
        return client.create_paper(
            key=fields.pop("key", None),
            entry_type=fields.pop("entry_type", "article"),
            fields=fields,
            download_pdf=args.download,
        )

    identifier = args.doi or args.arxiv or args.pmid or args.pmcid or args.url
    if args.arxiv:
        identifier = f"arXiv:{args.arxiv}"
    if args.pmcid and not str(args.pmcid).upper().startswith("PMC"):
        identifier = f"PMC{args.pmcid}"

    meta = client.lookup(identifier)
    candidates = meta.get("candidates")
    if candidates:
        meta = candidates[0]
    if meta.get("requires_browser"):
        raise CliError(
            meta.get("browser_message") or "The page requires a browser",
            code="invalid_argument",
        )
    if meta.get("url_fallback"):
        raise CliError(
            "The URL has no extractable identifier; add it manually",
            code="invalid_argument",
        )
    fields = {key: meta[key] for key in _IDENTIFIER_FIELDS if meta.get(key)}
    return client.create_paper(fields=fields, download_pdf=args.download)


def _cmd_papers_update(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    fields: dict[str, str] = {}
    for item in args.field:
        key, separator, value = item.partition("=")
        if not separator or not key.strip():
            raise CliError(f"Invalid --field {item!r}; expected K=V")
        fields[key.strip()] = value
    for name in ("title", "author", "year", "journal", "doi", "abstract", "url"):
        value = getattr(args, name)
        if value is not None:
            fields[name] = value
    return client.update_paper(
        args.key, fields=fields, entry_type=args.entry_type
    )


def _cmd_papers_import_pdf(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.import_pdf(args.path)


def _cmd_papers_download(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    keys = list(args.keys)
    if args.all:
        keys = [item["key"] for item in client.list_papers(limit=5000)["items"]]
    if not keys:
        raise CliError("Provide keys or --all")
    results: dict[str, Any] = {}
    for start in range(0, len(keys), 100):
        results.update(client.batch_download(keys[start : start + 100]))
    return results


def _cmd_papers_touch(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.touch_paper(args.key)


def _cmd_papers_calendar(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.calendar(year=args.year, source=args.source, label=args.label)


def _cmd_papers_trash(args: argparse.Namespace, client: PaperVaultClient) -> list:
    return [client.trash_paper(key) for key in args.keys]


def _cmd_papers_restore(args: argparse.Namespace, client: PaperVaultClient) -> list:
    return [client.restore_paper(key) for key in args.keys]


def _cmd_papers_delete(args: argparse.Namespace, client: PaperVaultClient) -> list:
    _require_yes(args, f"Permanently delete {len(args.keys)} paper(s)")
    return [client.delete_paper(key) for key in args.keys]


def _cmd_trash_empty(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    _require_yes(args, "Empty the trash permanently")
    return client.empty_trash()


def _cmd_labels_delete(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    _require_yes(args, f"Delete label {args.name!r} and its descendants")
    return client.delete_label(args.name)


def _cmd_labels_color(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    target = "text" if getattr(args, "text", False) else "badge"
    return client.set_label_color(args.name, args.color, target)


def _cmd_labels_add(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    results = [
        client.add_label(args.key, label) for label in args.labels
    ]
    return {"results": results}


def _cmd_labels_remove(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    results = [
        client.remove_label(args.key, label) for label in args.labels
    ]
    return {"results": results}


def _cmd_labels_batch(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    operations = _read_json(args.file)
    if not isinstance(operations, list):
        raise CliError("Batch file must contain a JSON list of operations")
    return client.batch_labels(operations)


def _cmd_star_clear(args: argparse.Namespace, client: PaperVaultClient) -> list:
    return [client.remove_star(key) for key in args.keys]


def _cmd_notes_set(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.set_notes(args.key, _read_text(args.file))


def _cmd_notes_inbox_set(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.set_inbox_note(args.key, _read_text(args.file))


def _cmd_files_upload(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.upload_file(
        args.key,
        args.path,
        display_name=args.display_name,
        description=args.description,
    )


def _cmd_files_update(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.update_file(
        args.key,
        args.name,
        display_name=args.display_name,
        description=args.description,
    )


def _cmd_files_delete(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    _require_yes(args, f"Delete file {args.name!r} from {args.key}")
    return client.delete_file(args.key, args.name)


def _cmd_annotations_set(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.save_annotations(
        args.key, args.filename, _read_json(args.file)
    )


def _cmd_annotations_delete(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    _require_yes(args, f"Delete annotations for {args.filename}")
    return client.delete_annotations(args.key, args.filename)


def _cmd_ai_chat(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.ai_chat(
        args.key,
        args.question,
        mode=args.mode,
        strict=args.strict,
        attached_text=args.attached_text,
    )


def _cmd_pdf_note_create(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.pdf_note_create(args.key, args.page, args.selected, args.translated)


def _cmd_pdf_note_update(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.pdf_note_update(args.key, args.note_id, args.translated)


def _cmd_inbox_list(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.inbox_list(
        status=args.status,
        query=args.query,
        limit=args.limit,
        offset=args.offset,
        archived=args.archived,
        sort_by=args.sort_by,
    )


def _cmd_inbox_labels(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    if args.labels is None:
        return client.inbox_get_labels(args.entry_id)
    return client.inbox_set_labels(args.entry_id, args.labels)


def _cmd_inbox_translate(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    if args.title and args.abstract:
        raise CliError("Choose either --title or --abstract")
    entry = client.inbox_get(args.entry_id)
    if args.abstract:
        return client.inbox_translate_abstract(
            args.entry_id, args.text or entry.get("abstract", "")
        )
    return client.inbox_translate_title(
        args.entry_id, args.text or entry.get("title", "")
    )


def _cmd_inbox_rule_create(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.inbox_rule_create(args.type, args.value, args.label, args.memo)


def _cmd_inbox_rule_update(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.inbox_rule_update(
        args.rule_id, args.type, args.value, args.label, args.memo
    )


def _cmd_inbox_rule_delete(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    _require_yes(args, f"Delete inbox rule {args.rule_id}")
    return client.inbox_rule_delete(args.rule_id)


def _cmd_inbox_fetch(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    result = client.inbox_fetch(
        since_days=args.since_days,
        date_from=args.date_from,
        date_to=args.date_to,
        rule_ids=args.rule_id,
        force_rescan=args.force,
    )
    if not args.wait:
        return result
    task_id = result.get("task_id") or result.get("id")
    if not task_id:
        return result
    return _poll(lambda: client.inbox_fetch_progress(task_id), "inbox scan")


def _cmd_citations_refresh_all(
    args: argparse.Namespace, client: PaperVaultClient
) -> dict:
    result = client.citations_refresh_all(force=args.force)
    if not args.wait:
        return result
    return _poll(client.citations_progress, "citation refresh")


def _cmd_duplicates_scan(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.duplicates_scan(include_dismissed=args.include_dismissed)


def _cmd_duplicates_merge(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    _require_yes(args, f"Merge {len(args.keys)} paper(s) and trash the sources")
    fields = _read_json(args.fields)
    payload: dict[str, Any] = {"keys": args.keys, "fields": fields}
    if args.key:
        payload["key"] = args.key
    if args.entry_type:
        payload["entry_type"] = args.entry_type
    return client.duplicates_merge(payload)


def _cmd_duplicates_merge_batch(
    args: argparse.Namespace, client: PaperVaultClient
) -> dict:
    _require_yes(args, "Merge every group in the batch")
    groups = _read_json(args.file)
    if not isinstance(groups, list):
        raise CliError("Batch file must contain a JSON list of key groups")
    return client.duplicates_merge_batch(groups)


def _cmd_duplicates_apply_fix(
    args: argparse.Namespace, client: PaperVaultClient
) -> dict:
    return client.duplicates_apply_correction(args.key, args.field, args.value)


def _cmd_reindex(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    result = client.reindex()
    if not args.wait:
        return result
    return _poll(client.reindex_progress, "index rebuild")


def _cmd_ui_navigate(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    filters: dict[str, Any] = {}
    if args.label:
        filters["labels"] = args.label
    for name in (
        "year",
        "type",
        "preset",
        "query",
        "date_from",
        "date_to",
        "sort_by",
        "sort_dir",
    ):
        value = getattr(args, name)
        if value is not None:
            filters[name] = value
    if args.labels_with_sub:
        filters["label_include_sub"] = True
    payload: dict[str, Any] = {"view": args.view}
    if filters:
        payload["filters"] = filters
    if args.selected_key:
        payload["selected_key"] = args.selected_key
    return client.ui_command("navigate", payload, wait_ms=5000)


def _cmd_ui_open(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    payload: dict[str, Any] = {"key": args.key}
    if args.sidebar_tab:
        payload["sidebar_tab"] = args.sidebar_tab
    return client.ui_command("open_paper", payload, wait_ms=10000)


def _cmd_ui_close(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    if args.all:
        payload = {"mode": "all"}
    elif args.others:
        payload = {"mode": "others", "key": args.others}
    elif args.right:
        payload = {"mode": "right", "key": args.right}
    else:
        payload = {"mode": "one", "key": args.tab}
    return client.ui_command("close_tabs", payload, wait_ms=5000)


def _cmd_ui_filter(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    payload: dict[str, Any] = {}
    if args.label:
        payload["labels"] = args.label
    for name in (
        "year",
        "type",
        "preset",
        "query",
        "date_from",
        "date_to",
        "sort_by",
        "sort_dir",
    ):
        value = getattr(args, name)
        if value is not None:
            payload[name] = value
    if args.labels_with_sub:
        payload["label_include_sub"] = True
    return client.ui_command("set_filter", payload, wait_ms=5000)


def _cmd_ui_preview(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    payload: dict[str, Any] = {}
    if args.show:
        payload["visible"] = True
    if args.hide:
        payload["visible"] = False
    if args.position:
        payload["position"] = args.position
    return client.ui_command("set_preview", payload, wait_ms=5000)


def _cmd_ui_dialog(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    extra: dict[str, Any] = {}
    for item in args.arg:
        key, separator, value = item.partition("=")
        if not separator:
            raise CliError(f"Invalid --arg {item!r}; expected K=V")
        extra[key] = value
    payload: dict[str, Any] = {"name": args.name}
    if extra:
        payload["args"] = extra
    return client.ui_command("show_dialog", payload, wait_ms=5000)


def _cmd_ui_toast(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    payload: dict[str, Any] = {"message": args.message}
    if args.level:
        payload["level"] = args.level
    return client.ui_command("toast", payload, wait_ms=5000)


def _cmd_ui_screenshot(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    result = client.ui_screenshot()
    data = base64.b64decode(result["data_base64"])
    output = Path(args.output)
    output.write_bytes(data)
    return {
        "path": str(output),
        "mime": result.get("mime", "image/png"),
        "bytes": len(data),
    }


def _cmd_ui_wait(args: argparse.Namespace, client: PaperVaultClient) -> dict:
    return client.ui_wait_idle(int(args.wait_seconds * 1000))


def _cmd_mcp(args: argparse.Namespace, client: PaperVaultClient) -> None:
    from paper_vault.mcp_server import main as mcp_main

    mcp_main()


# ── helpers ───────────────────────────────────────────────────────


def _poll(probe: Any, label: str) -> dict:
    """Poll a progress endpoint until it is no longer running."""
    deadline = time.monotonic() + 1800
    while True:
        result = probe()
        status = str(result.get("status") or result.get("phase") or "")
        if status not in {
            "running",
            "started",
            "scanning",
            "queued",
            "cancelling",
            "building",
        }:
            return result
        if time.monotonic() > deadline:
            raise CliError(f"{label} did not finish within 30 minutes")
        time.sleep(0.5)


def _require_yes(args: argparse.Namespace, action: str) -> None:
    if not getattr(args, "yes", False):
        raise CliError(f"{action}. Re-run with --yes to confirm.", code="invalid_argument")


def _read_text(path: str | None) -> str:
    if path == "-":
        return sys.stdin.read()
    if not path:
        raise CliError("Provide --file PATH (or - for stdin)")
    return Path(path).read_text(encoding="utf-8")


def _read_json(path: str) -> Any:
    if path == "-":
        return json.loads(sys.stdin.read())
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _out(args: argparse.Namespace, data: Any, meta: dict | None = None) -> None:
    if getattr(args, "json", False):
        print(
            json.dumps(
                {"ok": True, "data": data, "meta": meta or {}},
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    if getattr(args, "quiet", False):
        if isinstance(data, dict) and "key" in data:
            print(data["key"])
        else:
            print(json.dumps(data, ensure_ascii=False))
        return
    _human(data)


def _human(data: Any) -> None:
    if isinstance(data, list):
        if not data:
            print("(empty)")
        elif isinstance(data[0], dict):
            _table(data)
        else:
            for item in data:
                print(item)
        return
    if isinstance(data, dict):
        if data and all(isinstance(value, (dict, list)) for value in data.values()):
            print(json.dumps(data, ensure_ascii=False, indent=2))
            return
        for key, value in data.items():
            if isinstance(value, (dict, list)):
                print(f"{key}: {json.dumps(value, ensure_ascii=False)}")
            else:
                print(f"{key}: {value}")
        return
    print(data)


def _table(rows: list[dict]) -> None:
    columns = list(rows[0].keys())[:8]
    widths = {column: len(column) for column in columns}
    rendered: list[dict[str, str]] = []
    for row in rows:
        line = {}
        for column in columns:
            value = row.get(column)
            text = (
                json.dumps(value, ensure_ascii=False)
                if isinstance(value, (dict, list))
                else "" if value is None else str(value)
            )
            if len(text) > 40:
                text = text[:37] + "..."
            line[column] = text
            widths[column] = max(widths[column], len(text))
        rendered.append(line)

    header = "  ".join(column.ljust(widths[column]) for column in columns)
    print(header)
    print("  ".join("-" * widths[column] for column in columns))
    for line in rendered:
        print("  ".join(line[column].ljust(widths[column]) for column in columns))


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "mcp":
        return _run(lambda: _cmd_mcp(args, None))

    try:
        instance = discover(
            api_url=args.api_url,
            api_token=args.api_token,
            instance_file=args.instance_file,
        )
        client = PaperVaultClient(
            instance.api_url, instance.api_token, timeout=args.timeout
        )
        if args.command == "status":
            config = client.get_config()
            snapshot = client.ui_snapshot()
            data = {
                "api_url": instance.api_url,
                "source": instance.source,
                "pid": instance.pid,
                "data_dir": config.get("localDataDirHost") or instance.data_dir,
                "version": config.get("version"),
                "renderer_connected": snapshot.get("renderer_connected"),
                "pending_commands": snapshot.get("pending"),
            }
            _out(args, data)
            return 0

        result = args.handler(args, client)
        if result is not None:
            _out(args, result)
        return 0
    except InstanceUnavailable as exc:
        _error(args, exc.code, str(exc))
        return _EXIT_CODES.get(exc.code, EXIT_UNAVAILABLE)
    except ApiError as exc:
        _error(args, exc.code, str(exc), getattr(exc, "details", None))
        return _EXIT_CODES.get(exc.code, 1)
    except CliError as exc:
        _error(args, exc.code, str(exc))
        return _EXIT_CODES.get(exc.code, EXIT_USAGE)
    except KeyboardInterrupt:
        return 130


def _run(action: Any) -> int:
    try:
        action()
        return 0
    except InstanceUnavailable as exc:
        print(f"error: {exc}", file=sys.stderr)
        return _EXIT_CODES.get(exc.code, EXIT_UNAVAILABLE)
    except ApiError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return _EXIT_CODES.get(exc.code, 1)


def _error(
    args: argparse.Namespace,
    code: str,
    message: str,
    details: dict | None = None,
) -> None:
    if getattr(args, "json", False):
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": {
                        "code": code,
                        "message": message,
                        "details": details or {},
                    },
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(f"error: {message}", file=sys.stderr)


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
