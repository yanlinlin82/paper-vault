from __future__ import annotations

import io
import logging
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

MAX_FULLTEXT_CHARS = 8000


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
