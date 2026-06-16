#!/usr/bin/env bash
# Wrapper to launch Paper Vault.
#
#  1. If an AppImage exists in release/, run the latest one.
#  2. Otherwise, run npm run dev:electron (development mode).
#
# Usage: ./electron-wrapper.sh

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Find the latest AppImage in release/
LATEST_APPIMAGE=$(ls -t "$PROJECT_DIR"/release/Paper\ Vault-*.AppImage 2>/dev/null | head -n1)

if [ -n "$LATEST_APPIMAGE" ] && [ -x "$LATEST_APPIMAGE" ]; then
  exec "$LATEST_APPIMAGE"
fi

# Fallback: development mode
cd "$PROJECT_DIR"
exec npx electron .
