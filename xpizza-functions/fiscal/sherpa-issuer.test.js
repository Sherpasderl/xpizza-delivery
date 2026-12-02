'use strict';
// PAYOUTS S8 — the Sherpa issuer (fiscal/sherpa-issuer.js) + the owner's CAI activation CLI (tools/sherpa-cai-core.js) on the honest RTDB
// model. Every version is written by the REAL CLI body (runCli: arguments → the owner gate → the activation transaction), the owner being
// a test principal listed in the injected owners. r3 §3.2 / r4 R6 tests: a crash before / during / after the transaction; two concurrent
// issuers on one doc_key (one number); an expired or exhausted range (no number used, an alert); an activation during an issuance; an NC
// before its factura (refused) and after it (the original's binding copied).
// OWED (the stacked S5 slice): doc_key + input_digest from the committed bundle's document manifest — here they are sha256 test keys.
// Run: node fiscal/sherpa-issuer.test.js
const assert = require('assert');
const crypto = require('crypto');
const { makeHonestDb } = require('../_honest-rtdb-model');
const ISS = require('./sherpa-issuer');
const CLI = require('../tools/sherpa-cai-core');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
async function cell(label, fn) { try { await fn(); } catch (e) { console.error(`  ✗ ${label}`); throw e; } ok(label); }
const H = 3600000; const DAY = 24 * H;
const T0 = Date.UTC(2026, 11, 14, 18);                    // Mon 2026-12-14 12:00 HN
const OWNER = 'owner@example.com';
const key = (s) => crypto.createHash('sha256').update(s).digest('hex');
const DIG = key('input-1'); const DIG2 = key('input-2');
// test SAR data (shape-valid, not real): the factura and nc ranges under their own prefixes
const VER = (o = {}) => ({ cai: 'A1B2C3-D4E5F6-A1B2C3-D4E5F6-A1B2C3-D4', prefix: '000-001-01', range_start: 1, range_end: 500, fecha_limite: '2027-06-30',
  issuer: { razon_social: 'Sherpa Test S. de R.L.', rtn: '08019999999999', address: 'Tegucigalpa' }, ...o });
const NCV = (o = {}) => VER({ prefix: '000-001-03', ...o });

function world({ now = T0, hooks = {} } = {}) {
  const c = { t: now, connected: true };
  const db = makeHonestDb({}, { now: () => c.t, ...hooks });
  // the SDK's .info/connected (ref.on / ref.off 'value'), which the model has no notion of: connected unless a cell sets c.connected = false
  const ref = db.ref.bind(db);
  // like the SDK with a cached value, on() calls back SYNCHRONOUSLY; off() without a callback would drop every listener, so it throws here
  db.ref = (p) => (p === '.info/connected' ? { on: (ev, cb) => { cb({ val: () => c.connected }); return cb; }, off: (ev, cb) => { if (typeof cb !== 'function') throw new Error('off() without a callback'); } } : ref(p));
  return { c, db };
}
// the REAL CLI body ⇒ { code, out, err }
async function cli(db, c, argv, file, { email = OWNER, source = 'user_token' } = {}) {
  const out = []; const err = [];
  const code = await CLI.runCli({ argv, resolvePrincipalInfo: async () => ({ email, source }), getDb: () => db, serverNow: () => c.t,
    out: (s) => out.push(s), err: (s) => err.push(s), owners: [OWNER], readFile: () => JSON.stringify(file) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}
const activate = (db, c, type, cv, v) => cli(db, c, ['activate', '--type', type, '--cv', cv, '--file', 'x.json', '--apply'], v);
const issue = (db, c, req) => ISS.issue(db, req, { clock: () => c.t });
const F = (k, o = {}) => ({ doc_key: key(k), doc_type: 'factura', input_digest: DIG, renderer_v: 'v1', ...o });
const N = (k, orig, o = {}) => ({ doc_key: key(k), doc_type: 'nc', input_digest: DIG, renderer_v: 'v1', original_doc_key: key(orig), ...o });
const nodeOf = (db) => db.getAt(ISS.NODE);
const alerts = (db) => Object.keys(db.getAt('dispatcher_alerts') || {});

(async () => {
  await cell('ISS-ACTIVATE: the owner CLI dry-runs (nothing written), then adds a create-only version (next = range_start) and activates it; output is value-free', async () => {
    const { c, db } = world();
    const dry = await cli(db, c, ['activate', '--type', 'factura', '--cv', 'v001', '--file', 'x.json'], VER());
    assert.deepStrictEqual([dry.code, nodeOf(db)], [0, null], '🔴 ISS-ACTIVATE: a dry run writes nothing');
    const r = await activate(db, c, 'factura', 'v001', VER());
    assert.strictEqual(r.code, 0, r.err);
    const v = nodeOf(db).types.factura.versions.v001;
    assert.deepStrictEqual([v.next, v.created_at, v.actor, ISS.activeOf(nodeOf(db), 'factura').cv], [1, T0, OWNER, 'v001'], '🔴 ISS-ACTIVATE: the version is stored with next = range_start and is active');
    for (const s of [dry.out, dry.err, r.out, r.err]) for (const secret of ['A1B2C3', '08019999999999', '000-001-01', '500']) assert.ok(!s.includes(secret), '🔴 ISS-ACTIVATE: no CAI / RTN / prefix / range is printed');
  });

  await cell('ISS-ACTIVATE-REFUSED: a malformed CAI / prefix / RTN / range, an expired fecha límite, a reused cv, an overlapping range under the same prefix, a non-owner ⇒ refused with a code, nothing written', async () => {
    const { c, db } = world();
    assert.strictEqual((await activate(db, c, 'factura', 'v001', VER())).code, 0);
    const before = JSON.stringify(nodeOf(db));
    const cases = [
      [VER({ cai: 'not-a-cai' }), 'v002', 'version_cai'], [VER({ prefix: '1-1-1' }), 'v002', 'version_prefix'],
      [VER({ issuer: { razon_social: 'S', rtn: '123', address: 'T' } }), 'v002', 'version_issuer_rtn'], [VER({ range_start: 9, range_end: 3 }), 'v002', 'version_range_order'],
      [VER({ range_start: 501, range_end: 900, fecha_limite: '2026-12-13' }), 'v002', 'already_expired'], [VER({ range_start: 501, range_end: 900 }), 'v001', 'cv_exists'],
      [VER({ range_start: 400, range_end: 900 }), 'v002', 'range_overlap'], [VER({ extra: 1 }), 'v002', 'version_unknown_field'],
    ];
    for (const [v, cv, code] of cases) {
      const r = await activate(db, c, 'factura', cv, v);
      assert.ok(r.code !== 0 && r.err.includes(code), `🔴 ISS-ACTIVATE-REFUSED: ${code} (got ${r.err})`);
    }
    const sa = await cli(db, c, ['activate', '--type', 'factura', '--cv', 'v002', '--file', 'x.json', '--apply'], VER({ range_start: 501, range_end: 900 }), { email: 'bot@p.iam.gserviceaccount.com', source: 'user_token' });
    assert.ok(sa.code === 2 && sa.err.includes('not_a_human_account'), '🔴 ISS-ACTIVATE-REFUSED: a service account is refused');
    assert.strictEqual(JSON.stringify(nodeOf(db)), before, '🔴 ISS-ACTIVATE-REFUSED: nothing written by any refusal');
    assert.strictEqual((await activate(db, c, 'factura', 'v002', VER({ range_start: 501, range_end: 900 }))).code, 0, '🔴 ISS-ACTIVATE-REFUSED: a disjoint range under the same prefix activates and is the ACTIVE version');
    assert.strictEqual(ISS.activeOf(nodeOf(db), 'factura').cv, 'v002', '🔴 ISS-ACTIVATE-REFUSED: a disjoint range under the same prefix activates and is the ACTIVE version');
  });

  await cell('ISS-ONCE: issuing a doc_key binds ONE number (allocation and binding in one write); a re-issue RETRANSMITS it, even after the fecha límite; another doc_key gets the next number', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    const a = await issue(db, c, F('d1'));
    assert.strictEqual(a.outcome, 'issued', '🔴 ISS-ONCE: bound with number 1');
    assert.deepStrictEqual([a.outcome, a.binding.cv, a.binding.number, a.binding.issued_at, a.binding.input_digest, a.binding.renderer_v], ['issued', 'v001', 1, T0, DIG, 'v1'], '🔴 ISS-ONCE: bound with number 1');
    assert.strictEqual(nodeOf(db).types.factura.versions.v001.next, 2, '🔴 ISS-ONCE: next advanced in the same write');
    c.t = Date.UTC(2027, 7, 1);   // after fecha_limite
    const again = await issue(db, c, F('d1'));
    assert.strictEqual(again.outcome, 'retransmit', '🔴 ISS-ONCE: a retransmit, no new number, even expired');
    assert.deepStrictEqual([again.outcome, again.binding.number, nodeOf(db).types.factura.versions.v001.next], ['retransmit', 1, 2], '🔴 ISS-ONCE: a retransmit, no new number, even expired');
    c.t = T0 + H;
    assert.strictEqual((await issue(db, c, F('d2'))).binding.number, 2, 'the next document gets the next number');
    assert.strictEqual(ISS.formatNumber(VER(), 2), '000-001-01-00000002');
  });

  await cell('ISS-CONCURRENT: two issuers on ONE doc_key ⇒ one number (the loser retransmits); two issuers on two doc_keys ⇒ two consecutive numbers, never the same', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    const [a, b] = await Promise.all([issue(db, c, F('d1')), issue(db, c, F('d1'))]);
    assert.deepStrictEqual([[a.outcome, b.outcome].sort(), a.binding.number, b.binding.number, nodeOf(db).types.factura.versions.v001.next], [['issued', 'retransmit'], 1, 1, 2], '🔴 ISS-CONCURRENT: one doc_key, one number');
    const [x, y] = await Promise.all([issue(db, c, F('d2')), issue(db, c, F('d3'))]);
    assert.deepStrictEqual([x.binding.number, y.binding.number].sort(), [2, 3], '🔴 ISS-CONCURRENT: two doc_keys, two numbers');
  });

  await cell('ISS-REFUSED: an expired fecha límite, an exhausted range, no active version ⇒ refused, NOTHING written (no number used), ONE create-once alert per reason per day', async () => {
    const { c, db } = world();
    assert.deepStrictEqual(await issue(db, c, F('d0')), { outcome: 'refused', reason: 'no_active_version' }, '🔴 ISS-REFUSED: no version');
    await activate(db, c, 'factura', 'v001', VER({ range_start: 1, range_end: 1, fecha_limite: '2026-12-27' }));
    assert.strictEqual((await issue(db, c, F('d1'))).binding.number, 1);
    const before = JSON.stringify(nodeOf(db));
    assert.deepStrictEqual(await issue(db, c, F('d2')), { outcome: 'refused', reason: 'range_exhausted' }, '🔴 ISS-REFUSED: exhausted');
    await issue(db, c, F('d3'));
    c.t = Date.UTC(2026, 11, 21, 18);
    assert.deepStrictEqual(await issue(db, c, F('d4')), { outcome: 'refused', reason: 'expired' }, '🔴 ISS-REFUSED: expired');
    assert.strictEqual(JSON.stringify(nodeOf(db)), before, '🔴 ISS-REFUSED: nothing written, no number used');
    assert.deepStrictEqual(alerts(db).sort(), ['fiscal_issue_factura_expired_2026-12-21', 'fiscal_issue_factura_no_active_version_2026-12-14', 'fiscal_issue_factura_range_exhausted_2026-12-14'], '🔴 ISS-REFUSED: one alert per reason per day, codes only');
  });

  await cell('ISS-CONFLICT: a bound doc_key re-requested with ANOTHER digest ⇒ conflict, the original binding untouched, an alert', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    await issue(db, c, F('d1'));
    const before = JSON.stringify(nodeOf(db));
    const r = await issue(db, c, F('d1', { input_digest: DIG2 }));
    assert.deepStrictEqual([r.outcome, r.binding.input_digest, JSON.stringify(nodeOf(db))], ['conflict', DIG, before], '🔴 ISS-CONFLICT: never rebound');
    assert.ok(alerts(db).includes('fiscal_issue_factura_conflict_2026-12-14'), '🔴 ISS-CONFLICT: alerted');
  });

  await cell('ISS-CRASH: a crash BEFORE the transaction writes nothing; a crash AFTER it (before the read-back) leaves the binding, and the rerun retransmits the SAME number', async () => {
    let kill = null;
    const { c, db } = world({ hooks: { beforeTx: async (p) => { if (kill && kill(p)) { kill = null; throw Object.assign(new Error('killed'), { code: 'killed' }); } } } });
    await activate(db, c, 'factura', 'v001', VER());
    const before = JSON.stringify(nodeOf(db));
    kill = (p) => p === ISS.NODE;
    await assert.rejects(issue(db, c, F('d1')), /killed/);
    assert.strictEqual(JSON.stringify(nodeOf(db)), before, '🔴 ISS-CRASH: before ⇒ nothing written');
    let readKill = true;
    const db2 = db; const realRef = db2.ref.bind(db2);
    db2.ref = (p) => { const r = realRef(p); if (readKill && p === `${ISS.NODE}/bound/${key('d1')}`) { readKill = false; return { ...r, get: async () => { throw Object.assign(new Error('killed'), { code: 'killed' }); } }; } return r; };
    await assert.rejects(issue(db2, c, F('d1')), /killed/);
    db2.ref = realRef;
    const r = await issue(db, c, F('d1'));
    assert.deepStrictEqual([r.outcome, r.binding.number, nodeOf(db).types.factura.versions.v001.next], ['retransmit', 1, 2], '🔴 ISS-CRASH: after ⇒ the rerun retransmits number 1');
  });

  await cell('ISS-ACTIVATION-DURING: an activation that commits WHILE an issue\'s transaction is in flight (after it computed its write on the old version, before the commit) ⇒ the issue re-runs on the new node and numbers under the NEW active version; the old version\'s next is untouched', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    // the activation's REAL planner (the CLI's transaction body), landed inside the issue's commit window — the conflict the model re-runs
    let landed = false; const realRef = db.ref.bind(db);
    db.ref = (p) => {
      const r = realRef(p);
      if (p !== ISS.NODE || landed) return r;
      return { ...r, transaction: (fn) => r.transaction((cur) => {
        const out = fn(cur);
        if (cur !== null && !landed && out && out.bound) {
          landed = true;
          const plan = ISS.planActivation(cur, { docType: 'factura', cv: 'v002', version: VER({ cai: 'FFFFFF-FFFFFF-FFFFFF-FFFFFF-FFFFFF-FF', range_start: 1001, range_end: 2000 }), actor: OWNER, today: '2026-12-14' });
          db.setAt(ISS.NODE, JSON.parse(JSON.stringify(plan.node).replace(/\{"\.sv":"timestamp"\}/g, String(c.t))));
        }
        return out;
      }) };
    };
    const r = await issue(db, c, F('d1')); db.ref = realRef;
    const t = nodeOf(db).types.factura;
    assert.ok(landed, 'premise: the activation landed inside the issue\'s transaction');
    assert.deepStrictEqual([r.binding.cv, r.binding.number, t.versions.v001.next, t.versions.v002.next], ['v002', 1001, 1, 1002], '🔴 ISS-ACTIVATION-DURING: numbered under the version active at the write');
  });

  await cell('ISS-NC (r4): an NC before its factura is bound ⇒ refused (nothing written); after it, the NC is numbered from the NC range and copies the original\'s { cv, number, issued_at } atomically; an NC of an NC is refused', async () => {
    const { c, db } = world();
    await activate(db, c, 'factura', 'v001', VER()); await activate(db, c, 'nc', 'v001', NCV({ range_start: 1, range_end: 100 }));
    const before = JSON.stringify(nodeOf(db));
    assert.deepStrictEqual(await issue(db, c, N('n1', 'f1')), { outcome: 'refused', reason: 'original_not_bound' }, '🔴 ISS-NC: NC before its factura refused');
    assert.strictEqual(JSON.stringify(nodeOf(db)), before, '🔴 ISS-NC: nothing written');
    await issue(db, c, F('f0')); const f = await issue(db, c, F('f1'));
    c.t = T0 + DAY;
    const nc = await issue(db, c, N('n1', 'f1'));
    assert.deepStrictEqual([nc.outcome, nc.binding.doc_type, nc.binding.number, nc.binding.original], ['issued', 'nc', 1, { doc_key: key('f1'), cv: 'v001', number: 2, issued_at: f.binding.issued_at }], '🔴 ISS-NC: the original binding copied, the NC range used');
    assert.deepStrictEqual(await issue(db, c, N('n2', 'n1')), { outcome: 'refused', reason: 'original_not_bound' }, '🔴 ISS-NC: an NC of an NC is refused');
    assert.deepStrictEqual([nodeOf(db).types.factura.versions.v001.next, nodeOf(db).types.nc.versions.v001.next], [3, 2], 'each type numbers on its own');
  });

  await cell('ISS-REQUEST: a malformed request (doc_key, digest, renderer_v, an NC without its original, a factura WITH one) is refused before any transaction', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    for (const [req, code] of [[F('d', { doc_key: 'x' }), 'doc_key'], [F('d', { input_digest: 'x' }), 'input_digest'], [F('d', { renderer_v: '1' }), 'renderer_v'],
      [{ ...N('n', 'f'), original_doc_key: undefined }, 'original_doc_key'], [F('d', { original_doc_key: key('f') }), 'original_doc_key'], [F('d', { doc_type: 'boleta' }), 'doc_type']]) {
      const clean = JSON.parse(JSON.stringify(req));
      assert.deepStrictEqual(ISS.planIssue(nodeOf(db), clean, T0), { outcome: 'refused', reason: code }, `🔴 ISS-REQUEST: ${code}`);
    }
  });

  await cell('ISS-MIDNIGHT (#524 #2, #537 cutoff): an issue whose first pass runs before the cutoff (00:00 HN, 7 days before its fecha límite) and whose RETRY runs after it ⇒ refused on the retry\'s clock — no number used, the counter and bindings untouched', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER({ fecha_limite: '2026-12-21' }));
    const before = JSON.stringify(nodeOf(db));
    const pre = Date.UTC(2026, 11, 14, 5, 59, 59);   // 23:59:59 HN on 2026-12-13 (the cutoff is 00:00 HN on 2026-12-14)
    let calls = 0; const clock = () => (++calls === 1 ? pre : pre + 2000);   // the uncached first pass before the cutoff, the real pass after (00:00:01)
    const r = await ISS.issue(db, F('d1'), { clock });
    assert.deepStrictEqual([r, JSON.stringify(nodeOf(db))], [{ outcome: 'refused', reason: 'expired' }, before], '🔴 ISS-MIDNIGHT: the retry after the cutoff refuses, nothing written');
    assert.ok(calls >= 2 && alerts(db).includes('fiscal_issue_factura_expired_2026-12-14'), '🔴 ISS-MIDNIGHT: the clock is read per pass; one alert');
  });

  await cell('ISS-MIDNIGHT-COMMIT (Codex #533 / #537): NO contention — a pass at 21:59:59 or 23:59:59 HN on the fecha límite whose commit would land after midnight ⇒ refused (7 days past the cutoff), nothing written, the alert for the pass\'s day', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER({ fecha_limite: '2026-12-14' }));
    const before = JSON.stringify(nodeOf(db));
    for (const [i, pass] of [Date.UTC(2026, 11, 15, 3, 59, 59), Date.UTC(2026, 11, 15, 5, 59, 59)].entries()) {   // 21:59:59 / 23:59:59 HN on 2026-12-14
      c.t = Date.UTC(2026, 11, 15, 6, 0, 1);                 // the server would commit at 00:00:01 HN on 2026-12-15
      const r = await ISS.issue(db, F(`d${i}`), { clock: () => pass });
      assert.deepStrictEqual([r, JSON.stringify(nodeOf(db))], [{ outcome: 'refused', reason: 'expired' }, before], '🔴 ISS-MIDNIGHT-COMMIT: a pass inside the cutoff margin refuses, nothing written');
    }
    assert.ok(alerts(db).includes('fiscal_issue_factura_expired_2026-12-14'), '🔴 ISS-MIDNIGHT-COMMIT: alerted for the pass\'s day');
  });

  await cell('ISS-EXPIRY-CUTOFF (owner ruling, Codex #537): a CAI issues until 23:59:59.999 HN EIGHT days before its fecha límite and refuses from 00:00 HN seven days before (EXPIRY_MARGIN_DAYS = 7, the ONE expiry check)', async () => {
    assert.strictEqual(ISS.EXPIRY_MARGIN_DAYS, 7, '🔴 ISS-EXPIRY-CUTOFF: the margin is the named 7-day constant');
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER({ fecha_limite: '2026-12-21' }));
    c.t = Date.UTC(2026, 11, 14, 5, 59, 59, 999);            // 23:59:59.999 HN on 2026-12-13
    const a = await issue(db, c, F('d1'));
    assert.deepStrictEqual([a.outcome, a.binding && a.binding.number], ['issued', 1], '🔴 ISS-EXPIRY-CUTOFF: one ms before the cutoff still issues');
    const before = JSON.stringify(nodeOf(db));
    c.t = Date.UTC(2026, 11, 14, 6);                         // 00:00:00 HN on 2026-12-14 = 7 days before 2026-12-21
    const b = await issue(db, c, F('d2'));
    assert.deepStrictEqual([b, JSON.stringify(nodeOf(db))], [{ outcome: 'refused', reason: 'expired' }, before], '🔴 ISS-EXPIRY-CUTOFF: the cutoff refuses, nothing written');
    assert.ok(alerts(db).includes('fiscal_issue_factura_expired_2026-12-14'), '🔴 ISS-EXPIRY-CUTOFF: alerted');
  });

  await cell('ISS-OFFLINE (#537): while .info/connected is false the issuer refuses to START — no transaction (so no cached-state pass can queue), nothing written, no alert (an offline write would only queue); connected again ⇒ it issues', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    const before = JSON.stringify(nodeOf(db));
    let txs = 0; const ref = db.ref; db.ref = (p) => { const r = ref(p); return p === ISS.NODE ? { ...r, transaction: (fn) => { txs += 1; return r.transaction(fn); } } : r; };
    c.connected = false;
    const r = await issue(db, c, F('d1'));
    assert.deepStrictEqual([r, txs, JSON.stringify(nodeOf(db)), alerts(db)], [{ outcome: 'refused', reason: 'offline' }, 0, before, []], '🔴 ISS-OFFLINE: offline ⇒ refused before any transaction, nothing written, no alert');
    c.connected = true;
    const a = await issue(db, c, F('d1'));
    db.ref = ref;
    assert.deepStrictEqual([a.outcome, a.binding.number, txs], ['issued', 1, 1], '🔴 ISS-OFFLINE: connected ⇒ issues');
  });
  await cell('ISS-GATED (advisor ruling, rtdb-gate): the post-transaction read-back of the COMMITTED binding goes through the shared in-flight-get gate (lib/rtdb-gate gatedGet) — every get on {NODE}/bound/{doc_key} is a gated one, on issue AND retransmit', async () => {
    const G = require('../lib/rtdb-gate'); const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    const BOUND = `${ISS.NODE}/bound/${key('g1')}`;
    let gets = 0; const gated = []; const ref = db.ref; const gg = G.gatedGet;
    db.ref = (p) => { const r = ref(p); return p === BOUND ? Object.assign(Object.create(Object.getPrototypeOf(r)), r, { get: () => { gets += 1; return r.get(); } }) : r; };
    G.gatedGet = (r) => { gated.push(G.pathOf(r)); return gg(r); };
    try {
      const a = await issue(db, c, F('g1')); const b = await issue(db, c, F('g1'));
      assert.deepStrictEqual([a.outcome, b.outcome, a.binding.number, b.binding.number], ['issued', 'retransmit', 1, 1], 'premise: issue then retransmit, one number');
    } finally { db.ref = ref; G.gatedGet = gg; }
    assert.deepStrictEqual([gets, gated], [2, [BOUND, BOUND]], '🔴 ISS-GATED: every read of the committed binding is a gatedGet (no direct .get() on {NODE}/bound/{doc_key})');
  });

  await cell('CLI-EXPIRY-WARN (advisor #533): the activation CLI warns, value-free, when the ACTIVE range\'s fecha límite is within 14 days (dry run and apply); 15 days ⇒ no warning; no date printed', async () => {
    for (const [fl, days] of [['2026-12-24', 10], ['2026-12-28', 14], ['2026-12-14', 0]]) {
      const { c, db } = world();
      const dry = await cli(db, c, ['activate', '--type', 'factura', '--cv', 'v001', '--file', 'x.json'], VER({ fecha_limite: fl }));
      const r = await activate(db, c, 'factura', 'v001', VER({ fecha_limite: fl }));
      for (const x of [dry, r]) {
        assert.ok(x.code === 0 && x.out.includes(`expires in ${days} days`), `🔴 CLI-EXPIRY-WARN: ${days} days ⇒ the warning (got ${x.code} ${x.out} ${x.err})`);
        assert.ok(!`${x.out}\n${x.err}`.includes(fl), '🔴 CLI-EXPIRY-WARN: no date printed');
      }
    }
    const { c, db } = world();
    const far = await activate(db, c, 'factura', 'v001', VER({ fecha_limite: '2026-12-29' }));
    assert.ok(far.code === 0 && !/expires in/.test(far.out), '🔴 CLI-EXPIRY-WARN: 15 days ⇒ no warning');
  });

  await cell('ISS-SERIAL (#524 #1): issuer operations on ONE client run one at a time through completion (no transaction ever sees another\'s pending write); five concurrent issues (two on the same doc_key) ⇒ four numbers, each read back from the committed node', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    let inflight = 0; let max = 0; const realRef = db.ref.bind(db);
    db.ref = (p) => { const r = realRef(p); if (p !== ISS.NODE) return r; return { ...r, transaction: async (fn) => { inflight += 1; max = Math.max(max, inflight); try { return await r.transaction(fn); } finally { inflight -= 1; } } }; };
    const rs = await Promise.all(['d1', 'd2', 'd1', 'd3', 'd4'].map((k) => issue(db, c, F(k))));
    db.ref = realRef;
    assert.strictEqual(max, 1, '🔴 ISS-SERIAL: one issuer transaction in flight at a time');
    const bound = nodeOf(db).bound;
    assert.deepStrictEqual(rs.map((r) => [r.outcome, r.binding.number]), [['issued', 1], ['issued', 2], ['retransmit', 1], ['issued', 3], ['issued', 4]], '🔴 ISS-SERIAL: numbers in order, the repeat retransmits');
    for (const [i, k] of ['d1', 'd2', 'd1', 'd3', 'd4'].entries()) assert.deepStrictEqual(rs[i].binding, bound[key(k)], '🔴 ISS-SERIAL: each binding is the committed one');
  });

  await cell('ISS-ACTIVATE-SUPERSEDED (#524 #3): a newer activation committing between OUR activation\'s commit and its read-back ⇒ ours reports SUCCESS (code 0, committed, kept in the history) plus a superseded note — never a refusal', async () => {
    const { c, db } = world(); await activate(db, c, 'factura', 'v001', VER());
    const realRef = db.ref.bind(db); let injected = false;
    db.ref = (p) => { const r = realRef(p); if (p !== ISS.NODE || injected) return r; return { ...r, transaction: async (fn) => { const res = await r.transaction(fn);
      if (!injected && res.committed) { injected = true; const plan = ISS.planActivation(db.getAt(ISS.NODE), { docType: 'factura', cv: 'v003', version: VER({ cai: 'FFFFFF-FFFFFF-FFFFFF-FFFFFF-FFFFFF-FF', range_start: 2001, range_end: 3000 }), actor: OWNER, today: '2026-12-14' });
        db.setAt(ISS.NODE, JSON.parse(JSON.stringify(plan.node).replace(/\{"\.sv":"timestamp"\}/g, String(c.t)))); }
      return res; } }; };
    const r = await activate(db, c, 'factura', 'v002', VER({ range_start: 501, range_end: 900 }));
    db.ref = realRef;
    assert.ok(injected, 'premise: the newer activation landed after ours committed');
    assert.ok(r.code === 0 && /later activation is now active/.test(r.out), `🔴 ISS-ACTIVATE-SUPERSEDED: success + the superseded note (got ${r.code} ${r.err})`);
    assert.deepStrictEqual([!!nodeOf(db).types.factura.versions.v002, ISS.activeOf(nodeOf(db), 'factura').cv], [true, 'v003'], 'ours is kept; the newer one is active');
  });

  await cell('CLI-EXEC: the REAL executable — a malformed --project (a pasted secret) or a project variable is refused with a CODE before the shared project guard can echo it; a well-formed run under an unreachable emulator ends at the owner gate; no CAI / RTN / range is printed', async () => {
    const { spawnSync } = require('child_process'); const path = require('path'); const fs = require('fs'); const os = require('os');
    const bin = path.join(__dirname, '..', 'tools', 'sherpa-cai.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sherpa-cai-')); const file = path.join(dir, 'v.json'); fs.writeFileSync(file, JSON.stringify(VER()));
    const env0 = { ...process.env }; for (const k of ['FORCE_COLOR', 'NODE_OPTIONS', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'FIREBASE_DATABASE_EMULATOR_HOST']) delete env0[k];
    const exec = (args, env = {}) => { const r = spawnSync(process.execPath, [bin, ...args], { env: { ...env0, ...env }, encoding: 'utf8', timeout: 20000 }); return { code: r.status, text: `${r.stdout}\n${r.stderr}` }; };
    const SECRETS = ['A1B2C3', '08019999999999', '000-001-01', '200012345678', 'facturas@example.com', 'abcdef0123456789'];
    try {
      for (const [why, args, env] of [['a pasted secret as --project', ['activate', '--project', '200012345678', '--type', 'factura', '--cv', 'v001', '--file', file], {}],
        ['--project= form', ['activate', '--project=owner@example.com'], {}], ['a project variable', ['activate', '--project', 'xpizza-delivery'], { GOOGLE_CLOUD_PROJECT: 'facturas@example.com' }]]) {
        const r = exec(args, env);
        assert.strictEqual(r.code, 2, `🔴 CLI-EXEC: ${why} ⇒ exit 2`);
        assert.ok(/sherpa-cai: REFUSED — bad_project/.test(r.text), `🔴 CLI-EXEC: ${why} ⇒ the bad_project code`);
        for (const sec of SECRETS) assert.ok(!r.text.includes(sec), `🔴 CLI-EXEC: ${why} printed a value it must not`);
      }
      // a WELL-FORMED sensitive value (Codex #524 #4) — in argv, and in a project variable disagreeing with --project ⇒ a code, no echo
      for (const [why, args, env] of [['a well-formed pasted value as --project', ['activate', '--project', 'abcdef0123456789', '--type', 'factura', '--cv', 'v001', '--file', file], {}],
        ['a well-formed project variable that disagrees', ['activate', '--project', 'xpizza-delivery', '--type', 'factura', '--cv', 'v001', '--file', file], { GOOGLE_CLOUD_PROJECT: 'abcdef0123456789' }]]) {
        const r = exec(args, env);
        assert.ok(r.code === 2 && /sherpa-cai: REFUSED — project_guard_refused \(project_mismatch\)/.test(r.text), `🔴 CLI-EXEC: ${why} ⇒ exit 2 + the shared marker project_guard_refused (project_mismatch) (catalog/project-guard)`);
        for (const sec of SECRETS) assert.ok(!r.text.includes(sec), `🔴 CLI-EXEC: ${why} printed a value it must not`);
      }
      const r = exec(['activate', '--project', 'xpizza-delivery', '--type', 'factura', '--cv', 'v001', '--file', file, '--apply'], { FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:1' });
      assert.notStrictEqual(r.code, 0, '🔴 CLI-EXEC: the emulator principal never writes');
      for (const sec of SECRETS) assert.ok(!r.text.includes(sec), '🔴 CLI-EXEC: the guarded run printed a value it must not');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  console.log(`\nfiscal/sherpa-issuer: OK (${n})`);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nfiscal/sherpa-issuer: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
