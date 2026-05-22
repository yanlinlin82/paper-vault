from pathlib import Path

from paper_vault.bibtex import BibEntry, build_entry_text
from paper_vault.repository import PaperRepository


def _make_entry(key: str, title: str, author: str, year: str) -> BibEntry:
    fields = {"title": title, "author": author, "year": year}
    raw = build_entry_text("article", key, fields)
    return BibEntry(entry_type="article", key=key, fields=fields, raw=raw)


def test_save_load_and_search(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))
    repo.save_entry(_make_entry("lee2023", "LLM Science", "Lee", "2023"))

    assert repo.exists("smith2024")

    rec = repo.load("smith2024")
    assert rec is not None
    assert rec.fields["title"] == "Transformers"

    by_query = repo.search(query="science")
    assert [x.key for x in by_query] == ["lee2023"]

    by_author = repo.search(author="smith")
    assert [x.key for x in by_author] == ["smith2024"]

    by_year = repo.search(year="2023")
    assert [x.key for x in by_year] == ["lee2023"]


def test_attach_file(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()
    repo.save_entry(_make_entry("smith2024", "Transformers", "Smith", "2024"))

    src = tmp_path / "paper.pdf"
    src.write_bytes(b"pdf-bytes")

    target = repo.attach_file("smith2024", src)
    assert target.exists()
    assert target.read_bytes() == b"pdf-bytes"


def test_import_and_export(tmp_path: Path) -> None:
    repo = PaperRepository(tmp_path / "data")
    repo.init_layout()

    bib_file = tmp_path / "in.bib"
    bib_file.write_text(
        """
@article{smith2024,
  title = {Transformers for Scientific Discovery},
  author = {Smith, John},
  year = {2024}
}

@article{lee2023,
  title = {Large Language Models in Science},
  author = {Lee, Alice},
  year = {2023}
}
""".strip()
        + "\n",
        encoding="utf-8",
    )

    result = repo.import_bib_file(bib_file)
    assert result.imported == 2
    assert result.skipped == 0
    assert result.errors == []

    out = tmp_path / "out.bib"
    count = repo.export_bib_file(output_file=out, author="Lee")
    assert count == 1

    exported = out.read_text(encoding="utf-8")
    assert "@article{lee2023," in exported
    assert "Large Language Models in Science" in exported
    assert "@article{smith2024," not in exported
