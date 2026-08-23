"""Tests for the author name parsing / formatting utilities."""

from __future__ import annotations

from paper_vault.authors import (
    AuthorName,
    format_authors,
    format_authors_display,
    from_payload,
    parse_authors,
)


class TestParseAuthors:
    def test_bibtex_family_given(self) -> None:
        authors = parse_authors("Hu, Huiqian and Zhao, Huanbin")
        assert [a.to_dict() for a in authors] == [
            {"family": "Hu", "given": "Huiqian"},
            {"family": "Zhao", "given": "Huanbin"},
        ]

    def test_natural_order_given_family(self) -> None:
        authors = parse_authors("Huiqian Hu and Juan Zhao")
        assert authors[0].family == "Hu"
        assert authors[0].given == "Huiqian"
        assert authors[1].family == "Zhao"
        assert authors[1].given == "Juan"

    def test_corporate_braced_name(self) -> None:
        authors = parse_authors("{World Health Organization} and Smith, John")
        assert authors[0].is_corporate
        assert authors[0].name == "World Health Organization"
        assert authors[1].family == "Smith"
        assert authors[1].given == "John"

    def test_single_letter_initial_is_swapped(self) -> None:
        # "Tanaka K" is an initial-swap artifact -> family = Tanaka
        authors = parse_authors("Tanaka K")
        assert authors[0].family == "Tanaka"
        assert authors[0].given == "K"

    def test_suffix_is_detached_from_given(self) -> None:
        authors = parse_authors("Smith, John Jr. and van der Waals, Johannes")
        assert authors[0].family == "Smith"
        assert authors[0].given == "John"
        assert authors[0].suffix == "Jr."
        assert authors[1].family == "van der Waals"
        assert authors[1].given == "Johannes"

    def test_empty_returns_empty(self) -> None:
        assert parse_authors("") == []
        assert parse_authors(None) == []

    def test_legacy_comma_list(self) -> None:
        authors = parse_authors("K Thorlund, J Haggstrom, P Doe")
        assert len(authors) == 3


class TestFormatAuthors:
    def test_roundtrip_bibtex(self) -> None:
        raw = "Hu, Huiqian and Zhao, Huanbin and Lu, Ping"
        assert format_authors(parse_authors(raw)) == raw

    def test_corporate_keeps_braces(self) -> None:
        assert format_authors([AuthorName(name="World Health Organization")]) == (
            "{World Health Organization}"
        )

    def test_filters_empty_names(self) -> None:
        assert format_authors([AuthorName(family="Hu", given="H"), AuthorName()]) == (
            "Hu, H"
        )


class TestDisplay:
    def test_truncates_with_et_al(self) -> None:
        raw = "A, One and B, Two and C, Three and D, Four"
        assert format_authors_display(raw) == "A, One; B, Two; C, Three et al."
        assert format_authors_display(raw, max_authors=2) == "A, One; B, Two et al."

    def test_no_truncation_when_short(self) -> None:
        assert format_authors_display("Smith, John") == "Smith, John"

    def test_empty(self) -> None:
        assert format_authors_display("") == ""


class TestFromPayload:
    def test_dicts(self) -> None:
        names = from_payload([{"family": "Hu", "given": "Huiqian"}, {"name": "WHO"}])
        assert format_authors(names) == "Hu, Huiqian and {WHO}"

    def test_strings(self) -> None:
        names = from_payload(["Hu, Huiqian", "Zhao, Huanbin"])
        assert format_authors(names) == "Hu, Huiqian and Zhao, Huanbin"

    def test_empty(self) -> None:
        assert from_payload(None) == []
        assert from_payload([]) == []
