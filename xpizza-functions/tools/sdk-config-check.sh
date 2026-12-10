#!/bin/sh
# Codex #776 P2-3 — the ONE documented way to run tools/sdk-config-check.js (READ-ONLY). Every exit path prints exactly ONE fixed line
# (Codex #779 P2-2); the wrapper's own refusals print the tool's launch_refused line.
# Codex #783 (advisor ruling, 6c — remove the class, don't list variables): node runs in a CLEAN environment, `/usr/bin/env -i` plus an
# explicit allowlist: HOME and GOOGLE_APPLICATION_CREDENTIALS (how sdk-config-set.js adcPath finds the owner's ADC; empty = unset) and a
# fixed PATH of absolute dirs. Nothing else from the caller's environment reaches node (no NODE_OPTIONS, NODE_DEBUG, OPENSSL_CONF,
# SSLKEYLOGFILE, …). Shell builtins and absolute paths only, so a missing or hostile PATH prints nothing but the fixed line.
# Core dumps must be off (a dump taken mid-read would hold the config). Run it in your own terminal:
#   xpizza-functions/tools/sdk-config-check.sh --project xpizza-delivery
REFUSED='compatible: unknown · reason: launch_refused'
[ "$(ulimit -c)" = 0 ] || { echo "$REFUSED"; exit 2; }
case "$0" in */*) HERE="${0%/*}" ;; *) HERE=. ;; esac
cd "$HERE/.." 2>/dev/null || { echo "$REFUSED"; exit 2; }
[ -x /usr/bin/env ] || { echo "$REFUSED"; exit 2; }
NODE=
for d in /opt/homebrew/opt/node@22/bin /opt/homebrew/bin /usr/local/bin /usr/bin; do
  [ -x "$d/node" ] && { NODE="$d/node"; break; }
done
[ -n "$NODE" ] || { echo "$REFUSED"; exit 2; }
exec /usr/bin/env -i HOME="${HOME-}" GOOGLE_APPLICATION_CREDENTIALS="${GOOGLE_APPLICATION_CREDENTIALS-}" PATH=/usr/bin:/bin \
  "$NODE" tools/sdk-config-check.js "$@"
