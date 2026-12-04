"""LIKE pattern helpers for the SQLite-backed stores.

Several queries match a user-supplied label or search term against a
delimiter-wrapped column (``,cell_biology,``) or a free-text column.  A raw
value can contain ``%``, ``_`` or ``\\``, which LIKE reads as wildcards or as
its own escape character: filtering by the label ``cell_biology`` would also
return a paper labelled ``cellXbiology``.

Callers must pair these patterns with :data:`ESCAPE_CLAUSE`, for example::

    conditions.append(
        f"',' || papers.labels || ',' LIKE ?{ESCAPE_CLAUSE}"
    )
    params.append(delimited_pattern(label))
"""

from __future__ import annotations

#: Delimiter used to wrap multi-value columns (``labels``, ``matched_rule_ids``).
DELIMITER = ","

#: SQLite clause naming the LIKE escape character (a single backslash).
ESCAPE_CLAUSE = r" ESCAPE '\'"


def escape_like(value: str) -> str:
    """Escape LIKE metacharacters (``\\``, ``%``, ``_``) in *value*."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def contains_pattern(value: str) -> str:
    """Pattern matching *value* anywhere in a column (``%value%``)."""
    return f"%{escape_like(value)}%"


def prefix_pattern(value: str) -> str:
    """Pattern matching *value* at the start of a column (``value%``)."""
    return f"{escape_like(value)}%"


def delimited_pattern(value: str) -> str:
    """Pattern matching *value* as one whole element of a delimited column."""
    return f"%{DELIMITER}{escape_like(value)}{DELIMITER}%"


def delimited_prefix_pattern(value: str) -> str:
    """Pattern matching a sub-path of *value* inside a delimited column.

    Companion of :func:`delimited_pattern`: together they match *value* itself
    and every descendant, which is what ``label_include_sub`` needs.
    """
    return f"%{DELIMITER}{escape_like(value)}/%{DELIMITER}%"
