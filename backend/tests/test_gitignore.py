import shutil
import subprocess
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
GITIGNORE = REPO_ROOT / ".gitignore"


def _run_git(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            "git",
            "-c",
            "user.name=Test User",
            "-c",
            "user.email=test@example.com",
            *args,
        ],
        cwd=repo,
        check=False,
        capture_output=True,
        text=True,
    )


def _init_repo(tmp_path: Path) -> tuple[Path, Path]:
    repo = tmp_path / "repo"
    repo.mkdir()
    shutil.copy(GITIGNORE, repo / ".gitignore")

    init = _run_git(repo, "init")
    assert init.returncode == 0, init.stderr

    add = _run_git(repo, "add", ".gitignore")
    assert add.returncode == 0, add.stderr

    commit = _run_git(repo, "commit", "-m", "Add gitignore")
    assert commit.returncode == 0, commit.stderr

    return repo, tmp_path / "external_node_modules"


def test_node_modules_symlink_is_ignored(tmp_path: Path) -> None:
    repo, external = _init_repo(tmp_path)
    external.mkdir()
    (repo / "frontend").mkdir()
    (repo / "frontend" / "node_modules").symlink_to(external, target_is_directory=True)

    check_ignore = _run_git(repo, "check-ignore", "-q", "frontend/node_modules")
    assert check_ignore.returncode == 0, check_ignore.stderr

    status = _run_git(repo, "status", "--porcelain", "--untracked-files=all")
    assert status.returncode == 0, status.stderr
    assert status.stdout == ""


def test_node_modules_directory_is_ignored(tmp_path: Path) -> None:
    repo, _ = _init_repo(tmp_path)
    node_modules = repo / "frontend" / "node_modules"
    node_modules.mkdir(parents=True)
    (node_modules / "package.json").write_text("{}\n", encoding="utf-8")

    check_ignore = _run_git(repo, "check-ignore", "-q", "frontend/node_modules")
    assert check_ignore.returncode == 0, check_ignore.stderr

    status = _run_git(repo, "status", "--porcelain", "--untracked-files=all")
    assert status.returncode == 0, status.stderr
    assert status.stdout == ""
