#!/bin/sh
# Run linting and type-checking.
set -e

uv run ruff check src tests
cd frontend && npx tsc --noEmit
