#!/bin/sh
# Wrapper for electron-forge commands (make, package).
#
# electron-forge bootstraps global-agent from the HTTP(S)_PROXY environment
# variables, and global-agent only supports http(s):// proxy URLs. A socks
# proxy in HTTP_PROXY (common on machines behind a SOCKS tunnel) crashes forge
# with "Unsupported `GLOBAL_AGENT.HTTP_PROXY` configuration value".
#
# This wrapper strips non-http(s) proxy variables before launching forge.
# Network fetches that must go through a socks proxy have to be done out of
# band (e.g. `curl --proxy socks5://localhost:1090`), then cached.

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

case "$1" in
    make|package)
        # The packaged app loads pdf.js from the backend's static directory, so
        # build the enhancer bundle and regenerate that copy before packaging.
        sh "$SCRIPT_DIR/prepare-pdfjs.sh" --package
        ;;
esac

for var in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy; do
    eval "value=\${$var:-}"
    case "$value" in
        http://*|https://*)
            # http(s) proxy: keep, global-agent can use it
            ;;
        *)
            unset "$var"
            ;;
    esac
done

exec npx electron-forge "$@"
