#!/usr/bin/env bash
# Download the pinned static uv binary into src-tauri resources and check it
# against the checksum recorded here. Re-downloads when the bundled copy is a
# different version. To update: change UV_VERSION and UV_SHA256 together
# (the checksum is published next to each release asset as *.sha256).
set -euo pipefail
UV_VERSION="0.13.16"
UV_SHA256="6705a3fdf9d789910aeb02bcd0b5aa865c62e7a524c5ef997599f263d98ec94c"
ASSET="uv-aarch64-apple-darwin.tar.gz"

DEST="$(cd "$(dirname "$0")/.." && pwd)/src-tauri/resources/uv"
if [[ -x "$DEST/uv" ]] && "$DEST/uv" --version 2>/dev/null | grep -q "^uv ${UV_VERSION} "; then
  echo "uv ${UV_VERSION} already present at $DEST/uv"
  exit 0
fi
mkdir -p "$DEST"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fsSL -o "$TMP/$ASSET" "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${ASSET}"
echo "${UV_SHA256}  $TMP/$ASSET" | shasum -a 256 -c - >/dev/null \
  || { echo "uv download failed its checksum check" >&2; exit 1; }
tar -xzf "$TMP/$ASSET" -C "$TMP"
mv "$TMP"/uv-aarch64-apple-darwin/uv "$DEST/uv"
chmod +x "$DEST/uv"
echo "uv ${UV_VERSION} installed to $DEST/uv"
