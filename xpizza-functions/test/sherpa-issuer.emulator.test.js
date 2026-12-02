'use strict';
// PAYOUTS S8 (Codex #524 #1) — fiscal/sherpa-issuer.js against the REAL Admin SDK and the RTDB emulator: on ONE client, issuer A and B
// request the SAME doc_key concurrently while an activation from a SECOND client lands in between. The SDK lets a transaction callback
// see another transaction's PENDING local write on the same client; the issuer's per-client serialization + committed read-back mean
// every returned number is the one the server holds, under the version recorded in that binding. 20 rounds, each a fresh doc_key.
//   npm run test:sherpa-issuer
require('./_emulator-required')('database');
const assert = require('assert');
const admin = require('firebase-admin');
const crypto = require('crypto');
const ISS = require('../fiscal/sherpa-issuer');

let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const key = (s) => crypto.createHash('sha256').update(s).digest('hex');
const VER = (cv, start, end) => ({ cai: 'A1B2C3-D4E5F6-A1B2C3-D4E5F6-A1B2C3-D4', prefix: '000-001-01', range_start: start, range_end: end, fecha_limite: '2099-12-31',
  issuer: { razon_social: 'Sherpa Test S. de R.L.', rtn: '08019999999999', address: 'Tegucigalpa' }, _cv: cv });
(async () => {
  const project = process.env.GCLOUD_PROJECT || 'demo-xpizza';
  const url = `http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}?ns=${project}`;
  const a = admin.initializeApp({ projectId: project, databaseURL: url }, 'issuer');
  const b = admin.initializeApp({ projectId: project, databaseURL: url }, 'activator');
  const db = a.database(); const db2 = b.database();
  await db.ref(ISS.NODE).set(null);
  // the activation through the SAME planner the owner CLI runs, on the second client
  const activate = async (cv, start, end) => {
    const v = VER(cv, start, end); delete v._cv;
    const r = await db2.ref(ISS.NODE).transaction((cur) => { const p = ISS.planActivation(cur, { docType: 'factura', cv, version: v, actor: 'owner@example.com', today: ISS.hnDate(Date.now()) }); return p.refusals.length ? (cur === null ? null : undefined) : p.node; });
    assert.ok(r.committed, `premise: activation ${cv} committed`);
  };
  await activate('v001', 1, 100000);
  for (let i = 0; i < 20; i++) {
    const req = { doc_key: key(`doc${i}`), doc_type: 'factura', input_digest: key(`in${i}`), renderer_v: 'v1' };
    const cv = `v${String(i + 2).padStart(3, '0')}`;
    const [ra, rb] = await Promise.all([ISS.issue(db, req), ISS.issue(db, req), new Promise((r) => setImmediate(r)).then(() => activate(cv, 100001 + i * 1000, 100000 + (i + 1) * 1000))]);
    const server = (await db2.ref(`${ISS.NODE}/bound/${req.doc_key}`).get()).val();
    assert.ok(server && ra.binding && rb.binding, 'premise: the document is bound');
    assert.deepStrictEqual([ra.binding, rb.binding], [server, server], `🔴 SHERPA-ISSUER-EMU: round ${i} — both callers return the server's committed binding`);
    const ver = (await db2.ref(`${ISS.NODE}/types/factura/versions/${server.cv}`).get()).val();
    assert.ok(ver.range_start <= server.number && server.number <= ver.range_end && server.number < ver.next, `🔴 SHERPA-ISSUER-EMU: round ${i} — the number lies in its own version's used range`);
  }
  ok('20 rounds: two same-client issuers on one doc_key + a second-client activation mid-flight ⇒ both return the committed binding, numbered in its own version');
  const all = (await db2.ref(`${ISS.NODE}/bound`).get()).val();
  const nums = Object.values(all).map((x) => `${x.cv}:${x.number}`);
  assert.strictEqual(new Set(nums).size, nums.length, '🔴 SHERPA-ISSUER-EMU: no number bound twice');
  ok('no (version, number) is bound twice');
  console.log(`\nsherpa-issuer emulator: OK (${n})`);
  await Promise.all([a.delete(), b.delete()]);
})().catch((e) => { process.stderr.write(`  ✗ ${(e && e.message) || e}\nsherpa-issuer emulator: FAILED — ${(e && e.stack) || e}\n`); process.exit(1); });
