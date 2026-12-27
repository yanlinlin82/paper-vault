"""Tests for the label path policy.

The policy decides whether a *new* label name may enter the store.  It must
block the shapes that caused the tree to drift (date stamps, import batch ids,
over-deep paths) without ever rejecting a name an existing library already
uses — the second half is what these tests pin down as much as the first.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from paper_vault.label_policy import (
    LabelPolicy,
    default_policy,
    load_policy,
    remap_policy_labels,
    suggest,
    validate_label_path,
    validate_rule_label,
)


class TestDefaults:
    """The built-in policy: block junk, allow a normal tree."""

    @pytest.mark.parametrize(
        "name",
        [
            "2-topic/llm",
            "1-project/fusang/03-quartets",
            "4-source/author/夏旭华",
            "8-Others/50-Topics/8_Others/CNV",
            "3-Type/Review",
            "a/b/c/d",  # exactly the depth limit
        ],
    )
    def test_normal_names_pass(self, name: str) -> None:
        assert validate_label_path(name) == []

    @pytest.mark.parametrize(
        "name",
        [
            "9-Archived/2021",
            "9-Archived/2026/2026-02",
            "By-Date/2026-02-04",
            "2024",
            "imported-20260614",
            "import_20260614",
            "20260614",
        ],
    )
    def test_date_and_batch_leaves_are_rejected(self, name: str) -> None:
        errors = validate_label_path(name)
        assert errors, name
        assert any("forbidden pattern" in e for e in errors)

    def test_depth_limit(self) -> None:
        errors = validate_label_path("a/b/c/d/e")
        assert any("levels deep" in e for e in errors)

    def test_length_limit(self) -> None:
        errors = validate_label_path("x" * 200)
        assert any("longer than" in e for e in errors)

    def test_depth_check_can_be_skipped_for_legacy_branches(self) -> None:
        name = "a/b/c/d/e"
        assert validate_label_path(name) != []
        assert validate_label_path(name, skip_depth_check=True) == []
        # Everything else is still enforced.
        assert validate_label_path("a/b/c/d/2024", skip_depth_check=True) != []

    def test_only_the_leaf_is_pattern_checked(self) -> None:
        """An existing odd parent must not block its children.

        ``8-Collections/Author - China`` exists in real libraries; a new child
        under it is legitimate even though the parent segment has a spaced dash.
        """
        assert validate_label_path("8-Collections/Author - China/New Person") == []

    def test_untrimmed_name_is_reported(self) -> None:
        """Callers are expected to strip first; the check still says why."""
        assert any(
            "leading or trailing whitespace" in e
            for e in validate_label_path(" a/b")
        )

    def test_comma_is_rejected(self) -> None:
        """Labels are comma-joined in storage; a comma breaks filtering."""
        assert validate_label_path("a,b") == ["label name must not contain ','"]
        assert "label name must not contain ','" in validate_label_path(
            "2-topic/llm,vision"
        )

    def test_structural_errors(self) -> None:
        assert validate_label_path("") == ["label name is empty"]
        assert any(
            "empty segment" in e for e in validate_label_path("a//b")
        )
        assert any("must not start or end" in e for e in validate_label_path("/a"))
        assert any("control characters" in e for e in validate_label_path("a\nb"))


class TestRootWhitelist:
    """``roots`` is opt-in; once set it renames the allowed top level."""

    def test_roots_restrict_top_level(self) -> None:
        policy = LabelPolicy(roots=("1-project", "2-topic"))
        assert validate_label_path("2-topic/llm", policy) == []
        errors = validate_label_path("8-Others/foo", policy)
        assert any("top-level segment must be one of" in e for e in errors)

    def test_empty_roots_allow_anything(self) -> None:
        assert validate_label_path("anything/goes", default_policy()) == []


class TestRuleLabel:
    """Rules may only reference the metadata-derived axes."""

    def test_rule_roots_limit_the_target(self) -> None:
        policy = LabelPolicy(rule_roots=("3-Type", "4-Source"))
        assert validate_rule_label("4-Source/author/Evan Eichler", policy) == []
        errors = validate_rule_label("1-project/fusang", policy)
        assert any("inbox rules may only target" in e for e in errors)

    def test_path_errors_apply_too(self) -> None:
        policy = LabelPolicy(rule_roots=("4-Source",))
        errors = validate_rule_label("4-Source/imported-20260614", policy)
        assert any("forbidden pattern" in e for e in errors)

    def test_no_rule_roots_means_unrestricted(self) -> None:
        assert validate_rule_label("anything/goes", default_policy()) == []


class TestLoadPolicy:
    """A policy file is optional and must never be able to break the store."""

    def test_missing_file_uses_defaults(self, tmp_path: Path) -> None:
        assert load_policy(tmp_path) == default_policy()

    def test_no_root_uses_defaults(self) -> None:
        assert load_policy(None) == default_policy()

    def test_overrides_are_applied(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text(
            json.dumps(
                {
                    "roots": ["1-project", "2-topic"],
                    "max_depth": 3,
                    "rule_roots": ["2-topic"],
                    "forbid_leaf": [r"^scratch$"],
                }
            ),
            encoding="utf-8",
        )

        policy = load_policy(tmp_path)

        assert policy.roots == ("1-project", "2-topic")
        assert policy.max_depth == 3
        assert policy.rule_roots == ("2-topic",)
        assert validate_label_path("scratch", policy)
        # Overriding forbid_leaf replaces the defaults; depth still applies.
        assert any("levels deep" in e for e in validate_label_path("a/b/c/d", policy))

    def test_bool_or_non_positive_numbers_are_ignored(self, tmp_path: Path) -> None:
        """``true`` is not an integer depth, and 0 would forbid every label."""
        (tmp_path / "label_policy.json").write_text(
            json.dumps({"max_depth": True, "max_length": -5}), encoding="utf-8"
        )

        policy = load_policy(tmp_path)

        assert policy.max_depth == default_policy().max_depth
        assert policy.max_length == default_policy().max_length

    def test_unknown_keys_are_ignored(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text(
            json.dumps({"future_key": ["x"], "roots": ["1-project"]}), encoding="utf-8"
        )

        assert load_policy(tmp_path).roots == ("1-project",)

    def test_a_non_string_entry_ignores_the_whole_key(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text(
            json.dumps({"roots": ["1-project", 7]}), encoding="utf-8"
        )

        assert load_policy(tmp_path).roots == ()

    def test_explicit_empty_roots_unrestricts(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text(
            json.dumps({"roots": []}), encoding="utf-8"
        )

        policy = load_policy(tmp_path)
        assert policy.roots == ()
        assert validate_label_path("anything/goes", policy) == []

    def test_corrupt_file_falls_back_and_does_not_raise(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text("{not json", encoding="utf-8")
        assert load_policy(tmp_path) == default_policy()

    def test_unreadable_file_falls_back(self, tmp_path: Path) -> None:
        """An unreadable policy must not take the label store down with it."""
        (tmp_path / "label_policy.json").mkdir()

        assert load_policy(tmp_path) == default_policy()

    def test_non_object_file_falls_back(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text('["1-project"]', encoding="utf-8")
        assert load_policy(tmp_path) == default_policy()

    def test_bad_values_are_ignored_not_fatal(self, tmp_path: Path) -> None:
        (tmp_path / "label_policy.json").write_text(
            json.dumps(
                {
                    "roots": "1-project",  # not a list
                    "max_depth": "four",
                    "max_length": 0,
                    "forbid_leaf": ["[unclosed"],
                }
            ),
            encoding="utf-8",
        )

        policy = load_policy(tmp_path)

        assert policy.roots == ()
        assert policy.max_depth == default_policy().max_depth
        assert policy.max_length == default_policy().max_length
        # The uncompilable pattern is dropped, the remaining ones still work.
        assert policy.forbid_leaf == ()
        assert validate_label_path("2024", policy) == []


class TestSuggest:
    def test_close_match(self) -> None:
        assert suggest("deep-learning", ["nlp", "vision", "Deep Learning"]) == [
            "Deep Learning"
        ]

    def test_leaf_aware_fallback(self) -> None:
        found = suggest("keyword/DL", ["4-Source/keyword/dl-models"])
        assert found == ["4-Source/keyword/dl-models"]

    def test_limit_is_respected(self) -> None:
        candidates = ["1-a/llm", "2-b/llm-models", "3-c/llm-tools", "4-d/llm"]
        assert len(suggest("keyword-LLM", candidates, limit=2)) == 2

    def test_no_candidates(self) -> None:
        assert suggest("x", []) == []


class TestRemapPolicyLabels:
    """A rename must reach into ``roots`` / ``rule_roots``.

    The policy names label paths, so a stale entry either blocks every new
    label under the renamed root or rejects rule targets that do exist.
    """

    def _write(self, tmp_path: Path, data: dict) -> Path:
        path = tmp_path / "label_policy.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        return path

    def test_roots_and_rule_roots_follow_the_rename(self, tmp_path: Path) -> None:
        path = self._write(
            tmp_path,
            {
                "roots": ["2-topic", "3-method", "4-Source"],
                "rule_roots": ["4-Source", "4-Source/keyword"],
                "max_depth": 5,
            },
        )

        assert remap_policy_labels(tmp_path, "4-Source", "5-Origin") == 3

        data = json.loads(path.read_text(encoding="utf-8"))
        assert data["roots"] == ["2-topic", "3-method", "5-Origin"]
        assert data["rule_roots"] == ["5-Origin", "5-Origin/keyword"]
        # Unrelated keys survive untouched.
        assert data["max_depth"] == 5

    def test_unrelated_entries_are_untouched(self, tmp_path: Path) -> None:
        path = self._write(tmp_path, {"roots": ["a", "ab", "a%b"]})

        assert remap_policy_labels(tmp_path, "a_b", "c") == 0

        assert json.loads(path.read_text(encoding="utf-8"))["roots"] == [
            "a",
            "ab",
            "a%b",
        ]

    def test_missing_file_is_a_no_op(self, tmp_path: Path) -> None:
        assert remap_policy_labels(tmp_path, "old", "new") == 0
        assert not (tmp_path / "label_policy.json").exists()

    def test_malformed_file_is_left_alone(self, tmp_path: Path) -> None:
        path = tmp_path / "label_policy.json"
        path.write_text("{not json", encoding="utf-8")

        assert remap_policy_labels(tmp_path, "old", "new") == 0
        assert path.read_text(encoding="utf-8") == "{not json"

    def test_identical_names_change_nothing(self, tmp_path: Path) -> None:
        path = self._write(tmp_path, {"roots": ["a"]})

        assert remap_policy_labels(tmp_path, "a", "a") == 0
        assert json.loads(path.read_text(encoding="utf-8"))["roots"] == ["a"]
