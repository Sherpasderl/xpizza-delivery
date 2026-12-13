'use strict';
// MERIT (PLAN-5f-merit-rebase r4 §A / r5) — three static pins over the WHOLE tree:
//   MR-ONE-WRITER  merit/current and merit/run_lease are WRITTEN only by merit/nightly.js (the one serialized writer); merit/level-read.js
//                  only reads merit/current; merit_rewards (r4 §1) is written only by the nightly; anything else naming them is a test.
//   MR-SCHED-PIN   meritNightly's options from source: 05:30 HN, maxInstances 1, concurrency 1, retryCount 0, timeoutSeconds × 1000 < the
//                  run lease TTL, and 05:30 ≥ each producer's start + its timeoutSeconds (rollupDailyStats, publishRatingAggregates).
//   TODO-3A-PRODUCER (advisor 11-23, condition 2) the hand-seeded month-ratings input — RETIRED in the merit group (M0): 3a's producer
//                  writes the tally; ZERO sites may remain, always (no hand-built month-ratings input comes back).
// Run: node merit/merit-release.guard.test.js   ·   MERIT_RELEASE=1 node merit/merit-release.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const N = require('./nightly');
const FN = path.join(__dirname, '..'); const ROOT = path.join(FN, '..');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const SKIP = new Set(['node_modules', '.git', 'coverage', 'D4c-grill']);
function walk(d, out = []) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else if (/\.(m?js|cjs|json|html)$/.test(e.name)) out.push(p);
  }
  return out;
}
const FILES = walk(ROOT).map((p) => [path.relative(ROOT, p), fs.readFileSync(p, 'utf8')]);
const isTestName = (rel) => /\.test\.m?js$|(^|\/)test\/|\.guard\.test\.js$|tools\/mutation-sweep\.mutants\.json$/.test(rel);   // + the mutant catalogue (test infra)
// TEST INFRA whose name the pattern above cannot see (portal-ui 12-13): each entry is PROVEN test infra below — no shipped (non-test)
// code or page imports it — so the list can never hide a writer. An entry absent from this tree is skipped (it lives on its lane's branch).
const TEST_INFRA = Object.freeze({
  'xpizza-portal/anuncio-real-world.mjs': 'the portal Anuncio suites\' world builder: seeds the REAL nightly\'s doc into an in-memory test world',
});
const isTest = (rel) => isTestName(rel) || Object.prototype.hasOwnProperty.call(TEST_INFRA, rel);
for (const infra of Object.keys(TEST_INFRA)) {
  if (!FILES.some(([rel]) => rel === infra)) continue;
  const base = path.basename(infra).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ref = new RegExp(`['"\`][^'"\`\\n]*\\b${base}['"\`]`);
  const shipped = FILES.filter(([rel, src]) => rel !== infra && /\.(m?js|cjs|html)$/.test(rel) && !isTestName(rel) && !Object.prototype.hasOwnProperty.call(TEST_INFRA, rel) && ref.test(src)).map(([rel]) => rel);
  assert.deepStrictEqual(shipped, [], `🔴 MR-TEST-INFRA: ${infra} is listed as test infra but shipped code imports it: ${shipped.join(', ')}`);
}

// ── MR-ONE-WRITER ──
for (const key of ['merit/current', 'merit/run_lease', 'LEASE_PATH', 'merit_rewards']) {
  const sites = FILES.filter(([rel, src]) => src.includes(key) && !isTest(rel) && rel !== 'xpizza-functions/database.rules.json').map(([rel]) => rel).sort();   // not the gitignored sync:rules copy of the canonical rules
  const allowed = key === 'merit/current' ? ['xpizza-functions/merit/level-read.js', 'xpizza-functions/merit/nightly.js']
    : key === 'merit_rewards' ? ['xpizza-functions/merit/nightly.js', 'xpizza-functions/merit/rewards-serve.js', 'xpizza-functions/merit/rewards.js', 'xpizza-reference/database.rules.json',
      'xpizza-reference/f2-narrow/N-full.rules.json', 'xpizza-reference/f2-narrow/N-human.rules.json']   // + the two GENERATED narrow copies of the canonical rules (tools/f2-narrow-rules.js; .write false); r4 §1: the nightly writes it; rewards.js documents its shape; rewards-serve only READS it (the directory, §4); the rules grant Central's read, no client write (test:merit-rules)
    : ['xpizza-functions/merit/nightly.js'];
  assert.deepStrictEqual(sites, allowed, `🔴 MR-ONE-WRITER: ${key} is named outside its owners: ${sites.join(', ')}`);
}
const readSrc = fs.readFileSync(path.join(__dirname, 'level-read.js'), 'utf8');
assert.ok(!/\.(set|update|transaction|push|remove)\(/.test(readSrc), '🔴 MR-ONE-WRITER: level-read.js must never write');
assert.ok(!/\.(set|update|transaction|push|remove)\(/.test(fs.readFileSync(path.join(__dirname, 'rewards-serve.js'), 'utf8')), '🔴 MR-ONE-WRITER: rewards-serve.js must never write');
ok('merit/current + merit/run_lease are written only by merit/nightly.js; level-read only reads (whole tree)');

// ── MR-SCHED-PIN ──
const fnSrc = fs.readFileSync(path.join(__dirname, 'functions.js'), 'utf8');
const m = fnSrc.match(/exports\.meritNightly = onSchedule\(\s*(?:\/\/[^\n]*\n\s*)*(\{[^}]*\})/);
assert.ok(m, '🔴 MR-SCHED-PIN: meritNightly options not found');
const opt = (k) => { const x = m[1].match(new RegExp(`${k}: ('([^']*)'|\\d+)`)); return x ? (x[2] !== undefined ? x[2] : Number(x[1])) : undefined; };
assert.deepStrictEqual([opt('schedule'), opt('timeZone'), opt('maxInstances'), opt('concurrency'), opt('retryCount')], ['30 5 * * *', 'America/Tegucigalpa', 1, 1, 0], `🔴 MR-SCHED-PIN: ${m[1]}`);
assert.ok(opt('timeoutSeconds') * 1000 < N.LEASE_TTL_MS, '🔴 MR-SCHED-PIN: the lease TTL must exceed the timeout');
const IDX = fs.readFileSync(path.join(FN, 'index.js'), 'utf8');
const minuteOf = (cron) => { const [mi, h] = cron.split(' ').map(Number); return h * 60 + mi; };
for (const name of ['rollupDailyStats', 'publishRatingAggregates']) {
  const pm = IDX.match(new RegExp(`exports\\.${name} = onSchedule\\(\\s*\\{([^}]*)\\}`));
  assert.ok(pm, `🔴 MR-SCHED-PIN: ${name} not found in index.js`);
  const sched = pm[1].match(/schedule: '([^']*)'/)[1]; const to = Number(pm[1].match(/timeoutSeconds: (\d+)/)[1]);
  assert.ok(minuteOf(opt('schedule')) * 60 >= minuteOf(sched) * 60 + to, `🔴 MR-SCHED-PIN: 05:30 is not after ${name} (${sched} + ${to} s)`);
}
ok('meritNightly: 05:30 HN after both producers\' windows; maxInstances 1, concurrency 1, retryCount 0; lease TTL > timeout');

// ── TODO-3A-PRODUCER ──
const TOKEN = 'TODO-3A-PRODUCER';
const tok = FILES.filter(([rel, src]) => src.includes(TOKEN) && rel !== 'xpizza-functions/merit/merit-release.guard.test.js').map(([rel]) => rel).sort();
assert.deepStrictEqual(tok, [], `🔴 TODO-3A-PRODUCER: hand-built month-ratings inputs remain: ${tok.join(', ')} — re-point at 3a's producer`);
ok('no TODO-3A-PRODUCER site remains (the month tally is the REAL producer\'s)');
console.log(`\nmerit-release.guard: OK (${n})`);
