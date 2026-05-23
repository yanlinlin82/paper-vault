from __future__ import annotations

from pathlib import Path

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
        return ""


def find_pdf_attachment(attachments_dir: Path) -> Path | None:
    """Find the first PDF file in the attachments directory."""
    if not attachments_dir.exists():
        return None
    for item in sorted(attachments_dir.iterdir()):
        if item.is_file() and item.suffix.lower() == ".pdf":
            return item
    return None
