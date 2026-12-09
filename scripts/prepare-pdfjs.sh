#!/bin/sh
# Prepare pdf.js vendor assets for dev runs and packaged builds.
#
# Dev (`npm start`, via the prestart hook) needs the enhancer bundle under
# frontend/public/vendor/pdfjs/inject/ and a viewer page that loads it.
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

# Load the enhancer (and hide pdf.js's own annotation tools) from the viewer
# page itself. The packaged renderer is a file:// document while the viewer is
# served by the backend over HTTP, so the two are cross-origin and the parent
# cannot reach into the iframe to inject either of them. Loading them here keeps
# one code path for dev and packaged builds. Idempotent.
patch_viewer_page() {
    viewer="$FRONTEND_VENDOR/web/viewer.html"
    if grep -q "pdf-enhancer.iife.js" "$viewer"; then
        return 0
    fi

    snippet="$(mktemp)"
    patched="$(mktemp)"
    trap 'rm -f "$snippet" "$patched"' EXIT

    cat > "$snippet" <<'HTML'
  <!-- Loaded here rather than injected by the parent: in packaged builds the
       renderer is file:// and this page is served over HTTP, so the parent
       cannot reach into this cross-origin document. -->
  <style>
    #editorHighlight,
    #editorHighlightButton,
    #editorFreeText,
    #editorFreeTextButton,
    #editorInk,
    #editorInkButton,
    #editorStamp,
    #editorStampButton,
    #editorModeButtons,
    #editorModeSeparator,
    #secondaryOpenFile,
    #viewBookmark {
      display: none !important;
    }
  </style>
  <script src="../inject/pdf-enhancer.iife.js"></script>
HTML

    awk -v snippet="$snippet" '
        /<\/head>/ && !done {
            while ((getline line < snippet) > 0) print line
            close(snippet)
            done = 1
        }
        { print }
    ' "$viewer" > "$patched"

    if ! grep -q "pdf-enhancer.iife.js" "$patched"; then
        echo "[ERROR] Could not add the enhancer to $viewer" >&2
        exit 1
    fi
    cat "$patched" > "$viewer"
    echo "[INFO] viewer.html now loads pdf-enhancer itself"
}

# Always rebuild: a stale bundle silently changes behavior (missing zoom sync,
# or no initialize at all).
npm run build:pdf-enhancer

patch_viewer_page

if [ "$1" = "--package" ]; then
    # Regenerate instead of merging so removed files do not linger.
    rm -rf "$BACKEND_VENDOR"
    mkdir -p "$(dirname "$BACKEND_VENDOR")"
    cp -R "$FRONTEND_VENDOR" "$BACKEND_VENDOR"
    echo "[INFO] Synced pdf.js assets to $BACKEND_VENDOR"
fi
