#!/bin/sh
# Codex #776 P2-3 — the ONE documented way to run tools/sdk-config-check.js (READ-ONLY): refuses while core dumps are on (a dump
# taken mid-read would hold the config), then runs the tool with NO extra Node flags. Every exit path prints exactly ONE fixed line
# (Codex #779 P2-2): the wrapper's own refusals print the tool's launch_refused line. Run it in your own terminal:
#   xpizza-functions/tools/sdk-config-check.sh --project xpizza-delivery
# Codex #781: Node's own startup diagnostics (NODE_DEBUG=module, a bad NODE_OPTIONS) print before the tool's guard runs, so the
# diagnostic env is refused HERE, before node starts. The list is sdk-config-set.js UNSAFE.env (the test pins the two equal), plus
# any NODE_* debug / inspect variable. Set at all (even empty) ⇒ refused.
UNSAFE_ENV='NODE_DEBUG NODE_OPTIONS DEBUG GOOGLE_SDK_NODE_LOGGING GAXIOS_DEBUG SSLKEYLOGFILE NODE_V8_COVERAGE GOOGLE_EXTERNAL_ACCOUNT_ALLOW_EXECUTABLES'
for v in $UNSAFE_ENV; do env | grep -q "^$v=" && { echo 'compatible: unknown · reason: launch_refused'; exit 2; }; done
env | grep -qE '^NODE_[A-Z0-9_]*(DEBUG|INSPECT)[A-Z0-9_]*=' && { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
[ "$(ulimit -c)" = 0 ] || { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
cd "$(dirname "$0")/.." 2>/dev/null || { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
command -v node >/dev/null 2>&1 || { echo 'compatible: unknown · reason: launch_refused'; exit 2; }
exec node tools/sdk-config-check.js "$@"
