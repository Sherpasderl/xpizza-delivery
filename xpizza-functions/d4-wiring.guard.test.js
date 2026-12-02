'use strict';
// D4 — the in-app card payment server (PLAN-sdk-d4-r11 §A7) — the wiring guard for tools/d4-intake-inverse.js: the inverse returns
// each owned file to its BASE byte-for-byte; a byte inside a hunk, a duplicated hunk and a byte outside every hunk are each caught;
// an unowned file passes through; and the layer is registered INNERMOST at every raw read that composes the older layers (the
// 711ee39f precedent), so no historical byte-pin chain reads a D4 byte. D4's hunks are multi-line (an inserted function), so
// there is no same-line rule here. Run: node d4-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyD4Module } = require('./tools/d4-intake-inverse');
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
assert.strictEqual(BASE, 'fda8f0ed', 'D4-WIRING: the base is the train commit D4 merged onto');   // train asm7 (2e): the inverse was REGENERATED against the post-Envío train tip (was 53edc481, D4's branch point)
assert.deepStrictEqual([...FILES].sort(), ['catalog/charge-inputs.js', 'index.js', 'pixelpay-hosted-charge.js', 'rewards-reserve.js'], 'D4-WIRING: the owned files');
for (const f of FILES) {
  const disk = require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule(f, require('./tools/privacy-module-inverse').unapplyPrivacyModule(f, fs.readFileSync(path.join(__dirname, f), 'utf8')));   // fix/privacy-gaps-5f: the newest layer peels first, on the raw read
  const src = require('./tools/s1srv-module-inverse').unapplyS1srvModule(f, require('./tools/memberreads-module-inverse').unapplyMemberReadsModule(f, require('./tools/s2bext-module-inverse').unapplyS2bextModule(f, require('./tools/s4sect-module-inverse').unapplyS4sectModule(f, require('./tools/mktprice-module-inverse').unapplyMktPriceModule(f, require('./tools/audience-module-inverse').unapplyAudienceModule(f, require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module(f, require('./tools/dirwire-module-inverse').unapplyDirwireModule(f, require('./tools/cpark-module-inverse').unapplyCparkModule(f, require('./tools/ratt-module-inverse').unapplyRattModule(f, require('./tools/psweep-module-inverse').unapplyPsweepModule(f, require('./tools/bdisc-module-inverse').unapplyBdiscModule(f, /* #10 + bulk «Descartar» (5f, asm15): newer per-site layers, disjoint; peeled right after the raw read */ disk))))))))))));   // marketing price (5f, the newest layer) peeled on the raw read; train/portal-structure (5f): S2b's s2bext (merge 4) then S1-server's s1srv (disjoint index.js hunks), merged beside this lane, are peeled innermost
  const b = execFileSync('git', ['show', `${BASE}:xpizza-functions/${f}`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 27 });
  assert.notStrictEqual(src, b, `D4-WIRING: non-vacuity: ${f} differs from ${BASE}`);
  assert.strictEqual(unapplyD4Module(f, src), b, `D4-WIRING: 🔴 ${f} minus the D4 hunks is not ${BASE}:${f}`);
  for (const h of HUNKS.filter((x) => x.file === f)) {
    const k = h.now.search(/[A-Za-z]/);
    assert.throws(() => unapplyD4Module(f, src.replace(h.now, h.now.slice(0, k) + '#' + h.now.slice(k + 1))), /occurs 0 times/, `D4-WIRING: ${f}: a byte inside a hunk`);
    assert.throws(() => unapplyD4Module(f, src + h.now), /occurs 2 times/, `D4-WIRING: ${f}: a duplicated hunk`);
  }
  assert.notStrictEqual(unapplyD4Module(f, '\n' + src), b, `D4-WIRING: ${f}: a byte OUTSIDE every hunk survives`);
}
assert.strictEqual(unapplyD4Module('tb-unowned.js', 'x\n'), 'x\n', 'D4-WIRING: an unowned file passes through');
ok(`${FILES.length} file(s) → ${BASE} byte-for-byte; inside / duplicate / outside caught (${HUNKS.length} hunks); unowned passes`);
// the portal fold of index.js carries every D4 index.js hunk exactly once (the guards that read the fold peel this layer)
{
  const fold = require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', require('./tools/portal-split').foldPortalSplit()))));   // marketing price (5f): its runGate hunk overlaps a D4 hunk — the newer layer peeled first
  for (const h of HUNKS.filter((x) => x.file === 'index.js')) assert.strictEqual(fold.split(h.now).length - 1, 1, `D4-WIRING: an index.js hunk survives the portal fold exactly once (${h.now.slice(0, 80)})`);
  ok('the portal fold carries each D4 index.js hunk exactly once');
}
// registration: every raw-read site that composes the previous innermost layer (dpao) composes D4 INSIDE it, at the same site
{
  const files = execFileSync('git', ['ls-files', '*.js'], { cwd: __dirname, encoding: 'utf8' }).split('\n').filter(Boolean);
  const DPAO = /require\('[./]*(?:tools\/)?dpao-module-inverse'\)\.unapplyDpaoModule\(/g;
  // train asm7 (2e): the lanes merged between dpao and D4 (kdsnames, secfp, confirmretire, zones, envlim) sit between the two
  // layers — any run of whole inverse calls may separate them, but the D4 call must still be the innermost one
  const PAIR = /require\('[./]*(?:tools\/)?dpao-module-inverse'\)\.unapplyDpaoModule\([^,]+, (?:require\('[./]*(?:tools\/)?[a-z0-9-]+-inverse'\)\.unapply\w+\([^,(]+, )*require\('[./]*(?:tools\/)?d4-intake-inverse'\)\.unapplyD4Module\(/g;
  let sites = 0;
  for (const f of files) {
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const a = (s.match(DPAO) || []).length; const p = (s.match(PAIR) || []).length;
    assert.strictEqual(p, a, `D4-WIRING: ${f}: ${a - p} raw read(s) compose dpao WITHOUT the D4 layer innermost`);
    sites += a;
  }
  assert.ok(sites >= 70, `D4-WIRING: premise — the registration covers the chains (${sites} sites)`);
  // and EVERY innermost raw read under ANY inverse chain (not only the dpao ones) goes through D4 first
  const INNER = /require\('[./]*(?:tools\/)?([a-z0-9-]+)-inverse'\)\.unapply\w+\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  // marketing price (5f): its index.js hunks overlap a D4 hunk (runGate), so the NEWER layer is peeled on the raw read and feeds D4
  // directly — the file minus it is its BASE (ae7ec7e35) byte for byte, where D4 sits innermost as before
  const MKT_IN_D4 = /require\('[./]*(?:tools\/)?d4-intake-inverse'\)\.unapplyD4Module\(\w+, require\('[./]*(?:tools\/)?mktprice-module-inverse'\)\.unapplyMktPriceModule\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  const AUD_IN_MKT_IN_D4 = /require\('[./]*(?:tools\/)?d4-intake-inverse'\)\.unapplyD4Module\(\w+, require\('[./]*(?:tools\/)?mktprice-module-inverse'\)\.unapplyMktPriceModule\(\w+, require\('[./]*(?:tools\/)?audience-module-inverse'\)\.unapplyAudienceModule\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  // asm11 17 (ledger S1 on the audience train): D4(mktprice(audience(ledgers1(raw)))) — ledgers1 is generated against the pre-17 train tip, so it peels first, on the raw read, directly inside the audience peel
  const LS1_IN_AUD_IN_MKT_IN_D4 = /require\('[./]*(?:tools\/)?d4-intake-inverse'\)\.unapplyD4Module\(\w+, require\('[./]*(?:tools\/)?mktprice-module-inverse'\)\.unapplyMktPriceModule\(\w+, require\('[./]*(?:tools\/)?audience-module-inverse'\)\.unapplyAudienceModule\(\w+, require\('[./]*(?:tools\/)?ledgers1-module-inverse'\)\.unapplyLedgerS1Module\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  // fix/privacy-gaps-5f: the privacy layer is generated against main (= asm11), the NEWEST — it peels first, on the raw read, directly inside the
  // ledgers1 peel: D4(mktprice(audience(ledgers1(privacy(raw))))); and in the layer guards' own raw/disk reads (which composed no inverse before)
  const PRIV_IN_LS1_IN_AUD_IN_MKT_IN_D4 = /require\('[./]*(?:tools\/)?d4-intake-inverse'\)\.unapplyD4Module\(\w+, require\('[./]*(?:tools\/)?mktprice-module-inverse'\)\.unapplyMktPriceModule\(\w+, require\('[./]*(?:tools\/)?audience-module-inverse'\)\.unapplyAudienceModule\(\w+, require\('[./]*(?:tools\/)?ledgers1-module-inverse'\)\.unapplyLedgerS1Module\(\w+, require\('[./]*(?:tools\/)?privacy-module-inverse'\)\.unapplyPrivacyModule\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  // S3 r1 (pending, the NEWEST layer; it owns no D4 / mktprice / audience / ledgers1 / privacy file): a layer guard's own raw read may peel it first
  const PEND_RAW_DEF = /const (?:raw|src|disk) = require\('[./]*(?:tools\/)?pending-module-inverse'\)\.unapplyPendingModule\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  // P2a Cut 2 (p2aiso, the NEWEST layer; it owns only index.js line 6, which D4 never touches): a layer guard's own raw read may peel it
  // first — directly on the read, or just OUTSIDE the privacy peel where privacy must stay on the read
  const P2A_RAW_DEF = /const (?:raw|src|disk) = require\('[./]*(?:tools\/)?p2aiso-module-inverse'\)\.unapplyP2aIsoModule\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  const PRIV_RAW_DEF = /const (?:raw|disk) = (?:require\('[./]*(?:tools\/)?p2aiso-module-inverse'\)\.unapplyP2aIsoModule\(\w+, )?require\('[./]*(?:tools\/)?privacy-module-inverse'\)\.unapplyPrivacyModule\(\w+, (?:fs|fsys)\.readFileSync\(/g;
  for (const f of files) {
    if (/^tools\/.*-inverse\.js$/.test(f)) continue;
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    const fed = new Set([...s.matchAll(MKT_IN_D4)].map((m) => m.index + m[0].indexOf('require(', 1)));   // the mktprice call's own offset
    // offer audience (5f): NEWER than mktprice and editing a mktprice line (quote-issue.js) — its peel sits on the raw read directly inside
    // the mktprice peel that feeds D4: D4(mktprice(audience(raw))); the file minus it is its BASE (eb3d1cb9c), where the chain is as before
    const audFed = new Set([...s.matchAll(AUD_IN_MKT_IN_D4)].map((m) => m.index + m[0].lastIndexOf('require(')));   // the audience call's own offset
    const ls1Fed = new Set([...s.matchAll(LS1_IN_AUD_IN_MKT_IN_D4)].map((m) => m.index + m[0].lastIndexOf('require(')));   // the ledgers1 call's own offset (asm11 17)
    const privFed = new Set([...s.matchAll(PRIV_IN_LS1_IN_AUD_IN_MKT_IN_D4)].map((m) => m.index + m[0].lastIndexOf('require(')));   // the privacy call's own offset
    for (const m of s.matchAll(PRIV_RAW_DEF)) privFed.add(m.index + m[0].lastIndexOf('require('));   // the privacy call's own offset (after an optional p2aiso peel)
    const p2aFed = new Set([...s.matchAll(P2A_RAW_DEF)].map((m) => m.index + m[0].indexOf('require(')));
    const pendFed = new Set([...s.matchAll(PEND_RAW_DEF)].map((m) => m.index + m[0].indexOf('require(')));
    const bad = [...s.matchAll(INNER)].filter((m) => m[1] !== 'd4-intake' && !(m[1] === 'mktprice-module' && fed.has(m.index)) && !(m[1] === 'audience-module' && audFed.has(m.index)) && !(m[1] === 'ledgers1-module' && ls1Fed.has(m.index)) && !(m[1] === 'privacy-module' && privFed.has(m.index)) && !(m[1] === 'pending-module' && pendFed.has(m.index)) && !(m[1] === 'p2aiso-module' && p2aFed.has(m.index)));
    assert.strictEqual(bad.length, 0, `D4-WIRING: ${f}: ${bad.length} raw read(s) feed the ${bad.map((m) => m[1]).join(', ')} inverse WITHOUT the D4 layer innermost`);
  }
  ok(`the D4 layer sits innermost at all ${sites} raw-read sites that compose the older layers`);
}
// §A7 NEVER composed: the CURRENT-code checks must SEE the SDK code — none of them may read through the D4 layer
for (const f of ['order-creators.guard.test.js', 'contract/census.js', 'contract/census-build.js', 'sdk-intake-branch.guard.test.js', 'tools/egress-guard.js', 'catalog/no-code-authority.guard.test.js']) {
  const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
  assert.ok(!/d4-intake-inverse|unapplyD4Module/.test(s), `D4-WIRING: ${f} must read index.js RAW (a current-code check never composes the D4 inverse)`);
}
ok('the current-code checks read the raw files (never through the D4 layer)');
console.log(`\nd4-wiring.guard: OK (${n})`);
