"""Structured handling of author names.

The ``author`` BibTeX field stores names as an ``and``-separated string (the
BibTeX standard).  Internally that is an awkward representation: it is a flat
string rather than a list of people, and it mixes parsing concerns with data.

This module is the single place that converts between:
  * the BibTeX ``author`` string (``"Family, Given and ..."``), and
  * a structured list of :class:`AuthorName` objects.

It also provides human-friendly display formatting (comma-separated, with
``et al.`` truncation) so the UI no longer has to show the raw ``and`` string.

Name representations handled:
  * BibTeX standard ``Family, Given``
  * natural order ``Given Family``
  * corporate / literal names, e.g. ``{World Health Organization}``
  * single-letter initials (``Smith, J.``)
  * multi-word family names with particles (``van der Waals, Johannes``)
  * suffixes (``Smith, John Jr.``)
  * mononyms (``Aristotle``)
  * legacy comma-separated lists without ``and`` (``K Thorlund, J Haggstrom``)
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

# Common suffixes after a given name (case-insensitive, compared without a dot).
_SUFFIXES = {
    "jr",
    "sr",
    "ii",
    "iii",
    "iv",
    "v",
    "vi",
    "vii",
    "viii",
    "ix",
}


@dataclass(slots=True)
class AuthorName:
    """A single author name.

    Exactly one of ``name`` (literal / corporate) or ``family`` (with optional
    ``given``, ``prefix``, ``suffix``) is meaningful.
    """

    family: str = ""
    given: str = ""
    prefix: str = ""  # honorific part before the name, e.g. "Dr."
    suffix: str = ""  # e.g. "Jr.", "II"
    name: str = ""  # literal name (corporate author or mononym)

    @property
    def is_corporate(self) -> bool:
        """True when the whole name is a literal (corporate / mononym)."""
        return bool(self.name)

    @property
    def is_empty(self) -> bool:
        return not (self.name or self.family or self.given or self.prefix or self.suffix)

    def to_dict(self) -> dict[str, str]:
        """Only non-empty parts, so JSON stays compact."""
        return {k: v for k, v in asdict(self).items() if v}


# ── Field splitting ────────────────────────────────────────────────


def _scan_top_level(text: str, sep: str) -> list[str]:
    """Split *text* on *sep* (a literal substring) only at brace/quote depth 0."""
    parts: list[str] = []
    current: list[str] = []
    depth = 0
    in_quotes = False
    i = 0
    n = len(text)
    sep_lower = sep.lower()

    while i < n:
        ch = text[i]
        if ch == '"' and (i == 0 or text[i - 1] != "\\"):
            in_quotes = not in_quotes
        if not in_quotes:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1

        if not in_quotes and depth == 0 and text[i : i + len(sep)].lower() == sep_lower:
            parts.append("".join(current).strip())
            current = []
            i += len(sep)
            continue

        current.append(ch)
        i += 1

    tail = "".join(current).strip()
    if tail:
        parts.append(tail)
    return parts


def _split_and(text: str) -> list[str]:
    """Split a BibTeX author field on the `` and `` separator."""
    return _scan_top_level(text, " and ")


def _split_commas(text: str) -> list[str]:
    """Split on top-level commas, then also treat a comma inside ``{}`` as a separator."""
    return _scan_top_level(text, ",")


def _strip_wrapping(value: str) -> str:
    """Remove matching braces or quotes wrapping the whole value."""
    value = value.strip()
    while len(value) >= 2 and value[0] == "{" and value[-1] == "}":
        value = value[1:-1].strip()
    while len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        value = value[1:-1].strip()
    return value


def _is_initial(token: str) -> bool:
    token = token.strip().rstrip(".")
    return len(token) == 1 or (len(token) == 2 and token[0].isupper() and token[1] == ".")


def _is_suffix(token: str) -> bool:
    return token.strip().rstrip(".").lower() in _SUFFIXES


# ── Parsing ────────────────────────────────────────────────────────


def split_author_list(author_str: str) -> list[str]:
    """Split a BibTeX ``author`` string into individual author segments.

    Prefers the ``and`` separator.  When no ``and`` is present, falls back to
    splitting on top-level commas for the legacy natural-order list format
    (``K Thorlund, J Haggstrom``), but only when there are three or more
    segments — a single ``Family, Given`` (exactly two comma-parts) is kept as
    one author.
    """
    text = (author_str or "").strip()
    if not text:
        return []

    out = _split_and(text)
    if len(out) > 1:
        return [s for s in out if s]

    # No "and". A single "Family, Given" has exactly one top-level comma.
    comma_parts = [s for s in _split_commas(text) if s]
    if len(comma_parts) >= 3:
        return comma_parts
    return [text]


def parse_name(segment: str) -> AuthorName:
    """Parse a single author segment into an :class:`AuthorName`."""
    raw = segment.strip()
    if not raw:
        return AuthorName()

    # Corporate / literal name wrapped in braces or with a single token.
    inner = _strip_wrapping(raw)
    if inner != raw and inner and "," not in inner:
        return AuthorName(name=inner)

    if "," in inner:
        family_part, rest = inner.split(",", 1)
        family = family_part.strip()
        rest = rest.strip()
        given_parts: list[str] = []
        suffix: str = ""
        if rest:
            tokens = rest.split()
            # A trailing suffix moves out of the given name.
            for idx in range(len(tokens) - 1, -1, -1):
                if _is_suffix(tokens[idx]):
                    suffix = tokens[idx]
                    tokens = tokens[:idx]
                else:
                    break
            given_parts = tokens
        return AuthorName(
            family=family,
            given=" ".join(given_parts),
            suffix=suffix,
        )

    # No comma: natural order "Given Family" or a literal/mononym.
    tokens = inner.split()
    if len(tokens) == 1:
        return AuthorName(name=inner)

    # Single-letter last token is an initial-swap artifact (e.g. "Tanaka K"), so
    # the preceding part is the family.
    if _is_initial(tokens[-1]):
        return AuthorName(family=" ".join(tokens[:-1]), given=tokens[-1])

    return AuthorName(family=tokens[-1], given=" ".join(tokens[:-1]))


def parse_authors(author_str: str) -> list[AuthorName]:
    """Parse a BibTeX ``author`` string into a list of :class:`AuthorName`."""
    return [parse_name(seg) for seg in split_author_list(author_str)]


# ── Formatting ─────────────────────────────────────────────────────


def format_author(author: AuthorName) -> str:
    """Serialize a single name back to a BibTeX ``author`` segment."""
    if author.is_corporate:
        return f"{{{author.name}}}"
    if not author.family:
        return author.given or author.name

    family = author.family
    if author.prefix:
        family = f"{author.prefix} {family}"
    parts = [family]
    if author.given:
        rest = author.given
        if author.suffix:
            rest = f"{rest} {author.suffix}"
        parts.append(rest)
    return ", ".join(parts)


def format_authors(authors: list[AuthorName]) -> str:
    """Serialize a list of :class:`AuthorName` back to a BibTeX ``author``
    string, joined by `` and `` (the BibTeX separator).
    """
    return " and ".join(format_author(a) for a in authors if not a.is_empty)


# ── Display ────────────────────────────────────────────────────────


def format_name_display(author: AuthorName) -> str:
    """A compact human-readable form of one name (``Hu, Huiqian``)."""
    if author.is_corporate:
        return author.name
    if author.family:
        return f"{author.family}, {author.given}".rstrip(", ")
    return author.given or author.name


def format_authors_display(author_str: str, max_authors: int = 3) -> str:
    """Format a BibTeX ``author`` string for display, truncating with ``et al.``.

    Produces e.g. ``"Hu, Huiqian; Zhao, Huanbin; Lu, Ping et al."`` instead of
    the raw ``and``-separated BibTeX string.
    """
    authors = parse_authors(author_str)
    return format_names_display(authors, max_authors=max_authors)


def format_names_display(authors: list[AuthorName], max_authors: int = 3) -> str:
    """Display a structured author list, truncating many authors with ``et al.``.

    Names are shown in ``Family, Given`` citation form, separated by semicolons
    so the inner comma of each name does not create ambiguity.
    """
    if not authors:
        return ""
    shown = [format_name_display(a) for a in authors[:max_authors]]
    tail = " et al." if len(authors) > max_authors else ""
    return "; ".join(shown) + tail


def first_author_family(author_str: str) -> str:
    """First author's family name (used for key generation)."""
    authors = parse_authors(author_str)
    if not authors:
        return ""
    first = authors[0]
    if first.is_corporate:
        return first.name
    if first.family:
        return first.family
    # Single-letter "family" fallback matches legacy behaviour.
    return first.given or first.name


_PAYLOAD_KEYS = {"family", "given", "prefix", "suffix", "name"}


def from_payload(authors: list[dict] | list[str] | None) -> list[AuthorName]:
    """Convert a JSON payload (list of name dicts or string names) to names.

    Accepts the compact ``{family, given, name}`` objects sent by the frontend
    or plain strings (parsed with :func:`parse_name`).  This lets the API accept
    structured authors without exposing BibTeX syntax to clients.
    """
    if not authors:
        return []
    result: list[AuthorName] = []
    for item in authors:
        if isinstance(item, str):
            result.append(parse_name(item))
        elif isinstance(item, dict):
            result.append(AuthorName(**{k: v for k, v in item.items() if k in _PAYLOAD_KEYS}))
    return result
