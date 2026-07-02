#!/bin/sh
# End-to-end test for the built web frontend.
#
# Prerequisites:
#   - frontend/dist/ exists (run "npm run build:web" first)
#   - Python dependencies are installed (run "uv sync --extra server")
#
# What it does:
#   1. Creates an isolated temporary data directory with test data
#   2. Starts the Python FastAPI backend pointing to that directory
#   3. Starts a static file server + API proxy for the frontend dist
#   4. Runs Playwright tests against the server
#   5. Cleans up (kills servers, removes temp data)
#
# Pass --keep-data to leave the temp directory for debugging.
set -e

PROJECT_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$PROJECT_ROOT"

# ── Parse flags ──────────────────────────────────────────────────────
KEEP_DATA=0
for arg in "$@"; do
  case "$arg" in
    --keep-data) KEEP_DATA=1 ;;
  esac
done

# ── Check prerequisites ──────────────────────────────────────────────
FRONTEND_DIST="$PROJECT_ROOT/frontend/dist"
if [ ! -f "$FRONTEND_DIST/index.html" ]; then
  echo "[test-web] ERROR: frontend/dist/index.html not found. Run 'npm run build:web' first."
  exit 1
fi

# ── Create isolated data directory ──────────────────────────────────
DATA_DIR="$(mktemp -d /tmp/paper-vault-e2e-web-XXXXXXXX)"
echo "[test-web] Isolated data dir: $DATA_DIR"

# Seed test data
"$PROJECT_ROOT/tests/e2e/fixtures/seed-data.sh" "$DATA_DIR"

# ── Find a free port for the Python backend ────────────────────────
find_free_port() {
  python3 -c "
import socket
s = socket.socket()
s.bind(('127.0.0.1', 0))
print(s.getsockname()[1])
s.close()
"
}
API_PORT="$(find_free_port)"
echo "[test-web] API port: $API_PORT"

# ── Find a free port for the frontend server ────────────────────────
FE_PORT="$(find_free_port)"
echo "[test-web] Frontend port: $FE_PORT"

# ── Start Python backend ────────────────────────────────────────────
echo "[test-web] Starting Python backend..."
PAPER_VAULT_DATA_DIR="$DATA_DIR" PAPER_VAULT_LOCAL_DATA_DIR="$DATA_DIR" \
  uv run --extra server uvicorn paper_vault.api:app \
    --host 127.0.0.1 --port "$API_PORT" --log-level error &
API_PID=$!

# Wait for the API to be ready
echo "[test-web] Waiting for API at 127.0.0.1:${API_PORT}/api/config..."
for i in $(seq 1 30); do
  if curl -s "http://127.0.0.1:${API_PORT}/api/config" > /dev/null 2>&1; then
    echo "[test-web] API ready after ${i}s"
    break
  fi
  if [ "$i" -eq 30 ]; then
    echo "[test-web] ERROR: API failed to start"
    kill "$API_PID" 2>/dev/null || true
    rm -rf "$DATA_DIR"
    exit 1
  fi
  sleep 1
done

# ── Start frontend server ───────────────────────────────────────────
echo "[test-web] Starting frontend server..."
node "$PROJECT_ROOT/tests/e2e/scripts/serve-web.mjs" \
  --frontend-dir "$FRONTEND_DIST" \
  --api-target "http://127.0.0.1:${API_PORT}" \
  --port "$FE_PORT" &
FE_PID=$!
sleep 1

# ── Run Playwright tests ────────────────────────────────────────────
echo "[test-web] Running Playwright tests..."

# Use system Chromium if available (no need to download browser binaries)
CHROMIUM_PATH="$(command -v chromium || true)"

# Filter out flags consumed by this script (not playwright)
FILTERED_ARGS=
for arg in "$@"; do
  case "$arg" in
    --keep-data) ;;
    *) FILTERED_ARGS="$FILTERED_ARGS $arg" ;;
  esac
done

PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="${CHROMIUM_PATH}" \
E2E_BASE_URL="http://127.0.0.1:${FE_PORT}" \
E2E_DATA_DIR="$DATA_DIR" \
  npx playwright test --config=tests/e2e/playwright.config.ts tests/e2e/web/ $FILTERED_ARGS
EXIT_CODE=$?

# ── Cleanup ─────────────────────────────────────────────────────────
echo "[test-web] Stopping servers..."
kill "$FE_PID" 2>/dev/null || true
kill "$API_PID" 2>/dev/null || true
wait "$FE_PID" 2>/dev/null || true
wait "$API_PID" 2>/dev/null || true

if [ "$KEEP_DATA" -eq 1 ]; then
  echo "[test-web] Keeping data dir: $DATA_DIR"
else
  echo "[test-web] Removing data dir: $DATA_DIR"
  rm -rf "$DATA_DIR"
fi

echo "[test-web] Done (exit code: $EXIT_CODE)"
exit "$EXIT_CODE"
