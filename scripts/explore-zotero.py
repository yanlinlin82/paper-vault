#!/usr/bin/env python3
"""Explore a Zotero data directory and display the full library information.

Queries the Zotero SQLite database (zotero.sqlite) and walks the storage/
directory to show every paper, its metadata, collections, tags, attached
files, and annotations.

Usage:
    uv run scripts/explore-zotero.py /path/to/zotero/data/directory
"""

import sqlite3
import sys
from argparse import ArgumentParser, Namespace
from collections import defaultdict
from datetime import datetime
from pathlib import Path

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def eprint(*args: object, **kwargs: object) -> None:
    print(*args, file=sys.stderr, **kwargs)


def fmt_date(date_str: str | None) -> str:
    """Return a short human-readable date, or '—' if empty."""
    if not date_str:
        return "—"
    try:
        dt = datetime.strptime(date_str.strip(), "%Y-%m-%d %H:%M:%S")
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        pass
    try:
        dt = datetime.fromisoformat(date_str.strip())
        return dt.strftime("%Y-%m-%d")
    except ValueError:
        return date_str.strip()[:10]


def fmt_author(first: str | None, last: str | None) -> str:
    a = (last or "").strip()
    b = (first or "").strip()
    if a and b:
        return f"{a}, {b}"
    return a or b or "—"


# ---------------------------------------------------------------------------
# Database queries
# ---------------------------------------------------------------------------


def open_db(zotero_dir: Path) -> sqlite3.Connection:
    db_path = zotero_dir / "zotero.sqlite"
    if not db_path.is_file():
        eprint(f"Error: 'zotero.sqlite' not found in {zotero_dir.resolve()}")
        sys.exit(1)
    # Read-only: never modify the user's Zotero database or its journal mode.
    conn = sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=30000")
    return conn


def get_collections(conn: sqlite3.Connection) -> dict[int, dict]:
    """Return {collectionID: {name, parentID, key}}."""
    rows = conn.execute(
        """
        SELECT collectionID, collectionName, parentCollectionID, key
        FROM collections
        """
    ).fetchall()
    cols: dict[int, dict] = {}
    for r in rows:
        cols[r["collectionID"]] = {
            "name": r["collectionName"],
            "parentID": r["parentCollectionID"],
            "key": r["key"],
        }
    return cols


def build_collection_tree(
    cols: dict[int, dict],
) -> dict[int, list[dict]]:
    """Return a list-of-children-per-parent mapping for display."""
    children: dict[int, list[dict]] = defaultdict(list)
    root_children: list[dict] = []
    for cid, info in cols.items():
        node = {"id": cid, "name": info["name"], "children": []}
        if info["parentID"] is None:
            root_children.append(node)
        else:
            children[info["parentID"]].append(node)

    def attach(parent_id: int, node_list: list[dict]) -> None:
        for node in node_list:
            node["children"] = children.get(node["id"], [])
            attach(node["id"], node["children"])

    for node in root_children:
        attach(node["id"], node["children"])
    return root_children


def display_collections(indent: str, nodes: list[dict]) -> None:
    if not nodes:
        return
    for i, node in enumerate(nodes):
        is_last = i == len(nodes) - 1
        connector = "└── " if is_last else "├── "
        print(f"{indent}{connector}{node['name']}")
        next_prefix = "    " if is_last else "│   "
        display_collections(indent + next_prefix, node["children"])


def get_item_type_name(conn: sqlite3.Connection, type_id: int) -> str:
    row = conn.execute("SELECT typeName FROM itemTypes WHERE itemTypeID = ?", (type_id,)).fetchone()
    return row["typeName"] if row else "unknown"


def get_item_field(conn: sqlite3.Connection, item_id: int, field_name: str) -> str | None:
    """Get a single text field value for an item (e.g. title, date, DOI)."""
    row = conn.execute(
        """
        SELECT dv.value
        FROM itemData id
        JOIN fields f ON f.fieldID = id.fieldID
        JOIN itemDataValues dv ON dv.valueID = id.valueID
        WHERE id.itemID = ? AND f.fieldName = ?
        """,
        (item_id, field_name),
    ).fetchone()
    return row["value"] if row else None


def get_item_authors(conn: sqlite3.Connection, item_id: int) -> list[str]:
    """Return a list of author strings for an item."""
    rows = conn.execute(
        """
        SELECT c.firstName, c.lastName
        FROM itemCreators ic
        JOIN creators c ON c.creatorID = ic.creatorID
        JOIN creatorTypes ct ON ct.creatorTypeID = ic.creatorTypeID
        WHERE ic.itemID = ?
        ORDER BY ic.orderIndex
        """,
        (item_id,),
    ).fetchall()
    return [fmt_author(r["firstName"], r["lastName"]) for r in rows]


# ---------------------------------------------------------------------------
# Enhanced data queries
# ---------------------------------------------------------------------------


def build_collection_path_map(
    cols: dict[int, dict],
) -> dict[int, str]:
    """Build a mapping from collectionID to full path string.

    e.g. "2025 / 2025-03 / 2025-03-08"
    """
    # First, sort so parents are processed before children
    # Topological sort: find root nodes and then walk down
    path_map: dict[int, str] = {}

    def resolve(cid: int, visiting: set[int] | None = None) -> str:
        if cid in path_map:
            return path_map[cid]
        visiting = visiting or set()
        if cid in visiting:
            # Corrupt parent chain: stop instead of recursing forever.
            path_map[cid] = cols[cid]["name"]
            return path_map[cid]
        visiting.add(cid)
        info = cols[cid]
        name = info["name"]
        if info["parentID"] is not None and info["parentID"] in cols:
            parent_path = resolve(info["parentID"], visiting)
            full = f"{parent_path} / {name}"
        else:
            full = name
        visiting.discard(cid)
        path_map[cid] = full
        return full

    for cid in cols:
        resolve(cid)

    return path_map


def get_collection_paths_for_item(
    conn: sqlite3.Connection,
    item_id: int,
    col_path_map: dict[int, str],
) -> list[str]:
    """Return the full collection path(s) for a given item."""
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
    return [col_path_map.get(r["collectionID"], r["collectionID"]) for r in rows]


def get_tags_for_item(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    """Return a list of {name, type} for tags on an item.

    type: 0 = manual tag, 1 = automatic tag (e.g. from PubMed import).
    """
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
    """Get paper's own keywords from the 'subject' field in itemData.

    This is distinct from Zotero tags — it's the keywords assigned by the
    paper's authors or databases (e.g. MeSH terms stored in the 'subject'
    field).
    """
    value = get_item_field(conn, item_id, "subject")
    if not value:
        return []
    # Keywords may be separated by newlines, semicolons, or commas
    import re

    parts = re.split(r"[\n;]+", value)
    return [p.strip() for p in parts if p.strip()]


def get_attachments(conn: sqlite3.Connection, item_id: int, zotero_dir: Path) -> list[dict]:
    """Return attachment info for the given item.

    Each result: {title, content_type, path, full_path, link_mode, filename}.
    """
    rows = conn.execute(
        """
        SELECT ia.itemID, ia.contentType, ia.path, ia.linkMode
        FROM itemAttachments ia
        WHERE ia.parentItemID = ?
        """,
        (item_id,),
    ).fetchall()
    results: list[dict] = []
    for r in rows:
        title = get_item_field(conn, r["itemID"], "title") or "(unnamed attachment)"
        content_type = r["contentType"] or "—"
        raw_path = r["path"] or ""
        link_mode = r["linkMode"]

        full_path: str | None = None
        filename: str = ""
        if raw_path.startswith("storage:"):
            rel = raw_path[len("storage:") :]
            candidate = (zotero_dir / "storage" / rel).resolve()
            if candidate.exists():
                full_path = str(candidate)
                filename = candidate.name
            else:
                filename = Path(rel).name
        else:
            candidate = Path(raw_path)
            if candidate.exists():
                full_path = str(candidate.resolve())
                filename = candidate.name
            else:
                filename = candidate.name

        link_mode_label = {0: "stored", 1: "linked", 2: "linked_dir", 3: "url"}.get(
            link_mode, str(link_mode)
        )

        results.append(
            {
                "title": title,
                "content_type": content_type,
                "raw_path": raw_path,
                "full_path": full_path,
                "link_mode": link_mode_label,
                "filename": filename,
            }
        )
    return results


def get_annotations_for_item(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    """Return annotations (highlights, notes) for an item's PDFs.

    Annotations belong to attachment items (PDFs), not directly to
    the paper item.  So we first find all child attachments of the
    paper, then collect annotations on each attachment.
    """
    # Step 1: find all attachment itemIDs belonging to this paper
    att_rows = conn.execute(
        "SELECT itemID FROM itemAttachments WHERE parentItemID = ?",
        (item_id,),
    ).fetchall()
    att_ids = tuple(r["itemID"] for r in att_rows)
    if not att_ids:
        return []

    # Step 2: find annotations on those attachments
    placeholders = ",".join("?" for _ in att_ids)
    rows = conn.execute(
        f"""
        SELECT ia.text, ia.comment, ia.color, ia.pageLabel, ia.type,
               ia.parentItemID
        FROM itemAnnotations ia
        WHERE ia.parentItemID IN ({placeholders})
        ORDER BY ia.parentItemID, ia.sortIndex
        """,
        att_ids,
    ).fetchall()
    type_labels = {1: "highlight", 2: "underline", 6: "area"}
    results: list[dict] = []
    for r in rows:
        text = r["text"] or ""
        comment = r["comment"] or ""
        # Truncate long annotation text for display
        if len(text) > 120:
            text = text[:117] + "..."
        if len(comment) > 120:
            comment = comment[:117] + "..."
        results.append(
            {
                "text": text,
                "comment": comment,
                "color": r["color"] or "#000000",
                "page": r["pageLabel"] or "?",
                "type": type_labels.get(r["type"], str(r["type"])),
            }
        )
    return results


def get_notes_for_item(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    """Return child notes for the given item."""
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
        note_text = r["note"] or ""
        # Strip HTML tags for a plain-text preview
        import re

        plain = re.sub(r"<[^>]+>", "", note_text).strip()
        if len(plain) > 200:
            plain = plain[:197] + "..."
        results.append(
            {
                "title": r["title"] or "(untitled note)",
                "preview": plain,
            }
        )
    return results


def get_item_relations(conn: sqlite3.Connection, item_id: int) -> list[dict]:
    """Return relation predicates and objects for an item."""
    rows = conn.execute(
        """
        SELECT rp.predicate, ir.object
        FROM itemRelations ir
        JOIN relationPredicates rp ON rp.predicateID = ir.predicateID
        WHERE ir.itemID = ?
        """,
        (item_id,),
    ).fetchall()
    return [{"predicate": r["predicate"], "object": r["object"]} for r in rows]


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> Namespace:
    parser = ArgumentParser(description="Explore a Zotero data directory")
    parser.add_argument(
        "zotero_dir",
        type=Path,
        help="Path to the Zotero data directory (containing zotero.sqlite and storage/)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Limit number of items to display (0 = all)",
    )
    parser.add_argument(
        "--no-full-path",
        dest="full_path",
        action="store_false",
        default=True,
        help="Show only leaf collection names instead of full paths",
    )
    parser.add_argument(
        "--minimal",
        action="store_true",
        help="Show only essential fields (no annotations, no notes)",
    )
    return parser.parse_args(argv)


def main() -> None:
    args = parse_args()
    zotero_dir = args.zotero_dir.resolve()

    if not zotero_dir.is_dir():
        eprint(f"Error: directory not found: {zotero_dir}")
        sys.exit(1)

    conn = open_db(zotero_dir)
    limit = args.limit

    # Build collection-to-full-path mapping once
    cols = get_collections(conn)
    col_path_map = build_collection_path_map(cols)

    # ------------------------------------------------------------------
    # 1. Library overview
    # ------------------------------------------------------------------
    total_items = conn.execute("SELECT COUNT(*) FROM items").fetchone()[0]
    total_trash = conn.execute("SELECT COUNT(*) FROM items WHERE itemTypeID = 1").fetchone()[0]
    active_items = total_items - total_trash

    print("=" * 72)
    print("  ZOTERO LIBRARY EXPLORER")
    print("=" * 72)
    print(f"  Data directory : {zotero_dir}")
    print(f"  Total records  : {total_items}")
    print(f"  Active items   : {active_items}")
    print(f"  Trashed items  : {total_trash}")
    print()

    type_rows = conn.execute(
        """
        SELECT it.typeName, COUNT(*) AS cnt
        FROM items i
        JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
        WHERE i.itemTypeID != 1
        GROUP BY it.typeName
        ORDER BY cnt DESC
        """
    ).fetchall()
    print("  Items by type:")
    for r in type_rows:
        print(f"    {r['typeName']:30s} {r['cnt']:>4d}")
    print()

    # Tag overview
    tag_count = conn.execute("SELECT COUNT(*) FROM tags").fetchone()[0]
    tagged_item_count = conn.execute("SELECT COUNT(DISTINCT itemID) FROM itemTags").fetchone()[0]
    print(f"  Tags             : {tag_count} total, applied to {tagged_item_count} items")
    print()

    # ------------------------------------------------------------------
    # 2. Collections tree
    # ------------------------------------------------------------------
    if cols:
        print("  Collections:")
        tree = build_collection_tree(cols)
        display_collections("    ", tree)
        print()

    # ------------------------------------------------------------------
    # 3. Per-item details
    # ------------------------------------------------------------------
    print("  PAPERS")
    print("-" * 72)

    items = conn.execute(
        """
        SELECT itemID, key, itemTypeID, dateAdded, dateModified
        FROM items
        WHERE itemTypeID != 1
          AND itemTypeID NOT IN (
              SELECT itemTypeID FROM itemTypes
              WHERE typeName IN ('note', 'attachment')
          )
        ORDER BY dateAdded DESC
        """
    ).fetchall()

    if not items:
        print("  (no items found)")
    else:
        display_count = min(len(items), limit) if limit > 0 else len(items)
        print(f"  {len(items)} paper(s) found, showing {display_count}\n")

        for idx, item in enumerate(items, 1):
            if limit > 0 and idx > limit:
                break

            item_id = item["itemID"]
            item_key = item["key"]
            item_type = get_item_type_name(conn, item["itemTypeID"])
            title = get_item_field(conn, item_id, "title") or "(untitled)"
            date = get_item_field(conn, item_id, "date") or "—"
            doi = get_item_field(conn, item_id, "DOI")
            url = get_item_field(conn, item_id, "url")
            authors = get_item_authors(conn, item_id)
            collection_paths = get_collection_paths_for_item(conn, item_id, col_path_map)
            attachments = get_attachments(conn, item_id, zotero_dir)
            tags = get_tags_for_item(conn, item_id)
            keywords = get_item_keywords(conn, item_id)

            print(f"  [{idx}] {title}")
            print(f"        Key         : {item_key}")
            print(f"        Type        : {item_type}")
            print(f"        Date        : {date}")
            print(f"        Added       : {fmt_date(item['dateAdded'])}")
            print(f"        Modified    : {fmt_date(item['dateModified'])}")

            if authors:
                print(f"        Authors     : {'; '.join(authors)}")
            if doi:
                print(f"        DOI         : {doi}")
            if url:
                print(f"        URL         : {url}")

            # --- Collections ---
            if collection_paths:
                print(f"        Collections ({len(collection_paths)}):")
                for cp in collection_paths:
                    shown = cp if args.full_path else cp.split(" / ")[-1]
                    print(f"          - {shown}")
            else:
                print("        Collections : (none)")

            # --- Tags ---
            if tags:
                manual_tags = [t["name"] for t in tags if not t["auto"]]
                auto_tags = [t["name"] for t in tags if t["auto"]]
                if manual_tags:
                    print(f"        Tags (manual, {len(manual_tags)}):")
                    for t in manual_tags:
                        print(f"          - {t}")
                if auto_tags:
                    print(f"        Tags (auto, {len(auto_tags)}):")
                    for t in auto_tags:
                        print(f"          - {t}")
            else:
                print("        Tags        : (none)")

            # --- Keywords (from paper's own 'subject' field) ---
            if keywords:
                print(f"        Keywords    : {'; '.join(keywords)}")
            else:
                print("        Keywords    : —")

            # --- Attachments ---
            if attachments:
                print(f"        Attachments ({len(attachments)}):")
                for att in attachments:
                    ct_label = att["content_type"]
                    if ct_label == "application/pdf":
                        ct_display = "PDF"
                    elif ct_label.startswith("text/html"):
                        ct_display = "HTML"
                    elif ct_label.startswith("image/"):
                        ct_display = ct_label.split("/")[1].upper()
                    elif "spreadsheet" in ct_label:
                        ct_display = "Excel"
                    elif "wordprocessing" in ct_label:
                        ct_display = "Word"
                    else:
                        ct_display = ct_label
                    mode_icon = {"stored": "•", "linked": "→", "url": "↗"}.get(
                        att["link_mode"], "?"
                    )
                    print(
                        f"          {mode_icon} {att['filename'] or att['title']}  "
                        f"[{ct_display}] ({att['link_mode']})"
                    )
                    if att["full_path"]:
                        print(f"            Path: {att['full_path']}")
                    elif att["raw_path"]:
                        print(f"            Path: (not found) {att['raw_path']}")
            else:
                print("        Attachments : (none)")

            # --- Child notes ---
            if not args.minimal:
                notes = get_notes_for_item(conn, item_id)
                if notes:
                    print(f"        Notes ({len(notes)}):")
                    for n in notes:
                        print(f"          - {n['title']}")
                        print(f"            {n['preview']}")

            # --- Annotations ---
            if not args.minimal:
                annotations = get_annotations_for_item(conn, item_id)
                if annotations:
                    print(f"        Annotations ({len(annotations)}):")
                    for a in annotations[:8]:  # limit shown annotations
                        color_name = {
                            "#ffd400": "yellow",
                            "#ff6666": "red",
                            "#2ea8e5": "blue",
                            "#5fb236": "green",
                            "#a28ae5": "purple",
                            "#e56eee": "pink",
                            "#f19837": "orange",
                            "#aaaaaa": "gray",
                        }.get(a["color"].lower(), a["color"])
                        preview = a.get("comment") or a.get("text", "")
                        if preview:
                            print(f"          [{color_name} {a['type']}] p.{a['page']}: {preview}")
                    if len(annotations) > 8:
                        print(f"          ... and {len(annotations) - 8} more")

            # --- Relations ---
            if not args.minimal:
                relations = get_item_relations(conn, item_id)
                if relations:
                    # Only show non-Mendeley relations for brevity by default
                    non_mendeley = [
                        r for r in relations if not r["predicate"].startswith("mendeleyDB:")
                    ]
                    if non_mendeley:
                        print(f"        Relations ({len(non_mendeley)}):")
                        for r in non_mendeley:
                            print(f"          - {r['predicate']}: {r['object']}")

            print()

    # ------------------------------------------------------------------
    # 4. Storage directory overview
    # ------------------------------------------------------------------
    storage_dir = zotero_dir / "storage"
    print("  STORAGE DIRECTORY")
    print("-" * 72)
    if storage_dir.is_dir():
        pdf_count = 0
        other_count = 0
        subdir_count = 0
        for sub in sorted(storage_dir.iterdir()):
            if sub.is_dir():
                subdir_count += 1
                pdfs = list(sub.glob("*.pdf"))
                others = [f for f in sub.iterdir() if f.is_file() and f.suffix.lower() != ".pdf"]
                pdf_count += len(pdfs)
                other_count += len(others)

        print(f"  Path  : {storage_dir.resolve()}")
        print(f"  Entries: {subdir_count} item folders")
        print(f"  Files : {pdf_count} PDF(s), {other_count} other file(s)")
        print()

        no_pdf: list[Path] = []
        for sub in sorted(storage_dir.iterdir()):
            if sub.is_dir():
                pdfs = list(sub.glob("*.pdf"))
                if not pdfs:
                    no_pdf.append(sub)
        if no_pdf:
            print(f"  {len(no_pdf)} item folder(s) without a PDF:")
            for p in no_pdf[:20]:
                files = [f.name for f in p.iterdir() if f.is_file()]
                print(f"    {p.name}/  ({'; '.join(files[:5])})")
            if len(no_pdf) > 20:
                print(f"    ... and {len(no_pdf) - 20} more")
            print()
    else:
        print("  (storage directory not found)")
        print()

    conn.close()


if __name__ == "__main__":
    main()
