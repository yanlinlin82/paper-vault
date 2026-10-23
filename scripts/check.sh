#!/bin/sh
# Run linting, type-checking, and unit tests (backend + frontend + pdf-enhancer).
set -e

uv run ruff check backend
uv run pytest
(cd frontend && npx tsc --noEmit && npx vitest run)
(cd frontend/pdf-enhancer && npx tsc --noEmit && npx vitest run)
