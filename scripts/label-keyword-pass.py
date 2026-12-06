#!/usr/bin/env python3
"""Keyword pass: assign topic labels to unlabeled papers by title.

Reads the search index (``index.db``) read-only, applies an ordered rule table to
paper titles, and writes a plan file ``{"label": [key, ...]}``.  It never writes
to the vault: applying the plan goes through the MCP ``label_papers`` tool, so
the SQLite FTS index and ``labels.json`` stay consistent.

Usage::

    scripts/label-keyword-pass.py --data ~/.local/share/paper-vault \
        --out scratch/kw-plan.json [--verbose]

Rules are matched case-insensitively against the title.  A paper may collect up
to ``MAX_LABELS`` labels.  Rule order matters only for that cap: the first match
wins a slot.
"""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

MAX_LABELS = 3

# (label, regex) — label paths must exist in labels.json; the script reports
# unknown targets instead of dropping them silently.
RULES: list[tuple[str, str]] = [
    # ── 2-topic/01-oncology ───────────────────────────────────────────────
    ("2-Topic/01-Oncology/01-Cancer-Types/08-Lung-Cancer",
     r"\blung\b.*\b(cancer|carcinoma|adenocarcinoma|tumou?r|nsclc|metasta)|\bnsclc\b|non[- ]small[- ]cell lung"),
    ("2-Topic/01-Oncology/01-Cancer-Types/11-SCLC-Subtypes",
     r"small[- ]cell lung|\bsclc\b"),
    ("2-Topic/01-Oncology/01-Cancer-Types/03-Breast-Cancer",
     r"breast (cancer|carcinoma|tumou?r)|triple[- ]negative breast"),
    ("2-Topic/01-Oncology/01-Cancer-Types/04-Breast-Cancer-PAM50",
     r"\bpam ?50\b|prosigna|mammaprint|oncotype|recurindex"),
    ("2-Topic/01-Oncology/01-Cancer-Types/06-CRC",
     r"colorectal (cancer|carcinoma|tumou?r)|\bcolon cancer\b|rectal cancer"),
    ("2-Topic/01-Oncology/01-Cancer-Types/07-Glioblastoma",
     r"glioblastoma|\bglioma\b"),
    ("2-Topic/01-Oncology/01-Cancer-Types/10-Sarcoma", r"\bsarcoma\b"),
    ("2-Topic/01-Oncology/01-Cancer-Types/02-Bone-Tumor", r"osteosarcoma|bone tumou?r"),
    ("2-Topic/01-Oncology/01-Cancer-Types/05-Childhood-Cancer",
     r"childhood (cancer|tumou?r)|pediatric (cancer|tumou?r)|paediatric (cancer|tumou?r)"),
    ("2-Topic/01-Oncology/02-Early-Detection/1-General-Screening",
     r"early detection|early diagnosis|cancer screening|screening (test|program)"),
    ("2-Topic/01-Oncology/02-Early-Detection/3-ctDNA",
     r"\bctdna\b|circulating tumou?r dna"),
    ("2-Topic/01-Oncology/02-Early-Detection/2-Lung-Cancer-Screening",
     r"lung cancer screening|pulmonary nodule"),
    ("2-Topic/01-Oncology/03-Mutation-And-Markers/8-TMB",
     r"tumou?r mutational burden|\btmb\b"),
    ("2-Topic/01-Oncology/03-Mutation-And-Markers/6-MSI",
     r"microsatellite instability|\bmsi\b|mismatch repair"),
    ("2-Topic/01-Oncology/03-Mutation-And-Markers/7-Neoantigen",
     r"neoantigen|tumou?r[- ]specific antigen"),
    ("2-Topic/01-Oncology/03-Mutation-And-Markers/1-Driver-Mutations",
     r"driver mutation|driver gene|oncogenic mutation"),
    ("2-Topic/01-Oncology/08-Treatment/1-Immunotherapy",
     r"immunotherapy|immune checkpoint|checkpoint (inhibitor|blockade)|\bpd[- ]?l?1\b|\bctla[- ]?4\b|\bpd[- ]1\b"),
    ("2-Topic/01-Oncology/08-Treatment/2-Cell-Therapy",
     r"car[- ]t\b|chimeric antigen receptor|adoptive (cell|t[- ]cell)|tcr[- ]t\b"),
    ("2-Topic/01-Oncology/07-Microenvironment/1-TILs",
     r"tumou?r[- ]infiltrating lymphocyte|\btils?\b|immune microenvironment|tumou?r microenvironment"),
    ("2-Topic/01-Oncology/05-Immunophenotyping/1-Immune-Scoring",
     r"immunophenotyp|immune (cell )?infiltration|immune score|deconvolut.{0,40}immune"),
    ("2-Topic/01-Oncology/17-Microbiome",
     r"tumou?r microbiome|intratumou?ral microb|gut microbiot.{0,40}(cancer|immunotherapy)"),
    ("2-Topic/01-Oncology/20-Virus-And-Cancer",
     r"hpv|hepatitis b|hbv|ebv|epstein[- ]barr.{0,30}(cancer|carcinoma)"),
    # ── 2-topic/02-biology ────────────────────────────────────────────────
    ("2-Topic/02-Biology/01-Cell-Death/1-Ferroptosis", r"ferroptosis"),
    ("2-Topic/02-Biology/01-Cell-Death/2-Pyroptosis", r"pyroptosis|nlrp3 inflammasome"),
    ("2-Topic/02-Biology/04-DNA-Damage-Repair",
     r"\bdna damage\b|\bdna repair\b|double[- ]strand break|homologous recombination"),
    ("2-Topic/02-Biology/05-Hippo-Pathway", r"\bhippo\b|\byap\b.{0,30}(signaling|pathway)"),
    ("2-Topic/02-Biology/06-WNT-Signaling", r"\bwnt\b|beta[- ]catenin|β-catenin"),
    ("2-Topic/02-Biology/02-T-Cells", r"\bcd8\b|cytotoxic t (cell|lymphocyte)|t[- ]cell exhaustion"),
    ("2-Topic/02-Biology/03-Cell-Cell-Communication",
     r"cell[- ]cell (communication|interaction)|ligand[- ]receptor|\bccc\b"),
    ("2-Topic/02-Biology/13-Migrasome", r"migrasome"),
    ("2-Topic/02-Biology/15-RNA-World", r"\brna world\b|origin of life"),
    ("2-Topic/02-Biology/07-Small-RNA/1-PIWI-Interacting-RNA", r"\bpiwi\b|piRNA"),
    # ── 2-topic/03-clinical ───────────────────────────────────────────────
    ("2-Topic/03-Clinical/10-irAEs", r"immune[- ]related adverse|\biraes?\b"),
    ("2-Topic/03-Clinical/07-Genetic-Counseling", r"genetic counsel"),
    ("2-Topic/03-Clinical/12-MHC", r"\bhla\b|\bmhc\b"),
    ("2-Topic/03-Clinical/21-Disease/2-Alzheimer", r"alzheimer"),
    ("2-Topic/03-Clinical/21-Disease/1-ALS", r"amyotrophic lateral sclerosis"),
    ("2-Topic/03-Clinical/21-Disease/4-Myasthenia-Gravis", r"myasthenia"),
    ("2-Topic/03-Clinical/21-Disease/3-Autism", r"autis[mt]"),
    ("2-Topic/03-Clinical/23-NIPT", r"non[- ]invasive prenatal|\bnipt\b|cell[- ]free fetal"),
    ("2-Topic/03-Clinical/03-Virus/1-COVID-19", r"covid|sars[- ]cov[- ]2"),
    ("2-Topic/03-Clinical/01-Infection", r"\bsepsis\b|bacterial infection|antimicrob|pathogen detection"),
    ("2-Topic/03-Clinical/04-Resistome", r"resistome|antimicrobial resistance|\bamr\b"),
    ("2-Topic/03-Clinical/16-Case-Report", r"\bcase report\b|\ba case of\b"),
    ("2-Topic/03-Clinical/17-Medical-Record",
     r"electronic (medical|health) record|\behr\b|real[- ]world (data|evidence)"),
    ("2-Topic/03-Clinical/20-Clonal-Hematopoiesis", r"clonal hematopoiesis|\bchip\b"),
    ("2-Topic/03-Clinical/22-Aging", r"\baging\b|\bageing\b|senescence"),
    ("2-Topic/03-Clinical/26-Cost-Effectiveness", r"cost[- ]effectiveness|economic evaluation"),
    ("2-Topic/03-Clinical/25-Validation",
     r"analytical validation|clinical validation|assay validation"),
    # ── 2-topic/04-omics ─────────────────────────────────────────────────
    ("2-Topic/04-Omics/01-SNV-And-Indel",
     r"variant calling|somatic (single[- ]nucleotide )?variant|\bsnvs?\b"),
    ("2-Topic/04-Omics/04-CNV",
     r"copy[- ]number (variation|alteration)|\bcnvs?\b|aneuploid"),
    ("2-Topic/04-Omics/03-Structural-Variation",
     r"structural (variation|variant)|\bsvs?\b"),
    ("2-Topic/04-Omics/14-eccDNA", r"eccdna|extrachromosomal (circular )?dna"),
    ("2-Topic/04-Omics/16-Methylation",
     r"methylation|methylome|bisulfite|5[- ]?mc\b"),
    ("2-Topic/04-Omics/17-RNA-Modification/1-m6A", r"\bm6a\b|n6[- ]methyladenosine"),
    ("2-Topic/04-Omics/13-Viral-Integration", r"viral integration|integrat(ion|ome) of (hbv|hpv)"),
    ("2-Topic/04-Omics/12-Gene-Fusion", r"gene fusion|fusion gene|\balk\b.{0,20}fusion|ntrk"),
    ("2-Topic/04-Omics/15-Cell-Free-mtDNA", r"mitochondrial (dna|genome)|\bmtdna\b"),
    ("2-Topic/04-Omics/06-Repeat-Expansion",
     r"repeat expansion|tandem repeat|microsatellite (repeat|instability)"),
    ("2-Topic/04-Omics/07-Somatic-Mosaicism", r"mosaicism|somatic mosaic"),
    ("2-Topic/04-Omics/05-Chromothripsis", r"chromothripsis|chromoplexy"),
    ("2-Topic/04-Omics/18-3D-Genome",
     r"\b3d genome\b|chromatin (conformation|architecture)|\bhi[- ]c\b"),
    ("2-Topic/04-Omics/20-Omics-Applications/1-Cell-Free",
     r"cell[- ]free dna|\bcfdna\b|circulating (cell[- ]free|nucleic acid)"),
    ("2-Topic/04-Omics/21-Proteomics", r"proteom|protein (abundance|quantification)"),
    ("2-Topic/04-Omics/22-Multi-Omics", r"multi[- ]omics|integrative (omics|analysis)"),
    ("2-Topic/04-Omics/26-Cohorts/1-NHLBI-TOPMed", r"topmed|trans[- ]omics for precision medicine"),
    ("2-Topic/04-Omics/24-Genome-In-A-Bottle", r"genome in a bottle|\bgiab\b"),
    ("2-Topic/04-Omics/25-Precisionfda", r"precisionfda"),
    # ── 2-topic/05-technology ────────────────────────────────────────────
    ("2-Topic/05-Technology/02-Third-Generation/1-Oxford-Nanopore",
     r"nanopore|\bont\b sequencing|minion"),
    ("2-Topic/05-Technology/02-Third-Generation/2-PacBio", r"pacbio|\bsmrt\b|single[- ]molecule real[- ]time"),
    ("2-Topic/05-Technology/04-scRNA-Seq", r"single[- ]cell rna|\bscrna\b|single[- ]cell transcriptom"),
    ("2-Topic/05-Technology/03-Single-Cell", r"single[- ]cell|single[- ]nucle"),
    ("2-Topic/05-Technology/05-Spatial-Omics",
     r"spatial (transcriptom|omics|proteom)|\bvisium\b|\bmerfish\b|slide[- ]seq"),
    ("2-Topic/05-Technology/06-TCR-Seq",
     r"\btcr[- ]?seq\b|t[- ]cell receptor repertoire|immune repertoire|repertoire sequencing"),
    ("2-Topic/05-Technology/07-NanoString/2-nCounter", r"nanostring|ncounter"),
    ("2-Topic/05-Technology/08-Microarray", r"microarray|expression array|gene chip"),
    ("2-Topic/05-Technology/09-MassARRAY", r"massarray|sequenom|mass spectrometry.{0,20}(genotyp|panel)"),
    ("2-Topic/05-Technology/10-Panels/1-TSO500", r"tso ?500|trusight"),
    ("2-Topic/05-Technology/11-ATAC-Seq", r"atac[- ]seq|chromatin accessibility"),
    ("2-Topic/05-Technology/12-Genome-Editing/1-CRISPR",
     r"crispr|cas9|base editing|prime editing|genome editing"),
    ("2-Topic/05-Technology/13-Mass-Spectrometry", r"maldi|mass spectrometry|\blc[- ]ms\b"),
    ("2-Topic/05-Technology/15-Exosome", r"exosom|extracellular vesicle"),
    ("2-Topic/05-Technology/16-Optical-Mapping", r"optical (genome )?mapping|bionano"),
    ("2-Topic/05-Technology/17-Radiomics", r"radiomic|radiogenom"),
    ("2-Topic/05-Technology/19-RNAseq", r"rna[- ]?seq|transcriptom(e|ic) (sequencing|profiling)"),
    ("2-Topic/05-Technology/01-NGS",
     r"next[- ]generation sequencing|\bngs\b|whole[- ]genome sequencing|targeted sequencing"),
    ("2-Topic/05-Technology/14-Protein-Assays/2-Olink", r"olink"),
    ("2-Topic/05-Technology/14-Protein-Assays/3-SIMOA", r"\bsimoa\b|single[- ]molecule array"),
    ("2-Topic/05-Technology/05-Spatial-Omics/1-Spatial-Proteomics", r"spatial proteom|imaging mass cytometry"),
    # ── 2-topic/06-ai ────────────────────────────────────────────────────
    ("2-Topic/06-AI/06-Pathology-AI",
     r"whole[- ]slide image|\bwsi\b|pathology (image|ai|model)|histopatholog.{0,30}(deep|learn|ai)"),
    ("2-Topic/06-AI/05-Imaging-AI", r"medical imag|ct (image|scan)|mri image|radiology"),
    ("2-Topic/06-AI/07-NLP",
     r"natural language processing|\blanguage model|\bllms?\b|\bbert\b|text mining"),
    ("2-Topic/06-AI/04-Generative-Models", r"generative adversarial|\bgan\b|diffusion model"),
    ("2-Topic/06-AI/03-Transfer-Learning", r"transfer learning|domain adaptation"),
    ("2-Topic/06-AI/08-Deep-Learning-On-Omics",
     r"deep learning.{0,40}(omics|genom|sequenc|variant)"),
    ("2-Topic/06-AI/01-Deep-Learning",
     r"deep learning|neural network|convolutional|\btransformer\b"),
    ("2-Topic/06-AI/02-Machine-Learning",
     r"machine learning|random forest|gradient boosting|xgboost|support vector"),
    ("2-Topic/06-AI/14-Federated-Learning", r"federated learning"),
    # ── 2-topic/07-methods ───────────────────────────────────────────────
    ("2-Topic/07-Methods/01-Algorithms/2-BLAST", r"\bblast\b"),
    ("2-Topic/07-Methods/03-Deconvolution",
     r"deconvolut|cell[- ]type composition|cellular composition"),
    ("2-Topic/07-Methods/04-Batch-Correction", r"batch effect|batch correction|harmoniz"),
    ("2-Topic/07-Methods/06-Gene-Set-Enrichment",
     r"gene set enrichment|\bgsea\b|enrichment analysis"),
    ("2-Topic/07-Methods/07-Text-Mining", r"text mining|literature mining|literature[- ]based"),
    ("2-Topic/07-Methods/10-Population-Genetics",
     r"population genetics|genome[- ]wide association|\bgwas\b"),
    ("2-Topic/07-Methods/11-Mendelian-Randomization", r"mendelian randomi[sz]ation"),
    ("2-Topic/07-Methods/15-R-Packages", r"\br package\b|bioconductor|\bcran\b"),
    ("2-Topic/07-Methods/17-Databases", r"\bdatabase\b|\bportal\b|\bweb server\b"),
    ("2-Topic/07-Methods/02-Statistics", r"statistical (method|framework|model)|bayesian"),
    # ── 2-topic/09-synthetic-biology ─────────────────────────────────────
    ("2-Topic/09-Synthetic-Biology/1-DNA-Storage",
     r"dna (data )?storage|information storage in dna|synthetic dna archive"),
    ("2-Topic/09-Synthetic-Biology/2-DNA-Computing", r"dna comput|molecular comput"),
    # ── 2-topic/12-computing ─────────────────────────────────────────────
    ("2-Topic/12-Computing/2-Quantum", r"quantum (comput|algorithm)"),
    ("2-Topic/12-Computing/1-Security-And-Privacy",
     r"\bprivacy\b|homomorphic encryption|secure multi[- ]party"),
    # ── 3-type ───────────────────────────────────────────────────────────
    ("3-Type/9-Review", r"\breview\b|\bsurvey\b|state of the art|advances in"),
    ("3-Type/5-Guideline", r"\bguideline|consensus statement|recommendations? (for|on) "),
    ("3-Type/4-Commentary", r"\bcommentary\b|\beditorial\b|\bperspective\b|\bopinion\b"),
]

COMPILED = [(label, re.compile(pattern, re.IGNORECASE)) for label, pattern in RULES]


def load_unlabeled(data_dir: Path) -> list[tuple[str, str, str]]:
    db = data_dir / "index.db"
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        rows = con.execute(
            "select key, title, coalesce(year,'') from papers "
            "where labels is null or labels = '' "
            "order by key"
        ).fetchall()
    finally:
        con.close()
    return [(key, title or "", year) for key, title, year in rows]


def known_labels(data_dir: Path) -> set[str]:
    data = json.loads((data_dir / "labels.json").read_text(encoding="utf-8"))
    return {name for name in data.get("labels", []) if name != "starred"}


def build_plan(papers, verbose: bool = False) -> dict[str, list[str]]:
    plan: dict[str, list[str]] = defaultdict(list)
    for key, title, _year in papers:
        hits: list[str] = []
        for label, rx in COMPILED:
            if len(hits) >= MAX_LABELS:
                break
            if rx.search(title):
                hits.append(label)
        for label in hits:
            plan[label].append(key)
        if verbose and hits:
            print(f"{key}: {hits}", file=sys.stderr)
    return dict(plan)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--data", default=str(Path.home() / ".local/share/paper-vault"))
    ap.add_argument("--out", default="scratch/kw-plan.json")
    ap.add_argument("--verbose", action="store_true")
    args = ap.parse_args(argv)

    data_dir = Path(args.data).expanduser()
    labels = known_labels(data_dir)
    missing = sorted({label for label, _ in RULES if label not in labels})
    if missing:
        print("unknown label targets:", file=sys.stderr)
        for name in missing:
            print("  " + name, file=sys.stderr)

    papers = load_unlabeled(data_dir)
    plan = build_plan(papers, args.verbose)
    labelled = {key for keys in plan.values() for key in keys}
    print(f"unlabeled papers : {len(papers)}")
    print(f"matched by rules : {len(labelled)}")
    print(f"still unlabeled  : {len(papers) - len(labelled)}")
    print(f"labels touched   : {len(plan)}")
    for label, keys in sorted(plan.items(), key=lambda kv: -len(kv[1]))[:20]:
        print(f"  {len(keys):5d}  {label}")

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(plan, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"plan written to {out}")
    return 0 if not missing else 1


if __name__ == "__main__":
    raise SystemExit(main())
