'use strict';
// G6 S1 D-1 (PLAN-5f-G6-B13-admin-cores r0 §1 + advisor D1 2026-12-02) — access/platform-admin.js: the ONE Sherpa-admin gate.
// `admit` moved here unchanged from delivery/pricing-admin-core.js; its four users (the Envío pair, the delivery-PIN pair, the branch
// lifecycle core) import it from here. The cells drive the REAL endpoint cores, so the gate each one answers with is the moved one.
// Run: node access/platform-admin.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { fakeRtdb } = require('../test/_fake-rtdb-sdk');

process.on('uncaughtException', (e) => { const m = /(PA-[A-Z0-9-]+)/.exec(String((e && e.message) || '')); if (m) console.error(`✗ ${m[1]}`); console.error(e); process.exit(1); });
process.on('unhandledRejection', (e) => { throw e; });
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);

const TOKENS = { t_admin: { uid: 'tbadmin' }, t_staff: { uid: 'tbstaff' }, t_cust: { uid: 'tbc', customer: true }, t_hh: { uid: 'tbh', handheld: true },
  t_slash: { uid: 'tbadmin/x' }, t_str: { uid: 'tbstr' }, t_nouid: {} };
const req = (tok, body, method = 'POST') => ({ method, get: (h) => (String(h).toLowerCase() === 'authorization' && tok ? `Bearer ${tok}` : null), body });
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad'); return TOKENS[t]; };
function world({ adminReadFails = false } = {}) {
  const db = fakeRtdb({ platform_admins: { tbadmin: true, tbstr: 'true' }, platform_config: { membership_writes_enabled: true } }, { strict: true });
  if (adminReadFails) { const ref = db.ref; db.ref = (p) => (String(p).startsWith('platform_admins') ? { once: async () => { throw new Error('down'); } } : ref(p)); }
  return db;
}
// every refusal the gate can give, and the one admission
const TABLE = [
  ['no token', null, {}, { status: 401, body: { error: 'missing_bearer_token' } }],
  ['an unverifiable token', 't_forged', {}, { status: 401, body: { error: 'invalid_credentials' } }],
  ['a token with no uid', 't_nouid', {}, { status: 401, body: { error: 'invalid_credentials' } }],
  ['a customer token', 't_cust', {}, { status: 403, body: { error: 'not_authorized' } }],
  ['a handheld token', 't_hh', {}, { status: 403, body: { error: 'not_authorized' } }],
  ['a uid that is not one path segment', 't_slash', {}, { status: 403, body: { error: 'not_authorized' } }],
  ['a signed-in non-admin', 't_staff', {}, { status: 403, body: { error: 'not_authorized' } }],
  ['a platform_admins value that is not boolean true', 't_str', {}, { status: 403, body: { error: 'not_authorized' } }],
  ['the admin read failing', 't_admin', { adminReadFails: true }, { status: 503, body: { error: 'unavailable', retryable: true } }],
];

(async () => {
  const PA = require('./platform-admin');

  // ── 1. the gate itself ──
  for (const [label, tok, w, want] of TABLE) {
    const r = await PA.admit({ verifyIdToken, db: world(w) }, req(tok));
    assert.deepStrictEqual(r, { fail: want }, `PA-ADMIT: ${label}`);
  }
  assert.deepStrictEqual(await PA.admit({ verifyIdToken, db: world() }, req('t_admin')), { uid: 'tbadmin' }, 'PA-ADMIT: the admin is admitted with their uid');
  {
    const db = world(); const seen = []; const ref = db.ref; db.ref = (p) => { seen.push(String(p)); return ref(p); };
    for (const tok of [null, 't_forged', 't_cust', 't_hh', 't_slash']) await PA.admit({ verifyIdToken, db }, req(tok));
    assert.deepStrictEqual(seen, [], 'PA-ADMIT-NO-READ: a refused credential reads nothing');
    await PA.admit({ verifyIdToken, db }, req('t_staff'));
    assert.deepStrictEqual(seen, ['platform_admins/tbstaff'], 'PA-ADMIT-NO-READ: a signed-in caller costs exactly their own admin flag');
  }
  ok('admit: every refusal (401 / 403 / 503) and the one admission; a refused credential reads nothing');

  // ── 2. ONE gate: the four users answer with it, through their REAL cores ──
  const PRICING = require('../delivery/pricing-admin-core');
  const LIFE = require('../portal/branch-lifecycle-core');
  const PIN = require('../delivery-pin-admin').makePinAdmin({ verifyIdToken, getDatabase: () => PIN.db, readRegistry: async () => ({ ok: true, fresh: true, ids: [] }) });
  const viaRes = async (fn, r) => { let out = null; const res = { status(s) { out = { status: s }; return res; }, json(b) { out.body = b; return res; }, set() { return res; } }; await fn(r, res); return out; };
  const DAY = { open: true, start: '11:00', end: '22:00' };
  const DRAFT_BODY = { brand_id: 'tb_nadie', hours: { sun: DAY, mon: DAY, tue: DAY, wed: DAY, thu: DAY, fri: DAY, sat: DAY }, location_name: 'Centro', op_id: 'op1', phone: '+50499990000', prep_default_min: 20 };
  const USERS = {
    getDeliveryPricing: (db, tok) => PRICING.getDeliveryPricingCore({ db, verifyIdToken, readRegistry: async () => ({ ok: true, fresh: true, ids: [] }) }, req(tok, undefined, 'GET')),
    setDeliveryPricing: (db, tok) => PRICING.setDeliveryPricingCore({ db, verifyIdToken, timestamp: () => 1, readRegistry: async () => ({ ok: true, fresh: true, ids: [] }) }, req(tok, {})),
    getDeliveryPinConfig: (db, tok) => { PIN.db = db; return viaRes(PIN.getDeliveryPinConfig, req(tok, undefined, 'GET')); },
    setDeliveryPinConfig: (db, tok) => { PIN.db = db; return viaRes(PIN.setDeliveryPinConfig, req(tok, {})); },
    // the lifecycle cores check their body's shape before the gate, so each gets a well-formed one (an unknown brand / branch)
    createBranchDraft: (db, tok) => LIFE.createBranchDraftCore({ db, verifyIdToken, now: () => 1 }, req(tok, DRAFT_BODY)),
    setBranchActive: (db, tok) => LIFE.setBranchActiveCore({ db, verifyIdToken, now: () => 1 }, req(tok, { rid: 'tb_nadie', active: true, expectedVersion: 1 })),
    deleteBranchDraft: (db, tok) => LIFE.deleteBranchDraftCore({ db, verifyIdToken, now: () => 1 }, req(tok, { rid: 'tb_nadie', expectedVersion: 'd.x.1.1' })),
  };
  const origErr = console.error; const origLog = console.log; console.error = () => {}; console.log = () => {};
  try {
    for (const [name, call] of Object.entries(USERS)) {
      for (const [label, tok, w, want] of TABLE) {
        const r = await call(world(w), tok);
        assert.deepStrictEqual({ status: r.status, error: r.body && r.body.error }, { status: want.status, error: want.body.error }, `PA-ONE-GATE: ${name} with ${label}`);
      }
      const admitted = await call(world(), 't_admin');
      assert.ok(admitted.status !== 401 && !(admitted.status === 403 && admitted.body.error === 'not_authorized'), `PA-ONE-GATE: ${name} lets the admin past the gate (got ${admitted.status})`);
    }
  } finally { console.error = origErr; console.log = origLog; }
  ok(`the ${Object.keys(USERS).length} existing admin endpoints answer every refusal exactly as the gate does, and admit the admin`);

  // ── 3. one definition, imported by name from one place ──
  const ROOT = path.join(__dirname, '..');
  const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const IMPORTERS = { 'delivery/pricing-admin-core.js': "require('../access/platform-admin')", 'delivery-pin-admin.js': "require('./access/platform-admin')", 'portal/branch-lifecycle-core.js': "require('../access/platform-admin')" };
  for (const [f, need] of Object.entries(IMPORTERS)) {
    assert.ok(src(f).includes(need), `PA-ONE-DEFINITION: ${f} imports the gate from access/platform-admin.js`);
    assert.ok(!/admit\s*\}?\s*=\s*require\('[^']*pricing-admin-core'\)/.test(src(f)), `PA-ONE-DEFINITION: ${f} no longer takes admit from the pricing core`);
  }
  assert.ok(!/async function admit\b/.test(src('delivery/pricing-admin-core.js')), 'PA-ONE-DEFINITION: the pricing core no longer defines admit');
  assert.strictEqual(require('../delivery/pricing-admin-core').admit, undefined, 'PA-ONE-DEFINITION: the pricing core no longer exports admit');
  const walk = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true }).flatMap((e) => (e.name === 'node_modules' || e.name.startsWith('.') ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const readers = walk('.').filter((f) => f.endsWith('.js') && !/\.test\.js$/.test(f) && !/^tools\//.test(f) && /platform_admins\/\$\{/.test(src(f)));
  // portal/ops-core.js reads the same flag for getMyBranches' READ MODEL (which rows an admin sees) — a view input, never an admission
  assert.deepStrictEqual(readers.sort(), ['access/platform-admin.js', 'portal/ops-core.js'], 'PA-ONE-DEFINITION: the gate is the one ADMISSION that reads platform_admins/{uid}');
  ok('one definition: the three importing modules take it from access/platform-admin.js; no other module admits by platform_admins/{uid}');

  console.log(`platform-admin: OK (${n})`);
})();
