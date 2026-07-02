"""Direct import: build complete entries.json in one pass, avoiding repeated serialization."""

import json
import os
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend"))
os.environ.setdefault("PAPER_VAULT_DATA_DIR", "data")

from paper_vault.inbox_store import InboxStore  # noqa: E402

PAPER_TRACKER_DB = "/work/Projects/Personal/paper-tracker/db.sqlite3"
BATCH = 10000


def main():
    data_dir = Path("data").resolve()
    inbox_dir = data_dir / "inbox"
    inbox_dir.mkdir(parents=True, exist_ok=True)

    # ---- Phase 1: Ensure rules exist ----
    store = InboxStore(data_dir)
    existing_rules = store.list_rules()
    if not existing_rules:
        print("Creating inbox rules from paper-tracker...")
        conn = sqlite3.connect(PAPER_TRACKER_DB)
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT pt.id, pt.type, pt.value, pt.memo, l.name AS label_name "
            "FROM core_papertracking pt "
            "JOIN core_label l ON pt.label_id = l.id "
            "WHERE pt.user_id = 1"
        ).fetchall()
        for row in rows:
            store.create_rule(
                rule_type=row["type"],
                value=row["value"],
                label_name=row["label_name"],
                memo=row["memo"],
            )
        conn.close()
        existing_rules = store.list_rules()
    print(f"Rules: {len(existing_rules)}")

    # Build tracking_id -> rule_id mapping
    tracking_to_rule: dict[int, int] = {}
    conn = sqlite3.connect(PAPER_TRACKER_DB)
    conn.row_factory = sqlite3.Row
    for rule in existing_rules:
        rows = conn.execute(
            "SELECT id FROM core_papertracking WHERE user_id = 1 AND type = ? AND value = ?",
            (rule["type"], rule["value"]),
        ).fetchall()
        for r in rows:
            tracking_to_rule[r["id"]] = rule["id"]
    print(f"Tracking rule mapping: {len(tracking_to_rule)}")

    label_to_tracking = dict(
        conn.execute("SELECT label_id, id FROM core_papertracking WHERE user_id = 1").fetchall()
    )
    conn.close()

    # ---- Phase 2: Load existing inbox entries ----
    entries_file = inbox_dir / "entries.json"
    existing_entries: list[dict] = []
    next_id = 1
    existing_pmids: dict[str, dict] = {}
    if entries_file.exists():
        try:
            data = json.loads(entries_file.read_text(encoding="utf-8"))
            existing_entries = data.get("entries", [])
            next_id = data.get("next_id", 1)
            for e in existing_entries:
                pmid = e.get("pmid", "")
                if pmid:
                    existing_pmids[pmid] = e
        except (json.JSONDecodeError, OSError):
            pass
    print(f"Existing entries: {len(existing_entries)}, next_id: {next_id}")

    # ---- Phase 3: Load all recommendations from paper-tracker ----
    print("Loading recommendations from paper-tracker...")
    conn = sqlite3.connect(PAPER_TRACKER_DB)
    conn.row_factory = sqlite3.Row

    # Get total count
    total = conn.execute("SELECT COUNT(*) FROM core_recommendation WHERE user_id = 1").fetchone()[0]
    print(f"Total recommendations: {total}")

    timer_load = 0
    timer_build = 0
    new_entries: list[dict] = []
    skipped_pmids = 0

    for offset in range(0, total, BATCH):
        t0 = __import__("time").time()
        recs = conn.execute(
            f"""SELECT r.id, r.create_time AS rec_created, r.read_time,
                       r.source AS rec_source,
                       p.pmid, p.doi, p.title, p.journal, p.pub_date, p.pub_year,
                       p.authors, p.abstract, p.keywords, p.urls
                FROM core_recommendation r
                JOIN core_paper p ON r.paper_id = p.id
                WHERE r.user_id = 1
                ORDER BY r.id
                LIMIT {BATCH} OFFSET {offset}"""
        ).fetchall()
        timer_load += __import__("time").time() - t0

        if not recs:
            break

        # Get label associations for this batch
        rec_ids = [r["id"] for r in recs]
        placeholders = ",".join("?" for _ in rec_ids)
        t0 = __import__("time").time()
        label_rows = conn.execute(
            f"""SELECT recommendation_id, label_id
                FROM core_recommendation_labels
                WHERE recommendation_id IN ({placeholders})""",
            rec_ids,
        ).fetchall()

        rec_labels: dict[int, list[int]] = {}
        for row in label_rows:
            rec_labels.setdefault(row["recommendation_id"], []).append(row["label_id"])

        for rec in recs:
            pmid = rec["pmid"]
            if pmid and pmid in existing_pmids:
                # Update existing entry with new data
                existing = existing_pmids[pmid]
                matched_tracking_ids = set()
                for lid in rec_labels.get(rec["id"], []):
                    tid = label_to_tracking.get(lid)
                    if tid:
                        matched_tracking_ids.add(tid)
                matched_rule_ids = [
                    tracking_to_rule[t] for t in matched_tracking_ids if t in tracking_to_rule
                ]

                existing["matched_rule_ids"] = json.dumps(matched_rule_ids)
                existing["source"] = rec["rec_source"] or ""
                existing["created_at"] = rec["rec_created"]
                if rec["read_time"]:
                    existing["is_read"] = 1
                    existing["read_at"] = rec["read_time"]
                # Update other fields from the freshest paper data
                for field, col in [
                    ("title", "title"),
                    ("journal", "journal"),
                    ("pub_year", "pub_year"),
                    ("authors", "authors"),
                    ("published_date", "pub_date"),
                    ("abstract", "abstract"),
                    ("keywords", "keywords"),
                    ("urls", "urls"),
                    ("doi", "doi"),
                ]:
                    val = rec[col]
                    if val:
                        existing[field] = val
                skipped_pmids += 1
                continue

            # Build matched_rule_ids
            matched_tracking_ids = set()
            for lid in rec_labels.get(rec["id"], []):
                tid = label_to_tracking.get(lid)
                if tid:
                    matched_tracking_ids.add(tid)
            matched_rule_ids = [
                tracking_to_rule[t] for t in matched_tracking_ids if t in tracking_to_rule
            ]

            read_at = rec["read_time"]
            entry = {
                "pmid": rec["pmid"] or "",
                "doi": rec["doi"] or "",
                "title": rec["title"] or "",
                "journal": rec["journal"] or "",
                "pub_year": rec["pub_year"] or 0,
                "authors": rec["authors"] or "",
                "published_date": rec["pub_date"] or "",
                "abstract": rec["abstract"] or "",
                "keywords": rec["keywords"] or "",
                "urls": rec["urls"] or "",
                "source": rec["rec_source"] or "",
                "matched_rule_ids": json.dumps(matched_rule_ids),
                "created_at": rec["rec_created"],
                "is_read": 1 if read_at else 0,
                "read_at": read_at,
                "added_to_library": 0,
                "library_key": "",
                "translated_title": "",
                "translated_abstract": "",
            }
            new_entries.append(entry)
            if pmid:
                existing_pmids[pmid] = entry

        timer_build += __import__("time").time() - t0

        if (offset // BATCH) % 5 == 0:
            print(f"  Progress: {offset}/{total} recs, {len(new_entries)} new entries so far")

    conn.close()
    print(f"  Loaded in {timer_load:.1f}s, built in {timer_build:.1f}s")

    # ---- Phase 4: Merge and write ----
    print(f"Merging {len(existing_entries)} existing + {len(new_entries)} new entries...")
    all_entries = existing_entries + new_entries
    for i, entry in enumerate(all_entries):
        entry["id"] = next_id + i

    final_next_id = next_id + len(all_entries)
    final_data = {"next_id": final_next_id, "entries": all_entries}

    temp_file = entries_file.with_suffix(".json.tmp")
    t0 = __import__("time").time()
    temp_file.write_text(
        json.dumps(final_data, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )
    temp_file.replace(entries_file)
    print(f"  Written {len(all_entries)} entries in {__import__('time').time() - t0:.1f}s")
    print(f"  next_id: {final_next_id}")

    print(f"\n=== Complete ===")
    print(f"  Total entries: {len(all_entries)}")
    print(f"  New entries: {len(new_entries)}")
    print(f"  Skipped (already existed, updated): {skipped_pmids}")


if __name__ == "__main__":
    main()
