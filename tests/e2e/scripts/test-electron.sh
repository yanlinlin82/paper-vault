#!/bin/sh
# End-to-end test for the packaged Electron app.
#
# Prerequisites:
#   - A packaged build: `npm run package` on Linux produces
#     out/Paper Vault-linux-x64/paper-vault.  A legacy release/*.AppImage
#     (from an older electron-builder toolchain) is also accepted.
#   - Python dependencies available to the packaged backend.
#
# What it does:
#   1. Finds a packaged executable (out/*/paper-vault, else release/*.AppImage)
#   2. Creates an isolated temporary data directory with test data
#   3. Launches the app with PAPER_VAULT_DATA_DIR set to the temp dir
#   4. Runs Playwright Electron tests against the app
#   5. Cleans up
#
# This script currently supports Linux.  On macOS/Windows the packaged app
# path differs.
set -eu

PROJECT_ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$PROJECT_ROOT"

# ── Parse flags ──────────────────────────────────────────────────────
KEEP_DATA=0
PLAYWRIGHT_ARGS=""
for arg in "$@"; do
  case "$arg" in
    --keep-data) KEEP_DATA=1 ;;
    *) PLAYWRIGHT_ARGS="$PLAYWRIGHT_ARGS $arg" ;;
  esac
done

# ── Find the packaged executable ────────────────────────────────────
EXECUTABLE=""
for candidate in "$PROJECT_ROOT"/out/*/paper-vault; do
  if [ -x "$candidate" ]; then
    EXECUTABLE="$candidate"
  fi
done
if [ -z "$EXECUTABLE" ]; then
  for candidate in "$PROJECT_ROOT"/release/*.AppImage; do
    if [ -x "$candidate" ]; then
      EXECUTABLE="$candidate"
    fi
  done
fi
if [ -z "$EXECUTABLE" ]; then
  echo "[test-electron] ERROR: no packaged executable found." >&2
  echo "[test-electron] Run 'npm run package' first (expects out/*/paper-vault)." >&2
  exit 1
fi
echo "[test-electron] Using executable: $EXECUTABLE"

# ── Create isolated data directory ──────────────────────────────────
DATA_DIR="$(mktemp -d /tmp/paper-vault-e2e-electron-XXXXXXXX)"
echo "[test-electron] Isolated data dir: $DATA_DIR"

# Seed test data
"$PROJECT_ROOT/tests/e2e/fixtures/seed-data.sh" "$DATA_DIR"

# ── Run Playwright Electron tests ───────────────────────────────────
echo "[test-electron] Running Playwright tests..."
set +e
E2E_EXECUTABLE="$EXECUTABLE" \
E2E_DATA_DIR="$DATA_DIR" \
E2E_ELECTRON="1" \
  npx playwright test --config=tests/e2e/playwright.config.ts tests/e2e/electron/ \
    $PLAYWRIGHT_ARGS
EXIT_CODE=$?
set -e

# ── Cleanup ─────────────────────────────────────────────────────────
if [ "$KEEP_DATA" -eq 1 ]; then
  echo "[test-electron] Keeping data dir: $DATA_DIR"
else
  echo "[test-electron] Removing data dir: $DATA_DIR"
  rm -rf "$DATA_DIR"
fi

echo "[test-electron] Done (exit code: $EXIT_CODE)"
exit "$EXIT_CODE"
