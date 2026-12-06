#!/usr/bin/env python3
"""Rename every label to ``N-Prefix-Style`` (one capital per word).

Rules
-----
* Numeric prefix width follows the sibling count: ``1`` when a level has at most
  9 children, ``2`` when it has 10 or more.  Existing numbers are preserved
  (they encode grouping such as ``30-`` company era, ``4x-`` client projects);
  only the width is normalised.
* Each dash-separated word is capitalised; well-known abbreviations keep their
  conventional spelling (``RNAseq``, ``ctDNA``, ``TCR`` …) via ``ACRONYMS``.
* Chinese segments are left untouched.

The script only *plans*: it reads ``labels.json`` and writes chunked plans to
``scratch/restyle-apply/``.  Applying goes through the MCP ``rename_label`` tool,
because that path also follows renames into inbox rules and the search index.

Usage::

    scripts/label-rename-style.py --data ~/.local/share/paper-vault \
        --out scratch/restyle-apply [--show 40]
"""

from __future__ import annotations

import argparse
import json
import math
import re
from pathlib import Path

#: Conventional spellings kept as-is (key is the lowercase segment token).
ACRONYMS: dict[str, str] = {
    "ai": "AI", "alk": "ALK", "als": "ALS", "cv": "CV", "asd": "ASD", "atac": "ATAC", "acmg": "ACMG",
    "blast": "BLAST", "cerna": "ceRNA", "cibersort": "CIBERSORT", "cnv": "CNV",
    "covid": "COVID", "crc": "CRC", "crispr": "CRISPR", "ctdna": "ctDNA",
    "dna": "DNA", "eccdna": "eccDNA", "ehr": "EHR", "gwas": "GWAS", "hdr": "HDR",
    "hla": "HLA", "hrd": "HRD", "idh": "IDH", "io": "IO", "iraes": "irAEs",
    "llm": "LLM", "llms": "LLMs", "m6a": "m6A", "maldi": "MALDI",
    "massarray": "MassARRAY", "mgmt": "MGMT", "mhc": "MHC", "mri": "MRI",
    "msi": "MSI", "mtdna": "mtDNA", "nanostring": "NanoString", "ncounter": "nCounter",
    "ngs": "NGS", "nhlbi": "NHLBI", "nipt": "NIPT", "nlp": "NLP", "ocean": "OCEAN",
    "ont": "ONT", "ov": "OV", "pacbio": "PacBio", "pam50": "PAM50", "pcr": "PCR",
    "piwi": "PIWI", "prs": "PRS", "qc": "QC", "rnaseq": "RNAseq", "rna": "RNA",
    "scrna": "scRNA", "sclc": "SCLC", "sdx": "SDX", "simoa": "SIMOA", "sle": "SLE",
    "smart": "SMART", "snv": "SNV", "solid": "SOLiD", "soma": "SOMA", "sv": "SV",
    "tcr": "TCR", "tils": "TILs", "tmb": "TMB", "topmed": "TOPMed",
    "trust4": "TRUST4", "tso500": "TSO500", "ttn": "TTN", "ubc": "UBC",
    "vt": "VT", "wes": "WES", "wgs": "WGS", "wisecondor": "WISECONDOR",
    "wnt": "WNT", "wsi": "WSI", "5hmc": "5hmC", "3d": "3D",
}

#: Manual segment overrides where the automatic style loses information.
OVERRIDES: dict[str, str] = {
    "2021-Nature-Collection": "Nature-Collection-2021",
    "Complex Brains - science2023": "Complex-Brains-Science2023",
    "响马读paper": "响马读Paper",
}

PREFIX_RE = re.compile(r"^(\d{1,2})-(.+)$")
#: Leading numbering inside a segment that is not the sidebar prefix
#: (``01 - Important``, ``12_多组学``, ``22.1 - 辐照`` …).
INNER_PREFIX_RE = re.compile(r"^\d{1,2}(?:\.\d+)?\s*[-–_ ]\s*")


def style_segment(segment: str) -> str:
    """Return ``segment`` with each dash-separated word capitalised."""
    out = []
    for token in segment.split("-"):
        if not token:
            continue
        low = token.lower()
        if low in ACRONYMS:
            out.append(ACRONYMS[low])
        elif token != low:  # already carries capitals (ONT, AD血检, …)
            out.append(token)
        elif token[0].isdigit() or not token[0].isascii():
            out.append(token)
        else:
            out.append(token[0].upper() + token[1:])
    return "-".join(out)


def normalize_base(segment: str) -> str:
    """Fold inner numbering, spaces and underscores into a clean base name."""
    text = INNER_PREFIX_RE.sub("", segment.strip())
    text = text.replace("@", " ")
    text = re.sub(r"[\s_]+", "-", text)
    text = re.sub(r"-{2,}", "-", text)
    return text.strip("-")


def split_prefix(segment: str) -> tuple[int | None, str]:
    m = PREFIX_RE.match(segment)
    if not m:
        return None, segment
    return int(m.group(1)), m.group(2)


def build_tree(names: list[str]) -> dict[str, list[str]]:
    """Map every node (labels + implicit group headers) to its children."""
    nodes: set[str] = set()
    for name in names:
        parts = name.split("/")
        for i in range(1, len(parts) + 1):
            nodes.add("/".join(parts[:i]))
    children: dict[str, list[str]] = {}
    for node in nodes:
        parent = node.rsplit("/", 1)[0] if "/" in node else ""
        children.setdefault(parent, []).append(node)
    def sort_key(node: str) -> tuple[int, str]:
        number, base = split_prefix(node.rsplit("/", 1)[-1])
        return (number if number is not None else 10**6, base.lower())

    for kids in children.values():
        kids.sort(key=sort_key)
    return children


def plan(names: list[str]) -> list[tuple[str, str]]:
    children = build_tree(names)
    steps: list[tuple[str, str]] = []
    # Breadth-first: a node's own rename happens after its ancestors, so its
    # "old" path already contains the new ancestors' names.
    queue: list[tuple[str, str]] = [("", "")]  # (original path, current path)
    while queue:
        orig_parent, cur_parent = queue.pop(0)
        kids = children.get(orig_parent, [])
        if not kids:
            continue
        width = 1 if len(kids) <= 9 else 2
        limit = 10**width - 1
        parsed = [split_prefix(k.rsplit("/", 1)[-1])[0] for k in kids]
        sequential = (
            any(n is None or n > limit for n in parsed)
            or len(set(parsed)) != len(parsed)
        )
        for index, orig_kid in enumerate(kids, start=1):
            old_seg = orig_kid.rsplit("/", 1)[-1]
            number, base = split_prefix(old_seg)
            if sequential or number is None:
                number = index
            base = normalize_base(base)
            styled = OVERRIDES.get(old_seg) or OVERRIDES.get(base) or style_segment(base)
            new_seg = f"{number:0{width}d}-{styled}"
            cur_kid = f"{cur_parent}/{old_seg}" if cur_parent else old_seg
            new_kid = f"{cur_parent}/{new_seg}" if cur_parent else new_seg
            new_depth = new_kid.count("/") + 1
            if new_depth > 4:
                raise SystemExit(f"target deeper than 4 levels: {new_kid}")
            if cur_kid != new_kid:
                steps.append((cur_kid, new_kid))
            queue.append((orig_kid, new_kid))
    return steps


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", default=str(Path.home() / ".local/share/paper-vault"))
    ap.add_argument("--out", default="scratch/restyle-apply")
    ap.add_argument("--show", type=int, default=25, help="print the first N steps")
    args = ap.parse_args(argv)

    data_dir = Path(args.data).expanduser()
    names = [
        n
        for n in json.loads((data_dir / "labels.json").read_text(encoding="utf-8"))["labels"]
        if n != "starred"
    ]
    steps = plan(names)

    # duplicate-target guard per parent
    seen: dict[str, set[str]] = {}
    for old, new in steps:
        parent = new.rsplit("/", 1)[0] if "/" in new else ""
        bucket = seen.setdefault(parent, set())
        leaf = new.rsplit("/", 1)[-1]
        if leaf in bucket:
            raise SystemExit(f"duplicate target under {parent!r}: {leaf}")
        bucket.add(leaf)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for stale in out.glob("*.json"):
        stale.unlink()
    index = []
    chunk_size = 40
    for i in range(0, len(steps), chunk_size):
        chunk = [{"old": o, "new": n} for o, n in steps[i : i + chunk_size]]
        fn = f"{i // chunk_size + 1:03d}.json"
        (out / fn).write_text(json.dumps(chunk, ensure_ascii=False), encoding="utf-8")
        index.append(fn)
    (out / "index.json").write_text(json.dumps(index), encoding="utf-8")

    print(f"labels: {len(names)}  steps: {len(steps)}  chunks: {len(index)}")
    for old, new in steps[: args.show]:
        print(f"  {old}  ->  {new}")
    print(f"plan written to {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
