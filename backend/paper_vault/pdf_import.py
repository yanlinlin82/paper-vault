"""PDF import: create a paper record from an uploaded PDF file.

Flow: extract text from the first page → find a DOI → look it up →
verify that the resolved title matches the first-page title (heuristic
comparison, with an optional DeepSeek-assisted judgement when the
heuristic is inconclusive) → save the record → attach the PDF file.

Fallback chain when accurate metadata cannot be obtained:
DOI metadata → first-page title → filename-derived title.
"""

from __future__ import annotations

import logging
import re
from difflib import SequenceMatcher
from pathlib import Path

from paper_vault.ai import confirm_title_match
from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.lookup import lookup_id
from paper_vault.pdf_util import extract_first_page_text_bytes
from paper_vault.repository import build_key

logger = logging.getLogger(__name__)

# DOI: 10.<registrant>/<suffix>. The suffix may contain the punctuation
# allowed by the CrossRef spec, so we match up to the first whitespace and
# strip trailing sentence punctuation afterwards. A negative lookbehind
# prevents matching a "10." that is part of a longer number.
_DOI_RE = re.compile(r"(?<![\w.])10\.\d{4,9}/[^\s]+", re.IGNORECASE)
_DOI_TRAILING = ".,;:!?)]}>\"'"

_VERDICT_MATCH = "match"
_VERDICT_MISMATCH = "mismatch"
_VERDICT_UNCERTAIN = "uncertain"


# ── Text analysis ─────────────────────────────────────────────────


def find_doi(text: str) -> str | None:
    """Return the first DOI-looking string in *text*, or None."""
    if not text:
        return None
    m = _DOI_RE.search(text)
    if not m:
        return None
    doi = re.sub(r"\s+", "", m.group(0)).rstrip(_DOI_TRAILING)
    return doi or None


def extract_title(text: str) -> str:
    """Extract a title candidate from PDF first-page text.

    Heuristic: the first non-empty line that does not look like
    metadata (arXiv/DOI markers, URLs, numeric-only lines). Returns
    "" when nothing usable is present.
    """
    for line in (text or "").splitlines():
        line = line.strip()
        if not line or _is_noise_line(line):
            continue
        return _clean_title(line)
    return ""


def _is_noise_line(line: str) -> bool:
    """Return True when *line* looks like page metadata rather than a title."""
    lowered = line.lower()
    if lowered.startswith(("arxiv:", "doi:", "http://", "https://", "doi.org", "@")):
        return True
    if len(line) < 4:
        return True
    if re.fullmatch(r"[\d\s,.\-()\[\]/]+", line):
        return True
    return False


def _clean_title(title: str) -> str:
    title = re.sub(r"\s+", " ", title).strip()
    title = title.strip(" .,;:!?\"'()[]")
    return title[:300]


def titles_match(title_a: str, title_b: str) -> str:
    """Compare two titles.

    Returns ``match``, ``mismatch``, or ``uncertain`` (when the titles
    are too dissimilar to decide automatically — callers may then ask
    DeepSeek for a judgement).
    """
    na = _normalize_title(title_a)
    nb = _normalize_title(title_b)
    if not na or not nb:
        return _VERDICT_UNCERTAIN
    if na == nb:
        return _VERDICT_MATCH
    shorter, longer = (na, nb) if len(na) <= len(nb) else (nb, na)
    if len(shorter) >= 8 and shorter in longer:
        return _VERDICT_MATCH
    ratio = SequenceMatcher(None, na, nb).ratio()
    if ratio >= 0.85:
        return _VERDICT_MATCH
    if ratio < 0.5:
        return _VERDICT_MISMATCH
    return _VERDICT_UNCERTAIN


def _normalize_title(title: str) -> str:
    """Lowercase and strip punctuation for title comparison."""
    text = re.sub(r"[^\w\s]", "", (title or "").lower())
    return re.sub(r"\s+", " ", text).strip()


def _title_from_filename(filename: str) -> str:
    """Derive a title from the PDF filename (e.g. ``foo_bar.pdf`` → ``foo bar``)."""
    name = Path(filename).stem or filename
    name = re.sub(r"[_\-]+", " ", name)
    name = re.sub(r"\s+", " ", name).strip()
    return name[:300]


# ── Import orchestration ──────────────────────────────────────────


def import_pdf(repo, pdf_bytes: bytes, filename: str) -> dict:
    """Import a PDF file as a new paper record.

    Returns a dict with keys:

    - ``record`` — the created :class:`PaperRecord` (or None on failure)
    - ``source`` — ``doi`` | ``pdf_title`` | ``filename``
    - ``title_matched`` — whether the DOI title matched the PDF title
      (None when no DOI metadata was used)
    - ``file_error`` — error message when attaching the PDF failed
    """
    first_page = extract_first_page_text_bytes(pdf_bytes)
    pdf_title = extract_title(first_page) if first_page else ""

    entry: BibEntry | None = None
    title_matched: bool | None = None
    source = "filename"

    doi = find_doi(first_page) if first_page else None
    if doi:
        try:
            entry = lookup_id(doi)
        except Exception as exc:  # noqa: BLE001 — any lookup failure falls back
            logger.info("DOI lookup failed for %r during PDF import: %s", doi, exc)
            entry = None
    if entry is not None:
        lookup_title = entry.fields.get("title", "")
        verdict = titles_match(pdf_title, lookup_title)
        if verdict == _VERDICT_UNCERTAIN:
            confirmed = _deepseek_confirm(pdf_title, lookup_title)
            if confirmed is not None:
                verdict = _VERDICT_MATCH if confirmed else _VERDICT_MISMATCH
        if verdict == _VERDICT_MATCH:
            title_matched = True
            source = "doi"
        else:
            # The DOI does not resolve to the paper in hand — do not
            # trust its metadata; fall back to the PDF title.
            title_matched = False
            entry = None

    if entry is None:
        entry = _build_fallback_entry(pdf_title, filename)
        source = "pdf_title" if pdf_title else "filename"

    key = repo.resolve_unique_paper_key(entry.key)
    if key != entry.key:
        entry = BibEntry(
            entry_type=entry.entry_type,
            key=key,
            fields=entry.fields,
            raw=build_entry_text(entry.entry_type, key, entry.fields),
        )
    repo.save_fields(key, entry.entry_type, entry.fields, overwrite=True)

    file_error: str | None = None
    try:
        repo.save_file(key, filename, pdf_bytes)
    except Exception as exc:  # noqa: BLE001 — report, do not discard the record
        logger.exception("Failed to attach PDF %s to paper %s", filename, key)
        file_error = str(exc)

    return {
        "record": repo.load(key),
        "source": source,
        "title_matched": title_matched,
        "file_error": file_error,
    }


def _build_fallback_entry(pdf_title: str, filename: str) -> BibEntry:
    """Build a minimal BibEntry from the PDF title or the filename."""
    title = (pdf_title or _title_from_filename(filename)).strip()
    fields: dict[str, str] = {}
    if title:
        fields["title"] = title
    key = build_key("", "", title or "paper")
    return BibEntry(
        entry_type="article",
        key=key,
        fields=fields,
        raw=build_entry_text("article", key, fields),
    )


def _deepseek_confirm(pdf_title: str, lookup_title: str) -> bool | None:
    """Ask DeepSeek whether the two titles refer to the same paper.

    Returns True/False, or None when the API is unavailable or the
    response cannot be parsed (callers then keep the heuristic verdict).
    """
    if not pdf_title or not lookup_title:
        return None
    try:
        return confirm_title_match(pdf_title, lookup_title)
    except Exception as exc:  # noqa: BLE001 — any AI failure falls back
        logger.info("DeepSeek title confirmation unavailable: %s", exc)
        return None
