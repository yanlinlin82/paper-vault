#!/bin/sh
# Start the web service via Docker Compose for development.
set -e

mkdir -p "$HOME/.local/share/paper-vault"
mkdir -p "$HOME/.config/paper-vault"

CONFIG="$HOME/.config/paper-vault/config.json"
[ -f "$CONFIG" ] || echo '{}' > "$CONFIG"

export DATA_DIR="$HOME/.local/share/paper-vault"
export CONFIG_FILE="$CONFIG"
export MY_UID="$(id -u)"
export MY_GID="$(id -g)"

docker compose up --build
