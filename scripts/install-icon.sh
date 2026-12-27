#!/usr/bin/env bash
# Refresh paper-vault.desktop to launch the installed app in ~/.local/opt/paper-vault.
# The app itself is installed by scripts/install-built.sh.
set -euo pipefail

INSTALL_DIR="${HOME}/.local/opt/paper-vault"
DEST="${HOME}/.local/share/applications/paper-vault.desktop"

mkdir -p "${HOME}/.local/share/applications"

cat > "${DEST}" << EOF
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

echo "Installed desktop entry to ${DEST}"
