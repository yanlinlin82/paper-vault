#!/usr/bin/env python3
"""Explore a Zotero data directory and display the full library information.

Queries the Zotero SQLite database (zotero.sqlite) and walks the storage/
directory to show every paper, its metadata, and the full path to attached
PDFs and other files.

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
    # Zotero stores ISO-like datetimes: 2026-03-30 14:22:11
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
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")  # avoid locking during read
    return conn


def get_collections(conn: sqlite3.Connection) -> dict[int, dict]:
    """Return {collectionID: {name, parentID}}."""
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

    # Recursively attach children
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


def get_attachments(conn: sqlite3.Connection, item_id: int, zotero_dir: Path) -> list[dict]:
    """Return attachment info for the given item.

    Each result: {title, content_type, path, full_path}.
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

        full_path: str | None = None
        # Zotero stores attached files as "storage:itemKey/filename"
        if raw_path.startswith("storage:"):
            rel = raw_path[len("storage:") :]
            candidate = (zotero_dir / "storage" / rel).resolve()
            if candidate.exists():
                full_path = str(candidate)
        else:
            # Linked file — raw_path may be an absolute path
            candidate = Path(raw_path)
            if candidate.exists():
                full_path = str(candidate.resolve())

        results.append(
            {
                "title": title,
                "content_type": content_type,
                "raw_path": raw_path,
                "full_path": full_path,
            }
        )
    return results


def get_collections_for_item(conn: sqlite3.Connection, item_id: int) -> list[str]:
    rows = conn.execute(
        """
        SELECT c.collectionName
        FROM collectionItems ci
        JOIN collections c ON c.collectionID = ci.collectionID
        WHERE ci.itemID = ?
        ORDER BY c.collectionName
        """,
        (item_id,),
    ).fetchall()
    return [r["collectionName"] for r in rows]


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
    return parser.parse_args(argv)


def main() -> None:
    args = parse_args()
    zotero_dir = args.zotero_dir.resolve()

    if not zotero_dir.is_dir():
        eprint(f"Error: directory not found: {zotero_dir}")
        sys.exit(1)

    conn = open_db(zotero_dir)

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

    # Item-type breakdown (excluding trash)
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

    # ------------------------------------------------------------------
    # 2. Collections tree
    # ------------------------------------------------------------------
    collections = get_collections(conn)
    if collections:
        print("  Collections:")
        tree = build_collection_tree(collections)
        display_collections("    ", tree)
        print()

    # ------------------------------------------------------------------
    # 3. Per-item details (only regular items, not trash, not notes)
    # ------------------------------------------------------------------
    print("  PAPERS")
    print("-" * 72)

    items = conn.execute(
        """
        SELECT itemID, key, itemTypeID, dateAdded, dateModified
        FROM items
        WHERE itemTypeID != 1
          AND itemTypeID NOT IN (
              SELECT itemTypeID FROM itemTypes WHERE typeName IN ('note', 'attachment')
          )
        ORDER BY dateAdded DESC
        """
    ).fetchall()

    if not items:
        print("  (no items found)")
    else:
        print(f"  {len(items)} paper(s) found\n")

        for idx, item in enumerate(items, 1):
            item_id = item["itemID"]
            item_key = item["key"]
            item_type = get_item_type_name(conn, item["itemTypeID"])
            title = get_item_field(conn, item_id, "title") or "(untitled)"
            date = get_item_field(conn, item_id, "date") or "—"
            doi = get_item_field(conn, item_id, "DOI")
            url = get_item_field(conn, item_id, "url")
            authors = get_item_authors(conn, item_id)
            collections_names = get_collections_for_item(conn, item_id)
            attachments = get_attachments(conn, item_id, zotero_dir)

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
            if collections_names:
                print(f"        Collections : {', '.join(collections_names)}")

            if attachments:
                print(f"        Attachments ({len(attachments)}):")
                for att in attachments:
                    ct = att["content_type"]
                    print(f"          - {att['title']}  [{ct}]")
                    if att["full_path"]:
                        print(f"            Path: {att['full_path']}")
                    elif att["raw_path"]:
                        print(f"            Path: (not found on disk) {att['raw_path']}")
            else:
                print("        Attachments : (none)")
            print()

    # ------------------------------------------------------------------
    # 4. Storage directory overview
    # ------------------------------------------------------------------
    storage_dir = zotero_dir / "storage"
    print("  STORAGE DIRECTORY")
    print("-" * 72)
    if storage_dir.is_dir():
        # List item-key directories with PDFs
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

        # Show storage entries lacking any PDF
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
