#!/bin/sh
# Remove build and output artifacts.
set -e

rm -rf frontend/dist electron/out release out
