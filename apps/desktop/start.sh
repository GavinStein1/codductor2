#!/usr/bin/env bash
# Builds the desktop app and starts it. Extra arguments go to Electron.
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "pnpm not found on PATH." >&2
  exit 1
fi

echo "Installing dependencies..."
(cd ../.. && pnpm install --frozen-lockfile)

echo "Building..."
node build.mjs

echo "Starting..."
exec node_modules/.bin/electron . "$@"
