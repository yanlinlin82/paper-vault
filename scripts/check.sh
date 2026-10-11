#!/bin/sh
# Run linting, type-checking, and unit tests (backend + frontend).
set -e

uv run ruff check backend
uv run pytest
cd frontend && npx tsc --noEmit && npx vitest run
