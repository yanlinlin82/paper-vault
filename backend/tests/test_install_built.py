"""Tests for the ``install:built`` local install workflow."""

from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = REPO_ROOT / "scripts"

EXPECTED_DESKTOP_FIELDS = {
    "Name": "Paper Vault",
    "Comment": "File-based reference manager for researchers",
    "Terminal": "false",
    "Type": "Application",
    "Categories": "Office;Education;Utility;",
    "StartupWMClass": "paper-vault",
}


def _prepare_project(tmp_path: Path) -> tuple[Path, Path]:
    """Create a throwaway project tree containing a copy of the scripts."""
    project = tmp_path / "project"
    scripts = project / "scripts"
    scripts.mkdir(parents=True)

    install_built = SCRIPTS_DIR / "install-built.sh"
    assert install_built.is_file(), f"missing script: {install_built}"
    shutil.copy2(install_built, scripts / "install-built.sh")
    (scripts / "install-built.sh").chmod(0o755)

    install_icon = SCRIPTS_DIR / "install-icon.sh"
    if install_icon.is_file():
        shutil.copy2(install_icon, scripts / "install-icon.sh")

    desktop_template = REPO_ROOT / "assets" / "paper-vault.desktop"
    if desktop_template.is_file():
        (project / "assets").mkdir()
        shutil.copy2(desktop_template, project / "assets" / "paper-vault.desktop")

    home = tmp_path / "home"
    home.mkdir()
    return project, home


def _write_source(
    project: Path,
    version: str,
    *,
    executable: bool = True,
    binary: Path | None = None,
) -> Path:
    source = project / "out" / "Paper Vault-linux-x64"
    if source.exists():
        shutil.rmtree(source)
    resources = source / "resources" / "assets"
    resources.mkdir(parents=True)
    (source / "version.txt").write_text(version, encoding="utf-8")
    (resources / "icon.svg").write_text("<svg></svg>", encoding="utf-8")

    executable_path = source / "paper-vault"
    if binary is not None:
        shutil.copy2(binary, executable_path)
    else:
        executable_path.write_text(f"#!/bin/sh\necho {version}\n", encoding="utf-8")
    executable_path.chmod(0o755 if executable else 0o644)
    return source


def _run_install(
    project: Path,
    home: Path,
    *,
    path_prefix: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["HOME"] = str(home)
    if path_prefix is not None:
        env["PATH"] = f"{path_prefix}{os.pathsep}{env.get('PATH', '')}"
    return subprocess.run(
        ["bash", str(project / "scripts" / "install-built.sh")],
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def _parse_desktop(path: Path) -> dict[str, str]:
    entries: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or stripped.startswith("["):
            continue
        key, separator, value = stripped.partition("=")
        if not separator:
            continue
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] == '"':
            value = value[1:-1]
        entries[key.strip()] = value
    return entries


def _assert_desktop_entry(path: Path, home: Path) -> None:
    entries = _parse_desktop(path)
    install_dir = home / ".local" / "opt" / "paper-vault"
    assert entries.get("Exec") == str(install_dir / "paper-vault")
    assert entries.get("Icon") == str(install_dir / "resources" / "assets" / "icon.svg")
    for key, expected in EXPECTED_DESKTOP_FIELDS.items():
        assert entries.get(key) == expected


def _leftover_temp_dirs(home: Path) -> list[str]:
    opt_dir = home / ".local" / "opt"
    if not opt_dir.is_dir():
        return []
    return sorted(path.name for path in opt_dir.glob(".paper-vault.new.*"))


def _normalise_desktop_value(value: str, home: Path | None = None) -> str:
    if home is not None:
        value = value.replace(str(home), "${HOME}")
    return value.replace("$HOME", "${HOME}")


def test_fresh_install_creates_install_dir_and_desktop_entry(tmp_path: Path) -> None:
    project, home = _prepare_project(tmp_path)
    _write_source(project, "v1")

    result = _run_install(project, home)

    assert result.returncode == 0, result.stderr
    opt_dir = home / ".local" / "opt"
    install_dir = opt_dir / "paper-vault"
    executable = install_dir / "paper-vault"
    assert executable.is_file()
    assert os.access(executable, os.X_OK)
    assert (install_dir / "version.txt").read_text(encoding="utf-8") == "v1"
    assert (install_dir / "resources" / "assets" / "icon.svg").is_file()

    desktop = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    assert desktop.is_file()
    _assert_desktop_entry(desktop, home)
    assert not (opt_dir / "paper-vault.prev").exists()
    assert _leftover_temp_dirs(home) == []


def test_missing_or_non_executable_source_fails_cleanly(tmp_path: Path) -> None:
    project, home = _prepare_project(tmp_path)
    _write_source(project, "v1")
    first = _run_install(project, home)
    assert first.returncode == 0, first.stderr

    install_dir = home / ".local" / "opt" / "paper-vault"
    desktop = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    desktop_before = desktop.read_text(encoding="utf-8")

    source = project / "out" / "Paper Vault-linux-x64"
    shutil.rmtree(source)
    missing = _run_install(project, home)
    assert missing.returncode != 0
    assert (missing.stdout + missing.stderr).strip()
    assert (install_dir / "version.txt").read_text(encoding="utf-8") == "v1"
    assert desktop.read_text(encoding="utf-8") == desktop_before
    assert _leftover_temp_dirs(home) == []

    _write_source(project, "v2", executable=False)
    non_executable = _run_install(project, home)
    assert non_executable.returncode != 0
    assert (non_executable.stdout + non_executable.stderr).strip()
    assert (install_dir / "version.txt").read_text(encoding="utf-8") == "v1"
    assert desktop.read_text(encoding="utf-8") == desktop_before
    assert _leftover_temp_dirs(home) == []


def test_consecutive_installs_rotate_previous_without_temp_leftovers(tmp_path: Path) -> None:
    project, home = _prepare_project(tmp_path)
    opt_dir = home / ".local" / "opt"

    _write_source(project, "v1")
    first = _run_install(project, home)
    assert first.returncode == 0, first.stderr

    _write_source(project, "v2")
    second = _run_install(project, home)
    assert second.returncode == 0, second.stderr

    current = opt_dir / "paper-vault"
    previous = opt_dir / "paper-vault.prev"
    assert (current / "version.txt").read_text(encoding="utf-8") == "v2"
    assert (previous / "version.txt").read_text(encoding="utf-8") == "v1"
    assert os.access(current / "paper-vault", os.X_OK)
    assert os.access(previous / "paper-vault", os.X_OK)
    assert _leftover_temp_dirs(home) == []

    _write_source(project, "v3")
    third = _run_install(project, home)
    assert third.returncode == 0, third.stderr
    assert (current / "version.txt").read_text(encoding="utf-8") == "v3"
    assert (previous / "version.txt").read_text(encoding="utf-8") == "v2"
    assert _leftover_temp_dirs(home) == []

    desktop = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    _assert_desktop_entry(desktop, home)


def test_failed_swap_restores_previous_install_and_cleans_temp(tmp_path: Path) -> None:
    project, home = _prepare_project(tmp_path)
    _write_source(project, "v1")
    first = _run_install(project, home)
    assert first.returncode == 0, first.stderr

    _write_source(project, "v2")

    real_mv = shutil.which("mv")
    assert real_mv is not None
    target = home / ".local" / "opt" / "paper-vault"
    shim_dir = tmp_path / "bin"
    shim_dir.mkdir()
    flag = tmp_path / "mv-failed-once"
    shim = shim_dir / "mv"
    shim.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        f'if [ "$#" -ge 1 ] && [ "${{@: -1}}" = {shlex.quote(str(target))} ] '
        f"&& [ ! -e {shlex.quote(str(flag))} ]; then\n"
        f"  : > {shlex.quote(str(flag))}\n"
        "  exit 1\n"
        "fi\n"
        f"exec {shlex.quote(real_mv)} \"$@\"\n",
        encoding="utf-8",
    )
    shim.chmod(0o755)

    failed = _run_install(project, home, path_prefix=shim_dir)

    assert failed.returncode != 0
    assert flag.exists(), "the mv shim did not intercept the swap into paper-vault"
    assert (target / "version.txt").read_text(encoding="utf-8") == "v1"
    assert os.access(target / "paper-vault", os.X_OK)
    assert _leftover_temp_dirs(home) == []
    desktop = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    _assert_desktop_entry(desktop, home)


def test_refuses_install_when_installed_app_is_running(tmp_path: Path) -> None:
    project, home = _prepare_project(tmp_path)
    sleep_binary = shutil.which("sleep")
    assert sleep_binary is not None
    _write_source(project, "v1", binary=Path(sleep_binary))
    first = _run_install(project, home)
    assert first.returncode == 0, first.stderr

    install_dir = home / ".local" / "opt" / "paper-vault"
    installed_executable = install_dir / "paper-vault"
    desktop = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    desktop_before = desktop.read_text(encoding="utf-8")

    running = subprocess.Popen(
        [str(installed_executable), "30"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        assert running.poll() is None
        _write_source(project, "v2")
        result = _run_install(project, home)

        assert result.returncode != 0
        assert (result.stdout + result.stderr).strip()
        assert (install_dir / "version.txt").read_text(encoding="utf-8") == "v1"
        assert desktop.read_text(encoding="utf-8") == desktop_before
        assert _leftover_temp_dirs(home) == []
    finally:
        running.terminate()
        try:
            running.wait(timeout=5)
        except subprocess.TimeoutExpired:
            running.kill()
            running.wait(timeout=5)


def test_refuses_install_when_exe_link_is_unreadable(tmp_path: Path) -> None:
    """Restricted ptrace hides /proc/<pid>/exe (GitHub's Ubuntu 26.04 runners)."""
    project, home = _prepare_project(tmp_path)
    sleep_binary = shutil.which("sleep")
    real_readlink = shutil.which("readlink")
    assert sleep_binary is not None
    assert real_readlink is not None
    _write_source(project, "v1", binary=Path(sleep_binary))
    first = _run_install(project, home)
    assert first.returncode == 0, first.stderr

    install_dir = home / ".local" / "opt" / "paper-vault"
    installed_executable = install_dir / "paper-vault"
    shim_dir = tmp_path / "bin"
    shim_dir.mkdir()
    shim = shim_dir / "readlink"
    shim.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "case \"${@: -1}\" in\n"
        "  /proc/*) exit 1 ;;\n"
        "esac\n"
        f"exec {shlex.quote(real_readlink)} \"$@\"\n",
        encoding="utf-8",
    )
    shim.chmod(0o755)

    running = subprocess.Popen(
        [str(installed_executable), "30"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        assert running.poll() is None
        _write_source(project, "v2")
        result = _run_install(project, home, path_prefix=shim_dir)

        assert result.returncode != 0
        assert (install_dir / "version.txt").read_text(encoding="utf-8") == "v1"
        assert _leftover_temp_dirs(home) == []
    finally:
        running.terminate()
        try:
            running.wait(timeout=5)
        except subprocess.TimeoutExpired:
            running.kill()
            running.wait(timeout=5)


def test_package_json_and_install_icon_desktop_targets_agree(tmp_path: Path) -> None:
    package = json.loads((REPO_ROOT / "package.json").read_text(encoding="utf-8"))
    assert package["scripts"].get("install:built") == "bash scripts/install-built.sh"

    install_built = SCRIPTS_DIR / "install-built.sh"
    assert install_built.is_file()
    assert os.access(install_built, os.X_OK)

    home = tmp_path / "home"
    home.mkdir()
    env = os.environ.copy()
    env["HOME"] = str(home)
    result = subprocess.run(
        ["bash", str(SCRIPTS_DIR / "install-icon.sh")],
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr

    generated = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    assert generated.is_file()
    _assert_desktop_entry(generated, home)

    template = REPO_ROOT / "assets" / "paper-vault.desktop"
    assert template.is_file()
    template_text = template.read_text(encoding="utf-8")
    assert "electron-wrapper.sh" not in template_text
    assert "assets/icon.svg" not in template_text.replace("resources/assets/icon.svg", "")

    generated_entries = _parse_desktop(generated)
    template_entries = _parse_desktop(template)
    expected_exec = "${HOME}/.local/opt/paper-vault/paper-vault"
    expected_icon = "${HOME}/.local/opt/paper-vault/resources/assets/icon.svg"
    assert _normalise_desktop_value(generated_entries["Exec"], home) == expected_exec
    assert _normalise_desktop_value(generated_entries["Icon"], home) == expected_icon
    assert _normalise_desktop_value(template_entries["Exec"]) == expected_exec
    assert _normalise_desktop_value(template_entries["Icon"]) == expected_icon
    for key in EXPECTED_DESKTOP_FIELDS:
        assert template_entries.get(key) == EXPECTED_DESKTOP_FIELDS[key]


def _raw_desktop_entries(path: Path) -> dict[str, str]:
    entries: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        key, separator, value = line.strip().partition("=")
        if separator and key in {"Exec", "Icon"}:
            entries[key] = value
    return entries


def test_desktop_entry_quotes_paths_when_home_contains_space(tmp_path: Path) -> None:
    project, _ = _prepare_project(tmp_path)
    home = tmp_path / "home with space"
    home.mkdir()
    _write_source(project, "v1")

    result = _run_install(project, home)
    assert result.returncode == 0, result.stderr

    desktop = home / ".local" / "share" / "applications" / "paper-vault.desktop"
    install_dir = home / ".local" / "opt" / "paper-vault"
    expected_exec = f"{install_dir}/paper-vault"
    expected_icon = f"{install_dir}/resources/assets/icon.svg"

    raw = _raw_desktop_entries(desktop)
    assert raw["Exec"] == f'"{expected_exec}"'
    assert raw["Icon"] == f'"{expected_icon}"'
    assert shlex.split(raw["Exec"]) == [expected_exec]
    _assert_desktop_entry(desktop, home)

    icon_env = os.environ.copy()
    icon_env["HOME"] = str(home)
    icon = subprocess.run(
        ["bash", str(project / "scripts" / "install-icon.sh")],
        env=icon_env,
        text=True,
        capture_output=True,
        check=False,
    )
    assert icon.returncode == 0, icon.stderr
    raw_icon = _raw_desktop_entries(desktop)
    assert raw_icon["Exec"] == f'"{expected_exec}"'
    assert raw_icon["Icon"] == f'"{expected_icon}"'
    _assert_desktop_entry(desktop, home)


def test_install_reports_installed_and_previous_paths(tmp_path: Path) -> None:
    project, home = _prepare_project(tmp_path)
    install_path = home / ".local" / "opt" / "paper-vault"
    previous_path = home / ".local" / "opt" / "paper-vault.prev"

    _write_source(project, "v1")
    first = _run_install(project, home)
    assert first.returncode == 0, first.stderr
    assert str(install_path) in first.stdout

    _write_source(project, "v2")
    second = _run_install(project, home)
    assert second.returncode == 0, second.stderr
    assert str(install_path) in second.stdout
    assert str(previous_path) in second.stdout


def test_docs_describe_installed_workflow_and_rollback() -> None:
    documents = (
        "docs/build-and-deploy.md",
        "docs/dev-workflow.md",
        "docs/architecture.md",
        "README.md",
    )
    texts = {
        name: (REPO_ROOT / name).read_text(encoding="utf-8")
        for name in documents
    }

    for name, text in texts.items():
        lower = text.lower()
        assert ".local/opt/paper-vault" in text, name
        assert "electron/electron-wrapper.sh" in text, name
        assert any(
            word in lower for word in ("fallback", "development", "dev/")
        ), f"{name} should describe electron-wrapper.sh as a dev/fallback launcher"

    for name in ("docs/build-and-deploy.md", "README.md"):
        text = texts[name]
        for command in ("npm run verify", "npm run make", "npm run install:built"):
            assert command in text, f"{name} missing {command!r}"

    assert "npm run install:built" in texts["docs/dev-workflow.md"]
    assert "scripts/install-built.sh" in texts["docs/architecture.md"]
    assert "atomic" in texts["docs/architecture.md"].lower()

    for name in ("docs/build-and-deploy.md", "docs/architecture.md", "README.md"):
        text = texts[name]
        lower = text.lower()
        assert "paper-vault.prev" in text or ".prev" in text, name
        assert any(
            phrase in lower
            for phrase in ("rollback", "roll back", "rolling back", "revert")
        ), f"{name} should describe the .prev rollback procedure"

    build_deploy = texts["docs/build-and-deploy.md"]
    assert "out/" in build_deploy
    assert ".local/opt/paper-vault/paper-vault" in build_deploy
    assert ".local/opt/paper-vault/paper-vault" in texts["README.md"]
