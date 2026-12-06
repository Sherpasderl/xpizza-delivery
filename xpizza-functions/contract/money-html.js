/* money-html.js — the WHOLE-FILE html money lock (money-freeze, owner decision 2026-12-06; Codex #689 final).
 *
 * WHY WHOLE-FILE, LITERALLY: three rounds of SELECTION each missed an edge. Region hashing (#676/#678/#683) missed
 * money spread outside money-named markers and code glued to a marker line. Then element-structure PARSING (#689)
 * still leaked: executable code and styling route past a parser-based selector through HTML attributes (onclick=,
 * style=), <link rel=stylesheet>, <iframe srcdoc>, <template>/<noscript> wrapping, the external-src basename, MIME
 * aliases, <script type=importmap>, and <style media/type> attributes. Every parser is a selector, and every selector
 * leaves an edge. The owner's ruling, taken literally: stop selecting ENTIRELY. Raw-byte sha256 of the ENTIRE file —
 * no parse, no AST, no normalization, nothing to classify and so nothing to bypass. ANY byte change — a whitespace-only
 * edit included — flips the hash. A re-pin rides each driver change's normal review; the later slice that extracts
 * index.html money into pure modules cuts that cost.
 *
 * SCOPE: every tracked *.html under xpizza-driver/ — the html the native www mirror ships into the Capacitor app. The
 * mirror copies the web driver tree's html byte-identical and the native project is external to this repo, so the
 * tracked driver html IS the shipped set. The list is DERIVED from git, never hand-maintained: a new driver .html is
 * auto-covered and forces a re-pin; a removed one trips the set check. pay-rate.js and the 5 money JS modules are
 * hashed by money-files.js / the C vendored-sha, not here.
 *
 * FAIL CLOSED: zero html files discovered (the glob/git broke) or a tracked html missing on disk is a guard-integrity
 * problem, never a silent empty pass.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const DRV = path.join(__dirname, '..', '..', 'xpizza-driver');
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Every tracked *.html under xpizza-driver/, derived from git (same pattern as money-files.js's module scan) — not a
// hand list that can go stale. git ls-files is byte-exact and ignores untracked scratch files.
function htmlFiles() {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: DRV }).toString('utf8').trim();
  // -z: NUL-delimited and names VERBATIM (git does not octal-quote non-ASCII / special names, which a plain
  // `ls-files` would — e.g. ganancias-año.html). Split on NUL, NO trimming, so a name is matched byte-exact.
  return execFileSync('git', ['ls-files', '-z', 'xpizza-driver/'], { cwd: repo, maxBuffer: 64 * 1024 * 1024 })
    .toString('utf8').split('\u0000').filter(Boolean)
    .filter((p) => /\.html$/.test(p))
    .map((p) => p.replace(/^xpizza-driver\//, ''))
    .sort();
}

function buildMoneyHtmlLock() {
  const names = htmlFiles();
  const files = {};
  const problems = [];
  for (const name of names) {
    const p = path.join(DRV, name);
    if (!fs.existsSync(p)) { problems.push(`tracked driver html missing on disk (deleted/renamed?): ${name}`); continue; }
    files[name] = sha256(fs.readFileSync(p));   // raw bytes, WHOLE FILE — no parse, no normalization
  }
  if (names.length === 0) problems.push('no *.html discovered under xpizza-driver/ — the html glob/git broke (fail closed)');
  return { files, count: names.length, problems };
}

module.exports = { buildMoneyHtmlLock, htmlFiles };

if (require.main === module) {
  const r = buildMoneyHtmlLock();
  console.log(JSON.stringify({ count: r.count, files: r.files, problems: r.problems }, null, 2));
}
