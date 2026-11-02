"""Path validation shared by the data layer and the REST API.

Every user-controlled path component (paper key, filename) must go through
:func:`validate_component`, and every join onto a known base directory must go
through :func:`safe_join`.  This keeps ``papers/<key>/...`` and
``papers/<key>/files/<filename>`` inside their intended roots even when the
input is URL-encoded, absolute, or contains ``..``.
"""

from __future__ import annotations

from pathlib import Path


class InvalidPathError(ValueError):
    """Raised when a key, filename, or joined path is unsafe."""


def validate_component(value: str, label: str = "path component") -> str:
    """Return *value* if it is a single, safe path component.

    Rejects empty/whitespace-only values, ``.``/``..``, absolute paths, path
    separators, and NUL bytes.
    """
    if not isinstance(value, str):
        raise InvalidPathError(f"Invalid {label}: expected a string")

    stripped = value.strip()
    if not stripped or stripped in (".", ".."):
        raise InvalidPathError(f"Invalid {label}: {value!r}")
    if "/" in value or "\\" in value:
        raise InvalidPathError(f"Invalid {label} (contains path separator): {value!r}")
    if "\x00" in value:
        raise InvalidPathError(f"Invalid {label} (contains NUL byte): {value!r}")
    if Path(value).is_absolute():
        raise InvalidPathError(f"Invalid {label} (absolute path): {value!r}")

    return value


def validate_key(key: str) -> str:
    """Validate a paper key, which is materialised as a directory name."""
    return validate_component(key, "paper key")


def safe_join(base: Path, *parts: str) -> Path:
    """Join *parts* onto *base* and reject any result outside *base*.

    Nested relative paths (for example ``sub/paper.pdf``) are allowed, but
    every component explicitly containing ``..``, absolute paths, NUL bytes,
    and symlinks resolving outside *base* are rejected.
    """
    base_path = Path(base)
    base_resolved = base_path.resolve()
    candidate = base_path

    if not parts:
        raise InvalidPathError("Empty path")

    for part in parts:
        if not isinstance(part, str) or not part.strip():
            raise InvalidPathError(f"Invalid path component: {part!r}")
        if "\x00" in part:
            raise InvalidPathError("Invalid path component (contains NUL byte)")
        if "\\" in part:
            raise InvalidPathError(f"Invalid path component (contains backslash): {part!r}")
        if Path(part).is_absolute():
            raise InvalidPathError(f"Invalid path component (absolute path): {part!r}")

        for segment in Path(part).parts:
            if segment in (".", ".."):
                raise InvalidPathError(f"Invalid path component (contains {segment!r}): {part!r}")

        candidate = candidate / part

    resolved = candidate.resolve()
    try:
        resolved.relative_to(base_resolved)
    except ValueError as exc:
        raise InvalidPathError(f"Path escapes its base directory: {candidate}") from exc

    if resolved == base_resolved:
        raise InvalidPathError("Path must name a file below its base directory")

    return resolved
