'use strict';
// PLAN-5f-marketing-price r0 (APPROVED 2026-11-14) step 1a — offerFor, the ONE best restaurant offer for an order, pure.
//   Every offer is written by 3a's REAL cores (marketingOfferSaveCore → marketingOfferSetStateCore), so the entries read here are
//   exactly what marketing_live/{rid} holds in production; the switches by the REAL config writer; the live menu by the REAL catalog
//   mirror writer; the food total by the REAL computeServerTotal; the envío by the REAL quoteDelivery. Never a hand-built entry,
//   except where a cell names the malformation it plants.
// Run: node marketing/offer-price.test.js
const assert = require('assert');
const { createFakeDb } = require('../merchant/_fake-db');
const R = require('../access/roster');
const { makeRtdbMirror } = require('../catalog/mirror-rtdb');
const { makeRtdbMirrorReader } = require('../catalog/snapshot-fallback');
const CFG = require('./config');
const C = require('./offers-core');
const { buildMenu } = require('../catalog/catalog-menu');
const { computeServerTotal } = require('../menu-pricing');
const P = require('../delivery/delivery-pricing');
const OP = require('./offer-price');

let n = 0; let FINISHED = false; const fails = [];
async function cell(label, fn) { try { await fn(label); console.log(`  ✓ ${++n} ${label}`); } catch (e) { fails.push(label); console.log(`  ✗ ${label}: ${e.message}`); } }
process.on('exit', (c) => { if (c === 0 && !FINISHED) { process.stderr.write('  ✗ offer-price: exited without completing\n'); process.exitCode = 1; } });

// production transaction semantics over the shared fake (the SDK's uncached first run sees null) — as 3a's offers-core.test.js
function prodDb(fake) {
  return { ref(p = '') {
    const r = fake.ref(p);
    return { ...r, get: () => r.once(),
      async transaction(fn) {
        const cold = fn(null);
        if (cold === undefined) return { committed: false, snapshot: { val: () => null } };
        if (fake.get(p) === null) { fake.put(p, cold); return { committed: true, snapshot: { val: () => fake.get(p) } }; }
        return r.transaction(fn);
      } };
  } };
}
const snap = (docs) => ({ empty: docs.length === 0, docs: docs.map((v, i) => ({ id: `d${i}`, data: () => v })) });
const versionMenu = (rows, cats) => buildMenu(snap(rows.map(([key, price, cat]) => ({ key, price, display: { price, cat, name: key } }))), snap([]),
  { exists: true, data: () => ({ categories: cats.map((id) => ({ id })), item_order: rows.map((r) => r[0]) }) }, 'test');

const NOW = Date.UTC(2026, 10, 16, 18);   // Mon 16 Nov 2026 12:00 HN
const DAY = 86400000; const HOUR = 3600000; const MIN = 60000;
const hn = (y, mo, d, h = 0, mi = 0) => Date.UTC(y, mo - 1, d, h + 6, mi);
const OWNER = 'ownerMk01';
const K1 = 'i_aaaaaaaaaaaa', K2 = 'i_bbbbbbbbbbbb', K3 = 'i_cccccccccccc';
const MENU = { [K1]: 150, [K2]: 220, [K3]: 90 }; const EXTRAS = { Queso: 30 };
const TABLES = require('../menu-pricing').withPair({ restaurantId: 'tb_centro', menu: MENU, extras: EXTRAS }, { key_mode: 'name', extras_model: 'count_once' });   // B5: tables state their pair
const verifyIdToken = async (t) => { if (t !== `t-${OWNER}`) throw new Error('bad token'); return { uid: OWNER }; };

async function world({ offers_enabled = true, audience_enabled = undefined } = {}) {
  const fake = createFakeDb({
    brands: { tb: { name: 'Tercera', active: true, locations: { tb_centro: 'member' }, activation: { state: 'on', since: 1 } } },
    restaurants: { tb_centro: { identity: { brand_id: 'tb', name: 'tb_centro', active: true, version: 1 } } },
  });
  const db = prodDb(fake);
  assert.strictEqual((await R.mutateRoster({ db: fake, now: () => 1 }, 'tb', { kind: 'cli', operator: 'op' }, { type: 'bootstrap_owner', uid: OWNER, profile: { name: 'Dueña', email: 'd@tb.hn' } })).ok, true, 'premise: owner');
  await makeRtdbMirror(db)('tb_centro', { version: 'v1', seq: 1, rid: 'tb_centro', menu: MENU, extras: EXTRAS });
  await db.ref('platform_config/pending_sweep_exit').set({ at: 1, by: 'test' });   // the owner's go-live marker (PLAN-5f-pending-sweep r1 §4)
  const w = await CFG.writeMarketingConfig(db, { expected: 0, config: { offers_enabled, anuncio_enabled: false, collections_enabled: false, ...(audience_enabled === undefined ? {} : { audience_enabled }), anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 1 });
  assert.strictEqual(w.ok, true, 'premise: config written');
  const deps = { db, verifyIdToken, now: () => NOW, readMirror: makeRtdbMirrorReader(db), readCategoryMenu: async () => versionMenu([[K1, 150, 'pizzas'], [K2, 220, 'pizzas'], [K3, 90, 'bebidas']], ['pizzas', 'bebidas']) };
  // ONE offer, published by the REAL cores (save draft → active); offers_enabled must be on to write, so OFF worlds flip it after
  const req = (body) => ({ method: 'POST', body: { rid: 'tb_centro', ...body }, get: (h) => (h === 'authorization' ? `Bearer t-${OWNER}` : undefined) });
  // the REAL save core, unasserted (a refusal cell reads its answer)
  const save = (o) => C.marketingOfferSaveCore(deps, req({ expected_rev: 0, offer: { name: 'Oferta', audience: 'all', branches: ['tb_centro'], schedule: { start: NOW, end: NOW + 30 * DAY, days: [0, 1, 2, 3, 4, 5, 6] }, ...o } }));
  const publish = async (o) => {
    const s = await save(o);
    assert.strictEqual(s.status, 200, `premise: saved (${JSON.stringify(s.body)})`);
    const m = await C.marketingOfferSetStateCore(deps, req({ offer_id: s.body.offer.id, to: 'active', expected_rev: 1 }));
    assert.strictEqual(m.status, 200, `premise: published (${JSON.stringify(m.body)})`);
    return s.body.offer.id;
  };
  const cfg = async () => CFG.readMarketingConfig(db);
  const live = () => fake.get('marketing_brand/tb/live/tb_centro');   // 3a's ONE brand root (c4538460a)
  // An envío entry PLANTED in the mirror: 3a's v1 core refuses the type (owner 11-15), so no writer can mirror one — this is a REAL
  // projection (a pct offer through the cores) with its type turned into envío; params absent = how RTDB stores «sin mínimo»
  const plantEnvio = async (params) => {
    const id = await publish({ type: 'pct', params: { pct: 5 } });
    const e = { ...live()[id], type: 'envio' }; delete e.params; if (params && Object.keys(params).length) e.params = params;
    fake.put(`marketing_brand/tb/live/tb_centro/${id}`, e);
    return id;
  };
  return { fake, db, save, publish, cfg, live, plantEnvio };
}
const line = (key, qty = 1, extras = []) => ({ name: key, qty, extras });
const food = (items) => { const t = computeServerTotal(items, 'tb_centro', TABLES); assert.strictEqual(t.error, null, 'premise: priceable cart'); return t.total; };
const PRICING = { policy_version: 1, bands: [{ max_km: 10, cents: 6000 }], restaurants: { tb_centro: { active: true, free_delivery: false } } };
const HUB = { lat: 14.1, lng: -87.2 }; const PIN = { lat: 14.11, lng: -87.21, confirmed: true };
const envio = ({ free = false, mode = 'delivery', uid = 'cust1' } = {}) => {
  const pricing = P.readPricing({ ...PRICING, restaurants: { tb_centro: { active: true, free_delivery: free } } }, 'tb_centro');
  const q = P.quoteDelivery({ pricing, hub: HUB, mode, pin: PIN, customerUid: uid });
  assert.ok(q.ctx, `premise: a server envío ctx (${JSON.stringify(q)})`);
  return q.ctx;
};
const pick = async (w, items, more = {}) => OP.offerFor({ cfg: await w.cfg(), live: w.live(), nowMs: NOW + HOUR, items, rid: 'tb_centro', tables: TABLES, baseTotalL: food(items), deliveryContext: null, reward: null, ...more });
const brief = (o) => (o ? { type: o.type, discount_cents: o.discount_cents, waived_envio_cents: o.waived_envio_cents } : null);

(async () => {
  await cell('OP-OFF: offers_enabled off ⇒ null, and the mirror is never read', async (L) => {
    const w = await world();
    await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    await CFG.writeMarketingConfig(w.db, { expected: 1, config: { offers_enabled: false, anuncio_enabled: false, collections_enabled: false, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 2 });
    const trap = new Proxy({}, { get() { throw new Error('the mirror was read with offers OFF'); }, ownKeys() { throw new Error('the mirror was read with offers OFF'); } });
    assert.strictEqual(OP.offerFor({ cfg: await w.cfg(), live: trap, nowMs: NOW + HOUR, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440, deliveryContext: null, reward: null }), null, L);
    assert.strictEqual(OP.offerFor({ cfg: null, live: trap, nowMs: NOW, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440 }), null, `${L}: no config`);
  });
  await cell('OP-REWARD: a redemption on the order ⇒ no offer (no stacking, DECISIONS Q3)', async (L) => {
    const w = await world(); await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    assert.ok(await pick(w, [line(K2, 2)]), `${L}: premise — applies without a reward`);
    assert.strictEqual(await pick(w, [line(K2, 2)], { reward: { ok: true, model: 'add_free', freeItems: [] } }), null, L);
  });
  await cell('OP-PCT: pct of the GROSS food, floored to a WHOLE lempira (Q1); an explicit max caps it; an ABSENT max = no max (Q2; 3a stores {pct} only since b62765981)', async (L) => {
    const w = await world(); await w.publish({ type: 'pct', params: { pct: 15, max_cents: 100000 } });
    // L 370 × 15 % = 55.50 → L 55
    assert.deepStrictEqual(brief(await pick(w, [line(K1), line(K2)])), { type: 'pct', discount_cents: 5500, waived_envio_cents: 0 }, `${L}: floored`);
    const w2 = await world(); await w2.publish({ type: 'pct', params: { pct: 50, max_cents: 10000 } });
    assert.deepStrictEqual(brief(await pick(w2, [line(K2, 2)])), { type: 'pct', discount_cents: 10000, waived_envio_cents: 0 }, `${L}: L 220 capped at L 100`);
    const w3 = await world(); await w3.publish({ type: 'pct', params: { pct: 20 } });
    assert.ok(!('max_cents' in w3.live()[Object.keys(w3.live())[0]].params), `${L}: premise — 3a stores no max as ABSENT`);
    assert.deepStrictEqual(brief(await pick(w3, [line(K2, 2)])), { type: 'pct', discount_cents: 8800, waived_envio_cents: 0 }, `${L}: no max ⇒ 20 % of L 440 uncapped`);
  });
  await cell('OP-LPS: food ≥ min ⇒ off; one lempira under ⇒ nothing', async (L) => {
    const w = await world(); await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 37000 } });
    assert.deepStrictEqual(brief(await pick(w, [line(K1), line(K2)])), { type: 'lps', discount_cents: 5000, waived_envio_cents: 0 }, `${L}: L 370 = min`);
    assert.strictEqual(await pick(w, [line(K1)]), null, `${L}: L 150 < min`);
    const w2 = await world(); await w2.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 37100 } });
    assert.strictEqual(await pick(w2, [line(K1), line(K2)]), null, `${L}: L 370 < L 371`);
  });
  await cell('OP-WHOLE: a money field that is not a positive whole lempira (0, or centavos — 3a\'s writer refuses both since b62765981) in the mirror ⇒ the entry is malformed, never applied (Q1b, Q2)', async (L) => {
    const w = await world(); const id = await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const p = await world(); const pid = await p.publish({ type: 'pct', params: { pct: 20, max_cents: 10000 } });
    const good = w.live()[id]; const gp = p.live()[pid];
    for (const [k, live] of [['off 4550', { [id]: { ...good, params: { ...good.params, off_cents: 4550 } } }], ['off 0', { [id]: { ...good, params: { ...good.params, off_cents: 0 } } }],
      ['min 20050', { [id]: { ...good, params: { ...good.params, min_cents: 20050 } } }], ['pct max 0', { [pid]: { ...gp, params: { ...gp.params, max_cents: 0 } } }], ['pct max 4550', { [pid]: { ...gp, params: { ...gp.params, max_cents: 4550 } } }]]) {
      assert.strictEqual(OP.offerFor({ cfg: await w.cfg(), live, nowMs: NOW + HOUR, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440 }), null, `${L}: ${k}`);
    }
    assert.ok(await pick(w, [line(K2, 2)]) && await pick(p, [line(K2, 2)]), `${L}: control — the real writer's records apply`);
  });
  await cell('OP-BOGO: the eligible units sorted dearest first, every 2nd unit free up to free_per_order (Q4); extras are paid', async (L) => {
    const w = await world(); await w.publish({ type: 'bogo', params: { items: [K1, K2], free_per_order: 1 } });
    // units 220, 150, 150 (+ an extra on one K1, still paid) ⇒ the 2nd unit (L 150) is free
    assert.deepStrictEqual(brief(await pick(w, [line(K2), line(K1, 2, [{ name: 'Queso' }])])), { type: 'bogo', discount_cents: 15000, waived_envio_cents: 0 }, `${L}: one free`);
    assert.strictEqual(await pick(w, [line(K2), line(K3, 3)]), null, `${L}: one eligible unit ⇒ nothing`);
    const w2 = await world(); await w2.publish({ type: 'bogo', params: { items: [K1, K2], free_per_order: 2 } });
    // units 220, 220, 150, 150 ⇒ the 2nd and 4th (L 220 + L 150)
    assert.deepStrictEqual(brief(await pick(w2, [line(K1, 2), line(K2, 2)])), { type: 'bogo', discount_cents: 37000, waived_envio_cents: 0 }, `${L}: two free`);
    const w3 = await world(); await w3.publish({ type: 'bogo', params: { items: [K1, K2], free_per_order: 1 } });
    assert.deepStrictEqual(brief(await pick(w3, [line(K1, 2), line(K2, 2)])), { type: 'bogo', discount_cents: 22000, waived_envio_cents: 0 }, `${L}: capped at free_per_order (the 2nd unit, L 220)`);
  });
  await cell('OP-BOGO-ASSERT: a per-line sum that is not the base total ⇒ no offer (never a second source of truth)', async (L) => {
    const w = await world(); await w.publish({ type: 'bogo', params: { items: [K1, K2], free_per_order: 1 } });
    const items = [line(K2), line(K1, 2)];
    assert.ok(await pick(w, items), `${L}: premise — applies at the true base`);
    assert.strictEqual(await pick(w, items, { baseTotalL: food(items) + 1 }), null, L);
  });
  await cell('OP-ENVIO: v1 (owner 11-15: «envío gratis» held until the payout ledger) — an envío entry that reaches the mirror is NEVER priced: no waiver on a delivery, a pickup, under or over its minimum', async (L) => {
    const w = await world(); await w.plantEnvio({ min_cents: 30000 });
    for (const [k, items, ctx] of [['delivery ≥ min', [line(K2, 2)], envio()], ['pickup', [line(K2, 2)], envio({ mode: 'pickup' })], ['under min', [line(K2)], envio()]]) {
      assert.strictEqual(await pick(w, items, { deliveryContext: ctx }), null, `🔴 ${L}: ${k}`);
    }
  });
  await cell('OP-ENVIO-NOMIN: v1 — a «sin mínimo» envío as RTDB stores it (no params node) is NEVER priced either; a params-less pct stays unpriced', async (L) => {
    const w = await world(); const id = await w.plantEnvio({});
    assert.strictEqual(w.fake.get(`marketing_brand/tb/live/tb_centro/${id}/params`), null, `${L}: premise — no params node`);
    assert.strictEqual(await pick(w, [line(K2)], { deliveryContext: envio() }), null, `🔴 ${L}: never priced`);
    const pct = await world(); const pid = await pct.publish({ type: 'pct', params: { pct: 20 } });
    pct.fake.put(`marketing_brand/tb/live/tb_centro/${pid}/params`, null);
    assert.strictEqual(await pick(pct, [line(K2, 2)]), null, `${L}: a params-less pct stays unpriced`);
    assert.ok(!OP.TYPES_PRICED.includes('envio'), `🔴 ${L}: envío is not a priced type (the poll / stored-offer re-entry refuse it too)`);
  });
  await cell('OP-BEST: the largest saving wins; Sherpa promo + a FOOD offer combine; a tie ⇒ the smallest offer id', async (L) => {
    const w = await world();
    await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    await w.publish({ type: 'pct', params: { pct: 20, max_cents: 100000 } });
    await w.plantEnvio({});   // no minimum = absent (b62765981)
    assert.deepStrictEqual(brief(await pick(w, [line(K2, 2)], { deliveryContext: envio() })), { type: 'pct', discount_cents: 8800, waived_envio_cents: 0 }, `${L}: L 88 beats L 60 and L 50`);
    assert.deepStrictEqual(brief(await pick(w, [line(K2, 2)], { deliveryContext: envio({ free: true }) })), { type: 'pct', discount_cents: 8800, waived_envio_cents: 0 }, `${L}: Sherpa's promo + the food offer`);
    const t = await world();
    const a = await t.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const b = await t.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 10000 } });
    assert.strictEqual((await pick(t, [line(K2, 2)])).offer_id, [a, b].sort()[0], `${L}: tie ⇒ smallest id`);
  });
  await cell('OP-SCHEDULE: before start / after end (still mirrored) ⇒ nothing; an HN window across midnight belongs to its start day; Sat→Sun wraps', async (L) => {
    const w = await world();
    await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 }, schedule: { start: NOW + DAY, end: NOW + 3 * DAY, days: [0, 1, 2, 3, 4, 5, 6] } });
    const at = async (ms) => brief(await OP.offerFor({ cfg: await w.cfg(), live: w.live(), nowMs: ms, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440 }));
    assert.strictEqual(await at(NOW + DAY - 1), null, `${L}: before start`);
    assert.ok(await at(NOW + DAY), `${L}: at start`);
    assert.ok(await at(NOW + 3 * DAY - 1), `${L}: just before end`);
    assert.ok(w.live() && Object.keys(w.live()).length === 1, `${L}: premise — still mirrored after end`);
    assert.strictEqual(await at(NOW + 3 * DAY), null, `${L}: at end`);
    const f = await world();   // Fri + Sat 21:00–00:00 HN
    await f.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 }, schedule: { start: NOW, end: NOW + 30 * DAY, days: [5, 6], window: { from: 1260, to: 0 } } });
    const atF = async (ms) => brief(await OP.offerFor({ cfg: await f.cfg(), live: f.live(), nowMs: ms, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440 }));
    assert.strictEqual(await atF(hn(2026, 11, 20, 20, 59)), null, `${L}: Fri 20:59`);
    assert.ok(await atF(hn(2026, 11, 20, 21, 0)), `${L}: Fri 21:00`);
    assert.ok(await atF(hn(2026, 11, 20, 23, 59)), `${L}: Fri 23:59`);
    assert.ok(await atF(hn(2026, 11, 21, 23, 30)), `${L}: Sat 23:30`);
    assert.strictEqual(await atF(hn(2026, 11, 22, 0, 0)), null, `${L}: Sun 00:00 — the window belongs to Saturday and has ended`);
    assert.strictEqual(await atF(hn(2026, 11, 19, 22, 0)), null, `${L}: Thu 22:00`);
    const s = await world();   // Sat 23:00 → Sun 01:00 wraps the week
    await s.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 }, schedule: { start: NOW, end: NOW + 30 * DAY, days: [6], window: { from: 1380, to: 60 } } });
    const atS = async (ms) => brief(await OP.offerFor({ cfg: await s.cfg(), live: s.live(), nowMs: ms, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440 }));
    assert.ok(await atS(hn(2026, 11, 22, 0, 30)), `${L}: Sun 00:30`);
    assert.strictEqual(await atS(hn(2026, 11, 22, 1, 0)), null, `${L}: Sun 01:00`);
  });
  // offer-audience BUILD T5 (PLAN r4.1 §1, BRIEF §1/§2): the eligibility table. Every audience offer is written by 3a's REAL cores with the
  // program ON (f752f4644: audience_enabled behind audienceEnabled) — 3a's 🔴 AUDSW-ON-MIRROR / AUDSW-ON-NUEVOS-MIRROR entries, never a plant.
  const setAudience = async (w, on, expected) => { const r = await CFG.writeMarketingConfig(w.db, { expected, config: { offers_enabled: true, anuncio_enabled: false, collections_enabled: false, audience_enabled: on, anuncio_price_cents: 45000, thresholds: { rating_min: 4.5, min_ratings: 10 } }, actor: 'cli:op', now: 2 + expected }); assert.strictEqual(r.ok, true, `premise: audience_enabled → ${on}`); };
  await cell('OP-AUDIENCE-OFF: with the program OFF an audience save is REFUSED (400 audience_not_enabled, 3a) and writes nothing', async (L) => {
    for (const o of [{ type: 'lps', params: { off_cents: 5000, min_cents: 20000 }, audience: 'returning' }, { type: 'pct', params: { pct: 10 }, audience: 'new' }, { type: 'nuevos', params: { off_cents: 5000 }, audience: 'new' }]) {
      const w = await world(); const before = JSON.stringify(w.fake.get('marketing_brand/tb') ?? null);
      const s = await w.save(o);
      assert.deepStrictEqual([s.status, s.body && s.body.reason], [400, 'audience_not_enabled'], `${L}: ${o.type}/${o.audience} (${JSON.stringify(s.body)})`);
      assert.strictEqual(JSON.stringify(w.fake.get('marketing_brand/tb') ?? null), before, `${L}: ${o.type}/${o.audience} — the brand root is unchanged`);
    }
  });
  await cell('OP-AUDIENCE-TABLE: an audience offer prices ONLY for its kind, ONLY while the program is ON; kind none (guest / unresolved) never gets one', async (L) => {
    const cart = [line(K1), line(K2)];   // 370 L
    const rows = [
      [{ type: 'pct', params: { pct: 10 }, audience: 'new' }, { new: { type: 'pct', discount_cents: 3700, waived_envio_cents: 0 }, returning: null, none: null }],
      [{ type: 'lps', params: { off_cents: 5000, min_cents: 20000 }, audience: 'returning' }, { new: null, returning: { type: 'lps', discount_cents: 5000, waived_envio_cents: 0 }, none: null }],
      [{ type: 'nuevos', params: { off_cents: 5000 }, audience: 'new' }, { new: { type: 'nuevos', discount_cents: 5000, waived_envio_cents: 0 }, returning: null, none: null }],
      [{ type: 'pct', params: { pct: 10 }, audience: 'all' }, { new: { type: 'pct', discount_cents: 3700, waived_envio_cents: 0 }, returning: { type: 'pct', discount_cents: 3700, waived_envio_cents: 0 }, none: { type: 'pct', discount_cents: 3700, waived_envio_cents: 0 } }],
    ];
    for (const [o, want] of rows) {
      const w = await world({ audience_enabled: true }); const id = await w.publish(o);
      assert.strictEqual(w.live()[id].audience, o.audience, `premise: 3a mirrored audience ${o.audience}`);
      for (const kind of ['new', 'returning', 'none']) assert.deepStrictEqual(brief(await pick(w, cart, { kind })), want[kind], `🔴 ${L}: ${o.type}/${o.audience} × kind ${kind}`);
      assert.deepStrictEqual(brief(await pick(w, cart)), want.none, `🔴 ${L}: ${o.type}/${o.audience} × no kind given ⇒ none`);
      await setAudience(w, false, 1);   // rollback = OFF: 3a leaves the projection in the mirror; pricing must drop it
      assert.strictEqual(w.live()[id].audience, o.audience, `premise: the ${o.audience} projection stays in the mirror while OFF`);
      for (const kind of ['new', 'returning', 'none']) assert.deepStrictEqual(brief(await pick(w, cart, { kind })), o.audience === 'all' ? want[kind] : null, `🔴 ${L}: OFF — ${o.type}/${o.audience} × kind ${kind}`);
    }
  });
  await cell('OP-NUEVOS: pct ⇒ floor(food × pct) to whole lempiras (no max); off ⇒ off_cents capped at the food; the result carries audience + kind', async (L) => {
    const w = await world({ audience_enabled: true });
    const pid = await w.publish({ type: 'nuevos', params: { pct: 15 }, audience: 'new' });
    const o = await pick(w, [line(K1), line(K2)], { kind: 'new' });   // 370 L × 15 % = 55.5 L ⇒ 55 L
    assert.deepStrictEqual([brief(o), o.offer_id, o.pct, o.audience, o.audience_kind], [{ type: 'nuevos', discount_cents: 5500, waived_envio_cents: 0 }, pid, 15, 'new', 'new'], `🔴 ${L}: pct floored`);
    assert.deepStrictEqual(brief(await pick(w, Array.from({ length: 10 }, () => line(K2)).concat([line(K2, 10)]), { kind: 'new' })), { type: 'nuevos', discount_cents: 66000, waived_envio_cents: 0 }, `🔴 ${L}: no max (4400 L × 15 %)`);
    const w2 = await world({ audience_enabled: true });
    await w2.publish({ type: 'nuevos', params: { off_cents: 50000 }, audience: 'new' });
    assert.deepStrictEqual(brief(await pick(w2, [line(K3)], { kind: 'new' })), { type: 'nuevos', discount_cents: 9000, waived_envio_cents: 0 }, `🔴 ${L}: off 500 L on a 90 L cart ⇒ the food (90 L)`);
    assert.deepStrictEqual(brief(await pick(w2, [line(K1), line(K2)], { kind: 'new' })), { type: 'nuevos', discount_cents: 37000, waived_envio_cents: 0 }, `🔴 ${L}: off ⇒ capped at 370 L`);
  });
  await cell('OP-AUD-BEST: a NEW customer with a nuevos, a new-pct and an all-pct gets the LARGEST; a RETURNING one only the all-pct', async (L) => {
    const w = await world({ audience_enabled: true });
    await w.publish({ type: 'pct', params: { pct: 10 }, audience: 'all' });
    const nid = await w.publish({ type: 'nuevos', params: { off_cents: 6000 }, audience: 'new', name: 'Bienvenida' });
    await w.publish({ type: 'pct', params: { pct: 15 }, audience: 'new', name: 'Nuevos 15', schedule: { start: NOW, end: NOW + 30 * DAY, days: [0, 1, 2, 3, 4, 5, 6], window: { from: 0, to: 1 } } });   // out of window now
    const cart = [line(K1), line(K2)];
    const n1 = await pick(w, cart, { kind: 'new' });
    assert.deepStrictEqual([brief(n1), n1.offer_id], [{ type: 'nuevos', discount_cents: 6000, waived_envio_cents: 0 }, nid], `🔴 ${L}: NEW ⇒ the 60 L nuevos over the 37 L all-pct`);
    assert.deepStrictEqual(brief(await pick(w, cart, { kind: 'returning' })), { type: 'pct', discount_cents: 3700, waived_envio_cents: 0 }, `🔴 ${L}: RETURNING ⇒ the all-pct`);
    const r = await pick(w, cart, { kind: 'returning' });
    assert.ok(!('audience' in r) && !('audience_kind' in r), `${L}: an 'all' offer carries no audience fields (every pre-audience ctx byte-identical)`);
  });
  await cell('OP-AUD-FROZEN: frozen ⇒ stored ⇒ re-minted keeps audience + kind and the economics; the poll shows a nuevos; a stored audience offer whose kind ≠ audience is refused', async (L) => {
    const OFW = require('./offer-wire');
    const w = await world({ audience_enabled: true });
    await w.publish({ type: 'nuevos', params: { pct: 20 }, audience: 'new' });
    const o = await pick(w, [line(K1), line(K2)], { kind: 'new' });
    const frozen = OP.frozenOf(o);
    assert.deepStrictEqual([frozen.type, frozen.discount_cents, frozen.audience, frozen.audience_kind, frozen.funded_by], ['nuevos', 7400, 'new', 'new', 'restaurant'], `🔴 ${L}: frozen`);
    const back = OFW.storedOfferOf(JSON.parse(JSON.stringify(frozen)));
    assert.ok(OP.isServerOfferCtx(back), `🔴 ${L}: a stored nuevos re-enters as a server ctx (TYPES_PRICED)`);
    assert.deepStrictEqual([back.type, back.discount_cents, back.audience, back.audience_kind], ['nuevos', 7400, 'new', 'new'], `🔴 ${L}: round trip`);
    assert.deepStrictEqual(OP.pollOfferOf(frozen), { type: 'nuevos', discount_cents: 7400, waived_envio_cents: 0 }, `🔴 ${L}: poll (no audience / name / id)`);
    for (const bad of [{ ...frozen, audience_kind: 'returning' }, { ...frozen, audience_kind: undefined }, { ...frozen, audience: 'everyone' }, { ...frozen, audience: undefined }]) {
      assert.strictEqual(OFW.storedOfferOf(JSON.parse(JSON.stringify(bad))), null, `🔴 ${L}: refused ${JSON.stringify([bad.audience, bad.audience_kind])}`);
    }
  });
  await cell('OP-FUNDER: offerFunder — an audience-\'new\' offer is funded by its reconcile decision, absent ⇒ Sherpa; every other offer by its frozen funder', async (L) => {
    const w = await world({ audience_enabled: true });
    await w.publish({ type: 'nuevos', params: { off_cents: 5000 }, audience: 'new' });
    const frozenNew = OP.frozenOf(await pick(w, [line(K1), line(K2)], { kind: 'new' }));
    const w2 = await world({ audience_enabled: true });
    await w2.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 }, audience: 'returning' });
    const frozenRet = OP.frozenOf(await pick(w2, [line(K1), line(K2)], { kind: 'returning' }));
    const w3 = await world(); await w3.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const frozenAll = OP.frozenOf(await pick(w3, [line(K1), line(K2)]));
    assert.strictEqual(OP.offerFunder({ offer: frozenNew }), 'sherpa', `🔴 ${L}: new, no decision yet ⇒ Sherpa (absence never means the restaurant)`);
    assert.strictEqual(OP.offerFunder({ offer: frozenNew, offer_reconcile: { funded_by: 'restaurant', reason: 'first', at: 1 } }), 'restaurant', `🔴 ${L}: first ⇒ restaurant`);
    assert.strictEqual(OP.offerFunder({ offer: frozenNew, offer_reconcile: { funded_by: 'sherpa', reason: 'seen_before', at: 1 } }), 'sherpa', `${L}: seen before ⇒ Sherpa`);
    for (const bad of [{ funded_by: 'merchant' }, 'restaurant', null, { funded_by: null }]) assert.strictEqual(OP.offerFunder({ offer: frozenNew, offer_reconcile: bad }), 'sherpa', `🔴 ${L}: malformed decision ${JSON.stringify(bad)} ⇒ Sherpa`);
    assert.strictEqual(OP.offerFunder({ offer: frozenRet }), 'restaurant', `${L}: returning ⇒ its frozen funder`);
    assert.strictEqual(OP.offerFunder({ offer: frozenAll, offer_reconcile: { funded_by: 'sherpa' } }), 'restaurant', `${L}: an 'all' offer ignores any reconcile`);
    assert.strictEqual(OP.offerFunder({}), null, `${L}: no offer ⇒ no funder`);
  });
  await cell('OP-CTX: the result is a SERVER offer ctx (a JSON copy is not one); it carries id, rev, type, name, the amounts and the label facts (pct / min_cents) only', async (L) => {
    const w = await world(); const id = await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const o = await pick(w, [line(K2, 2)]);
    assert.ok(OP.isServerOfferCtx(o), L);
    assert.strictEqual(OP.isServerOfferCtx(JSON.parse(JSON.stringify(o))), false, `${L}: a copy`);
    assert.deepStrictEqual(Object.keys(o).sort(), ['discount_cents', 'min_cents', 'name', 'offer_id', 'rev', 'type', 'waived_envio_cents'], `${L} (+ the label fact min_cents for lps, advisor 11-14)`);
    assert.strictEqual(o.min_cents, 20000, L);
    assert.deepStrictEqual([o.offer_id, o.rev, o.name], [id, w.live()[id].rev, 'Oferta'], L);
  });
  await cell('OP-CAPS-ABSENT: offers v1 (owner 11-15) — 3a\'s REAL v1 core mirrors NO caps and the entry is priced; a legacy entry still carrying caps (any shape, even malformed) prices the same: caps are ignored', async (L) => {
    const w = await world(); const id = await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    assert.ok(!('caps' in w.live()[id]), `${L}: premise — 3a's v1 projection has no caps`);
    const want = { type: 'lps', discount_cents: 5000, waived_envio_cents: 0 };
    assert.deepStrictEqual(brief(await pick(w, [line(K2, 2)])), want, `🔴 ${L}: a caps-less entry is priced`);
    for (const caps of [{ redemptions: 1, spend_cents: 100, weekly: true }, { weekly: 'x' }, 'junk', null]) {
      w.fake.put(`marketing_brand/tb/live/tb_centro/${id}/caps`, caps);
      assert.deepStrictEqual(brief(await pick(w, [line(K2, 2)])), want, `🔴 ${L}: caps ${JSON.stringify(caps)} ignored`);
    }
  });
  // re-pinned (advisor 11-16, offer-audience build): 3a's audience switch f752f4644 — liveProjection(…, audienceOn) behind audience_enabled
  await cell('OP-PIN: the merged tree\'s marketing/offer-model.js (liveProjection) is byte-identical to 3a\'s audience-switch pin f752f4644 — the projection these cells price is the shipping one', async (L) => {
    const { execFileSync } = require('child_process');
    const pinned = execFileSync('git', ['show', 'f752f46442066aeb93d84d83bc45001d792f7cb9:./offer-model.js'], { cwd: __dirname, maxBuffer: 1 << 24 });
    assert.ok(Buffer.compare(pinned, require('fs').readFileSync(require('path').join(__dirname, 'offer-model.js'))) === 0, `🔴 ${L}: offer-model.js differs from f752f4644 — re-pin with the advisor`);
  });
  await cell('OP-MALFORMED: a corrupt mirror (not an object / a bad id / a missing rev / a bad schedule) applies nothing and never throws', async (L) => {
    const w = await world(); const id = await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const good = w.live()[id];
    for (const [k, live] of [['array', [good]], ['string', 'x'], ['bad id', { BAD: good }], ['no rev', { [id]: { ...good, rev: undefined } }], ['no start', { [id]: { ...good, schedule: { ...good.schedule, start: undefined } } }], ['days empty', { [id]: { ...good, schedule: { ...good.schedule, days: [] } } }], ['unknown type', { [id]: { ...good, type: 'gift' } }]]) {
      assert.strictEqual(OP.offerFor({ cfg: await w.cfg(), live, nowMs: NOW + HOUR, items: [line(K2, 2)], rid: 'tb_centro', tables: TABLES, baseTotalL: 440 }), null, `${L}: ${k}`);
    }
  });

  await cell('OP-POLL: the customer poll shows the frozen offer as {type,discount_cents,waived_envio_cents} only — no id, rev, usage, funder (Q9), no merchant name (advisor 11-14); none / malformed ⇒ null', async (L) => {
    const w = await world(); await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const offer = await pick(w, [line(K2, 2)]);
    assert.ok(offer, `${L}: premise — the REAL offer`);
    const stored = OP.frozenOf(offer);   // what the order write stores (offers v1: no usage hold)
    assert.deepStrictEqual(Object.keys(stored).sort(), ['discount_cents', 'funded_by', 'name', 'offer_id', 'rev', 'type', 'waived_envio_cents'], `🔴 ${L}: the frozen fact carries no usage / caps`);
    assert.deepStrictEqual(OP.pollOfferOf(stored), { type: 'lps', discount_cents: 5000, waived_envio_cents: 0 }, L);
    assert.ok(typeof stored.name === 'string' && !('name' in OP.pollOfferOf(stored)), `${L}: the stored record has a name; the poll never carries it`);
    for (const bad of [undefined, null, 'x', {}, { ...stored, discount_cents: -100 }, { ...stored, type: 'nope' }, { ...stored, type: 'envio', discount_cents: 0, waived_envio_cents: 6000 }, { ...stored, waived_envio_cents: 1.5 }]) assert.strictEqual(OP.pollOfferOf(bad), null, `${L}: ${JSON.stringify(bad)}`);
  });

  await cell('OP-QUOTE-SHAPE: the quote shows {type, pct?, min_cents?, discount_cents, waived_envio_cents} — pct for a pct offer, min_cents for an lps one; never a name, id or rev (advisor 11-14)', async (L) => {
    const w = await world(); await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 20000 } });
    const lps = await pick(w, [line(K2, 2)]);
    assert.deepStrictEqual(OP.quoteOfferOf(lps), { type: 'lps', min_cents: 20000, discount_cents: 5000, waived_envio_cents: 0 }, `${L}: lps`);
    const w2 = await world(); await w2.publish({ type: 'pct', params: { pct: 20, max_cents: 10000 } });
    assert.deepStrictEqual(OP.quoteOfferOf(await pick(w2, [line(K2, 2)])), { type: 'pct', pct: 20, discount_cents: 8800, waived_envio_cents: 0 }, `${L}: pct`);
    const w3 = await world(); await w3.plantEnvio({ min_cents: 20000 });
    assert.strictEqual(await pick(w3, [line(K2, 2)], { deliveryContext: envio() }), null, `${L}: envío (v1) is never quoted`);
    assert.ok(typeof lps.name === 'string' && !('name' in OP.quoteOfferOf(lps)) && !('offer_id' in OP.quoteOfferOf(lps)) && !('rev' in OP.quoteOfferOf(lps)), `${L}: the minted offer has a name; the quote never carries it`);
  });
  await cell('OP-NEXT: offer_next names the best live offer whose ONLY unmet condition is its minimum — the SAME eligibility (savingOf at the minimum)', async (L) => {
    const next = async (w, items, more = {}) => (OP.nextOfferFor({ cfg: await w.cfg(), live: w.live(), nowMs: NOW + HOUR, items, rid: 'tb_centro', tables: TABLES, baseTotalL: food(items), deliveryContext: null, reward: null, ...more }) || { shown: null }).shown;
    const w = await world(); await w.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 50000 } });
    assert.deepStrictEqual([await pick(w, [line(K2, 2)]), await next(w, [line(K2, 2)])], [null, { type: 'lps', remaining_cents: 6000, off_cents: 5000 }], `${L}: under the minimum (L 440 of L 500)`);
    const at = await world(); await at.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 44000 } });
    assert.deepStrictEqual([brief(await pick(at, [line(K2, 2)])), await next(at, [line(K2, 2)])], [{ type: 'lps', discount_cents: 5000, waived_envio_cents: 0 }, null], `${L}: at the minimum the offer applies, no next`);
    const two = await world(); await two.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 50000 } }); await two.publish({ type: 'lps', params: { off_cents: 8000, min_cents: 60000 } });
    assert.deepStrictEqual(await next(two, [line(K2, 2)]), { type: 'lps', remaining_cents: 16000, off_cents: 8000 }, `${L}: two ⇒ the best saving`);
    const ev = await world(); await ev.plantEnvio({ min_cents: 50000 });
    assert.strictEqual(await next(ev, [line(K2, 2)], { deliveryContext: envio() }), null, `🔴 ${L}: an envío offer is never suggested (v1)`);
    const pc = await world(); await pc.publish({ type: 'pct', params: { pct: 20 } });
    assert.strictEqual(await next(pc, [line(K1)]), null, `${L}: a pct offer has no minimum ⇒ never next`);
    const off = await world({ offers_enabled: false }); await off.publish({ type: 'lps', params: { off_cents: 5000, min_cents: 50000 } }).catch(() => {});
    assert.strictEqual(await next(off, [line(K2, 2)]), null, `${L}: offers off ⇒ none`);
  });

  FINISHED = true;
  if (fails.length) { console.log(`FAIL(${fails.length}): ${fails.join(' | ')}`); process.exit(1); }
  console.log(`offer-price: OK (${n})`);
})().catch((e) => { console.error(e); process.exit(1); });
