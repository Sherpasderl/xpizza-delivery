'use strict';
// PLAN-3a-capp-member-reads (1)+(2) + PLAN-3a-addr S-ADDR-2 — index.js wiring guard for 3a's member exports (advisor ruling 2026-11-13, option 2).
// PROOF: tools/memberreads-module-inverse.js removes EXACTLY 3a's index.js insertions (5a84271f3: getMyFavorites + setFavorite;
// 32a4ce6e2: getMyLastTip; S-ADDR-2: useMyAddress), so index.js minus them === 604e96ab5:index.js byte-for-byte. Sensitivity: a byte inside a hunk, a duplicated
// hunk and a byte outside every hunk are each detected; a one-byte change to an export breaks the proof (and every fold guard that
// composes this layer). Registration: every fold guard that pins index.js to a fixed train revision composes this layer.
// Run: node memberreads-wiring.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { BASE, HUNKS, FILES, unapplyMemberReadsModule } = require('./tools/memberreads-module-inverse');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
assert.strictEqual(BASE, '604e96ab5', 'the base is train asm9 (the RC asm9b branches from)');
assert.deepStrictEqual([...FILES], ['index.js', 'catalog/public-menu.js', 'reorder-normalize.js'], 'the owned files');
const src = require('./tools/mktprice-module-inverse').unapplyMktPriceModule('index.js', require('./tools/audience-module-inverse').unapplyAudienceModule('index.js', require('./tools/ledgers1-module-inverse').unapplyLedgerS1Module('index.js', require('./tools/dirwire-module-inverse').unapplyDirwireModule('index.js', require('./tools/cpark-module-inverse').unapplyCparkModule('index.js', require('./tools/ratt-module-inverse').unapplyRattModule('index.js', require('./tools/psweep-module-inverse').unapplyPsweepModule('index.js', require('./tools/bdisc-module-inverse').unapplyBdiscModule('index.js', /* #10 + bulk «Descartar» (5f, asm15): newer per-site layers, disjoint; privacy stays innermost on the raw read */ require('./tools/p2aiso-module-inverse').unapplyP2aIsoModule('index.js', require('./tools/privacy-module-inverse').unapplyPrivacyModule('index.js', fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')))))))))));   // marketing price (5f, the newest layer) peeled first
const b = execFileSync('git', ['show', `${BASE}:xpizza-functions/index.js`], { cwd: __dirname, encoding: 'utf8', maxBuffer: 1 << 28 });
assert.notStrictEqual(src, b, 'non-vacuity: index.js differs from the base');
assert.strictEqual(unapplyMemberReadsModule('index.js', src), b, `🔴 index.js minus the member-reads hunks is not ${BASE}:index.js`);
ok(`index.js minus the ${HUNKS.length} member-reads insertions === ${BASE}:index.js byte-for-byte`);

// (3) dish_stats (5014e1295): catalog/public-menu.js minus its hunks === the base, byte-for-byte
const pmSrc = fs.readFileSync(path.join(__dirname, 'catalog/public-menu.js'), 'utf8');
const pmBase = execFileSync('git', ['show', `${BASE}:xpizza-functions/catalog/public-menu.js`], { cwd: __dirname, encoding: 'utf8' });
assert.notStrictEqual(pmSrc, pmBase, 'non-vacuity: public-menu.js differs from the base');
assert.strictEqual(unapplyMemberReadsModule('catalog/public-menu.js', pmSrc), pmBase, `🔴 catalog/public-menu.js minus the (3) hunks is not ${BASE}:catalog/public-menu.js`);
ok(`catalog/public-menu.js minus the ${HUNKS.filter((h) => h.file === 'catalog/public-menu.js').length} (3) hunks === ${BASE}:catalog/public-menu.js byte-for-byte`);

// (4) price_snapshot v2 (579c086e6): reorder-normalize.js minus its hunks === the base, byte-for-byte
const rnSrc = require('./tools/b5-module-inverse').peelB5('reorder-normalize.js', fs.readFileSync(path.join(__dirname, 'reorder-normalize.js'), 'utf8'));   // B5 (newest layer) is peeled from the raw read first
const rnBase = execFileSync('git', ['show', `${BASE}:xpizza-functions/reorder-normalize.js`], { cwd: __dirname, encoding: 'utf8' });
assert.notStrictEqual(rnSrc, rnBase, 'non-vacuity: reorder-normalize.js differs from the base');
assert.strictEqual(unapplyMemberReadsModule('reorder-normalize.js', rnSrc), rnBase, `🔴 reorder-normalize.js minus the (4) hunks is not ${BASE}:reorder-normalize.js`);
ok(`reorder-normalize.js minus the ${HUNKS.filter((h) => h.file === 'reorder-normalize.js').length} (4) hunks === ${BASE}:reorder-normalize.js byte-for-byte`);
const fileSrc = { 'index.js': src, 'catalog/public-menu.js': pmSrc, 'reorder-normalize.js': rnSrc };

for (const h of HUNKS) {
  const src = fileSrc[h.file];
  const k = h.now.search(/[A-Za-z]/);
  assert.throws(() => unapplyMemberReadsModule(h.file, src.replace(h.now, h.now.slice(0, k) + '#' + h.now.slice(k + 1))), /occurs 0 times/, `${h.commit}: a byte inside a hunk`);
  assert.throws(() => unapplyMemberReadsModule(h.file, src + h.now), /occurs 2 times/, `${h.commit}: a duplicated hunk`);
}
assert.notStrictEqual(unapplyMemberReadsModule('index.js', '\n' + src), b, 'a byte OUTSIDE every hunk survives');
assert.notStrictEqual(unapplyMemberReadsModule('catalog/public-menu.js', '\n' + pmSrc), pmBase, 'public-menu.js: a byte OUTSIDE every hunk survives');
{ // the (3) VERSION mutant: 1d.4 → 1d.5 ⇒ the layer refuses (and so would every public-menu.js fold)
  const mut = pmSrc.replace("const REPRESENTATION_VERSION = '1d.4';", "const REPRESENTATION_VERSION = '1d.5';");
  assert.notStrictEqual(mut, pmSrc, 'premise: the 1d.4 marker is present');
  assert.throws(() => unapplyMemberReadsModule('catalog/public-menu.js', mut), /occurs 0 times/, '🔴 a one-byte change to the (3) marker is detected');
}
assert.notStrictEqual(unapplyMemberReadsModule('reorder-normalize.js', '\n' + rnSrc), rnBase, 'reorder-normalize.js: a byte OUTSIDE every hunk survives');
{ // the (4) VERSION mutant: v:2 → v:3 in the writer ⇒ the layer refuses (and so would sd-wiring / keymode-wiring)
  const mut = rnSrc.replace('? { v: 2, lines } : null };', '? { v: 3, lines } : null };');
  assert.notStrictEqual(mut, rnSrc, 'premise: the v:2 return is present');
  assert.throws(() => unapplyMemberReadsModule('reorder-normalize.js', mut), /occurs 0 times/, '🔴 a one-byte change to the v2 writer is detected');
}
assert.strictEqual(unapplyMemberReadsModule('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
// the ONE-BYTE EXPORT MUTANT: the getMyLastTip export's handler name changed by one byte ⇒ the layer refuses (and so would every fold)
{
  const mut = src.replace("require('./my-last-tip').makeMyLastTip(", "require('./my-last-tip').makeMyLastTiP(");
  assert.notStrictEqual(mut, src, 'premise: the export is present');
  assert.throws(() => unapplyMemberReadsModule('index.js', mut), /occurs 0 times/, '🔴 a one-byte change to an export is detected');
}
ok('a byte inside a hunk, a duplicated hunk, a byte outside, an unowned file and a ONE-BYTE export change are each detected');

// wired: the four exports exist where the hunks say, through the member-auth modules
for (const [name, mod] of [['getMyFavorites', 'my-favorites'], ['setFavorite', 'my-favorites'], ['getMyLastTip', 'my-last-tip'], ['useMyAddress', 'my-address'], ['deleteMyAddress', 'my-address'], ['editMyAddress', 'my-address']]) {
  assert.ok(new RegExp(`exports\\.${name} = onRequest\\(`).test(src), `🔴 ${name} onRequest missing`);
  assert.ok(src.includes(`require('./${mod}')`), `🔴 ${mod} require missing`);
}
ok('wired: getMyFavorites, setFavorite, getMyLastTip, useMyAddress, deleteMyAddress and editMyAddress are onRequest exports over my-favorites / my-last-tip / my-address');
// PLAN-3a-capp-push-tokens r0 §2 (advisor GO 11-16): the 4 customer-push endpoints the capp's api calls by name, each an onRequest over the
// ONE makeCustomerPush factory with the account origins (the over-HTTP behaviour: test/customer-push-wiring.emulator.test.js)
{
  const PUSH = ['registerCustomerPushToken', 'unregisterCustomerPushToken', 'setCustomerPushPrefs', 'getCustomerPushPrefs'];
  const made = src.match(/require\('\.\/customer-push'\)\.makeCustomerPush\(\{ getDatabase, getAuth, checkRateLimit \}\)/g) || [];
  assert.strictEqual(made.length, 1, '🔴 PW-FACTORY: index.js builds the customer-push handlers ONCE, from makeCustomerPush with its own getDatabase / getAuth / checkRateLimit');
  for (const name of PUSH) {
    const re = new RegExp(`exports\\.${name} = onRequest\\(\\n  \\{ region: 'us-central1', cors: ACCOUNT_ORIGINS, timeoutSeconds: 20, memory: '256MiB', maxInstances: 10 \\},\\n  CUSTOMER_PUSH\\.${name},\\n\\);`);
    assert.ok(re.test(src), `🔴 PW-EXPORT ${name}: an onRequest (account origins) over CUSTOMER_PUSH.${name}`);
  }
  ok('wired: the 4 customer-push endpoints are onRequest exports (account origins) over ONE makeCustomerPush');
}
// unapplyAfter (the later-pinned guards, mktprice @aaeb8f277): peels EXACTLY the hunks marked after that revision — the push block — and
// nothing else; an unknown revision peels nothing. S-ADDR-2 (merged forward onto 31f05c8a4): the useMyAddress export postdates BOTH
// later pins — aaeb8f277 (mktprice / audience / dirwire) and 099c280e4 (ledgers1) — so it is marked after each; the push block only after aaeb8f277
{
  const { HUNKS: H, unapplyAfter } = require('./tools/memberreads-module-inverse');
  const marked = (rev) => H.filter((h) => [].concat(h.after || []).includes(rev));
  const after = marked('aaeb8f277');
  assert.deepStrictEqual(after.map((h) => h.commit), ['b08f3c30e', 'capp-push-wiring', '579c086e6', '579c086e6', '579c086e6', '579c086e6', '(5a) this commit', '(5a) this commit', 'capp-v6-v10-address'], 'premise: the address exports (useMyAddress + V-10 delete/edit) + the push block + the six my-orders-3a hunks (landed on dceaa384c, after both pins) are marked after aaeb8f277');
  assert.deepStrictEqual(marked('099c280e4').map((h) => h.commit), ['b08f3c30e', '579c086e6', '579c086e6', '579c086e6', '579c086e6', '(5a) this commit', '(5a) this commit', 'capp-v6-v10-address'], 'premise: only the address exports (+ V-10) + the six my-orders-3a hunks are marked after 099c280e4');
  const peel = (s, hs) => hs.reduce((o, h) => o.replace(h.now, () => h.was), s);   // h.was: the line's rider-name hunks are replacements, not insertions
  assert.strictEqual(unapplyAfter('index.js', src, 'aaeb8f277'), peel(src, after), '🔴 PW-AFTER: unapplyAfter(aaeb8f277) peels exactly the address export + the push block');
  assert.strictEqual(unapplyAfter('index.js', src, '099c280e4'), peel(src, marked('099c280e4')), '🔴 ADDR-AFTER: unapplyAfter(099c280e4) peels exactly the address export');
  assert.ok(unapplyAfter('index.js', src, '099c280e4').includes(after[1].now), '🔴 ADDR-AFTER: the push block (in 099c280e4) is NOT peeled at that pin');
  assert.strictEqual(unapplyAfter('index.js', src, 'f00ba4'), src, '🔴 PW-AFTER: an unknown revision peels nothing');
  for (const h of after.filter((x) => x.file === 'index.js')) assert.throws(() => unapplyAfter('index.js', src + h.now, 'aaeb8f277'), /occurs 2 times/, `🔴 PW-AFTER: a duplicated ${h.commit} hunk is detected`);
  ok('unapplyAfter peels exactly the hunks a pin lacks (aaeb8f277: address + V-10 + push + the line; 099c280e4: address + V-10 + the line); an unknown revision peels nothing; a duplicate is detected');
  // my-orders-3a (landed on dceaa384c): unapplyMyOrders3a peels EXACTLY the six hunks tagged line: my-orders-3a — the reorder-normalize.js
  // (4) edits and the two index.js (5) rider-name edits — and nothing else (the full layer would also peel main's newer hunks)
  const { unapplyMyOrders3a } = require('./tools/memberreads-module-inverse');
  const six = H.filter((h) => h.line === 'my-orders-3a');
  assert.deepStrictEqual(six.map((h) => h.file).sort(), ['index.js', 'index.js', 'reorder-normalize.js', 'reorder-normalize.js', 'reorder-normalize.js', 'reorder-normalize.js'], 'premise: the six line hunks');
  for (const [F, s0] of [['index.js', src], ['reorder-normalize.js', rnSrc]]) {
    assert.strictEqual(unapplyMyOrders3a(F, s0), peel(s0, six.filter((h) => h.file === F)), `🔴 MO3A: unapplyMyOrders3a(${F}) peels exactly the line hunks`);
    for (const h of six.filter((x) => x.file === F)) assert.throws(() => unapplyMyOrders3a(F, s0 + h.now), /occurs 2 times/, `🔴 MO3A: a duplicated ${F} line hunk is detected`);
  }
  assert.ok(unapplyMyOrders3a('index.js', src).includes(after[1].now), '🔴 MO3A: the push block (of main) is NOT peeled');
  assert.strictEqual(unapplyMyOrders3a('tb-unowned.js', 'x\n'), 'x\n', 'an unowned file passes through');
  ok('unapplyMyOrders3a peels exactly my-orders-3a\'s six hunks (index.js ×2, reorder-normalize.js ×4) and nothing of main\'s; a duplicate is detected');
}

// registration: EVERY s1srv call site in the repo composes this layer as its argument (its hunks include (5)'s edits inside s1b's
// SHA-pinned callables block, so every fold — s1b's own pin included — must see the original bytes), and the two raw-read guards
// (s1srv-wiring outside D4; s2bext-wiring at its disk read) compose it directly
{
  const files = execFileSync('git', ['ls-files', '*.js'], { cwd: __dirname, encoding: 'utf8' }).split('\n').filter(Boolean);
  const HEAD = /require\('[./]*(?:tools\/)?s1srv-module-inverse'\)\.unapplyS1srvModule\(([\w'.]+), /g;
  let sites = 0; const bare = [];
  for (const f of files) {
    if (f === 'tools/s1srv-module-inverse.js' || f === 'tools/memberreads-module-inverse.js') continue;
    const s = fs.readFileSync(path.join(__dirname, f), 'utf8');
    for (const m of s.matchAll(HEAD)) {
      sites += 1;
      if (!s.startsWith("require(", m.index + m[0].length) || !/^require\('[./]*(?:tools\/)?memberreads-module-inverse'\)\.(?:unapplyMemberReadsModule|unapplyMyOrders3a)\(/.test(s.slice(m.index + m[0].length))) bare.push(f);   // unapplyMyOrders3a: the same layer, exactly the line's hunks
    }
  }
  assert.ok(sites >= 80, `premise: the s1srv call sites are found (${sites})`);
  assert.deepStrictEqual(bare, [], `🔴 s1srv call sites WITHOUT the member-reads layer as their argument: ${bare.join(', ')}`);
  for (const g of ['s1srv', 's2bext']) assert.ok(/memberreads-module-inverse'\)\.unapplyMemberReadsModule\(/.test(fs.readFileSync(path.join(__dirname, `${g}-wiring.guard.test.js`), 'utf8')), `🔴 ${g}-wiring composes the layer`);
  ok(`registration: all ${sites} s1srv call sites compose the member-reads layer as their argument; s1srv- / s2bext-wiring compose it at the read`);
  // (4): the guards that fold reorder-normalize.js to a fixed revision compose it too
  for (const g of ['keymode-wiring.guard', 'sd-wiring.guard', 'catalog/identity-integrity-guards', 'catalog/identity-record-guards']) {
    const s = fs.readFileSync(path.join(__dirname, `${g}.test.js`), 'utf8');
    assert.ok(/memberreads-module-inverse'\)\.unapplyMemberReadsModule\(/.test(s), `🔴 ${g} (reorder-normalize.js fold) does not compose the member-reads layer`);
  }
  const MUST = ['confirmretire', 'd4', 'dpao', 'envlim', 'hostedrace', 'keymode', 'p5a', 's1d', 's1srv', 's2', 's2bext', 'sdkpay', 'tippref', 'zones'];
  for (const g of MUST) {
    const s = fs.readFileSync(path.join(__dirname, `${g}-wiring.guard.test.js`), 'utf8');
    assert.ok(/memberreads-module-inverse'\)\.unapplyMemberReadsModule\(/.test(s), `🔴 ${g}-wiring does not compose the member-reads layer`);
  }
  ok(`registration: all ${MUST.length} train-pinned index.js fold guards compose the member-reads layer`);
  // (3): the 9 guards that fold catalog/public-menu.js to a fixed revision compose it too
  const PM = ['directory-wiring.guard', 'keymode-wiring.guard', 's1d-wiring.guard', 'formbake-module-wiring.guard', 'avail-identity-wiring.guard', 'photos-module-wiring.guard', 's2bext-wiring.guard', 's2core-wiring.guard', 'catalog/identity-integrity-guards'];
  for (const g of PM) {
    const s = fs.readFileSync(path.join(__dirname, `${g}.test.js`), 'utf8');
    assert.ok(/memberreads-module-inverse'\)\.unapplyMemberReadsModule\(/.test(s), `🔴 ${g} (public-menu.js fold) does not compose the member-reads layer`);
  }
  ok(`registration (3): the ${PM.length} catalog/public-menu.js folds compose the member-reads layer`);
  ok('registration (4): the four reorder-normalize.js folds (keymode-wiring, sd-wiring, identity-integrity, identity-record) compose the member-reads layer');
}
console.log(`\nmemberreads-wiring.guard: OK (${n})`);
