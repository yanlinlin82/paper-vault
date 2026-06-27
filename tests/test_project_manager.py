"""Tests for ProjectManager — CRUD, paper-project association, and vector index."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from paper_vault.project_manager import ProjectManager


@pytest.fixture
def repo(tmp_path: Path):
    """A minimal mock repo with a root directory."""

    class FakeRepo:
        root = tmp_path

        def load(self, key: str):
            return None  # no records by default

        def notes_file(self, key: str) -> Path:
            return self.root / "notes" / f"{key}.md"

    return FakeRepo()


@pytest.fixture
def pm(repo) -> ProjectManager:
    return ProjectManager(repo)


# ── File I/O ──────────────────────────────────────────────────────────


def test_load_projects_data_missing_file(pm: ProjectManager, tmp_path: Path):
    """Missing projects.json returns default empty structure."""
    data = pm.load_projects_data()
    assert data == {"projects": [], "paper_projects": {}}


def test_load_projects_data_corrupt_file(pm: ProjectManager, tmp_path: Path):
    """Corrupt JSON returns default empty structure."""
    (tmp_path / "projects.json").write_text("not json", encoding="utf-8")
    data = pm.load_projects_data()
    assert data == {"projects": [], "paper_projects": {}}


def test_save_and_load_round_trip(pm: ProjectManager, tmp_path: Path):
    """Save then load returns the same data."""
    data = {"projects": [{"name": "test"}], "paper_projects": {"key1": ["test"]}}
    pm._save_projects_data(data)
    loaded = pm.load_projects_data()
    assert loaded == data


# ── CRUD ──────────────────────────────────────────────────────────────


def test_create_project(pm: ProjectManager):
    assert pm.create_project("My Project", "A test project")
    projects = pm.list_projects()
    assert len(projects) == 1
    assert projects[0]["name"] == "My Project"  # case-preserved, sorted case-insensitively
    assert projects[0]["description"] == "A test project"
    assert projects[0]["count"] == 0


def test_create_project_empty_name(pm: ProjectManager):
    assert not pm.create_project("  ", "desc")


def test_create_project_duplicate(pm: ProjectManager):
    assert pm.create_project("Test")
    assert not pm.create_project("Test")
    assert not pm.create_project("test")  # case-insensitive


def test_list_projects_empty(pm: ProjectManager):
    assert pm.list_projects() == []


def test_list_projects_with_paper_counts(pm: ProjectManager):
    pm.create_project("Project A")
    pm.create_project("Project B")
    pm.add_paper_project("paper1", "Project A")
    pm.add_paper_project("paper2", "Project A")
    pm.add_paper_project("paper3", "Project B")
    projects = pm.list_projects()
    counts = {p["name"]: p["count"] for p in projects}
    assert counts.get("Project A") == 2
    assert counts.get("Project B") == 1


def test_rename_project(pm: ProjectManager):
    pm.create_project("Old Name")
    assert pm.rename_project("Old Name", "New Name")
    names = [p["name"] for p in pm.list_projects()]
    assert "New Name" in names
    assert "Old Name" not in names


def test_rename_project_nonexistent(pm: ProjectManager):
    assert not pm.rename_project("Ghost", "New")


def test_rename_project_conflict(pm: ProjectManager):
    pm.create_project("A")
    pm.create_project("B")
    assert not pm.rename_project("A", "B")  # conflict
    assert not pm.rename_project("A", "b")  # case-insensitive conflict


def test_rename_project_updates_paper_associations(pm: ProjectManager):
    pm.create_project("Old")
    pm.add_paper_project("paper1", "Old")
    pm.rename_project("Old", "New")
    assert pm.get_paper_projects("paper1") == ["New"]


def test_update_project_description(pm: ProjectManager):
    pm.create_project("Test", "original")
    assert pm.update_project_description("Test", "updated")
    projects = pm.list_projects()
    assert projects[0]["description"] == "updated"


def test_update_project_description_nonexistent(pm: ProjectManager):
    assert not pm.update_project_description("Ghost", "desc")


def test_delete_project(pm: ProjectManager):
    pm.create_project("To Delete")
    assert pm.delete_project("To Delete")
    assert pm.list_projects() == []


def test_delete_project_nonexistent(pm: ProjectManager):
    assert not pm.delete_project("Ghost")


def test_delete_project_removes_associations(pm: ProjectManager):
    pm.create_project("Proj")
    pm.add_paper_project("paper1", "Proj")
    pm.delete_project("Proj")
    assert pm.get_paper_projects("paper1") == []


# ── Paper-project association ─────────────────────────────────────────


def test_add_paper_project(pm: ProjectManager):
    pm.create_project("Proj")
    assert pm.add_paper_project("paper1", "Proj")
    assert pm.get_paper_projects("paper1") == ["Proj"]


def test_add_paper_project_nonexistent_project(pm: ProjectManager):
    assert not pm.add_paper_project("paper1", "Ghost")


def test_add_paper_project_duplicate(pm: ProjectManager):
    pm.create_project("Proj")
    assert pm.add_paper_project("paper1", "Proj")
    assert not pm.add_paper_project("paper1", "Proj")  # already added


def test_remove_paper_project(pm: ProjectManager):
    pm.create_project("Proj")
    pm.add_paper_project("paper1", "Proj")
    assert pm.remove_paper_project("paper1", "Proj")
    assert pm.get_paper_projects("paper1") == []


def test_remove_paper_project_not_found(pm: ProjectManager):
    assert not pm.remove_paper_project("paper1", "Ghost")


def test_set_paper_projects(pm: ProjectManager):
    pm.create_project("A")
    pm.create_project("B")
    pm.set_paper_projects("paper1", ["A", "B"])
    assert sorted(pm.get_paper_projects("paper1")) == ["A", "B"]


def test_set_paper_projects_filters_invalid(pm: ProjectManager):
    pm.create_project("Valid")
    pm.set_paper_projects("paper1", ["Valid", "Invalid"])
    assert pm.get_paper_projects("paper1") == ["Valid"]


def test_get_project_papers(pm: ProjectManager):
    pm.create_project("Proj")
    pm.add_paper_project("k1", "Proj")
    pm.add_paper_project("k2", "Proj")
    assert pm.get_project_papers("Proj") == {"k1", "k2"}


# ── Vector index ──────────────────────────────────────────────────────


def test_vector_db_path(pm: ProjectManager, tmp_path: Path):
    expected = tmp_path / "vectors_MyProject.db"
    assert pm._vector_db_path("MyProject") == expected


def test_vector_db_path_sanitises_name(pm: ProjectManager, tmp_path: Path):
    # '!' maps to '_', so path ends with '123_.db'
    assert pm._vector_db_path("my project 123!").name.startswith("vectors_my_project_123")


def test_get_vector_conn_creates_db(pm: ProjectManager):
    conn = pm._get_vector_conn("TestProj")
    try:
        # Tables should exist
        tables = conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        table_names = {r["name"] for r in tables}
        assert "chunks" in table_names
        assert "paper_meta" in table_names
    finally:
        conn.close()


def test_get_index_stats_empty(pm: ProjectManager):
    stats = pm.get_index_stats("EmptyProj")
    assert stats == {"chunks": 0, "papers": 0, "indexed": False}


def test_index_project_papers_nonexistent_project(pm: ProjectManager):
    result = pm.index_project_papers("Ghost", None)
    assert result["status"] == "error"


def test_index_project_papers_no_papers(pm: ProjectManager):
    pm.create_project("Empty")
    result = pm.index_project_papers("Empty", None)
    assert result["status"] == "ok"
    assert result["papers_indexed"] == 0
    assert result["chunks_created"] == 0


def test_index_project_papers_with_papers(tmp_path: Path):
    """Index a project that has a paper with a record."""

    class FakeRecord:
        fields = {
            "title": "Test Title",
            "author": "Test Author",
            "year": "2024",
            "abstract": "This is a test abstract.",
        }

    class FakeRepo:
        root = tmp_path

        def load(self, key: str):
            if key == "paper1":
                return FakeRecord()
            return None

        def notes_file(self, key: str) -> Path:
            return tmp_path / "notes" / f"{key}.md"

    fake_repo = FakeRepo()
    pm2 = ProjectManager(fake_repo)
    pm2.create_project("TestProj")
    pm2.add_paper_project("paper1", "TestProj")

    result = pm2.index_project_papers("TestProj", repo=fake_repo)
    assert result["status"] == "ok"
    assert result["papers_indexed"] == 1
    assert result["chunks_created"] >= 2  # title + abstract

    stats = pm2.get_index_stats("TestProj")
    assert stats["indexed"] is True


def test_delete_project_cleans_vector_index(tmp_path: Path):
    class FakeRepo:
        root = tmp_path

        def load(self, key: str):
            return None

        def notes_file(self, key: str) -> Path:
            return tmp_path / "notes" / f"{key}.md"

    pm2 = ProjectManager(FakeRepo())
    pm2.create_project("ToDelete")
    # Create the vector DB file directly
    db_path = pm2._vector_db_path("ToDelete")
    conn = sqlite3.connect(str(db_path))
    conn.close()
    assert db_path.exists()

    pm2.delete_project("ToDelete")
    assert not db_path.exists()


def test_query_project_empty_index(pm: ProjectManager):
    pm.create_project("Empty")
    result = pm.query_project("Empty", "Any question?", None)
    assert "no indexed papers" in result.lower()
