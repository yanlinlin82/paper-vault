from __future__ import annotations

from pathlib import Path
from unittest.mock import patch

from typer.testing import CliRunner

from paper_vault.cli import app

runner = CliRunner()


def test_cli_add_list_show_search(tmp_path: Path, monkeypatch) -> None:
    data_dir = tmp_path / "vault-data"
    monkeypatch.setenv("PAPER_VAULT_DATA_DIR", str(data_dir))

    add_result = runner.invoke(
        app,
        [
            "add",
            "smith2024",
            "--title",
            "Transformers for Scientific Discovery",
            "--author",
            "Smith, John",
            "--year",
            "2024",
            "--field",
            "journal=Nature Machine Intelligence",
        ],
    )
    assert add_result.exit_code == 0
    assert "Saved paper: smith2024" in add_result.output

    list_result = runner.invoke(app, ["list"])
    assert list_result.exit_code == 0
    assert "smith2024" in list_result.output

    show_result = runner.invoke(app, ["show", "smith2024"])
    assert show_result.exit_code == 0
    assert "Key: smith2024" in show_result.output
    assert "journal: Nature Machine Intelligence" in show_result.output

    search_result = runner.invoke(app, ["search", "transformers"])
    assert search_result.exit_code == 0
    assert "smith2024" in search_result.output


def test_cli_add_via_doi(tmp_path: Path, monkeypatch) -> None:
    data_dir = tmp_path / "vault-data"
    monkeypatch.setenv("PAPER_VAULT_DATA_DIR", str(data_dir))

    mock_message = {
        "title": ["A Great Paper from DOI"],
        "author": [{"given": "Jane", "family": "Doe"}],
        "issued": {"date-parts": [[2025]]},
        "container-title": ["A Journal"],
        "DOI": "10.1000/great-paper",
        "URL": "https://doi.org/10.1000/great-paper",
        "type": "journal-article",
        "link": [],
    }

    with patch("paper_vault.lookup._fetch_json") as mock_fetch:
        mock_fetch.return_value = {"message": mock_message}

        result = runner.invoke(app, ["add", "10.1000/great-paper"])

    assert result.exit_code == 0
    assert "Fetching metadata for DOI: 10.1000/great-paper" in result.output
    assert "Auto-generated key: doe2025" in result.output
    assert "Saved paper: doe2025" in result.output

    # Verify the paper was saved
    show_result = runner.invoke(app, ["show", "doe2025"])
    assert show_result.exit_code == 0
    assert "A Great Paper from DOI" in show_result.output
    assert "Doe, Jane" in show_result.output
    assert "doi: 10.1000/great-paper" in show_result.output


def test_cli_add_via_doi_with_explicit_key(tmp_path: Path, monkeypatch) -> None:
    """When --doi is given with an explicit KEY, the key is preserved."""
    data_dir = tmp_path / "vault-data"
    monkeypatch.setenv("PAPER_VAULT_DATA_DIR", str(data_dir))

    mock_message = {
        "title": ["Another Paper"],
        "author": [{"given": "John", "family": "Smith"}],
        "issued": {"date-parts": [[2024]]},
        "DOI": "10.1000/another",
        "type": "journal-article",
        "link": [],
    }

    with patch("paper_vault.lookup._fetch_json") as mock_fetch:
        mock_fetch.return_value = {"message": mock_message}

        result = runner.invoke(
            app,
            ["add", "my-custom-key", "--doi", "10.1000/another"],
        )

    assert result.exit_code == 0
    assert "Saved paper: my-custom-key" in result.output


def test_import_and_export(tmp_path: Path, monkeypatch) -> None:
    data_dir = tmp_path / "vault-data"
    monkeypatch.setenv("PAPER_VAULT_DATA_DIR", str(data_dir))

    bib_file = tmp_path / "refs.bib"
    bib_file.write_text(
        """
@article{lee2023,
  title = {Large Language Models in Science},
  author = {Lee, Alice},
  year = {2023}
}
""".strip()
        + "\n",
        encoding="utf-8",
    )

    import_result = runner.invoke(app, ["import-bib", str(bib_file)])
    assert import_result.exit_code == 0
    assert "Imported: 1" in import_result.output

    export_file = tmp_path / "export.bib"
    export_result = runner.invoke(
        app,
        ["export-bib", str(export_file), "--author", "Lee"],
    )
    assert export_result.exit_code == 0
    assert "Exported entries: 1" in export_result.output
    assert export_file.exists()

    exported = export_file.read_text(encoding="utf-8")
    assert "@article{lee2023," in exported
