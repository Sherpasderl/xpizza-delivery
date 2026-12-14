'use strict';
// PLAN-quote-token-secret r3 §2.5 / §2.6 / §5.G — THE QUOTE KEY'S WIRING, DERIVED FROM THE SOURCE.
//   1. the server reads the key from ONE place: the bound secret, through index.js quoteKey(). No file the server loads reads an
//      environment variable for it, and the old plain variable is named nowhere in the server;
//   2. the rule «usable key» is stated once (quote-key.js) and imported by the signer and the issuer; the reader uses it;
//   3. the secret is bound on EXACTLY the exported functions whose handler reaches quoteKey() — derived by walking index.js's
//      top-level statements from each export — no function reaches it unbound, none holds it without reaching it;
//   4. nothing outside index.js calls a sign / verify / issue entry point with a key of its own: each caller is listed;
//   5. the in-app card path (payments/sdk/finish.js finishSdk) passes the price gate before its one charge call, on its one path.
// Run: node tools/quote-key-wiring.guard.test.js
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const FN = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(FN, rel), 'utf8');
const count = (s, x) => s.split(x).length - 1;

// ── the server's load graph: every local file reachable from index.js through a literal require (lazy ones included) ──────────────
function loadGraph(entry, readFile = read) {
  const seen = new Set(); const todo = [entry];
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue;
    let src; try { src = readFile(f); } catch (_) { continue; }
    seen.add(f);
    for (const m of src.matchAll(/require\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g)) {
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[2]));
      for (const cand of [base, `${base}.js`, `${base}/index.js`]) { if (/\.(js|cjs)$/.test(cand) && fs.existsSync(path.join(FN, cand))) { todo.push(cand); break; } }
    }
  }
  return [...seen].sort();
}
const GRAPH = loadGraph('index.js');
assert.ok(GRAPH.length > 150 && ['quote-token.js', 'quote-issue.js', 'quote-key.js', 'token-gate.js', 'marketing/offer-wire.js', 'rewards-redeem-intake.js', 'payments/sdk/finish.js'].every((f) => GRAPH.includes(f)),
  `premise — the load graph was walked (${GRAPH.length} files) and holds the token modules`);
assert.ok(!GRAPH.some((f) => /\.test\.js$/.test(f) || f.startsWith('test/')), 'premise — the server loads no test file');

// ── 1. ONE SOURCE ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ENV_READ = /process\.env(?:\.|\[\s*['"`])QUOTE_TOKEN|QUOTE_TOKEN_SECRET/;
function envProblems(files, readFile) {
  const out = [];
  for (const f of files) { const s = readFile(f); if (ENV_READ.test(s)) out.push(`${f}: reads the quote key from the environment (or names the old plain variable)`); }
  const idx = readFile('index.js');
  if (count(idx, "defineSecret('QUOTE_TOKEN_KEY_V1')") !== 1) out.push('index.js: the secret is defined exactly once');
  if (count(idx, 'QUOTE_TOKEN_KEY_V1.value()') !== 1) out.push('index.js: the secret is read exactly once (quoteKey)');
  for (const f of files) if (f !== 'index.js' && /QUOTE_TOKEN_KEY_V1/.test(readFile(f))) out.push(`${f}: names the secret — only index.js holds it`);
  return out;
}
{
  assert.deepStrictEqual(envProblems(GRAPH, read), [], '🔴 QKW-ONE-SOURCE: the key enters the server only through index.js quoteKey()');
  const idx = read('index.js');
  assert.ok(idx.includes("const quoteKey = () => { let v = null; try { v = QUOTE_TOKEN_KEY_V1.value(); } catch (_) { v = null; } return require('./quote-key').usableKey(v); };"),
    '🔴 QKW-READER: quoteKey() is the secret\'s value through usableKey, null when unbound or unusable');
  // sensitivity: a re-added environment read, in index.js or deep in the graph, is caught; so is a second read of the secret
  const plant = (file, extra) => envProblems(GRAPH, (f) => (f === file ? `${read(f)}\n${extra}\n` : read(f)));
  assert.ok(plant('index.js', 'const k = process.env.QUOTE_TOKEN_KEY_V1;').length >= 1, 'a process.env read of the new name is caught');
  assert.ok(plant('quote-issue.js', "const k = process.env['QUOTE_TOKEN_SECRET'];").length >= 1, 'a bracket read of the old name, in a loaded module, is caught');
  assert.ok(plant('token-gate.js', 'const s = QUOTE_TOKEN_KEY_V1;').some((p) => p.startsWith('token-gate.js: names the secret')), 'the secret named outside index.js is caught');
  assert.ok(plant('index.js', 'const again = QUOTE_TOKEN_KEY_V1.value();').some((p) => /read exactly once/.test(p)), 'a second read of the secret is caught');
  ok(`one source: none of the ${GRAPH.length} files the server loads reads an environment variable for the key; the secret is defined once and read once, in quoteKey()`);
}

// ── 2. ONE RULE ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
{
  const definers = GRAPH.filter((f) => /MIN_KEY_BYTES\s*=|(?:const|function)\s+usableKey\b/.test(read(f)));
  assert.deepStrictEqual(definers, ['quote-key.js'], '🔴 QKW-ONE-RULE: usableKey / MIN_KEY_BYTES are defined in quote-key.js only');
  for (const f of ['quote-token.js', 'quote-issue.js']) assert.ok(/const \{ usableKey \} = require\('\.\/quote-key'\);/.test(read(f)), `🔴 QKW-RULE-IMPORT: ${f} imports usableKey from quote-key.js`);
  const tok = read('quote-token.js');
  const sign = tok.slice(tok.indexOf('function signQuoteToken('), tok.indexOf('function verifyQuoteToken('));
  const verify = tok.slice(tok.indexOf('function verifyQuoteToken('));
  for (const [name, body, refusal] of [['signQuoteToken', sign, "throw new Error('quote_key_unusable')"], ['verifyQuoteToken', verify, "reason: 'key_unavailable'"]]) {
    const guardAt = body.indexOf('usableKey(secret) === null'); const hmacAt = body.indexOf('crypto.createHmac(');
    assert.ok(guardAt > 0 && hmacAt > guardAt && body.slice(guardAt, hmacAt).includes(refusal), `🔴 QKW-BACKSTOP-FIRST: ${name} refuses an unusable key before its HMAC`);
    assert.strictEqual(count(body, 'crypto.createHmac('), 1, `${name} computes one HMAC`);
  }
  ok('one rule: quote-key.js states it; the signer and the issuer import it; each backstop stands before its HMAC');
}

// ── 3. THE BINDING SET, DERIVED ─────────────────────────────────────────────────────────────────────────────────────────────────
// index.js's top-level statements (a line starting at column 0 opens one). Each has an OWNER name: `exports.X = …` ⇒ export X;
// `const|let|var X = …`, `function X`, `async function X` ⇒ X; `X.method(…)` ⇒ X (an express app's routes belong to the app).
// A statement USES the key when it calls quoteKey(). An export REACHES it when its statement — or any owner it names, transitively —
// uses it. The bound set is the exports whose statement lists the secret.
// Comments and string / template text are blanked first (a name in a comment or a string is a mention, not a reference), keeping every
// line break so the statements still start where they did.
function codeOnly(src) {
  let out = ''; let i = 0; const n = src.length;
  const blank = (t) => t.replace(/[^\n]/g, ' ');
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { const j = src.indexOf('\n', i); const e = j < 0 ? n : j; out += blank(src.slice(i, e)); i = e; continue; }
    if (c === '/' && d === '*') { const j = src.indexOf('*/', i + 2); const e = j < 0 ? n : j + 2; out += blank(src.slice(i, e)); i = e; continue; }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1; while (j < n && src[j] !== c) { if (src[j] === '\\') j += 1; if (c !== '`' && src[j] === '\n') break; j += 1; }
      out += c + blank(src.slice(i + 1, j)) + (j < n ? src[j] : ''); i = j + 1; continue;
    }
    out += c; i += 1;
  }
  return out;
}
function bindingFacts(rawIdx) {
  const idx = codeOnly(rawIdx);
  const lines = idx.split('\n'); const stmts = []; let cur = null;
  const owner = (l) => { let m;
    if ((m = /^exports\.([A-Za-z0-9_$]+)\s*=/.exec(l))) return { name: m[1], exported: true };
    if ((m = /^(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=/.exec(l))) return { name: m[1], exported: false };
    if ((m = /^(?:async\s+)?function\s*\*?\s*([A-Za-z0-9_$]+)/.exec(l))) return { name: m[1], exported: false };
    if ((m = /^([A-Za-z0-9_$]+)\.[A-Za-z0-9_$]+\(/.exec(l))) return { name: m[1], exported: false };
    return null; };
  for (const l of lines) {
    const o = /^[A-Za-z]/.test(l) ? owner(l) : null;
    if (o) { cur = { ...o, text: '' }; stmts.push(cur); }
    else if (/^[A-Za-z]/.test(l)) cur = null;   // some other top-level statement: owned by nobody
    if (cur) cur.text += `${l}\n`;
  }
  const names = [...new Set(stmts.map((s) => s.name))];
  const textOf = new Map(); for (const s of stmts) textOf.set(s.name, (textOf.get(s.name) || '') + s.text);
  const uses = (name) => /\bquoteKey\(\)/.test(textOf.get(name)) && name !== 'quoteKey';
  const refs = new Map(names.map((nm) => [nm, names.filter((o) => o !== nm && o !== 'quoteKey' && new RegExp(`(?<![A-Za-z0-9_$.])${o.replace(/\$/g, '\\$')}(?![A-Za-z0-9_$]|\\s*:)`).test(textOf.get(nm)))]));
  const reaches = (name, seen = new Set()) => { if (seen.has(name)) return false; seen.add(name); return uses(name) || refs.get(name).some((o) => reaches(o, seen)); };
  const exported = [...new Set(stmts.filter((s) => s.exported).map((s) => s.name))];
  return { exported, reach: exported.filter((e) => reaches(e)).sort(), bound: exported.filter((e) => /secrets:\s*\[[^\]]*\bQUOTE_TOKEN_KEY_V1\b[^\]]*\]/.test(textOf.get(e))).sort(), users: names.filter(uses).sort() };
}
{
  const idx = read('index.js');
  const F = bindingFacts(idx);
  assert.ok(F.exported.length > 60, `premise — index.js's exports were found (${F.exported.length})`);
  assert.deepStrictEqual(F.reach, F.bound, `🔴 QKW-BINDING: the secret is bound on exactly the functions that reach quoteKey()\n  reach: ${F.reach.join(', ')}\n  bound: ${F.bound.join(', ')}`);
  assert.deepStrictEqual(F.bound, ['chargeOnlineOrder', 'createOrder', 'placeSdkOrder', 'quoteOrder', 'quoteRedemption'], '🔴 QKW-BINDING-FIVE: the derived set is the five priced endpoints (PLAN §2.5)');
  // placeSdkOrder reaches it only THROUGH the card app it mounts: the walk is transitive, not a text search of the export
  const sdk = idx.slice(idx.indexOf('exports.placeSdkOrder = onRequest('), idx.indexOf('exports.placeSdkOrder = onRequest(') + 600);
  assert.ok(!/quoteKey\(\)/.test(sdk) && idx.includes('placeSdkApp.use(chargeOnlineApp);'), 'premise — placeSdkOrder names no key itself; it mounts the card app');
  // sensitivity: a binding dropped from one function, and a binding on a function that never reaches the key, are both caught
  const dropped = bindingFacts(idx.replace(', secrets: [QUOTE_TOKEN_KEY_V1] },', ' },'));
  assert.notDeepStrictEqual(dropped.reach, dropped.bound, 'a binding dropped from quoteRedemption is caught');
  assert.ok(dropped.reach.includes('quoteRedemption') && !dropped.bound.includes('quoteRedemption'), 'and it is quoteRedemption that is named');
  const sdkDropped = bindingFacts(idx.replace("require('./payments/sdk/secrets').SDK_PP_CONFIG, QUOTE_TOKEN_KEY_V1],", "require('./payments/sdk/secrets').SDK_PP_CONFIG],"));
  assert.ok(sdkDropped.reach.includes('placeSdkOrder') && !sdkDropped.bound.includes('placeSdkOrder'), 'a binding dropped from placeSdkOrder (which reaches the key only through the mounted app) is caught');
  const extra = bindingFacts(idx.replace('secrets: [ROUTES_API_KEY]', 'secrets: [ROUTES_API_KEY, QUOTE_TOKEN_KEY_V1]'));
  assert.ok(extra.bound.length > F.bound.length && extra.reach.length === F.reach.length, 'a binding on a function that never reaches the key is caught');
  const newUser = bindingFacts(`${idx}\nexports.someNewEndpoint = onRequest({ region: 'us-central1' }, async (req, res) => { res.json(quoteKey() ? 1 : 0); });\n`);
  assert.ok(newUser.reach.includes('someNewEndpoint') && !newUser.bound.includes('someNewEndpoint'), 'a new function that reaches the key unbound is caught');
  ok(`the binding set is derived: ${F.bound.join(', ')} reach quoteKey() and hold the secret; no other of ${F.exported.length} exports does either`);
}

// ── 4. THE CALLERS OF THE KEYED ENTRY POINTS ────────────────────────────────────────────────────────────────────────────────────
{
  const ENTRY = /\b(signQuoteToken|verifyQuoteToken|issueQuote|gateConfirmedNet|applyConfirmedNetGate|gateInputFromRequest|placementAudOf|quoteRedemptionCore)\(/g;
  const callers = {};
  for (const f of GRAPH) { const hits = [...new Set([...read(f).replace(/^\s*(?:async\s+)?function\s+\w+\(/gm, 'function (').matchAll(ENTRY)].map((m) => m[1]))].sort(); if (hits.length) callers[f] = hits; }
  // each keyed entry point takes its key from its caller; the chain ends in index.js, the only file that can produce one
  assert.deepStrictEqual(callers, {
    'index.js': ['applyConfirmedNetGate', 'gateInputFromRequest', 'issueQuote', 'placementAudOf', 'quoteRedemptionCore'],
    'marketing/offer-wire.js': ['verifyQuoteToken'],            // placementAudOf(token, key, now): the key is its caller's
    'quote-issue.js': ['signQuoteToken'],                       // issueQuote({ key }): the key is its caller's
    'rewards-redeem-intake.js': ['issueQuote'],                 // quoteRedemptionCore(db, { quoteKey }): the key is its caller's
    'token-gate.js': ['gateConfirmedNet', 'verifyQuoteToken'],  // the gate input's `secret`: the key is its caller's
  }, '🔴 QKW-CALLERS: the callers of the keyed entry points are these, and only index.js starts a chain');
  assert.ok(/key: quoteKey\b/.test(read('rewards-redeem-intake.js')) && /const secret = usableOrWarn\(key\);/.test(read('quote-issue.js')), '🔴 QKW-PASS-THROUGH: the two pass-through modules hand on the key they were given');
  const idx = read('index.js');
  assert.strictEqual(count(idx, 'secret: quoteKey(),'), 2, '🔴 QKW-GATE-KEY: both price gates (cash, card) take quoteKey()');
  assert.strictEqual(count(idx, 'OFW.placementAudOf(body.quote_token, quoteKey(), Date.now())'), 2, '🔴 QKW-AUD-KEY: both placements read the audience evidence with quoteKey()');
  assert.strictEqual(count(idx, 'issueQuote({ key: quoteKey(),'), 1, '🔴 QKW-ISSUE-KEY: quoteOrder issues with quoteKey()');
  assert.strictEqual(count(idx, 'quoteKey: quoteKey() });'), 1, '🔴 QKW-REDEEM-KEY: quoteRedemption issues with quoteKey()');
  assert.strictEqual(count(idx, 'quoteKey()'), 6, '🔴 QKW-KEY-USES: quoteKey() is called at those six sites and nowhere else');
  ok('every keyed entry point is handed its key by its caller, and each chain starts at one of six quoteKey() sites in index.js');
}

// ── 5. THE IN-APP CARD PATH PASSES THE PRICE GATE BEFORE ITS ONE CHARGE ─────────────────────────────────────────────────────────
function finishProblems(fin, idx) {
  const out = [];
  const at = fin.indexOf('async function finishSdk(deps, c) {');
  if (at < 0) return ['finishSdk not found'];
  const body = fin.slice(at, fin.indexOf('\nmodule.exports', at));
  const gateAt = body.indexOf('const applied = await c.runGate(stored.total_cents);');
  const refuseAt = body.indexOf('if (applied && applied.refuse) return { status: applied.refuse.status, body: applied.refuse.body };');
  const chargeAt = body.indexOf('await C.placeOriginal(');
  if (count(body, 'c.runGate(') !== 1 || gateAt < 0) out.push('finishSdk calls the gate exactly once, awaited, on the stored total');
  if (count(fin, 'placeOriginal(') !== 1 || chargeAt < 0) out.push('finishSdk has exactly one charge call');
  if (!(gateAt >= 0 && refuseAt > gateAt && chargeAt > refuseAt)) out.push('the gate, then its refusal, then the charge — in that order');
  // straight line: between the gate and the charge no branch can skip the refusal (the gate call is not inside an if / try / loop of its own)
  const before = body.slice(0, gateAt);
  const depth = count(before, '{') - count(before, '}');
  if (depth !== 1) out.push(`the gate call is at the function's top level (depth ${depth})`);
  const depthCharge = count(body.slice(0, chargeAt), '{') - count(body.slice(0, chargeAt), '}');
  if (depthCharge !== 1) out.push(`the charge call is at the function's top level (depth ${depthCharge})`);
  if (count(idx, 'runGate: (recordedTotalCents) => runGate(recordedTotalCents, async () => {}),') !== 1) out.push('index.js hands finishSdk the handler\'s own runGate');
  const def = idx.indexOf('const runGate = async (recordedTotalCents, releaseHold) =>');
  if (def < 0 || !idx.slice(def, def + 1500).includes('secret: quoteKey(),')) out.push('the handler\'s runGate applies the price gate with quoteKey()');
  return out;
}
{
  const fin = read('payments/sdk/finish.js'); const idx = read('index.js');
  assert.deepStrictEqual(finishProblems(fin, idx), [], '🔴 QKW-SDK-GATE: the in-app card path runs the price gate before its one charge, on its one path');
  // sensitivity
  assert.ok(finishProblems(fin.replace('const applied = await c.runGate(stored.total_cents);', 'const applied = null;'), idx).length >= 1, 'the gate call removed is caught');
  assert.ok(finishProblems(fin.replace('const applied = await c.runGate(stored.total_cents);', 'let applied = null; if (!reused) { applied = await c.runGate(stored.total_cents); }'), idx).length >= 1, 'the gate made conditional is caught');
  assert.ok(finishProblems(fin.replace('if (applied && applied.refuse) return { status: applied.refuse.status, body: applied.refuse.body };', ''), idx).length >= 1, 'the refusal removed is caught');
  assert.ok(finishProblems(fin, idx.replace('runGate: (recordedTotalCents) => runGate(recordedTotalCents, async () => {}),', 'runGate: async () => null,')).length >= 1, 'a stub gate handed to finishSdk is caught');
  ok('finishSdk: one awaited gate call at the top level, its refusal returned, then the one charge call; index.js hands it the handler\'s own gate');
}
console.log(`\nquote-key-wiring.guard: OK (${n})`);
