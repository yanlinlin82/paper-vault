#!/bin/sh
# Remove build and output artifacts.
#
# Resolve the project root first: the rm targets are relative paths, and
# running this script from another directory would delete unrelated dirs.
set -eu

cd "$(dirname "$0")/.."
rm -rf frontend/dist electron/out release out
