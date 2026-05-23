from __future__ import annotations

import os
import subprocess
from pathlib import Path
from typing import Annotated

import typer

from .bibtex import BibEntry
from .config import get_settings
from .doi import get_bib_entry_from_doi, is_doi, try_download_pdf
from .repository import PaperRepository

COMPOSE_FILE = Path(__file__).resolve().parent.parent.parent / "docker-compose.yml"

app = typer.Typer(
    help="Paper Vault CLI",
    context_settings={"help_option_names": ["-h", "--help"]},
)


def get_repo() -> PaperRepository:
    settings = get_settings()
    repo = PaperRepository(settings.data_dir)
    repo.init_layout()
    return repo


@app.callback(invoke_without_command=True)
def root(ctx: typer.Context) -> None:
    if ctx.invoked_subcommand is None:
        typer.echo(ctx.get_help())
        raise typer.Exit(code=0)


@app.command()
def init() -> None:
    """Initialize project data layout."""
    repo = get_repo()
    repo.init_layout()
    typer.echo(f"Paper data directory ready: {repo.papers_dir}")


@app.command()
def add(
    key: str,
    title: Annotated[str, typer.Option(help="Paper title")] = "",
    author: Annotated[str, typer.Option(help="BibTeX author field")] = "",
    year: Annotated[str, typer.Option(help="Year")] = "",
    entry_type: Annotated[str, typer.Option("--type", help="BibTeX entry type")] = "article",
    field: Annotated[
        list[str],
        typer.Option("--field", help="Extra field in name=value format, can repeat"),
    ] = [],
    overwrite: Annotated[bool, typer.Option(help="Overwrite existing key")] = True,
    doi: Annotated[str | None, typer.Option(help="DOI to fetch metadata from")] = None,
    no_download: Annotated[
        bool, typer.Option("--no-download", help="Skip PDF download attempt")
    ] = False,
) -> None:
    """Add or update one paper record.

    Provide manual fields (--title, --author, etc.) or use --doi to fetch
    metadata automatically from CrossRef.  When --doi is given, the KEY
    argument is still used as the bib key; if omitted the key is
    auto-generated from the DOI metadata.

    If KEY itself looks like a DOI (starts with "10."), it is treated as
    if passed via --doi.
    """
    repo = get_repo()

    # --- resolve DOI ------------------------------------------------------
    doi_value = doi or (key.strip() if is_doi(key) else None)
    auto_key = False

    if doi_value and not doi:
        # KEY looks like a DOI -- auto-generate the bib key from metadata
        doi_value = key.strip()
        auto_key = True

    if doi_value:
        typer.echo(f"Fetching metadata for DOI: {doi_value}")
        try:
            entry = get_bib_entry_from_doi(doi_value)
        except Exception as exc:
            typer.echo(f"Failed to fetch DOI metadata: {exc}")
            raise typer.Exit(code=1) from exc

        if auto_key:
            key = entry.key
            typer.echo(f"Auto-generated key: {key}")
        else:
            # Use the user-provided key, but keep the fetched fields
            entry.key = key.strip()
            from .bibtex import build_entry_text

            entry.raw = build_entry_text(entry.entry_type, entry.key, entry.fields)

        # Override with any explicit CLI options
        if title:
            entry.fields["title"] = title
        if author:
            entry.fields["author"] = author
        if year:
            entry.fields["year"] = year
        if entry_type:
            entry.entry_type = entry_type.lower()

        for item in field:
            if "=" not in item:
                raise typer.BadParameter(f"Invalid --field format: {item}")
            name, value = item.split("=", 1)
            entry.fields[name.strip().lower()] = value.strip()

        from .bibtex import build_entry_text

        entry.raw = build_entry_text(entry.entry_type, entry.key, entry.fields)
    else:
        # --- manual fields -------------------------------------------------
        fields: dict[str, str] = {}

        if title:
            fields["title"] = title
        if author:
            fields["author"] = author
        if year:
            fields["year"] = year

        for item in field:
            if "=" not in item:
                raise typer.BadParameter(f"Invalid --field format: {item}")
            name, value = item.split("=", 1)
            name = name.strip().lower()
            value = value.strip()
            if not name:
                raise typer.BadParameter(f"Invalid field name in: {item}")
            fields[name] = value

        if not fields:
            raise typer.BadParameter("At least one field is required.")

        entry = BibEntry(entry_type=entry_type.lower(), key=key.strip(), fields=fields, raw="")
        from .bibtex import build_entry_text

        entry.raw = build_entry_text(entry.entry_type, entry.key, entry.fields)

    # --- save -------------------------------------------------------------
    ok = repo.save_entry(entry, overwrite=overwrite)

    if ok:
        typer.echo(f"Saved paper: {entry.key}")

        # --- PDF download -------------------------------------------------
        if doi_value and not no_download:
            attach_dir = repo.attachments_dir(entry.key)
            typer.echo("Attempting to download PDF...")
            pdf_path = try_download_pdf(doi_value, attach_dir)
            if pdf_path:
                typer.echo(f"Downloaded PDF: {pdf_path}")
            else:
                typer.echo("Could not download PDF (no open-access version found).")
    else:
        typer.echo(f"Skipped existing paper: {entry.key}")


@app.command("list")
def list_papers() -> None:
    """List all paper keys with brief metadata."""
    repo = get_repo()
    records = repo.iter_records()
    if not records:
        typer.echo("No papers found.")
        return

    for rec in records:
        title = rec.fields.get("title", "")
        author = rec.fields.get("author", "")
        year = rec.fields.get("year", "")
        labels = " ".join(f"[{L}]" for L in rec.labels) if rec.labels else ""
        typer.echo(f"- {rec.key}: {title} | {author} | {year}  {labels}")


@app.command()
def show(key: str) -> None:
    """Show one paper detail and file locations."""
    repo = get_repo()
    rec = repo.load(key)
    if rec is None:
        raise typer.Exit(code=1)

    typer.echo(f"Key: {rec.key}")
    typer.echo(f"Type: {rec.entry_type}")
    for name in sorted(rec.fields):
        typer.echo(f"{name}: {rec.fields[name]}")

    meta_file = repo.meta_file(key)
    attach_dir = repo.attachments_dir(key)
    typer.echo(f"meta: {meta_file}")
    typer.echo(f"attachments: {attach_dir}")


@app.command()
def search(
    query: Annotated[str | None, typer.Argument(help="Full-text query")] = None,
    year: Annotated[str | None, typer.Option(help="Filter by year")] = None,
    author: Annotated[str | None, typer.Option(help="Filter by author")] = None,
    title: Annotated[str | None, typer.Option(help="Filter by title")] = None,
    label: Annotated[str | None, typer.Option(help="Filter by label")] = None,
) -> None:
    """Search papers on file-level metadata."""
    repo = get_repo()
    records = repo.search(query=query, year=year, author=author, title=title, label=label)
    if not records:
        typer.echo("No papers matched.")
        return

    for rec in records:
        labels = " ".join(f"[{L}]" for L in rec.labels) if rec.labels else ""
        typer.echo(f"- {rec.key}: {rec.fields.get('title', '')}  {labels}")


@app.command()
def attach(
    key: str,
    file_path: Path,
    name: Annotated[str | None, typer.Option(help="Optional target filename")] = None,
) -> None:
    """Attach a file (pdf or any format) to an existing paper."""
    repo = get_repo()
    target = repo.attach_file(key=key, source_path=file_path, output_name=name)
    typer.echo(f"Attached: {target}")


@app.command("import-bib")
def import_bib(
    bib_file: Path,
    overwrite: Annotated[bool, typer.Option(help="Overwrite existing keys")] = False,
) -> None:
    """Import entries from a BibTeX file."""
    repo = get_repo()
    result = repo.import_bib_file(bib_file=bib_file, overwrite=overwrite)

    typer.echo(f"Imported: {result.imported}")
    typer.echo(f"Skipped: {result.skipped}")
    if result.errors:
        typer.echo("Errors:")
        for err in result.errors:
            typer.echo(f"- {err}")


@app.command("export-bib")
def export_bib(
    output_file: Path,
    query: Annotated[str | None, typer.Option(help="Full-text query")] = None,
    year: Annotated[str | None, typer.Option(help="Filter by year")] = None,
    author: Annotated[str | None, typer.Option(help="Filter by author")] = None,
    title: Annotated[str | None, typer.Option(help="Filter by title")] = None,
    label: Annotated[str | None, typer.Option(help="Filter by label")] = None,
    key: Annotated[list[str], typer.Option("--key", help="Explicit key, repeatable")] = [],
) -> None:
    """Export selected papers into a single BibTeX file."""
    repo = get_repo()
    count = repo.export_bib_file(
        output_file=output_file,
        query=query,
        year=year,
        author=author,
        title=title,
        label=label,
        keys=key or None,
    )
    typer.echo(f"Exported entries: {count}")
    typer.echo(f"Output: {output_file}")


# ── Labels subcommand group ────────────────────────────────────────


labels_app = typer.Typer(help="Manage labels.")
app.add_typer(labels_app, name="labels")


@labels_app.command("list")
def list_labels() -> None:
    """List all labels with paper counts."""
    repo = get_repo()
    items = repo.list_labels()
    if not items:
        typer.echo("No labels.")
        return
    for li in items:
        typer.echo(f"- {li.name} ({li.count})")


@labels_app.command()
def create(name: str) -> None:
    """Create a new label."""
    repo = get_repo()
    ok = repo.create_label(name)
    if ok:
        typer.echo(f"Created label: {name}")
    else:
        typer.echo(f"Label already exists: {name}")
        raise typer.Exit(code=1)


@labels_app.command()
def rename(old: str, new: str) -> None:
    """Rename a label."""
    repo = get_repo()
    ok = repo.rename_label(old, new)
    if ok:
        typer.echo(f"Renamed label '{old}' to '{new}'")
    else:
        typer.echo(f"Cannot rename: '{old}' not found or '{new}' already exists")
        raise typer.Exit(code=1)


@labels_app.command()
def delete(name: str) -> None:
    """Delete a label (removes from all papers)."""
    repo = get_repo()
    ok = repo.delete_label(name)
    if ok:
        typer.echo(f"Deleted label: {name}")
    else:
        typer.echo(f"Label not found: {name}")
        raise typer.Exit(code=1)


@labels_app.command()
def add(key: str, label: str) -> None:
    """Add a label to a paper."""
    repo = get_repo()
    ok = repo.add_paper_label(key, label)
    if ok:
        typer.echo(f"Added label '{label}' to {key}")
    else:
        typer.echo(f"Cannot add: label '{label}' not found or already applied")
        raise typer.Exit(code=1)


@labels_app.command()
def remove(key: str, label: str) -> None:
    """Remove a label from a paper."""
    repo = get_repo()
    ok = repo.remove_paper_label(key, label)
    if ok:
        typer.echo(f"Removed label '{label}' from {key}")
    else:
        typer.echo(f"Label '{label}' not applied to {key}")
        raise typer.Exit(code=1)


@app.command(hidden=True)
def keys(prefix: Annotated[str | None, typer.Argument()] = None) -> None:
    """Print keys for shell completion."""
    repo = get_repo()
    for key in repo.list_keys():
        if prefix and not key.startswith(prefix):
            continue
        typer.echo(key)


@app.command()
def server(
    dev_port: Annotated[
        int | None,
        typer.Option("--dev-port", envvar="DEV_PORT", help="Host port for the web UI"),
    ] = None,
) -> None:
    """Start the web UI via Docker Compose.

    The web UI is served on a single port (default 8000).
    Use --dev-port or set the DEV_PORT environment variable to change it.
    """
    compose_file = COMPOSE_FILE
    if not compose_file.exists():
        typer.echo(f"docker-compose.yml not found at {compose_file}", err=True)
        raise typer.Exit(code=1)

    port = dev_port or 8000

    typer.echo("Starting Paper Vault server...")
    typer.echo(f"  Compose file: {compose_file}")
    typer.echo(f"  Data dir:     {get_settings().data_dir.resolve()}")
    typer.echo()
    typer.echo(f"  Web UI: http://localhost:{port}")
    typer.echo()
    typer.echo("Press Ctrl+C to stop.")
    typer.echo()

    env = os.environ.copy()
    env["DEV_PORT"] = str(port)
    # Auto-detect the host-side data directory so the
    # "Show PDF file" button can open the folder locally.
    data_dir = (Path.cwd() / "data").resolve()
    if data_dir.is_dir():
        env["PAPER_VAULT_LOCAL_DATA_DIR"] = str(data_dir)

    try:
        subprocess.run(
            ["docker", "compose", "-f", str(compose_file), "up", "--build"],
            check=True,
            env=env,
        )
    except subprocess.CalledProcessError as exc:
        typer.echo(f"Server exited with code {exc.returncode}", err=True)
        raise typer.Exit(code=exc.returncode) from exc
    except FileNotFoundError:
        typer.echo("docker command not found. Is Docker installed?", err=True)
        raise typer.Exit(code=1) from None


def main() -> None:
    app()
