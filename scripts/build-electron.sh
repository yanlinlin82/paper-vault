#!/bin/sh
# Build the Electron app: compile TypeScript, build frontend, then package.
set -e

tsc -p electron/tsconfig.json
npm --prefix frontend run build
VERSION="$(node scripts/sync-version.js)"
npx electron-builder --config.extraMetadata.version="$VERSION"
