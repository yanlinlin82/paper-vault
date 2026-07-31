"""Shared pytest fixtures.

Sets PAPER_VAULT_DATA_DIR before ``paper_vault.api`` is imported, so the
module-level DATA_DIR never points at the user's real XDG data directory.
API tests currently mock ``get_repo``, but this guards against future tests
that accidentally construct the real repository.
"""

from __future__ import annotations

import os

_TEST_DATA_DIR = "/tmp/paper-vault-test-data"


def pytest_configure() -> None:
    os.environ.setdefault("PAPER_VAULT_DATA_DIR", _TEST_DATA_DIR)
