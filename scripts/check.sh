#!/bin/sh
# Run linting, type-checking, and frontend unit tests.
set -e

uv run ruff check backend
cd frontend && npx tsc --noEmit && npx vitest run
