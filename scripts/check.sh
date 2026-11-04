#!/bin/sh
# Run linting, type-checking, and unit tests (backend + frontend + pdf-enhancer).
#
# E2E is opt-in because it needs a prebuilt AppImage and a display:
#   CHECK_E2E=1 sh scripts/check.sh
set -e

uv run ruff check backend
uv run pytest
(cd frontend && npx tsc --noEmit && npx vitest run)
(cd frontend/pdf-enhancer && npx tsc --noEmit && npx vitest run)

if [ "${CHECK_E2E:-0}" = "1" ]; then
  npm run test:e2e
fi
