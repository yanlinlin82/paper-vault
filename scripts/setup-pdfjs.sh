#!/bin/bash
set -e

# Install the pinned pdf.js distribution for the web viewer.
#
# PDFJS_VERSION / PDFJS_SHA256 below are the tracked source of truth for the
# pdf.js version (the vendor tree itself is gitignored). Move them to a newer
# release with: bash scripts/upgrade-pdfjs.sh
#
# Usage: bash scripts/setup-pdfjs.sh [--force]
#   --force  Re-download even when the pinned version is already installed.

PDFJS_VERSION="6.4.299"
PDFJS_SHA256="f2245eb7ef3f674c872fe568a177bfec15874f5c034613e55d8e307f93ebd86d"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

info() { echo -e "${GREEN}[INFO]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
error() { echo -e "${RED}[ERROR]${NC} $1"; }

# GNU sed accepts -i alone; BSD/macOS sed requires an (empty) backup suffix.
sed_in_place() {
  if sed --version >/dev/null 2>&1; then
    sed -i "$@"
  else
    sed -i '' "$@"
  fi
}

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR_DIR="$PROJECT_DIR/frontend/public/vendor"
PDFJS_DIR="$VENDOR_DIR/pdfjs"
INJECT_DIR="$PDFJS_DIR/inject"

PDFJS_ARCHIVE="pdfjs-${PDFJS_VERSION}-dist.zip"
PDFJS_URL="https://github.com/mozilla/pdf.js/releases/download/v${PDFJS_VERSION}/${PDFJS_ARCHIVE}"

FORCE=0

check_dependencies() {
  for cmd in curl unzip; do
    if ! command -v "$cmd" &> /dev/null; then
      error "$cmd not installed"
      exit 1
    fi
  done
  if ! command -v sha256sum &> /dev/null && ! command -v shasum &> /dev/null; then
    error "neither sha256sum nor shasum is installed"
    exit 1
  fi
}

sha256_of() {
  if command -v sha256sum &> /dev/null; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

# Version embedded in the installed build, e.g. `version = "6.4.299"`.
installed_version() {
  local build="$PDFJS_DIR/build/pdf.mjs"
  if [ ! -f "$build" ]; then
    return 1
  fi
  sed -n 's/.*version = "\([0-9][0-9.]*\)".*/\1/p' "$build" | head -n 1
}

is_installed() {
  [ "$FORCE" -eq 0 ] || return 1
  [ -f "$PDFJS_DIR/web/viewer.html" ] || return 1
  [ "$(installed_version)" = "$PDFJS_VERSION" ]
}

download_and_extract() {
  local archive_path="$VENDOR_DIR/$PDFJS_ARCHIVE"
  local actual_sha

  mkdir -p "$VENDOR_DIR" "$INJECT_DIR"

  if ! curl -L -f --retry 2 -o "$archive_path" "$PDFJS_URL"; then
    error "Download failed: $PDFJS_URL"
    exit 1
  fi
  info "Downloaded $PDFJS_ARCHIVE"

  actual_sha="$(sha256_of "$archive_path")"
  if [ "$actual_sha" != "$PDFJS_SHA256" ]; then
    error "Checksum mismatch for $PDFJS_ARCHIVE"
    error "  expected: $PDFJS_SHA256"
    error "  actual:   $actual_sha"
    rm -f "$archive_path"
    exit 1
  fi
  info "Verified SHA-256: $actual_sha"

  # Remove existing pdfjs dir and extract fresh
  rm -rf "$PDFJS_DIR/build" "$PDFJS_DIR/web" "$PDFJS_DIR/LICENSE"
  mkdir -p "$PDFJS_DIR" "$INJECT_DIR"

  if ! unzip -q -o "$archive_path" -d "$PDFJS_DIR"; then
    error "Unzip failed"
    exit 1
  fi
  info "Extracted to: $PDFJS_DIR"

  patch_viewer_csp

  # Remove the downloaded zip
  rm -f "$archive_path"
}

# pdf.js 6 ships a CSP meta tag (5.x had none) with `style-src 'self'`, which
# blocks the inline <style> elements this app injects into the viewer (toolbar
# button hiding and highlight overlays). The Electron session CSP already
# allows inline styles, so relax style-src only and keep the rest strict.
patch_viewer_csp() {
  local viewer_html="$PDFJS_DIR/web/viewer.html"

  if grep -q "style-src 'self' 'unsafe-inline';" "$viewer_html"; then
    info "Viewer CSP already allows inline styles"
    return
  fi
  if ! grep -q "style-src 'self';" "$viewer_html"; then
    error "Unexpected viewer.html CSP; cannot relax style-src"
    exit 1
  fi

  sed_in_place "s/style-src 'self';/style-src 'self' 'unsafe-inline';/" "$viewer_html"
  info "Relaxed viewer CSP style-src for injected styles"
}

parse_args() {
  case "$1" in
    "")
      ;;
    --force)
      FORCE=1
      ;;
    *)
      error "Unknown argument: $1"
      echo "Usage: bash scripts/setup-pdfjs.sh [--force]" >&2
      exit 1
      ;;
  esac
}

main() {
  parse_args "${1:-}"
  info "Setting up pdf.js web viewer (pinned version: $PDFJS_VERSION)..."
  check_dependencies

  if is_installed; then
    info "pdf.js $PDFJS_VERSION is already installed"
    patch_viewer_csp
  else
    download_and_extract
  fi

  info "Setup complete!"
  info "pdf.js files are at: $PDFJS_DIR"
  info "Run 'cd frontend/pdf-enhancer && npm run build' to build the inject script."
}

main "$@"
