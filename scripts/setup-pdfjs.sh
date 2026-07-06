#!/bin/bash
set -e

# Download and extract pdf.js distribution for the web viewer.
# Usage: bash scripts/setup-pdfjs.sh

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

info() { echo -e "${GREEN}[INFO]${NC} $1"; }
warn() { echo -e "${YELLOW}[WARN]${NC} $1"; }
error() { echo -e "${RED}[ERROR]${NC} $1"; }

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR_DIR="$PROJECT_DIR/frontend/public/vendor"
PDFJS_DIR="$VENDOR_DIR/pdfjs"
INJECT_DIR="$PDFJS_DIR/inject"

check_dependencies() {
  for cmd in curl jq unzip; do
    if ! command -v "$cmd" &> /dev/null; then
      error "$cmd not installed"
      exit 1
    fi
  done
}

get_latest_version() {
  local response
  response=$(curl -s "https://api.github.com/repos/mozilla/pdf.js/releases/latest")
  local version
  version=$(echo "$response" | jq -r '.tag_name')
  local download_url
  download_url=$(echo "$response" | jq -r '.assets[] | select(.name | contains("pdfjs-") and endswith("-dist.zip")) | .browser_download_url' | head -1)

  if [ -z "$version" ] || [ "$version" = "null" ] || [ -z "$download_url" ]; then
    error "Cannot get version information from GitHub API"
    exit 1
  fi

  echo "$version|$download_url"
}

download_and_extract() {
  local version="$1"
  local download_url="$2"
  local filename="$VENDOR_DIR/pdfjs-${version}.zip"

  mkdir -p "$VENDOR_DIR" "$INJECT_DIR"

  if ! curl -L -C - -o "$filename" "$download_url"; then
    error "Download failed"
    exit 1
  fi
  info "Downloaded to: $filename"

  # Remove existing pdfjs dir and extract fresh
  rm -rf "$PDFJS_DIR/build" "$PDFJS_DIR/web" "$PDFJS_DIR/LICENSE"
  mkdir -p "$PDFJS_DIR" "$INJECT_DIR"

  if ! unzip -q -o "$filename" -d "$PDFJS_DIR"; then
    error "Unzip failed"
    exit 1
  fi
  info "Extracted to: $PDFJS_DIR"

  # Remove the downloaded zip
  rm -f "$filename"
}

main() {
  info "Setting up pdf.js web viewer..."

  check_dependencies

  local version_info
  version_info=$(get_latest_version)
  local new_version
  new_version=$(echo "$version_info" | cut -d'|' -f1)
  local download_url
  download_url=$(echo "$version_info" | cut -d'|' -f2)

  info "Latest version: $new_version"

  download_and_extract "$new_version" "$download_url"

  info "Setup complete!"
  info "pdf.js files are at: $PDFJS_DIR"
  info "Run 'cd frontend/pdf-enhancer && npm run build' to build the inject script."
}

main "$@"
