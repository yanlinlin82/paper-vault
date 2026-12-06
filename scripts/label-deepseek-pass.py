#!/usr/bin/env python3
"""DeepSeek pass: classify still-unlabeled papers into the 2-topic tree.

Reads the papers that have no label (from ``labels.json``), sends their titles to
the DeepSeek chat API in batches of ``--batch`` and asks for a JSON mapping
``{"<index>": "<taxonomy path>" | ""}``.  Only paths from the candidate list are
accepted; everything else is counted as unclassified and can be retried.

The script never writes to the vault: it appends results to a JSONL file, and a
separate step applies them through the MCP ``label_papers`` tool.

Usage::

    scripts/label-deepseek-pass.py --data ~/.local/share/paper-vault \
        --out logs/deepseek-labels.jsonl [--limit 60] [--workers 6] [--batch 30]

The API key is read from ``config.json`` (``deepseek.api_key``) or the
``DEEPSEEK_API_KEY`` environment variable; it is never logged.
"""

from __future__ import annotations

import argparse
import json
import os
import queue
import re
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

API_URL = "https://api.deepseek.com/chat/completions"
MODEL = "deepseek-chat"

SYSTEM = (
    "You classify biomedical and bioinformatics papers into a fixed taxonomy. "
    "Reply with one JSON object and nothing else. Use only paths copied from the "
    "given taxonomy; use \"\" when no path fits."
)


def resolve_key(repo_root: Path) -> str:
    key = os.environ.get("DEEPSEEK_API_KEY")
    if key:
        return key.strip()
    cfg = json.loads((repo_root / "config.json").read_text(encoding="utf-8"))
    return str(cfg["deepseek"]["api_key"]).strip()


def load_unlabeled(data_dir: Path) -> list[tuple[str, str, str]]:
    labels = json.loads((data_dir / "labels.json").read_text(encoding="utf-8"))
    paper_labels = labels.get("paper_labels", {})
    con = sqlite3.connect(f"file:{data_dir / 'index.db'}?mode=ro", uri=True)
    try:
        rows = con.execute("select key, title, coalesce(year,'') from papers order by key").fetchall()
    finally:
        con.close()
    return [(k, t or "", y) for k, t, y in rows if not paper_labels.get(k)]


def candidate_paths(data_dir: Path, coarse: bool = False) -> list[str]:
    labels = json.loads((data_dir / "labels.json").read_text(encoding="utf-8"))
    names = [n for n in labels.get("labels", []) if n.startswith("2-topic/")]
    if coarse:
        return sorted(n for n in names if n.count("/") == 1)
    names = [n for n in names if not n.startswith("2-topic/99-unsorted")]
    names = [n for n in names if n.count("/") + 1 in (3, 4)]
    prefixes = {n + "/" for n in names}
    leaves = [n for n in names if not any(m for m in names if m.startswith(n + "/"))]
    for n in names:
        if any(n + "/" == p for p in prefixes):
            pass
    type_labels = [
        "3-type/04-commentary",
        "3-type/05-guideline",
        "3-type/09-review",
    ]
    return sorted(leaves) + type_labels


def build_prompt(candidates: list[str], batch: list[tuple[int, str, str, str]], coarse: bool = False) -> str:
    tax = "\n".join(candidates)
    papers = "\n".join(
        f"{idx}. {title[:220]} ({year})" for idx, _key, title, year in batch
    )
    if coarse:
        rules = (
            "Rules: judge from the title only. Return the broad domain path that best "
            "fits, or \"\" when the paper is clearly not biomedical / bioinformatics / "
            "clinical work at all (telecom, business, palaeontology, general chemistry…). "
            "Never invent a path.\n"
        )
    else:
        rules = (
            "Rules: judge from the title only. If the title does not clearly support a "
            "specific leaf, pick the broader path that contains it; use \"\" if no "
            "path plausibly applies. Never invent a path.\n"
        )
    return (
        "Taxonomy (choose one path per paper, copy it exactly):\n"
        f"{tax}\n\n"
        "Papers:\n"
        f"{papers}\n\n"
        + rules
        + 'Return JSON: {"1": "<path or empty>", "2": ...} for every number above.'
    )


def call_api(key: str, prompt: str, retries: int = 3) -> dict:
    body = json.dumps(
        {
            "model": MODEL,
            "messages": [
                {"role": "system", "content": SYSTEM},
                {"role": "user", "content": prompt},
            ],
            "temperature": 0,
            "response_format": {"type": "json_object"},
            "max_tokens": 2000,
        }
    ).encode()
    delay = 2.0
    for attempt in range(retries):
        req = urllib.request.Request(
            API_URL,
            data=body,
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
        )
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                data = json.loads(resp.read())
            content = data["choices"][0]["message"]["content"]
            return json.loads(content)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, KeyError) as exc:
            if attempt == retries - 1:
                raise
            print(f"retry {attempt + 1}: {type(exc).__name__} {exc}", file=sys.stderr)
            time.sleep(delay)
            delay *= 2
    raise RuntimeError("unreachable")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", default=str(Path.home() / ".local/share/paper-vault"))
    ap.add_argument("--repo-root", default=str(Path(__file__).resolve().parent.parent))
    ap.add_argument("--out", default="logs/deepseek-labels.jsonl")
    ap.add_argument("--batch", type=int, default=30)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--limit", type=int, default=0, help="only classify the first N papers (pilot)")
    ap.add_argument(
        "--coarse",
        action="store_true",
        help="classify into the 13 top-level 2-topic domains instead of leaves",
    )
    args = ap.parse_args(argv)

    data_dir = Path(args.data).expanduser()
    key = resolve_key(Path(args.repo_root))
    candidates = candidate_paths(data_dir, coarse=args.coarse)
    papers = load_unlabeled(data_dir)
    if args.limit:
        papers = papers[: args.limit]
    print(f"unlabeled: {len(papers)}  candidate paths: {len(candidates)}", flush=True)

    batches = []
    for start in range(0, len(papers), args.batch):
        chunk = papers[start : start + args.batch]
        batches.append(
            [(start + i + 1, c[0], c[1], c[2]) for i, c in enumerate(chunk)]
        )

    allowed = set(candidates)
    q: queue.Queue = queue.Queue()
    for b in batches:
        q.put(b)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    lock = threading.Lock()
    stats = {"ok": 0, "empty": 0, "invalid": 0, "error": 0, "assigned": 0}
    t0 = time.time()

    def worker() -> None:
        while True:
            try:
                batch = q.get_nowait()
            except queue.Empty:
                return
            prompt = build_prompt(candidates, batch, coarse=args.coarse)
            try:
                mapping = call_api(key, prompt)
            except Exception as exc:  # noqa: BLE001 - one bad batch must not stop the run
                with lock:
                    stats["error"] += 1
                    print(f"batch failed: {type(exc).__name__}: {exc}", file=sys.stderr, flush=True)
                continue
            rows = []
            for idx, paper_key, _title, _year in batch:
                label = str(mapping.get(str(idx)) or "").strip()
                if not label:
                    with lock:
                        stats["empty"] += 1
                    continue
                if label not in allowed:
                    with lock:
                        stats["invalid"] += 1
                    continue
                rows.append({"key": paper_key, "label": label})
            with lock:
                stats["ok"] += 1
                stats["assigned"] += len(rows)
                with out_path.open("a", encoding="utf-8") as fh:
                    for row in rows:
                        fh.write(json.dumps(row, ensure_ascii=False) + "\n")
                done = stats["ok"] + stats["error"]
                if done % 20 == 0:
                    elapsed = time.time() - t0
                    print(
                        f"… batches {done}/{len(batches)}  assigned {stats['assigned']}  "
                        f"{elapsed:.0f}s",
                        flush=True,
                    )

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for _ in range(min(args.workers, len(batches))):
            pool.submit(worker)

    print(
        f"done: batches ok={stats['ok']} error={stats['error']} "
        f"assigned={stats['assigned']} empty={stats['empty']} invalid={stats['invalid']} "
        f"in {time.time() - t0:.0f}s -> {out_path}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
