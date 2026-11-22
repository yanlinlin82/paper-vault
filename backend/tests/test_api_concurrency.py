"""Regression tests for blocking endpoints running off the event loop."""

from __future__ import annotations

import inspect

from paper_vault import file_routes


def test_blocking_upload_endpoints_use_threadpool() -> None:
    # FastAPI runs sync def endpoints in its threadpool.  These handlers do
    # PDF parsing and network I/O, so they must not be async def.
    assert not inspect.iscoroutinefunction(file_routes.upload_file)
    assert not inspect.iscoroutinefunction(file_routes.import_pdf_paper)
