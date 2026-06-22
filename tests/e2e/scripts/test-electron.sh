#!/bin/sh
# End-to-end test for the built Electron app.
#
# Prerequisites:
#   - Electron has been built (run "npm run build:electron"), producing
#     an AppImage in release/ (Linux) / dmg (macOS) / nsis (Windows).
#   - Python dependencies are available (uv sync --extra server)
#
# What it does:
#   1. Finds the latest AppImage in release/
#   2. Creates an isolated temporary data directory with test data
#   3. Launches the AppImage with PAPER_VAULT_DATA_DIR set to the temp dir
#   4. Runs Playwright Electron tests against the app
#   5. Cleans up
#
# This script currently supports Linux (AppImage).  On macOS/Windows the
# packaged app path would differ.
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

# ── Find the latest AppImage ────────────────────────────────────────
APPIMAGE="$(ls -t "$PROJECT_ROOT/release/"*".AppImage" 2>/dev/null | head -1)"
if [ -z "$APPIMAGE" ]; then
  echo "[test-electron] ERROR: No AppImage found in release/. Run 'npm run build:electron' first."
  exit 1
fi
echo "[test-electron] Using AppImage: $APPIMAGE"

# ── Create isolated data directory ──────────────────────────────────
DATA_DIR="$(mktemp -d /tmp/paper-vault-e2e-electron-XXXXXXXX)"
echo "[test-electron] Isolated data dir: $DATA_DIR"

# Seed test data
"$PROJECT_ROOT/tests/e2e/fixtures/seed-data.sh" "$DATA_DIR"

# ── Run Playwright Electron tests ───────────────────────────────────
echo "[test-electron] Running Playwright tests..."
E2E_APPIMAGE="$APPIMAGE" \
E2E_DATA_DIR="$DATA_DIR" \
E2E_ELECTRON="1" \
  npx playwright test --config=tests/e2e/playwright.config.ts tests/e2e/electron/ \
    "$@"
EXIT_CODE=$?

# ── Cleanup ─────────────────────────────────────────────────────────
if [ "$KEEP_DATA" -eq 1 ]; then
  echo "[test-electron] Keeping data dir: $DATA_DIR"
else
  echo "[test-electron] Removing data dir: $DATA_DIR"
  rm -rf "$DATA_DIR"
fi

echo "[test-electron] Done (exit code: $EXIT_CODE)"
exit "$EXIT_CODE"
