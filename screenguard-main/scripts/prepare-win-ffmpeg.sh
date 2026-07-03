#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="$ROOT_DIR/.local/win32-x64/ffmpeg.exe"
TARBALL_DIR="$ROOT_DIR/.local/downloads"
PACKAGE="@ffmpeg-installer/win32-x64@4.1.0"

if [[ -f "$TARGET" ]]; then
  echo "windows ffmpeg ready: $TARGET"
  exit 0
fi

mkdir -p "$(dirname "$TARGET")" "$TARBALL_DIR"
TARBALL_NAME="$(npm pack "$PACKAGE" --pack-destination "$TARBALL_DIR" | tail -1)"
TARBALL="$TARBALL_DIR/$TARBALL_NAME"
TMP_DIR="$TARBALL_DIR/ffmpeg-win32-x64"
rm -rf "$TMP_DIR"
mkdir -p "$TMP_DIR"
tar -xzf "$TARBALL" -C "$TMP_DIR" package/ffmpeg.exe
cp "$TMP_DIR/package/ffmpeg.exe" "$TARGET"
rm -rf "$TMP_DIR"
file "$TARGET" || true
