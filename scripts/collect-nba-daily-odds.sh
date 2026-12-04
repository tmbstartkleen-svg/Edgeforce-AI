#!/usr/bin/env sh
set -eu

if [ "$#" -ne 1 ] || [ "$1" != "--use-one-credit" ]; then
  printf '%s\n' 'Usage: npm run odds:collect-nba -- --use-one-credit' >&2
  printf '%s\n' 'Uses THE_ODDS_API_KEY and the configured PostgreSQL connection.' >&2
  exit 2
fi

build_dir="$(mktemp -d "${TMPDIR:-/tmp}/edgeforce-nba-odds.XXXXXX")"
trap 'rm -rf "$build_dir"' EXIT

./node_modules/.bin/tsc --strict --skipLibCheck --esModuleInterop \
  --target es2022 --module commonjs --outDir "$build_dir" scripts/collect-nba-daily-odds.ts
printf '%s\n' '{"type":"commonjs"}' > "$build_dir/package.json"
NODE_PATH="$PWD/node_modules" node "$build_dir/scripts/collect-nba-daily-odds.js"
