'use strict';
/**
 * G2 (PLAN-2e-S1-G2-rules-r1 §5; convergence r9 §3-R «G2 rules gap», §8.6) — the paired handheld's SEVEN feeds under N-full.
 * The REAL xpizza-handheld/feeds.js startFeeds, with pairing / revocation through the REAL merchant/merchant-devices.js writers,
 * the control payload through the REAL merchant/merchant-control.js writeBusy, and a REAL order (create-order-build) reaching the
 * /orders listener, moved through the PRODUCTION handheld callables (merchantAccept → preparing; merchantReject → the real
 * cancelOrderCore → cancelled), each REPLAYED with its op_id (Codex #468 P2-2). Rules: xpizza-reference/f2-narrow/N-full.rules.json.
 *   npm run test:g2-handheld-feeds
 *
 * Revocation is asserted on the order_control listener ITSELF (Codex #451 P1): feeds.js sets sessionLost on ANY listener error, and
 * /orders alone already does that, so «sessionLost after revoke» cannot prove the control rule's revoked check. The cell also runs
 * once under a MUTATED N-full whose control read lacks the revoked check, and must detect it there (non-vacuity).
 * The device's database context carries EXACTLY the claims the real pairDevice put into its custom token (the token exchange needs
 * the Auth emulator; the claims are what the rules see).
 */
require('./_emulator-required')('database');
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || 'demo-xpizza';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
require('../lib/admin');
const { getDatabase } = require('firebase-admin/database');
const D = require('../merchant/merchant-devices');
const MC = require('../merchant/merchant-control');
const { buildCreateOrderUpdates } = require('../create-order-build');
const fns = require('../index');
// the handheld client's injected `call`, onto the REAL exported callables in-process (as test/handheld-client does)
const callAs = (auth) => async (name, data) => fns[name].run({ data, auth, rawRequest: { headers: {} } });

const NS = 'xpizza-delivery-default-rtdb';
const HOST = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const N_FULL = fs.readFileSync(path.join(__dirname, '..', '..', 'xpizza-reference', 'f2-narrow', 'N-full.rules.json'), 'utf8');
const REVOKED_TAIL = " && root.child('restaurants').child(auth.token.rid).child('handhelds').child(auth.uid).child('revoked').val() === false";
const HH = path.join(__dirname, '..', '..', 'xpizza-handheld');
const db = getDatabase();
const A = 'tb_centro'; const B = 'tb_norte';
let n = 0; const ok = (l) => console.log(`  ✓ ${++n} ${l}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (pred()) return true; await sleep(50); } return pred(); };

class HttpsError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
// the real writers' Admin Auth dependency: records the custom-token claims pairDevice chooses
function adminAuth() { const claims = {}; return { claims, async createUser() {}, async createCustomToken(uid, c) { claims[uid] = c; return `tok:${uid}`; }, async updateUser() {}, async revokeRefreshTokens() {} }; }
const resolveBrand = async (_db, rid) => (rid.startsWith('tb_') ? 'tb' : 'unknown');
let seq = 0;
const deps = (auth) => ({ db, adminAuth: auth, resolveBrand, HttpsError, now: () => Date.now(), randomId: () => `g2${++seq}` });
const MGR = { uid: 'mgr_c', token: {} };

const seed = () => db.ref().set({
  platform_config: { handheld_pairing_enabled: true },
  brands: { tb: { name: 'Marca TB', active: true, locations: { [A]: 'member', [B]: 'member' }, activation: { state: 'on', since: 1 } } },
  brand_members: { tb: { owners: { own_tb: { granted_at: 1, granted_by: 'cli:op' } }, managers: { [A]: { mgr_c: { granted_at: 1, granted_by: 'own_tb' } }, [B]: { mgr_c: { granted_at: 1, granted_by: 'own_tb' } } } } },
  restaurants: {
    [A]: { order_surface: 'handheld', identity: { brand_id: 'tb', location_name: 'Centro', prep_default_min: 18 }, item_availability: { x: true } },
    [B]: { order_surface: 'handheld', identity: { brand_id: 'tb', location_name: 'Norte', prep_default_min: 20 }, item_availability: { y: true } },
  },
  public: { brands: { tb: { name: 'Marca TB' } } }, menus: { tb: { v: 1 } },
  order_control: { [B]: { busy: { add_min: 15, until: 1, since: 1, by: 'x' } } },
});
async function putRules(rules) {
  const res = await fetch(`http://${HOST}/.settings/rules.json?ns=${NS}`, { method: 'PUT', headers: { Authorization: 'Bearer owner' }, body: rules });
  if (!res.ok) throw new Error(`rules load failed: ${res.status}`);
}
// the feeds.js adapter over the device's rules-enforced database; records, PER LISTENER, its first successful callback and its error
function adapter(cdb, rec) {
  const mark = (p) => (rec[p] = rec[p] || { first: false, error: null, values: [] });
  return {
    onQuery(p, child, value, h) {
      const k = `${p}?${child}=${value}`; const r = mark(k); const q = cdb.ref(p).orderByChild(child).equalTo(value);
      const e = (err) => { r.error = String((err && err.code) || err); h.error(err); };
      const a = q.on('child_added', (s) => { h.added(s.key, s.val()); }, e);
      const c = q.on('child_changed', (s) => { r.values.push(s.val() && s.val().status); h.changed(s.key, s.val()); }, e);
      const rm = q.on('child_removed', (s) => h.removed(s.key), e);
      q.once('value').then(() => { r.first = true; h.loaded(); }, e);
      return () => { q.off('child_added', a); q.off('child_changed', c); q.off('child_removed', rm); };
    },
    onValue(p, cb, err) {
      const r = mark(p); const ref = cdb.ref(p);
      const f = ref.on('value', (s) => { r.first = true; r.values.push(s.val()); cb(s.val()); }, (e) => { r.error = String((e && e.code) || e); err(e); });
      return () => ref.off('value', f);
    },
  };
}
const FEEDS = (rid) => [`orders?restaurant_id=${rid}`, `order_control/${rid}`, 'public/brands/tb', 'menus/tb', `restaurants/${rid}/item_availability`, '.info/serverTimeOffset', '.info/connected'];

(async () => {
  const { startFeeds } = await import(path.join(HH, 'feeds.js'));
  const env = await initializeTestEnvironment({ projectId: 'demo-xpizza', database: { rules: N_FULL } });
  const deviceDb = (uid, claims) => env.authenticatedContext(uid, claims).database(`http://${HOST}?ns=${NS}`);
  const ctl = { db, now: () => Date.now(), timestamp: () => Date.now(), newOpId: () => `op${++seq}` };

  // one paired device on A + its feeds, under the given rules text
  async function pairAndFeed(rules) {
    await seed(); await putRules(rules);
    const auth = adminAuth();
    const { uid } = await D.pairDevice(deps(auth), MGR, { rid: A, label: 'Mostrador' });
    assert.deepStrictEqual(auth.claims[uid], { handheld: true, rid: A }, 'premise: the real pairDevice chose handheld + rid claims');
    await MC.writeBusy(ctl, A, { add_min: 10, dur_min: 30, actor: uid });   // the REAL control writer, before the feeds start
    const rec = {}; const states = [];
    const feeds = startFeeds({ rtdb: adapter(deviceDb(uid, auth.claims[uid]), rec), rid: A, brandId: 'tb', onState: (s) => states.push(s) });
    return { uid, auth, rec, states, feeds, last: () => states[states.length - 1] || {} };
  }

  // ── 1. PAIRED: all 7 listeners deliver a first successful callback; control carries the real writer's payload; loaded, no sessionLost ──
  const P = await pairAndFeed(N_FULL);
  {
    await until(() => FEEDS(A).every((k) => P.rec[k] && P.rec[k].first) && P.last().loaded);
    const missing = FEEDS(A).filter((k) => !(P.rec[k] && P.rec[k].first));
    assert.deepStrictEqual(missing, [], `🔴 G2-PAIRED: listeners without a successful first callback: ${missing.join(', ')}`);
    assert.deepStrictEqual(FEEDS(A).filter((k) => P.rec[k].error), [], '🔴 G2-PAIRED: a listener errored');
    const c = P.last().control;
    assert.ok(c && c.busy && c.busy.add_min === 10 && c.busy.by === P.uid, `🔴 G2-CONTROL-PAYLOAD: order_control did not deliver the real writeBusy payload (${JSON.stringify(c)})`);
    assert.strictEqual(P.last().loaded, true, '🔴 G2-PAIRED: never loaded'); assert.strictEqual(P.last().sessionLost, false, '🔴 G2-PAIRED: sessionLost');
    ok('paired (real pairDevice): all 7 feeds deliver a first successful callback, order_control carries the real writeBusy payload, loaded, no sessionLost');
  }
  // ── 2. REAL orders reach the /orders listener through the PRODUCTION callables, each REPLAYED (create → accept → replay; create →
  //    reject (cancelOrderCore) → replay): the handheld sees each transition ONCE, and a replay changes nothing ──
  {
    const place = async (id) => {
      const u = buildCreateOrderUpdates({ orderId: id, orderType: 'pickup', now: Date.now(), trackingToken: `tk${id}`, total: 100, lat: null, lng: null,
        fields: { customer_name: 'Ana', customer_phone: '50499990000', items_text: '1x', notes: '', payment_method: 'cash', pickup_time: 'standard' },   /* pickup_time: what the real createOrder passes (index.js:651 sanitize → 'standard') */
        hubSnap: { hub_lat: 1, hub_lng: 2, restaurant_name: 'R', restaurant_phone: '1' },
        restaurantId: A, priceBreakdown: { total_cents: 10000, subtotal_cents: 8696, tax_cents: 1304 }, facturaPriced: { items: null }, cashTenderedCents: 10000 });
      u[`orders/${id}`] = { ...u[`orders/${id}`], routing_reason: 'nearest' };   // the location router's output on a created order (the handheld callables require a routed order)
      await db.ref().update(u);
      assert.ok(await until(() => P.last().orders && P.last().orders[id] && P.last().orders[id].status === 'new'), `🔴 G2-ORDER: the created order ${id} did not reach the handheld as new`);
    };
    const call = callAs({ uid: P.uid, token: P.auth.claims[P.uid] });
    const statusLog = (id) => P.states.map((st) => st.orders && st.orders[id] && st.orders[id].status).filter(Boolean).filter((v, i, arr) => v !== arr[i - 1]);
    await place('g2o1');
    const acc = { rid: A, oid: 'g2o1', op_id: 'g2-op-accept-1', prep_min: 20 };
    const r1 = await call('merchantAccept', acc);
    assert.ok(r1 && r1.ok !== false, `premise: merchantAccept committed (${JSON.stringify(r1)})`);
    assert.ok(await until(() => P.last().orders.g2o1.status === 'preparing'), '🔴 G2-ACCEPT: merchantAccept did not reach the handheld as preparing');
    const r1b = await call('merchantAccept', acc); await sleep(800);
    assert.deepStrictEqual(r1b, r1, '🔴 G2-ACCEPT-REPLAY: the replayed op did not return the original receipt');
    assert.strictEqual(P.last().orders.g2o1.status, 'preparing', '🔴 G2-ACCEPT-REPLAY: the replay changed the handheld feed');
    assert.deepStrictEqual(statusLog('g2o1'), ['new', 'preparing'], `🔴 G2-ACCEPT-REPLAY: the handheld saw ${JSON.stringify(statusLog('g2o1'))}`);
    await place('g2o2');
    const rej = { rid: A, oid: 'g2o2', op_id: 'g2-op-reject-1', reason: 'saturada', note: null, gone_items: null };
    const r2 = await call('merchantReject', rej);
    assert.ok(await until(() => P.last().orders.g2o2.status === 'cancelled'), `🔴 G2-REJECT: merchantReject (cancelOrderCore) did not reach the handheld as cancelled (${JSON.stringify(r2)})`);
    const r2b = await call('merchantReject', rej); await sleep(800);
    assert.strictEqual(r2.state, 'cancelled', `premise: merchantReject cancelled the cash order (${JSON.stringify(r2)})`);
    assert.strictEqual(r2b.state, r2.state, `🔴 G2-REJECT-REPLAY: the replayed op did not return the stored outcome (${JSON.stringify(r2b)})`);   // merchant-reject.js:104 — a replay returns the stored reject_outcome, never re-runs the core
    assert.deepStrictEqual(statusLog('g2o2'), ['new', 'cancelled'], `🔴 G2-REJECT-REPLAY: the handheld saw ${JSON.stringify(statusLog('g2o2'))}`);
    ok('real orders through the PRODUCTION callables under N-full: merchantAccept → preparing and merchantReject (cancelOrderCore) → cancelled each reach the handheld once; replaying each op returns the same receipt and changes nothing');
  }
  // ── 3. REVOCATION, asserted on order_control ITSELF (real revokeDevice) ──
  async function revokeCell(S) {
    const before = S.rec[`order_control/${A}`].values.length;
    await D.revokeDevice(deps(S.auth), MGR, { rid: A, uid: S.uid });
    await until(() => S.rec[`order_control/${A}`].error !== null, 3000);
    await MC.writeBusy(ctl, A, { add_min: 20, dur_min: 60, actor: 'after_revoke' });   // a control change AFTER revocation
    await sleep(1200);
    const r = S.rec[`order_control/${A}`];
    const leaked = r.values.slice(before).filter((v) => v && v.busy && v.busy.by === 'after_revoke');
    let fresh = 'denied'; try { await deviceDb(S.uid, S.auth.claims[S.uid]).ref(`order_control/${A}`).once('value'); fresh = 'allowed'; } catch (_) { /* denied */ }
    return { cancelled: /PERMISSION_DENIED/i.test(String(r.error)), leaked: leaked.length, fresh, sessionLost: S.last().sessionLost };
  }
  {
    const r = await revokeCell(P);
    assert.ok(r.cancelled, '🔴 G2-REVOKE: the order_control listener was not cancelled with PERMISSION_DENIED after revokeDevice');
    assert.strictEqual(r.leaked, 0, '🔴 G2-REVOKE: a control change written after revocation reached the revoked device');
    assert.strictEqual(r.fresh, 'denied', '🔴 G2-REVOKE: a fresh order_control read after revocation was allowed');
    assert.strictEqual(r.sessionLost, true, 'premise: the app went to sessionLost');
    P.feeds.stop();
    ok('revoked (real revokeDevice): order_control ITSELF is cancelled (PERMISSION_DENIED), a later real control change never arrives, a fresh read is denied');
  }
  // ── 3b. NON-VACUITY: under an N-full whose control read LACKS the revoked check, the same cell detects the leak ──
  {
    const rules = JSON.parse(N_FULL); const leaf = rules.rules.order_control.$rid['.read'];
    assert.ok(leaf.includes(REVOKED_TAIL), 'premise: the control read carries the revoked check');
    rules.rules.order_control.$rid['.read'] = leaf.replace(REVOKED_TAIL, '');
    const M = await pairAndFeed(JSON.stringify(rules));
    await until(() => M.last().loaded);
    const r = await revokeCell(M); M.feeds.stop();
    assert.ok(r.sessionLost, 'premise: /orders still sends the mutant session to sessionLost (the signal that would MASK the gap)');
    assert.ok(!r.cancelled || r.leaked > 0 || r.fresh === 'allowed', '🔴 G2-NONVACUOUS: the per-listener revocation cell did not detect a control rule without its revoked check');
    ok(`non-vacuous: without the control rule's revoked check the cell detects it (cancelled=${r.cancelled}, leaked=${r.leaked}, fresh=${r.fresh}) although sessionLost is still true`);
  }
  // ── 4. cross-rid + a plain merchant on the device clause ──
  {
    await seed(); await putRules(N_FULL);
    const auth = adminAuth(); const { uid } = await D.pairDevice(deps(auth), MGR, { rid: A, label: 'X' });
    let crossRid = 'denied'; try { await deviceDb(uid, auth.claims[uid]).ref(`order_control/${B}`).once('value'); crossRid = 'allowed'; } catch (_) { /* denied */ }
    assert.strictEqual(crossRid, 'denied', '🔴 G2-CROSS-RID: a device paired to A read order_control/B');
    let merchant = 'denied'; try { await env.authenticatedContext('mgr_c', {}).database(`http://${HOST}?ns=${NS}`).ref(`order_control/${A}`).once('value'); merchant = 'allowed'; } catch (_) { /* denied */ }
    assert.strictEqual(merchant, 'denied', '🔴 G2-MERCHANT: a plain merchant read order_control/A');
    ok('a device paired to A is denied order_control/B; a plain merchant (the location manager) is denied order_control/A');
  }
  await env.cleanup();
  console.log(`g2-handheld-feeds.emulator: OK (${n})`);
  process.exit(0);
})().catch((e) => { console.error('g2-handheld-feeds.emulator: FAIL\n', e && e.message ? e.message : e); process.exit(1); });
