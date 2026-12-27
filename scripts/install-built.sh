#!/usr/bin/env bash
# Install the packaged build in out/ to ~/.local/opt/paper-vault with an atomic swap.
#
# - Source: out/Paper Vault-linux-x64/ (produced by `npm run make`).
# - Target: ~/.local/opt/paper-vault; the previous install is kept at
#   ~/.local/opt/paper-vault.prev for rollback.
# - The new tree is copied to a temp sibling and renamed into place, so a failed
#   copy or swap leaves the previous install intact.
# - Refreshes ~/.local/share/applications/paper-vault.desktop to launch the installed copy.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SOURCE_DIR="${PROJECT_DIR}/out/Paper Vault-linux-x64"
INSTALL_ROOT="${HOME}/.local/opt"
INSTALL_DIR="${INSTALL_ROOT}/paper-vault"
PREV_DIR="${INSTALL_ROOT}/paper-vault.prev"
DESKTOP_DIR="${HOME}/.local/share/applications"
DESKTOP_FILE="${DESKTOP_DIR}/paper-vault.desktop"

fail() {
    printf 'install-built: %s\n' "$*" >&2
    exit 1
}

[ -d "$SOURCE_DIR" ] || fail "source build missing: $SOURCE_DIR (run npm run make first)"
[ -x "${SOURCE_DIR}/paper-vault" ] || fail "source build has no executable paper-vault: ${SOURCE_DIR}/paper-vault"

# Refuse to swap while the installed copy is running: Electron lazily reads
# resources, so replacing the tree under a live process can mix old and new files.
if [ -d "$INSTALL_DIR" ]; then
    for proc in /proc/[0-9]*; do
        [ -r "${proc}/exe" ] || continue
        exe="$(readlink -f "${proc}/exe" 2>/dev/null || true)"
        if [ "$exe" = "${INSTALL_DIR}/paper-vault" ]; then
            fail "installed Paper Vault is running (pid ${proc##*/}); quit it before installing"
        fi
    done
fi

mkdir -p "$INSTALL_ROOT"
TMP_DIR="$(mktemp -d "${INSTALL_ROOT}/.paper-vault.new.XXXXXX")"
cleanup() {
    if [ -n "${TMP_DIR:-}" ] && [ -d "$TMP_DIR" ]; then
        rm -rf "$TMP_DIR"
    fi
}
trap cleanup EXIT

cp -a "${SOURCE_DIR}/." "${TMP_DIR}/"
[ -x "${TMP_DIR}/paper-vault" ] || fail "copied executable is missing or not executable: ${TMP_DIR}/paper-vault"

if [ -e "$INSTALL_DIR" ]; then
    rm -rf "$PREV_DIR"
    mv "$INSTALL_DIR" "$PREV_DIR"
fi

if ! mv "$TMP_DIR" "$INSTALL_DIR"; then
    if [ -d "$PREV_DIR" ] && [ ! -e "$INSTALL_DIR" ]; then
        mv "$PREV_DIR" "$INSTALL_DIR" || true
    fi
    fail "could not replace ${INSTALL_DIR}; previous install restored"
fi
TMP_DIR=""

mkdir -p "$DESKTOP_DIR"
cat > "$DESKTOP_FILE" << EOF
[Desktop Entry]
Name=Paper Vault
Comment=File-based reference manager for researchers
Exec="${INSTALL_DIR}/paper-vault"
Icon="${INSTALL_DIR}/resources/assets/icon.svg"
Terminal=false
Type=Application
Categories=Office;Education;Utility;
StartupWMClass=paper-vault
EOF

echo "Installed: ${INSTALL_DIR}"
if [ -d "$PREV_DIR" ]; then
    echo "Previous:  ${PREV_DIR}"
fi
