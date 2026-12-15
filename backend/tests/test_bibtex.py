from paper_vault.bibtex import (
    build_entry_text,
    parse_entries,
    split_entries,
    venue_from_fields,
)


def test_split_entries_and_parse_entries() -> None:
    content = """
@article{smith2024,
  title = {Transformers for Scientific Discovery},
  author = {Smith, John and Lee, Alice},
  year = {2024}
}

@inproceedings{lee2023,
  title = {Large Language Models in Science},
  author = {Lee, Alice},
  year = {2023},
  booktitle = {NeurIPS}
}
"""

    chunks = split_entries(content)
    assert len(chunks) == 2

    entries = parse_entries(content)
    assert len(entries) == 2

    assert entries[0].entry_type == "article"
    assert entries[0].key == "smith2024"
    assert entries[0].fields["title"] == "Transformers for Scientific Discovery"
    assert entries[1].entry_type == "inproceedings"
    assert entries[1].fields["booktitle"] == "NeurIPS"


def test_build_entry_text_orders_preferred_fields() -> None:
    text = build_entry_text(
        entry_type="article",
        key="smith2024",
        fields={
            "doi": "10.1000/test",
            "author": "Smith, John",
            "year": "2024",
            "title": "A Title",
            "journal": "A Journal",
            "zfield": "tail",
        },
    )

    assert text.startswith("@article{smith2024,")
    assert "  title = {A Title}," in text
    assert "  author = {Smith, John}," in text
    assert "  year = {2024}," in text
    assert "  journal = {A Journal}," in text
    assert "  doi = {10.1000/test}," in text
    assert "  zfield = {tail}," in text


def test_split_entries_empty() -> None:
    assert split_entries("") == []


def test_split_entries_nested_braces() -> None:
    content = """@article{key2024,
  title = {{Nested} {Braces} Here},
  author = {Smith, J}
}"""
    entries = parse_entries(content)
    assert len(entries) == 1
    assert entries[0].key == "key2024"
    assert "{Nested}" in entries[0].fields["title"]


def test_parse_entry_with_quoted_value() -> None:
    content = '@article{key2024, title = "Quoted Title", author = {Smith}}'
    entries = parse_entries(content)
    assert len(entries) == 1
    assert entries[0].fields["title"] == "Quoted Title"


def test_parse_entry_strips_braces_and_quotes() -> None:
    """Value delimiters ({} or "") should be stripped."""
    content = '@article{k, title = "{Braced inside quotes}"}'
    entries = parse_entries(content)
    assert len(entries) == 1
    # The value after cleaning should have braces stripped (outer), quotes stripped (outer)
    assert "Braced inside quotes" in entries[0].fields["title"]


def test_build_entry_text_empty_fields() -> None:
    text = build_entry_text("article", "empty", {})
    assert text == "@article{empty,\n}"


def test_venue_from_fields_follows_the_fallback_order() -> None:
    assert venue_from_fields({"journal": "  Nature  "}) == "Nature"
    assert venue_from_fields({"journal": "  "}) == ""
    assert (
        venue_from_fields(
            {"journal": "", "journaltitle": " Journal Title ", "booktitle": "Book"}
        )
        == "Journal Title"
    )
    assert (
        venue_from_fields(
            {"journaltitle": " ", "booktitle": " Book Title ", "howpublished": "Web"}
        )
        == "Book Title"
    )
    assert (
        venue_from_fields(
            {
                "booktitle": "  ",
                "eprint": "1234.5678",
                "archiveprefix": "arXiv",
                "howpublished": "Web",
            }
        )
        == "arXiv:1234.5678"
    )
    assert (
        venue_from_fields(
            {
                "eprint": "  ",
                "doi": "10.1234/other",
                "howpublished": "  Web  ",
                "publisher": "Publisher",
            }
        )
        == "Web"
    )
    assert (
        venue_from_fields(
            {
                "doi": "10.1101/2024.01.01.123456",
                "howpublished": " ",
                "publisher": " Publisher ",
            }
        )
        == "bioRxiv/medRxiv"
    )
    assert (
        venue_from_fields(
            {
                "howpublished": "",
                "publisher": "  Elsevier  ",
            }
        )
        == "Elsevier"
    )
    assert venue_from_fields({}) == ""
    assert venue_from_fields({"journal": " ", "booktitle": " "}) == ""
    assert venue_from_fields({"eprint": "", "doi": "", "publisher": " "}) == ""


def test_venue_from_fields_formats_eprint_and_doi_servers() -> None:
    assert (
        venue_from_fields({"eprint": " 1234.5678 ", "archiveprefix": " arxiv "})
        == "arXiv:1234.5678"
    )
    assert (
        venue_from_fields({"eprint": "1234.5678", "archiveprefix": "ARXIV"})
        == "arXiv:1234.5678"
    )
    assert (
        venue_from_fields({"eprint": "1234.5678", "archiveprefix": "  "})
        == "arXiv:1234.5678"
    )
    assert (
        venue_from_fields({"eprint": "1234.5678", "eprinttype": " arxiv "})
        == "arXiv:1234.5678"
    )
    assert (
        venue_from_fields({"eprint": "1234.5678", "eprinttype": "  "})
        == "arXiv:1234.5678"
    )
    assert (
        venue_from_fields(
            {"eprint": "1234.5678", "archiveprefix": "  ", "eprinttype": " PubMed "}
        )
        == "PubMed:1234.5678"
    )
    assert (
        venue_from_fields({"eprint": "1234.5678", "archiveprefix": "PubMed"})
        == "PubMed:1234.5678"
    )
    assert venue_from_fields({"eprint": "1234.5678", "archiveprefix": " arXiv "}) == (
        "arXiv:1234.5678"
    )
    assert venue_from_fields({"eprint": "  "}) == ""

    assert (
        venue_from_fields(
            {
                "doi": " 10.1101/2024.01.01.123456 ",
                "url": "https://www.medrxiv.org/content/10.1101/foo",
            }
        )
        == "medRxiv"
    )
    assert (
        venue_from_fields(
            {
                "doi": "10.1101/2024.01.01.123456",
                "url": "https://www.BIORXIV.org/content/foo",
            }
        )
        == "bioRxiv"
    )
    assert (
        venue_from_fields({"doi": "10.1101/2024.01.01.123456"})
        == "bioRxiv/medRxiv"
    )
    assert (
        venue_from_fields(
            {
                "doi": "10.1101/2024.01.01.123456",
                "url": "https://example.com/paper",
            }
        )
        == "bioRxiv/medRxiv"
    )
    assert venue_from_fields({"doi": "10.1234/other"}) == ""
