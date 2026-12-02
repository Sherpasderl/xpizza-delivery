'use strict';
// ENVÍO RESTAURANT LIMIT (PLAN-envio-restaurant-limit-r5) — the wiring guard for tools/envlim-module-inverse.js: the inverse returns each owned file to its BASE
// byte-for-byte; a byte inside a hunk, a duplicated hunk and a byte outside every hunk are each caught; an unowned file passes
// through; the edits are same-line only. Run: node envlim-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyEnvlimModule } = require('./tools/envlim-module-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
assert.deepStrictEqual([...FILES].sort(), ['delivery/delivery-pricing.js', 'delivery/delivery-wire.js', 'delivery/pricing-admin-core.js', 'delivery/zone-resume.js', 'hosted-charge-flow.js', 'index.js', 'pixelpay-hosted-charge.js'], 'the owned files');
// files OLDER layers pin byte-for-byte take same-line edits only; the envío modules this slice owns (the writer, the resume guard) may grow
const SAME_LINE = new Set(['delivery/delivery-pricing.js', 'delivery/delivery-wire.js', 'hosted-charge-flow.js', 'index.js', 'pixelpay-hosted-charge.js']);
for (const f of FILES) {
  const src = require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/mrr-module-inverse').unapplyMrrModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/confirmretire-module-inverse').unapplyConfirmRetireModule(f, require('./tools/s1srv-module-inverse').unapplyS1srvModule(f, require('./tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/statscmp-module-inverse').unapplyStatsCmpModule(f, require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/salesmulti-module-inverse').unapplySalesMultiModule(f, require('./tools/d4-intake-inverse').unapplyD4Module(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8'))))))))))))))))))));   // the NEWEST layer: the file on disk; train asm7 (2e): confirmOnlinePayment's retirement (1721f5d1, disjoint index.js hunks) merged beside this lane is peeled at the read; D4 (5e63f584, newest) peeled first; train/portal-structure (5f): S1-server's s1srv (disjoint index.js hunks) merged beside this lane is peeled innermost
  const b = execFileSync('git', ['show', `${BASE}:xpizza-functions/${f}`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
  assert.notStrictEqual(src, b, `non-vacuity: ${f} differs from ${BASE}`);
  assert.strictEqual(unapplyEnvlimModule(f, src), b, `🔴 ${f} minus the envlim hunks is not ${BASE}:${f}`);
  if (SAME_LINE.has(f)) assert.strictEqual(src.split('\n').length, b.split('\n').length, `🔴 ${f}: same-line edits only (no line added or moved)`);
  for (const h of HUNKS.filter((x) => x.file === f)) {
    const k = h.now.search(/[A-Za-z]/);
    assert.throws(() => unapplyEnvlimModule(f, src.replace(h.now, h.now.slice(0, k) + '#' + h.now.slice(k + 1))), /occurs 0 times/, `${f}: a byte inside a hunk`);
    assert.throws(() => unapplyEnvlimModule(f, src + h.now), /occurs 2 times/, `${f}: a duplicated hunk`);
  }
  assert.notStrictEqual(unapplyEnvlimModule(f, '\n' + src), b, `${f}: a byte OUTSIDE every hunk survives`);
}
assert.strictEqual(unapplyEnvlimModule('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
ok(`${FILES.length} files → ${BASE} byte-for-byte, same-line where older layers pin; inside / duplicate / outside caught (${HUNKS.length} hunks); unowned passes`);
// the portal fold of index.js carries every index.js hunk exactly once (the guards that read the fold peel this layer)
const fold = require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', require('./tools/portal-split').foldPortalSplit()))));   // marketing price (5f, the newest layer; its hunks overlap two envlim hunks) peeled first
for (const h of HUNKS.filter((x) => x.file === 'index.js')) assert.strictEqual(fold.split(h.now).length - 1, 1, 'an index.js hunk survives the portal fold exactly once');
ok('the portal fold carries each index.js hunk exactly once');
// the frozen order forms (rule 40): no byte under either form directory differs from the base, and both pages hash as pinned
{
  const crypto = require('crypto');
  const REPO = path.join(__dirname, '..');
  execFileSync('git', ['diff', '--quiet', BASE, '--', 'la-musa-orders/', 'xpizza-orders/'], { cwd: REPO });   // throws on any difference
  const PIN = { 'la-musa-orders/index.html': 'deb044a541371af7335fd0d66fe959b2706ad572cc6a92f25c97ac773ad7c0f1', 'xpizza-orders/index.html': 'ebc5df6667b3c2953d6f8b01ed2b290278eed2e982da8e4ed34ea43a8b6e6226' };
  for (const [f, h] of Object.entries(PIN)) assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(path.join(REPO, f))).digest('hex'), h, `🔴 ${f} changed (rule 40: the forms are frozen)`);
  ok('the two frozen order forms are byte-identical to the base (git diff + sha256 pins)');
}
console.log(`\nenvlim-wiring.guard: OK (${n})`);
