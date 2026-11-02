"""Tests for safe path handling used by the data layer and API."""

from __future__ import annotations

from pathlib import Path

import pytest

from paper_vault.paths import (
    InvalidPathError,
    safe_join,
    validate_component,
    validate_key,
)


@pytest.mark.parametrize(
    "value",
    [
        "",
        ".",
        "..",
        "../escape",
        "nested/file",
        "back\\slash",
        "/etc/passwd",
        "\x00bad",
    ],
)
def test_validate_component_rejects_unsafe_values(value: str) -> None:
    with pytest.raises(InvalidPathError):
        validate_component(value, "filename")


def test_validate_component_accepts_normal_filename() -> None:
    assert validate_component("paper (1).final.pdf", "filename") == "paper (1).final.pdf"


def test_validate_key_delegates_to_component_rules() -> None:
    assert validate_key("smith_2024_dna") == "smith_2024_dna"

    for value in ("..", "../escape", "a/b", "a\\b", "\x00bad"):
        with pytest.raises(InvalidPathError):
            validate_key(value)


def test_safe_join_allows_nested_path_inside_base(tmp_path: Path) -> None:
    base = tmp_path / "files"
    target = base / "sub" / "paper.pdf"
    target.parent.mkdir(parents=True)
    target.write_text("x", encoding="utf-8")

    assert safe_join(base, "sub/paper.pdf") == target.resolve()


@pytest.mark.parametrize(
    "filename",
    [
        "",
        ".",
        "..",
        "../secret.txt",
        "sub/../../secret.txt",
        "/etc/passwd",
    ],
)
def test_safe_join_rejects_escape_attempts(tmp_path: Path, filename: str) -> None:
    base = tmp_path / "files"
    base.mkdir()

    with pytest.raises(InvalidPathError):
        safe_join(base, filename)


def test_safe_join_rejects_symlink_escape(tmp_path: Path) -> None:
    base = tmp_path / "files"
    base.mkdir()
    outside = tmp_path / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    (base / "link").symlink_to(outside)

    with pytest.raises(InvalidPathError):
        safe_join(base, "link")
