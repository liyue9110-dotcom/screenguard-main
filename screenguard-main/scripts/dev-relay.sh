#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export NODE_CONFIG_DIR="$ROOT_DIR/config"

cd "$ROOT_DIR/packages/relay-server"
npm run dev
