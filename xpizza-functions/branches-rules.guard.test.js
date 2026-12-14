'use strict';
// ORCHESTRATION O1a T6 (PLAN-multi-location-orchestration r3.1 §2, §4; advisor ruling 2026-10-20 "every identity write bumps
// version") — STATIC guard over xpizza-reference/database.rules.json + the client bundles. The behaviour is proved in the emulator
// (test/branches-rules.emulator.test.js); this pins the shapes so a later edit cannot drop them silently.
//   1. server-only: brand_ops (the per-brand lifecycle lock), branch_op_ids, rid_reservations, brand_branch_names, route_pins (root) and restaurants/{rid}/draft
//      are explicit {.read:false, .write:false} with NO grant beneath.
//   2. identity: NO client writes it (B7 §0: `.write` is false in all three rules variants — server writers only); the validators
//      stay: version bumps by EXACTLY 1; hub ranges; address / active_changed_at / same-day 7-day hours.
//   3. NO live client identity writer: no client app source writes (set / update / transaction / remove / push) a path containing
//      `/identity` — the premise that lets rule 2 ship without breaking anything live (sensitivity: a planted writer is caught).
// Run: node branches-rules.guard.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const REPO = path.join(__dirname, '..');
const rules = JSON.parse(fs.readFileSync(path.join(REPO, 'xpizza-reference', 'database.rules.json'), 'utf8')).rules;

const grants = (node, at = '') => {
  const out = [];
  if (!node || typeof node !== 'object') return out;
  for (const [k, v] of Object.entries(node)) {
    if ((k === '.read' || k === '.write') && v !== false) out.push(`${at}/${k}`);
    else if (v && typeof v === 'object') out.push(...grants(v, `${at}/${k}`));
  }
  return out;
};
for (const k of ['brand_ops', 'branch_op_ids', 'rid_reservations', 'id_claims', 'id_claims_meta', 'brand_branch_names', 'route_pins']) {
  assert.ok(rules[k], `FAIL: /${k} rule missing`);
  assert.deepStrictEqual([rules[k]['.read'], rules[k]['.write']], [false, false], `FAIL: /${k} must be an explicit server-only deny`);
  assert.deepStrictEqual(grants(rules[k]), [], `FAIL: /${k} has a grant beneath`);
}
const R = rules.restaurants.$restaurant_id;
assert.ok(R.draft && R.draft['.read'] === false && R.draft['.write'] === false && !grants(R.draft).length, 'FAIL: restaurants/{rid}/draft must be server-only');
assert.ok(!('.write' in R) && !('.read' in R), 'FAIL: restaurants/{rid} must not grant (a parent grant would cascade into draft)');
assert.ok(!('.write' in rules) && !('.write' in rules.restaurants), 'FAIL: no root / restaurants cascade');
ok('server-only: the 5 orchestration roots + restaurants/{rid}/draft are explicit denies with no grant beneath; no cascading parent grant');

const id = R.identity;
// B7 §0 (rule 2): NO client writes the identity — in all three rules variants. The validators below stay as written.
for (const v of ['database.rules.json', 'f2-narrow/N-human.rules.json', 'f2-narrow/N-full.rules.json']) {
  const vid = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'xpizza-reference', v), 'utf8')).rules.restaurants.$restaurant_id.identity;
  assert.strictEqual(vid['.write'], false, `FAIL: ${v} — restaurants/{rid}/identity .write must be false (server writers only)`);
  assert.deepStrictEqual(Object.entries(vid).filter(([k, x]) => k !== '.write' && JSON.stringify(x).includes('".write"')), [], `FAIL: ${v} — no grant beneath the identity`);
}
assert.ok(id['.validate'].endsWith("&& (!data.exists() || newData.child('version').val() === data.child('version').val() + 1)"),
  'FAIL: identity .validate must require version + 1 on every non-admin write');
assert.strictEqual(id.version['.validate'], "newData.isNumber() && (!data.exists() || newData.val() === data.val() + 1)");
assert.strictEqual(id.hub_lat['.validate'], 'newData.isNumber() && newData.val() >= -90 && newData.val() <= 90', 'FAIL: hub_lat is a number in [-90, 90]');
assert.strictEqual(id.hub_lng['.validate'], 'newData.isNumber() && newData.val() >= -180 && newData.val() <= 180');
assert.strictEqual(id.active_changed_at['.validate'], 'newData.isNumber()');
assert.match(id.address_line['.validate'], /length >= 1 && newData\.val\(\)\.length <= 120/, 'FAIL: address_line is 1–120 characters');
assert.match(id.address_reference['.validate'], /length <= 120/);
const day = id.hours.$day;
for (const d of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']) assert.ok(day['.validate'].includes(`$day === '${d}'`), `FAIL: hours admits ${d}`);
assert.ok(/start'\)\.val\(\) < newData\.child\('end'\)\.val\(\)/.test(day['.validate']), 'FAIL: hours are same-day (start < end)');
assert.ok(day['.validate'].includes("newData.child('open').val() === false ? !newData.hasChildren(['start']) && !newData.hasChildren(['end']) : ("), 'FAIL: a closed day carries no times');
assert.strictEqual(day.$other['.validate'], false, 'FAIL: a day carries only open / start / end');
ok('identity: server-only in all three rules variants (no client write, no grant beneath); version EXACTLY +1 on every non-admin write (node + leaf); hub ranges; address / active_changed_at / same-day 7-day hours validators');

// 3. no live client identity writer
// every shipped client surface: the named apps (incl. the customer app and its native shell) + ANY top-level folder serving an index.html
const CLIENT_DIRS = ['xpizza-dashboard', 'xpizza-dispatch', 'xpizza-dispatch-mobile', 'xpizza-portal', 'xpizza-kitchen', 'xpizza-handheld', 'xpizza-orders',
  'xpizza-track', 'xpizza-driver', 'xpizza-catering', 'xpizza-factura', 'la-musa-orders', 'platform', 'customer-app', 'customer-app-native'];
const SERVED = fs.readdirSync(REPO, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && fs.existsSync(path.join(REPO, e.name, 'index.html'))).map((e) => e.name);
const SCAN_DIRS = [...new Set([...CLIENT_DIRS, ...SERVED])].sort();
// An identity path token, and a write in any of the three shapes a client can take (Codex #536 #3):
//   line   the path and the write call on one line;
//   chain  ONE statement over several lines (no `;` in between): a ref of the path … .set( — or update( ref( … the path;
//   ref    a name bound to an identity path, written anywhere later in the file (name.update( — or update(name, …).
const IDENT_SRC = '(?:\\/identity\\b|child\\(\\s*[\'"`]identity[\'"`]\\s*\\))';
const VERB = '(?:set|update|runTransaction|transaction|remove|push)';
const IDENT = new RegExp(IDENT_SRC);
const WRITE = new RegExp(`\\b${VERB}\\s*\\(`);
const CHAIN = [
  new RegExp(`${IDENT_SRC}[^;]{0,240}?\\)\\s*\\.\\s*${VERB}\\s*\\(`, 'g'),
  new RegExp(`\\b${VERB}\\s*\\(\\s*[\\w.]+\\s*\\([^;]{0,240}?${IDENT_SRC}`, 'g'),
];
const BOUND = new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=[^;=]{0,240}?${IDENT_SRC}|\\b(\\w+)\\s*=\\s*[\\w.]+\\s*\\([^;=]{0,240}?${IDENT_SRC}`, 'g');
const lineOf = (src, at) => src.slice(0, at).split('\n').length;
function scan(files) {
  const hits = new Set();
  for (const [f, src] of files) {
    src.split('\n').forEach((line, i) => { if (IDENT.test(line) && WRITE.test(line)) hits.add(`${f}:${i + 1}`); });
    for (const re of CHAIN) for (const m of src.matchAll(re)) hits.add(`${f}:${lineOf(src, m.index)}`);
    for (const m of src.matchAll(BOUND)) {
      const name = m[1] || m[2];
      const use = new RegExp(`\\b${name}\\s*\\.\\s*${VERB}\\s*\\(|\\b${VERB}\\s*\\(\\s*${name}\\b`, 'g');
      for (const u of src.matchAll(use)) hits.add(`${f}:${lineOf(src, u.index)}`);
    }
  }
  return [...hits].sort();
}
const sources = [];
const walk = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    // `fixtures`: test-data generators run by node against an in-memory store (never shipped, never a Firebase client)
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'fixtures' && !e.name.startsWith('.')) walk(p); } else if (/\.(m?js|html)$/.test(e.name) && !/\.test\./.test(e.name)) sources.push([path.relative(REPO, p), fs.readFileSync(p, 'utf8')]);
  }
};
for (const d of SCAN_DIRS) walk(path.join(REPO, d));
for (const d of ['customer-app', 'xpizza-portal', 'xpizza-dispatch']) assert.ok(sources.some(([f]) => f.startsWith(d + path.sep)), `FAIL: premise — ${d} sources are scanned`);
for (const d of ['customer-app', 'customer-app-native']) assert.ok(SCAN_DIRS.includes(d), `FAIL: ${d} is in the scanned surfaces`);
sources.push(['index.html', fs.readFileSync(path.join(REPO, 'index.html'), 'utf8')]);
assert.ok(sources.length > 50, `premise: the client sources were found (${sources.length})`);
assert.deepStrictEqual(scan(sources), [], 'FAIL: a client app writes an identity path — the version-bump rule would break it');
const readers = sources.filter(([, s]) => /restaurants\/\$\{rid\}\/identity\/name/.test(s)).map(([f]) => f).sort();
assert.deepStrictEqual(readers, ['xpizza-dispatch-mobile/xpizza-delivery.js', 'xpizza-dispatch/xpizza-delivery.js'], 'premise: the known identity READERS are seen (banner name)');
// sensitivity: each write shape is caught; a read is not
const planted = (src) => scan([['planted.js', src]]);
assert.deepStrictEqual(planted("await update(ref(db, `restaurants/${rid}/identity`), { hours });"), ['planted.js:1'], 'FAIL: sensitivity — a one-line client writer is caught');
assert.deepStrictEqual(planted("const r = db.ref(`restaurants/${rid}/identity`);\nconst x = 1;\nawait r.update({ hours });"), ['planted.js:3'], 'FAIL: sensitivity — a reference bound on one line and written on another is caught');
assert.deepStrictEqual(planted("const r = ref(db, 'restaurants/' + rid + '/identity');\nawait set(r, next);"), ['planted.js:2'], 'FAIL: sensitivity — a modular write through a bound reference is caught');
assert.deepStrictEqual(planted("let node;\nnode = db.ref('restaurants/x/identity/hours');\nnode.remove();"), ['planted.js:3'], 'FAIL: sensitivity — a reference assigned later is caught');
assert.deepStrictEqual(planted("await db.ref(`restaurants/${rid}/identity`)\n  .child('phone')\n  .set(p);"), ['planted.js:1'], 'FAIL: sensitivity — a chained write over several lines is caught');
assert.deepStrictEqual(planted("await runTransaction(\n  ref(db, `restaurants/${rid}/identity`),\n  fn);"), ['planted.js:1'], 'FAIL: sensitivity — a multi-line modular write is caught');
assert.deepStrictEqual(planted("db.ref('restaurants/' + rid).child('identity').update({ name });"), ['planted.js:1'], 'FAIL: sensitivity — a child(\'identity\') write is caught');
assert.deepStrictEqual(planted("const r = db.ref(`restaurants/${rid}/identity/name`);\nconst s = await r.once('value');\nr.on('value', cb);\nconst v = await get(ref(db, `restaurants/${rid}/identity`));"), [], 'FAIL: a read of an identity path is not a writer');
ok(`NO live client identity writer across ${sources.length} client sources (only the dispatch banner reads identity/name); a planted writer is caught`);

console.log(`\nbranches-rules.guard: OK (${n})`);
