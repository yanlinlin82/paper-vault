#!/bin/sh
# Prepare pdf.js vendor assets for dev runs and packaged builds.
#
# Dev (`npm start`, via the prestart hook) only needs the injected enhancer
# bundle under frontend/public/vendor/pdfjs/inject/.
#
# Packaging (`npm run make` / `npm run package`, via scripts/forge.sh) also
# needs the whole pdf.js tree under backend/paper_vault/static/vendor/pdfjs/:
# the packaged renderer is loaded from file:// and requests the viewer from the
# Python backend over HTTP. That copy is generated here, never edited by hand.
#
# Usage: sh scripts/prepare-pdfjs.sh [--package]

set -e

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
FRONTEND_VENDOR="$PROJECT_DIR/frontend/public/vendor/pdfjs"
BACKEND_VENDOR="$PROJECT_DIR/backend/paper_vault/static/vendor/pdfjs"

cd "$PROJECT_DIR"

# Fail loudly instead of letting the iframe 404 and hang on "Loading PDF...".
if [ ! -f "$FRONTEND_VENDOR/web/viewer.html" ]; then
    echo "[ERROR] pdf.js is not installed at $FRONTEND_VENDOR" >&2
    echo "        Run 'bash scripts/setup-pdfjs.sh' first." >&2
    exit 1
fi

# Always rebuild: the iframe injects this bundle at runtime, so a stale copy
# silently changes behavior (missing zoom sync, or no initialize at all).
npm run build:pdf-enhancer

if [ "$1" = "--package" ]; then
    # Regenerate instead of merging so removed files do not linger.
    rm -rf "$BACKEND_VENDOR"
    mkdir -p "$(dirname "$BACKEND_VENDOR")"
    cp -R "$FRONTEND_VENDOR" "$BACKEND_VENDOR"
    echo "[INFO] Synced pdf.js assets to $BACKEND_VENDOR"
fi
