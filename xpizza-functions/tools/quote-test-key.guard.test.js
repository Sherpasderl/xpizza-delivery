'use strict';
// NO TEST NAMES THE QUOTE KEY'S VARIABLE; EVERY TEST ASKS test/_quote-test-key.js (advisor ruling 2026-12-14).
// The server signs a quote token only with a key of at least 32 bytes. A suite that set its own short key would issue
// quotes with no token and keep passing, so the variable's name may appear only in the files listed here, each with its
// exact count: a new mention anywhere else (or one more in a listed file) is red.
// Run: node tools/quote-test-key.guard.test.js
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const QTK = require('../test/_quote-test-key');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const ROOT = path.join(__dirname, '..', '..');
const NAME = /QUOTE_TOKEN_(?:SECRET|KEY)[A-Z0-9_]*/g;

/* WHO MAY NAME IT, and how many times. Everything else: zero.
   - the helper states the secret's name once, for every suite (and the old plain variable once, for a tree released before the move);
   - tools/secret-env.js lists both names so a test process never holds a real one;
   - the server: the secret's definition, its one reader and its five bindings (tools/quote-key-wiring.guard.test.js derives those);
   - quote-key.test.js sets both names in a child process to prove the issuer reads neither;
   - frozen text: the inverse layers' recorded lines, and comments in the released client modules (rule 40: not edited);
   - the two customer-app fixture generators: each runs against an EXTRACTED tree of a fixed, reviewed commit
     (tools/provenance-pins.json pins the whole generator), so it names the variable THAT commit's server reads, with a
     48-byte key. It changes only by a reviewed re-pin, which moves it to that tree's own helper. */
const ALLOWED = {
  'xpizza-functions/test/_quote-test-key.js': 2,
  'xpizza-functions/tools/secret-env.js': 2,
  'xpizza-functions/index.js': 8,
  'xpizza-functions/quote-key.test.js': 2,
  'xpizza-functions/tools/audience-module-inverse.js': 2,
  'xpizza-functions/tools/d4-intake-inverse.js': 2,
  'customer-app/fixtures/offer-changed/gen-offer-changed.mjs': 3,
  'customer-app/fixtures/offer-quote/gen-offer-quote.mjs': 2,
  'customer-app/capp-confirm-quote.js': 1,
  'la-musa-orders/form-confirm-quote.js': 1,
  'la-musa-orders/index.html': 1,
  'xpizza-orders/form-confirm-quote.js': 1,
  'xpizza-orders/form-confirm-quote.test.mjs': 1,
  'xpizza-orders/index.html': 1,
};
// read by nobody as a key source: this guard, the wiring guard (whose job is to name them), and the generated inverse layer that records
// the lines the slice changed (asm21: the quote key's own layer is folded into the assembly re-base, tools/asm21-module-inverse.js)
const SELF = new Set(['xpizza-functions/tools/quote-test-key.guard.test.js', 'xpizza-functions/tools/quote-key-wiring.guard.test.js', 'xpizza-functions/tools/asm21-module-inverse.js']);

function mentions(files, read) {
  const found = {};
  for (const f of files) {
    if (SELF.has(f)) continue;
    const m = read(f).match(NAME);
    if (m) found[f] = m.length;
  }
  return found;
}
function verdict(found) {
  const problems = [];
  for (const [f, c] of Object.entries(found)) {
    if (!(f in ALLOWED)) problems.push(`${f}: names the quote key's variable (${c}) — ask test/_quote-test-key.js instead`);
    else if (c !== ALLOWED[f]) problems.push(`${f}: ${c} mentions, ${ALLOWED[f]} allowed`);
  }
  for (const f of Object.keys(ALLOWED)) if (!(f in found)) problems.push(`${f}: listed but names it nowhere — drop the entry`);
  return problems;
}

const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.js', '*.mjs', '*.cjs', '*.html', '*.json', '*.sh'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
  .split('\0').filter(Boolean)
  .filter((f) => !f.startsWith('docs/') && !f.includes('node_modules/') && f !== 'xpizza-functions/tools/mutation-sweep.mutants.json' && fs.existsSync(path.join(ROOT, f)));
assert.ok(tracked.length > 500, 'premise — the tracked source was listed');
const readReal = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

{
  const found = mentions(tracked, readReal);
  const problems = verdict(found);
  assert.deepStrictEqual(problems, [], `🔴 QTK-NO-OWN-KEY: only the listed files name the quote key's variable:\n  ${problems.join('\n  ')}`);
  ok(`the quote key's variable is named in ${Object.keys(found).length} listed files and nowhere else (${tracked.length} files read)`);
}
{
  // the scan is sensitive: a suite that sets its own key again, and one more read in a listed file, are both caught
  const planted = 'xpizza-functions/test/some-new.emulator.test.js';
  const own = verdict(mentions([...tracked, planted], (f) => (f === planted ? "process.env.QUOTE_TOKEN_SECRET = 'short';" : readReal(f))));
  assert.ok(own.some((p) => p.startsWith(`${planted}: names`)), '🔴 QTK-SCAN-NEW-FILE: a new suite with its own key is caught');
  const more = verdict(mentions(tracked, (f) => (f === 'xpizza-functions/index.js' ? `${readReal(f)}\nprocess.env.QUOTE_TOKEN_SECRET;` : readReal(f))));
  assert.ok(more.some((p) => p.startsWith('xpizza-functions/index.js: ')), '🔴 QTK-SCAN-ONE-MORE: one more mention in a listed file is caught (the old plain variable too)');
  ok('a suite setting its own key, and one more read in a listed file, are caught');
}
{
  // the helper: a test key is recognisable, long enough, deterministic
  const k = QTK.testKey('some-suite');
  assert.strictEqual(Buffer.byteLength(k, 'utf8'), 48, '🔴 QTK-KEY-48: a test key is 48 bytes');
  assert.ok(QTK.KEY_BYTES >= 32 && QTK.isTestKey(k) && k.startsWith('some-suite-test-') && k === QTK.testKey('some-suite'), '🔴 QTK-KEY-SHAPE: <label>-test- padded with x');
  for (const bad of [undefined, null, '', 7, 'Upper', 'two--hyphens', '-lead', 'trail-', 'a b', 'x'.repeat(60)]) assert.throws(() => QTK.testKey(bad), /quote-test-key/, `a label is refused: ${String(bad).slice(0, 12)}`);
  for (const notTest of ['', 'short', 'a'.repeat(48), '0123456789abcdef'.repeat(3), `${'a'.repeat(20)}-test-${'x'.repeat(21)}`, `${k}x`]) {
    assert.strictEqual(QTK.isTestKey(notTest), notTest === `${'a'.repeat(20)}-test-${'x'.repeat(22)}`, `not a test key: ${notTest.length} bytes`);
  }
  ok('testKey: 48 bytes, «<label>-test-» padded with x; anything else is not a test key');
}
{
  // install / key / withKey, in a clean child process each (this process's own variable is not touched)
  const child = (body, env = {}) => {
    const e = { ...process.env, ...env }; for (const [k, v] of Object.entries(env)) if (v === undefined) delete e[k];
    try { return { rc: 0, out: execFileSync(process.execPath, ['-e', `const Q = require(${JSON.stringify(require.resolve('../test/_quote-test-key'))}); ${body}`], { env: e, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; }
    catch (err) { return { rc: err.status, out: String(err.stdout || ''), err: String(err.stderr || '') }; }
  };
  const clean = { [QTK.ENV]: undefined };
  const a = child("const k = Q.install('one'); const again = Q.install('two'); process.stdout.write(JSON.stringify([k === Q.testKey('one'), again === k, Q.key() === k, process.env[Q.ENV] === k, Q.absent()]))", clean);
  assert.deepStrictEqual(JSON.parse(a.out), [true, true, true, true, false], '🔴 QTK-INSTALL-FIRST-WINS: the first install is the process\'s key');
  const inherited = child("process.stdout.write(JSON.stringify([Q.install('child') === Q.testKey('parent'), Q.key() === Q.testKey('parent')]))", { [QTK.ENV]: QTK.testKey('parent') });
  assert.deepStrictEqual(JSON.parse(inherited.out), [true, true], '🔴 QTK-INSTALL-INHERITED: a parent test process\'s key is kept');
  const FOREIGN = '0123456789abcdef'.repeat(3);   // the shape of a real key: long enough, not a test key
  for (const body of ["Q.install('one')", 'Q.key()', "Q.withKey(Q.testKey('one'), () => 1)", 'Q.withoutKey(() => 1)']) {
    const r = child(`${body}; process.stdout.write(String(process.env[Q.ENV] === ${JSON.stringify(FOREIGN)}))`, { [QTK.ENV]: FOREIGN });
    assert.ok(r.rc !== 0 && /refusing to run under a non-test/.test(r.err), `🔴 QTK-REFUSE-FOREIGN: ${body} refuses a non-test value`);
    assert.ok(!r.err.includes(FOREIGN) && !r.out.includes(FOREIGN), '🔴 QTK-REFUSE-SILENT: the refused value is never printed');
  }
  // Codex #877: a replacement the server would USE must be a test key too — refused before it is set, never printed; the installed key stays
  const wk = child(`Q.install('one'); let ran = false; let msg = ''; try { Q.withKey(${JSON.stringify(FOREIGN)}, () => { ran = true; }); } catch (e) { msg = e.message; } process.stdout.write(JSON.stringify([ran, /refusing to run under a non-test/.test(msg), process.env[Q.ENV] === Q.testKey('one')]))`, clean);
  assert.deepStrictEqual([wk.rc, JSON.parse(wk.out)], [0, [false, true, true]], '🔴 QTK-WITHKEY-FOREIGN: withKey refuses a usable key that is not a test key, before setting it');
  assert.ok(!wk.out.includes(FOREIGN) && !String(wk.err || '').includes(FOREIGN), '🔴 QTK-WITHKEY-SILENT: the refused value is never printed');
  const none = child('Q.key()', clean);
  assert.ok(none.rc !== 0 && /no key is installed/.test(none.err), '🔴 QTK-KEY-NONE: key() with nothing installed throws');
  const w = child("Q.install('one'); const seen = []; Q.withKey('short', () => seen.push(process.env[Q.ENV])); Q.withoutKey(() => seen.push(Q.absent())); "
    + "Q.withKey(Q.testKey('two'), async () => { seen.push(process.env[Q.ENV] === Q.testKey('two')); }).then(() => { seen.push(process.env[Q.ENV] === Q.testKey('one')); "
    + "try { Q.withKey(Q.testKey('two'), () => { throw new Error('boom'); }); } catch (_) { seen.push(process.env[Q.ENV] === Q.testKey('one')); } process.stdout.write(JSON.stringify(seen)); })", clean);
  assert.deepStrictEqual(JSON.parse(w.out), ['short', true, true, true, true], '🔴 QTK-SWAP-RESTORES: withKey / withoutKey set exactly what was asked and put the key back (sync, async, on a throw)');
  ok('install: first wins, an inherited test key is kept, a non-test value is refused unprinted; withKey / withoutKey restore');
}
console.log(`\nquote-test-key.guard: OK (${n})`);
