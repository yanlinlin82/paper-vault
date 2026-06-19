"""Tests for batch star/unstar button visibility logic."""

from __future__ import annotations


def compute_star_state(
    checked_keys: list[str],
    papers: list[dict],
) -> dict:
    """Compute star/unstar button visibility based on checked papers.

    Args:
        checked_keys: List of paper keys that are currently checked.
        papers: List of paper dicts, each with 'key' and 'star' fields.

    Returns:
        dict with keys:
          - all_starred (bool): all checked papers have a star
          - none_starred (bool): no checked papers have a star
          - mixed (bool): some have star, some don't
          - show_star (bool): "Star" button should be shown
          - show_unstar (bool): "Unstar" button should be shown
    """
    if not checked_keys:
        return {
            "all_starred": False,
            "none_starred": True,
            "mixed": False,
            "show_star": False,
            "show_unstar": False,
        }

    paper_map = {p["key"]: p for p in papers}
    starred_count = sum(1 for k in checked_keys if k in paper_map and paper_map[k].get("star"))
    total = len(checked_keys)
    all_starred = starred_count == total
    none_starred = starred_count == 0
    mixed = not all_starred and not none_starred

    return {
        "all_starred": all_starred,
        "none_starred": none_starred,
        "mixed": mixed,
        "show_star": not all_starred,
        "show_unstar": not none_starred,
    }


class TestComputeStarState:
    """Unit tests for the star state computation logic."""

    def test_empty_checked(self):
        """No papers checked → no buttons shown."""
        papers = [
            {"key": "a", "star": "yellow"},
            {"key": "b", "star": None},
        ]
        result = compute_star_state([], papers)
        assert result["show_star"] is False
        assert result["show_unstar"] is False
        assert result["all_starred"] is False
        assert result["none_starred"] is True
        assert result["mixed"] is False

    def test_all_starred(self):
        """All checked papers are starred → only Unstar shown."""
        papers = [
            {"key": "a", "star": "yellow"},
            {"key": "b", "star": "blue"},
            {"key": "c", "star": "red"},
        ]
        result = compute_star_state(["a", "b", "c"], papers)
        assert result["all_starred"] is True
        assert result["none_starred"] is False
        assert result["mixed"] is False
        assert result["show_star"] is False
        assert result["show_unstar"] is True

    def test_none_starred(self):
        """No checked papers are starred → only Star shown."""
        papers = [
            {"key": "a", "star": None},
            {"key": "b", "star": None},
        ]
        result = compute_star_state(["a", "b"], papers)
        assert result["all_starred"] is False
        assert result["none_starred"] is True
        assert result["mixed"] is False
        assert result["show_star"] is True
        assert result["show_unstar"] is False

    def test_mixed_star_and_unstar(self):
        """Some starred, some not → both Star and Unstar shown."""
        papers = [
            {"key": "a", "star": "yellow"},
            {"key": "b", "star": None},
            {"key": "c", "star": "blue"},
        ]
        result = compute_star_state(["a", "b", "c"], papers)
        assert result["all_starred"] is False
        assert result["none_starred"] is False
        assert result["mixed"] is True
        assert result["show_star"] is True
        assert result["show_unstar"] is True

    def test_single_starred(self):
        """Single paper, starred → only Unstar."""
        papers = [{"key": "x", "star": "green"}]
        result = compute_star_state(["x"], papers)
        assert result["all_starred"] is True
        assert result["show_star"] is False
        assert result["show_unstar"] is True

    def test_single_unstarred(self):
        """Single paper, not starred → only Star."""
        papers = [{"key": "x", "star": None}]
        result = compute_star_state(["x"], papers)
        assert result["all_starred"] is False
        assert result["none_starred"] is True
        assert result["show_star"] is True
        assert result["show_unstar"] is False

    def test_checked_key_not_in_papers(self):
        """Checked key not found in papers list → treated as unstarred."""
        papers = [
            {"key": "a", "star": "yellow"},
        ]
        result = compute_star_state(["a", "missing"], papers)
        assert result["all_starred"] is False
        assert result["none_starred"] is False
        assert result["mixed"] is True
        assert result["show_star"] is True
        assert result["show_unstar"] is True

    def test_papers_first_then_fallback(self):
        """Search papers list first, then fallback. Simulates label view."""
        view_papers = [
            {"key": "a", "star": "yellow"},
            {"key": "b", "star": None},
        ]
        all_papers = [
            {"key": "a", "star": "yellow"},
            {"key": "b", "star": None},
            {"key": "c", "star": "blue"},
        ]
        # Merge: view_papers takes priority
        merged = {p["key"]: p for p in view_papers}
        for p in all_papers:
            if p["key"] not in merged:
                merged[p["key"]] = p
        result = compute_star_state(["a", "b"], list(merged.values()))
        assert result["none_starred"] is False
        assert result["all_starred"] is False
        assert result["mixed"] is True
        assert result["show_star"] is True
        assert result["show_unstar"] is True
