from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tarfile
from datetime import datetime
from pathlib import Path
from typing import Annotated

import typer

from paper_vault import __version__

from .bibtex import BibEntry, build_entry_text, parse_entries
from .config import get_settings
from .downloader import download_paper_pdf
from .lookup import detect_id_type, lookup_id
from .repository import PaperRepository, _parse_urldate

COMPOSE_FILE = Path(__file__).resolve().parent.parent.parent / "docker-compose.yml"


def _copy_zotero_files(
    repo: PaperRepository,
    key: str,
    raw_file_field: str,
    zotero_dir: Path,
    errors: list[str],
) -> None:
    """Parse a Zotero `file` field and copy files to the paper.

    Zotero's file field format:
        name:relative_path:type;name:relative_path:type;...
    """
    parts = raw_file_field.split(";")
    for part in parts:
        part = part.strip()
        if not part:
            continue
        # Zotero format: display_name:relative_path:mime_type
        try:
            _, rel_path, _ = part.rsplit(":", 2)
        except ValueError:
            errors.append(f"[{key}] Malformed file field entry: {part}")
            continue
        source = (zotero_dir / rel_path).resolve()

        if not source.exists() or not source.is_file():
            errors.append(f"[{key}] File not found: {source}")
            continue

        try:
            repo.attach_file(key=key, source_path=source)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"[{key}] Failed to attach {source.name}: {exc}")


def _auto_backup(data_root: Path) -> None:
    """Create a timestamped backup before a destructive operation."""
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_dir = data_root / "backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    out_path = backup_dir / f"pre-import-{ts}.tar.gz"

    typer.echo(f"Auto-backup: {out_path}")
    with tarfile.open(out_path, "w:gz") as tar:
        for entry in sorted(data_root.iterdir()):
            if entry.name == "backups":
                continue
            tar.add(str(entry), arcname=entry.name)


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
        list[str] | None,
        typer.Option("--field", help="Extra field in name=value format, can repeat"),
    ] = None,
    overwrite: Annotated[bool, typer.Option(help="Overwrite existing key")] = True,
    doi: Annotated[str | None, typer.Option(help="DOI to fetch metadata from")] = None,
    pmId: Annotated[
        str | None,
        typer.Option("--pmid", help="PMID (PubMed ID) to fetch metadata from"),
    ] = None,
    no_download: Annotated[
        bool, typer.Option("--no-download", help="Skip PDF download attempt")
    ] = False,
) -> None:
    """Add or update one paper record.

    Provide manual fields (--title, --author, etc.) or use --doi / --pmid
    to fetch metadata automatically.  When --doi is given, the KEY argument
    is still used as the bib key; if omitted the key is auto-generated from
    the DOI metadata.

    If KEY itself looks like a DOI (starts with "10."), arXiv ID, PMID
    (6+ digits), or PMCID (PMC...), it is treated as if passed via
    --doi / --pmid etc. and looked up automatically.
    """
    repo = get_repo()

    # --- resolve identifier ------------------------------------------------
    lookup_source: str | None = None  # set to the raw ID to look up
    auto_key = False
    id_label = ""  # human-readable label for the ID type

    if doi:
        lookup_source = doi
        id_label = "DOI"
    elif pmId:
        lookup_source = pmId
        id_label = "PMID"
    else:
        # Auto-detect ID type from the key
        id_result = detect_id_type(key.strip())
        if id_result:
            id_type, clean_id = id_result
            lookup_source = clean_id
            if id_type == "doi":
                id_label = "DOI"
                auto_key = True  # auto-generate bib key from DOI metadata
            elif id_type == "arxiv":
                id_label = "arXiv"
            elif id_type == "pmid":
                id_label = "PMID"
            elif id_type == "pmcid":
                id_label = "PMCID"

    if lookup_source:
        typer.echo(f"Fetching metadata for {id_label}: {lookup_source}")
        try:
            entry = lookup_id(lookup_source)
        except Exception as exc:
            typer.echo(f"Failed to fetch {id_label} metadata: {exc}")
            raise typer.Exit(code=1) from exc

        if auto_key:
            key = entry.key
            typer.echo(f"Auto-generated key: {key}")
        else:
            # Use the user-provided key, but keep the fetched fields
            entry.key = key.strip()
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

        if field:
            for item in field:
                if "=" not in item:
                    raise typer.BadParameter(f"Invalid --field format: {item}")
                name, value = item.split("=", 1)
                entry.fields[name.strip().lower()] = value.strip()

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

        if field:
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
        entry.raw = build_entry_text(entry.entry_type, entry.key, entry.fields)

    # --- save -------------------------------------------------------------
    ok = repo.save_entry(entry, overwrite=overwrite)

    if ok:
        typer.echo(f"Saved paper: {entry.key}")

        # --- PDF download -------------------------------------------------
        if lookup_source and not no_download:
            files_dir = repo.files_dir(entry.key)
            typer.echo("Attempting to download PDF...")
            result = download_paper_pdf(entry, files_dir)
            if result.get("status") == "ok":
                for f in result.get("files", []):
                    typer.echo(f"Downloaded PDF: {f['name']}")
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

    # Meta info (timestamps)
    if rec.added_at:
        typer.echo(f"added_at: {rec.added_at}")
    if rec.last_read_at:
        typer.echo(f"last_read_at: {rec.last_read_at}")

    # Labels
    if rec.labels:
        typer.echo(f"labels: {', '.join(rec.labels)}")
    if rec.star:
        typer.echo(f"star: {rec.star}")

    # All BibTeX fields
    typer.echo("---")
    for name in sorted(rec.fields):
        typer.echo(f"{name}: {rec.fields[name]}")

    meta_path = repo.bib_file_path(key)
    files_dir = repo.files_dir(key)
    typer.echo(f"meta: {meta_path}")
    typer.echo(f"files: {files_dir}")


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


@app.command("import-zotero")
def import_zotero(
    zotero_dir: Path,
    overwrite: Annotated[bool, typer.Option(help="Overwrite existing paper keys")] = False,
    skip_pdf: Annotated[bool, typer.Option(help="Skip copying PDF files")] = False,
    backup: Annotated[
        bool, typer.Option(help="Auto-backup data directory before importing")
    ] = True,
) -> None:
    """Import papers from a Zotero-exported BibLaTeX directory.

    Scans the directory for a .bib file (exported from Zotero),
    imports each entry, copies the referenced PDF files,
    and tags every imported paper with "Imported-Zotero-YYYYmmdd".
    """
    if not zotero_dir.is_dir():
        typer.echo(f"Directory not found: {zotero_dir}", err=True)
        raise typer.Exit(code=1)

    # Find the .bib file in the directory
    bib_files = sorted(zotero_dir.glob("*.bib"))
    if not bib_files:
        typer.echo(f"No .bib file found in {zotero_dir}", err=True)
        raise typer.Exit(code=1)

    bib_path = bib_files[0]
    typer.echo(f"Found bib file: {bib_path}")

    repo = get_repo()

    # Auto-backup before import
    if backup:
        _auto_backup(repo.root)

    # Build the import-date tag
    today_tag = datetime.now().strftime("Imported-Zotero-%Y%m%d")

    # Ensure the label exists
    repo.create_label(today_tag)

    content = bib_path.read_text(encoding="utf-8")

    entries = parse_entries(content)
    if not entries:
        typer.echo("No BibTeX entries found in the file.", err=True)
        raise typer.Exit(code=1)

    imported = 0
    skipped = 0
    file_errors: list[str] = []

    for entry in entries:
        # --- Extract annotation field into notes (before save) ---
        annotation = (entry.fields.pop("annotation", "") or "").strip()
        if annotation:
            entry.raw = build_entry_text(entry.entry_type, entry.key, entry.fields)

        ok = repo.save_entry(entry, overwrite=overwrite)
        if not ok:
            skipped += 1
            continue

        imported += 1

        # --- Save annotation as notes.md ---
        if annotation:
            notes_path = repo.notes_file(entry.key)
            notes_path.parent.mkdir(parents=True, exist_ok=True)
            notes_path.write_text(annotation, encoding="utf-8")

        # --- Preserve original date from Zotero ---
        urldate = entry.fields.get("urldate", "")
        if urldate:
            try:
                repo.update_meta(entry.key, {"added_at": _parse_urldate(urldate)})
            except Exception:
                pass

        # --- Tag with Imported-Zotero-YYYYmmdd ---
        repo.add_paper_label(entry.key, today_tag)

        # --- Copy files ---
        if not skip_pdf:
            raw_file = entry.fields.get("file", "")
            if raw_file:
                _copy_zotero_files(repo, entry.key, raw_file, zotero_dir, file_errors)

    typer.echo(f"Imported: {imported}")
    typer.echo(f"Skipped: {skipped}")
    typer.echo(f"Label: {today_tag}")
    if file_errors:
        typer.echo("File copy issues:")
        for err in file_errors:
            typer.echo(f"  - {err}")


@app.command("export-bib")
def export_bib(
    output_file: Path,
    query: Annotated[str | None, typer.Option(help="Full-text query")] = None,
    year: Annotated[str | None, typer.Option(help="Filter by year")] = None,
    author: Annotated[str | None, typer.Option(help="Filter by author")] = None,
    title: Annotated[str | None, typer.Option(help="Filter by title")] = None,
    label: Annotated[str | None, typer.Option(help="Filter by label")] = None,
    key: Annotated[list[str] | None, typer.Option("--key", help="Explicit key, repeatable")] = None,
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
def label_add(key: str, label: str) -> None:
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


# ── Backup ──────────────────────────────────────────────────────────


@app.command()
def backup(
    output: Annotated[
        Path | None,
        typer.Option("--output", "-o", help="Output .tar.gz file path"),
    ] = None,
    no_files: Annotated[
        bool,
        typer.Option(
            "--no-files",
            help="Exclude files (PDFs, etc.) for a smaller backup",
        ),
    ] = False,
) -> None:
    """Backup the paper data directory into a compressed archive.

    Creates a timestamped .tar.gz snapshot of all papers, labels,
    and trash.  By default files (PDFs) are included;
    use --no-files to exclude them for a much smaller backup.
    """
    repo = get_repo()
    data_root = repo.root.resolve()

    if not data_root.exists():
        typer.echo(f"Data directory not found: {data_root}", err=True)
        raise typer.Exit(code=1)

    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    default_name = f"paper-vault-{ts}.tar.gz"

    out_path = output.resolve() if output else (data_root / "backups" / default_name)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    typer.echo(f"Backing up {data_root} ...")

    def _filter(ti: tarfile.TarInfo) -> tarfile.TarInfo | None:
        # Skip the backups dir itself to avoid recursive nesting
        if ti.name.startswith("backups/") or ti.name == "backups":
            return None
        if no_files and "/files/" in ti.name:
            return None
        return ti

    try:
        with tarfile.open(out_path, "w:gz") as tar:
            # Add everything inside data_root, but not data_root itself
            for entry in sorted(data_root.iterdir()):
                if entry.name == "backups":
                    continue
                arcname = entry.name
                tar.add(str(entry), arcname=arcname, filter=_filter)
    except Exception as exc:
        typer.echo(f"Backup failed: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    size = out_path.stat().st_size
    typer.echo(f"Backup saved: {out_path}")
    typer.echo(f"Size: {_human_size(size)}")


@app.command()
def restore(
    backup_file: Path,
    force: Annotated[
        bool,
        typer.Option("--force", "-f", help="Skip confirmation prompt"),
    ] = False,
) -> None:
    """Restore the paper data directory from a backup archive.

    WARNING: This completely replaces the current data with the
    contents of the backup.  Consider making a new backup first.
    """
    if not backup_file.exists() or not backup_file.is_file():
        typer.echo(f"Backup file not found: {backup_file}", err=True)
        raise typer.Exit(code=1)

    if not backup_file.name.endswith(".tar.gz"):
        typer.echo("Expected a .tar.gz file", err=True)
        raise typer.Exit(code=1)

    repo = get_repo()
    data_root = repo.root.resolve()

    # Determine what's in the archive
    members: list[tarfile.TarInfo] = []
    try:
        with tarfile.open(backup_file, "r:gz") as tar:
            members = tar.getmembers()
    except Exception as exc:
        typer.echo(f"Cannot read backup file: {exc}", err=True)
        raise typer.Exit(code=1) from exc

    # Show summary
    paper_count = len({m.name.split("/")[1] for m in members if m.name.startswith("papers/")})
    has_trash = any(m.name.startswith("trash/") for m in members)
    has_labels = any(m.name == "labels.json" for m in members)

    typer.echo(f"Backup: {backup_file.name}")
    typer.echo(f"  Papers: {paper_count}")
    typer.echo(f"  Trash:  {'yes' if has_trash else 'no'}")
    typer.echo(f"  Labels: {'yes' if has_labels else 'no'}")
    typer.echo()
    typer.echo(f"Target: {data_root}")

    if not force:
        typer.echo()
        typer.echo("WARNING: This will REPLACE all current data with the backup contents.")
        confirm = typer.prompt(
            'Type "yes" to continue',
            default="",
            show_default=False,
        )
        if confirm.strip().lower() != "yes":
            typer.echo("Restore cancelled.")
            raise typer.Exit(code=0)

    # Backup current data before restoring (safety net)
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    pre_restore_backup = data_root / "backups" / f"pre-restore-{ts}.tar.gz"
    pre_restore_backup.parent.mkdir(parents=True, exist_ok=True)
    try:
        with tarfile.open(pre_restore_backup, "w:gz") as tar:
            for entry in sorted(data_root.iterdir()):
                if entry.name == "backups":
                    continue
                tar.add(str(entry), arcname=entry.name)
    except Exception as exc:
        typer.echo(f"Failed to create pre-restore backup: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    typer.echo(f"Pre-restore snapshot: {pre_restore_backup}")

    # Clear current data (except backups dir)
    for entry in sorted(data_root.iterdir()):
        if entry.name == "backups":
            continue
        if entry.is_dir():
            shutil.rmtree(entry)
        else:
            entry.unlink()

    # Extract backup
    try:
        with tarfile.open(backup_file, "r:gz") as tar:
            tar.extractall(path=data_root)
    except Exception as exc:
        typer.echo(f"Restore failed: {exc}", err=True)
        typer.echo("Data may be incomplete. Use the pre-restore snapshot to recover.")
        raise typer.Exit(code=1) from exc

    typer.echo("Restore complete.")
    typer.echo(f"Restored {paper_count} papers from {backup_file.name}")


def _human_size(size: int) -> str:
    for unit in ["B", "KB", "MB", "GB"]:
        if size < 1024:
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} TB"


# ── Reindex ────────────────────────────────────────────────────


@app.command()
def reindex(
    ctx: typer.Context,
    progress: bool = typer.Option(False, "--progress", "-p", help="Show progress bar"),
):
    """Rebuild the SQLite search index from file system."""
    repo = get_repo()
    db = repo.db_index

    total = len(repo.list_keys())
    if total == 0:
        typer.echo("No papers found. Nothing to index.")
        return

    typer.echo(f"Rebuilding index for {total} papers...")

    def progress_cb(current: int, total: int, phase: str) -> None:
        if progress:
            pct = current / total * 100
            bar = "=" * int(pct / 2) + ">" if pct < 100 else "=" * 50
            typer.echo(f"\r  [{bar:<50}] {pct:5.1f}% ({current}/{total})", nl=False)

    if not progress:
        progress_cb = lambda current, total, phase: None  # noqa: E731

    db.rebuild(repo, progress_callback=progress_cb)
    typer.echo()
    typer.echo("Index rebuilt successfully.")


# ── Entry point ────────────────────────────────────────────────


def main() -> None:
    if "--version" in sys.argv:
        typer.echo(f"paper-vault {__version__}")
        return
    app(prog_name="paper-vault")
