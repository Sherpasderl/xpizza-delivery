'use strict';
// The Anuncio LEDGER world (PLAN-anuncio-ledger r5), shared by ledger/anuncio-decision.test.js and ledger/anuncio-producer.test.js. Test-only.
//   setSwitch: the Anuncio switch through the REAL config writer, the stored `at` the server's (moved from anuncio-decision.test.js).
//   ledgerWorld: the free-week world (test/_anuncio-free-world.js: bookings, slots, claims and the switch log by their REAL writers) carried
//   into the SHARED payouts world (test/_payouts-world.js: the payee map by its REAL appender, live_from, W committed by the REAL seal).
//   The two doubles differ, so the Anuncio nodes are COPIED as stored (the real writers' output, never hand-built).
const assert = require('assert');
const CFG = require('../marketing/config');
const A = require('../marketing/anuncio-core');
const PW = require('./_payouts-world');
const MAPCORE = require('../tools/payout-payee-core');
const R = require('../access/roster');
const { verifyIdToken, req, OWNER } = require('./_anuncio-world');
const { RID, freeWorld } = require('./_anuncio-free-world');

// the switch log as the REAL writer commits it: the stored `at` is the server's — the fake's ref stamps the given time for the sentinel
const resolveSv = (v, t) => (v && typeof v === 'object' ? (v['.sv'] === 'timestamp' && Object.keys(v).length === 1 ? t : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveSv(x, t)]))) : v);
async function setSwitch(db, on, serverT) {
  const cur = db.get(CFG.PATH); const expected = cur ? cur.policy_version : 0;
  const cfg = { offers_enabled: cur ? cur.offers_enabled === true : false, anuncio_enabled: on, collections_enabled: cur ? cur.collections_enabled === true : false, anuncio_price_cents: cur ? cur.anuncio_price_cents : 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } };
  const wrap = { ref: (p) => { const r = db.ref(p); return { ...r, transaction: (fn) => r.transaction((c) => resolveSv(fn(c), serverT)) }; } };
  const w = await CFG.writeMarketingConfig(wrap, { expected, config: cfg, actor: 'cli:owner', now: serverT });
  assert.strictEqual(w.ok, true, `premise: the switch write ${JSON.stringify(w)}`);
}

const clone = (v) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const NODES = Object.freeze(['anuncio_bookings', 'anuncio_slots', 'anuncio_free_claims', CFG.PATH]);
const book = (adb, body, t) => A.anuncioBookCore({ db: adb, verifyIdToken, now: () => t }, req(`t-${OWNER}`, { rid: RID, ...body }));
// map: the rid's payee map entry (recorded a month early, effective 2 h later); null ⇒ the rid stays unmapped
async function ledgerWorld({ map = PW.PAYEE, s8b = true, atTx = null, onTx = null } = {}) {
  const adb = await freeWorld();
  const pre = map ? async (d, c) => { await MAPCORE.appendMap(d, { rid: RID, payee: map, from: c.t + 2 * PW.H }, PW.OWNER, () => c.t); } : null;
  // ONE company (payee) owning two brands — X. Pizza and TB (the Anuncio branch tb_sur) — the Pagos admission needs payouts.read on EVERY
  // brand among the payee's rids: TB's owner is bootstrapped by the REAL roster writer as the same person
  const brands = { brands: { x_pizza: { name: 'X. Pizza', active: true, locations: { x_pizza: 'member' }, activation: { state: 'legacy', since: 1 } },
    tb: { name: 'TB', active: true, locations: { tb_sur: 'member' }, activation: { state: 'on', since: 1 } } },
    restaurants: { x_pizza: { identity: { name: 'X. Pizza' } }, tb_sur: { identity: { name: 'TB Sur', brand_id: 'tb' } } } };
  const setup = async (db, c, deps) => { assert.strictEqual((await R.mutateRoster(deps, 'tb', { kind: 'cli', operator: 'op' }, { type: 'bootstrap_owner', uid: 'ownerX1', profile: { name: 'Dueña', email: 'd@x.hn' } })).ok, true, 'premise: TB owner'); };
  const pw = await PW.world({ pre, s8b, atTx, onTx, brands, setup });
  const carry = () => { for (const n of NODES) pw.db.setAt(n, clone(adb.get(n))); };
  return { adb, ...pw, carry };
}

// a BOOKED world: the Anuncio ON since the day before W, one booking of W by the REAL recorder (free ⇒ the merit comp), carried, and the
// go-live step's cursor at W. → ledgerWorld's result
const AM = require('../marketing/anuncio-model');
// switchAt: the switch write's server time (default: the day before W; INSIDE W = the bootstrap week ⇒ switch_unprovable, as AD-UNPROV)
async function bookedWorld({ week, id, bookAt, free = false, map, atTx, onTx, switchAt } = {}) {
  const w = await ledgerWorld({ map, atTx, onTx });
  await setSwitch(w.adb, true, switchAt === undefined ? AM.weekBounds(week).start - 24 * PW.H : switchAt);
  const r = await book(w.adb, { week, booking_id: id, ...(free ? { free: true } : {}) }, bookAt);
  assert.strictEqual(r.status, 200, `premise: the booking ${JSON.stringify(r.body)}`);
  w.carry(); w.db.setAt(`${PW_ROOT}/anuncio_cursor`, { week });
  return w;
}
const PW_ROOT = 'ledger/payout';

module.exports = { setSwitch, ledgerWorld, bookedWorld, book, NODES, RID };
