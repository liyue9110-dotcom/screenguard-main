#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export NODE_CONFIG_DIR="$ROOT_DIR/config"
export PATH="$ROOT_DIR/.local/bin:$PATH"

cd "$ROOT_DIR/packages/server-app"
npm run dev
