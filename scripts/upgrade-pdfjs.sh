#!/bin/bash
set -e

# Upgrade pdf.js to the latest stable release.
#
# Rewrites the pinned version and SHA-256 in scripts/setup-pdfjs.sh, installs
# that release, rebuilds the injected enhancer bundle and refreshes the
# backend copy used by packaged builds. The vendor tree itself stays untracked
# (.gitignore), so the pin is the reviewable record of the version in use.
#
# Usage: bash scripts/upgrade-pdfjs.sh [--force] [--no-sync]
#   --force    Reinstall even when the pinned version is already the latest.
#   --no-sync  Skip the enhancer rebuild / backend sync (install only).

RELEASES_API="https://api.github.com/repos/mozilla/pdf.js/releases/latest"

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

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SETUP_SCRIPT="$SCRIPT_DIR/setup-pdfjs.sh"
VENDOR_DIR="$SCRIPT_DIR/../frontend/public/vendor/pdfjs"

FORCE=0
NO_SYNC=0
LATEST_VERSION=""
LATEST_SHA=""

check_dependencies() {
  for cmd in curl jq; do
    if ! command -v "$cmd" &> /dev/null; then
      error "$cmd not installed"
      exit 1
    fi
  done
  if [ ! -f "$SETUP_SCRIPT" ]; then
    error "Missing $SETUP_SCRIPT"
    exit 1
  fi
}

# Latest stable release: tag, stability flags and the dist zip's SHA-256.
fetch_latest_release() {
  local response tag draft prerelease digest

  if ! response="$(curl -sS -f "$RELEASES_API")"; then
    error "Cannot query the GitHub releases API (network or rate limit?)"
    exit 1
  fi

  tag="$(printf '%s' "$response" | jq -r '.tag_name // empty')"
  # `//` treats false as falsy, so stringify the stability flags first.
  draft="$(printf '%s' "$response" | jq -r '.draft | tostring')"
  prerelease="$(printf '%s' "$response" | jq -r '.prerelease | tostring')"

  if [ -z "$tag" ]; then
    error "No tag_name in the releases API response"
    exit 1
  fi
  if [ "$draft" != "false" ] || [ "$prerelease" != "false" ]; then
    error "Latest release is not stable (draft=$draft prerelease=$prerelease)"
    exit 1
  fi

  LATEST_VERSION="${tag#v}"
  if ! [[ "$LATEST_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    error "Unexpected release tag: $tag"
    exit 1
  fi

  digest="$(printf '%s' "$response" | jq -r --arg name "pdfjs-${LATEST_VERSION}-dist.zip" \
    '.assets[] | select(.name == $name) | .digest // empty')"
  if [ -z "$digest" ]; then
    error "Release asset pdfjs-${LATEST_VERSION}-dist.zip has no SHA-256 digest"
    exit 1
  fi
  LATEST_SHA="${digest#sha256:}"
  if ! [[ "$LATEST_SHA" =~ ^[0-9a-f]{64}$ ]]; then
    error "Unexpected digest for pdfjs-${LATEST_VERSION}-dist.zip: $digest"
    exit 1
  fi
}

read_pin() {
  sed -n "s/^$1=\"\\(.*\\)\"\$/\1/p" "$SETUP_SCRIPT" | head -n 1
}

write_pin() {
  local name="$1"
  local value="$2"
  sed_in_place "s|^$name=.*$|$name=\"$value\"|" "$SETUP_SCRIPT"
  if [ "$(read_pin "$name")" != "$value" ]; then
    error "Failed to update $name in $SETUP_SCRIPT"
    exit 1
  fi
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --force)
        FORCE=1
        ;;
      --no-sync)
        NO_SYNC=1
        ;;
      *)
        error "Unknown argument: $1"
        echo "Usage: bash scripts/upgrade-pdfjs.sh [--force] [--no-sync]" >&2
        exit 1
        ;;
    esac
    shift
  done
}

verify_installed() {
  local build="$VENDOR_DIR/build/pdf.mjs"
  if [ ! -f "$build" ] || ! grep -q "version = \"$LATEST_VERSION\"" "$build"; then
    error "Installed pdf.js does not report version $LATEST_VERSION"
    exit 1
  fi
  info "Installed pdf.js $LATEST_VERSION"
}

main() {
  parse_args "$@"
  check_dependencies

  info "Querying the latest stable pdf.js release..."
  fetch_latest_release

  local pinned_version pinned_sha
  pinned_version="$(read_pin PDFJS_VERSION)"
  pinned_sha="$(read_pin PDFJS_SHA256)"
  if [ -z "$pinned_version" ] || [ -z "$pinned_sha" ]; then
    error "Cannot read the pinned version from $SETUP_SCRIPT"
    exit 1
  fi

  info "Latest stable: $LATEST_VERSION"
  info "Pinned:        $pinned_version"

  if [ "$LATEST_VERSION" = "$pinned_version" ] && [ "$LATEST_SHA" = "$pinned_sha" ] && [ "$FORCE" -eq 0 ]; then
    info "Already at the latest stable release; nothing to do."
    info "Use --force to reinstall $pinned_version."
    return
  fi

  write_pin PDFJS_VERSION "$LATEST_VERSION"
  write_pin PDFJS_SHA256 "$LATEST_SHA"
  info "Updated the pin in scripts/setup-pdfjs.sh"

  if [ "$FORCE" -eq 1 ]; then
    bash "$SETUP_SCRIPT" --force
  else
    bash "$SETUP_SCRIPT"
  fi
  verify_installed

  if [ "$NO_SYNC" -eq 0 ]; then
    sh "$SCRIPT_DIR/prepare-pdfjs.sh" --package
  else
    warn "Skipped the enhancer rebuild and backend sync (--no-sync)"
  fi

  info "Upgrade complete: pdf.js $LATEST_VERSION (sha256 $LATEST_SHA)"
  info "Review the pin change with: git --no-pager diff scripts/setup-pdfjs.sh"
}

main "$@"
