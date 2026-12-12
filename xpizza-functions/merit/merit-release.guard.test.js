'use strict';
// MERIT (PLAN-5f-merit-rebase r4 §A / r5) — three static pins over the WHOLE tree:
//   MR-ONE-WRITER  merit/current and merit/run_lease are WRITTEN only by merit/nightly.js (the one serialized writer); merit/level-read.js
//                  only reads merit/current; anything else naming them is a test.
//   MR-SCHED-PIN   meritNightly's options from source: 05:30 HN, maxInstances 1, concurrency 1, retryCount 0, timeoutSeconds × 1000 < the
//                  run lease TTL, and 05:30 ≥ each producer's start + its timeoutSeconds (rollupDailyStats, publishRatingAggregates).
//   TODO-3A-PRODUCER (advisor 11-23, condition 2) the hand-seeded month-ratings input: in the chain the token's sites are pinned (no new
//                  hand-built input sneaks in); with MERIT_RELEASE=1 (the release train runs it so) ZERO sites may remain.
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
const isTest = (rel) => /\.test\.m?js$|(^|\/)test\/|\.guard\.test\.js$/.test(rel);

// ── MR-ONE-WRITER ──
for (const key of ['merit/current', 'merit/run_lease', 'LEASE_PATH']) {
  const sites = FILES.filter(([rel, src]) => src.includes(key) && !isTest(rel)).map(([rel]) => rel).sort();
  const allowed = key === 'merit/current' ? ['xpizza-functions/merit/level-read.js', 'xpizza-functions/merit/nightly.js'] : ['xpizza-functions/merit/nightly.js'];
  assert.deepStrictEqual(sites, allowed, `🔴 MR-ONE-WRITER: ${key} is named outside its owners: ${sites.join(', ')}`);
}
const readSrc = fs.readFileSync(path.join(__dirname, 'level-read.js'), 'utf8');
assert.ok(!/\.(set|update|transaction|push|remove)\(/.test(readSrc), '🔴 MR-ONE-WRITER: level-read.js must never write');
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
if (process.env.MERIT_RELEASE === '1') {
  assert.deepStrictEqual(tok, [], `🔴 TODO-3A-PRODUCER: hand-built month-ratings inputs remain at the release tip: ${tok.join(', ')} — re-point at 3a's producer`);
  ok('RELEASE: no TODO-3A-PRODUCER site remains');
} else {
  assert.deepStrictEqual(tok, ['xpizza-functions/merit/merit-flow.test.js', 'xpizza-functions/test/_merit-seed.js'], `🔴 TODO-3A-PRODUCER: the token's sites changed: ${tok.join(', ')}`);
  ok(`TODO-3A-PRODUCER pinned to ${tok.length} test sites (the release train runs MERIT_RELEASE=1 ⇒ zero required)`);
}
console.log(`\nmerit-release.guard: OK (${n})`);
