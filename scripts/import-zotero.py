#!/usr/bin/env python3
"""Import all papers from a Zotero library into the local data/ directory
with hard-linked files.

Output layout (compatible with Paper Vault's PaperRepository):

  data/
    labels.json          — global label definitions + paper-label mapping
    all_metadata.json    — full metadata for all papers (for bulk queries)
    papers/{key}/
      meta.bib           — BibTeX entry (REQUIRED by backend)
      meta.json          — extra metadata (added_at, tags, etc.)
      files/             — hard-linked copies of attached files
      files.json         — file metadata (display_name, sort_order)
      notes.md           — merged notes as markdown
      annotations.json   — PDF highlights & annotations
      collections        — Zotero collection paths, one per line
      tags               — Zotero tags grouped by manual/auto
      keywords           — paper's own subject keywords

All output lands in data/ under the project root.

Usage:
    uv run scripts/import-zotero.py ~/Zotero
    uv run scripts/import-zotero.py ~/Zotero --limit 5
    uv run scripts/import-zotero.py ~/Zotero --dry-run
"""

import json
import os
import re
import sqlite3
import sys
from argparse import ArgumentParser, Namespace
from datetime import UTC, datetime
from pathlib import Path


def sanitize_bibtex_value(value: str) -> str:
    """Remove unbalanced braces so a value cannot break the entry.

    Balanced groups (Zotero's capitalization protection) are preserved; stray
    braces, which make the entry unparseable, are dropped.
    """
    chars: list[str] = []
    depth = 0
    for char in value:
        if char == "{":
            depth += 1
            chars.append(char)
        elif char == "}":
            if depth > 0:
                depth -= 1
                chars.append(char)
        else:
            chars.append(char)
    if depth:
        remaining = depth
        trimmed: list[str] = []
        for char in reversed(chars):
            if char == "{" and remaining > 0:
                remaining -= 1
                continue
            trimmed.append(char)
        chars = list(reversed(trimmed))
    return "".join(chars)

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def eprint(*args: object, **kwargs: object) -> None:
    print(*args, file=sys.stderr, **kwargs)


def progress_bar(current: int, total: int, width: int = 40) -> str:
    """Return a simple progress bar string."""
    if total == 0:
        return f"[{' ' * width}] {current}/{total}"
    filled = int(width * current / total)
    bar = "=" * (filled - 1) + ">" + " " * (width - filled) if filled > 0 else " " * width
    pct = 100.0 * current / total
    return f"[{bar}] {pct:5.1f}%  {current}/{total}"


def fmt_author(first: str | None, last: str | None) -> str:
    a = (last or "").strip()
    b = (first or "").strip()
    if a and b:
        return f"{a}, {b}"
    return a or b or ""


def sanitise_filename(name: str, max_len: int = 80) -> str:
    """Remove or replace characters that are problematic in filenames.

    Truncates to *max_len* bytes (not chars) to avoid file-name-too-long
    errors.  Appends a short hash when truncated so similar prefixes do
    not collide.
    """
    import hashlib

    name = re.sub(r'[\x00-\x1f/\\:*?"<>|]', "_", name)
    name = name.strip(". ")
    if not name:
        return "_"
    # Truncate to max_len bytes (UTF-8 safe)
    encoded = name.encode("utf-8")
    if len(encoded) <= max_len:
        return name
    digest = hashlib.md5(encoded).hexdigest()[:8]
    # Decode up to max_len - hash_len bytes, then append hash
    suffix = f"_{digest}"
    suffix_bytes = len(suffix.encode("utf-8"))
    # Keep as many complete characters as possible
    while True:
        truncated = encoded[: max_len - suffix_bytes]
        # Decode, ignoring incomplete trailing bytes
        try:
            short = truncated.decode("utf-8")
        except UnicodeDecodeError:
            truncated = truncated[:-1]
            continue
        short = short.rstrip(". ")
        if short:
            return short + suffix
        # Short was empty — just return hash
        return "_" + suffix


# ---------------------------------------------------------------------------
# Database helpers  (reused from explore-zotero.py)
# ---------------------------------------------------------------------------


def open_db(zotero_dir: Path) -> sqlite3.Connection:
    db_path = zotero_dir / "zotero.sqlite"
    if not db_path.is_file():
        eprint(f"Error: 'zotero.sqlite' not found in {zotero_dir.resolve()}")
        sys.exit(1)
    # Open the foreign Zotero database read-only: importing must never change
    # its journal mode or otherwise write to a library Zotero may be using.
    conn = sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


def get_collections(conn: sqlite3.Connection) -> dict[int, dict]:
    rows = conn.execute(
        "SELECT collectionID, collectionName, parentCollectionID FROM collections"
    ).fetchall()
    cols: dict[int, dict] = {}
    for r in rows:
        cols[r["collectionID"]] = {
            "name": r["collectionName"],
            "parentID": r["parentCollectionID"],
        }
    return cols


def build_collection_path_map(cols: dict[int, dict]) -> dict[int, str]:
    path_map: dict[int, str] = {}

    def resolve(cid: int, visiting: set[int] | None = None) -> str:
        if cid in path_map:
            return path_map[cid]
        visiting = visiting or set()
        if cid in visiting:
            # Corrupt parent chain: stop instead of recursing forever.
            info = cols[cid]
            path_map[cid] = info["name"]
            return path_map[cid]
        visiting.add(cid)
        info = cols[cid]
        if info["parentID"] is not None and info["parentID"] in cols:
            parent_path = resolve(info["parentID"], visiting)
            full = f"{parent_path} / {info['name']}"
        else:
            full = info["name"]
        visiting.discard(cid)
        path_map[cid] = full
        return full

    for cid in cols:
        resolve(cid)
    return path_map


def get_item_type_name(conn: sqlite3.Connection, type_id: int) -> str:
    row = conn.execute("SELECT typeName FROM itemTypes WHERE itemTypeID = ?", (type_id,)).fetchone()
    return row["typeName"] if row else "unknown"


def get_all_item_fields(conn: sqlite3.Connection, item_id: int) -> dict[str, str]:
    """Return {fieldName: value} for an item."""
    rows = conn.execute(
        """
        SELECT f.fieldName, dv.value
        FROM itemData id
        JOIN fields f ON f.fieldID = id.fieldID
        JOIN itemDataValues dv ON dv.valueID = id.valueID
        WHERE id.itemID = ?
        """,
        (item_id,),
    ).fetchall()
    return {r["fieldName"]: r["value"] for r in rows}


def get_item_authors(conn: sqlite3.Connection, item_id: int) -> list[dict[str, str | int]]:
    """Return list of {name, type, orderIndex} for an item."""
    rows = conn.execute(
        """
        SELECT c.firstName, c.lastName, ct.creatorType, ic.orderIndex
        FROM itemCreators ic
        JOIN creators c ON c.creatorID = ic.creatorID
        JOIN creatorTypes ct ON ct.creatorTypeID = ic.creatorTypeID
        WHERE ic.itemID = ?
        ORDER BY ic.orderIndex
        """,
        (item_id,),
    ).fetchall()
    return [
        {
            "name": fmt_author(r["firstName"], r["lastName"]),
            "type": r["creatorType"],
            "orderIndex": r["orderIndex"],
        }
        for r in rows
    ]


def get_collection_paths_for_item(
    conn: sqlite3.Connection, item_id: int, col_path_map: dict[int, str]
) -> list[str]:
    rows = conn.execute(
        """
        SELECT c.collectionID
        FROM collectionItems ci
        JOIN collections c ON c.collectionID = ci.collectionID
        WHERE ci.itemID = ?
        ORDER BY c.collectionName
        """,
        (item_id,),
    ).fetchall()
    return [col_path_map.get(r["collectionID"], str(r["collectionID"])) for r in rows]


def get_tags_for_item(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT t.name, it.type
        FROM itemTags it
        JOIN tags t ON t.tagID = it.tagID
        WHERE it.itemID = ?
        ORDER BY t.name
        """,
        (item_id,),
    ).fetchall()
    return [{"name": r["name"], "auto": bool(r["type"])} for r in rows]


def get_item_keywords(conn: sqlite3.Connection, item_id: int) -> list[str]:
    value = conn.execute(
        """
        SELECT dv.value
        FROM itemData id
        JOIN fields f ON f.fieldID = id.fieldID
        JOIN itemDataValues dv ON dv.valueID = id.valueID
        WHERE id.itemID = ? AND f.fieldName = 'subject'
        """,
        (item_id,),
    ).fetchone()
    if not value:
        return []
    parts = re.split(r"[\n;]+", value["value"])
    return [p.strip() for p in parts if p.strip()]


def get_attachments(conn: sqlite3.Connection, item_id: int, zotero_dir: Path) -> list[dict]:
    """Return attachment info.

    Each result: {title, contentType, srcPath, filename, linkMode}.

    Zotero stores attached files at:
        {zotero_dir}/storage/{attachment_item_key}/{filename}
    where attachment_item_key comes from items.key and the filename
    is extracted from itemAttachments.path ("storage:{filename}" or
    "storage:{hash}/{filename}").
    """
    rows = conn.execute(
        """
        SELECT ia.itemID, ia.contentType, ia.path, ia.linkMode, i.key
        FROM itemAttachments ia
        JOIN items i ON i.itemID = ia.itemID
        WHERE ia.parentItemID = ?
        """,
        (item_id,),
    ).fetchall()
    results: list[dict] = []
    for r in rows:
        title = conn.execute(
            """
            SELECT dv.value
            FROM itemData id
            JOIN itemDataValues dv ON dv.valueID = id.valueID
            WHERE id.itemID = ? AND id.fieldID = 1
            """,
            (r["itemID"],),
        ).fetchone()
        title_str = title["value"] if title else "(unnamed attachment)"
        content_type = r["contentType"] or ""
        raw_path = r["path"] or ""
        link_mode = r["linkMode"]
        att_key = r["key"]

        # Extract filename from the path field.
        #   "storage:filename.pdf"           -> filename.pdf
        #   "storage:hash/filename.pdf"      -> filename.pdf
        #   absolute/path/to/file             -> file (linked mode)
        filename: str = ""
        if raw_path.startswith("storage:"):
            rel = raw_path[len("storage:") :]
            # rel may be "filename.pdf" or "hash/filename.pdf"
            filename = Path(rel).name
        elif raw_path:
            filename = Path(raw_path).name

        # Resolve the actual file on disk.
        # Stored files live under storage/{attachment_key}/.
        src_path: str | None = None
        if raw_path.startswith("storage:"):
            candidate = (zotero_dir / "storage" / att_key / filename).resolve()
            if candidate.exists():
                src_path = str(candidate)
        elif raw_path:
            candidate = Path(raw_path)
            if candidate.exists():
                src_path = str(candidate.resolve())

        link_mode_label = {0: "stored", 1: "linked", 2: "linked_dir", 3: "url"}.get(
            link_mode, str(link_mode)
        )

        results.append(
            {
                "title": title_str,
                "contentType": content_type,
                "srcPath": src_path,
                "filename": filename,
                "linkMode": link_mode_label,
            }
        )
    return results


def get_notes_for_item(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    rows = conn.execute(
        """
        SELECT itemID, title, note
        FROM itemNotes
        WHERE parentItemID = ?
        ORDER BY itemID
        """,
        (item_id,),
    ).fetchall()
    results: list[dict] = []
    for r in rows:
        note_html = r["note"] or ""
        plain = re.sub(r"<[^>]+>", "", note_html).strip()
        results.append(
            {
                "noteID": r["itemID"],
                "title": r["title"] or "(untitled note)",
                "text": plain,
                "html": note_html,
            }
        )
    return results


def get_annotations_for_item(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    att_rows = conn.execute(
        "SELECT itemID FROM itemAttachments WHERE parentItemID = ?",
        (item_id,),
    ).fetchall()
    att_ids = tuple(r["itemID"] for r in att_rows)
    if not att_ids:
        return []

    placeholders = ",".join("?" for _ in att_ids)
    rows = conn.execute(
        f"""
        SELECT ia.text, ia.comment, ia.color, ia.pageLabel, ia.type,
               ia.sortIndex
        FROM itemAnnotations ia
        WHERE ia.parentItemID IN ({placeholders})
        ORDER BY ia.sortIndex
        """,
        att_ids,
    ).fetchall()
    type_labels = {1: "highlight", 2: "underline", 6: "area"}
    results: list[dict] = []
    for r in rows:
        results.append(
            {
                "text": r["text"] or "",
                "comment": r["comment"] or "",
                "color": r["color"] or "#000000",
                "page": r["pageLabel"] or "",
                "type": type_labels.get(r["type"], str(r["type"])),
            }
        )
    return results


# ---------------------------------------------------------------------------
# Zotero-to-BibTeX mapping
# ---------------------------------------------------------------------------


# Zotero itemTypeName -> BibTeX entry type
ZOTERO_TO_BIBTEX_TYPE: dict[str, str] = {
    "journalArticle": "article",
    "preprint": "article",
    "book": "book",
    "bookSection": "incollection",
    "conferencePaper": "inproceedings",
    "thesis": "phdthesis",
    "report": "techreport",
    "patent": "patent",
    "webpage": "misc",
    "blogPost": "misc",
    "magazineArticle": "article",
    "newspaperArticle": "article",
    "encyclopediaArticle": "incollection",
    "dictionaryEntry": "incollection",
    "document": "techreport",
    "dataset": "misc",
    "computerProgram": "software",
    "manuscript": "unpublished",
    "presentation": "misc",
    "interview": "misc",
    "film": "misc",
    "videoRecording": "misc",
    "audioRecording": "misc",
    "podcast": "misc",
    "radioBroadcast": "misc",
    "tvBroadcast": "misc",
    "artwork": "misc",
    "map": "misc",
    "bill": "misc",
    "case": "misc",
    "hearing": "misc",
    "statute": "misc",
    "email": "misc",
    "instantMessage": "misc",
    "forumPost": "misc",
    "letter": "misc",
    "standard": "misc",
    "annotation": "misc",
    "attachment": "misc",
    "note": "misc",
}


# Zotero fieldName -> BibTeX fieldName
ZOTERO_TO_BIBTEX_FIELD: dict[str, str] = {
    "title": "title",
    "abstractNote": "abstract",
    "publicationTitle": "journal",
    "DOI": "doi",
    "url": "url",
    "volume": "volume",
    "issue": "number",
    "pages": "pages",
    "publisher": "publisher",
    "place": "address",
    "edition": "edition",
    "series": "series",
    "seriesTitle": "series",
    "seriesNumber": "number",
    "ISBN": "isbn",
    "ISSN": "issn",
    "language": "language",
    "shortTitle": "shorttitle",
    "journalAbbreviation": "journaltitle",
    "archive": "archive",
    "archiveLocation": "archivelocation",
    "callNumber": "callnumber",
    "libraryCatalog": "library",
    "rights": "rights",
    "PMID": "pmid",
    "PMCID": "pmcid",
    "citationKey": "citationkey",
    "extra": "note",
}


# Fields whose value is a date — we extract only the year
DATE_FIELDS = {"date", "originalDate", "issueDate", "filingDate", "priorityDate", "dateEnacted"}

# Fields to skip in BibTeX output
SKIP_FIELDS = {"title", "abstractNote", "extra", "citationKey"} | DATE_FIELDS
# (title is handled separately; abstract is optional; extra goes to note field from mapping)


def extract_year(date_str: str) -> str:
    """Extract the 4-digit year from a date string."""
    m = re.match(r"(\d{4})", date_str.strip())
    return m.group(1) if m else ""


def format_authors_bibtex(authors: list[dict]) -> str:
    """Format Zotero authors into BibTeX author string.

    Input:  [{"name": "Rosen, Clifford J.", "type": "author"}, ...]
    Output: "Rosen, Clifford J. and Ingelfinger, Julie R."
    """
    names: list[str] = []
    for a in authors:
        names.append(a["name"])
    return " and ".join(names)


def build_bibtex_entry(
    item_key: str,
    item_type: str,
    field_dict: dict[str, str],
    authors: list[dict],
) -> str:
    """Build a BibTeX string for a paper imported from Zotero."""
    bib_type = ZOTERO_TO_BIBTEX_TYPE.get(item_type, "misc")
    lines: list[str] = [f"@{bib_type}{{{item_key},"]

    # Title
    title = field_dict.get("title", "").strip()
    if title:
        lines.append(f"  title = {{{sanitize_bibtex_value(title)}}},")

    # Author
    if authors:
        author_str = format_authors_bibtex(authors)
        lines.append(f"  author = {{{sanitize_bibtex_value(author_str)}}},")

    # Year (extract from date field)
    date_val = field_dict.get("date", "").strip()
    year = extract_year(date_val)
    if not year:
        for df in ["originalDate", "issueDate", "filingDate", "priorityDate"]:
            v = field_dict.get(df, "").strip()
            y = extract_year(v)
            if y:
                year = y
                break
    if year:
        lines.append(f"  year = {{{year}}},")

    # Map remaining fields
    preferred = ["journal", "volume", "number", "pages", "publisher", "doi", "url"]
    added: set[str] = set()

    def add_field(bib_name: str, value: str) -> None:
        if bib_name in added:
            return
        added.add(bib_name)
        lines.append(f"  {bib_name} = {{{sanitize_bibtex_value(value)}}},")

    # First add preferred fields in order
    for bib_name in preferred:
        for zotero_name, mapped in ZOTERO_TO_BIBTEX_FIELD.items():
            if mapped == bib_name and zotero_name in field_dict:
                val = field_dict[zotero_name].strip()
                if val:
                    add_field(bib_name, val)

    # Then add remaining mapped fields that haven't been added yet
    for zotero_name, bib_name in ZOTERO_TO_BIBTEX_FIELD.items():
        if zotero_name in SKIP_FIELDS or zotero_name == "extra":
            continue
        if bib_name in added:
            continue
        val = field_dict.get(zotero_name, "").strip()
        if val:
            add_field(bib_name, val)

    lines.append("}")
    return "\n".join(lines)


def hardlink_file(src: str, dst: Path, dry_run: bool) -> bool:
    """Create a hard link from src to dst (atomically via temp name).

    Sets permissions to 0o666 after linking, matching the backend's
    save_file() behaviour so all processes can access the files.

    Falls back to a regular copy (shutil.copy2) when the source and
    destination are on different filesystems (Errno 18 / EXDEV).
    """
    import shutil

    if dst.exists():
        return True  # already present
    if dry_run:
        eprint(f"    [dry-run] link {src} -> {dst}")
        return True
    # Use a temporary name so a partial write is never visible
    tmp = dst.with_suffix(dst.suffix + ".tmp")
    try:
        os.link(src, str(tmp))
    except OSError as exc:
        if exc.errno == 18:  # EXDEV: cross-device link, fall back to copy
            try:
                shutil.copy2(src, str(tmp))
            except OSError as exc2:
                eprint(f"    [warn] failed to copy {src}: {exc2}")
                if tmp.exists():
                    tmp.unlink()
                return False
        else:
            eprint(f"    [warn] failed to link {src}: {exc}")
            if tmp.exists():
                tmp.unlink()
            return False
    try:
        os.replace(str(tmp), str(dst))
        dst.chmod(0o666)
    except PermissionError:
        return True
    except OSError as exc:
        eprint(f"    [warn] failed to finalize {dst}: {exc}")
        if tmp.exists():
            tmp.unlink()
        return False
    return True


def resolve_paper_dir(base: Path, key: str) -> Path:
    """Return a non-existent path for a paper directory.

    If `base / papers / key` does not exist, use it as-is.
    Otherwise append a numeric suffix (_1, _2, ...) until we
    find a free path.
    """
    candidate = base / "papers" / key
    if not candidate.exists():
        return candidate
    # Conflict — find the next available slot
    suffix = 1
    while True:
        candidate = base / "papers" / f"{key}_{suffix}"
        if not candidate.exists():
            return candidate
        suffix += 1


def write_text_file(path: Path, lines: list[str], dry_run: bool) -> None:
    """Write a simple text file (one item per line)."""
    if dry_run:
        eprint(f"    [dry-run] write {path} ({len(lines)} lines)")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_json_file(path: Path, data: object, dry_run: bool) -> None:
    """Write a JSON file."""
    if dry_run:
        eprint(f"    [dry-run] write {path}")
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=str), encoding="utf-8")


# ---------------------------------------------------------------------------
# Per-paper import
# ---------------------------------------------------------------------------


def import_paper(
    conn: sqlite3.Connection,
    item_id: int,
    zotero_dir: Path,
    output_dir: Path,
    col_path_map: dict[int, str],
    dry_run: bool,
    no_files: bool,
    stats: dict,
) -> dict | None:
    """Import a single paper and return its metadata dict."""
    # --- Basic info ---
    item_row = conn.execute(
        "SELECT itemID, key, itemTypeID, dateAdded, dateModified, libraryID "
        "FROM items WHERE itemID = ?",
        (item_id,),
    ).fetchone()
    if not item_row:
        return None

    item_key = item_row["key"]
    item_type = get_item_type_name(conn, item_row["itemTypeID"])
    field_dict = get_all_item_fields(conn, item_id)
    authors = get_item_authors(conn, item_id)
    collection_paths = get_collection_paths_for_item(conn, item_id, col_path_map)
    tags = get_tags_for_item(conn, item_id)
    keywords = get_item_keywords(conn, item_id)
    attachments = get_attachments(conn, item_id, zotero_dir)
    notes = get_notes_for_item(conn, item_id)
    annotations = get_annotations_for_item(conn, item_id)

    # Resolve paper directory (handle key conflicts)
    paper_dir = resolve_paper_dir(output_dir, item_key)
    actual_key = paper_dir.name
    if actual_key != item_key:
        eprint(f"    [info] directory conflict: '{item_key}' -> '{actual_key}'")
        stats["renamed"] += 1

    if not dry_run:
        paper_dir.mkdir(parents=True, exist_ok=True)

    # ================================================================
    # 1. meta.bib — BibTeX entry (primary data file, required by backend)
    # ================================================================
    bibtex = build_bibtex_entry(actual_key, item_type, field_dict, authors)
    bib_path = paper_dir / "meta.bib"
    if dry_run:
        eprint(f"    [dry-run] write {bib_path}")
    else:
        bib_path.write_text(bibtex + "\n", encoding="utf-8")
    stats["meta"] += 1

    # ================================================================
    # 2. meta.json — extra metadata (added_at, collections, tags, etc.)
    # ================================================================
    meta: dict = {
        "added_at": str(item_row["dateAdded"]),
        "collections": collection_paths,
        "tags": tags,
        "keywords": keywords,
        "zotero_itemID": item_id,
        "zotero_type": item_type,
        "zotero_dateModified": str(item_row["dateModified"]),
    }
    write_json_file(paper_dir / "meta.json", meta, dry_run)

    # ================================================================
    # 3. collections (plain text, one per line)
    # ================================================================
    if collection_paths:
        write_text_file(paper_dir / "collections", collection_paths, dry_run)
        stats["collections"] += 1

    # ================================================================
    # 4. tags (plain text, grouped by manual/auto)
    # ================================================================
    if tags:
        tag_lines = []
        manual = [t["name"] for t in tags if not t["auto"]]
        auto = [t["name"] for t in tags if t["auto"]]
        if manual:
            tag_lines.append("# manual")
            tag_lines.extend(manual)
        if auto:
            tag_lines.append("# auto")
            tag_lines.extend(auto)
        write_text_file(paper_dir / "tags", tag_lines, dry_run)
        stats["tags"] += 1

    # ================================================================
    # 5. keywords (plain text, one per line)
    # ================================================================
    if keywords:
        write_text_file(paper_dir / "keywords", keywords, dry_run)
        stats["keywords"] += 1

    # ================================================================
    # 6. files/ — hard-linked attachments + files.json metadata
    # ================================================================
    files_meta: dict[str, dict] = {}
    files_imported = 0
    files_dir = paper_dir / "files"
    if not dry_run and not no_files:
        files_dir.mkdir(parents=True, exist_ok=True)
    for att in [] if no_files else attachments:
        if not att["srcPath"]:
            continue  # URL-only attachment, skip
        dst = files_dir / att["filename"]
        if not hardlink_file(att["srcPath"], dst, dry_run):
            continue
        files_imported += 1
        stats["files_total"] += 1
        # Record file metadata for the backend's files.json
        disp_name = att["title"]
        if disp_name in ("(unnamed attachment)", ""):
            disp_name = att["filename"]
        files_meta[att["filename"]] = {
            "display_name": disp_name,
            "sort_order": files_imported,
        }

    if files_imported > 0:
        stats["files_with"] += 1
        write_json_file(paper_dir / "files.json", files_meta, dry_run)

    # ================================================================
    # 7. notes.md — merged into one markdown file (backend expects this)
    # ================================================================
    if notes:
        md_parts: list[str] = []
        note_index: list[dict] = []
        for n_idx, note in enumerate(notes, 1):
            md_parts.append(f"## {note['title']}\n")
            md_parts.append(note["text"] + "\n")
            note_index.append(
                {
                    "order": n_idx,
                    "noteID": note["noteID"],
                    "title": note["title"],
                }
            )
        md_content = "\n".join(md_parts).strip() + "\n"
        md_path = paper_dir / "notes.md"
        if dry_run:
            eprint(f"    [dry-run] write {md_path} ({len(notes)} note(s))")
        else:
            md_path.write_text(md_content, encoding="utf-8")
        stats["notes"] += 1
        meta["notes"] = note_index  # record in meta.json too
        write_json_file(paper_dir / "meta.json", meta, dry_run)

    # ================================================================
    # 8. annotations.json
    # ================================================================
    if annotations:
        write_json_file(paper_dir / "annotations.json", annotations, dry_run)
        stats["annotations"] += 1

    # Return the metadata dict used for all_metadata.json
    return {
        "key": actual_key,
        "itemID": item_id,
        "zotero_key": item_key,
        "type": item_type,
        "bibtex_key": actual_key,
        "title": field_dict.get("title", ""),
        "date": field_dict.get("date", ""),
        "dateAdded": str(item_row["dateAdded"]),
        "dateModified": str(item_row["dateModified"]),
        "DOI": field_dict.get("DOI", ""),
        "url": field_dict.get("url", ""),
        "abstractNote": field_dict.get("abstractNote", ""),
        "publicationTitle": field_dict.get("publicationTitle", ""),
        "authors": authors,
        "collections": collection_paths,
        "tags": tags,
        "keywords": keywords,
        "notes_count": len(notes),
        "annotations_count": len(annotations),
        "attachments_count": files_imported,
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> Namespace:
    parser = ArgumentParser(
        description="Import all papers from a Zotero library into the local "
        "data/ directory with hard-linked files."
    )
    parser.add_argument(
        "zotero_dir",
        type=Path,
        help="Path to the Zotero data directory (containing zotero.sqlite and storage/)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Only show what would be done, without writing anything",
    )
    parser.add_argument(
        "--no-files",
        action="store_true",
        help="Skip importing attached files (meta only)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Limit number of papers to import (0 = all)",
    )
    parser.add_argument(
        "--reindex",
        action="store_true",
        help="Rebuild the SQLite index after import (avoids slow rebuild on next app start)",
    )
    return parser.parse_args(argv)


def main() -> None:
    args = parse_args()
    zotero_dir = args.zotero_dir.resolve()
    dry_run = args.dry_run
    limit = args.limit

    if not zotero_dir.is_dir():
        eprint(f"Error: source directory not found: {zotero_dir}")
        sys.exit(1)

    # Default data directory follows XDG Base Directory spec
    xdg_data = Path(os.getenv("XDG_DATA_HOME", Path.home() / ".local" / "share"))
    data_dir = Path(os.getenv("PAPER_VAULT_DATA_DIR", str(xdg_data / "paper-vault"))).resolve()

    conn = open_db(zotero_dir)

    # Build collection path map once
    cols = get_collections(conn)
    col_path_map = build_collection_path_map(cols)

    # Gather papers: all non-trash, non-note, non-attachment items
    papers = conn.execute(
        """
        SELECT itemID, key, itemTypeID, dateAdded
        FROM items
        WHERE itemTypeID != 1
          AND itemTypeID NOT IN (
              SELECT itemTypeID FROM itemTypes
              WHERE typeName IN ('note', 'attachment')
          )
        ORDER BY dateAdded DESC
        """
    ).fetchall()

    total = len(papers)
    display_total = min(total, limit) if limit > 0 else total

    print()
    print(f"  Papers found in Zotero : {total}")
    print(f"  Papers to import       : {display_total}")
    print(f"  Output directory       : {data_dir}")
    if dry_run:
        print("  Mode                   : DRY RUN (nothing written)")
    print(f"  Source                 : {zotero_dir}")
    print()

    if not dry_run:
        data_dir.mkdir(parents=True, exist_ok=True)

    stats: dict = {
        "meta": 0,
        "collections": 0,
        "tags": 0,
        "keywords": 0,
        "files_total": 0,
        "files_with": 0,
        "notes": 0,
        "annotations": 0,
        "renamed": 0,
    }

    all_meta: list[dict] = []

    for idx, paper in enumerate(papers, 1):
        if limit > 0 and idx > limit:
            break

        item_id = paper["itemID"]
        title = conn.execute(
            """
            SELECT dv.value
            FROM itemData id
            JOIN itemDataValues dv ON dv.valueID = id.valueID
            WHERE id.itemID = ? AND id.fieldID = 1
            """,
            (item_id,),
        ).fetchone()
        title_str = (title["value"] if title else "(untitled)")[:60]

        # Progress bar to stdout, detail to stderr
        bar = progress_bar(idx, display_total)
        print(f"\r  {bar}  {title_str}    ", end="", flush=True)
        eprint(f"    key={paper['key']}")

        meta = import_paper(
            conn, item_id, zotero_dir, data_dir, col_path_map, dry_run, args.no_files, stats
        )
        if meta:
            all_meta.append(meta)

    # Clear progress line
    print()
    print()

    # Write global all_metadata.json
    all_meta_path = data_dir / "all_metadata.json"
    write_json_file(all_meta_path, all_meta, dry_run)

    # ------------------------------------------------------------------
    # Update labels.json with import-date label + Zotero collections
    # ------------------------------------------------------------------
    import_label = "imported-" + datetime.now().strftime("%Y%m%d")
    labels_path = data_dir / "labels.json"
    if not dry_run:
        # Load existing labels (or start fresh)
        if labels_path.exists():
            labels_data = json.loads(labels_path.read_text(encoding="utf-8"))
        else:
            labels_data = {"labels": [], "paper_labels": {}}

        # Ensure the import-date label exists globally
        if import_label not in labels_data["labels"]:
            labels_data["labels"].append(import_label)

        for meta in all_meta:
            key = meta["key"]
            if key not in labels_data["paper_labels"]:
                labels_data["paper_labels"][key] = []

            # --- import-date label ---
            if import_label not in labels_data["paper_labels"][key]:
                labels_data["paper_labels"][key].append(import_label)

            # --- Zotero collections as labels ---
            for col_path in meta.get("collections", []):
                if col_path not in labels_data["labels"]:
                    labels_data["labels"].append(col_path)
                if col_path not in labels_data["paper_labels"][key]:
                    labels_data["paper_labels"][key].append(col_path)

        # Sort labels list for consistent display
        labels_data["labels"] = sorted(labels_data["labels"])

        labels_path.write_text(
            json.dumps(labels_data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    else:
        eprint(
            f"    [dry-run] add label '{import_label}' + collections to "
            f"{len(all_meta)} papers in {labels_path}"
        )

    # Summary
    print()
    print("=" * 60)
    print("  Import summary")
    print("=" * 60)
    if dry_run:
        print("  (dry run \u2014 nothing was written)")
    print(f"  Papers processed       : {len(all_meta)}")
    print(f"  meta.json written      : {stats['meta']}")
    print(f"  With collections       : {stats['collections']}")
    print(f"  With tags              : {stats['tags']}")
    print(f"  With keywords          : {stats['keywords']}")
    print(f"  With files (hardlinked): {stats['files_with']}")
    print(f"  Files hardlinked total : {stats['files_total']}")
    print(f"  With notes             : {stats['notes']}")
    print(f"  With annotations       : {stats['annotations']}")
    if stats["renamed"] > 0:
        print(f"  Directories renamed    : {stats['renamed']} (key conflicts)")
    print(f"  Import-date label      : {import_label}")
    print(f"  all_metadata.json      : {all_meta_path}")
    print(f"  labels.json updated    : {labels_path}")

    # ------------------------------------------------------------------
    # Rebuild index (optional, avoids slow rebuild on next app start)
    # ------------------------------------------------------------------
    if args.reindex and not dry_run:
        print()
        print("  Rebuilding index...")
        sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
        from paper_vault.db_index import SCHEMA_SQL  # type: ignore

        idx_path = data_dir / "index.db"
        idx_path.parent.mkdir(parents=True, exist_ok=True)
        cxn = sqlite3.connect(str(idx_path))
        cxn.execute("PRAGMA journal_mode=WAL")
        cxn.execute("PRAGMA busy_timeout=30000")

        cxn.executescript(SCHEMA_SQL)
        cur = cxn.cursor()
        cur.execute("BEGIN")
        batch = 0
        for meta in all_meta:
            key = meta["key"]
            labels_list = labels_data["paper_labels"].get(key, [])  # type: ignore
            labels_str = ",".join(labels_list)
            has_pdf = 1 if meta["attachments_count"] > 0 else 0
            has_notes = 1 if meta["notes_count"] > 0 else 0
            # Extract author & year from meta for index
            authors = meta.get("authors", [])
            author_str = "; ".join(a["name"] for a in authors)
            year_str = ""
            date_str = meta.get("date", "")
            if date_str:
                m = re.match(r"(\d{4})", date_str)
                if m:
                    year_str = m.group(1)
            cur.execute(
                """INSERT OR REPLACE INTO papers
                (key, entry_type, title, author, year, raw_bib, fields_json,
                 star, added_at, last_read_at, labels,
                 has_pdf, file_count, has_notes, has_ai_data, translated_title)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    key,
                    meta["type"],
                    meta.get("title", ""),
                    author_str,
                    year_str,
                    "",
                    "{}",
                    None,
                    meta.get("dateAdded", ""),
                    None,
                    labels_str,
                    has_pdf,
                    meta["attachments_count"],
                    has_notes,
                    0,
                    None,
                ),
            )
            batch += 1
            if batch >= 500:
                cur.execute("COMMIT")
                cur.execute("BEGIN")
                batch = 0
        cur.execute("COMMIT")

        # Rebuild FTS index
        cxn.execute("INSERT INTO papers_fts(papers_fts) VALUES('rebuild')")
        cxn.commit()
        count_row = cxn.execute("SELECT COUNT(*) FROM papers").fetchone()
        indexed_total = count_row[0] if count_row else 0
        cxn.execute(
            "UPDATE _meta SET rebuilt_at=?, paper_count=?",
            (datetime.now(UTC).isoformat(), indexed_total),
        )
        cxn.commit()
        cxn.close()
        print(f"  Index rebuilt: {indexed_total} papers indexed → {idx_path}")

    conn.close()


if __name__ == "__main__":
    main()
