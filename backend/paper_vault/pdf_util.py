from __future__ import annotations

import io
import logging
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

MAX_FULLTEXT_CHARS = 8000

#: Upper bound for one page-range extraction request. An agent asking for the
#: whole document should still get a bounded answer.
MAX_PAGE_TEXT_CHARS = 40_000


def extract_text_from_pdf(pdf_path: Path, *, max_chars: int = MAX_FULLTEXT_CHARS) -> str:
    """Extract plain text from a PDF file, truncated to max_chars."""
    try:
        from pypdf import PdfReader
    except ImportError:
        return ""

    try:
        reader = PdfReader(str(pdf_path))
        parts: list[str] = []
        total = 0
        for page in reader.pages:
            text = (page.extract_text() or "").strip()
            if not text:
                continue
            if total + len(text) > max_chars:
                allowed = max_chars - total
                if allowed > 0:
                    parts.append(text[:allowed])
                break
            parts.append(text)
            total += len(text)
        return "\n\n".join(parts)
    except Exception:
        # pypdf raises several unrelated exception types on malformed input;
        # callers treat extraction as best-effort, so log and return "".
        logger.debug("PDF text extraction failed for %s", pdf_path, exc_info=True)
        return ""


def parse_page_spec(spec: str | None) -> list[tuple[int, int]] | None:
    """Parse ``"1-3,7"`` into 1-based inclusive page ranges.

    Returns ``None`` for an empty spec (meaning "the whole document"). Raises
    ``ValueError`` for a malformed spec so the caller can answer 400 instead of
    silently reading every page.
    """
    if not spec or not spec.strip():
        return None
    ranges: list[tuple[int, int]] = []
    for part in spec.replace(" ", "").split(","):
        if not part:
            continue
        if "-" in part:
            start_text, _, end_text = part.partition("-")
            if not start_text or not end_text:
                raise ValueError(f"Invalid page spec {spec!r}; expected e.g. '1-3,7'")
        else:
            start_text = end_text = part
        if not start_text.isdigit() or not end_text.isdigit():
            raise ValueError(f"Invalid page spec {spec!r}; expected e.g. '1-3,7'")
        start, end = int(start_text), int(end_text)
        if start < 1 or end < start:
            raise ValueError(f"Invalid page range {part!r} in spec {spec!r}")
        ranges.append((start, end))
    if not ranges:
        raise ValueError(f"Invalid page spec {spec!r}; expected e.g. '1-3,7'")
    return ranges


def extract_text_pages(
    pdf_path: Path,
    *,
    pages: list[tuple[int, int]] | None = None,
    max_chars: int = MAX_FULLTEXT_CHARS,
    page_markers: bool = True,
) -> dict[str, Any]:
    """Extract page text, optionally limited to 1-based page ranges.

    Returns ``{"text", "pages_read", "total_pages", "truncated"}``. Page
    markers (``[p.3]``) let a reader cite the page a passage came from.
    """
    try:
        from pypdf import PdfReader
    except ImportError:
        return {"text": "", "pages_read": [], "total_pages": 0, "truncated": False}

    try:
        reader = PdfReader(str(pdf_path))
        total_pages = len(reader.pages)
    except Exception:
        # pypdf raises several unrelated exception types on malformed input;
        # extraction is best-effort, so log and report an empty result.
        logger.debug("PDF text extraction failed for %s", pdf_path, exc_info=True)
        return {"text": "", "pages_read": [], "total_pages": 0, "truncated": False}

    if pages is None:
        selected = list(range(1, total_pages + 1))
    else:
        wanted: set[int] = set()
        for start, end in pages:
            wanted.update(range(start, min(end, total_pages) + 1))
        selected = sorted(wanted)

    parts: list[str] = []
    pages_read: list[int] = []
    used = 0
    truncated = False
    for page_no in selected:
        try:
            text = (reader.pages[page_no - 1].extract_text() or "").strip()
        except Exception:
            logger.debug("Page %s of %s failed", page_no, pdf_path, exc_info=True)
            continue
        if not text:
            continue
        block = f"[p.{page_no}]\n{text}" if page_markers else text
        if used + len(block) + 2 > max_chars:
            allowed = max_chars - used
            if allowed > 0:
                parts.append(block[:allowed])
                pages_read.append(page_no)
            truncated = True
            break
        parts.append(block)
        pages_read.append(page_no)
        used += len(block) + 2

    return {
        "text": "\n\n".join(parts),
        "pages_read": pages_read,
        "total_pages": total_pages,
        "truncated": truncated,
    }


def extract_first_page_text(pdf_path: Path) -> str:
    """Extract plain text from the first page of a PDF file."""
    try:
        from pypdf import PdfReader
    except ImportError:
        return ""
    try:
        return _first_page_text(PdfReader(str(pdf_path)))
    except Exception:
        logger.debug("PDF first-page extraction failed for %s", pdf_path, exc_info=True)
        return ""


def extract_first_page_text_bytes(data: bytes) -> str:
    """Extract plain text from the first page of in-memory PDF content."""
    try:
        from pypdf import PdfReader
    except ImportError:
        return ""
    try:
        return _first_page_text(PdfReader(io.BytesIO(data)))
    except Exception:
        logger.debug("PDF first-page extraction failed for in-memory data", exc_info=True)
        return ""


def _first_page_text(reader: Any) -> str:
    """Return the first page's text from a pypdf PdfReader."""
    if not reader.pages:
        return ""
    return (reader.pages[0].extract_text() or "").strip()


def find_pdf_file(files_dir: Path) -> Path | None:
    """Find the first PDF file in the files directory."""
    if not files_dir.exists():
        return None
    for item in sorted(files_dir.iterdir()):
        if item.is_file() and item.suffix.lower() == ".pdf":
            return item
    return None
