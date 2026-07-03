#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export NODE_CONFIG_DIR="$ROOT_DIR/config"
export PATH="$ROOT_DIR/.local/bin:$PATH"
export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
export ELECTRON_BUILDER_BINARIES_MIRROR="${ELECTRON_BUILDER_BINARIES_MIRROR:-https://npmmirror.com/mirrors/electron-builder-binaries/}"

cd "$ROOT_DIR"
"$ROOT_DIR/scripts/prepare-win-ffmpeg.sh"
npm run build:admin
npm run prepare:admin-static

cd "$ROOT_DIR/packages/server-app"
npm run dist:win
