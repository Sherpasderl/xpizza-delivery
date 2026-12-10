#!/bin/sh
# Codex #776 P2-3 — the ONE documented way to run tools/sdk-config-check.js (READ-ONLY): refuses while core dumps are on (a dump
# taken mid-read would hold the config), then runs the tool with NO extra Node flags. Every exit path prints exactly ONE fixed line
# (Codex #779 P2-2): the wrapper's own refusals print the tool's launch_refused line. Run it in your own terminal:
#   xpizza-functions/tools/sdk-config-check.sh --project xpizza-delivery
[ "$(ulimit -c)" = 0 ] || { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
cd "$(dirname "$0")/.." 2>/dev/null || { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
command -v node >/dev/null 2>&1 || { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
exec node tools/sdk-config-check.js "$@"
