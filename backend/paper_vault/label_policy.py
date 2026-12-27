"""Label path policy: which label names may enter the store.

The sidebar is a *tree*, and a tree stays browsable only while new nodes keep
the shape of the existing ones.  Until this module existed the answer to ``may
this name become a label?`` was always yes: an inbox rule, a CLI call or an
import script could mint any string — ``keyword-DL``, ``imported-20260614``,
``9-Archived/2021`` — and that is how a flat pile of root labels accumulates.

Two design constraints shaped the defaults:

* **Never break an existing library.**  Mutation of already stored labels is
  not policed here; validation runs on *new* names only (``create_label`` and
  the target of ``rename_label``).  ``roots`` and ``rule_roots`` are empty by
  default, i.e. no root whitelist, so a current tree keeps working.
* **Block what carries no classification value.**  Date stamps, import batch
  markers, over-deep and over-long paths are rejected by default because no
  amount of reorganisation makes them useful.

Tighten ``roots`` / ``rule_roots`` in ``<data>/label_policy.json`` once the
tree has been reorganised; see ``docs/label-policy.md`` for the file format
and the recommended target shape.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, replace
from difflib import SequenceMatcher, get_close_matches
from pathlib import Path

from .file_io import write_json

logger = logging.getLogger(__name__)

POLICY_FILENAME = "label_policy.json"

#: Leaf names that carry no classification value.
#:
#: Each entry is a regular expression matched against the *last* segment of a
#: label path.  Only the leaf is checked on purpose: an existing parent may
#: legitimately contain a date or a spaced dash, and a new child of such a
#: parent must still be allowed.
DEFAULT_FORBID_LEAF: tuple[str, ...] = (
    r"^\d{4}([-_]\d{2}){0,2}$",  # 2026, 2026-02, 2026-02-04
    r"^\d{8}$",  # 20260614
    r"^imported[-_]\d",  # imported-20260614
    r"^import[-_]\d",
)

#: Hard ceiling on path length; also guards the sidebar against pathological
#: names produced by a runaway rule.
DEFAULT_MAX_DEPTH = 4
DEFAULT_MAX_LENGTH = 120


@dataclass(frozen=True, slots=True)
class LabelPolicy:
    """Effective label policy.

    ``roots`` and ``rule_roots`` are empty tuples when unrestricted, which is
    the default: the policy is opt-in for tree shape, mandatory only for the
    junk patterns that caused the drift in the first place.
    """

    roots: tuple[str, ...] = ()
    max_depth: int = DEFAULT_MAX_DEPTH
    max_length: int = DEFAULT_MAX_LENGTH
    rule_roots: tuple[str, ...] = ()
    forbid_leaf: tuple[str, ...] = DEFAULT_FORBID_LEAF

    def with_overrides(self, raw: dict) -> LabelPolicy:
        """Return a copy with recognised, valid entries of *raw* applied.

        Unknown keys are ignored so a future policy file cannot crash an old
        build; invalid values fall back to the current value and are logged.
        """
        changes: dict = {}

        roots = _string_tuple(raw.get("roots"), "roots")
        if roots is not None:
            changes["roots"] = roots

        rule_roots = _string_tuple(raw.get("rule_roots"), "rule_roots")
        if rule_roots is not None:
            changes["rule_roots"] = rule_roots

        forbid = _regex_tuple(raw.get("forbid_leaf"), "forbid_leaf")
        if forbid is not None:
            changes["forbid_leaf"] = forbid

        for key, minimum in (("max_depth", 1), ("max_length", 8)):
            if key in raw:
                value = raw.get(key)
                if isinstance(value, bool) or not isinstance(value, int):
                    logger.warning(
                        "label policy: %s must be an integer; keeping %r",
                        key,
                        getattr(self, key),
                    )
                    continue
                if value < minimum:
                    logger.warning(
                        "label policy: %s must be >= %d; keeping %r",
                        key,
                        minimum,
                        getattr(self, key),
                    )
                    continue
                changes[key] = value

        return replace(self, **changes) if changes else self


def default_policy() -> LabelPolicy:
    """The built-in policy used when no ``label_policy.json`` exists."""
    return LabelPolicy()


def load_policy(root: Path | None) -> LabelPolicy:
    """Load the policy for the data directory *root*.

    A missing file yields :func:`default_policy`.  A malformed file is *not*
    allowed to block label operations — it logs an error and falls back to the
    defaults, which are strictly stricter than "allow everything" and never
    looser than a valid custom file.
    """
    policy = default_policy()
    if root is None:
        return policy
    path = Path(root) / POLICY_FILENAME
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return policy
    except (OSError, json.JSONDecodeError) as exc:
        logger.error("label policy: cannot read %s (%s); using defaults", path, exc)
        return policy
    if not isinstance(raw, dict):
        logger.error("label policy: %s must contain a JSON object; using defaults", path)
        return policy
    return policy.with_overrides(raw)


def remap_policy_labels(root: Path | None, old_name: str, new_name: str) -> int:
    """Follow a label rename into the policy's ``roots`` and ``rule_roots``.

    The policy names label paths, so a rename otherwise leaves it pointing at
    a path that no longer exists: a renamed root then blocks every new label
    under it, and a renamed rule root silently rejects rule targets.

    Entries are matched by exact path and by ``old_name/`` prefix, the same
    rule the label store uses.  Returns how many entries were rewritten.  A
    missing file is a no-op; an unreadable one is logged and left untouched,
    because replacing it with defaults would lose the user's restrictions.
    """
    if root is None or not old_name or not new_name or old_name == new_name:
        return 0
    path = Path(root) / POLICY_FILENAME
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return 0
    except (OSError, json.JSONDecodeError) as exc:
        logger.warning(
            "label policy: cannot read %s (%s); the rename leaves it untouched", path, exc
        )
        return 0
    if not isinstance(raw, dict):
        logger.warning(
            "label policy: %s must contain a JSON object; the rename leaves it untouched",
            path,
        )
        return 0

    prefix = old_name + "/"
    changed = 0
    for key in ("roots", "rule_roots"):
        entries = raw.get(key)
        if not isinstance(entries, list):
            continue
        remapped: list = []
        for entry in entries:
            if isinstance(entry, str):
                if entry == old_name:
                    entry = new_name
                    changed += 1
                elif entry.startswith(prefix):
                    entry = new_name + entry[len(old_name) :]
                    changed += 1
            if entry not in remapped:
                remapped.append(entry)
        raw[key] = remapped

    if changed and not write_json(path, raw):
        logger.warning("label policy: could not write %s after renaming %r", path, old_name)
        return 0
    return changed


def validate_label_path(
    name: str, policy: LabelPolicy | None = None, *, skip_depth_check: bool = False
) -> list[str]:
    """Return the policy violations for *name* (empty list = acceptable).

    Only the name is inspected; whether an ancestor exists is a separate
    question that :class:`LabelManager` does not ask either.

    ``skip_depth_check`` exists for legacy trees: a child of an already deep
    node may keep its depth (otherwise a branch imported ten levels deep could
    not be extended while it is being reorganised).  Callers decide that from
    the store contents and pass the flag in.
    """
    policy = policy or default_policy()
    errors: list[str] = []

    if not name:
        return ["label name is empty"]
    if name != name.strip():
        errors.append("label name has leading or trailing whitespace")
    if "\n" in name or "\r" in name or "\x00" in name:
        return [*errors, "label name contains control characters"]
    if "," in name:
        errors.append("label name must not contain ','")

    segments = name.split("/")
    if any(not seg.strip() for seg in segments):
        errors.append("label path contains an empty segment")
    if name.startswith("/") or name.endswith("/"):
        errors.append("label path must not start or end with '/'")

    if len(name) > policy.max_length:
        errors.append(f"label name is longer than {policy.max_length} characters")
    if not skip_depth_check and len(segments) > policy.max_depth:
        errors.append(
            f"label path is {len(segments)} levels deep; the limit is {policy.max_depth}"
        )

    root = segments[0].strip()
    if policy.roots and root not in policy.roots:
        errors.append(
            "top-level segment must be one of: "
            + ", ".join(policy.roots)
            + f" (got {root!r})"
        )

    leaf = segments[-1].strip()
    for pattern in policy.forbid_leaf:
        try:
            if re.search(pattern, leaf):
                errors.append(
                    f"label leaf {leaf!r} matches a forbidden pattern ({pattern}); "
                    "dates, import batches and other metadata do not belong in the label tree"
                )
                break
        except re.error:  # pragma: no cover - guarded when the file is loaded
            logger.warning("label policy: ignoring invalid pattern %r", pattern)

    return errors


def validate_rule_label(name: str, policy: LabelPolicy | None = None) -> list[str]:
    """Validate a rule's target *name*: path policy plus the rule-specific roots.

    Rules only see the record's metadata (keyword, author, journal, citation),
    so they can decide ``type`` and ``source`` but never which project or topic
    a paper belongs to.  ``rule_roots`` encodes that limit.
    """
    policy = policy or default_policy()
    errors = validate_label_path(name, policy)
    if not errors and policy.rule_roots:
        root = name.split("/")[0].strip()
        if root not in policy.rule_roots:
            errors.append(
                "inbox rules may only target: "
                + ", ".join(policy.rule_roots)
                + f" (got {root!r}); rule labels are derived from metadata, "
                "so project and topic labels are assigned by hand"
            )
    return errors


def suggest(name: str, candidates: list[str] | tuple[str, ...], limit: int = 3) -> list[str]:
    """Return up to *limit* existing names close to *name*.

    Used to turn "label not found" into an actionable error message.  A rule
    written as ``keyword-LLM`` shares no characters with the tree path
    ``2-topic/llm``, so a plain string closeness test is not enough: leaves and
    whole segments are scored as well.
    """
    if not name or not candidates:
        return []
    pool = list(candidates)
    literal = get_close_matches(name, pool, n=limit, cutoff=0.6)
    if len(literal) >= limit:
        return literal[:limit]

    wanted = name.lower()
    wanted_segments = {seg.strip() for seg in wanted.split("/") if seg.strip()}
    wanted_leaf = wanted.split("/")[-1].strip()
    scored: list[tuple[float, str]] = []
    for candidate in pool:
        if candidate in literal:
            continue
        lower = candidate.lower()
        candidate_leaf = lower.split("/")[-1].strip()
        candidate_segments = {seg.strip() for seg in lower.split("/") if seg.strip()}
        leaf_ratio = SequenceMatcher(None, wanted_leaf, candidate_leaf).ratio()
        shared_segments = len(wanted_segments & candidate_segments)
        score = leaf_ratio + 0.5 * shared_segments
        if score >= 0.4:
            scored.append((score, candidate))
    scored.sort(key=lambda item: (-item[0], item[1]))
    for _, candidate in scored:
        literal.append(candidate)
        if len(literal) >= limit:
            break
    return literal[:limit]


def _string_tuple(value: object, key: str) -> tuple[str, ...] | None:
    """Parse a list-of-strings policy entry; ``None`` means "keep current"."""
    if value is None:
        return None
    if not isinstance(value, list):
        logger.warning("label policy: %s must be a list of strings; ignored", key)
        return None
    items = []
    for item in value:
        if not isinstance(item, str):
            logger.warning("label policy: %s contains a non-string; ignored", key)
            return None
        item = item.strip()
        if item:
            items.append(item)
    return tuple(items)


def _regex_tuple(value: object, key: str) -> tuple[str, ...] | None:
    """Parse a list of regular expressions, dropping the ones that do not compile."""
    if value is None:
        return None
    parsed = _string_tuple(value, key)
    if parsed is None:
        return None
    valid = []
    for pattern in parsed:
        try:
            re.compile(pattern)
        except re.error as exc:
            logger.warning("label policy: ignoring invalid regex %r (%s)", pattern, exc)
            continue
        valid.append(pattern)
    return tuple(valid)
