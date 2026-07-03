#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"

cd "$ROOT_DIR/packages/admin-web"
npm run dev -- --host 0.0.0.0 --port 5173
