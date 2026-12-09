#!/bin/sh
# Codex #776 P2-3 — the ONE documented way to run tools/sdk-config-check.js (READ-ONLY): refuses while core dumps are on (a dump
# taken mid-read would hold the config), then runs the tool with NO extra Node flags. Run it in your own terminal:
#   xpizza-functions/tools/sdk-config-check.sh --project xpizza-delivery
[ "$(ulimit -c)" = 0 ] || { echo 'core dumps are on: run ulimit -c 0 first' >&2; exit 2; }
cd "$(dirname "$0")/.." || exit 2
exec node tools/sdk-config-check.js "$@"
