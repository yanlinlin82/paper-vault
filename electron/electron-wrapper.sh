#!/usr/bin/env bash
# Development/fallback launcher for Paper Vault. The desktop entry does not use
# this script: it runs the installed copy in ~/.local/opt/paper-vault/paper-vault
# (installed by scripts/install-built.sh).
#
#  1. If an unpacked build exists (out/*/paper-vault), run it.
#  2. Otherwise, if an AppImage exists in release/, run the newest one.
#  3. Otherwise, start the development app with `npm start`.
#
# Usage: ./electron-wrapper.sh

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

# Prefer the current Forge output.
EXECUTABLE=""
for candidate in "$PROJECT_DIR"/out/*/paper-vault; do
  if [ -x "$candidate" ]; then
    EXECUTABLE="$candidate"
  fi
done

# Fall back to the newest legacy AppImage.  A plain `ls | head` fails under
# `set -euo pipefail` when no match exists, which skipped the dev fallback.
if [ -z "$EXECUTABLE" ]; then
  for candidate in "$PROJECT_DIR"/release/Paper\ Vault-*.AppImage; do
    [ -x "$candidate" ] || continue
    if [ -z "$EXECUTABLE" ] || [ "$candidate" -nt "$EXECUTABLE" ]; then
      EXECUTABLE="$candidate"
    fi
  done
fi

if [ -n "$EXECUTABLE" ]; then
  exec "$EXECUTABLE"
fi

cd "$PROJECT_DIR"
exec npm start
