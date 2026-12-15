from __future__ import annotations

from dataclasses import dataclass


@dataclass(slots=True)
class BibEntry:
    entry_type: str
    key: str
    fields: dict[str, str]
    raw: str


def split_entries(content: str) -> list[str]:
    entries: list[str] = []
    i = 0
    n = len(content)

    while i < n:
        at = content.find("@", i)
        if at == -1:
            break

        brace = content.find("{", at)
        if brace == -1:
            break

        depth = 0
        j = brace
        in_quotes = False

        while j < n:
            ch = content[j]

            if ch == '"' and (j == 0 or content[j - 1] != "\\"):
                in_quotes = not in_quotes
            elif not in_quotes:
                if ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        entries.append(content[at : j + 1].strip())
                        i = j + 1
                        break
            j += 1
        else:
            break

    return entries


def _split_top_level_comma(text: str) -> list[str]:
    parts: list[str] = []
    current: list[str] = []
    depth = 0
    in_quotes = False

    for idx, ch in enumerate(text):
        if ch == '"' and (idx == 0 or text[idx - 1] != "\\"):
            in_quotes = not in_quotes

        if not in_quotes:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1

        if ch == "," and depth == 0 and not in_quotes:
            part = "".join(current).strip()
            if part:
                parts.append(part)
            current = []
            continue

        current.append(ch)

    tail = "".join(current).strip()
    if tail:
        parts.append(tail)
    return parts


def _clean_value(value: str) -> str:
    value = value.strip().rstrip(",").strip()
    if value.startswith("{") and value.endswith("}"):
        return value[1:-1].strip()
    if value.startswith('"') and value.endswith('"'):
        return value[1:-1].strip()
    return value


def parse_entry(entry: str) -> BibEntry:
    raw = entry.strip()
    if not raw.startswith("@"):
        raise ValueError("Invalid BibTeX entry: missing @")

    lbrace = raw.find("{")
    rbrace = raw.rfind("}")
    if lbrace == -1 or rbrace == -1 or rbrace <= lbrace:
        raise ValueError("Invalid BibTeX entry braces")

    entry_type = raw[1:lbrace].strip().lower()
    body = raw[lbrace + 1 : rbrace].strip()
    parts = _split_top_level_comma(body)
    if not parts:
        raise ValueError("Invalid BibTeX entry body")

    key = parts[0].strip()
    if not key:
        raise ValueError("BibTeX key is empty")

    fields: dict[str, str] = {}
    for part in parts[1:]:
        if "=" not in part:
            continue
        name, value = part.split("=", 1)
        field_name = name.strip().lower()
        if not field_name:
            continue
        fields[field_name] = _clean_value(value)

    return BibEntry(entry_type=entry_type, key=key, fields=fields, raw=raw)


def parse_entries(content: str) -> list[BibEntry]:
    return [parse_entry(chunk) for chunk in split_entries(content)]


def arxiv_from_fields(fields: dict[str, str]) -> str:
    """Return the arXiv ID of a field dict (``archiveprefix`` + ``eprint``).

    Returns ``""`` when the entry is not an arXiv preprint.  Shared by the
    identifier index and the citation graph so both agree on the rule.
    """
    if (fields.get("archiveprefix") or "").strip().lower() != "arxiv":
        return ""
    return (fields.get("eprint") or "").strip()


def venue_from_fields(fields: dict[str, str]) -> str:
    """Return a display venue for a BibTeX field dict."""
    for key in ("journal", "journaltitle", "booktitle"):
        value = (fields.get(key) or "").strip()
        if value:
            return value

    eprint = (fields.get("eprint") or "").strip()
    if eprint:
        prefix = (fields.get("archiveprefix") or "").strip()
        if not prefix:
            prefix = (fields.get("eprinttype") or "").strip()
        if not prefix:
            prefix = "arXiv"
        elif prefix.lower() == "arxiv":
            prefix = "arXiv"
        return f"{prefix}:{eprint}"

    doi = (fields.get("doi") or "").strip()
    if doi.lower().startswith("10.1101/"):
        url = (fields.get("url") or "").strip().lower()
        if "medrxiv" in url:
            return "medRxiv"
        if "biorxiv" in url:
            return "bioRxiv"
        return "bioRxiv/medRxiv"

    for key in ("howpublished", "publisher"):
        value = (fields.get(key) or "").strip()
        if value:
            return value

    return ""


def build_entry_text(entry_type: str, key: str, fields: dict[str, str]) -> str:
    lines = [f"@{entry_type}{{{key},"]

    preferred = ["title", "author", "year", "journal", "booktitle", "doi", "url"]
    ordered_keys = [k for k in preferred if k in fields]
    ordered_keys.extend(k for k in sorted(fields) if k not in ordered_keys)

    for name in ordered_keys:
        value = fields[name].strip()
        lines.append(f"  {name} = {{{value}}},")

    lines.append("}")
    return "\n".join(lines)
