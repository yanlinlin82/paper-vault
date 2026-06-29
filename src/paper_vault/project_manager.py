"""Project management for Paper Vault.

Projects group papers by research topic.  Persisted in ``projects.json``
at the root of the data directory.  Each project owns a vector index of
its papers' full text + notes for RAG-based Q&A.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
from datetime import UTC, datetime
from pathlib import Path


class ProjectManager:
    """Manage project definitions and paper-project associations."""

    def __init__(self, repo) -> None:
        self._repo = repo

    # ── File I/O ──────────────────────────────────────────────────

    def _projects_file(self) -> Path:
        return self._repo.root / "projects.json"

    def load_projects_data(self) -> dict:
        path = self._projects_file()
        if not path.exists():
            return {"projects": [], "paper_projects": {}}
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {"projects": [], "paper_projects": {}}

    def _save_projects_data(self, data: dict) -> None:
        self._projects_file().write_text(
            json.dumps(data, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    # ── CRUD ──────────────────────────────────────────────────────

    def list_projects(self) -> list[dict]:
        """List all projects with paper counts."""
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})

        # Count papers per project
        counts: dict[str, int] = {}
        for plist in paper_projects.values():
            for pname in plist:
                counts[pname] = counts.get(pname, 0) + 1

        result = []
        for proj in projects:
            name = proj.get("name", "")
            result.append(
                {
                    "name": name,
                    "description": proj.get("description", ""),
                    "color": proj.get("color", ""),
                    "count": counts.get(name, 0),
                    "created_at": proj.get("created_at", ""),
                }
            )
        return result

    def create_project(self, name: str, description: str = "", color: str = "orange") -> bool:
        """Create a new project.  Returns False if name exists or is empty."""
        name = name.strip()
        if not name:
            return False
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        for p in projects:
            if p["name"].lower() == name.lower():
                return False
        projects.append(
            {
                "name": name,
                "description": description,
                "color": color,
                "created_at": datetime.now(UTC).isoformat(),
            }
        )
        data["projects"] = sorted(projects, key=lambda p: p["name"].lower())
        self._save_projects_data(data)
        return True

    def rename_project(self, old_name: str, new_name: str) -> bool:
        """Rename a project.  Returns False if old_name doesn't exist or new_name conflicts."""
        old_name = old_name.strip()
        new_name = new_name.strip()
        if not old_name or not new_name:
            return False
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        idx = -1
        for i, p in enumerate(projects):
            if p["name"] == old_name:
                idx = i
                break
        if idx == -1:
            return False
        # Check conflict
        for p in projects:
            if p["name"].lower() == new_name.lower() and p["name"] != old_name:
                return False
        projects[idx]["name"] = new_name
        data["projects"] = sorted(projects, key=lambda p: p["name"].lower())

        # Update paper_projects references
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        for key in list(paper_projects):
            paper_projects[key] = [new_name if n == old_name else n for n in paper_projects[key]]

        self._save_projects_data(data)
        return True

    def update_project_description(self, name: str, description: str) -> bool:
        name = name.strip()
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        for p in projects:
            if p["name"] == name:
                p["description"] = description
                self._save_projects_data(data)
                return True
        return False

    def update_project(
        self,
        name: str,
        new_name: str | None = None,
        description: str | None = None,
        color: str | None = None,
    ) -> bool:
        name = name.strip()
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        for p in projects:
            if p["name"] == name:
                if new_name is not None:
                    p["name"] = new_name.strip()
                if description is not None:
                    p["description"] = description
                if color is not None:
                    p["color"] = color
                data["projects"] = sorted(projects, key=lambda p: p["name"].lower())
                # Update paper_projects references if renamed
                if new_name is not None and new_name.strip() != name:
                    paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
                    for key in list(paper_projects):
                        paper_projects[key] = [
                            new_name.strip() if n == name else n for n in paper_projects[key]
                        ]
                self._save_projects_data(data)
                return True
        return False

    def delete_project(self, name: str) -> bool:
        """Delete a project and remove all paper associations."""
        name = name.strip()
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        new_projects = [p for p in projects if p["name"] != name]
        if len(new_projects) == len(projects):
            return False
        data["projects"] = new_projects

        # Remove project from all papers
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        for key in list(paper_projects):
            paper_projects[key] = [n for n in paper_projects[key] if n != name]
            if not paper_projects[key]:
                del paper_projects[key]

        self._save_projects_data(data)

        # Clean up vector index
        try:
            self._delete_vector_index(name)
        except Exception:
            logging.warning("delete_project: failed to clean up vector index for %s", name)

        return True

    # ── Paper-project association ─────────────────────────────────

    def get_paper_projects(self, key: str) -> list[str]:
        data = self.load_projects_data()
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        return paper_projects.get(key, [])

    def add_paper_project(self, key: str, project: str) -> bool:
        """Add a paper to a project.  Returns False if project doesn't exist or already added."""
        data = self.load_projects_data()
        projects: list[dict] = data.get("projects", [])
        project_names = {p["name"] for p in projects}
        if project not in project_names:
            return False
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        current = paper_projects.get(key, [])
        if project in current:
            return False
        current.append(project)
        paper_projects[key] = current
        self._save_projects_data(data)
        return True

    def remove_paper_project(self, key: str, project: str) -> bool:
        """Remove a paper from a project."""
        data = self.load_projects_data()
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        current = paper_projects.get(key, [])
        if project not in current:
            return False
        current.remove(project)
        if current:
            paper_projects[key] = current
        else:
            del paper_projects[key]
        self._save_projects_data(data)
        return True

    def set_paper_projects(self, key: str, projects: list[str]) -> None:
        """Set the full list of projects for a paper."""
        data = self.load_projects_data()
        all_project_names = {p["name"] for p in data.get("projects", [])}
        valid = [p for p in projects if p in all_project_names]
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        if valid:
            paper_projects[key] = valid
        else:
            paper_projects.pop(key, None)
        self._save_projects_data(data)

    def get_project_papers(self, project: str) -> set[str]:
        """Return the set of paper keys belonging to a project."""
        data = self.load_projects_data()
        paper_projects: dict[str, list[str]] = data.get("paper_projects", {})
        return {k for k, v in paper_projects.items() if project in v}

    # ── Vector index (SQLite-based for RAG) ──────────────────────

    def _vector_db_path(self, project: str) -> Path:
        """Path to the per-project vector index SQLite DB."""
        sanitised = "".join(c if c.isalnum() or c in "-_" else "_" for c in project)
        return self._repo.root / f"vectors_{sanitised}.db"

    def _get_vector_conn(self, project: str) -> sqlite3.Connection:
        db_path = self._vector_db_path(project)
        conn = sqlite3.connect(str(db_path))
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=OFF")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS chunks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                paper_key TEXT NOT NULL,
                chunk_index INTEGER NOT NULL,
                content TEXT NOT NULL,
                embedding BLOB
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS paper_meta (
                paper_key TEXT PRIMARY KEY,
                title TEXT,
                authors TEXT,
                year TEXT
            )
        """)
        conn.commit()
        return conn

    def _delete_vector_index(self, project: str) -> None:
        db_path = self._vector_db_path(project)
        try:
            if db_path.exists():
                os.remove(db_path)
        except OSError:
            pass

    def index_project_papers(self, project: str, repo) -> dict:
        """Index all papers in a project: chunk text and store embeddings.

        Returns a dict with "status", "papers_indexed", "chunks_created".
        """
        data = self.load_projects_data()
        all_project_names = {p["name"] for p in data.get("projects", [])}
        if project not in all_project_names:
            return {"status": "error", "error": "Project not found"}

        paper_keys = self.get_project_papers(project)
        conn = self._get_vector_conn(project)

        # Clear existing index for this project
        conn.execute("DELETE FROM chunks")
        conn.execute("DELETE FROM paper_meta")

        papers_indexed = 0
        chunks_created = 0

        for key in paper_keys:
            try:
                record = repo.load(key)
                if record is None:
                    continue

                # Paper metadata
                title = record.fields.get("title", "")
                authors = record.fields.get("author", "")
                year = record.fields.get("year", "")

                # Collect text chunks
                chunks = []

                # Title
                if title:
                    chunks.append(f"[Title] {title}")

                # Abstract
                abstract = record.fields.get("abstract", "")
                if abstract:
                    chunks.append(f"[Abstract] {abstract}")

                # Notes
                notes_path = repo.notes_file(key)
                if notes_path.exists():
                    notes_text = notes_path.read_text(encoding="utf-8")
                    if notes_text.strip():
                        chunks.append(f"[Notes] {notes_text}")

                # Insert chunks (without embeddings for now - computed on demand)
                for idx, chunk in enumerate(chunks):
                    conn.execute(
                        "INSERT INTO chunks (paper_key, chunk_index, content) VALUES (?, ?, ?)",
                        (key, idx, chunk),
                    )
                    chunks_created += 1

                conn.execute(
                    "INSERT OR REPLACE INTO paper_meta (paper_key, title, authors, year) "
                    "VALUES (?, ?, ?, ?)",
                    (key, title, authors, year),
                )
                papers_indexed += 1

            except Exception as e:
                logging.warning("index_project_papers: skipping paper %s: %s", key, e)
                continue

        conn.commit()
        conn.close()

        return {
            "status": "ok",
            "papers_indexed": papers_indexed,
            "chunks_created": chunks_created,
        }

    def get_index_stats(self, project: str) -> dict:
        """Get stats about the indexed state of a project."""
        conn = self._get_vector_conn(project)
        try:
            chunk_count = conn.execute("SELECT COUNT(*) as c FROM chunks").fetchone()["c"]
            paper_count = conn.execute("SELECT COUNT(*) as c FROM paper_meta").fetchone()["c"]
            return {
                "chunks": chunk_count,
                "papers": paper_count,
                "indexed": chunk_count > 0,
            }
        except Exception:
            return {"chunks": 0, "papers": 0, "indexed": False}
        finally:
            conn.close()

    def query_project(self, project: str, question: str, repo) -> str:
        """Query a project's knowledge base using LLM + embedded context.

        This is a RAG-like approach: retrieves relevant chunks from the
        project's vector index using keyword search (simple BM25-like
        matching since we don't have a local embedding model), then sends
        them as context to the LLM.
        """
        from .ai import _call_deepseek

        conn = self._get_vector_conn(project)
        try:
            # Check if index is empty
            count = conn.execute("SELECT COUNT(*) as c FROM chunks").fetchone()["c"]
            if count == 0:
                return (
                    "This project has no indexed papers. "
                    "Please index the project first using the 'Index' button."
                )

            # Simple keyword search: split question into terms and find
            # chunks containing them.  Order by term frequency.
            terms = [t.strip().lower() for t in question.split() if len(t.strip()) > 2]

            if terms:
                like_clauses = " OR ".join(["c.content LIKE ? ESCAPE '\\'" for _ in terms])
                params = [f"%{t}%" for t in terms]
                rows = conn.execute(
                    f"""
                    SELECT c.content, c.paper_key, pm.title
                    FROM chunks c
                    LEFT JOIN paper_meta pm ON c.paper_key = pm.paper_key
                    WHERE {like_clauses}
                    ORDER BY c.id
                    LIMIT 20
                    """,
                    params,
                ).fetchall()
            else:
                # No meaningful terms — just return recent chunks
                rows = conn.execute(
                    """
                    SELECT c.content, c.paper_key, pm.title
                    FROM chunks c
                    LEFT JOIN paper_meta pm ON c.paper_key = pm.paper_key
                    ORDER BY c.id
                    LIMIT 10
                    """,
                ).fetchall()

            if not rows:
                # Fallback: return a few random chunks
                rows = conn.execute(
                    """
                    SELECT c.content, c.paper_key, pm.title
                    FROM chunks c
                    LEFT JOIN paper_meta pm ON c.paper_key = pm.paper_key
                    ORDER BY c.id
                    LIMIT 10
                    """,
                ).fetchall()

            # Build context from retrieved chunks
            context_parts = []
            for row in rows:
                paper_title = row["title"] or row["paper_key"]
                context_parts.append(f"--- From: {paper_title} ---\n{row['content']}")
            context = "\n\n".join(context_parts)

            # Build LLM prompt
            system_msg = (
                "You are a research assistant helping a researcher understand papers "
                "in their collection. Answer the question based ONLY on the provided "
                "paper excerpts and notes. If the context does not contain enough "
                "information to answer, say so clearly. Be concise and cite the "
                "paper title when referencing specific content."
            )

            user_msg = (
                f'Here are excerpts from papers in the research project "{project}":\n\n'
                f"{context}\n\n"
                f"Question: {question}\n\n"
                "Answer based on the provided excerpts above."
            )

            messages = [
                {"role": "system", "content": system_msg},
                {"role": "user", "content": user_msg},
            ]

            try:
                answer = _call_deepseek(messages, temperature=0.3, max_tokens=4096)
                return answer
            except Exception as e:
                return f"Error querying LLM: {e}"

        finally:
            conn.close()
