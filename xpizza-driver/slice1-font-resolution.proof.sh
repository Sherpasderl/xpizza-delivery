#!/usr/bin/env bash
# slice1-font-resolution.proof.sh — MUTANT proof that slice1-font-resolution.test.js (Figtree linked-css
# model, slice 5) is load-bearing. Each mutation reintroduces a retired font anti-pattern and must turn
# the test RED:
#   1) re-add a Google Fonts css2 <link>            -> checks 1/2 RED (no remote font request)
#   2) add an inline @font-face in index.html        -> check 5 RED (faces live in figtree-fonts.css)
#   3) reintroduce a retired family literal           -> check 9 RED (one typeface everywhere)
#   4) drop the figtree-fonts.css <link>              -> check 3 RED (the css must be linked)
#
# Reversible: index.html is backed up and restored via a trap; no git stash/checkout (uncommitted work is
# never touched). Run: bash slice1-font-resolution.proof.sh  (exit 0 = every expectation held)

set -u
cd "$(dirname "$0")"
TEST=(node slice1-font-resolution.test.js)
TMP="$(mktemp -d)"
cp index.html "$TMP/index.html.bak"
restore() { cp "$TMP/index.html.bak" index.html; }
cleanup() { restore; rm -rf "$TMP"; }
trap cleanup EXIT

fail=0
run_test() { "${TEST[@]}" >/dev/null 2>&1; echo $?; }

# Insert TEXT immediately after the first occurrence of ANCHOR (exact string match), via node.
insert_after() {
  node -e 'const fs=require("fs");const[,f,a,t]=process.argv;const s=fs.readFileSync(f,"utf8");
    if(!s.includes(a)){console.error("ANCHOR NOT FOUND: "+a);process.exit(3);}
    fs.writeFileSync(f,s.replace(a,a+"\n"+t));' "$@"
}
# Delete the first line containing ANCHOR (exact string match), via node.
del_line() {
  node -e 'const fs=require("fs");const[,f,a]=process.argv;const s=fs.readFileSync(f,"utf8");
    if(!s.includes(a)){console.error("ANCHOR NOT FOUND: "+a);process.exit(3);}
    fs.writeFileSync(f,s.replace(a+"\n","").replace(a,""));' "$@"
}
expect() { # $1=label $2=GREEN|RED $3=exit
  if { [ "$2" = GREEN ] && [ "$3" -eq 0 ]; } || { [ "$2" = RED ] && [ "$3" -ne 0 ]; }; then
    echo "PASS  [$2]  $1  (test exit=$3)"; else echo "FAIL  [expected $2]  $1  (test exit=$3)"; fail=1; fi
}

CSS_LINK='<link rel="stylesheet" href="./figtree-fonts.css">'
STYLE_OPEN='<style>'
CDN_LINK='<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500&display=swap" rel="stylesheet">'
INLINE_FACE='@font-face { font-family:'"'"'Figtree'"'"'; src:url("fonts-figtree/figtree-latin.8330490a01.woff2") format("woff2"); }'
RETIRED_RULE='.mutant-probe { font-family: '"'"'Red Hat Display'"'"', sans-serif; }'

echo "== slice-1 font-resolution: Figtree linked-css mutant proof =="
restore; expect "clean (Figtree linked-css model)"                 GREEN "$(run_test)"
restore; insert_after index.html "$CSS_LINK" "$CDN_LINK";   expect "re-added a Google Fonts css2 <link>"   RED "$(run_test)"
restore; insert_after index.html "$STYLE_OPEN" "$INLINE_FACE"; expect "added an inline @font-face"          RED "$(run_test)"
restore; insert_after index.html "$STYLE_OPEN" "$RETIRED_RULE"; expect "reintroduced a retired family literal" RED "$(run_test)"
restore; del_line index.html "$CSS_LINK";                   expect "dropped the figtree-fonts.css <link>"  RED "$(run_test)"
restore

echo "== $([ "$fail" -eq 0 ] && echo 'ALL EXPECTATIONS HELD' || echo 'SOME EXPECTATIONS FAILED') =="
exit "$fail"
