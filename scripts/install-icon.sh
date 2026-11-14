#!/usr/bin/env bash
# Install paper-vault.desktop to ~/.local/share/applications/
# with absolute paths resolved from the project root.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DEST="${HOME}/.local/share/applications/paper-vault.desktop"

mkdir -p "${HOME}/.local/share/applications"

cat > "${DEST}" << EOF
[Desktop Entry]
Name=Paper Vault
Comment=File-based reference manager for researchers
Exec="${PROJECT_DIR}/electron/electron-wrapper.sh"
Icon=${PROJECT_DIR}/assets/icon.svg
Terminal=false
Type=Application
Categories=Office;Education;Utility;
StartupWMClass=paper-vault
EOF

echo "Installed desktop entry to ${DEST}"
