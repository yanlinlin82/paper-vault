"""Tests for the SQL LIKE pattern helpers."""

from __future__ import annotations

import sqlite3

from paper_vault.sql_like import (
    ESCAPE_CLAUSE,
    contains_pattern,
    delimited_pattern,
    delimited_prefix_pattern,
    escape_like,
    prefix_pattern,
)


def test_escape_like_escapes_metacharacters() -> None:
    assert escape_like("plain") == "plain"
    assert escape_like("a_b") == r"a\_b"
    assert escape_like("50%") == r"50\%"
    assert escape_like(r"back\slash") == r"back\\slash"


def test_patterns_wrap_the_escaped_value() -> None:
    assert contains_pattern("a_b") == r"%a\_b%"
    assert prefix_pattern("2024_01") == r"2024\_01%"
    assert delimited_pattern("cell_biology") == r"%,cell\_biology,%"
    assert delimited_prefix_pattern("ai") == r"%,ai/%,%"


def test_escape_clause_separates_wildcards_from_literals() -> None:
    """A row matching only through a wildcard must not be selected."""
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE t (labels TEXT)")
    conn.executemany(
        "INSERT INTO t VALUES (?)",
        [(",cell_biology,",), (",cellXbiology,",), (",100%drug,",), (",100Xdrug,",)],
    )

    def matches(label: str) -> list[str]:
        sql = f"SELECT labels FROM t WHERE ',' || labels || ',' LIKE ?{ESCAPE_CLAUSE}"
        return [row[0] for row in conn.execute(sql, (delimited_pattern(label),))]

    assert matches("cell_biology") == [",cell_biology,"]
    assert matches("cellXbiology") == [",cellXbiology,"]
    assert matches("100%drug") == [",100%drug,"]
    assert matches("100Xdrug") == [",100Xdrug,"]
    conn.close()
