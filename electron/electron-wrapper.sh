#!/usr/bin/env bash
# Wrapper script to launch Paper Vault from a .desktop file.
# Adjust PROJECT_DIR to the absolute path of your paper-vault checkout.
#
# Usage: ./electron-wrapper.sh

set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

cd "$PROJECT_DIR"

exec npx electron .
