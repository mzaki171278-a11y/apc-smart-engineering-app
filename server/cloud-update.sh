#!/bin/bash
# Nightly: downloads the program from the address in /etc/apc-source and installs it when it changed. The data is never touched.
set -euo pipefail
URL=$(cat /etc/apc-source); D=$(mktemp -d); trap 'rm -rf "$D"' EXIT
curl -fsSL --retry 3 "$URL" | tar -xz -C "$D" --strip-components=1
[ -f "$D/server/server.js" ] && [ -f "$D/app/index.html" ] || { echo "The download is not the program; nothing changed."; exit 1; }
NEW=$(cd "$D" && find app server -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum)
[ "$NEW" = "$(cat /var/lib/apc-version 2>/dev/null || true)" ] && { echo "Already up to date."; exit 0; }
bash "$D/server/cloud-setup.sh"
