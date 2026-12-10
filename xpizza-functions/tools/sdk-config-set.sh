#!/bin/sh
# PLAN-capp-S1-admission r4 §2.4.0 — the ONE documented way to run tools/sdk-config-set.js: refuses while core dumps are on (a dump
# taken mid-write would hold the config), then runs the tool with NO extra Node flags. Run it in your own terminal.
[ "$(ulimit -c)" = 0 ] || { echo 'core dumps are on: run ulimit -c 0 first' >&2; exit 2; }
cd "$(dirname "$0")/.." || exit 2
exec node tools/sdk-config-set.js
