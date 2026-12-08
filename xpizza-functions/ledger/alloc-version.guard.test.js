'use strict';
// PAYOUTS S8b-L (advisor 12-04, rule 4): THE alloc-snapshot version is asked ONLY through ledger/alloc-snapshot.js allocVersionKnown.
// No other file compares an allocation snapshot's `v` to a number literal (`alloc.v !== 1`, `snap.v === 2`, …) — so a version bump is
// a one-line change in the owning module and no reader can silently refuse (or accept) a version on its own.
// Run: node ledger/alloc-version.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OWNER = 'ledger/alloc-snapshot.js';
// the allocation snapshot's names: `alloc` / `ledgerSnap` anywhere; the generic `snap` / `snapshot` only in ledger/ and payouts/ (elsewhere
// they name other records, e.g. the catalog's issued snapshot)
const cmp = (names) => new RegExp(`\\b(?:${names})\\??\\.v\\s*[!=]==?\\s*\\d|\\d\\s*[!=]==?\\s*(?:${names})\\??\\.v\\b`);
const EVERYWHERE = cmp('alloc|ledgerSnap'); const IN_LEDGER = cmp('alloc|ledgerSnap|snap|snapshot');

const files = execFileSync('git', ['ls-files', '*.js'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
  .filter((f) => f !== OWNER && !/\.test\.js$/.test(f));
const hits = [];
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n');
  const re = /^(ledger|payouts)\//.test(f) ? IN_LEDGER : EVERYWHERE;
  src.forEach((line, i) => { if (re.test(line)) hits.push(`${f}:${i + 1}`); });
}
assert.deepStrictEqual(hits, [], `🔴 ALLOC-VERSION: compare the snapshot version ONLY through allocVersionKnown (${OWNER}): ${hits.join(', ')}`);
console.log(`  ✓ 1 no file outside ${OWNER} compares an allocation snapshot's v to a literal (${files.length} files)`);

// the predicate itself: v1 and v2 are known, anything else is not
const LA = require('./alloc-snapshot');
assert.deepStrictEqual([1, 2, 3, 0, '1', null, undefined].map(LA.allocVersionKnown), [true, true, false, false, false, false, false], '🔴 ALLOC-VERSION: the known versions are exactly 1 and 2');
assert.strictEqual(LA.ALLOC_V, 2, '🔴 ALLOC-VERSION: snapshotOf writes v2');
console.log('  ✓ 2 allocVersionKnown: exactly v1 and v2; snapshotOf writes v2');
console.log('\nalloc-version.guard: OK (2)');
