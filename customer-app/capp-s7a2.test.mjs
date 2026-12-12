// Customer app S7a-2 (PLAN-capp-S7a r1-r3.4; MOCKUP-capp-S7a-states frames 1–9 APPROVED 2026-10-27): the directory contract fake
// (pinned to the REAL 5f handler's output), the client directory store, Inicio / Buscar from the real served envelopes, and the
// shell driven through the REAL shell.html + modules in jsdom.
// Run: node --test customer-app/capp-s7a2.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import { createClock } from './test-clock.mjs';
import { placeRealWith } from './test/place-real.mjs';
import { refLoader } from './test/ref-require.mjs';
import { fakeRtdb } from './test/fake-rtdb.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { payView, line as payLine } from './test/fake-sdk-pay.mjs';
import { realSdkServer } from './test/real-sdk-server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = join(HERE, '..');
const require = createRequire(import.meta.url);
const { JSDOM } = createRequire(join(ROOT, 'xpizza-functions/x.js'))('jsdom');
// a custom token from its REAL writer: firebase-admin's createCustomToken (as signup-platform.js mints it), signed locally with a
// throwaway key — the JWT the SDK and the shell's pending marker read (a `ct:` string carries no uid claim, so it hid the C4/C5 paths)
const adminCt = (() => { let A = null; return async (uid) => { const R = createRequire(join(ROOT, 'xpizza-functions/x.js'));
  if (!A) { const { privateKey } = require('node:crypto').generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    A = R('firebase-admin/auth').getAuth(R('firebase-admin/app').initializeApp({ credential: R('firebase-admin/app').cert({ projectId: 'demo-ct', clientEmail: 'ct@demo-ct.iam.gserviceaccount.com', privateKey }) }, 'capp-ct')); }
  return A.createCustomToken(uid, { customer: true }); }; })();
const CappDirectory = require('./capp-directory.js'), CappEligibility = require('./capp-eligibility.js');
const CappHome = require('./capp-home.js'), CappShell = require('./capp-shell.js'), CappMenu = require('./capp-menu.js'), CappUI = require('./capp-ui.js');
const { provisionBrand } = await import(join(ROOT, 'xpizza-functions/contract/capp/capture.mjs'));
const quiet = async (fn) => { const w = console.warn, l = console.log; console.warn = console.log = () => {}; try { return await fn(); } finally { console.warn = w; console.log = l; } };
const PROV = { x_pizza: await quiet(() => provisionBrand('x_pizza')), la_musa: await quiet(() => provisionBrand('la_musa')) };
// the fixture file: read RAW only by the contract cell and the COUNTERFACTUAL guard (each re-reads it in its own cell). Every other cell sees
// FX / SC, whose scenarios are the guarded view below — the raw scenario objects live only inside the closure (Codex #127 P2)
const FX_FILE = join(HERE, 'fixtures/s7a2/directory.json');
const rawFixture = () => JSON.parse(readFileSync(FX_FILE, 'utf8'));
// ⚠ COUNTERFACTUAL (advisor 11-17, fork A + ruling (a); gen-directory.mjs): free delivery is OFF by platform policy (delivery/pricing-admin-core.js:4-5,
// addendum A), so no real writer produces a claim. Two declared scenarios carry ONE hand-set field (promo.free_delivery) — the claim UI's input
// and RULE 10's unmarked twin. They may be read ONLY inside a cell declared with cfTest(title, its scenarios, fn); any other read throws in that
// cell, and the COUNTERFACTUAL guard (end of file) proves every declared cell read its scenario and complete_writer_raw has ONE reader (RULE 10).
const CF = Object.freeze({ promo_free_counterfactual: 'the free-delivery claim UI', complete_writer_raw: 'RULE 10: an unmarked promo claims nothing' });
const CF_CELLS = [], CF_READS = [];
let cfScope = null;
const guarded = (all) => new Proxy(all, { get(o, k) {
  if (typeof k === 'string' && Object.hasOwn(CF, k)) {
    if (!cfScope || !cfScope.keys.includes(k)) throw new Error(`🔴 COUNTERFACTUAL: «${k}» read outside its declared claim cell${cfScope ? ` (${cfScope.name.slice(0, 60)} declares ${cfScope.keys.join(', ')})` : ''}`);
    CF_READS.push([cfScope.name, k]);
  }
  return o[k]; } });
const FX = (() => { const raw = rawFixture(); return Object.freeze({ ...raw, scenarios: guarded(raw.scenarios) }); })();
const SC = FX.scenarios;
const cfTest = (name, keys, fn) => { CF_CELLS.push({ name, keys }); return test(name, async (t) => { cfScope = { name, keys }; try { return await fn(t); } finally { cfScope = null; } }); };
// the default directory: the declared cell's (counterfactual) scenario inside a claim cell, else «complete» (the real chain's)
const defDir = () => [cfScope ? cfScope.keys[0] : 'complete'];
const RUNTIME = { endpoints: { quoteOrder: '/x/q', createOrder: '/x/c', chargeOnlineOrder: '/x/p', paymentStatus: '/x/s' }, intakeKey: 'k_test' };
const T0 = new Date(2026, 9, 20, 19, 5).getTime();   // Tuesday 7:05 p.m. — both stores open (the seeded hours)
const J = (x) => JSON.parse(JSON.stringify(x));

// ── the contract fake ──
// the 5f allowlist, in output order (directory.js ENTRY_FIELDS / BODY_FIELDS at the pinned commit)
const ENTRY_FIELDS = ['restaurant_id', 'name', 'kicker', 'unit', 'cuisines', 'logo_url', 'logo_wide', 'hero_url', 'asset_base', 'branch', 'pickup_addr', 'coverage_km', 'hub_lat', 'hub_lng',
  'eta_delivery_min', 'eta_pickup_min', 'payments', 'pickup', 'schedule', 'schedule_state', 'fee', 'promo', 'order_id_prefix', 'house', 'meals', 'ratings', 'degraded'];
const BODY_FIELDS = ['representation_version', 'complete', 'platform', 'restaurants', 'unavailable'];
test('contract fake: produced by the pinned 5f commit; every 200 body is exactly the 5f schema; the declared statuses / validators', () => {
  assert.equal(FX.source.commit, '31f05c8a40c35fe0c442be8839593954c3afc8b1');
  assert.equal(FX.source.blobs['directory/directory.js'], 'b4be099618835c502838a2600c0807be9c956e08', 'the handler blob the fixture came from');
  // Codex s7a2 r1 #10: the CONTENTS are pinned — the generator's digest of every scenario, recomputed here and pinned literally (a hand
  // edit, e.g. a fee, fails; a regeneration from the real handler that changes anything must update this line on purpose)
  const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
  const RAW = rawFixture();   // the contract reads EVERY scenario (counterfactuals included): its own raw read, never FX
  const digest = createHash('sha256').update(canon(RAW.scenarios)).digest('hex');
  assert.equal(digest, FX.scenarios_sha256, '🔴 the fixture contents match the digest its generator wrote');
  // regenerated 2026-11-13 (rule 10): + the labelled «5f marker overlay» (promo.basis) and complete_writer_raw — see gen-directory.mjs
  // merged 2026-11-15 (feat/capp-offers-r20): the union generator — both lines' scenarios (complete_writer_raw + five_stores, fake_extra_stores)
  // re-pinned 2026-11-17 (asm11 step 4): the writer at 968dd888d emits the pricing marker itself — the overlay is dropped; directory-2
  // (ratings: null); complete_writer_raw is now the writer's own output for a promo without the marker
  // re-pinned 2026-11-17 (s7a2 alignment, advisor 11-17): no fake — the pricing node by the REAL writer (pricing-admin-core) read through the
  // REAL makePricingView at main 31f05c8a4; the two declared COUNTERFACTUAL scenarios (promo_free_counterfactual + its RULE 10 twin)
  assert.equal(digest, '44ea87daabfee6e5f7f6f2f5d7fec8ff378048ba090a0c63a5fa1196a8c52eeb', '🔴 the fixture contents are the pinned generation');
  for (const [k, s] of Object.entries(RAW.scenarios)) {
    if (s.status !== 200) continue;
    assert.deepEqual(Object.keys(s.body), BODY_FIELDS, `${k}: body schema`);
    for (const r of s.body.restaurants) assert.deepEqual(Object.keys(r), ENTRY_FIELDS, `${k}: entry schema`);
  }
  assert.equal(SC.complete.headers['Cache-Control'], 'public, max-age=30'); assert.match(SC.complete.headers.ETag, /^"[0-9a-f]{64}"$/);
  assert.equal(SC.not_modified.status, 304); assert.equal(SC.not_modified.body, null);
  for (const k of ['partial_presentation', 'partial_unavailable']) { assert.equal(SC[k].body.complete, false); assert.equal(SC[k].headers.ETag, undefined, `${k}: a partial never carries a validator`); }
  assert.deepEqual(SC.partial_unavailable.body.unavailable, ['la_musa']);
  assert.equal(SC.unavailable_503.status, 503); assert.deepEqual(SC.unavailable_503.body, { ok: false, error: 'directory_unavailable', retryable: true });
  assert.deepEqual(SC.zero.body.restaurants, []); assert.equal(SC.zero.body.complete, true);
  assert.deepEqual(SC.tombstone.body.restaurants.map((r) => r.restaurant_id), ['x_pizza']);
  // the house ids are x_pizza's CANONICAL dish ids from the real publish (the S0 rig)
  const ids = new Set(PROV.x_pizza.envelope.menu.dishes.map((d) => d.dish_id));
  assert.ok(SC.complete.body.restaurants[0].house.length === 4 && SC.complete.body.restaurants[0].house.every((h) => ids.has(h)));
});

// ── the client directory store ──
function memStorage(init = {}) { const m = new Map(Object.entries(init)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, _m: m }; }
// r3 (owner 11-19): a device ON THE NEW BUILD carries the stamp of whose its unkeyed records are — 'guest', or 'u:{uid}' (a member's).
// Explicit per cell (never a harness default): an unstamped device with records is an UPGRADE, and its records are wiped at settle
// C2 (PLAN-capp-multitab-gate-r7): the shell's façade stores each UNKEYED member record WITH its writer — { o: <stamp>, v: <value> } — and
// reads it back only under that stamp. Seeds carry the stamp of the identity they belong to; recOf() reads a stored record's value back
// (whoever wrote it) for the cells that inspect the device. MEMBER_RE is the shell's own MEMBER_REC (pinned equal by C2-RE below)
const MEMBER_RE = /^capp:(?:active_order|pin:[A-Za-z0-9_-]{1,64}|guest_orders|rate_nudge|rate_done|return|guest_loc|recent|store_handoff|[^:]+:(?:pending_place|pending_pay|placed|cart|sent_order))$/;
const tagRec = (owner, v) => JSON.stringify({ o: owner, v: String(v) });
const tagAll = (init, owner) => Object.fromEntries(Object.entries(init).map(([k, v]) => [k, MEMBER_RE.test(k) ? tagRec(owner, v) : v]));
const recOf = (raw) => { if (raw == null) return null; try { const r = JSON.parse(raw); return r && typeof r === 'object' && 'o' in r && typeof r.v === 'string' ? r.v : null; } catch (_) { return null; } };
const tagView = (st, owner) => ({ ...st, setItem: (k, v) => st.setItem(k, MEMBER_RE.test(k) ? tagRec(owner, v) : v) });   // a seed writing as `owner` would
const owned = (init = {}, owner = 'guest') => memStorage({ 'capp:member_owner': owner, ...tagAll(init, owner) });
const resp = (k) => ({ status: SC[k].status, body: SC[k].body, etag: SC[k].headers.ETag });
function rigDir({ storage = memStorage(), script = [], now = { t: T0 } } = {}) {
  const calls = [];
  const elig = CappEligibility.createEligibility({ now: () => now.t });
  const dir = CappDirectory.createDirectory({ storage, now: () => now.t, eligibility: elig, fetchDirectory: async (etag) => { calls.push(etag); const n = script.shift(); return typeof n === 'string' ? resp(n) : n || { status: 0 }; } });
  return { dir, elig, calls, storage, now };
}
const stored = (body, at, etag = SC.complete.headers.ETag) => ({ 'capp:directory': JSON.stringify({ v: 1, body, etag, fetched_at: at }) });

test('directory: cold ⇒ loading; a complete 200 lists, verifies (enterable), and is stored with its validator', async () => {
  const R = rigDir({ script: ['complete'] });
  assert.equal(R.dir.boot().phase, 'cold');
  const v = await R.dir.revalidate();
  assert.equal(v.phase, 'ready'); assert.deepEqual(v.rows.map((r) => r.rid), ['x_pizza', 'la_musa']);
  assert.equal(R.dir.state('x_pizza'), 'enterable'); assert.equal(R.calls[0], null);
  assert.equal(JSON.parse(R.storage.getItem('capp:directory')).etag, SC.complete.headers.ETag);
});
test('directory: a stored body < 24 h paints at boot as PRESENTATION (listed, never enterable); ≥ 24 h, future > 5 min, or a partial ⇒ discarded', () => {
  const ok = rigDir({ storage: memStorage(stored(SC.complete.body, T0 - 60 * 60 * 1000)) });
  const v = ok.dir.boot();
  assert.equal(v.phase, 'ready'); assert.equal(v.presentation, true); assert.equal(v.rows.length, 2);
  assert.equal(ok.dir.state('x_pizza'), 'held', 'presentation is not eligibility');
  for (const at of [T0 - 24 * 60 * 60 * 1000, T0 + 5 * 60 * 1000 + 1]) assert.equal(rigDir({ storage: memStorage(stored(SC.complete.body, at)) }).dir.boot().phase, 'cold');
  assert.equal(rigDir({ storage: memStorage(stored(SC.partial_presentation.body, T0)) }).dir.boot().phase, 'cold', 'only a COMPLETE body is ever trusted from storage');
});
test('directory: revalidation sends the stored etag; a matching 304 verifies; a 304 naming another etag ⇒ re-fetched WITHOUT a validator', async () => {
  const R = rigDir({ storage: memStorage(stored(SC.complete.body, T0 - 1000)), script: ['not_modified'] });
  R.dir.boot(); await R.dir.revalidate();
  assert.equal(R.calls[0], SC.complete.headers.ETag); assert.equal(R.dir.state('la_musa'), 'enterable');
  const R2 = rigDir({ storage: memStorage(stored(SC.complete.body, T0 - 1000)), script: [{ status: 304, etag: '"other"' }, 'complete'] });
  R2.dir.boot(); await R2.dir.revalidate();
  assert.deepEqual(R2.calls, [SC.complete.headers.ETag, null], '🔴 a 304 naming another etag is re-fetched without a validator');
});
test('directory: a complete body omitting a shown store TOMBSTONES it in place (disabled, same slot) until the next visit; it is never enterable', async () => {
  const R = rigDir({ script: ['complete', 'tombstone'] });
  R.dir.boot(); await R.dir.revalidate(); await R.dir.revalidate();
  assert.deepEqual(R.dir.view().rows.map((r) => [r.rid, r.gone]), [['x_pizza', false], ['la_musa', true]]);
  assert.equal(R.dir.state('la_musa'), 'gone');
  assert.deepEqual(JSON.parse(R.storage.getItem('capp:directory')).body.restaurants.map((r) => r.restaurant_id), ['x_pizza'], 'removed from the stored body');
  R.dir.visit();
  assert.deepEqual(R.dir.view().rows.map((r) => r.rid), ['x_pizza']);
});
test('directory: a PARTIAL verifies what it lists; an omitted store is held (never tombstoned); the stored body is not overwritten; the partial note', async () => {
  const R = rigDir({ script: ['complete', 'partial_unavailable'] });
  R.dir.boot(); await R.dir.revalidate();
  const before = R.storage.getItem('capp:directory');
  const v = await R.dir.revalidate();
  assert.equal(v.partial, true); assert.deepEqual(v.rows.map((r) => [r.rid, r.gone]), [['x_pizza', false], ['la_musa', false]]);
  assert.equal(R.dir.state('x_pizza'), 'enterable'); assert.equal(R.dir.state('la_musa'), 'held', '🔴 a partial never tombstones the store it omits');
  assert.equal(R.storage.getItem('capp:directory'), before);
});
test('directory: 503 / offline change nothing; with nothing to show ⇒ the error phase (frame 7); a later success clears it', async () => {
  const R = rigDir({ script: ['unavailable_503', { status: 0 }, 'complete'] });
  R.dir.boot(); assert.equal((await R.dir.revalidate()).phase, 'error'); assert.equal((await R.dir.revalidate()).phase, 'error');
  assert.equal((await R.dir.revalidate()).phase, 'ready');
  const P = rigDir({ storage: memStorage(stored(SC.complete.body, T0 - 1000)), script: ['unavailable_503'] });
  P.dir.boot(); const v = await P.dir.revalidate();
  assert.equal(v.phase, 'ready'); assert.equal(v.failed, true); assert.equal(P.dir.state('x_pizza'), 'held', 'a presentation row stays held');
});
test('directory: eligibility expires on its own clock (60 s) — a verified row reverts to held without any new response', async () => {
  const R = rigDir({ script: ['complete'] });
  R.dir.boot(); await R.dir.revalidate();
  R.now.t += 59 * 1000; assert.equal(R.dir.state('x_pizza'), 'enterable');
  R.now.t += 1000; assert.equal(R.dir.state('x_pizza'), 'held');
});

// ── Inicio / Buscar (pure renderers over the real envelopes) ──
function rowsOf(body, menus = { x_pizza: 'fresh', la_musa: 'fresh' }) {
  return body.restaurants.map((entry) => {
    const rid = entry.restaurant_id, cfg = CappShell.configFor(entry, RUNTIME), st = menus[rid] || null;
    const view = st && st !== 'failed' ? { sections: CappUI.viewSections(CappMenu.adaptMenu(PROV[rid].envelope), cfg) } : null;
    return { rid, entry, cfg, view, menuState: st, gone: false, held: false };
  });
}
const VM = (over = {}) => ({ phase: 'ready', partial: false, rows: rowsOf(SC[defDir()[0]].body), platform: SC[defDir()[0]].body.platform, now: new Date(T0), auth: 'guest', cuisine: '', filters: new Set(),
  schedulingLive: false, outOfZone: false, tab: 'home', cartN: 0, q: '', recent: [], ...over, promoAuth: over.promoAuth || over.auth || 'guest' });   // the shell's admitted tri-state (= auth in these pure cells)
const dom = (html) => new JSDOM(`<div id="x">${html}</div>`).window.document;
// the visible text: every text node, trimmed, joined by one space (spans are spaced by CSS, not by literal spaces)
const txt = (el) => { if (!el) return null; const tw = el.ownerDocument.createTreeWalker(el, 4); const out = []; for (let n = tw.nextNode(); n; n = tw.nextNode()) { const t = n.nodeValue.replace(/\s+/g, ' ').trim(); if (t) out.push(t); } return out.join(' '); };

test('Inicio S5-absent: no statistics rows; «Destacados» = «Abiertos ahora y para pedir hoy», open first then directory order', () => {
  const d = dom(CappHome.homeHtml(VM()));
  const secs = [...d.querySelectorAll('.hsec')].map((s) => s.getAttribute('aria-label'));
  // F1 (11-08): la_musa's served photos now reach the app ⇒ its photographed meal dishes form «Para compartir» (rows need a photo)
  assert.deepEqual(secs, ['Destacados', 'La casa recomienda', 'Para compartir', 'Todos los restaurantes']);
  assert.ok(!/más pedido|volvieron a pedir|vuelven a pedir|%/.test(d.querySelector('#x').textContent), 'nothing from statistics');
  assert.equal(txt(d.querySelector('.hsec[aria-label="Destacados"] p')), 'Abiertos ahora y para pedir hoy');
  // 6:00 p.m.: x_pizza open (12–7:45), la_musa open (5–8:45); 8:00 p.m.: only la_musa ⇒ it leads
  const late = dom(CappHome.homeHtml(VM({ now: new Date(2026, 9, 20, 20, 0) })));
  assert.deepEqual([...late.querySelectorAll('.hsec[aria-label="Destacados"] .scard .rt')].map((b) => b.dataset.rid), ['la_musa', 'x_pizza'], '🔴 Destacados: open first, then directory order');
});
test('Inicio house: ids ⇒ those canonical dishes (a dish the loaded menu lacks is dropped); absent ⇒ catalog-tag fallback; [] ⇒ hidden', () => {
  const xp = SC.complete.body.restaurants[0];
  const withHouse = (house) => { const rows = rowsOf(SC.complete.body); rows[0] = { ...rows[0], entry: { ...xp, house } }; return rows; };
  // THIS store's cards only (F1, 11-08: la_musa's served photos now put its own tag-fallback dishes in the same row)
  const names = (rows) => [...dom(CappHome.homeHtml(VM({ rows }))).querySelectorAll(`.hsec[aria-label="La casa recomienda"] .dcard[data-rid="${xp.restaurant_id}"] .nm`)].map((n) => n.textContent);
  assert.deepEqual(names(withHouse(xp.house)), ['Sweet Corn & Calabrian Chili', 'Pancetta Vodka Sauce', 'Pistaccio Mortadella', 'Prosciutto']);
  assert.deepEqual(names(withHouse(['ZZZZZZZZZZ', ...xp.house.slice(0, 2)])), ['Pistaccio Mortadella', 'Prosciutto'], 'an unknown id is dropped; the rest in menu order');
  assert.deepEqual(names(withHouse([])), [], 'house: [] hides the row');
  // absent ⇒ the tag fallback: photographed dishes tagged signature / chefs_pick / must_try (x_pizza's catalog carries none ⇒ tagged here)
  const tagged = rowsOf(SC.complete.body);
  const photographed = tagged[0].view.sections.flatMap((s) => s.items).filter((it) => it.img).slice(0, 2).map((it) => it.id);
  tagged[0] = { ...tagged[0], entry: { ...xp, house: null }, view: { sections: tagged[0].view.sections.map((s) => ({ ...s, items: s.items.map((it) => (photographed.includes(it.id) ? { ...it, tags: ['chefs_pick'] } : it)) })) } };
  assert.equal(photographed.length, 2, 'premise');
  assert.deepEqual(names(tagged), tagged[0].view.sections.flatMap((s) => s.items).filter((it) => photographed.includes(it.id)).map((it) => it.n), '🔴 house absent ⇒ the catalog-tag fallback');
  assert.deepEqual(names(rowsOf({ ...SC.complete.body, restaurants: [{ ...xp, house: null }] })), [], 'absent + no tags ⇒ no row (never invented)');
});
cfTest('Inicio fees: «Envío desde L 45» only for a PRICED fee; no fee text otherwise — never «Envío gratis» / L 0; the promo is the MEMBER price', ['promo_free_counterfactual'], () => {
  const none = dom(CappHome.homeHtml(VM({ rows: rowsOf(SC.fee_none.body) })));
  const lm = none.querySelector('.rlist .rcard[data-rid="la_musa"]');
  assert.ok(!/Envío/.test(txt(lm)), `🔴 an unpriced fee draws no fee text: ${txt(lm)}`); assert.ok(!/L 0\b/.test(txt(lm)));
  const guest = dom(CappHome.homeHtml(VM()));
  assert.match(txt(guest.querySelector('.rlist .rcard[data-rid="x_pizza"] .meta')), /Envío desde L 45$/);
  assert.equal(txt(guest.querySelector('.scard .tag-deal')), 'Envío gratis con tu cuenta');
  const member = dom(CappHome.homeHtml(VM({ auth: 'member' })));
  assert.match(txt(member.querySelector('.rlist .rcard[data-rid="x_pizza"] .meta')), /Envío gratis$/);
  assert.equal(member.querySelector('.tag-deal'), null);
  // unresolved: neither variant; the guest pill's slot is reserved (no line appears under a finger when auth lands)
  const unres = dom(CappHome.homeHtml(VM({ auth: 'unresolved' })));
  assert.equal(unres.querySelector('.tag-deal'), null);
  assert.match(txt(unres.querySelector('.rlist .rcard[data-rid="x_pizza"] .meta')), /Envío desde L 45$/);
  assert.equal(unres.querySelector('.rlist .rcard[data-rid="x_pizza"] .pill.deal').getAttribute('style'), 'visibility:hidden');
});
test('Inicio states: 1 loading line · 7 error · 2 zero · 3 B all closed (2nd sentence only while scheduling is live) · 9 partial · 4 out of zone', () => {
  assert.equal(txt(dom(CappHome.homeHtml(VM({ rows: [], phase: 'cold' }))).querySelector('.home-body')), 'Cargando restaurantes…');
  const err = dom(CappHome.homeHtml(VM({ rows: [], phase: 'error' })));
  assert.equal(txt(err.querySelector('.home-body')), 'No pudimos cargar los restaurantes Revisá tu conexión e intentá de nuevo. Reintentar');
  assert.equal(err.querySelector('.btn2').dataset.act, 'dir-retry');
  assert.equal(txt(dom(CappHome.homeHtml(VM({ rows: [] }))).querySelector('.home-body')), 'Todavía no hay restaurantes aquí Pronto vas a poder pedir en San Pedro Sula.');
  const night = new Date(2026, 9, 20, 22, 30);
  assert.equal(txt(dom(CappHome.homeHtml(VM({ now: night }))).querySelector('.hnote')), 'Ahora no hay restaurantes abiertos.', '🔴 3 B: the 2nd sentence only while scheduling is live');
  assert.equal(txt(dom(CappHome.homeHtml(VM({ now: night, schedulingLive: true }))).querySelector('.hnote')), 'Ahora no hay restaurantes abiertos. Podés programar tu pedido.');
  assert.equal(dom(CappHome.homeHtml(VM())).querySelector('.hnote'), null, 'open stores ⇒ no note');
  const part = dom(CappHome.homeHtml(VM({ partial: true })));
  assert.equal(txt(part.querySelector('.hnote')), 'Algunos restaurantes no cargaron. Reintentar');
  assert.equal(part.querySelector('.hnote .lnk').dataset.act, 'dir-retry');
  const oz = dom(CappHome.homeHtml(VM({ outOfZone: true })));
  assert.equal(txt(oz.querySelector('.home-body')), 'Ningún restaurante entrega en esta dirección Probá otra dirección o recogé en tienda. Cambiar dirección');
});
test('coverage: frame 4 only when EVERY store answers «outside»; an unknown coverage is never counted as outside', () => {
  const rows = rowsOf(SC.complete.body);
  const far = { lat: 15.9, lng: -87.5 }, near = { lat: 15.5075, lng: -88.0398 };
  assert.equal(CappHome.allOutOfZone(rows, far), true); assert.equal(CappHome.allOutOfZone(rows, near), false);
  const unknown = rows.map((r, i) => (i ? { ...r, entry: { ...r.entry, coverage_km: null } } : r));
  assert.equal(CappHome.allOutOfZone(unknown, far), false); assert.equal(CappHome.allOutOfZone(rows, null), false);
  // the limit itself: exactly coverage_km is inside
  const e = rows[0].entry, km = CappHome.kmBetween({ lat: e.hub_lat, lng: e.hub_lng }, far);
  assert.equal(CappHome.covers({ ...e, coverage_km: km }, far), true); assert.equal(CappHome.covers({ ...e, coverage_km: km - 1e-9 }, far), false);
});
test('Buscar: dish hits are the DISPLAYED items (a launcher «desde L min», never a raw variant child), directory → section → item order, capped at 12', () => {
  const m = CappHome.searchModel(rowsOf(SC.complete.body), 'a');
  assert.equal(m.dishes.length, 12, 'capped at 12');
  const ordered = rowsOf(SC.complete.body).flatMap((r) => r.view.sections.flatMap((s) => s.items.filter((it) => CappHome.norm(it.n + ' ' + it.d).includes('a')).map((it) => `${r.rid}/${it.id}`))).slice(0, 12);
  assert.deepEqual(m.dishes.map((h) => `${h.r.id}/${h.it.id}`), ordered);
  const menu = CappMenu.adaptMenu(PROV.la_musa.envelope);
  const launcher = menu.dish(Object.keys(menu.groups)[0]); assert.ok(launcher && launcher.launcher, 'premise: la_musa has a launcher');
  const child = menu.dish(menu.groups[launcher.key].choices[0]);
  const hits = CappHome.searchModel(rowsOf(SC.complete.body), launcher.name).dishes;
  assert.ok(hits.some((h) => h.it.id === launcher.key), 'the launcher is found');
  assert.ok(!hits.some((h) => h.it.id === child.key), 'its variant child is not a hit of its own');
  const d = dom(CappHome.searchHtml(VM({ tab: 'search', q: launcher.name })));
  const row = d.querySelector(`.srow[data-id="${launcher.key}"] .pr`);
  assert.equal(txt(row), `desde L ${Math.min(...menu.groups[launcher.key].choices.map((k) => menu.dish(k).price))}`);
});
test('Buscar: «No encontramos» ONLY when every menu answered; a partial shows its note (frame 8); pending menus show «Buscando platos…» (frame 6)', () => {
  const nothing = 'zzzqqq';
  assert.match(txt(dom(CappHome.searchHtml(VM({ tab: 'search', q: nothing }))).querySelector('#results')), /^No encontramos «zzzqqq»/);
  for (const st of ['stale', 'presentation', 'failed']) {
    const r = txt(dom(CappHome.searchHtml(VM({ tab: 'search', q: nothing, rows: rowsOf(SC.complete.body, { x_pizza: 'fresh', la_musa: st }) }))).querySelector('#results'));
    assert.ok(!/No encontramos/.test(r), `${st}: never «No encontramos» over a partial`); assert.match(r, /^Algunos menús no cargaron; puede haber más platos\./);
  }
  const found = dom(CappHome.searchHtml(VM({ tab: 'search', q: 'camar', rows: rowsOf(SC.complete.body, { x_pizza: 'failed', la_musa: 'fresh' }) })));
  assert.equal(txt(found.querySelector('.results > .note')), 'Algunos menús no cargaron; puede haber más platos.');
  assert.ok(found.querySelectorAll('.srow[data-act="open-dish"]').length > 0);
  const loading = dom(CappHome.searchHtml(VM({ tab: 'search', q: 'pizza', rows: rowsOf(SC.complete.body, {}) })));
  assert.deepEqual([...loading.querySelectorAll('h3')].map((h) => h.textContent), ['Restaurantes', 'Platos']);
  assert.equal(txt(loading.querySelector('.note.sload')), 'Buscando platos…');
});

// ── the shell, through the REAL shell.html ──
function deferred() { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; }
// PLAN-capp-virtual-clock r0 (step 9): EVERY cell's shell runs on the VIRTUAL clock VC — flush(ms) = drain, advance ms virtual, drain;
// until() spends a virtual budget — except the REAL_BY_DESIGN cells below. A cell with no clock (it booted no shell, or it is real by
// design) flushes on a fresh EMPTY clock: drain only (microtasks, setImmediate turns, the environment's real 0 ms tasks) — never a
// fixed sleep. The migration list (chunks 1–6) is gone: VC-M proves the default instead
let VC = null, CLOCK_DEFAULT = false, CUR = null;
const VC_BOOTED = new Set(), BOOTED_REAL = new Set(), RAN = new Set(), SHELLS = [];   // SHELLS: every shell window a cell booted (the leak guard)   // the cells that booted the shell on the virtual / the REAL clock, that ran (VC-M's evidence)
// the cells that stay on the REAL clock by design (advisor 11-13): they prove the harness's paint frames themselves — 266 that a
// frame the shell requests lands before a 0 ms timer, 269 the app under jsdom's own timer-driven frames. VC-M names them.
const REAL_BY_DESIGN = new Set([
  'harness (2e: test 35 flaky under load): a paint frame the shell requests runs BEFORE any timer — the home list is drawn by the time a fixed flush ends, at any load',
  'harness · REAL frames (advisor 11-08): with jsdom\'s own timer-driven requestAnimationFrame, the home list paints and a tap opens the store — awaited on the paint itself (a MutationObserver), never a sleep',
]);
beforeEach((t) => { CUR = t.name; RAN.add(t.name); CLOCK_DEFAULT = !REAL_BY_DESIGN.has(t.name); });
// a shell window the cell left open is CLOSED when the cell ends (the leak hunt: its late responses would render into later cells)
afterEach(() => { for (const x of SHELLS) if (!x.closed && x.cell === CUR) { try { x.w.close(); } catch (_) {} } VC = null; CLOCK_DEFAULT = false; });
const flush = (ms = 30) => (VC || createClock(T0)).flush(ms);
// stampedDir: a copy of customer-app/ stamped by the REAL platform/stamp-version.js — the page's own sherpa-client.js runs on its
// stamped identity and capp-api.js runs in the page realm (its SherpaClient.fetch arm), the network = pageFetch (window.fetch)
function bootShell({ realFrames = false, dirScript = defDir(), envelope = 'ok', storage, auth = 'guest', now, geolocation = null, search = '', fetchLog = [], apiFetch = null, runtime = RUNTIME, stampedDir = null, pageFetch = null, mountExtra = {}, media = null, url = null, readPublic = null, preMount = null, clock: vclock = CLOCK_DEFAULT } = {}) {
  const css = readFileSync(join(HERE, 'capp.css'), 'utf8');
  const html = readFileSync(join(stampedDir || HERE, 'shell.html'), 'utf8').replace(/<script src="[^"]+"><\/script>/g, '').replace(/<link [^>]+>/g, '').replace('</head>', () => `<style>${css}</style></head>`);
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: url || 'https://app.test/' });
  const w = dom.window; { const rec = { w, cell: CUR, closed: false }; SHELLS.push(rec); const cl = w.close.bind(w); w.close = () => { rec.closed = true; rec.w = null; return cl(); }; }   // a CLOSED window is released (the guard keeps only its cell + flag): the file's heap stays flat
  if (media) w.matchMedia = media.matchMedia;   // D-2: the viewport the shell reads at mount (a controllable matchMedia)
  // the paint frame is a MICROTASK (2e: test 35 flaky under load — a fixed flush raced jsdom's timer-driven frame): a render the shell
  // schedules lands in the same microtask drain as the data it paints, before any timer, whatever the load (no sleep, no timeout)
  // realFrames: jsdom's own TIMER-driven frame (advisor: at least one cell keeps it, so ordering bugs that need real frame timing can't hide)
  if (!realFrames) { let frameId = 0; w.requestAnimationFrame = (f) => { const id = ++frameId; queueMicrotask(() => f(w.performance.now())); return id; }; w.cancelAnimationFrame = () => {}; }
  if (preMount) preMount(w);   // a host object present BEFORE the shell mounts (the installed app's Capacitor bridge)
  if (stampedDir) { w.fetch = pageFetch; w.eval(readFileSync(join(stampedDir, 'sherpa-client.js'), 'utf8')); }   // the page's FIRST script
  for (const f of ['capp-version.js', 'capp-menu.js', 'capp-cart.js', 'capp-serialize.js', 'capp-confirm-quote.js', 'capp-checkout.js', 'capp-api.js', 'capp-theme.js', 'capp-ui.js', 'capp-eligibility.js', 'capp-auth-state.js',
    'capp-menu-cache.js', 'capp-directory.js', 'capp-splash.js', 'capp-shell.js', 'capp-shell-nav.js', 'capp-text.js', 'capp-home.js', 'capp-device-account.js', 'capp-auth-firebase.js', 'capp-signup-api.js', 'capp-signup.js', 'capp-schedule.js', 'phone-countries.js', 'capp-phone.js', 'capp-routes.js', 'capp-view.js', 'form-order-number.js', 'status-view.js', 'form-live-status.js', 'capp-order.js', 'capp-rate.js', 'capp-pay-adjust.js', 'capp-pay-card.js', 'capp-pay-checkout.js', 'capp-push.js', 'capp-shell-ui.js']) w.eval(readFileSync(join(HERE, f), 'utf8'));
  const dirCalls = [], envCalls = [], pend = {}, events = [], replaced = [];   // replaced: r3's restart (location.replace), recorded
  const fetchDirectory = async (etag) => { dirCalls.push(etag); const n = dirScript.length > 1 ? dirScript.shift() : dirScript[0]; if (n === 'hang') return new Promise(() => {}); if (n && n.p) return n.p; return typeof n === 'string' ? resp(n) : n; };
  const fetchEnvelope = (rid, etag) => {
    envCalls.push(rid);
    const mode = typeof envelope === 'function' ? envelope(rid) : envelope;
    if (mode === 'hold') { const d = deferred(); (pend[rid] = pend[rid] || []).push(d); return d.p; }
    if (mode === 'fail') return Promise.resolve({ status: 500 });
    return Promise.resolve({ status: 200, body: J(PROV[rid].envelope), etag: PROV[rid].etag });
  };
  // clock: true ⇒ the shell's timers AND its app time are the virtual clock (a cell moving S.clock.t forward is a wall-clock jump)
  // the cell's OWN clock instance is captured (vc): work a cell leaves running past its end reads that clock, never the next cell's
  // a LATER boot in the same cell (a relaunch) continues from the previous boot's virtual time — time never runs backwards
  const vc = vclock ? createClock(now ? now.t : (VC ? VC.now() : T0)) : null;
  if (vc) { VC = vc; VC_BOOTED.add(CUR); } else BOOTED_REAL.add(CUR);
  // a cell that brings its OWN app-time object (now: { t }) owns app time — it stays manual, as on the real harness (the virtual
  // clock drives the timers and flush only); otherwise the app's time IS the virtual clock (S.clock.t forward = a jump)
  const clock = vc ? (now || { get t() { return vc.now(); }, set t(v) { vc.jump(v); } }) : (now || { t: T0 });
  const ui = w.CappShellUI.mount(w.document, { CappCheckout: require('./capp-checkout.js'), ...(readPublic ? { readPublic } : {}), fetchDirectory, fetchEnvelope, readAvailability: async () => [], onEvent: (n, d) => events.push([n, J(d)]), runtime, storage: storage || memStorage(), now: () => clock.t,
    auth: { state: () => auth }, geolocation, search, timers: vc || { setTimeout: (f, ms) => { const h = setTimeout(f, ms); if (h && typeof h.unref === 'function') h.unref(); return h; }, clearTimeout: (t) => clearTimeout(t), setInterval: () => 0, clearInterval: () => {} }, uiOpts: { CappCheckout: require('./capp-checkout.js'), CappApi: stampedDir ? w.CappApi : require('./capp-api.js'), apiOpts: { ...(vc ? { timeout: (ms) => new Promise((r) => vc.setTimeout(r, ms)) } : {}), ...(stampedDir ? {} : { fetch: (u, i) => { fetchLog.push(String(u)); return apiFetch ? apiFetch(String(u), i) : new Promise(() => {}); } }), now: () => clock.t, sleep: async () => {} } }, replace: (u) => replaced.push(u), ...mountExtra });
  const q = (s) => w.document.querySelector(s), qa = (s) => [...w.document.querySelectorAll(s)];
  const click = (s) => { const el = typeof s === 'string' ? q(s) : s; assert.ok(el, `premise: ${s} exists`); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); };
  const release = (rid, body) => { const d = (pend[rid] || []).shift(); d.resolve({ status: 200, body: body || J(PROV[rid].envelope), etag: body ? '"changed"' : PROV[rid].etag }); };
  return { w, ui, q, qa, click, dirCalls, envCalls, release, pend, clock, events, replaced };
}

test('shell: Inicio paints the directory-only rows BEFORE any envelope lands; menu rows fill in as each lands (never waits for all)', async () => {
  const S = bootShell({ envelope: 'hold' });
  await flush();
  assert.deepEqual(S.qa('.rlist .rcard').map((b) => b.dataset.rid), ['x_pizza', 'la_musa'], 'the list is painted with every envelope pending');
  assert.equal(S.q('.hsec[aria-label="La casa recomienda"]'), null, 'no menu-derived row yet');
  S.release('x_pizza'); await flush();
  assert.ok(S.q('.hsec[aria-label="La casa recomienda"]'), 'x_pizza\'s house row fills in while la_musa is still pending');
  assert.equal(S.pend.la_musa.length, 1);
});
test('shell: ONE cache — Buscar reuses Inicio\'s in-flight requests (no duplicate), and the search fills in as they land', async () => {
  const S = bootShell({ envelope: 'hold' });
  await flush();
  assert.deepEqual(S.envCalls.sort(), ['la_musa', 'x_pizza']);
  S.click('.tabbar [data-tab="search"]'); await flush();
  const i = S.q('#gq'); i.focus(); i.value = 'camar'; i.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
  assert.equal(S.q('.note.sload').textContent, 'Buscando platos…');
  assert.deepEqual(S.envCalls.sort(), ['la_musa', 'x_pizza'], 'no second request');
  S.release('la_musa'); S.release('x_pizza'); await flush();
  assert.ok(S.qa('.srow[data-act="open-dish"]').length > 0); assert.equal(S.q('.results > .note'), null, 'complete ⇒ no partial note');
  assert.equal(document_focus(S), 'gq', 'typing keeps the caret in the field across re-renders');
});
const document_focus = (S) => S.w.document.activeElement && S.w.document.activeElement.id;
test('shell: a tap on a PRESENTATION row is HELD (pressed) and opens the moment the verification lands; an eligible row opens at once', async () => {
  const gate = deferred();
  const storage = memStorage({ ...stored(SC.complete.body, T0 - 1000), [`capp:menu:x_pizza`]: JSON.stringify({ v: 1, rid: 'x_pizza', etag: PROV.x_pizza.etag, fetched_at: T0 - 1000, body: PROV.x_pizza.envelope }) });
  const S = bootShell({ dirScript: [gate, 'complete'], storage });
  assert.equal(S.qa('.rlist .rcard').length, 2, 'presentation painted synchronously at boot');
  S.click('.rlist .rcard[data-rid="x_pizza"]');
  { const row = S.q('.rlist .rcard[data-rid="x_pizza"]'); assert.ok(!!row && row.classList.contains('held'), 'the drawn pressed state'); } assert.equal(S.ui.store(), null);   // null-safe: an unverified entry removes the row (s7a2-15 dies HERE, by name)
  gate.resolve(resp('complete')); await flush();
  assert.equal(S.ui.store().rid, 'x_pizza', 'opened on the verified response'); assert.ok(S.q('.store-nav, .stick'), 'the store surface');
  S.click('[data-act="back"]'); await flush();
  assert.equal(S.ui.store(), null); assert.ok(S.q('.rlist'));
  S.click('.rlist .rcard[data-rid="la_musa"]'); await flush();
  assert.equal(S.ui.store().rid, 'la_musa', 'verified < 60 s ⇒ in');
});
test('shell: a held tap whose directory read FAILS shows frame 7; «Reintentar» re-reads', async () => {
  const storage = memStorage(stored(SC.complete.body, T0 - 1000));
  const S = bootShell({ dirScript: ['unavailable_503', 'unavailable_503', 'complete'], storage });
  await flush();
  assert.equal(S.qa('.rlist .rcard').length, 2, 'a failed revalidation keeps the presentation list');
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.equal(S.q('.empty b').textContent, 'No pudimos cargar los restaurantes');
  S.click('[data-act="dir-retry"]'); await flush();
  assert.equal(S.qa('.rlist .rcard').length, 2);
});
test('shell: a Buscar dish result opens THAT dish\'s sheet in its store; Back returns to Buscar with the query', async () => {
  const S = bootShell();
  await flush();
  S.click('.tabbar [data-tab="search"]'); await flush();
  const i = S.q('#gq'); i.value = 'camar'; i.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
  const hit = S.q('.srow[data-act="open-dish"]'); const key = hit.dataset.id;
  S.click(hit); await flush();
  assert.equal(S.ui.store().rid, 'la_musa');
  assert.ok(S.q('#detail-modal').classList.contains('open')); assert.equal(S.q('#detail-header-title').textContent, S.ui.store().ui.menu.dish(key).name);
  S.ui.nav.back(); await flush();
  assert.equal(S.ui.store(), null); assert.equal(S.q('#gq').value, 'camar', 'the recorded predecessor keeps its query');
  assert.deepEqual(J(S.ui.state.recent), ['camar'], 'the search is remembered');
});
test('shell: a TOMBSTONED row stays in its slot, disabled; a tap does nothing; it leaves on the next visit to Inicio', async () => {
  const S = bootShell({ dirScript: ['complete', 'tombstone'] });
  await flush();
  await S.ui.dir.revalidate(); await flush();
  const lm = S.q('.rlist .rcard[data-rid="la_musa"]');
  assert.ok(lm.disabled && lm.classList.contains('gone'));
  S.click(lm); await flush(); assert.equal(S.ui.store(), null);
  S.click('.tabbar [data-tab="search"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush();
  assert.deepEqual(S.qa('.rlist .rcard').map((b) => b.dataset.rid), ['x_pizza']);
});

test('shell location: «Entregar en» → «Usar mi ubicación actual» → the soft-ask (first time) → allowed ⇒ the GPS fix is the CONFIRMED guest location, persisted', async () => {
  const storage = memStorage();
  const S = bootShell({ storage, geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  await flush();
  S.click('[data-act="addr"]'); assert.deepEqual(S.qa('#layer .navrow').map((b) => b.textContent.trim()), ['Usar mi ubicación actual', 'Agregar dirección']);
  S.click('[data-act="loc-use"]'); assert.equal(S.q('#layer .softask h2').textContent, 'Encontrá restaurantes cerca de vos');
  S.click('[data-act="loc-allow"]'); await flush();
  assert.deepEqual(J(S.ui.state.loc), { lat: 15.52, lng: -88.04, confirmed: true, source: 'gps', v: 1 });
  assert.deepEqual(JSON.parse(recOf(storage.getItem('capp:guest_loc'))), { lat: 15.52, lng: -88.04, confirmed: true, source: 'gps', v: 1 });
  assert.equal(S.q('#toast').textContent, 'Ubicación activada');
  S.click('[data-act="addr"]'); S.click('[data-act="loc-use"]'); await flush();
  assert.equal(S.q('#layer').innerHTML, '', 'asked once: no second soft-ask');
});
test('shell location: denied ⇒ the drawn «Ubicación desactivada · Activar» row and NO location (no fallback pin); the pin editor\'s «Cancelar» changes nothing', async () => {
  const S = bootShell({ geolocation: { getCurrentPosition: (ok, no) => no(new Error('denied')) } });
  await flush();
  S.click('[data-act="addr"]'); S.click('[data-act="loc-use"]'); S.click('[data-act="loc-allow"]'); await flush();
  assert.equal(S.ui.state.loc, null); assert.equal(S.q('.locrow span').textContent, 'Ubicación desactivada');
  S.click('[data-act="addr"]'); S.click('[data-act="addr-new"]');
  assert.equal(S.q('#layer .pinstep .foot b').textContent, 'Confirmá dónde entregamos');
  S.click('#layer [data-act="lclose"]');
  assert.equal(S.ui.state.loc, null, '🔴 an editor cancel leaves the guest location unchanged');
});
test('shell location: the guest location drives frame 4 (every store outside) and SEEDS the store\'s checkout pin', async () => {
  const far = { lat: 15.9, lng: -87.5, confirmed: true, source: 'pin', v: 3 };
  const S = bootShell({ storage: owned({ 'capp:guest_loc': JSON.stringify(far) }) });
  await flush();
  assert.equal(S.q('.home-body .empty b').textContent, 'Ningún restaurante entrega en esta dirección');
  const near = { lat: 15.531, lng: -88.021, confirmed: true, source: 'pin', v: 1 };
  const N = bootShell({ storage: owned({ 'capp:guest_loc': JSON.stringify(near) }) });
  await flush();
  N.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  const ui = N.ui.store().ui; ui.cart.inc(ui.menu.dishes.find((d) => !d.launcher && !d.variantOf).key); ui.render();
  N.click('#cart-bar'); N.click('[data-act="checkout"]'); await flush();
  assert.deepEqual({ lat: ui.state.flow.pin.lat, lng: ui.state.flow.pin.lng, confirmed: ui.state.flow.pin.confirmed }, { lat: near.lat, lng: near.lng, confirmed: true });
});

// ── r3.3-F2: browse-only on a stored (presentation) menu; enabled in place; a changed menu adopted at checkout entry (frame 13) ──
const storedMenu = (rid, body = PROV[rid].envelope) => ({ [`capp:menu:${rid}`]: JSON.stringify({ v: 1, rid, etag: PROV[rid].etag, fetched_at: T0 - 60 * 60 * 1000, body }) });
const repriced = (name, plus) => { const env = J(PROV.x_pizza.envelope); const d = env.menu.dishes.find((x) => x.name === name); d.price += plus; return env; };
async function enterOnPresentation() {
  const S = bootShell({ envelope: 'hold', storage: memStorage(storedMenu('x_pizza')) });
  await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.equal(S.ui.store().rid, 'x_pizza', 'premise: verified directory + a stored body ⇒ in');
  return S;
}
test('browse-only: a store entered on its STORED menu has every ordering control inert (the existing disabled attribute); a forced tap changes nothing', async () => {
  const S = await enterOnPresentation(); const ui = S.ui.store().ui;
  assert.equal(ui.orderable(), false);
  const adds = S.qa('.qty-add-btn'); assert.ok(adds.length > 0 && adds.every((b) => b.disabled && b.getAttribute('aria-disabled') === 'true'));
  const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
  S.click(`.qty-add-btn[data-id="${plain.key}"]`); assert.equal(ui.cart.count(), 0, 'the handler refuses too (mutate is the choke point)');
  S.click(`.txtbtn[data-id="${plain.key}"]`); await flush();
  assert.ok(S.q('#detail-cta').disabled, '«Agregar» inert'); assert.ok(S.q('#detail-cta').textContent.startsWith('Agregar'), 'its label unchanged (no geometry change)');
});
test('browse-only: the verified IDENTICAL menu turns the controls live IN PLACE — the same nodes, no re-render; ordering works', async () => {
  const S = await enterOnPresentation(); const ui = S.ui.store().ui;
  const node = S.q('.qty-add-btn'), scroller = S.q('#scroller');
  S.release('x_pizza'); await flush(); await flush();
  assert.equal(ui.orderable(), true);
  assert.equal(S.q('.qty-add-btn'), node, '🔴 the same node — enabled in place'); assert.equal(S.q('#scroller'), scroller);
  assert.equal(node.disabled, false); assert.equal(S.q('[data-ord]'), null);
  S.click(node); assert.equal(ui.cart.count(), 1);
  S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
  assert.equal(ui.state.screen, 'checkout', 'same fingerprint ⇒ nothing to adopt; checkout opens');
});
test('browse-only: a CHANGED menu keeps the surface (its prices) while the customer is in it; at checkout entry it is adopted and the cart discloses the change (frame 13) BEFORE the quote', async () => {
  const S = await enterOnPresentation(); const ui0 = S.ui.store().ui;
  const carn = ui0.menu.dishes.find((d) => d.name === 'Carnivora'); assert.ok(carn, 'premise');
  const priceBefore = S.q(`.txtbtn[data-id="${carn.key}"]`).closest('.row').textContent;
  S.release('x_pizza', repriced('Carnivora', 26)); await flush(); await flush();
  assert.equal(ui0.orderable(), true); assert.equal(S.ui.store().ui, ui0, 'never remounted while visible');
  assert.equal(S.q(`.txtbtn[data-id="${carn.key}"]`).closest('.row').textContent, priceBefore, 'never re-priced while visible');
  S.click(`.qty-add-btn[data-id="${carn.key}"]`); S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
  const ui1 = S.ui.store().ui;
  assert.notEqual(ui1, ui0, 'adopted at checkout entry'); assert.equal(ui1.state.screen, 'store'); assert.equal(ui1.state.layerKind, 'cart');
  assert.deepEqual(S.qa('#layer .cartnote[role="status"] .cn-l').map((l) => l.textContent), ['Cambió el precio de Carnivora: antes L 340, ahora L 366.'], '🔴 frame 13: the price notice line');
  assert.equal(S.q('#layer .cline .cl-p').innerHTML, '<s class="cl-old">L 340</s>L 366');
  assert.equal(txt(S.q('#layer .ctot .sumrow')), 'Subtotal L 366', 'totals at the new price');
  S.click('[data-act="checkout"]'); await flush();
  assert.equal(ui1.state.screen, 'checkout', 'continuing is acceptance');
});

// ── frames 10 and 11 (S7a-1 shell UI, approved 2026-10-27) ──
const ORDER = 'XPZ261020-190500-ABCDWXYZ';
const frozenCart = () => { const m = CappMenu.adaptMenu(PROV.x_pizza.envelope); const d = m.dishes.find((x) => !x.launcher && !x.variantOf && !m.pickupOnlyCats.has(String(x.cat)));
  return { 'capp:x_pizza:cart': JSON.stringify({ v: 2, lines: [{ key: d.key, qty: 1, ex: [{}], added: 1 }], rid: 'x_pizza', mode: 'delivery', cart_gen: 'g_1', frozen_for: ORDER }) }; };
test('frame 10: a cart frozen for a placement is read-only — the note, its controls disabled, «Ver estado del pedido» reads the STATUS (the recovery sheet) and sends NOTHING', async () => {
  const fetchLog = [];
  const S = bootShell({ storage: owned(frozenCart()), fetchLog });
  await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  S.click('#cart-bar'); await flush();
  assert.equal(txt(S.q('#layer .cartnote')), 'Tu pedido se está confirmando; no se puede cambiar mientras tanto.');
  assert.ok(S.qa('#layer .cline.frozen button').length >= 3 && S.qa('#layer .cline.frozen button').every((b) => b.disabled));
  assert.equal(S.q('#layer [data-act="checkout"]'), null, 'no «Ir al checkout»');
  const cta = S.q('#layer .sheetbar .primary'); assert.equal(cta.textContent, 'Ver estado del pedido');
  S.click(cta); await flush(); await flush();
  assert.match(txt(S.q('#layer')), /Necesitamos revisar tu pedido/, 'not live, no credentials ⇒ the recovery sheet');
  assert.deepEqual(fetchLog, [], '🔴 zero sends');
  S.click('#layer [data-act="lclose"]'); await flush();
  const add = S.qa('.qty-add-btn[data-act="inc"]').find((b) => !b.disabled); S.click(add);
  assert.equal(S.ui.store().ui.cart.count(), 1, 'still frozen: a tap through the store is refused');
});
test('frame 11: a fresh return this phone cannot tie to ONE store ⇒ the neutral surface (no tab bar, no store mounted); «Ir a Inicio»; a later boot does not show it again', async () => {
  const storage = owned();
  const S = bootShell({ storage, search: `?pay=complete&order=${ORDER}&t=pt_9` });
  await flush();
  assert.equal(S.q('.empty.neutral b').textContent, 'No encontramos este pedido en este teléfono');
  assert.equal(S.q('.empty.neutral .note').textContent, `Pedido #${ORDER}`);
  assert.equal(S.q('.tabbar'), null); assert.equal(S.ui.store(), null);
  assert.equal(JSON.parse(recOf(storage.getItem('capp:return'))).order, ORDER, 'the handoff is kept (removed only on an authoritative outcome)');
  S.click('[data-act="neutral-home"]'); await flush();
  assert.ok(S.q('.rlist'));
  const again = bootShell({ storage }); await flush();
  assert.equal(again.q('.empty.neutral'), null, 'a resumed, ownerless handoff never re-shows the surface');
});
test('return: a return OWNED by one store (its pay stash) enters THAT store with the return, once — even on a cold boot (no directory yet)', async () => {
  const storage = owned({ 'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_1' }) });
  const S = bootShell({ storage, search: `?pay=complete&order=${ORDER}&t=pt_9` });
  await flush(); await flush();
  assert.equal(S.ui.store() && S.ui.store().rid, 'x_pizza');
  assert.equal(S.ui.store().ui.state.screen, 'sending', 'the store handles its return (polling)');
  assert.equal(S.ui.state.ret, null, 'the return is handed to its store ONCE (no later mount is given it)');
  assert.equal(S.ui.nav.tab({ name: 'home' }), false, 'sending ⇒ the store cannot be left (S7a-1 r3.2 ruling (a))');
});

// ── Codex s7a2 r1 ──
test('Codex s7a2 r1 #1 (P1): checkout adoption carries the IN-MEMORY cart — a cart whose persistence fails loses nothing across the remount', async () => {
  const base = owned(storedMenu('x_pizza'));
  const storage = { ...base, getItem: base.getItem, removeItem: base.removeItem, key: base.key, get length() { return base.length; },
    setItem: (k, v) => { if (k === 'capp:x_pizza:cart') throw new Error('quota'); base.setItem(k, v); } };
  const S = bootShell({ envelope: 'hold', storage });
  await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  const ui0 = S.ui.store().ui; const carn = ui0.menu.dishes.find((d) => d.name === 'Carnivora');
  S.release('x_pizza', repriced('Carnivora', 26)); await flush(); await flush();
  S.click(`.qty-add-btn[data-id="${carn.key}"]`); assert.equal(ui0.cart.count(), 1, 'premise: one in the cart (its persistence failed)');
  S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
  assert.notEqual(S.ui.store().ui, ui0, 'premise: adopted');
  assert.equal(S.ui.store().ui.cart.count(), 1, '🔴 the in-memory cart crossed the remount');
});

test('Codex s7a2 r1 #3: a STALE menu (verified > 60 s ago) never authorizes ordering — browse-only, revalidated, live in place when FRESH', async () => {
  let n = 0;
  const S = bootShell({ envelope: (rid) => (rid === 'x_pizza' && ++n > 1 ? 'hold' : 'ok') });
  await flush();
  S.clock.t += 61 * 1000;   // the fresh body ages into STALE; its revalidation will be held
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  if (!S.ui.store()) { await S.ui.dir.revalidate(); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); }
  const ui = S.ui.store().ui;
  assert.equal(S.ui.cache.peek('x_pizza').state, 'stale', 'premise: stale');
  assert.equal(ui.orderable(), false, '🔴 a stale body is browse-only');
  S.release('x_pizza'); await flush(); await flush();
  assert.equal(ui.orderable(), true, 'the fresh body turns it live in place');
});

test('Codex s7a2 r1 #4: a LATER terminal outcome settles the return handoff — pending return (kept) → «Ver estado del pedido» → paid ⇒ capp:return removed', async () => {
  const t0 = T0, polls = [{ ok: true, state: 'pending' }, { ok: true, state: 'paid' }];
  const storage = owned({ ...frozenCart(),
    'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_1', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, dispatched: 1, cart_gen: 'g_1', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }) });
  const apiFetch = async (u) => { const j = u.startsWith('/x/s') ? (polls.length > 1 ? polls.shift() : polls[0]) : { ok: false }; return { status: 200, ok: true, json: async () => j }; };
  const S = bootShell({ storage, search: `?pay=cancel&order=${ORDER}&t=pt_9`, apiFetch });
  await flush(); await flush();
  assert.equal(S.ui.store() && S.ui.store().rid, 'x_pizza', 'premise: the owner store handles its return');
  assert.ok(recOf(storage.getItem('capp:return')), 'premise: a pending outcome keeps the handoff');
  S.click('#layer [data-act="lclose"]'); await flush();
  S.ui.store().ui.state.screen = 'store'; S.ui.store().ui.render(); S.ui.store().ui.openCart(); await flush();
  S.click('#layer [data-act="frozen-status"]'); await flush(); await flush();
  assert.equal(recOf(storage.getItem('capp:return')), null, '🔴 the later terminal outcome settled the handoff');
});

test('Codex s7a2 r1 #5: a tap HELD while the directory read is in flight is released to frame 7 when that read fails', async () => {
  const gate = deferred();
  // menus held: no other event may re-run the held-tap check (only the directory's own notification can release it)
  const S = bootShell({ dirScript: [gate, 'complete'], envelope: 'hold', storage: owned(stored(SC.complete.body, T0 - 1000)) });
  S.click('.rlist .rcard[data-rid="x_pizza"]');
  { const row = S.q('.rlist .rcard[data-rid="x_pizza"]'); assert.ok(!!row && row.classList.contains('held'), 'the drawn pressed state: held while the read is in flight'); }
  gate.resolve(resp('unavailable_503')); await flush();
  assert.equal(txt(S.q('.empty b')), 'No pudimos cargar los restaurantes', '🔴 the failed read releases the held tap to frame 7');
});

test('Codex s7a2 r1 #6: frame 13 discloses PER CONFIGURATION — two changed configurations of one dish ⇒ two lines, each with its own unit prices', async () => {
  const S = bootShell({ envelope: 'ok' });
  await flush();
  // the mockup's cart (plain + Pepperoni), last seen at today's prices, restored onto a menu where Carnivora is +26
  const ui0 = (S.click('.rlist .rcard[data-rid="x_pizza"]'), await flush(), S.ui.store().ui);
  const m = ui0.menu, carn = m.dishes.find((d) => d.name === 'Carnivora'), pep = m.extrasFor(carn.key).find((e) => e.name === 'Pepperoni');
  const c = (p) => Math.round(p * 100);
  const snap = { v: 2, rid: 'x_pizza', mode: 'delivery', cart_gen: 'g_2', lines: [{ key: carn.key, qty: 2, ex: [{}, { [pep.key]: 1 }], added: 1, seen: [{ b: c(carn.price - 26), x: {} }, { b: c(carn.price - 26), x: { [pep.key]: c(pep.price) } }] }] };
  ui0.restore(snap); ui0.openCart(); await flush();
  assert.deepEqual(S.qa('#layer .cartnote[role="status"] .cn-l').map((l) => l.textContent),
    [`Cambió el precio de Carnivora: antes L ${carn.price - 26}, ahora L ${carn.price}.`, `Cambió el precio de Carnivora + Pepperoni: antes L ${carn.price - 26 + pep.price}, ahora L ${carn.price + pep.price}.`],
    '🔴 one line per changed configuration, with its configured unit prices');
});

test('Codex s7a2 r1 #7: an UNPRICED fee never carries a promotional claim — no «Envío gratis» for a member, no guest pill / tag, no «Envío gratis» chip', () => {
  const rows = rowsOf(SC.fee_none.body).map((r) => (r.rid === 'la_musa' ? { ...r, entry: { ...r.entry, promo: { free_delivery: true, label: 'x' } } } : r));
  for (const auth of ['member', 'guest']) {
    const d = dom(CappHome.homeHtml(VM({ rows, auth })));
    const lm = d.querySelector('.rlist .rcard[data-rid="la_musa"]'), sc = d.querySelector('.scard .rt[data-rid="la_musa"]').closest('.scard');
    assert.ok(!/Envío gratis/.test(txt(lm)) && !/Envío gratis/.test(txt(sc)), `🔴 ${auth}: no promotional claim without a priced fee`);
  }
  assert.ok(![...dom(CappHome.homeHtml(VM({ rows: rows.filter((r) => r.rid === 'la_musa'), auth: 'member' }))).querySelectorAll('.fchip')].some((b) => /Envío gratis/.test(b.textContent)), 'no free-delivery chip from an unpriced store');
});

test('Codex s7a2 r1 #8: ADJACENT tombstones keep their slots — [A,B,C,D] then complete [A,D] shows A,B(gone),C(gone),D; the next visit shows A,D', async () => {
  const e0 = SC.complete.body.restaurants[0];
  const body = (ids) => ({ ...SC.complete.body, restaurants: ids.map((id) => ({ ...e0, restaurant_id: id })) });
  const R = rigDir({ script: [{ status: 200, body: body(['a', 'b', 'c', 'd']), etag: '"1"' }, { status: 200, body: body(['a', 'd']), etag: '"2"' }] });
  R.dir.boot(); await R.dir.revalidate(); await R.dir.revalidate();
  assert.deepEqual(R.dir.view().rows.map((r) => `${r.rid}${r.gone ? '·gone' : ''}`), ['a', 'b·gone', 'c·gone', 'd'], '🔴 every tombstone keeps its slot until the next visit');
  R.dir.visit();
  assert.deepEqual(R.dir.view().rows.map((r) => r.rid), ['a', 'd']);
});

test('Codex s7a2 r1 #9: never «No encontramos» over an incomplete DIRECTORY — cold ⇒ «Buscando platos…»; error or partial ⇒ the partial note', () => {
  const q = 'zzzqqq';
  const cold = txt(dom(CappHome.searchHtml(VM({ tab: 'search', q, rows: [], phase: 'cold' }))).querySelector('#results'));
  assert.ok(!/No encontramos/.test(cold) && /Buscando platos…/.test(cold), `🔴 a cold directory is loading: ${cold}`);
  for (const over of [{ rows: [], phase: 'error' }, { partial: true }]) {
    const r = txt(dom(CappHome.searchHtml(VM({ tab: 'search', q, ...over }))).querySelector('#results'));
    assert.ok(!/No encontramos/.test(r) && /^Algunos menús no cargaron; puede haber más platos\./.test(r), `🔴 ${JSON.stringify(over)}: never «No encontramos» — ${r}`);
  }
  assert.match(txt(dom(CappHome.searchHtml(VM({ tab: 'search', q }))).querySelector('#results')), /^No encontramos/, 'a ready, complete directory with every menu fresh still says it');
});

// ── PLAN-capp-signin-required r5.4 G2: the device marker (§4c) and the guest Cuenta tab (frame 5b) ──
const DA = require('./capp-device-account.js');
test('G2 §4c device marker: the full E.164 + a hint (never a token); last 4 for display; malformed never stored; only forget() clears it', () => {
  const st = memStorage();
  assert.equal(DA.read(st), null);
  assert.equal(DA.remember(st, '96123344'), false, 'not E.164 ⇒ never stored'); assert.equal(DA.read(st), null);
  assert.equal(DA.remember(st, '+50496123344'), true);
  assert.deepEqual(DA.read(st), { e164: '+50496123344', last4: '3344' });
  assert.deepEqual(JSON.parse(st.getItem('capp:device_account')), { v: 1, account: true, e164: '+50496123344' }, '🔴 no token, no name');
  assert.equal(DA.forget(st), true); assert.equal(DA.read(st), null);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(DA.read(broken), null); assert.equal(DA.remember(broken, '+50496123344'), false);
});
test('G2 frame 5b: a guest\'s Cuenta tab = ONE «Entrá o creá tu cuenta» + three benefits, «Pedidos» and «Ayuda» kept; unresolved ⇒ the card hidden (geometry kept); a member ⇒ the host', async () => {
  const GR = { ...RUNTIME, guestCardOnly: true, supportWhatsapp: '50497952893' };   // the production runtime carries the support number (Cuenta's «Ayuda»)
  const S = bootShell({ auth: 'guest', runtime: GR }); await flush();
  S.click('.tabbar [data-tab="account"]'); await flush();
  assert.equal(txt(S.q('.flowbar h1')), 'Cuenta');
  assert.deepEqual(S.qa('.guestcard li').map((l) => txt(l)), ['Opción de pago en efectivo y tarjeta', 'Programá pedidos y guardá tu dirección'], '🔴 PICKUP-CARD-BENEFIT: the first benefit (owner 11-16, final wording; V-5 11-27: no rewards promise)');
  assert.equal(S.qa('.guestcard button.primary').length, 1); assert.equal(txt(S.q('.guestcard .primary')), 'Entrá o creá tu cuenta');
  // owner 2026-11-01: «Pedidos» IS in launch scope (ORDERS_SCREEN on) ⇒ the guest card keeps v6's «Pedidos · Los de este teléfono» row
  assert.deepEqual(S.qa('.rows .rowbtn').map((b) => txt(b)), ['Pedidos Los de este teléfono', 'Ayuda', 'Privacidad y términos']);   // + C-2's legal row (MOCKUP-capp-privacy-row frame 2)
  assert.equal(S.q('.tabbar [data-tab="account"]').getAttribute('aria-current'), 'true');
  const U = bootShell({ auth: 'unresolved', runtime: GR }); await flush();
  U.click('.tabbar [data-tab="account"]'); await flush();
  assert.equal(U.q('.guestcard').getAttribute('style'), 'visibility:hidden', '🔴 never shown as a guest before auth resolves');
  assert.equal(U.q('.guestcard button'), null, 'no actionable button while unresolved');
  const M = bootShell({ auth: 'member', runtime: GR }); await flush();
  M.click('.tabbar [data-tab="account"]'); await flush();
  assert.equal(M.q('.guestcard'), null, 'a member\'s Cuenta is the host\'s (a later slice)');
});

test('Codex guest r1 #3: with the guest flag ABSENT the Cuenta tab is exactly the S7a-2 behaviour — a host event, Inicio stays, the DOM unchanged', async () => {
  const S = bootShell({ auth: 'guest' }); await flush();
  const before = S.q('#app').innerHTML;
  S.click('.tabbar [data-tab="account"]'); await flush();
  assert.deepEqual(S.events.filter(([n]) => n === 'tab'), [['tab', { tab: 'account' }]], 'the host gets the tab, as before');
  assert.equal(S.q('.guestcard'), null, '🔴 no guest Cuenta without the flag');
  assert.equal(S.ui.state.tab, 'home'); assert.equal(S.q('#app').innerHTML, before, 'the DOM is byte-identical');
});

// advisor 2026-10-27: shell.html is an orders-app ENTRYPOINT — the real stamp tool stamps it, SherpaClient goes live on it, and the
// shell's createOrder carries X-Client-Deployment: orders-app (the server's deployment gate)
test('stamp: shell.html is stamped as orders-app; on the stamped shell SherpaClient is LIVE and the shell\'s createOrder carries X-Client-Deployment: orders-app', async () => {
  const { mkdtempSync, cpSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const Stamp = require(join(ROOT, 'platform/stamp-version.js'));
  const tmp = mkdtempSync(join(tmpdir(), 'capp-stamp-')), dir = join(tmp, 'customer-app');
  cpSync(HERE, dir, { recursive: true, filter: (src) => !/node_modules/.test(src) });
  try {
    // the site name from the manifest (config), never a literal — platform-domain-swap scans tests too
    const site = (JSON.parse(readFileSync(join(ROOT, 'platform/sites.json'), 'utf8')).deployments.find((d) => d.folder === 'customer-app') || {}).netlify_site;
    assert.ok(typeof site === 'string' && site.length > 0, 'premise: the manifest names the app\'s Netlify site');
    const r = Stamp.stamp(dir, { siteName: site, commit: 'c0ffee', env: 'preview' });
    assert.ok(r.ok, r.error); assert.equal(r.deployment, 'orders-app');
    assert.ok(r.files.includes('shell.html'), '🔴 shell.html is stamped');
    assert.ok(readFileSync(join(dir, 'shell.html'), 'utf8').includes('<meta name="sherpa-deployment" content="orders-app">'));
    const sent = [];
    const pageFetch = async (u, i) => {
      const url = String(u), ep = url.split('?')[0].split('/').pop(); sent.push({ ep, h: (i && i.headers) || {} });
      const body = i && i.body ? JSON.parse(i.body) : null;
      const json = ep === 'quoteOrder' ? { ok: true, total_cents: body.items.reduce((a, x) => a + Math.round(x.subtotal * 100), 0), net_total_cents: body.items.reduce((a, x) => a + Math.round(x.subtotal * 100), 0) + 4500,
        delivery: { mode: 'delivery', delivery_cents: 4500, promo_discount_cents: 0, policy_version: 'p1', from_cents: 3500, max_km: 6 } }
        : ep === 'createOrder' ? { ok: true, order_id: body.order_id } : { build: r.build, compat: r.compat };
      return { status: 200, ok: true, json: async () => json, clone() { return this; } };
    };
    const EPS = { quoteOrder: 'https://fn.test/quoteOrder', createOrder: 'https://fn.test/createOrder', chargeOnlineOrder: 'https://fn.test/chargeOnlineOrder', paymentStatus: 'https://fn.test/paymentStatus' };
    const S = bootShell({ stampedDir: dir, pageFetch, runtime: { ...RUNTIME, endpoints: EPS }, geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
    try {
      assert.equal(S.w.SherpaClient.inert, false, '🔴 SherpaClient is live on the stamped shell');
      assert.equal(S.w.SherpaClient.identity.deployment, 'orders-app');
      await flush();
      S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
      const ui = S.ui.store().ui; assert.equal(ui.orderable(), true, 'premise: a verified menu');
      const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
      ui.cart.inc(plain.key); ui.render();
      const type = (sel, v) => { const el = S.q(sel); assert.ok(el, `premise: ${sel}`); el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
      S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
      S.click('[data-act="pin"]'); await flush(); S.click('[data-act="pin-done"]'); await flush();
      type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); await flush();
      S.click('[data-act="pay"][data-val="cash"]'); await flush();
      S.click('#cta'); await flush();   /* r7 (owner 11-09): cash never reaches the tip step — «Hacer pedido» places directly */
      S.click('#layer [data-act="placing-go"]'); await flush(); await flush();
      const co = sent.filter((s) => s.ep === 'createOrder');
      assert.equal(co.length, 1, 'premise: the shell sent ONE createOrder');
      assert.equal(co[0].h['X-Client-Deployment'], 'orders-app', '🔴 the shell\'s createOrder carries X-Client-Deployment: orders-app');
      assert.equal(co[0].h['X-Client-App'], 'orders'); assert.equal(co[0].h['X-Client-Build'], r.build);
    } finally { S.w.close(); }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// ── G6: the in-app sign-in, owned by the shell when the runtime carries the signup config (DARK: absent ⇒ exactly as before) ──
// a Firebase ID token in the REAL writer's shape (a JWT; only `exp` is read by the client, never the signature) — one hour past T0 by default
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const TOK = (uid, expMs = T0 + 3600e3) => `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({ sub: uid, user_id: uid, customer: true, exp: Math.floor(expMs / 1000) })}.sig`;   // the customer claim (getMyOrders requires customer === true)
const WARNINGS = []; process.on('warning', (w) => WARNINGS.push(w));   // Codex promo r4 #5: no TimeoutOverflowWarning (asserted last)
// failToken: the next N getIdToken() calls REJECT; failFrom: every call from index N on rejects; failIf(): a call rejects while it answers
// true (the test's network switch); tokExp: the issued tokens' exp (ms)
// rotate: each getIdToken() issues a NEW token (exp + n s) — a fresh token that really changes ⇒ the setter's notifier fires
// notifyGate: { on, q } — while on, a sign-out / sign-in changes currentUser AT ONCE but its listeners wait for the test (production's order:
// the SDK's user moves before onAuthStateChanged fires — Codex #152 #2 / #153 #1: the fake must never be laxer, on BOTH transitions)
// a custom token as the server mints it (firebase-admin createCustomToken: a JWT whose payload names the uid) — and the legacy 'ct:<uid>'
// shorthand the older cells use; the SDK double signs in whichever uid the token names
const CT = (uid) => `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({ iss: 'firebase-adminsdk@p.iam.gserviceaccount.com', sub: 'firebase-adminsdk@p.iam.gserviceaccount.com', aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit', iat: Math.floor(T0 / 1000), exp: Math.floor(T0 / 1000) + 3600, uid })}.sig`;
const ctUid = (t) => (/^ct:/.test(t) ? t.slice(3) : JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8')).uid);
function fakeFirebase({ persisted = null, hold = null, failSignOut = 0, failToken = 0, failFrom = Infinity, failIf = null, tokExp, rotate = false, authGate = null, notifyGate = null } = {}) {
  const calls = { load: 0, ct: [], out: 0, get reads() { return tokN; } }; let listeners = [], user = persisted;   // reads: every SDK token read (r3-rs-21's cell)
  // hold: { on, q } — while on, every token read waits for the test to release it (a slow SDK)
  let tokN = 0; const rot = (n) => (rotate ? (tokExp ?? T0 + 3600e3) + n * 1000 : tokExp);
  const tok = (u) => { const n = tokN++; return failToken > 0 ? (failToken--, Promise.reject(new Error('network'))) : n >= failFrom || (failIf && failIf()) ? Promise.reject(new Error('network')) : hold && hold.on ? new Promise((r) => hold.q.push(() => r(TOK(u, rot(n))))) : Promise.resolve(TOK(u, rot(n))); };
  const auth = { get currentUser() { const u = user; return u ? { uid: u, getIdToken: () => tok(u) } : null; } };
  const emitU = () => { for (const l of listeners) l(user ? { uid: user } : null); };
  const authMod = { browserLocalPersistence: 'LOCAL', getAuth: () => auth, setPersistence: async () => {},
    // authGate: { q } — the first auth state waits until the test releases it (a slow SDK: auth still unresolved at startup)
    onAuthStateChanged: (a, next) => { listeners.push(next); const first = () => next(user ? { uid: user } : null); if (authGate) authGate.q.push(first); else Promise.resolve().then(first); return () => { listeners = listeners.filter((x) => x !== next); }; },
    signInWithCustomToken: async (a, t) => { calls.ct.push(t); user = ctUid(t); if (notifyGate && notifyGate.on) notifyGate.q.push(emitU); else emitU(); return { user: { uid: user } }; },
    signOut: async () => { calls.out++; if (failSignOut > 0) { failSignOut--; throw new Error('network'); } user = null; if (notifyGate && notifyGate.on) notifyGate.q.push(emitU); else emitU(); } };
  return { calls, get user() { return user; }, flip: (u) => { user = u; }, loadSdk: async () => { calls.load++; return { initializeApp: () => ({}), authMod }; } };
}
const SU_EP = Object.fromEntries(require('./capp-signup-api.js').ENDPOINTS.map((k) => [k, `https://fn.test/${k}`]));   // the ONE source of the set
const SU_RUNTIME = { ...RUNTIME, guestCardOnly: true, signup: { firebase: { apiKey: 'k_test', projectId: 'p' }, endpoints: SU_EP } };
function signupServer(verify) {
  const sent = [], heads = [];   // heads: [ep, the x-firebase-id-token header] (Codex #197's signup cell reads it)
  const fetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop(); sent.push([ep, i && i.body ? JSON.parse(i.body) : null]); heads.push([ep, i && i.headers ? i.headers['x-firebase-id-token'] || null : null]);
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false } : ep === 'verifyOtp' ? verify : { ok: true, cooldown: 30 };
    return { status: 200, json: async () => j }; };
  return { fetch, sent, heads };
}
const ANA = { ok: true, token: 'ct:u_ana', is_new: false, name: 'Ana Pérez', completion: 'complete', profile: { name: 'Ana Pérez', email: 'ana@gmail.com' } };
const suHost = (S) => S.q('#su-host');
async function signInViaSheet(S) {
  S.click('.tabbar [data-tab="account"]'); await flush();
  S.click('.guestcard .primary'); await flush();
  const h = suHost(S); assert.ok(h && h.classList.contains('open'), 'premise: the sheet opened in the shell\'s own layer');
  const ph = h.querySelector('#su-phone'); ph.value = '99990000'; ph.dispatchEvent(new S.w.Event('input', { bubbles: true }));
  S.click(h.querySelector('[data-su="phone-go"]')); await flush();
  const b0 = h.querySelector('[data-su-otp="0"]'); b0.value = '482913'; b0.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
  S.click(h.querySelector('[data-su="verify"]')); await flush(); await flush();
}

test('G6 flag-absent: no runtime.signup ⇒ «Entrá o creá tu cuenta» is the HOST\'s \'signin\' event, as before — no SDK load, no sheet layer', async () => {
  const fb = fakeFirebase();
  const S = bootShell({ auth: 'guest', runtime: { ...RUNTIME, guestCardOnly: true }, mountExtra: { loadSdk: fb.loadSdk } }); await flush();
  S.click('.tabbar [data-tab="account"]'); await flush(); S.click('.guestcard .primary'); await flush();
  assert.deepEqual(S.events.filter((e) => e[0] === 'signin'), [['signin', { ctx: 'account' }]]);
  assert.equal(suHost(S), null); assert.equal(fb.calls.load, 0, '🔴 the Auth SDK is never loaded without the signup config');
});
test('G6 shell: the SDK after the first paint; «Entrá» opens the sheet; a verified existing account ⇒ member, the device marker + the profile cache; an ordinary sign-out clears the cache, keeps the marker', async () => {
  const fb = fakeFirebase(); const srv = signupServer(ANA); const storage = memStorage();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } });
  assert.equal(fb.calls.load, 0, 'never before the first paint'); await flush(); await flush();
  assert.equal(fb.calls.load, 1, 'loaded after it');
  await signInViaSheet(S);
  assert.deepEqual(srv.sent.filter((x) => x[0] !== 'getSignupConfig'), [['requestOtp', { phone: '+50499990000', context: 'platform' }], ['verifyOtp', { phone: '+50499990000', code: '482913', context: 'platform' }]]);
  assert.deepEqual(fb.calls.ct, ['ct:u_ana']);
  assert.equal(txt(suHost(S).querySelector('.sg .h1')), '¡Hola de nuevo, Ana!');
  S.click(suHost(S).querySelector('[data-su="finish"]')); await flush();
  assert.equal(suHost(S).classList.contains('open'), false, 'closed');
  assert.deepEqual(JSON.parse(storage.getItem('capp:device_account')), { v: 1, account: true, e164: '+50499990000' });
  assert.deepEqual(JSON.parse(storage.getItem('capp:member_profile')), { v: 1, uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com' });
  assert.deepEqual(J(S.ui.state.member), { uid: 'u_ana', name: 'Ana Pérez', phone: '99990000', email: 'ana@gmail.com', idToken: TOK('u_ana') });
  assert.deepEqual(J(await S.ui.state.member.getIdTokenOwned()), { token: TOK('u_ana'), uid: 'u_ana' }, 'the transport\'s send-time token comes from the SDK — with the user it belongs to (Codex #197: the ONE owned accessor)');
  S.click('.tabbar [data-tab="account"]'); await flush();
  assert.equal(S.q('.acct-hero .t b') && S.q('.acct-hero .t b').textContent, 'Ana Pérez', 'G7: a member\'s Cuenta is the shell\'s (under runtime.signup)'); assert.equal(S.events.filter((e) => e[0] === 'tab').length, 0);
  await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush();
  assert.equal(storage.getItem('capp:member_profile'), null, '🔴 an ordinary sign-out clears the cached profile');
  assert.ok(storage.getItem('capp:device_account'), 'the device marker is kept (§4c)');
  assert.equal(S.ui.state.member, null);
});
test('G6 shell: a RESTORED session autofills from the cached profile of THAT uid at once; another uid\'s cache is never used', async () => {
  const prof = JSON.stringify({ v: 1, uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com' });
  const fb = fakeFirebase({ persisted: 'u_ana' });
  const S = bootShell({ auth: 'unresolved', storage: memStorage({ 'capp:member_profile': prof, 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }) }), runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  await flush(); await flush();
  assert.deepEqual(J(S.ui.state.member ?? null), { uid: 'u_ana', name: 'Ana Pérez', phone: '99990000', email: 'ana@gmail.com', idToken: TOK('u_ana') }, '🔴 restored ⇒ autofilled from the cache');
  const fb2 = fakeFirebase({ persisted: 'u_other' });
  const O = bootShell({ auth: 'unresolved', storage: memStorage({ 'capp:member_profile': prof, 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_other' }) }), runtime: SU_RUNTIME, mountExtra: { loadSdk: fb2.loadSdk, signupFetch: signupServer(ANA).fetch } });
  await flush(); await flush();
  assert.deepEqual(J(O.ui.state.member ?? null), { uid: 'u_other', name: '', phone: '', email: '', idToken: TOK('u_other') }, '🔴 another member\'s cached profile is never shown');
  // Codex G7 r1 #2 purges a mismatched cache first; when that removal FAILS, the read itself still refuses another uid's profile
  const stuck = memStorage({ 'capp:member_profile': prof, 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_other' }) }); stuck.removeItem = () => { throw new Error('denied'); };
  const fb3 = fakeFirebase({ persisted: 'u_other' });
  const P = bootShell({ auth: 'unresolved', storage: stuck, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb3.loadSdk, signupFetch: signupServer(ANA).fetch } });
  await flush(); await flush();
  assert.equal(stuck.getItem('capp:member_profile'), prof, 'premise: the purge could not remove the cache');
  assert.deepEqual(J(P.ui.state.member ?? null), { uid: 'u_other', name: '', phone: '', email: '', idToken: TOK('u_other') }, '🔴 another member\'s cached profile is never shown (the purge failed)');
});

// ── Codex G6 r1 (#1 / #2 / #3): the member never outlives its session in the mounted checkout ──
const quoteOk = async (u, i) => { const b = JSON.parse(i.body); const food = b.items.reduce((a, x) => a + Math.round(x.subtotal * 100), 0);
  return { status: 200, ok: true, json: async () => ({ ok: true, total_cents: food, net_total_cents: food + 4500, delivery: { mode: 'delivery', delivery_cents: 4500, promo_discount_cents: 0, policy_version: 'p1', from_cents: 3500, max_km: 6 } }) }; };
async function toShellCheckout(S) {
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
  const ui = S.ui.store().ui; const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
  ui.cart.inc(plain.key); ui.render(); S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
  assert.equal(ui.state.screen, 'checkout', 'premise: the checkout is mounted');
  return ui;
}
async function sheetVerify(S, phone = '99990000') {
  const h = suHost(S); const ph = h.querySelector('#su-phone'); ph.value = phone; ph.dispatchEvent(new S.w.Event('input', { bubbles: true }));
  S.click(h.querySelector('[data-su="phone-go"]')); await flush();
  const b0 = h.querySelector('[data-su-otp="0"]'); b0.value = '482913'; b0.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
  S.click(h.querySelector('[data-su="verify"]')); await flush(); await flush();
}
test('Codex G6 r1 #1: a sign-out — and a close mid-completion — reaches the MOUNTED checkout: its next send carries no member token', async () => {
  const quotes = []; const apiFetch = (u, i) => { if (u.startsWith('/x/q')) { quotes.push(i.headers['x-firebase-id-token'] || null); return quoteOk(u, i); } return new Promise(() => {}); };
  const fb = fakeFirebase();
  const S = bootShell({ auth: 'unresolved', runtime: SU_RUNTIME, apiFetch, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  const ui = await toShellCheckout(S);
  S.click('#app [data-act="signin"]'); await flush(); await sheetVerify(S);
  assert.equal(fb.calls.out, 0, '🔴 mid-sheet the SDK callback never signs the sheet\'s own session out (the sheet owns its outcome)');
  S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); await flush();
  S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
  assert.equal(quotes[quotes.length - 1], TOK('u_ana'), 'premise: the member\'s quote carries the member token');
  await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
  const n = quotes.length; S.click('#app [data-act="type"][data-val="delivery"]'); await flush(); S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();   // pickup as a guest: never quoted yet
  // g6-12 follow-up (advisor 11-27): NO new send here IS the defect — the mounted checkout kept the member and re-used her (member-priced)
  // quote — so it fails at this cell's own claim, never at a premise
  assert.ok(quotes.length > n, '🔴 after a sign-out the mounted checkout sends no member token — it re-used the member\'s quote (no new send)'); assert.equal(quotes[quotes.length - 1], null, '🔴 after a sign-out the mounted checkout sends no member token');
  // a close MID-completion: never a member in the checkout — before or after the close
  const q2 = []; const fb2 = fakeFirebase();
  const M = bootShell({ auth: 'unresolved', runtime: SU_RUNTIME, apiFetch: (u, i) => { if (u.startsWith('/x/q')) { q2.push(i.headers['x-firebase-id-token'] || null); return quoteOk(u, i); } return new Promise(() => {}); },
    mountExtra: { loadSdk: fb2.loadSdk, signupFetch: signupServer({ ok: true, token: 'ct:u_new', is_new: true, completion: 'needed' }).fetch } }); await flush(); await flush();
  await toShellCheckout(M);
  M.click('#app [data-act="signin"]'); await flush(); await sheetVerify(M);
  assert.equal(txt(suHost(M).querySelector('.sg .h1')), 'Tu correo', 'premise: verified, completion owed');
  assert.equal(fb2.calls.out, 0, '🔴 mid-sheet the SDK callback never signs the sheet\'s own session out (the sheet owns its outcome)');
  M.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
  assert.equal(q2[q2.length - 1], null, '🔴 mid-completion the checkout is not a member');
  M.click(suHost(M).querySelector('[data-su="close"]')); await flush(); await flush();
  M.click('#app [data-act="type"][data-val="delivery"]'); await flush(); await flush();
  assert.equal(q2[q2.length - 1], null, '🔴 closed mid-completion ⇒ no member token');
  assert.equal(M.ui.state.member, null);
});
test('Codex G6 r2 #2 — the ALLOW-list: a restored uid is a member ONLY with its completion mark; the mark is written at «Listo», cleared by a confirmed sign-out', async () => {
  const boot = (fb, storage) => bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  // a crash between the SDK persisting the uid and «Listo»: the uid is there, no mark
  const fb = fakeFirebase({ persisted: 'u_new' }); const S = boot(fb, memStorage()); await flush(); await flush(); await flush();
  assert.equal(S.ui.state.member, null, '🔴 a restored uid without its mark is never a member'); assert.equal(fb.calls.out, 1, 'signed out');
  // a mark for A, B restored ⇒ signed out
  const fb2 = fakeFirebase({ persisted: 'u_b' }); const st2 = memStorage({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_a' }) });
  const B = boot(fb2, st2); await flush(); await flush(); await flush();
  assert.equal(B.ui.state.member, null, '🔴 another uid\'s mark never admits this one'); assert.equal(fb2.calls.out, 1);
  // a completed member restores normally
  const fb3 = fakeFirebase({ persisted: 'u_ana' }); const M = boot(fb3, memStorage({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }) })); await flush(); await flush(); await flush();
  assert.equal(M.ui.state.member && M.ui.state.member.uid, 'u_ana'); assert.equal(fb3.calls.out, 0, 'never signed out');
  // «Listo» writes the mark; a confirmed sign-out clears it
  const st4 = memStorage(); const fb4 = fakeFirebase(); const P = boot(fb4, st4); await flush(); await flush();
  await signInViaSheet(P); P.click(suHost(P).querySelector('[data-su="finish"]')); await flush();
  assert.deepEqual(JSON.parse(st4.getItem('capp:member_complete')), { v: 1, uid: 'u_ana' }, 'written at «Listo»');
  await (await fb4.loadSdk()).authMod.signOut(); await flush();
  assert.equal(st4.getItem('capp:member_complete'), null, 'cleared by the confirmed sign-out');
});
test('G6 storage fault: another tab\'s sign-in loses its completion mark to a full storage but keeps the profile ⇒ this guest tab never admits the shared session, signs it out and restarts, and no cached profile survives', async () => {
  // g6-07 (advisor 11-28): the REAL writer (signedIn at «Listo», tab A) under a real failure — setItem throws QuotaExceeded on the mark's key
  // only. The guest tab's own removal is refused (A's sign-in re-stamped the device: the stale-writer check) ⇒ it restarts, and the restart's
  // first 'guest' settle drops the uid-keyed records
  const st = memStorage(); const set = st.setItem;
  st.setItem = (k, v) => { if (k === 'capp:member_complete') { const e = new Error('quota'); e.name = 'QuotaExceededError'; throw e; } return set(k, v); };
  const boot = (fb) => bootShell({ auth: 'unresolved', storage: st, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  const fbB = fakeFirebase(); const B = boot(fbB); await flush(); await flush();   // tab B: open first, settled as a guest
  assert.equal(B.ui.state.member, null);
  const A = boot(fakeFirebase()); await flush(); await flush();   // tab A: the sign-in (then closed — its own exit never runs)
  await signInViaSheet(A); A.click(suHost(A).querySelector('[data-su="finish"]')); await flush();
  assert.equal(st.getItem('capp:member_complete'), null, 'premise: the mark was lost to the full storage');
  assert.equal(JSON.parse(st.getItem('capp:member_profile')).uid, 'u_ana', 'premise: the profile was written');
  // the SDK shares A's session with tab B (its auth state syncs across tabs): no mark ⇒ never admitted there, signed out
  await (await fbB.loadSdk()).authMod.signInWithCustomToken(null, 'ct:u_ana'); await flush(); await flush(); await flush();
  assert.equal(B.ui.state.member, null, 'premise: never admitted'); assert.equal(fbB.calls.out, 1, 'premise: signed out');
  assert.equal(B.replaced.length, 1, 'premise: the stale tab restarted');
  boot(fakeFirebase()); await flush(); await flush(); await flush();   // the restart: the SDK has no session now
  assert.equal(st.getItem('capp:member_profile'), null, '🔴 the sign-out of a never-admitted session leaves no cached profile');
});
test('Codex G6 r2 #2 — a REJECTED sign-out admits nothing: still not a member at the next restore, and the sign-out is retried', async () => {
  const storage = memStorage(); const fb = fakeFirebase({ persisted: 'u_new', failSignOut: 1 });
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush(); await flush();
  assert.equal(S.ui.state.member, null); assert.equal(fb.calls.out, 1, 'premise: the sign-out was tried (and rejected)');
  // the next page load: the SDK still restores u_new (the sign-out never happened)
  const fb2 = fakeFirebase({ persisted: 'u_new' });
  const R = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb2.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush(); await flush();
  assert.equal(R.ui.state.member, null, '🔴 still not a member after a rejected sign-out'); assert.equal(fb2.calls.out, 1, 'retried');
});
test('Codex G6 r1 #3: a member apply delayed by a slow token never lands after a sign-out or a switch to another account', async () => {
  for (const after of ['signout', 'switch']) {
    const hold = { on: false, q: [] }; const fb = fakeFirebase({ hold }); const storage = memStorage();
    const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('.guestcard .primary'); await flush(); await sheetVerify(S);
    hold.on = true; S.click(suHost(S).querySelector('[data-su="finish"]')); await flush();
    assert.equal(S.ui.state.member, null, 'premise: A\'s apply is waiting on its token');
    const { authMod } = await fb.loadSdk();
    // the switch: B, an account whose completion is on record (the allow-list admits it)
    if (after === 'signout') await authMod.signOut(); else { storage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_b' })); await authMod.signInWithCustomToken(null, 'ct:u_b'); }
    await flush(); hold.on = false; for (const r of hold.q.splice(0)) r(); await flush(); await flush();
    if (after === 'signout') assert.equal(S.ui.state.member, null, '🔴 a late apply never revives a signed-out member');
    else {   // r3 (owner 11-19): the switch RESTARTS the app — re-pointed: A never lands here, and the fresh app admits B
      assert.notEqual(S.ui.state.member && S.ui.state.member.uid, 'u_ana', '🔴 a late apply for A never lands after the switch');
      assert.equal(S.replaced.length, 1, 'premise: the switch restarted the app');
      const { S: F } = await relaunch(storage, 'u_b');
      try { assert.equal(F.ui.state.member && F.ui.state.member.uid, 'u_b', '🔴 a late apply for A never overwrites B (the fresh app admits B)'); } finally { F.w.close(); }
    }
  }
});
test('Codex G6 r3: a complete account that leaves the sheet by Back then ✕ is a marked member and restores normally after a reload', async () => {
  const storage = memStorage(); const fb = fakeFirebase();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  await signInViaSheet(S);
  assert.equal(txt(suHost(S).querySelector('.sg .h1')), '¡Hola de nuevo, Ana!', 'premise');
  S.click(suHost(S).querySelector('[data-su="back"]')); await flush(); S.click(suHost(S).querySelector('[data-su="close"]')); await flush(); await flush();
  assert.deepEqual(JSON.parse(storage.getItem('capp:member_complete')), { v: 1, uid: 'u_ana' }, '🔴 marked');
  assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'a member now'); assert.equal(fb.calls.out, 0);
  const fb2 = fakeFirebase({ persisted: 'u_ana' });
  const R = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb2.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush(); await flush();
  assert.equal(R.ui.state.member && R.ui.state.member.uid, 'u_ana', '🔴 the reload restores the completed account'); assert.equal(fb2.calls.out, 0, 'never signed out');
});
test('Codex G6 r4: a guest exit after a complete sign-in leaves NO mark and no member (its sign-out stands)', async () => {
  const storage = memStorage(); const fb = fakeFirebase();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  await toShellCheckout(S);
  S.click('#app [data-act="signin"]'); await flush(); await sheetVerify(S);
  const h = suHost(S); S.click(h.querySelector('[data-su="back"]')); await flush(); S.click(h.querySelector('[data-su="back"]')); await flush();
  S.click(h.querySelector('[data-su="guest"]')); await flush(); await flush();
  assert.equal(storage.getItem('capp:member_complete'), null, '🔴 never marked'); assert.equal(S.ui.state.member, null); assert.equal(fb.calls.out, 1, 'signed out');
});

// ── S4 in the shell: ONE runtime switch (it replaces opts.schedulingLive) ──
test('S4 shell: runtime.schedulingLive drives the Inicio cues (frame 3 B\'s sentence + «Programar pedido»); absent ⇒ none, as before', async () => {
  const late = { t: new Date(2026, 9, 20, 23, 30).getTime() };   // every store closed
  const on = bootShell({ now: late, runtime: { ...RUNTIME, schedulingLive: true } }); await flush();
  assert.match(txt(on.q('.hnote')) || '', /Podés programar tu pedido\./, '🔴 the cue from the runtime');
  assert.ok(on.qa('.pill.sched').length > 0, '«Programar pedido» where the SERVED schedule offers a slot');
  const off = bootShell({ now: late }); await flush();
  assert.equal(/Podés programar/.test(txt(off.q('.hnote')) || ''), false); assert.equal(off.qa('.pill.sched').length, 0);
});
test('S4 frame G in the shell (schedulingLive + G6): a guest\'s «Programar» in the mounted checkout opens the sheet with ONLY the G=B subtitle and the guest exit; G6 without the flag keeps its member-only gate', async () => {
  const fb = fakeFirebase();
  const S = bootShell({ auth: 'unresolved', runtime: { ...SU_RUNTIME, schedulingLive: true }, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  const ui = await toShellCheckout(S);
  S.click('#app [data-act="time"][data-val="schedule"]'); await flush();
  const h = suHost(S); assert.ok(h && h.classList.contains('open'), 'premise: the sheet');
  assert.equal(txt(h.querySelector('.sg .sub')), 'Para programar tu pedido necesitás una cuenta.', '🔴 G = B');
  assert.equal(txt(h.querySelector('[data-su="guest"]')), 'Prefiero seguir como invitado');
  S.click(h.querySelector('[data-su="guest"]')); await flush();
  assert.equal(ui.state.flow.time, 'asap', 'the order stays ASAP');
});

// ── S7a-2 follow-up (MOCKUP-capp-S7a-states frames 15–18, approved) ──
test('S7a-2 frames 16 / 17 / 18: every menu down ⇒ «No pudimos buscar platos» + [Reintentar] under the directory\'s matches; no city ⇒ «{N} restaurantes»; no recents ⇒ the search .empty (no button)', () => {
  const allDown = rowsOf(SC.complete.body, { x_pizza: 'failed', la_musa: 'failed' });
  const down = dom(CappHome.searchHtml(VM({ tab: 'search', q: 'camarones', rows: allDown })));
  assert.equal(txt(down.querySelector('#results')), 'No pudimos buscar platos Ningún menú cargó. Revisá tu conexión e intentá de nuevo. Reintentar', '🔴 F16: the drawn all-menus-down block');
  assert.equal(down.querySelector('.empty .btn2').dataset.act, 'menus-retry');
  const nm = CappHome.storeOf(allDown[0]).name;
  const withStore = dom(CappHome.searchHtml(VM({ tab: 'search', q: nm, rows: allDown })));
  assert.deepEqual([...withStore.querySelectorAll('#results > h3, #results > .empty > b')].map((x) => x.textContent), ['Restaurantes', 'No pudimos buscar platos'], 'F16: the directory\'s matches above');
  const one = txt(dom(CappHome.searchHtml(VM({ tab: 'search', q: 'camarones', rows: rowsOf(SC.complete.body, { x_pizza: 'failed', la_musa: 'fresh' }) }))).querySelector('#results'));
  assert.ok(!/No pudimos buscar platos/.test(one), 'F16 premise: one menu answered ⇒ not frame 16');
  const noCity = { ...SC.complete.body.platform }; delete noCity.city_label;
  const home = dom(CappHome.homeHtml(VM({ platform: noCity })));
  assert.equal(txt(home.querySelector('.hsec[aria-label="Todos los restaurantes"] .hd p')), '2 restaurantes', '🔴 F17: «{N} restaurantes», never a bare number');
  assert.equal(txt(dom(CappHome.homeHtml(VM())).querySelector('.hsec[aria-label="Todos los restaurantes"] .hd p')), '2 en San Pedro Sula', 'F17 premise: with a city, as before');
  const empty = dom(CappHome.searchHtml(VM({ tab: 'search' })));
  assert.equal(txt(empty.querySelector('#results')), 'Buscá restaurantes o platos Tus búsquedas recientes van a aparecer aquí.', '🔴 F18: no recents ⇒ the drawn .empty');
  assert.ok(empty.querySelector('#results .empty svg') && !empty.querySelector('#results .empty button'), 'F18: the search icon, no button');
  const rec = dom(CappHome.searchHtml(VM({ tab: 'search', recent: ['pizza'] })));
  assert.equal(rec.querySelector('#results .empty'), null); assert.equal(rec.querySelector('#results h3').textContent, 'Búsquedas recientes');
});
test('S7a-2 frame 15: a held tap whose MENU does not load ⇒ «No pudimos abrir {restaurante}» over Inicio, the row still pressed; «Reintentar» re-fetches and enters; «Cerrar» releases the row', async () => {
  let mode = 'fail';
  const S = bootShell({ envelope: (rid) => (rid === 'la_musa' ? mode : 'ok') });
  await flush();
  const nm = S.q('.rlist .rcard[data-rid="la_musa"]') && CappHome.storeOf({ rid: 'la_musa', entry: SC.complete.body.restaurants.find((r) => r.restaurant_id === 'la_musa'), cfg: {} }).name;
  const before = S.envCalls.filter((r) => r === 'la_musa').length;
  mode = 'hold'; S.click('.rlist .rcard[data-rid="la_musa"]'); await flush();
  assert.ok(S.envCalls.filter((r) => r === 'la_musa').length > before, 'F15: the tap re-fetches the failed menu');
  assert.equal(S.q('#layer .errsheet'), null, '🔴 F15-refetch: no sheet while the re-fetch is in flight (the row pressed)');
  while ((S.pend.la_musa || []).length) { S.pend.la_musa.shift().resolve({ status: 500 }); await flush(); }   // the re-fetch (and its one retry) fails
  mode = 'fail';
  assert.equal(S.q('#layer .errsheet h2') && S.q('#layer .errsheet h2').textContent, `No pudimos abrir ${nm}`, '🔴 F15: the sheet over Inicio');
  assert.equal(S.q('#layer .errsheet p').textContent, 'Su menú no cargó. Revisá tu conexión e intentá de nuevo.');
  assert.deepEqual(S.qa('#layer .errsheet button').map((b) => b.textContent), ['Reintentar', 'Cerrar']);
  assert.ok(S.q('#layer .errsheet .icon.warn'), 'the .warn tint («Sin conexión»\'s)');
  assert.ok(S.q('.rlist .rcard[data-rid="la_musa"]').classList.contains('held'), '🔴 F15-held: the row stays pressed under the sheet');
  assert.equal(S.ui.store(), null);
  S.click('#layer [data-act="menu-close"]'); await flush();
  assert.equal(S.q('#layer .errsheet'), null); assert.ok(!S.q('.rlist .rcard[data-rid="la_musa"]').classList.contains('held'), 'F15: «Cerrar» releases the row');
  S.click('.rlist .rcard[data-rid="la_musa"]'); await flush();
  assert.ok(S.q('#layer .errsheet'), 'premise: the sheet again');
  mode = 'ok'; S.click('#layer [data-act="menu-retry"]'); await flush();
  assert.equal(S.ui.store() && S.ui.store().rid, 'la_musa', '🔴 F15-retry: «Reintentar» re-fetches and enters');
});

// ── G7 member Cuenta (MOCKUP-capp-member-cuenta-APPROVED-2026-10-27: frames 1 / 1b / 2 / 3 / 4a / 4b) — under runtime.signup ──
const G7_RUNTIME = SU_RUNTIME;   // the endpoint set (ENDPOINTS) carries setPromos
const G7_PROFILE = (o = {}) => ({ uid: 'u_ana', name: 'Ana Pérez', phone: '+50496123344', email: 'ana.perez@gmail.com', ...o });
const g7Store = (profile) => { const st = memStorage({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }) }); DA.remember(st, '+50496123344'); if (profile) DA.rememberProfile(st, profile); return st; };
// Codex G7 r1 #4 / r2: the setPromos fake mirrors 3a's REAL platform handler EXACTLY (wip/guest-s3 deb1594b: signup-endpoints.js setPromos +
// scopeOf, signup-core.js setPromos with confirm): the same checks in the same order and the same answers. ASSEMBLY OBLIGATION (train):
// a contract test against that real handler (TRAIN-NEXT-INVENTORY.md). state: 'ok' | 'not_completed' | 'legal_unconfigured' | 'deleted' | 'aborted'
function setPromosHandler(i, state = 'ok') {
  if (state === true) state = 'ok'; if (state === false) state = 'not_completed';
  if (!i || i.method !== 'POST') return [405, { ok: false }];
  let b = null; try { b = JSON.parse(i.body); } catch (_) { b = null; } b = b && typeof b === 'object' ? b : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  // scopeOf: no `context` key ⇒ the forms' path (a known restaurant_id — none here); else EXACTLY context:'platform' and no restaurant_id key
  const scope = !has('context') ? null : b.context === 'platform' && !has('restaurant_id') ? '_platform' : null;
  if (!scope) return [400, { ok: false, reason: 'bad_request' }];
  if (!(i.headers && i.headers['x-firebase-id-token'])) return [401, { ok: false, reason: 'unauthenticated' }];
  if (typeof b.value !== 'boolean') return [400, { ok: false, reason: 'bad_request' }];
  if (state === 'legal_unconfigured' || state === 'not_completed' || state === 'aborted') return [400, { ok: false, reason: state }];
  if (state === 'deleted') return [403, { ok: false, reason: 'deleted' }];
  return [200, { ok: true, value: b.value }];   // the committed value read back
}
function g7Server(promosOk = true) {
  const sent = [];
  const fetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop(); sent.push([ep, i && i.body ? JSON.parse(i.body) : null, i && i.headers ? i.headers['x-firebase-id-token'] : null]);
    const [status, j] = ep === 'setPromos' ? setPromosHandler(i, promosOk) : [200, ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false } : { ok: true }];
    return { status, json: async () => j }; };
  return { fetch, sent };
}
test('G7 setPromos fake (Codex G7 r1 #4): as strict as the real handler — today\'s restaurant_id shape, a tokenless call, a non-boolean value and a GET are refused; the client\'s request passes', async () => {
  const P = (body, headers = { 'x-firebase-id-token': 't' }, method = 'POST') => setPromosHandler({ method, headers, body: JSON.stringify(body) }, true);
  assert.deepEqual(P({ restaurant_id: 'r1', value: true }), [400, { ok: false, reason: 'bad_request' }], '🔴 G7-fake: no context ⇒ bad_request, as the handler without restaurant_id');
  assert.deepEqual(P({ context: 'platform', restaurant_id: null, value: true }), [400, { ok: false, reason: 'bad_request' }], '🔴 G7-fake: both selectors ⇒ bad_request (deb1594b scopeOf: the restaurant_id KEY at all)');
  assert.deepEqual(setPromosHandler({ method: 'POST', headers: { 'x-firebase-id-token': 't' }, body: JSON.stringify({ context: 'platform', value: true }) }, 'deleted'), [403, { ok: false, reason: 'deleted' }], 'a tombstone ⇒ 403, as the handler');
  assert.deepEqual(P({ context: 'platform', value: true }, {}), [401, { ok: false, reason: 'unauthenticated' }], '🔴 G7-fake: no ID token ⇒ unauthenticated');
  assert.deepEqual(P({ context: 'platform', value: 'yes' }), [400, { ok: false, reason: 'bad_request' }], '🔴 G7-fake: a non-boolean value ⇒ bad_request');
  assert.deepEqual(P({ context: 'platform', value: true }, undefined, 'GET'), [405, { ok: false }]);
  const srv = g7Server(), api = require('./capp-signup-api.js').createSignupApi({ endpoints: { setPromos: 'https://ep.test/setPromos' }, fetch: srv.fetch });
  assert.deepEqual(await api.setPromos({ idToken: 'id:u_ana', value: false }), { ok: true, value: false }, '🔴 G7-fake: the client\'s real request is accepted (the value read back)');
  assert.deepEqual(await api.setPromos({ idToken: null, value: false }), { ok: false, reason: 'unauthenticated' }, 'a tokenless client call is refused, as in production');
});
async function g7Boot({ profile = G7_PROFILE({ promos: true }), srv = g7Server(), fbOpts = {}, media = null, runtime = G7_RUNTIME } = {}) {
  const fb = fakeFirebase({ persisted: 'u_ana', ...fbOpts });
  const store = g7Store(profile);
  const S = bootShell({ auth: 'unresolved', storage: store, runtime, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch }, media });
  await flush(); await flush();
  S.click('.tabbar [data-tab="account"]'); await flush();
  return { S, fb, srv, store };
}
const g7Rows = (S) => S.qa('.flow .rows .rowbtn').map((b) => txt(b));
// MOCKUP-capp-notificaciones 2b (owner 11-16): the email + WhatsApp consent switch lives on the «Notificaciones» screen (the ONE Cuenta row)
const toNotifsG7 = async (S) => { S.click('[data-act="sub-notifs"]'); await flush(); await flush(); };
const promosRow = (S) => S.q('[data-row="promos"]'), promosSw = (S) => { const r = promosRow(S); return r && r.querySelector('.switch'); };
test('G7 frame 1 / 4a: the member\'s Cuenta from the cached profile — the initial, name / phone / email on three lines, Pedidos · Notificaciones · Ayuda (2b: ONE row, no «Promociones»), the session group, «v0.1.0»; never the host\'s tab event', async () => {
  const { S } = await g7Boot({ runtime: { ...G7_RUNTIME, supportWhatsapp: '50497952893' } });
  assert.equal(S.events.filter((e) => e[0] === 'tab').length, 0, '🔴 G7-shell: the member\'s Cuenta is the shell\'s (no host event)');
  assert.equal(txt(S.q('.acct-hero .av')), 'A');
  assert.deepEqual([...S.qa('.acct-hero .t > *')].map((x) => x.textContent), ['Ana Pérez', '+504 9612-3344', 'ana.perez@gmail.com'], '🔴 G7-hero: name, phone, email on three lines');
  // owner 11-01: «Pedidos» in scope ⇒ its row first (v6)
  // book-state (PLAN-capp-book-state r0 §3, owner 11-23): the cached-first Cuenta paints before the book is read ⇒ «Direcciones» carries no
  // sub-line while the book LOADS (a KNOWN empty book keeps the approved «Agregá tu dirección» — BOOK-LOAD-4)
  assert.deepEqual(g7Rows(S), ['Pedidos', 'Direcciones', 'Notificaciones Pedidos y ofertas', 'Ayuda', 'Privacidad y términos', 'Cerrar sesión', 'Olvidar este teléfono Cierra tu sesión y deja de recordar tu número'], '🔴 NOTIFS-ONE-ROW: the web member\'s Cuenta — ONE «Notificaciones» row, no «Promociones»');   // + «Direcciones» (C-6a, D-3 r3 DECIDED)
  assert.equal(S.qa('.flow [data-act="sub-notifs"]').length, 1, '🔴 NOTIFS-ONE-ROW: one row'); assert.equal(S.q('.flow [data-act="promos"], .flow [data-row="promos"]'), null, '🔴 NOTIFS-ONE-ROW: the consent is not on the Cuenta');
  assert.equal(S.qa('.flow .rows').length, 2); assert.ok(S.q('.flow .rows.sess'));
  const pref = S.q('.flow').textContent;
  await toNotifsG7(S);
  assert.equal(txt(S.q('.topbar h1')), 'Notificaciones', '🔴 NOTIFS-WEB-SHELL: the web member opens the screen (no push needed)');
  assert.equal(S.q('[data-act="push-pref"]'), null, 'the web ⇒ no phone rows'); assert.equal(S.q('.px-quiet'), null, 'the web ⇒ no permission card');
  assert.equal(promosSw(S).getAttribute('aria-checked'), 'true', '🔴 G7-promos: the cached value'); assert.equal(promosRow(S).getAttribute('aria-disabled'), null);
  S.click('[data-act="notifs-back"]'); await flush(); assert.equal(S.q('.flow').textContent, pref, 'back to the same Cuenta');
  assert.equal(S.q('.flow .credit.ver').textContent, 'v0.1.0', '🔴 G7-version: SYSTEM_VERSION');
  assert.ok(!/recompens/i.test(txt(S.q('.flow'))), 'no rewards row (decision 1)');
});
test('G7 frame 1b: Promociones flips at once and calls setPromos (context platform, the member token); success keeps it and updates the cache; failure reverts + «No se guardó el cambio. Intentá de nuevo.»', async () => {
  const ok = await g7Boot(); await toNotifsG7(ok.S);
  ok.S.click('[data-act="promos"]');
  assert.equal(promosSw(ok.S).getAttribute('aria-checked'), 'false', '🔴 G7-optimistic: the new value at once');
  await flush();
  const call = ok.srv.sent.find((x) => x[0] === 'setPromos');
  assert.deepEqual([call[1], call[2]], [{ context: 'platform', value: false }, TOK('u_ana')], '🔴 G7-setPromos: contract §6 — «Por correo y WhatsApp» writes the SAME consent with the SAME body as G7\'s «Promociones» (setPromos, the 3a-strict fake)');
  assert.equal(ok.srv.sent.filter((x) => x[0] === 'setPromos').length, 1, 'one write'); assert.equal(promosSw(ok.S).getAttribute('aria-checked'), 'false');
  assert.equal(JSON.parse(ok.store.getItem('capp:member_profile')).promos, false, 'the cache follows a confirmed change');
  const bad = await g7Boot({ srv: g7Server(false) }); await toNotifsG7(bad.S);
  bad.S.click('[data-act="promos"]'); await flush();
  assert.equal(promosSw(bad.S).getAttribute('aria-checked'), 'true', '🔴 G7-revert: back to its value');
  assert.equal(bad.S.q('#toast').textContent, 'No se guardó el cambio. Intentá de nuevo.', '🔴 G7-toast');
  assert.equal(JSON.parse(bad.store.getItem('capp:member_profile')).promos, true);
});
test('G7 frame 4b: no served promotions value ⇒ the switch INERT (aria-disabled, the .45); a uid without a cached profile ⇒ the placeholder bars, the rows usable', async () => {
  const noVal = await g7Boot({ runtime: { ...G7_RUNTIME, supportWhatsapp: '50497952893' }, profile: G7_PROFILE() }); await toNotifsG7(noVal.S);
  assert.equal(promosRow(noVal.S).getAttribute('aria-disabled'), 'true', '🔴 G7-inert: no value served ⇒ inert');
  noVal.S.click(promosSw(noVal.S)); await flush();
  assert.equal(noVal.srv.sent.filter((x) => x[0] === 'setPromos').length, 0, 'an inert switch sends nothing');
  const bare = await g7Boot({ runtime: { ...G7_RUNTIME, supportWhatsapp: '50497952893' }, profile: null });
  assert.equal(bare.S.qa('.acct-hero .t .bar').length, 3, '🔴 G7-placeholder: three static bars'); assert.ok(bare.S.q('.acct-hero .av.ph'));
  assert.ok(bare.S.q('[data-act="signout"]') && bare.S.q('[data-act="site-help"]'), 'the rows usable (Ayuda, the session group)');
});
// Codex G7 r1 #3: the promotions consent rides the REAL sign-in — the server's profile.promos (an existing account), or the value a
// successful completeProfile stored (a new one) — into «Listo», the cache and the Cuenta switch; none stored (a legacy account,
// completion 'off') ⇒ the switch stays INERT and a tap sends nothing (contract §5: promos OMITTED when no consent is stored)
async function g7SignIn(verify, { complete } = {}) {
  const fb = fakeFirebase(); const srv = signupServer(verify); const storage = memStorage();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } }); await flush(); await flush();
  await signInViaSheet(S);
  const h = suHost(S);
  if (complete) {
    const em = h.querySelector('#su-email'); em.value = 'ana@gmail.com'; em.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click(h.querySelector('[data-su="email-go"]')); await flush();
    const nm = h.querySelector('#su-name'); nm.value = 'Ana Pérez'; nm.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    for (const id of ['su-terms', ...(complete.promos ? ['su-promos'] : [])]) { const c = h.querySelector('#' + id); c.checked = true; c.dispatchEvent(new S.w.Event('change', { bubbles: true })); await flush(); }
    S.click(h.querySelector('[data-su="save"]')); await flush(); await flush();
  }
  S.click(h.querySelector('[data-su="finish"]')); await flush(); await flush();
  S.click('.tabbar [data-tab="account"]'); await flush(); await toNotifsG7(S);
  const row = promosRow(S), sw = promosSw(S);
  return { S, srv, storage, row, live: !!row && row.getAttribute('aria-disabled') === null, on: sw ? sw.getAttribute('aria-checked') : null };
}
test('G7 Codex r1 #3: an EXISTING account\'s stored consent (verifyOtp profile.promos) reaches the Cuenta — the switch LIVE at the server\'s value, cached', async () => {
  const r = await g7SignIn({ ...ANA, profile: { ...ANA.profile, promos: false } });
  assert.deepEqual([r.live, r.on], [true, 'false'], '🔴 G7-consent: the server\'s value, live');
  assert.equal(JSON.parse(r.storage.getItem('capp:member_profile')).promos, false, '🔴 G7-consent: cached with the profile');
});
test('G7 Codex r1 #3: a NEW account\'s promotions choice, saved by completeProfile, reaches the Cuenta — the switch LIVE at that value', async () => {
  const r = await g7SignIn({ ...ANA, is_new: true, completion: 'needed', profile: null }, { complete: { promos: true } });
  const cp = r.srv.sent.find((x) => x[0] === 'completeProfile');
  assert.equal(cp && cp[1].promos, true, 'premise: the choice was sent');
  assert.deepEqual([r.live, r.on], [true, 'true'], '🔴 G7-consent: the saved choice, live');
  assert.equal(JSON.parse(r.storage.getItem('capp:member_profile')).promos, true);
});
test('G7 Codex r1 #3: a LEGACY account (completion \'off\', no consent stored ⇒ no profile.promos) — the switch INERT and a tap sends nothing (setPromos would answer not_completed)', async () => {
  const r = await g7SignIn({ ...ANA, completion: 'off', profile: { name: 'Ana Pérez', email: 'ana@gmail.com' } });
  assert.equal(r.live, false, '🔴 G7-legacy: no stored consent ⇒ the switch is never live');
  assert.equal(r.on, 'false', '🔴 G7-legacy: settled with no stored consent ⇒ OFF + dimmed (ruling (ii), OWNER-PENDING) — never «ON» without consent');
  r.S.click(promosSw(r.S)); await flush();
  assert.equal(r.srv.sent.filter((x) => x[0] === 'setPromos').length, 0, '🔴 G7-legacy: a tap sends nothing');
});
test('G7 Codex r1 #3 / contract §6: the switch and the cache keep the value setPromos READ BACK from the committed record, not the one sent', async () => {
  const srv = g7Server(); const f0 = srv.fetch;
  srv.fetch = async (u, i) => (u.split('?')[0].endsWith('/setPromos') ? (srv.sent.push(['setPromos', JSON.parse(i.body), i.headers['x-firebase-id-token']]), { status: 200, json: async () => ({ ok: true, value: true }) }) : f0(u, i));
  const r = await g7Boot({ srv }); await toNotifsG7(r.S);
  r.S.click('[data-act="promos"]'); await flush(); await flush();
  assert.equal(srv.sent.find((x) => x[0] === 'setPromos')[1].value, false, 'premise: the tap sent «off»');
  assert.equal(promosSw(r.S).getAttribute('aria-checked'), 'true', '🔴 G7-readback: the committed value wins');
  assert.equal(JSON.parse(r.store.getItem('capp:member_profile')).promos, true, '🔴 G7-readback: cached as committed');
});
// Codex G7 r1 #2 (P1 privacy) + #5, advisor ruling 2026-10-31: a cached profile is SHOWN only once the SDK's first auth state names
// its uid (local persistence restore, no network wait); until then neutral placeholders at the reserved 78 px (ruling A — no reflow);
// a mismatch or a guest PURGES that cache. Once the SDK says member U (U's mark), U's cache is shown at once, independent of the ID
// token; the switch is live only once the member is applied. Ruling (ii), OWNER-PENDING: a SETTLED member with no stored consent ⇒
// the switch OFF + dimmed (never «ON» without consent); while loading it keeps frame 4b's ON-dimmed placeholder.
const anaText = (S) => /Ana|ana\.perez|9612/.test(S.q('#app') ? S.q('#app').textContent : '');
test('G7 decision 7 / Codex r1 #2: while the session RESOLVES, a profile on this device draws the member GEOMETRY with neutral placeholders — never its name, phone or email; none ⇒ the guest\'s', async () => {
  const fb = fakeFirebase({ persisted: 'u_ana' });
  const S = bootShell({ auth: 'unresolved', storage: g7Store(G7_PROFILE({ promos: true })), runtime: G7_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: g7Server().fetch } });
  S.click('.tabbar [data-tab="account"]');
  assert.equal(S.qa('.acct-hero .t .bar').length, 3, '🔴 G7-privacy: the member geometry, as placeholders, before the SDK answers');
  assert.equal(anaText(S), false, '🔴 G7-privacy: no cached personal data before the SDK names the uid');
  assert.ok(g7Rows(S).some((r) => r.startsWith('Notificaciones')), 'the member geometry includes the ONE «Notificaciones» row (2b)');
  S.click('[data-act="sub-notifs"]'); assert.equal(S.q('[data-row="promos"]'), null, '🔴 NOTIFS-PENDING: before the SDK names the member, the row opens nothing (the consent is the applied member\'s only)');
  await flush(); await flush();
  assert.equal(S.q('.acct-hero .t b') && S.q('.acct-hero .t b').textContent, 'Ana Pérez', 'the SDK named u_ana ⇒ her cached profile');
  const G = bootShell({ auth: 'unresolved', storage: memStorage(), runtime: G7_RUNTIME, mountExtra: { loadSdk: fakeFirebase({}).loadSdk, signupFetch: g7Server().fetch } });
  G.click('.tabbar [data-tab="account"]');
  assert.equal(G.q('.acct-hero'), null); assert.ok(G.q('.guestcard'), 'no profile ⇒ the guest\'s geometry');
});
test('G7 Codex r1 #2: ANOTHER account restores on this device — the previous account\'s cached profile is never shown and is purged', async () => {
  const st = memStorage({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_bob' }) }); DA.rememberProfile(st, G7_PROFILE({ promos: true }));
  const S = bootShell({ auth: 'unresolved', storage: st, runtime: G7_RUNTIME, mountExtra: { loadSdk: fakeFirebase({ persisted: 'u_bob' }).loadSdk, signupFetch: g7Server().fetch } });
  S.click('.tabbar [data-tab="account"]');
  assert.equal(anaText(S), false, '🔴 G7-privacy: not before the SDK answers');
  await flush(); await flush();
  assert.equal(anaText(S), false, '🔴 G7-privacy: not after another uid restored');
  assert.equal(st.getItem('capp:member_profile'), null, '🔴 G7-privacy: the mismatched cache is purged');
});
test('G7 Codex r1 #2: a SIGNED-OUT device — the cached profile is never shown; the guest\'s Cuenta once the SDK answers; the cache purged', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const S = bootShell({ auth: 'unresolved', storage: st, runtime: G7_RUNTIME, mountExtra: { loadSdk: fakeFirebase({ persisted: null }).loadSdk, signupFetch: g7Server().fetch } });
  S.click('.tabbar [data-tab="account"]');
  assert.equal(anaText(S), false, '🔴 G7-privacy: not before the SDK answers');
  await flush(); await flush();
  assert.ok(S.q('.guestcard'), 'the guest\'s Cuenta'); assert.equal(anaText(S), false);
  assert.equal(st.getItem('capp:member_profile'), null, '🔴 G7-privacy: purged on a confirmed guest');
});
test('G7 Codex r1 #5: auth says member, the ID token still pending — the Cuenta draws the member\'s cached profile at once (never the guest card), the switch live once the member is applied', async () => {
  const hold = { on: true, q: [] };
  const fb = fakeFirebase({ persisted: 'u_ana', hold });
  const S = bootShell({ auth: 'unresolved', storage: g7Store(G7_PROFILE({ promos: true })), runtime: G7_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: g7Server().fetch } });
  await flush(); await flush();
  assert.ok(hold.q.length > 0, 'premise: the token read is pending');
  S.click('.tabbar [data-tab="account"]'); await flush();
  assert.equal(S.q('.guestcard'), null, '🔴 G7-pending: never the guest card for a member whose token is pending');
  assert.equal(S.q('.acct-hero .t b') && S.q('.acct-hero .t b').textContent, 'Ana Pérez', '🔴 G7-pending: the uid-validated cache at once');
  // g7-25 (advisor 11-28): her cached consent is not hers to claim until she is applied — the row says nothing of offers before
  assert.ok(!/ofertas/.test(txt(S.q('.flow [data-act="sub-notifs"]'))), '🔴 G7-applied: the switch waits for the applied member (no offers on its row before)');
  S.click('[data-act="sub-notifs"]'); await flush(); assert.equal(S.q('[data-row="promos"]'), null, 'the consent waits for the applied member (the screen does not open)');
  const hero0 = S.q('.acct-hero');
  hold.on = false; hold.q.splice(0).forEach((f) => f()); await flush(); await flush();
  assert.equal(S.q('.guestcard'), null); assert.equal(S.q('.acct-hero .t b').textContent, 'Ana Pérez');
  await toNotifsG7(S); assert.equal(promosRow(S).getAttribute('aria-disabled'), null, '🔴 G7-pending: live once applied');
  S.click('[data-act="notifs-back"]'); await flush();
  assert.ok(hero0, 'the member geometry throughout');
});
test('G7 frame 3: «Cerrar sesión» — no confirmation; the guest\'s Cuenta at once; the profile cache cleared on the confirmed sign-out; the device marker KEPT', async () => {
  const { S, fb, store } = await g7Boot();
  S.click('[data-act="signout"]');
  // r3 (owner 11-19) re-pointed: at once = the quiet overlay (her Cuenta covered); the guest's Cuenta is the restarted app's
  assert.ok(S.q('#swap'), '🔴 G7-signout: her Cuenta covered at once'); assert.equal(S.q('#layer .errsheet'), null, 'no confirmation');
  await flush(); await flush();
  assert.equal(fb.calls.out, 1); assert.equal(store.getItem('capp:member_profile'), null, 'no personal data stays on show');
  assert.ok(store.getItem('capp:device_account'), '🔴 G7-marker: an ordinary sign-out keeps the device marker');
  const { S: F } = await relaunch(store, null);
  try { F.click('.tabbar [data-tab="account"]'); await flush(); assert.ok(F.q('.guestcard'), '🔴 G7-signout: the guest\'s Cuenta (the restarted app)'); } finally { F.w.close(); }
  S.w.close();
});
test('G7 frame 2: «Olvidar este teléfono» asks first («¿Olvidar este teléfono?» + the body, [Olvidar este teléfono][Cancelar]); Cancelar changes nothing; confirming forgets the marker and signs out', async () => {
  const { S, fb, store } = await g7Boot();
  S.click('[data-act="forget"]');
  assert.equal(S.q('#layer .errsheet h2') && S.q('#layer .errsheet h2').textContent, '¿Olvidar este teléfono?', '🔴 G7-forget-sheet');
  assert.equal(S.q('#layer .errsheet p').textContent, 'Cerramos tu sesión y este teléfono deja de recordar tu número: la próxima vez lo escribís de nuevo. Tu cuenta y tus pedidos no se borran.');
  assert.deepEqual(S.qa('#layer .errsheet button').map((b) => b.textContent), ['Olvidar este teléfono', 'Cancelar']); assert.ok(S.q('#layer .errsheet .icon.calm'));
  S.click('#layer [data-act="lclose"]'); await flush();
  assert.equal(S.q('#layer .errsheet'), null); assert.equal(fb.calls.out, 0); assert.ok(store.getItem('capp:device_account'), 'Cancelar keeps everything');
  S.click('[data-act="forget"]'); S.click('#layer [data-act="forget-confirm"]'); await flush();
  await flush();
  assert.equal(store.getItem('capp:device_account'), null, '🔴 G7-forget: the device marker removed'); assert.equal(fb.calls.out, 1);
  // r3 re-pointed: the guest's Cuenta is the restarted app's (here: the overlay)
  assert.ok(S.q('#swap'), 'her Cuenta covered'); S.w.close();
  const { S: F } = await relaunch(store, null);
  try { F.click('.tabbar [data-tab="account"]'); await flush(); assert.ok(F.q('.guestcard'), 'the guest\'s Cuenta (the restarted app)'); } finally { F.w.close(); }
});
test('G7 a REJECTED sign-out restores the member (nothing pretends to be signed out)', async () => {
  const { S, fb } = await g7Boot({ fbOpts: { failSignOut: 1 } });
  S.click('[data-act="signout"]'); await flush(); await flush();
  assert.equal(fb.calls.out, 1); assert.equal(S.q('.acct-hero .t b') && S.q('.acct-hero .t b').textContent, 'Ana Pérez', '🔴 G7-reject: still the member');
  // the Cuenta alone cannot tell (it reads the cache of the uid auth names): the SESSION is the member's again — checkout included
  assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', '🔴 G7-reject: the member is restored, not only drawn');
});
test('G7 flag absent: without runtime.signup a member\'s Cuenta stays the HOST\'s tab event, as before', async () => {
  const S = bootShell({ auth: 'member', runtime: { ...RUNTIME, guestCardOnly: true } }); await flush();
  S.click('.tabbar [data-tab="account"]'); await flush();
  assert.deepEqual(S.events.filter((e) => e[0] === 'tab').pop(), ['tab', { tab: 'account' }]); assert.equal(S.q('.acct-hero'), null);
});

test('Part B (b) in the shell: runtime.intlPhone reaches the sign-in sheet (the .cc button); absent ⇒ the «+504» span', async () => {
  const on = bootShell({ auth: 'unresolved', runtime: { ...SU_RUNTIME, intlPhone: true }, mountExtra: { loadSdk: fakeFirebase({}).loadSdk, signupFetch: signupServer(ANA).fetch } });
  await flush(); await flush(); on.click('.tabbar [data-tab="account"]'); await flush(); on.click('.guestcard .primary'); await flush();
  assert.ok(suHost(on).querySelector('.phonerow button.cc'), '🔴 SP-shell: the flag reaches the sheet');
  const off = bootShell({ auth: 'unresolved', runtime: SU_RUNTIME, mountExtra: { loadSdk: fakeFirebase({}).loadSdk, signupFetch: signupServer(ANA).fetch } });
  await flush(); await flush(); off.click('.tabbar [data-tab="account"]'); await flush(); off.click('.guestcard .primary'); await flush();
  assert.equal(suHost(off).querySelector('.phonerow button.cc'), null); assert.ok(suHost(off).querySelector('.phonerow span.cc'));
});


// ── PLAN-capp-desktop-website r2 D-2: the APPROVED v6 desktop switched on — ONE breakpoint (≥ 1024 px, capp-view.js) read
// SYNCHRONOUSLY at mount, the v6 view-conditional DOM (the store's deskcart aside, the checkout's col-b = «Tu pedido»), the cart
// aside kept in sync, state preserved across a resize, the phone below the breakpoint unchanged, and «Pedidos» (no orders screen
// exists) offered nowhere. The viewport is a controllable matchMedia installed before the REAL shell mounts.
function fakeMedia(desk) {
  const subs = new Set(); let cur = desk;
  const mql = (q) => ({ media: q, get matches() { return /min-width:\s*1024px/.test(q) ? cur : false; }, addEventListener: (t, f) => { if (t === 'change') subs.add(f); }, removeEventListener: (t, f) => subs.delete(f) });
  return { matchMedia: mql, set(v) { if (v === cur) return; cur = v; for (const f of [...subs]) f({ matches: v }); }, subs };
}
const DESK_SETTLE = 300;   // > the view's resize debounce
async function deskStore(desk, items = 1) {
  const media = fakeMedia(desk);
  const S = bootShell({ media }); await flush();
  S.click('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"]'); await flush();   // the desk: «Todos» is the D-3 r3 grid (.rgrid); the phone: .rlist
  const ui = S.ui.store().ui;
  const plain = ui.menu.dishes.filter((d) => !d.launcher && !d.variantOf);
  for (let i = 0; i < items; i++) S.click(`.qty-add-btn[data-id="${plain[i].key}"]`);
  await flush();
  return { S, ui, media, plain };
}
const pedidoCount = (S) => S.qa('section[aria-label="Resumen del pedido"]').length;

test('D-2 view: ONE breakpoint (≥1024) read synchronously; a crossing notifies once after the debounce; no matchMedia ⇒ phone', async () => {
  const CappView = require('./capp-view.js');
  assert.equal(CappView.BREAKPOINT, 1024); assert.equal(CappView.QUERY, '(min-width: 1024px)');
  // the view's timers are the virtual clock, as the shell hands it its ONE timers (capp-shell-ui.js createView(win, { timers: T }))
  const vc = createClock(T0), m = fakeMedia(true), v = CappView.createView({ matchMedia: m.matchMedia }, { timers: vc });
  assert.equal(v.desk(), true, 'synchronous at creation');
  const seen = []; v.subscribe((d) => seen.push(d));
  m.set(false); m.set(true); m.set(false); await vc.flush(DESK_SETTLE);
  assert.deepEqual(seen, [false], 'a burst of crossings settles to ONE notification with the final value');
  assert.equal(v.desk(), false);
  assert.equal(CappView.createView({}).desk(), false, 'no matchMedia ⇒ the phone layout');
  v.destroy(); assert.equal(m.subs.size, 0, 'destroy unsubscribes');
});

test('D-2 mount: the desktop class is on #app BEFORE the first paint returns (no pop-in); the phone never gets it', () => {
  const D = bootShell({ media: fakeMedia(true) });
  assert.ok(D.q('#app').classList.contains('desk'), '🔴 desk not set synchronously at mount');
  assert.ok(D.q('.desknav'), 'the v6 desknav is in the first paint');
  const P = bootShell({ media: fakeMedia(false) });
  assert.equal(P.q('#app').classList.contains('desk'), false);
});

test('D-2 store (v6 :1628): desktop ⇒ the deskcart aside inside storewrap, no close button; an item edit refreshes it (v6 syncPill :1726); phone ⇒ no aside', async () => {
  const { S, ui, plain } = await deskStore(true, 1);
  const aside = S.q('.storewrap > aside.deskcart[aria-label="Tu pedido"]');
  assert.ok(aside, '🔴 no deskcart aside on the desktop store');
  assert.equal(aside.querySelector('[data-act="cartclose"]'), null, 'the aside has no close button (v6 cartInner(rid, true))');
  assert.equal(aside.querySelectorAll('.cline').length, 1);
  S.click(`.qty-add-btn[data-id="${plain[1].key}"]`);
  assert.equal(S.q('.deskcart').querySelectorAll('.cline').length, 2, '🔴 an item edit must refresh the aside (syncPill)');
  assert.equal(ui.cart.count(), 2);
  assert.ok(S.q('.deskcart [data-act="checkout"]'), 'the aside carries «Ir al checkout»');
  // the path where ONLY syncPill updates (no full render): the dish sheet stays open while its quantity changes
  S.click(`.txtbtn[data-id="${plain[0].key}"]`); assert.ok(ui.state.open, 'premise: the dish sheet is open');
  S.click('#detail-modal .detail-step-btn[data-delta="1"]');
  assert.equal(ui.cart.count(), 3, 'premise: the sheet\'s + added one'); assert.ok(ui.state.open, 'premise: the sheet stayed open (no re-render)');
  assert.equal(S.q('.deskcart .cline .cstep span').textContent, '2', '🔴 the dish sheet\'s edit must refresh the aside (syncPill)');
  const P = await deskStore(false, 1);
  assert.equal(P.S.q('.deskcart'), null, 'the phone store has no aside');
});

test('D-2 checkout (v6 :1886-1887): desktop ⇒ col-b = «Tu pedido» (MOVED, once), col-a without it; phone ⇒ no col-b, «Tu pedido» once in col-a', async () => {
  const { S, ui } = await deskStore(true, 1);
  S.click('.deskcart [data-act="checkout"]'); await flush();
  assert.equal(ui.state.screen, 'checkout');
  assert.ok(S.q('.flow > .col-b > section[aria-label="Resumen del pedido"]'), '🔴 desktop: «Tu pedido» in col-b');
  assert.equal(S.q('.col-a section[aria-label="Resumen del pedido"]'), null, 'not also in col-a');
  assert.equal(pedidoCount(S), 1, '🔴 «Tu pedido» exactly once (moved, never duplicated)');
  const P = await deskStore(false, 1);
  P.S.click('#cart-bar'); P.S.click('[data-act="checkout"]'); await flush();
  assert.equal(P.S.q('.col-b'), null, 'phone: no col-b');
  assert.ok(P.S.q('.col-a section[aria-label="Resumen del pedido"]')); assert.equal(pedidoCount(P.S), 1);
});

test('D-2 resize: crossing the breakpoint re-renders the view and PRESERVES state — the cart, the screen, a typed field', async () => {
  const { S, ui, media } = await deskStore(true, 2);
  media.set(false); await flush(DESK_SETTLE);
  assert.equal(S.q('#app').classList.contains('desk'), false); assert.equal(S.q('.deskcart'), null, 'phone: the aside is gone');
  assert.equal(ui.cart.count(), 2, '🔴 the cart survives the crossing'); assert.ok(S.q('#cart-bar'));
  media.set(true); await flush(DESK_SETTLE);
  assert.equal(S.q('.deskcart').querySelectorAll('.cline').length, 2, 'desktop again: the aside with both lines');
  S.click('.deskcart [data-act="checkout"]'); await flush();
  const nm = S.q('#flow input[type="text"], #flow input:not([type])');
  assert.ok(nm, 'premise: a text field on the checkout');
  nm.value = 'Ana Prueba'; nm.dispatchEvent(new S.w.Event('input', { bubbles: true }));
  const id = nm.id;
  media.set(false); await flush(DESK_SETTLE);
  assert.equal(ui.state.screen, 'checkout', 'still on the checkout'); assert.equal(S.q('.col-b'), null);
  assert.equal(id ? S.q('#' + id).value : S.q('#flow input').value, 'Ana Prueba', '🔴 a typed field survives the crossing');
  assert.equal(pedidoCount(S), 1);
});

test('D-2 no-regression: below the breakpoint the store and the checkout are BYTE-IDENTICAL to a shell with no viewport signal at all', async () => {
  const run = async (media) => {
    const S = bootShell(media ? { media } : {}); await flush();
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const ui = S.ui.store().ui; S.click(`.qty-add-btn[data-id="${ui.menu.dishes.find((d) => !d.launcher && !d.variantOf).key}"]`); await flush();
    const store = S.q('#app').innerHTML; S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
    return { store, checkout: S.q('#app').innerHTML, cls: S.q('#app').className };
  };
  const a = await run(fakeMedia(false)), b = await run(null);
  assert.equal(a.store, b.store, '🔴 the phone store changed'); assert.equal(a.checkout, b.checkout, '🔴 the phone checkout changed'); assert.equal(a.cls, b.cls);
});

// owner 2026-11-01 reversed the D-2 suppression: «Pedidos» is in launch scope — every v6 entry point reaches it, and each one WORKS
test('Pedidos (owner 11-01): every entry point — tabbar / desknav, the guest card row, the member Cuenta row — opens the «Pedidos» screen, desktop AND phone', async () => {
  for (const desk of [true, false]) {
    const H = bootShell({ media: fakeMedia(desk), runtime: { ...RUNTIME, guestCardOnly: true } }); await flush();
    const nav = desk ? '.desknav [data-tab="orders"]' : '.tabbar [data-tab="orders"]';
    assert.ok(H.q(nav), `🔴 home (${desk ? 'desktop' : 'phone'}): the orders control`);
    H.click(nav); await flush(); assert.equal(txt(H.q('.pagehead h1')), 'Pedidos', `🔴 ${desk ? 'desknav' : 'tabbar'} ⇒ Pedidos`);
    H.click(desk ? '.desknav [data-tab="account"]' : '.tabbar [data-tab="account"]'); await flush();
    assert.ok(H.q('.guestcard'), 'premise: the guest card');
    H.click('.rows .rowbtn[data-tab="orders"]'); await flush(); assert.equal(txt(H.q('.pagehead h1')), 'Pedidos', '🔴 the guest card row ⇒ Pedidos');
    const { S } = await g7Boot({ media: fakeMedia(desk) });
    assert.ok(S.q('.acct-hero'), 'premise: the member Cuenta');
    S.click('.rows .rowbtn[data-tab="orders"]'); await flush(); assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 the member row ⇒ Pedidos');
  }
});

test('D-2 the signup surface follows the breakpoint (its .app host carries desk too, both ways)', async () => {
  const media = fakeMedia(true);
  const { S } = await g7Boot({ media });
  const host = S.q('#su-host'); assert.ok(host, 'premise: the signup host exists (runtime.signup)');
  assert.ok(host.classList.contains('desk'), '🔴 the signup host misses desk');
  media.set(false); await flush(DESK_SETTLE);
  assert.equal(host.classList.contains('desk'), false);
});

// ── Codex D-2 r1 (3 P2s) ──
test('D-2 r1 #1: desktop → phone with an ASIDE control focused ⇒ focus moves to the visible phone equivalent (the cart bar) and the menu scroll is kept; phone → desktop with the cart bar focused ⇒ focus moves into the aside', async () => {
  const { S, media } = await deskStore(true, 2);
  const plus = S.q('.deskcart .cstep button[data-rev="1"]'); assert.ok(plus, 'premise: an aside stepper'); plus.focus();
  assert.equal(S.w.document.activeElement, plus, 'premise: focused');
  S.q('#scroller').scrollTop = 300;
  media.set(false); await flush(DESK_SETTLE);
  assert.equal(S.q('.deskcart'), null, 'premise: the phone view');
  assert.equal(S.w.document.activeElement, S.q('#cart-bar'), '🔴 r1 #1: focus dropped to BODY instead of the visible cart bar');
  assert.equal(S.q('#scroller').scrollTop, 300, '🔴 r1 #1: the menu scroll was reset');
  media.set(true); await flush(DESK_SETTLE);
  assert.ok(S.q('.deskcart').contains(S.w.document.activeElement), '🔴 r1 #1: from the (now hidden) cart bar, focus moves into the aside');
  assert.equal(S.q('#scroller').scrollTop, 300);
});

test('D-2 r1 #2: the aside «Editar» returns focus to THAT aside control when the dish sheet closes (never the hidden cart bar)', async () => {
  const { S, ui } = await deskStore(true, 0);
  const dressed = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && ui.menu.extrasFor(d.key).length);
  assert.ok(dressed, 'premise: a dish with extras (its cart line is editable)');
  ui.cart.add(dressed.key, [], 1); ui.render();
  const ed = S.q(`.deskcart [data-act="edit"][data-key="${dressed.key}"]`); assert.ok(ed, 'premise: the aside line «Editar»');
  ed.focus(); S.click(ed); await flush();
  assert.ok(ui.state.open, 'premise: the dish sheet opened for editing');
  S.click('#detail-overlay'); await flush();
  assert.equal(ui.state.open, null, 'premise: closed');
  const back = S.w.document.activeElement;
  assert.ok(back && S.q('.deskcart') && S.q('.deskcart').contains(back) && back.dataset.act === 'edit' && back.dataset.key === dressed.key, `🔴 r1 #2: focus returned to ${back && (back.id || back.className || back.tagName)} instead of the aside «Editar»`);
});

test('D-2 r1 #3: browse-only ⇒ the ASIDE\'s ordering controls are disabled like the cart sheet\'s (ONE selector source), also after a syncPill refresh', async () => {
  const media = fakeMedia(true);
  const S = bootShell({ envelope: 'hold', storage: memStorage(storedMenu('x_pizza')), media }); await flush();
  S.click('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"]'); await flush();
  const ui = S.ui.store().ui; assert.equal(ui.orderable(), false, 'premise: browse-only (a stored, unverified menu)');
  ui.cart.add(ui.menu.dishes.find((d) => !d.launcher && !d.variantOf).key, [], 1); ui.render();   // a cart carried from an earlier visit
  const ctl = S.qa('.deskcart .cstep button, .deskcart [data-act="checkout"]');
  assert.ok(ctl.length >= 3, 'premise: the aside shows a line and its checkout');
  assert.ok(ctl.every((b) => b.disabled && b.getAttribute('aria-disabled') === 'true'), `🔴 r1 #3: enabled aside controls in browse-only: ${ctl.filter((b) => !b.disabled).map((b) => b.dataset.act + (b.dataset.rev || '')).join(', ')}`);
  S.click(`.txtbtn[data-id="${ui.cart.lines()[0].key}"]`); await flush();
  const after = S.qa('.deskcart .cstep button, .deskcart [data-act="checkout"]');
  assert.ok(after.every((b) => b.disabled), '🔴 r1 #3: a re-rendered aside re-enabled its controls');
});


// ── PLAN-capp-desktop-D4a-routing r2 (APPROVED, Phase 1 = URL REFLECTION): the URL follows the screen by replaceState (the sentinel
// state and the search kept), cold-link / reload hydration through the shared non-placement entry, a payment return always owns
// the boot, unverified ≠ absent, one hydration generation. The REAL shell, a real jsdom URL; routing on = the web boot's flag.
const routeShell = (path, x = {}) => bootShell({ ...x, url: `https://app.test${path}${x.search || ''}`, mountExtra: { ...(x.mountExtra || {}), routing: true } });
const where = (S) => S.w.location.pathname;
const anyDish = (rid = 'x_pizza') => CappMenu.adaptMenu(PROV[rid].envelope).dishes.find((d) => !d.launcher && !d.variantOf);
const cartOf = (rid, key, qty = 1) => ({ [`capp:${rid}:cart`]: JSON.stringify({ v: 2, lines: [{ key, qty, ex: [{}], added: 1 }], rid, mode: 'delivery', cart_gen: 'g_c' }) });

test('D-4a reflection: every screen change REPLACES the pathname — the sentinel state, history.length and the search untouched', async () => {
  const S = routeShell('/', { search: '?utm=a', runtime: { ...RUNTIME, guestCardOnly: true } }); await flush();   // Cuenta is the shell's
  const len0 = S.w.history.length, st0 = JSON.stringify(S.w.history.state);
  assert.equal(where(S), '/');
  S.click('.tabbar [data-tab="search"]'); await flush(); assert.equal(where(S), '/buscar', '🔴 the URL does not follow Buscar');
  S.click('.tabbar [data-tab="account"]'); await flush(); assert.equal(where(S), '/cuenta');
  S.click('.tabbar [data-tab="home"]'); await flush(); assert.equal(where(S), '/');
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); assert.equal(where(S), '/r/x_pizza');
  const ui = S.ui.store().ui, d = ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  S.click(`.txtbtn[data-id="${d.key}"]`); await flush(); assert.equal(where(S), `/r/x_pizza/plato/${encodeURIComponent(d.key)}`);
  S.click('#detail-overlay'); await flush(); assert.equal(where(S), '/r/x_pizza');
  S.click(`.qty-add-btn[data-id="${d.key}"]`); S.click('#cart-bar'); await flush(); assert.equal(where(S), '/r/x_pizza/pedido');
  S.click('[data-act="checkout"]'); await flush(); assert.equal(where(S), '/r/x_pizza/pago');
  assert.equal(S.w.location.search, '?utm=a', '🔴 the search must survive every reflection');
  assert.equal(S.w.history.length, len0, '🔴 reflection must never add history entries');
  assert.equal(JSON.stringify(S.w.history.state), st0, 'the sentinel state is kept');
});

test('D-4a sentinel unchanged: a device Back runs ONE in-app back; a BLOCKED back («Enviando…») changes nothing and the URL keeps the locked path', async () => {
  const S = routeShell('/'); await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  const ui = S.ui.store().ui, d = ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  S.click(`.qty-add-btn[data-id="${d.key}"]`); S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
  ui.state.screen = 'sending'; ui.render(); await flush();
  S.w.history.back(); await flush(); await flush();   // a REAL device Back: the browser leaves the sentinel, popstate fires
  assert.equal(ui.state.screen, 'sending', 'premise: blocked — nothing changed');
  assert.equal(where(S), '/r/x_pizza/pago', '🔴 a blocked back must leave the URL on the locked screen');
  assert.equal(JSON.stringify(S.w.history.state), '{"capp_shell":1}', 'the sentinel re-armed');
  ui.state.screen = 'checkout'; ui.render(); await flush();
  S.w.history.back(); await flush(); await flush();   // unblocked: ONE in-app back (checkout ⇒ the cart, as today)
  assert.notEqual(ui.state.screen, 'checkout', 'one in-app back ran'); assert.equal(where(S), '/r/x_pizza/pedido');
});

test('D-4a precedence: a payment RETURN owns the boot — the owner store resolves it, the deep-linked store is never entered; persisted ⇒ the boot strips the query, memory ⇒ the query survives every reflection', async () => {
  const t0 = T0, ret = `?pay=cancel&order=${ORDER}&t=pt_9`;
  const recs = () => ({ ...frozenCart(), 'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_1', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, dispatched: 1, cart_gen: 'g_1', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }) });
  const apiFetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, state: 'pending' }) });
  // the deep-linked store is READY first (its menu answers) while the owner's menu is held: only the precedence rule keeps it out
  const ownerLate = (rid) => (rid === 'x_pizza' ? 'hold' : 'ok');
  const P = routeShell('/r/la_musa/pago', { storage: owned(recs()), search: ret, apiFetch, envelope: ownerLate }); await flush(); await flush();
  assert.ok(!P.ui.store() || P.ui.store().rid !== 'la_musa', '🔴 the deep-linked store was entered while a return owns the boot');
  P.release('x_pizza'); await flush(); await flush();
  assert.equal(P.ui.store() && P.ui.store().rid, 'x_pizza', '🔴 the return owner handles the boot (never the deep-linked store)');
  assert.equal(P.w.location.search, '', 'persisted ⇒ the boot (not the router) stripped the query');
  const st = owned(recs()), real = st.setItem; st.setItem = (k, v) => { if (k === 'capp:return') throw new Error('quota'); real(k, v); };
  const M = routeShell('/r/la_musa/pago', { storage: st, search: ret, apiFetch }); await flush(); await flush();
  assert.equal(M.ui.store() && M.ui.store().rid, 'x_pizza', 'memory mode: still the owner');
  assert.equal(M.w.location.search, ret, '🔴 memory mode: the return query is the ONLY evidence — it must survive the reflections');
});

test('D-4a cold entry: /r/{rid} ⇒ that store; /pedido ⇒ the cart; /pago ⇒ the checkout through the tap path; the URL kept', async () => {
  const d = anyDish();
  const A = routeShell('/r/x_pizza'); await flush(); await flush();
  assert.equal(A.ui.store() && A.ui.store().rid, 'x_pizza', '🔴 a cold store link must enter that store'); assert.equal(where(A), '/r/x_pizza');
  const B = routeShell('/r/x_pizza/pedido', { storage: owned(cartOf('x_pizza', d.key)) }); await flush(); await flush();
  assert.equal(B.ui.store().ui.state.layerKind, 'cart', '🔴 /pedido opens the cart'); assert.equal(where(B), '/r/x_pizza/pedido');
  const C = routeShell('/r/x_pizza/pago', { storage: owned(cartOf('x_pizza', d.key)) }); await flush(); await flush();
  assert.equal(C.ui.store().ui.state.screen, 'checkout', '🔴 /pago opens the checkout'); assert.equal(where(C), '/r/x_pizza/pago');
  const E = routeShell('/r/x_pizza/pago'); await flush(); await flush();
  assert.equal(E.ui.store().ui.state.screen, 'store', 'an empty cart ⇒ the store'); assert.equal(where(E), '/r/x_pizza');
});

test('D-4a cold /pago under a LOCK: the lock is checked FIRST and resolved by status only — frozen ⇒ «Necesitamos revisar», a live card send ⇒ its status poll — ZERO sends', async () => {
  const sends = [];
  const F = routeShell('/r/x_pizza/pago', { storage: owned(frozenCart()), fetchLog: sends }); await flush(); await flush();
  assert.equal(F.ui.store().ui.state.screen, 'store', 'no checkout over a lock');
  assert.match(txt(F.q('#layer')), /Necesitamos revisar tu pedido/, '🔴 a frozen cart ⇒ the recovery sheet');
  const t0 = T0, polls = [];
  const live = { ...frozenCart(), 'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_1', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, pay_pending: true, dispatched: 1, cart_gen: 'g_1', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }) };
  const apiFetch = async (u) => { polls.push(u.split('?')[0]); return { status: 200, ok: true, json: async () => ({ ok: true, state: 'pending' }) }; };
  const L = routeShell('/r/x_pizza/pago', { storage: owned(live), apiFetch }); await flush(); await flush();
  assert.ok(polls.length >= 1 && polls.every((u) => u === '/x/s'), `🔴 only status reads (${polls.join(',')})`);
  assert.equal(L.ui.store().ui.state.screen, 'store'); assert.ok(L.q('#layer .errsheet'), 'a held sheet, never the checkout');
  assert.deepEqual(sends.filter((x) => /createOrder|chargeOnlineOrder|\/x\/c|\/x\/p/.test(String(x))), [], '🔴 zero sends');
});

test('D-4a cold dish: resolved against the VERIFIED FRESH body — waits on a presentation body, opens on the fresh one; absent from the fresh body ⇒ the store', async () => {
  const d = anyDish();
  const W = routeShell(`/r/x_pizza/plato/${encodeURIComponent(d.key)}`, { envelope: 'hold', storage: owned(storedMenu('x_pizza')) }); await flush(); await flush();
  const ui = W.ui.store() && W.ui.store().ui;
  assert.ok(ui, 'premise: the store mounts on its stored (presentation) menu');
  assert.equal(ui.state.open, null, '🔴 never opened on the unverified presentation body');
  W.release('x_pizza'); await flush(); await flush();
  assert.ok(W.ui.store().ui.state.open, '🔴 the fresh body confirmed the dish ⇒ its sheet opens');
  assert.equal(where(W), `/r/x_pizza/plato/${encodeURIComponent(d.key)}`);
  const N = routeShell('/r/x_pizza/plato/no_such_dish'); await flush(); await flush();
  assert.equal(N.ui.store().ui.state.open, null); assert.equal(where(N), '/r/x_pizza', '🔴 absent from the fresh body ⇒ the store, URL replaced');
});

test('D-4a unverified ≠ absent: offline / 503 / partial keep the link PENDING (URL kept, nothing entered); only a fresh COMPLETE directory without the store ⇒ silent Inicio', async () => {
  for (const sc of ['unavailable_503', 'partial_unavailable']) {
    const S = routeShell('/r/la_musa', { dirScript: [sc] }); await flush(); await flush();
    assert.equal(S.ui.store(), null, `${sc}: nothing entered`); assert.equal(where(S), '/r/la_musa', `🔴 ${sc}: unverified must keep the requested route`);
  }
  const G = routeShell('/r/la_musa', { dirScript: ['tombstone'] }); await flush(); await flush();
  assert.equal(G.ui.store(), null); assert.equal(where(G), '/', '🔴 confirmed absent (complete, not listed) ⇒ silent Inicio');
  assert.equal(G.q('.errsheet'), null, 'silent: no new copy, no sheet');
  const U = routeShell('/no/such/path'); await flush(); assert.equal(where(U), '/', 'an unknown path ⇒ Inicio');
});

test('D-4a generation: a user navigation CANCELS a pending cold link — a late verification never enters the old target', async () => {
  const late = deferred();
  const S = routeShell('/r/x_pizza', { dirScript: [{ p: late.p }] }); await flush();
  assert.equal(S.ui.store(), null, 'premise: the directory has not answered (pending)');
  S.click('.tabbar [data-tab="search"]'); await flush();
  late.resolve(resp('complete')); await flush(); await flush();
  assert.equal(S.ui.store(), null, '🔴 a cancelled cold link entered its store after the user left');
  assert.equal(where(S), '/buscar');
});

test('D-4a native / routing off: no replaceState from the router and no hydration (byte-identical boot)', async () => {
  const S = bootShell({ url: 'https://app.test/r/x_pizza' });
  let calls = 0; const real = S.w.history.replaceState.bind(S.w.history); S.w.history.replaceState = (...a) => { calls++; return real(...a); };
  await flush(); await flush();
  S.click('.tabbar [data-tab="search"]'); await flush();
  assert.equal(S.ui.store(), null, 'no hydration without routing'); assert.equal(calls, 0, 'no reflection without routing');
});

test('D-4a cold /pago, every UNREADABLE lock case (Codex r2 #4): the marker (reconcile fails), the freeze state (unknown), the pending record ⇒ «Sin conexión» with a status-only retry — never the checkout, ZERO sends', async () => {
  const d = anyDish();
  for (const key of ['capp:x_pizza:placed', 'capp:x_pizza:cart', 'capp:x_pizza:pending_place']) {
    const st = owned(cartOf('x_pizza', d.key)), real = st.getItem;
    let armed = false; st.getItem = (k) => { if (armed && k === key) throw new Error('unreadable'); return real(k); };
    const sends = [];
    const S = routeShell('/r/x_pizza/pago', { storage: st, fetchLog: sends });
    armed = true;   // the boot's own reads (directory, menus) are fine; the store's lock reads are not
    await flush(); await flush();
    const ui = S.ui.store() && S.ui.store().ui;
    assert.ok(ui, `${key}: premise: the store mounted`);
    assert.notEqual(ui.state.screen, 'checkout', `🔴 ${key}: never the checkout over an unreadable lock`);
    assert.equal(ui.state.layerKind, 'err', `🔴 ${key}: the offline sheet must show`);
    assert.match(txt(S.q('#layer')), /Sin conexión/, `${key}: the offline sheet`);
    assert.ok(S.q('#layer [data-act="frozen-status"]'), `${key}: «Reintentar» re-reads the STATUS (recoverLocked), never a send`);
    assert.deepEqual(sends.filter((x) => /\/x\/c|\/x\/p/.test(String(x))), [], `🔴 ${key}: zero sends`);
  }
});

test('D-4a §4: ADOPTION never discards a lock — a staged fresh body is NOT adopted (the mount is not torn down) while a payment lock is held, on the TAP path too', async () => {
  const t0 = T0, d = anyDish();
  const storage = owned({ ...storedMenu('x_pizza'), ...cartOf('x_pizza', d.key),
    'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_c', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, pay_pending: true, dispatched: 1, cart_gen: 'g_c', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }) });
  const apiFetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, state: 'pending' }) });
  const S = bootShell({ envelope: 'hold', storage, apiFetch }); await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  const ui0 = S.ui.store().ui;
  S.release('x_pizza', repriced(d.name, 26)); await flush(); await flush();
  assert.ok(S.ui.store().adopt, 'premise: a CHANGED fresh body is staged for adoption');
  assert.equal(ui0.lockedNow(), true, 'premise: the payment lock is held');
  S.click('#cart-bar'); await flush(); S.click('#layer [data-act="checkout"]'); await flush(); await flush();
  assert.equal(S.ui.store().ui, ui0, '🔴 adoption tore down a LOCKED mount');
});

// ── Codex D-4a code r1 (the reviewer's repro sequences) ──
test('D-4a r1 P1: a device Back while a cold link is HELD cancels it — a delayed directory never mounts the store (nor re-arms the sentinel)', async () => {
  const late = deferred();
  const S = routeShell('/r/x_pizza', { dirScript: [{ p: late.p }] }); await flush();
  assert.equal(S.ui.store(), null, 'premise: held (the directory has not answered)');
  S.w.history.back(); await flush(); await flush();
  late.resolve(resp('complete')); await flush(); await flush();
  assert.equal(S.ui.store(), null, '🔴 r1 P1: a Back did not cancel the held cold link');
});

test('D-4a r1 P2: a cold /pago on a PRESENTATION menu keeps its intent — the fresh menu arriving opens the checkout (never left on the store)', async () => {
  const d = anyDish();
  const S = routeShell('/r/x_pizza/pago', { envelope: 'hold', storage: owned({ ...storedMenu('x_pizza'), ...cartOf('x_pizza', d.key) }) }); await flush(); await flush();
  const ui = S.ui.store() && S.ui.store().ui; assert.ok(ui, 'premise: mounted on the stored (presentation) menu');
  assert.equal(ui.orderable(), false, 'premise: not orderable yet');
  S.release('x_pizza'); await flush(); await flush();
  assert.equal(S.ui.store().ui.state.screen, 'checkout', '🔴 r1 P2: the fresh menu must run the pending /pago');
  assert.equal(where(S), '/r/x_pizza/pago');
});

test('D-4a r1 P2: a LOCKED cold dish with a staged CHANGED menu never opens on the old mount (stale prices) — it stays pending', async () => {
  const t0 = T0, d = anyDish();
  const storage = owned({ ...storedMenu('x_pizza'), ...cartOf('x_pizza', d.key),
    'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_c', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, pay_pending: true, dispatched: 1, cart_gen: 'g_c', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }) });
  const apiFetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, state: 'pending' }) });
  const S = routeShell(`/r/x_pizza/plato/${encodeURIComponent(d.key)}`, { envelope: 'hold', storage, apiFetch }); await flush(); await flush();
  const ui0 = S.ui.store().ui;
  S.release('x_pizza', repriced(d.name, 26)); await flush(); await flush();
  assert.ok(S.ui.store().adopt && ui0.lockedNow(), 'premise: a changed fresh body staged + a held lock');
  assert.equal(S.ui.store().ui.state.open, null, '🔴 r1 P2: the dish opened on the OLD mount (stale prices)');
  assert.equal(where(S), `/r/x_pizza/plato/${encodeURIComponent(d.key)}`, 'still pending: the requested route kept');
});

test('D-4a r1 P2: hydration is gated on bootReturn.mode ∈ {none, invalid} — an OWNERLESS resumed handoff does not hydrate the linked store', async () => {
  const storage = owned({ 'capp:return': JSON.stringify({ v: 1, pay: 'complete', order: ORDER, t: 'pt_9', owner: null, at: T0 }) });
  const S = routeShell('/r/x_pizza', { storage }); await flush(); await flush();
  assert.equal(S.ui.store(), null, '🔴 r1 P2: a resumed (ownerless) return let the deep link hydrate');
});

// ── Codex D-4a code r2 (NEW P2): a pending retry fires ONLY while the user has done nothing since hydration began ──
test('D-4a r2: opening the store SEARCH while a cold /pago waits cancels it — the fresh menu never dismisses the search for the checkout', async () => {
  const d = anyDish();
  const S = routeShell('/r/x_pizza/pago', { envelope: 'hold', storage: owned({ ...storedMenu('x_pizza'), ...cartOf('x_pizza', d.key) }) }); await flush(); await flush();
  const ui = S.ui.store().ui; assert.equal(ui.orderable(), false, 'premise: /pago is waiting for the fresh menu');
  S.click('[data-act="ssearch"]'); await flush();
  assert.equal(ui.state.layerKind, 'ssearch', 'premise: the store search is open');
  S.release('x_pizza'); await flush(); await flush();
  assert.equal(S.ui.store().ui.state.screen, 'store', '🔴 r2: the fresh menu opened the checkout over the user\'s search');
  assert.equal(S.ui.store().ui.state.layerKind, 'ssearch', 'the search stays');
});

test('D-4a r2: an in-store action during a LOCKED dish hydration cancels it — the dish never opens later when the lock clears', async () => {
  const t0 = T0, d = anyDish();
  const storage = owned({ ...storedMenu('x_pizza'), ...cartOf('x_pizza', d.key),
    'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_c', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, pay_pending: true, dispatched: 1, cart_gen: 'g_c', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }) });
  const apiFetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, state: 'pending' }) });
  const S = routeShell(`/r/x_pizza/plato/${encodeURIComponent(d.key)}`, { envelope: 'hold', storage, apiFetch }); await flush(); await flush();
  S.release('x_pizza', repriced(d.name, 26)); await flush(); await flush();
  assert.ok(S.ui.store().adopt && S.ui.store().ui.lockedNow(), 'premise: pending behind a lock + a staged changed body');
  const mode = S.q('[data-act="mode"][data-val="pickup"]'); assert.ok(mode, 'premise: the Delivery / Pickup toggle');
  S.click(mode); await flush();   // the user acts inside the store WITHOUT changing the route (the step stays «store»)
  assert.equal(S.ui.store().ui.state.open, null, 'premise: no sheet yet (the lock holds)');
  storage.removeItem('capp:x_pizza:pending_place'); storage.removeItem('capp:x_pizza:pending_pay');   // later, the lock clears
  S.ui.store().ui.render(); await flush(); await flush();
  assert.equal(S.ui.store().ui.state.open, null, '🔴 r2: the cancelled dish link opened after the lock cleared');
  assert.equal(where(S), '/r/x_pizza', 'the URL reflects the screen the user is on (the link was cancelled)');
});

// ── PLAN-capp-store-promo-feeinfo r0 (APPROVED 2026-11-01): the store header as v6 (:1609 the fee ⓘ + member «Envío gratis»,
// :1615-1617 the guest promo pill) — the ONE promoFree predicate (home's), the auth tri-state (a reserved pill while unresolved:
// no pop-in), the ⓘ only when fee + zone are finite, the feeinfo sheet falling back to the DIRECTORY values (never «undefined km»)
const liveAuth = (st) => { const fns = new Set(); return { a: { state: () => st, onChange: (f) => { fns.add(f); return () => fns.delete(f); } }, set(v) { st = v; for (const f of [...fns]) f(v); } }; };
// bounded wait for a boot condition (load-robust: a fixed flush count flaked at load1 ≈ 12); the cell's own asserts still decide
const until = async (f, ms = 4000) => { const vc = VC, now = () => (vc ? vc.now() : Date.now()), t0 = now(); if (vc) await vc.drain(); while (!f()) { if (now() - t0 >= ms) throw new Error(`until: timed out after ${ms} ${vc ? 'virtual ' : ''}ms — ${String(f).slice(0, 120)}`); await flush(); } };
async function promoStore(opts = {}, rid = 'x_pizza') { const S = bootShell(opts); await until(() => S.q(`.rlist .rcard[data-rid="${rid}"]`)); S.click(`.rlist .rcard[data-rid="${rid}"]`); await flush(); assert.ok(S.q('.info'), `premise: the ${rid} store header`); return S; }
const bare = (html) => html.replace(/<span class="pill deal" style="visibility:hidden" aria-hidden="true">/g, '<span class="pill deal">');   // the reserved pill's two attributes only

cfTest('store promo: a GUEST on a promo store — the «Envío gratis con tu cuenta» pill between the name and the facts, «Envío desde L 45» and the fee ⓘ', ['promo_free_counterfactual'], async () => {
  const S = await promoStore({ auth: 'guest' });
  const pill = S.q('.info .hdpills .pill.deal');
  assert.ok(pill, '🔴 store promo: the guest pill is missing');
  assert.equal(pill.textContent, 'Envío gratis con tu cuenta');
  assert.equal(pill.getAttribute('aria-hidden'), null); assert.ok(!/visibility/.test(pill.getAttribute('style') || ''), 'shown, not reserved');
  assert.ok(pill.parentElement.previousElementSibling && pill.parentElement.previousElementSibling.classList.contains('idrow'), 'after the id row (v6 :1622)');
  assert.ok(pill.parentElement.nextElementSibling && pill.parentElement.nextElementSibling.classList.contains('facts'), 'before the facts');
  assert.ok(txt(S.q('.info .facts')).includes('Envío desde L 45'), txt(S.q('.info .facts')));
  const ib = S.q('.info .facts .infobtn[data-act="feeinfo"]');
  assert.ok(ib, '🔴 store promo: the fee ⓘ is missing'); assert.equal(ib.getAttribute('aria-label'), 'Detalle del envío');
});

cfTest('store promo: an ADMITTED member on a promo store — no pill, «Envío gratis» in place of «Envío desde», the ⓘ kept; a raw session alone (host «member», nothing admitted) claims nothing', ['promo_free_counterfactual'], async () => {
  const raw = await promoStore({ auth: 'member' });   // Codex promo r1 #1: the checkout would send this one as a guest
  assert.equal(raw.q('.info .facts .free'), null, '🔴 store promo: a raw session the checkout does not admit gets no «Envío gratis»');
  assert.equal(raw.q('.info .pill.deal').getAttribute('aria-hidden'), 'true', 'not admitted ⇒ the pill stays reserved');
  const R = await realAuthStore({ persisted: 'u_ana', complete: 'u_ana', prof: { v: 1, uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com' } });
  await R.release(); const S = R.S;
  assert.equal(S.q('.info .pill.deal'), null, '🔴 store promo: a member never sees the guest pill');
  const f = S.q('.info .facts');
  assert.ok(f.querySelector('.free') && f.querySelector('.free').textContent === 'Envío gratis', `🔴 store promo: the member's «Envío gratis» is missing: ${txt(f)}`);
  assert.ok(!txt(f).includes('Envío desde'), txt(f));
  assert.ok(f.querySelector('.infobtn[data-act="feeinfo"]'), 'the ⓘ stays');
});

cfTest('store promo: while auth is UNRESOLVED the pill is RESERVED (hidden, aria-hidden, same markup ⇒ same box); it resolves IN PLACE — guest shows it; a raw session not admitted re-reserves it (claims nothing)', ['promo_free_counterfactual'], async () => {
  const la = liveAuth('unresolved');
  const S = await promoStore({ mountExtra: { auth: la.a } });
  const pill = S.q('.info .pill.deal');
  assert.ok(pill, '🔴 store promo: the unresolved pill must be reserved (no pop-in when the guest resolves)');
  assert.equal(pill.getAttribute('aria-hidden'), 'true'); assert.ok(/visibility:hidden/.test(pill.getAttribute('style') || ''));
  assert.ok(txt(S.q('.info .facts')).includes('Envío desde L 45'), 'neither variant claims «gratis» while unresolved');
  const info = S.q('.info'), sc = S.q('#scroller'), reserved = bare(info.outerHTML);
  la.set('guest'); await flush();
  assert.equal(S.q('.info'), info, '🔴 store promo: the header resolves IN PLACE (no store re-render)'); assert.equal(S.q('#scroller'), sc);
  assert.equal(S.q('.info .pill.deal').getAttribute('aria-hidden'), null, 'the guest pill is now shown');
  assert.equal(info.outerHTML, reserved, '🔴 store promo: the reserved header IS the guest header (no reflow when it resolves)');
  const G = await promoStore({ auth: 'guest' }); assert.equal(G.q('.info').outerHTML, info.outerHTML, 'identical to a guest boot');
  la.set('member'); await flush();   // a raw session, not admitted (no setMember): Codex promo r1 #1 — back to reserved, nothing claimed
  assert.equal(S.q('.info'), info); assert.equal(S.q('.info .pill.deal').getAttribute('aria-hidden'), 'true', '🔴 store promo: an unadmitted session re-reserves the pill');
  assert.equal(S.q('.info .facts .free'), null, '🔴 store promo: «Envío gratis» only for the ADMITTED member');
});

test('store promo: nothing invented — an unpriced store draws no pill, no fee text, no ⓘ; a priced store without a zone draws no ⓘ', async () => {
  const S = await promoStore({ auth: 'guest', dirScript: ['fee_none'] }, 'la_musa');
  assert.equal(S.q('.info .pill.deal'), null); assert.ok(!/Envío/.test(txt(S.q('.info .facts'))), txt(S.q('.info .facts')));
  assert.equal(S.q('.info .infobtn'), null, '🔴 store promo: no ⓘ without a priced fee');
  const r = J(resp('complete')); r.body.restaurants.find((x) => x.restaurant_id === 'x_pizza').coverage_km = null;
  const Z = await promoStore({ auth: 'guest', dirScript: [r] });
  assert.ok(txt(Z.q('.info .facts')).includes('Envío desde L 45')); assert.equal(Z.q('.info .infobtn'), null, '🔴 store promo: no ⓘ without a zone (no control without effect)');
});

test('store promo: the store ⓘ opens the feeinfo sheet with the DIRECTORY values (no quote yet) — never «undefined» / «NaN»', async () => {
  const S = await promoStore({ auth: 'guest' });
  S.click('.info [data-act="feeinfo"]'); await flush();
  const p = txt(S.q('#layer .errsheet p'));
  assert.ok(p && p.includes('Desde L 45; zona de entrega hasta 7 km de'), `🔴 store promo: the feeinfo sheet must fall back to the directory: ${p}`);
  assert.ok(!/undefined|NaN|null/.test(p), p);
});

// Codex promo-feeinfo r1 — through the REAL Firebase callback path (fakeFirebase + the shell's own auth state, not liveAuth):
// #1 «Envío gratis» follows the ADMITTED identity (the one the checkout sends with), never the raw session; #2 the production
// auth handling (dropMember → setMember) keeps the store page — scroll and focus — when the identity does not change
async function realAuthStore({ persisted = null, failSignOut = 0, complete = null, prof = null, focus = '.seg [data-val="pickup"]' } = {}) {
  const fb = fakeFirebase({ persisted, failSignOut }), gate = deferred();
  const st = memStorage({ ...(complete ? { 'capp:member_complete': JSON.stringify({ v: 1, uid: complete }) } : {}), ...(prof ? { 'capp:member_profile': JSON.stringify(prof) } : {}) });
  const S = await promoStore({ auth: 'unresolved', storage: st, runtime: SU_RUNTIME, mountExtra: { loadSdk: () => gate.p.then(() => fb.loadSdk()), signupFetch: signupServer(ANA).fetch } });
  const sc = S.q('#scroller'), info = S.q('.info'), btn = S.q(focus);
  sc.scrollTop = 250; btn.focus();
  assert.equal(S.w.document.activeElement, btn, `premise: focus on ${focus}`);
  return { S, fb, sc, info, btn, release: async () => { gate.resolve(); await flush(); await flush(); await flush(); } };
}

cfTest('store promo r1 #1: an INCOMPLETE restored account whose sign-out is rejected — not admitted (S.member null) ⇒ no «Envío gratis», the guest pill stays reserved', ['promo_free_counterfactual'], async () => {
  const R = await realAuthStore({ persisted: 'u_inc', failSignOut: 9 });
  await R.release();
  assert.ok(R.fb.calls.out >= 1, 'premise: the shell tried to sign the incomplete session out (and it was rejected)');
  assert.equal(R.S.ui.state.member ?? null, null, 'premise: the checkout identity is a guest (not admitted)');
  const f = R.S.q('.info .facts');
  assert.equal(f.querySelector('.free'), null, `🔴 store promo r1: «Envío gratis» from a session the checkout does not admit: ${txt(f)}`);
  assert.ok(txt(f).includes('Envío desde L 45'), txt(f));
});

cfTest('store promo r1 #2: unresolved → GUEST through the real Firebase callback keeps the store page — same nodes, scroll 250, focus — and shows the pill', ['promo_free_counterfactual'], async () => {
  const R = await realAuthStore({ persisted: null });
  assert.equal(R.S.q('.info .pill.deal').getAttribute('aria-hidden'), 'true', 'premise: reserved while unresolved');
  await R.release();
  assert.equal(R.S.q('#scroller'), R.sc, '🔴 store promo r1: the real auth callback re-rendered the store');
  assert.equal(R.S.q('.info'), R.info);
  assert.equal(R.sc.scrollTop, 250, '🔴 store promo r1: the scroll was reset');
  assert.equal(R.S.w.document.activeElement && R.S.w.document.activeElement.dataset.val, 'pickup', '🔴 store promo r1: focus was lost');
  assert.equal(R.S.q('.info .pill.deal').getAttribute('aria-hidden'), null, 'the guest pill is shown');
});

cfTest('store promo r1 #2: an ADMITTED member arriving (a restored complete session) on a scrolled store — «Envío gratis», the pill gone, scroll and focus kept', ['promo_free_counterfactual'], async () => {
  const R = await realAuthStore({ persisted: 'u_ana', complete: 'u_ana', prof: { v: 1, uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com' } });
  await R.release();
  assert.ok(R.S.ui.state.member && R.S.ui.state.member.uid === 'u_ana', 'premise: admitted');
  assert.ok(R.S.q('.info .facts .free'), '🔴 store promo r1: the admitted member sees «Envío gratis»');
  assert.equal(R.S.q('.info .pill.deal'), null);
  assert.equal(R.S.q('#scroller').scrollTop, 250, '🔴 store promo r1: the scroll was reset when the member arrived');
  assert.equal(R.S.w.document.activeElement && R.S.w.document.activeElement.dataset.val, 'pickup', '🔴 store promo r1: focus was lost when the member arrived');
});

// advisor ruling (promo r1 follow-up): HOME follows the same ADMITTED identity — no «Envío gratis» unless the checkout would send as
// that member. Through the REAL Firebase callback path
async function realAuthHome({ persisted = null, failSignOut = 0, complete = null, prof = null, dirScript = defDir() } = {}) {
  const fb = fakeFirebase({ persisted, failSignOut });
  const st = memStorage({ ...(complete ? { 'capp:member_complete': JSON.stringify({ v: 1, uid: complete }) } : {}), ...(prof ? { 'capp:member_profile': JSON.stringify(prof) } : {}) });
  const S = bootShell({ auth: 'unresolved', storage: st, runtime: SU_RUNTIME, dirScript, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && (!persisted || fb.calls.out > 0 || S.ui.state.member)); await flush();
  assert.ok(S.q('.rlist .rcard[data-rid="x_pizza"]'), 'premise: Inicio with the x_pizza card');
  return { S, fb };
}
cfTest('home promo: an INCOMPLETE restored account whose sign-out is rejected — not admitted ⇒ no «Envío gratis» on the home cards, the guest pill reserved', ['promo_free_counterfactual'], async () => {
  const { S, fb } = await realAuthHome({ persisted: 'u_inc', failSignOut: 9 });
  assert.ok(fb.calls.out >= 1, 'premise: the sign-out was tried (and rejected)'); assert.equal(S.ui.state.member ?? null, null, 'premise: not admitted');
  assert.equal(S.q('#app .free'), null, `🔴 home promo: «Envío gratis» on Inicio for a session the checkout does not admit: ${txt(S.q('.rlist .rcard[data-rid="x_pizza"]'))}`);
  const pill = S.q('.rlist .rcard[data-rid="x_pizza"] .pill.deal');
  assert.ok(pill && pill.getAttribute('aria-hidden') === 'true', '🔴 home promo: not admitted ⇒ the guest pill stays reserved');
});
cfTest('home promo: an ADMITTED member (a restored complete session) ⇒ «Envío gratis» on the promo store\'s card, no guest pill', ['promo_free_counterfactual'], async () => {
  const { S } = await realAuthHome({ persisted: 'u_ana', complete: 'u_ana', prof: { v: 1, uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com' } });
  assert.ok(S.ui.state.member && S.ui.state.member.uid === 'u_ana', 'premise: admitted');
  const card = S.q('.rlist .rcard[data-rid="x_pizza"]');
  assert.ok(card.querySelector('.free') && card.querySelector('.free').textContent === 'Envío gratis', `🔴 home promo: the admitted member's «Envío gratis»: ${txt(card)}`);
  assert.equal(card.querySelector('.pill.deal'), null);
});

// Codex promo r2 — P2-A: the claim uses the SAME predicate the transport attaches the token with (CappApi.tokenOf, memberToken's
// fallback): a member with NO usable token ⇒ 'unresolved' (reserved, no claim) and no x-firebase-id-token on the quote; P2-B: the
// in-place patch keeps a focused «Detalle del envío»
const ANA_PROF = { v: 1, uid: 'u_ana', name: 'Ana Pérez', phone: '+50499990000', email: 'ana@gmail.com' };
async function tokenBoot(failToken) {
  const quotes = []; const apiFetch = (u, i) => { if (u.startsWith('/x/q')) { quotes.push(i.headers['x-firebase-id-token'] || null); return quoteOk(u, i); } return new Promise(() => {}); };
  const fb = fakeFirebase({ persisted: 'u_ana', failToken });
  const S = bootShell({ auth: 'unresolved', apiFetch, storage: memStorage({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }), 'capp:member_profile': JSON.stringify(ANA_PROF) }), runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  return { S, quotes };
}
cfTest('store promo r2 P2-A: an admitted member with NO usable token — no «Envío gratis» on Inicio or the store AND no member token on the quote; with a token — both', ['promo_free_counterfactual'], async () => {
  const N = await tokenBoot(99);
  assert.ok(N.S.ui.state.member && N.S.ui.state.member.uid === 'u_ana' && !N.S.ui.state.member.idToken, 'premise: admitted, no usable token');
  assert.equal(N.S.q('#app .free'), null, '🔴 store promo r2: Inicio claims «Envío gratis» for a member whose requests carry no token');
  assert.equal(N.S.q('.rlist .rcard[data-rid="x_pizza"] .pill.deal').getAttribute('aria-hidden'), 'true', 'no usable token ⇒ unresolved ⇒ reserved');
  N.S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.equal(N.S.q('.info .facts .free'), null, '🔴 store promo r2: the store claims «Envío gratis» for a member whose requests carry no token');
  N.S.click('#app [data-act="back"], #app .store-nav [aria-label="Cerrar"]'); await flush(); await flush();
  await toShellCheckout(N.S); N.S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
  assert.ok(N.quotes.length >= 1, 'premise: a quote was sent'); assert.equal(N.quotes[N.quotes.length - 1], null, 'and it carries no member token (the server prices a guest)');
  const T = await tokenBoot(0);
  assert.equal(txt(T.S.q('.rlist .rcard[data-rid="x_pizza"] .free')), 'Envío gratis', '🔴 store promo r2: a member WITH a token sees «Envío gratis» on Inicio');
  T.S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.ok(T.S.q('.info .facts .free'), '🔴 store promo r2: … and on the store');
  T.S.click('#app [data-act="back"], #app .store-nav [aria-label="Cerrar"]'); await flush(); await flush();
  await toShellCheckout(T.S); T.S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
  assert.equal(T.quotes[T.quotes.length - 1], TOK('u_ana'), 'and the quote carries the member token');
});
cfTest('store promo r2 P2-A: a token that ARRIVES LATER upgrades the claim in place (the same header node, «Envío gratis» shown)', ['promo_free_counterfactual'], async () => {
  const U = await tokenBoot(1);
  U.S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.equal(U.S.q('.info .facts .free'), null, 'premise: no token yet ⇒ no claim');
  const info = U.S.q('.info');
  await until(() => U.S.q('.info .facts .free'), 8000).catch(() => {});   // the real 2 s retry, load-robust; the named asserts below decide
  assert.equal(U.S.q('.info'), info, '🔴 store promo r2: the upgrade re-rendered the store');
  assert.ok(U.S.q('.info .facts .free'), '🔴 store promo r2: the token that arrived later never upgraded the claim');
});
cfTest('store promo r2 P2-B: a focused «Detalle del envío» survives the real unresolved → guest callback (the same node focused, scroll 250)', ['promo_free_counterfactual'], async () => {
  const R = await realAuthStore({ persisted: null, focus: '.info .facts .infobtn' });
  await R.release();
  assert.equal(R.S.w.document.activeElement, R.btn, `🔴 store promo r2: the focused ⓘ was destroyed (focus on ${R.S.w.document.activeElement && R.S.w.document.activeElement.tagName})`);
  assert.equal(R.sc.scrollTop, 250);
  assert.equal(R.S.q('.info .pill.deal').getAttribute('aria-hidden'), null, 'the guest pill shown');
});

// Codex promo r3 — the WHOLE token class: ONE predicate with expiry (CappApi.tokenUsable: a JWT whose exp > now + skew) for the claim AND
// the header; fresh tokens enter ONLY through CappApi.acceptToken, which fires the member's identity-guarded onTokenChange ⇒ the shell
// patches Inicio + the store in place; the shell's token timers are handles, cleared on sign-out / a uid change / destroy
// long timers are held for the test to fire; short ones are real but unref'd, so a failed cell's 1 ms re-arm never pins the process
const longTimers = () => { const pend = new Map(); let id = 0;
  return { pend, T: { setTimeout: (f, ms) => { if (ms >= 1000) { const h = { long: ++id, ms }; pend.set(h, f); return h; } const h = setTimeout(f, ms); if (h && typeof h.unref === 'function') h.unref(); return h; }, clearTimeout: (h) => { if (h && h.long) pend.delete(h); else clearTimeout(h); }, setInterval: () => 0, clearInterval: () => {} },
    fire() { const all = [...pend.entries()]; pend.clear(); for (const [, f] of all) f(); } }; };
const memberBoot = ({ fb, apiFetch = null, now = null, timers = null }) => bootShell({ auth: 'unresolved', apiFetch, now, storage: memStorage({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }), 'capp:member_profile': JSON.stringify(ANA_PROF) }), runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch, ...(timers ? { timers } : {}) } });
const quoteLog = (quotes) => (u, i) => { if (u.startsWith('/x/q')) { quotes.push(i.headers['x-firebase-id-token'] || null); return quoteOk(u, i); } return new Promise(() => {}); };

test('until(): a condition still false at the deadline REJECTS with a descriptive error (never a silent pass)', async () => {
  await assert.rejects(until(() => false, 50), /until: timed out after 50 ms/);
});

cfTest('store promo r3: token RECOVERY mid-quote — the quote\'s member header and the store\'s «Envío gratis» appear TOGETHER (the notifier patches in place)', ['promo_free_counterfactual'], async () => {
  const hold = { on: false, q: [] }, quotes = [];
  const fb = fakeFirebase({ persisted: 'u_ana', failToken: 1, hold });
  const S = memberBoot({ fb, apiFetch: quoteLog(quotes) });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  assert.equal(S.q('#app .free'), null, 'premise: the admission token failed ⇒ no claim');
  await toShellCheckout(S);
  hold.on = true; S.click('#app [data-act="type"][data-val="pickup"]'); await flush();   // the quote waits on the SDK token
  S.w.history.back(); await until(() => S.ui.store() && S.ui.store().ui.state.screen === 'store'); await flush();   // the device Back
  assert.equal(S.ui.store().ui.state.screen, 'store', 'premise: back on the delivery store while the quote waits');
  S.click('.seg [data-val="delivery"]'); await flush();   // the quote was a Pickup one; the store's fee line shows only in Delivery
  assert.ok(txt(S.q('.info .facts')).includes('Envío desde L 45'), 'premise: guest pricing while the token is missing');
  assert.equal(S.q('.info .facts .free'), null, 'premise: no claim yet');
  const info = S.q('.info');
  hold.on = false; for (const r of hold.q.splice(0)) r(); await until(() => quotes.length >= 1); await flush(); await flush();
  assert.equal(quotes[quotes.length - 1], TOK('u_ana'), 'premise: the quote carried the recovered member token');
  assert.equal(S.q('.info'), info, '🔴 store promo r3: the recovery re-rendered the store');
  assert.ok(S.q('.info .facts .free'), '🔴 store promo r3: the token recovered (the header went out) but the store still shows guest pricing');
});

cfTest('store promo r3: an EXPIRED cached token with the refresh REJECTED — no «Envío gratis» AND no member header on the quote', ['promo_free_counterfactual'], async () => {
  const clock = { t: T0 }, quotes = [];
  const fb = fakeFirebase({ persisted: 'u_ana', failFrom: 1, tokExp: T0 + 120e3 });   // admission gets a 2-minute token; every refresh fails
  const S = memberBoot({ fb, apiFetch: quoteLog(quotes), now: clock });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  assert.ok(S.q('.rlist .rcard[data-rid="x_pizza"] .free'), 'premise: a usable token ⇒ the claim');
  clock.t = T0 + 10 * 60e3;   // ten minutes later: the cached token has expired
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.equal(S.q('.info .facts .free'), null, '🔴 store promo r3: an EXPIRED token still authorizes «Envío gratis»');
  S.click('#app [data-act="back"], #app .store-nav [aria-label="Cerrar"]'); await flush(); await flush();
  await toShellCheckout(S); S.click('#app [data-act="type"][data-val="pickup"]'); await until(() => quotes.length >= 1); await flush();
  assert.equal(quotes[quotes.length - 1], null, '🔴 store promo r3: an expired token was sent (the server would price a guest anyway)');
});

cfTest('store promo r3: a token EXPIRING while the page is open withdraws the claim IN PLACE (Inicio + the store), the pill reserved', ['promo_free_counterfactual'], async () => {
  const clock = { t: T0 }, L = longTimers();
  const fb = fakeFirebase({ persisted: 'u_ana', failFrom: 1, tokExp: T0 + 120e3 });
  const S = memberBoot({ fb, now: clock, timers: L.T });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.ok(S.q('.info .facts .free'), 'premise: claimed while the token is usable');
  assert.ok(L.pend.size >= 1, 'premise: the expiry is armed');
  const info = S.q('.info'); clock.t = T0 + 120e3 - 60e3; L.fire(); await flush(); await flush();   // AT the cutoff: exp − 60 s skew
  assert.equal(S.q('.info'), info, '🔴 store promo r3: the expiry re-rendered the store');
  assert.equal(S.q('.info .facts .free'), null, '🔴 store promo r3: an expired token keeps claiming «Envío gratis» on the open store');
  assert.equal(S.q('.info .pill.deal').getAttribute('aria-hidden'), 'true', 'withdrawn ⇒ reserved');
});

test('store promo r3: the token timers are HANDLES — none left after a sign-out, a uid change or destroy', async () => {
  const L = longTimers();
  const fb = fakeFirebase({ persisted: 'u_ana', failToken: 99 });
  const S = memberBoot({ fb, timers: L.T });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  assert.ok(L.pend.size >= 1, 'premise: a token retry is pending');
  await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
  assert.equal(L.pend.size, 0, '🔴 store promo r3: a token timer survived the sign-out');
  const L2 = longTimers(), fb2 = fakeFirebase({ persisted: 'u_ana', failToken: 99 });
  const D = memberBoot({ fb: fb2, timers: L2.T });
  await until(() => D.ui.state.member); await flush();
  assert.ok(L2.pend.size >= 1, 'premise: pending again'); D.ui.destroy();
  assert.equal(L2.pend.size, 0, '🔴 store promo r3: a token timer survived destroy()');
});

// Codex promo r4 — the last consolidated pass: the sign-out race, the early expiry callback, a real uid switch, no timer overflow
test('store promo r4 #1: a held quote token RELEASED AFTER a sign-out — no member header, member null (identity rechecked after the await)', async () => {
  const hold = { on: false, q: [] }, quotes = [];
  const fb = fakeFirebase({ persisted: 'u_ana', hold, rotate: true });   // the held token is a NEW one (the setter would really store it)
  const S = memberBoot({ fb, apiFetch: quoteLog(quotes) });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  await toShellCheckout(S);
  hold.on = true; S.click('#app [data-act="type"][data-val="pickup"]'); await flush();   // the quote waits on the token
  const ana = S.ui.state.member, anaTok = ana.idToken;
  await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
  assert.equal(S.ui.state.member ?? null, null, 'premise: signed out while the quote waited');
  hold.on = false; for (const r of hold.q.splice(0)) r(); await until(() => quotes.length >= 1); await flush();
  assert.equal(quotes[quotes.length - 1], null, '🔴 store promo r4: the signed-out member\'s token was sent');
  assert.equal(ana.idToken, anaTok, '🔴 store promo r4: a token was ACCEPTED for a signed-out member (the helper\'s identity guard)');
  assert.equal(S.ui.state.member ?? null, null);
});
cfTest('store promo r4 #2: an expiry callback firing 1 ms EARLY re-arms — the claim stays until the cutoff, then is withdrawn', ['promo_free_counterfactual'], async () => {
  const clock = { t: T0 }, L = longTimers();
  const fb = fakeFirebase({ persisted: 'u_ana', failFrom: 1, tokExp: T0 + 120e3 });
  const S = memberBoot({ fb, now: clock, timers: L.T });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  const cutoff = T0 + 120e3 - 60e3;
  clock.t = cutoff - 1; L.fire(); await flush();   // the timer fires 1 ms early (the re-armed 1 ms timer is a real one)
  assert.ok(S.q('.info .facts .free'), '🔴 store promo r4: an early expiry callback withdrew a still-usable claim');
  clock.t = cutoff; await until(() => !S.q('.info .facts .free'), 2000).catch(() => {});
  assert.equal(S.q('.info .facts .free'), null, '🔴 store promo r4: the early callback did not re-arm (the claim outlives the cutoff)');
});
test('store promo r4 #5: a real UID SWITCH cancels the old identity\'s token timers', async () => {
  const L = longTimers();
  const fb = fakeFirebase({ persisted: 'u_ana', failToken: 99 });
  const S = memberBoot({ fb, timers: L.T });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  assert.ok(L.pend.size >= 1, 'premise: u_ana\'s token retry is pending');
  await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken({}, 'ct:u_bob')); await flush(); await flush();   // another uid's session
  assert.notEqual(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: u_ana is no longer the identity');
  assert.equal(L.pend.size, 0, '🔴 store promo r4: u_ana\'s token timer survived the uid switch');
});
// Codex promo r5 — the post-level identity check: after `await memberToken(…)` one more microtask opens before the send; a sign-out or a
// uid switch queued from the token notifier lands there ⇒ post() compares the member AGAIN, with no await before the dispatch
const subOf = (t) => { try { return t ? JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).sub : null; } catch (_) { return null; } };
async function notifierRace(queue) {
  const dispatches = []; let S = null;
  const fb = fakeFirebase({ persisted: 'u_ana', rotate: true });
  const apiFetch = (u, i) => { if (u.startsWith('/x/q')) { const m = S.ui.state.member; dispatches.push({ sub: subOf(i.headers['x-firebase-id-token']), current: m ? m.uid : null, mounted: !!S.ui.store() }); return quoteOk(u, i); } return new Promise(() => {}); };
  S = memberBoot({ fb, apiFetch });
  await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
  await toShellCheckout(S);
  const m = S.ui.state.member, orig = m.onTokenChange, { authMod } = await fb.loadSdk();
  m.onTokenChange = (x) => { orig(x); queueMicrotask(() => queue(authMod, S)); };   // queued FROM the notifier, inside the quote's token await
  S.click('#app [data-act="type"][data-val="pickup"]'); await until(() => dispatches.length >= 1); await flush(); await flush();
  return { S, dispatches };
}
test('store promo r5: a SIGN-OUT queued from the token notifier — no quote dispatch carries Ana\'s token while the member is null', async () => {
  const { S, dispatches } = await notifierRace((A) => A.signOut());
  assert.ok(dispatches.length >= 1, 'premise: the quote was dispatched'); assert.equal(S.ui.state.member ?? null, null, 'premise: signed out');
  const bad = dispatches.filter((d) => d.sub === 'u_ana' && d.current !== 'u_ana');
  assert.deepEqual(bad, [], `🔴 store promo r5: Ana's token went out after her sign-out: ${JSON.stringify(dispatches)}`);
});
test('store promo r5: a UID SWITCH queued from the token notifier — no quote dispatch carries Ana\'s token while she is not the identity', async () => {
  const { S, dispatches } = await notifierRace((A) => A.signInWithCustomToken({}, 'ct:u_bob'));
  assert.ok(dispatches.length >= 1, 'premise: the quote was dispatched'); assert.notEqual(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: Ana is no longer the identity');
  const bad = dispatches.filter((d) => d.sub === 'u_ana' && d.current !== 'u_ana');
  assert.deepEqual(bad, [], `🔴 store promo r5: Ana's token went out after the switch: ${JSON.stringify(dispatches)}`);
});
test('store promo r6b (Codex #489): a TEARDOWN queued from the token notifier — nav.tab to Cuenta after the token resolved — the unmounted store\'s quote carries no member token', async () => {
  const { S, dispatches } = await notifierRace((A, X) => X.ui.nav.tab({ name: 'account' }));
  assert.equal(S.ui.store(), null, 'premise: the store was unmounted'); assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: Ana is still the member (only the store left)');
  const bad = dispatches.filter((d) => d.sub === 'u_ana' && !d.mounted);
  assert.deepEqual(bad, [], `🔴 store promo r6b: the unmounted store's quote went out with Ana's token: ${JSON.stringify(dispatches)}`);
});
test('store promo r6: an UNMOUNTED store\'s in-flight quote never carries the member\'s token after her account is deleted (the deletion\'s SDK sign-out failed: the SDK still holds her)', async () => {
  // the real writers: C-1's recorded deleteAccount answer (post_deleted), the shell's teardown; the fault: the SDK sign-out rejects
  // (delTeardown's bounded sign-out fails the same way when its 3 s expire). The quote waits on a token REFRESH across it all
  const hold = { on: false, q: [] }, quotes = [];
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:legal', JSON.stringify({ terms: 'https://legal.test/terminos', privacy: PRIVACY }));
  const del = delScript('post_deleted');
  const { S } = await pedidosBoot({}, { runtime: C1_RUNTIME, storage: st, del, apiFetch: quoteLog(quotes), fbOpts: { hold, failSignOut: 1, rotate: true } });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
    await toShellCheckout(S);
    const n0 = quotes.length;
    hold.on = true; S.click('#app [data-act="type"][data-val="pickup"]'); await flush();
    assert.equal(hold.q.length, 1, 'premise: the quote waits on the token');
    for (let i = 0; i < 4 && !S.q('.tabbar [data-tab="account"]'); i++) { const b = S.q('[data-act="back"]'); if (b) S.click(b); else S.w.history.back(); await flush(); await flush(); }
    await openDel(S);
    assert.equal(S.ui.store(), null, 'premise: the store is unmounted');
    await tapDelete(S);
    for (const r of hold.q.splice(1)) r(); await flush(3_100); await flush();   // the deletion's own token read, then its answer
    assert.deepEqual([del.calls.length, S.replaced.length, S.ui.state.member ?? null], [1, 1, null], 'premise: deleted, the member gone, the restart called');
    for (const r of hold.q.splice(0)) r(); await flush(); await flush(2_100); await flush();   // the held refresh lands now
    assert.deepEqual(quotes.slice(n0).filter((t) => t !== null), [], '🔴 store promo r6: the deleted member\'s token went out from an unmounted store');
  } finally { S.w.close(); }
});
// ── «PEDIDO RECIBIDO» (v6 row 42, owner 2026-11-01: a launch gap; build what v6 draws): a placed order leaves «Enviando» for the SHELL's
// order screen (CappOrder) — the store mount left, the sent lines / totals / details on it, close ⇒ Inicio. Never back to «Enviando».
async function placeShellCash(S, reply) {
  const ui = await toShellCheckout(S);
  const type = (sel, v) => { const el = S.q(sel); assert.ok(el, `premise: ${sel}`); el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
  S.click('[data-act="pin"]'); await flush(); S.click('[data-act="pin-done"]'); await flush();
  type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); await flush();
  S.click('[data-act="pay"][data-val="cash"]'); await flush();
  S.click('#cta'); await flush();   /* r7 (owner 11-09): cash never reaches the tip step — «Hacer pedido» places directly */
  S.click('#layer [data-act="placing-go"]'); await flush(); await flush();
  await flush(700);   // the 600 ms happy beat
  return ui;
}
const ORDER_FETCH = (reply) => (u, i) => (u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? Promise.resolve({ status: 200, ok: true, json: async () => reply(JSON.parse(i.body)) }) : new Promise(() => {}));
test('Pedido recibido: a placed cash order ⇒ the shell\'s order screen — «Pedido recibido», the sent lines + Envío + Total, the delivery details; the store left; close ⇒ Inicio', async () => {
  const S = bootShell({ apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush();
    const ui = await placeShellCash(S);
    const dish = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
    assert.equal(S.ui.store(), null, '🔴 PR-1: the store mount is left once the order is placed');
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', '🔴 PR-1: the order screen');
    assert.equal(txt(S.q('.mk-status')), 'Estamos por empezar a preparar tu pedido');
    const rows = [...S.w.document.querySelectorAll('.receipt2 .rrow')].map((r) => [...r.children].map((c) => c.textContent.replace(/\s+/g, ' ').trim()));
    assert.ok(rows.some((r) => r[0] === `1× ${dish.name}`), `🔴 PR-1: the sent line (${JSON.stringify(rows)})`);
    assert.ok(rows.some((r) => r[0] === 'Envío' && r[1] === 'L 45'), '🔴 PR-1: the quoted Envío');
    assert.ok(rows.some((r) => r[0] === 'Pago' && r[1] === 'Efectivo al entregar'));
    assert.equal(txt(S.q('.mk-card .n')), 'Portón negro', 'the delivery details');
    assert.equal(S.q('.mk-num'), null, 'no display number from the server yet ⇒ no «Orden #» line (fail soft)');
    S.click('[data-act="order-close"]'); await flush();
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 PR-1: close ⇒ «Pedidos» (v6: data-tab="orders")');
    assert.equal(S.q('.mk-title'), null);
    assert.ok(S.q('.ocard.active'), 'the order stays active: its card on Pedidos');
  } finally { S.w.close(); }
});
// «Orden #N» (advisor ruling from 5f's note: the number is stamped AFTER createOrder): the forms' own order-number module reads
// order_tracking/{token}/display_number from the public base — the number when it lands; never the long id
test('Pedido recibido: «Orden #N» from order_tracking/{token}/display_number via the shared order-number module (the exact public path; nothing before it lands)', async () => {
  const reads = []; let landed = false;   // the allocator stamps the number when the test says so (deterministic under load)
  const readPublic = async (u) => { reads.push(u); return { ok: true, json: async () => (landed ? 47 : null) }; };
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush(); await placeShellCash(S);
    assert.equal(S.q('.mk-num'), null, 'pending ⇒ no line yet');
    await flush(900); assert.equal(S.q('.mk-num'), null, 'a read answering null ⇒ still nothing (never the long id)');
    assert.ok(reads.length >= 1, 'premise: at least one read happened'); landed = true;
    await flush(2700);
    assert.equal(txt(S.q('.mk-num')), 'Orden #47 · Te avisamos por WhatsApp', '🔴 PR-2: the display number from the tracking node');
    assert.ok(reads.length >= 2 && reads.filter((u) => u.includes('/order_tracking/')).every((u) => u === 'https://rtdb.test/order_tracking/tok_abcdefgh12/display_number.json'), `🔴 PR-2: the exact public path (${reads[0]})`);
  } finally { S.w.close(); }
});
test('Pedido recibido: «Ayuda» opens wa.me/<runtime.supportWhatsapp> with the order number pre-filled; «Compartir seguimiento» copies <the context\'s tracker>/<token>; both absent without their config', async () => {
  const opened = [], copied = [];
  const readPublic = async () => ({ ok: true, json: async () => 47 });
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test', supportWhatsapp: '50497952893', trackBases: { x_pizza: 'https://xpizzatrack.netlify.app' } }, readPublic,
    apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    S.w.open = (u) => { opened.push(u); return null; };
    Object.defineProperty(S.w.navigator, 'clipboard', { value: { writeText: (t) => { copied.push(t); return Promise.resolve(); } }, configurable: true });
    await flush(); await placeShellCash(S); await flush(900);
    assert.equal(txt(S.q('.mk-num')), 'Orden #47 · Te avisamos por WhatsApp', 'premise: the number landed');
    S.click('[data-act="order-help"]'); await flush();   // C-5 (advisor 11-02): «Ayuda» opens the help sheet; its WhatsApp button is the link
    assert.ok(S.q('#layer .helpsheet'), '🔴 PR-help: the help sheet'); assert.deepEqual(opened, [], 'nothing opened until the customer chooses WhatsApp');
    S.click('#layer [data-act="help-wa"]'); await flush();
    assert.deepEqual(opened, ['https://wa.me/50497952893?text=' + encodeURIComponent('Hola, tengo un problema con mi pedido #47')], '🔴 PR-help: the link derives from the one key + the order number');
    S.click('[data-act="order-share"]'); await flush();
    assert.deepEqual(copied, ['https://xpizzatrack.netlify.app/tok_abcdefgh12'], '🔴 PR-share: the context\'s tracker + the token');
  } finally { S.w.close(); }
  const N = bootShell({ apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try { await flush(); await placeShellCash(N); assert.equal(N.q('[data-act="order-help"]'), null, 'no number ⇒ no «Ayuda»'); assert.equal(N.q('[data-act="order-share"]'), null, 'no tracker ⇒ no share'); } finally { N.w.close(); }
});
// frame 7 (owner 10-27) in v6's .rw slot, end to end on the REAL writers: a guest card order (the code sheet, the charge with its
// grant) leaves for PixelPay; a NEW page load on the paid return lands on «Pedido recibido» with the offer; «Crear mi cuenta» redeems
// the grant (no second code) and signs in through the shell's own path; the offer is gone for the member
// a guest card order up to its charge (the real checkout, the code sheet, the charge with its signup grant): the device storage, the
// order id and the runtime — frame 7's paid return and the r3 offer race build on it
async function guestPaidOrder({ charge = null } = {}) {
  const storage = memStorage(), grant = { token: 'sg_1', expires_at: T0 + 15 * 60e3 };
  const GEO = { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) };
  const sent = [];
  const pay1 = (u, i) => { const ep = u.split('?')[0].split('/').pop(); const body = i && i.body ? JSON.parse(i.body) : null; sent.push([ep, body]);
    if (u.startsWith('/x/q')) return quoteOk(u, i);
    const j = u.startsWith('/x/rc') ? { ok: true, resend_in_s: 41 } : u.startsWith('/x/vc') ? { ok: true, checkout_ticket: 'tk_1' }
      : u.startsWith('/x/p') ? { checkout_url: 'https://pay.test/1', poll_token: 'pt_1', attempt_id: 'a1', signup_grant: grant } : { ok: false };
    return Promise.resolve({ status: 200, ok: true, json: async () => (charge && u.startsWith('/x/p') ? { ...j, ...(await charge(body)) } : j) }); };
  const RT = { ...SU_RUNTIME, endpoints: { ...RUNTIME.endpoints, requestCheckoutCode: '/x/rc', verifyCheckoutCode: '/x/vc' } };
  const fb1 = fakeFirebase();
  const A = bootShell({ storage, auth: 'guest', runtime: RT, apiFetch: pay1, geolocation: GEO, mountExtra: { loadSdk: fb1.loadSdk, signupFetch: signupServer(ANA).fetch } });
  let id = null;
  try {
    await flush();
    await toShellCheckout(A);
    const type = (sel, v) => { const el = A.q(sel); assert.ok(el, `premise: ${sel}`); el.value = v; el.dispatchEvent(new A.w.Event('input', { bubbles: true })); };
    A.click('[data-act="pin"]'); await flush(); A.click('[data-act="pin-done"]'); await flush();
    type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); type('#f-email', 'ana.perez@gmail.com'); await flush();
    A.click('#cta'); await flush(); await until(() => A.q('[data-act="tipc"][data-val="0"]'), 4000); A.click('[data-act="tipc"][data-val="0"]');   /* r6: the step opens once its default resolves (a member's unanswered last-tip read is bounded at 1.5 s) */ await flush(); A.click('[data-act="tip-place"]'); await flush(); await flush();
    if (!A.q('#layer .otp input[data-i="0"]') && A.q('#layer [data-act="placing-go"]')) { A.click('#layer [data-act="placing-go"]'); await flush(); await flush(); }
    const box = A.q('#layer .otp input[data-i="0"]'); assert.ok(box, 'premise: the code sheet'); box.value = '482913'; box.dispatchEvent(new A.w.Event('input', { bubbles: true })); await flush();
    A.click('#layer [data-act="otp-verify"]'); await flush(); await flush();
    const ch = sent.find((x) => x[0] === 'p' && x[1] && x[1].order_id);   // RUNTIME.endpoints.chargeOnlineOrder = /x/p
    assert.ok(ch, `premise: the charge was sent (${sent.map((x) => x[0]).join(',')})`); id = ch[1].order_id;
  } finally { A.w.close(); }
  return { storage, id, RT };
}
test('Pedido recibido · frame 7: a guest card order\'s paid return shows the account offer (phone + email pre-filled); «Crear mi cuenta» redeems the grant and signs in — the offer gone', async () => {
  const { storage, id, RT } = await guestPaidOrder();
  // the paid return: a NEW page load on the same device storage
  const fb = fakeFirebase(); const su = []; const CT = await adminCt('u_new');
  const suFetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop(); const b = i && i.body ? JSON.parse(i.body) : null; su.push([ep, b]);
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false }
      : ep === 'redeemSignupGrant' ? { ok: true, token: CT, is_new: true, name: 'Ana', completion: 'complete' } : { ok: true };
    return { status: 200, json: async () => j }; };
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid' } : { ok: false }) });
  const B = bootShell({ storage, auth: 'guest', runtime: RT, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, mountExtra: { loadSdk: fb.loadSdk, signupFetch: suFetch } });
  try {
    await flush(); await flush(); await flush(800);
    assert.equal(txt(B.q('.mk-title')), 'Pedido recibido', '🔴 PR-7: the paid return lands on the order screen');
    assert.ok(B.q('.mk-sheet .guestcard.offer'), '🔴 PR-7: the offer in the order sheet');
    const recB = JSON.parse(recOf(storage.getItem('capp:active_order')) || 'null');
    assert.ok(recB && recB.order && recB.order.grant === null, '🔴 PED-r2-9: the live signup grant is NEVER written to the device record');
    assert.equal(B.q('#offer-phone') && B.q('#offer-phone').value, '+504 9999-0000', 'the verified phone pre-filled');
    assert.equal(B.q('#offer-email') && B.q('#offer-email').value, 'ana.perez@gmail.com', 'the order\'s email pre-filled');
    const kids = [...B.q('.mk-sheet').children].map((x) => x.className.split(' ')[0]);
    assert.ok(kids.indexOf('guestcard') < kids.indexOf('mk-card'), 'v6\'s .rw slot: before the delivery details');
    B.click('[data-act="offer-create"]'); await flush(); await flush(); await flush();
    const r = su.find((x) => x[0] === 'redeemSignupGrant');
    assert.ok(r, '🔴 PR-7: «Crear mi cuenta» redeems the grant'); assert.equal(r[1].grant, 'sg_1'); assert.equal(r[1].email, 'ana.perez@gmail.com');
    assert.equal(r[1].as_guest, true, '🔴 G3-SHELL: a tab settled as a guest redeems as_guest (and nothing else names who redeems)');
    assert.deepEqual(fb.calls.ct, [CT], '🔴 PR-7: signed in with the redeemed custom token (no second code)');
    assert.equal(fb.user, 'u_new', '🔴 PR-7-KEEP: the offer\'s own sign-in was undone (the SDK ends signed out)');
    assert.equal(fb.calls.out, 0, '🔴 PR-7-KEEP: a compensating sign-out ran on the offer\'s own sign-in');
    assert.equal(B.ui.state.member && B.ui.state.member.uid, 'u_new', '🔴 PR-7-KEEP: the new account is not the admitted member');
    assert.equal(su.filter((x) => x[0] === 'requestOtp').length, 0, 'no second code');
    assert.equal(B.q('.guestcard.offer'), null, '🔴 PR-7: the offer is gone for the member');
  } finally { B.w.close(); }
});
// r3 (re-anchor r3-rs-14): the SEAL is the only guard once the device's stamp is HERS again after this tab left — her other tab re-admitted
// her (the same stamp) before this page unloaded; a late write of the leaving tab still lands nothing
test('r3 (re-anchor r3-rs-14) SEAL: she signs out here, her OTHER tab re-admits her (the same stamp returns) — «Listo» in the leaving tab still lands nothing', async () => {
  const { S, fb, st } = await dirBoot();
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush(); S.click('#layer [data-act="addr-new"]'); await flush();
    assert.ok(S.q('[data-act="pin-done"]'), 'premise: Inicio\'s pin editor is open');
    await signOutNow(fb);
    assert.equal(S.replaced.length, 1, 'premise: this tab left (the page is still alive)');
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_ana' }));   // her completion mark (switchTo's writer format)
    const { S: C } = await relaunch(st, 'u_ana');   // her other tab: the same device storage — she is admitted there again
    try { await flush(); assert.equal(st.getItem(OWNER), 'u:u_ana', 'premise: the device\'s stamp is hers again'); } finally { C.w.close(); }
    assert.equal(recOf(st.getItem('capp:guest_loc')), null, 'premise: no location on the device before the late tap');
    if (S.q('[data-act="pin-done"]')) { S.click('[data-act="pin-done"]'); await flush(); }   // a tap that slipped through (jsdom ignores inert)
    assert.equal(recOf(st.getItem('capp:guest_loc')), null, '🔴 R3-SEAL: the leaving tab writes nothing, even under her own returned stamp');
  } finally { S.w.close(); }
});
// r3 (identity, advisor 11-20): a tab that goes STALE while its owner check is still held (the SDK unresolved) never settles afterwards —
// no stamp, no mismatch wipe of the identity that holds the device now
test('r3 (identity) PRESETTLE: a tab stale while its gate is HELD, then its SDK resolves (guest) — no stamp written, Bob\'s records untouched', async () => {
  const { S: S0, st } = await dirBoot(); S0.w.close();   // the device: Ana's (her stamp, her records)
  const gA = { q: [] };
  const { S: A } = await relaunch(st, null, { fbOpts: { persisted: null, authGate: gA }, noFlush: true });   // tab A: the SDK not resolved yet
  try {
    await flush();
    assert.equal(gA.q.length, 1, 'premise: tab A\'s first auth state is held (its owner check waits)');
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));   // Bob's completion mark (switchTo's writer format)
    const { S: B } = await relaunch(st, 'u_bob');   // tab B: Bob admitted on the same device
    try {
      await flush(); assert.equal(st.getItem(OWNER), 'u:u_bob', 'premise: the device is Bob\'s (tab B stamped it)');
      B.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); const u = B.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
      B.click('.seg [data-val="delivery"]'); await flush();   // the store's own cart writer
    } finally { B.w.close(); }
    const cart = recOf(st.getItem('capp:x_pizza:cart')); assert.ok(cart, 'premise: Bob\'s cart is on the device');
    A.w.dispatchEvent(new A.w.StorageEvent('storage', { key: OWNER })); await flush();   // the browser tells tab A the stamp changed
    assert.equal(A.replaced.length, 1, 'premise: tab A is stale and left');
    for (const f of gA.q.splice(0)) f(); await flush(); await flush(); await flush();   // tab A's SDK resolves (guest) after it left
    assert.equal(st.getItem(OWNER), 'u:u_bob', '🔴 PRESETTLE: a tab that left writes no stamp');
    assert.equal(recOf(st.getItem('capp:x_pizza:cart')), cart, '🔴 PRESETTLE: another identity\'s records are untouched (no mismatch wipe)');
  } finally { A.w.close(); }
});
// r3 (identity, advisor 11-20): the ONE stamping place (ownBy) refuses once LEAVING — the sign-in sheet's «Listo» landing after this tab
// left (another tab admitted Bob) never rewrites his stamp
test('r3 (identity) SHEET-RACE: the sheet\'s «Listo» lands AFTER this tab left (another tab admitted Bob) — Bob\'s stamp and completion mark stay his', async () => {
  const fb = fakeFirebase(); const srv = signupServer(ANA); const storage = memStorage();
  const A = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } });
  try {
    await flush(); await flush();
    await signInViaSheet(A);
    assert.ok(suHost(A).querySelector('[data-su="finish"]'), 'premise: the sheet waits on «Listo»');
    storage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));   // Bob's completion mark (switchTo's writer format)
    const { S: B } = await relaunch(storage, 'u_bob');   // tab B: the same device storage — Bob is admitted there
    try { await flush(); assert.equal(storage.getItem(OWNER), 'u:u_bob', 'premise: the device is Bob\'s (tab B stamped it)'); } finally { B.w.close(); }
    A.w.dispatchEvent(new A.w.StorageEvent('storage', { key: OWNER })); await flush();   // the browser tells tab A the stamp changed
    assert.equal(A.replaced.length, 1, 'premise: tab A is stale and left');
    A.click(suHost(A).querySelector('[data-su="finish"]')); await flush(); await flush();   // a tap that slipped through (jsdom ignores inert)
    assert.equal(storage.getItem(OWNER), 'u:u_bob', '🔴 SHEET-RACE: Bob\'s stamp is never overwritten by a tab that left');
    assert.equal(JSON.parse(storage.getItem('capp:member_complete')).uid, 'u_bob', '🔴 SHEET-RACE: no completion mark of hers lands');
  } finally { A.w.close(); }
});
// r3 (identity, advisor 11-20): once a tab is LEAVING nothing admits or stamps. The race: this tab's «Crear mi cuenta» redeem is in flight,
// another tab admits Bob (the device's stamp is his) ⇒ this tab is stale and leaves; the redeem reply lands after — the new account is
// never signed in or admitted HERE, Bob's stamp is never overwritten, his records are never re-labelled as the new account's
test('r3 (identity) OFFER-RACE: the offer\'s redeem lands AFTER this tab left (another tab admitted Bob) — no sign-in, no admission, Bob\'s stamp and records stay his', async () => {
  const { storage, id, RT } = await guestPaidOrder();
  let release = null; const held = new Promise((r) => { release = r; });
  const fb = fakeFirebase(); const su = [];
  const suFetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop(); const b = i && i.body ? JSON.parse(i.body) : null; su.push([ep, b]);
    if (ep === 'redeemSignupGrant') await held;
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false }
      : ep === 'redeemSignupGrant' ? { ok: true, token: 'ct:u_new', is_new: true, name: 'Ana', completion: 'complete' } : { ok: true };
    return { status: 200, json: async () => j }; };
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid' } : { ok: false }) });
  const A = bootShell({ storage, auth: 'guest', runtime: RT, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, mountExtra: { loadSdk: fb.loadSdk, signupFetch: suFetch } });
  try {
    await flush(); await flush(); await flush(800);
    assert.ok(A.q('.mk-sheet .guestcard.offer'), 'premise: the offer in the order sheet');
    A.click('[data-act="offer-create"]'); await flush(); await flush();
    assert.ok(su.some((x) => x[0] === 'redeemSignupGrant'), 'premise: the redeem is in flight (held)');
    storage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));   // Bob's completion mark (switchTo's writer format)
    const { S: B } = await relaunch(storage, 'u_bob');   // tab B: the same device storage — Bob is admitted there
    try { await flush(); assert.equal(storage.getItem(OWNER), 'u:u_bob', 'premise: the device is Bob\'s (tab B stamped it)'); } finally { B.w.close(); }
    const recs = keysOf(storage).filter((k) => /^capp:(?:active_order|[^:]+:(?:cart|placed|sent_order))$/.test(k)).sort();
    A.w.dispatchEvent(new A.w.StorageEvent('storage', { key: OWNER }));   // the browser tells tab A the stamp changed
    await flush();
    assert.equal(A.replaced.length, 1, 'premise: tab A is stale and left');
    release(); await flush(); await flush(); await flush();   // the redeem reply lands after the leave
    assert.deepEqual(fb.calls.ct, [], '🔴 OFFER-RACE: a tab that left never signs the new account in');
    assert.equal(storage.getItem(OWNER), 'u:u_bob', '🔴 OFFER-RACE: Bob\'s stamp is never overwritten — his records are never re-labelled');
    assert.equal(JSON.parse(storage.getItem('capp:member_complete')).uid, 'u_bob', '🔴 OFFER-RACE: no completion mark of the new account lands');
    assert.ok(!/u_new/.test(storage.getItem('capp:member_profile') || ''), '🔴 OFFER-RACE: no member profile of the new account lands');
    assert.deepEqual(keysOf(storage).filter((k) => /^capp:(?:active_order|[^:]+:(?:cart|placed|sent_order))$/.test(k)).sort(), recs, 'the device records are untouched by the late reply');
  } finally { A.w.close(); }
});
// Codex #428 #3: Bob's ownership lands right AFTER the adapter resolved (the slot's own last check passed) — `flipAt` = which read of the
// device's stamp after the landing sees it: 2 = the offer's post-slot re-check; 3 = signedIn()'s completion write (its stale leave)
async function offerAfterSlot(flipAt) {
  const { storage: base, id, RT } = await guestPaidOrder();
  base.setItem('capp:device_account', JSON.stringify({ v: 1, account: true, e164: '+50499990001' }));   // Bob's phone, remembered on this device
  const fb0 = fakeFirebase(), CT = await adminCt('u_new'); let landed = false, n = 0; const trace = [];
  let wrapped = false; const fb = { ...fb0, get user() { return fb0.user; }, calls: fb0.calls, loadSdk: async () => { const x = await fb0.loadSdk(); if (!wrapped) { wrapped = true; const ct = x.authMod.signInWithCustomToken; x.authMod.signInWithCustomToken = async (...a) => { const r = await ct(...a); landed = true; return r; }; } return x; } };
  const storage = { getItem: (k) => { if (landed && k === 'capp:member_owner') { trace.push(++n); if (n === flipAt) base.setItem('capp:member_owner', 'u:u_bob'); } return base.getItem(k); },
    setItem: (k, v) => base.setItem(k, v), removeItem: (k) => base.removeItem(k), key: (i) => base.key(i), get length() { return base.length; }, _m: base._m };
  const suFetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop();
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false }
      : ep === 'redeemSignupGrant' ? { ok: true, token: CT, is_new: true, name: 'Ana', completion: 'complete' } : { ok: true };
    return { status: 200, json: async () => j }; };
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid' } : { ok: false }) });
  const A = bootShell({ storage, auth: 'guest', runtime: RT, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, mountExtra: { loadSdk: fb.loadSdk, signupFetch: suFetch } });
  await flush(); await flush(); await flush(800);
  assert.ok(A.q('.mk-sheet .guestcard.offer'), 'premise: the offer in the order sheet');
  A.click('[data-act="offer-create"]'); await flush(); await flush(); await flush(); await flush();
  return { A, fb, base, trace };
}
test('Codex #428 #3 OFFER-AFTER-SLOT: Bob\'s ownership lands right after the adapter resolved — the offer\'s landed sign-in is undone, never admitted', async () => {
  const { A, fb, base, trace } = await offerAfterSlot(2);
  try {
    assert.ok(trace.length >= 2, `premise: the stamp was read after the landing (${trace})`);
    assert.equal(base.getItem('capp:member_owner'), 'u:u_bob', 'premise: Bob\'s stamp');
    assert.notEqual(fb.user, 'u_new', '🔴 OFFER-AFTER-SLOT: the stale tab\'s landed sign-in stays on the browser over Bob\'s device');
    assert.ok(!A.ui.state.member, '🔴 OFFER-AFTER-SLOT: the stale tab admitted the new account');
    assert.equal(JSON.parse(base.getItem('capp:device_account')).e164, '+50499990001', '🔴 OFFER-AFTER-SLOT: Bob\'s remembered phone was overwritten');
  } finally { A.w.close(); }
});
test('Codex #428 #3 SIGNEDIN-ABORT: Bob\'s ownership lands at the completion write (its stale leave) — signedIn() stops: Bob\'s phone kept, no admission', async () => {
  const { A, base, trace } = await offerAfterSlot(3);
  try {
    assert.ok(trace.length >= 3, `premise: the completion write read the stamp (${trace})`);
    assert.ok(!A.ui.state.member, '🔴 SIGNEDIN-ABORT: the leaving tab admitted the new account');
    assert.equal(JSON.parse(base.getItem('capp:device_account')).e164, '+50499990001', '🔴 SIGNEDIN-ABORT: signedIn() kept going after its completion write sealed the tab — Bob\'s remembered phone overwritten');
  } finally { A.w.close(); }
});
// Codex #427 #1: the same race with the cross-tab notification DELAYED — the slot revalidates the device's CURRENT stamp itself
test('Codex #427 #1 OFFER-DELAYED: the redeem reply lands after another tab admitted Bob, BEFORE this tab hears of it (the storage event delayed) — no sign-in, no admission, Bob\'s stamp stays his', async () => {
  const { storage, id, RT } = await guestPaidOrder();
  let release = null; const held = new Promise((r) => { release = r; });
  const fb = fakeFirebase(); const su = []; const CT = await adminCt('u_new');
  const suFetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop(); const b = i && i.body ? JSON.parse(i.body) : null; su.push([ep, b]);
    if (ep === 'redeemSignupGrant') await held;
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false }
      : ep === 'redeemSignupGrant' ? { ok: true, token: CT, is_new: true, name: 'Ana', completion: 'complete' } : { ok: true };
    return { status: 200, json: async () => j }; };
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid' } : { ok: false }) });
  const A = bootShell({ storage, auth: 'guest', runtime: RT, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, mountExtra: { loadSdk: fb.loadSdk, signupFetch: suFetch } });
  try {
    await flush(); await flush(); await flush(800);
    assert.ok(A.q('.mk-sheet .guestcard.offer'), 'premise: the offer in the order sheet');
    A.click('[data-act="offer-create"]'); await flush(); await flush();
    assert.ok(su.some((x) => x[0] === 'redeemSignupGrant'), 'premise: the redeem is in flight (held)');
    storage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));   // Bob's completion mark (switchTo's writer format)
    const { S: B } = await relaunch(storage, 'u_bob');   // tab B: the same device storage — Bob is admitted there
    try { await flush(); assert.equal(storage.getItem(OWNER), 'u:u_bob', 'premise: the device is Bob\'s (tab B stamped it)'); } finally { B.w.close(); }
    const recs = keysOf(storage).filter((k) => /^capp:(?:active_order|[^:]+:(?:cart|placed|sent_order))$/.test(k)).sort();
    assert.equal(A.replaced.length, 0, 'premise: tab A has NOT heard of the change (no storage event yet)');
    release(); await flush(); await flush(); await flush();   // the redeem reply lands while tab A still believes it is the guest
    assert.deepEqual(fb.calls.ct, [], '🔴 OFFER-DELAYED: the late grant signed the new account in over Bob\'s device (the shared SDK flipped, even if undone after)');
    assert.notEqual(fb.user, 'u_new', '🔴 OFFER-DELAYED: the late grant signed the new account in over Bob\'s device');
    assert.equal(A.q('#su-host.open'), null, '🔴 OFFER-DELAYED: the stale tab opened the sign-in sheet');
    assert.equal(storage.getItem(OWNER), 'u:u_bob', '🔴 OFFER-DELAYED: Bob\'s stamp is overwritten');
    assert.equal(JSON.parse(storage.getItem('capp:member_complete')).uid, 'u_bob', '🔴 OFFER-DELAYED: a completion mark of the new account landed');
    assert.ok(!/u_new/.test(storage.getItem('capp:member_profile') || ''), '🔴 OFFER-DELAYED: a member profile of the new account landed');
    assert.deepEqual(keysOf(storage).filter((k) => /^capp:(?:active_order|[^:]+:(?:cart|placed|sent_order))$/.test(k)).sort(), recs, 'the device records are untouched by the late reply');
  } finally { A.w.close(); }
});
test('Codex #427 #1 OFFER-SDK: while the redeem is in flight the SHARED SDK becomes Bob (another tab\'s sign-in, its callback not delivered here) — the late grant never signs over him', async () => {
  const { storage, id, RT } = await guestPaidOrder();
  let release = null; const held = new Promise((r) => { release = r; });
  const fb = fakeFirebase(); const su = []; const CT = await adminCt('u_new');
  const suFetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop(); const b = i && i.body ? JSON.parse(i.body) : null; su.push([ep, b]);
    if (ep === 'redeemSignupGrant') await held;
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false }
      : ep === 'redeemSignupGrant' ? { ok: true, token: CT, is_new: true, name: 'Ana', completion: 'complete' } : { ok: true };
    return { status: 200, json: async () => j }; };
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid' } : { ok: false }) });
  const A = bootShell({ storage, auth: 'guest', runtime: RT, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, mountExtra: { loadSdk: fb.loadSdk, signupFetch: suFetch } });
  try {
    await flush(); await flush(); await flush(800);
    assert.ok(A.q('.mk-sheet .guestcard.offer'), 'premise: the offer in the order sheet');
    A.click('[data-act="offer-create"]'); await flush(); await flush();
    assert.ok(su.some((x) => x[0] === 'redeemSignupGrant'), 'premise: the redeem is in flight (held)');
    fb.flip('u_bob');   // the browser's shared SDK persistence is Bob's now (tab B signed him in); no stamp yet, no callback here
    release(); await flush(); await flush(); await flush();   // the redeem reply lands while tab A still believes it is the guest
    assert.deepEqual(fb.calls.ct, [], '🔴 OFFER-SDK: the late grant signed in over the SDK\'s current user');
    assert.equal(fb.user, 'u_bob', '🔴 OFFER-SDK: Bob is no longer the SDK\'s user');
  } finally { A.w.close(); }
});
// ── «Pedido recibido» stage 2: the LIVE status, in place, from order_tracking/{token} (RTDB REST stream) — the record from the REAL
// writer (create-order-build.buildCreateOrderUpdates) and its transitions on the paths index.js writes (status / delivered_at /
// cancelled_at, driver_name, is_active_drop via tracking-mirror.stackedWaitingTxn) ──
const FN_REQ = createRequire(join(ROOT, 'xpizza-functions/x.js'));
const { buildCreateOrderUpdates } = FN_REQ('./create-order-build'), { orderBreakdownCents } = FN_REQ('./order-money'), { stackedWaitingTxn } = FN_REQ('./tracking-mirror');
function trackingRecordOf(token, orderType = 'delivery') {   // the REAL writer's public tracking node for a placed order
  const fields = { customer_name: 'Ana', customer_phone: '99990000', customer_email: 'a@b.hn', notes: '', pickup_time: 'standard', items_text: '1x Plato',
    payment_method: 'cash', address_detected: 'Col. Prueba, SPS', address_details: 'Portón negro', maps_link: 'm', waze_link: 'w', items: [{ name: 'Plato', qty: 1 }] };
  const u = buildCreateOrderUpdates({ orderId: 'XP-1', orderType, now: T0, trackingToken: token, total: 340, lat: 15.52, lng: -88.04, fields,
    hubSnap: { hub_lat: 15.5, hub_lng: -88.0, restaurant_name: 'X. Pizza', restaurant_phone: '+504' }, restaurantId: 'x_pizza', priceBreakdown: orderBreakdownCents(340, 'x_pizza'),
    facturaPriced: { items: [] }, cashTenderedCents: 34000, freeOrder: false, rewardStamp: {} });
  const rec = u[`order_tracking/${token}`]; assert.ok(rec && rec.status === 'new', 'premise: the writer\'s tracking node');
  return rec;
}
function fakeES() {
  const made = [];
  class ES { constructor(url) { this.url = url; this.l = {}; this.closed = false; made.push(this); } addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); } close() { this.closed = true; }
    emit(type, path, data) { for (const f of this.l[type] || []) f({ type, data: JSON.stringify({ path, data }) }); } }
  return { ES, made };
}
test('Pedido recibido · live: the order screen follows order_tracking/{token} in place — preparing → stacked (is_active_drop false) → out with the driver → delivered (the stream closed); the window «Llega a – b» from S5\'s prep', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12';
  const pub = { prep_eta_min: 25 };
  const readPublic = async (u) => ({ ok: true, json: async () => (u.endsWith('/public.json') ? pub : null) });
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic, mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush(); await placeShellCash(S); await flush();
    assert.equal(made.length, 1, '🔴 PR-live: ONE stream'); assert.equal(made[0].url, `https://rtdb.test/order_tracking/${TOKEN}.json`, '🔴 PR-live: the public node by token');
    assert.match(txt(S.q('.mk-window')) || '', /^Llega \d{1,2}:\d{2}/, '🔴 PR-window: «Llega a – b»');
    const es = made[0]; let rec = trackingRecordOf(TOKEN);
    es.emit('put', '/', rec); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', 'the writer\'s «new»');
    es.emit('put', '/status', 'preparing'); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Tu pedido se está preparando', '🔴 PR-live: preparing, in place');
    assert.equal(S.ui.store(), null, 'still the shell\'s order screen');
    es.emit('put', '/driver_name', 'Carlos'); es.emit('put', '/status', 'out_for_delivery'); es.emit('put', '/is_active_drop', stackedWaitingTxn(undefined)); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Carlos va en camino', '🔴 PR-stacked: is_active_drop false ⇒ «va en camino»');
    assert.equal(txt(S.q('.ssub')), 'Tu repartidor tiene una parada rápida en camino a la tuya, luego va directo hacia vos.', '🔴 PR-stacked: the tracker\'s line (status-view)');
    assert.equal(txt(S.q('.drivercard .t b')), 'Carlos'); assert.equal(S.q('.pincard'), null, 'no PIN on the record ⇒ no PIN card');
    es.emit('put', '/is_active_drop', true); es.emit('patch', '/', { driver_location: { lat: 15.51, lng: -88.03 } }); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Carlos está en camino', '🔴 PR-live: the active drop');
    assert.equal(txt(S.q('.ssub')), '', 'no ETA minutes without a real ETA (owner rule)');
    es.emit('put', '/status', 'delivered'); es.emit('put', '/delivered_at', T0 + 40 * 60e3); await flush();
    assert.equal(txt(S.q('.mk-title')), '¡Pedido entregado!', '🔴 PR-live: delivered');
    assert.equal(es.closed, true, '🔴 PR-live: the stream closed on a final state');
  } finally { S.w.close(); }
});
test('Pedido recibido · live: a claim with no driver name says the tracker\'s calm copy (status-view); the cancelled path ⇒ «Pedido cancelado» and the stream closed; leaving the screen closes the stream', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12';
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush(); await placeShellCash(S); await flush();
    const es = made[0]; es.emit('put', '/', trackingRecordOf(TOKEN)); es.emit('put', '/status', 'out_for_delivery'); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Tu pedido va en camino', '🔴 PR-nameless: the tracker\'s calm headline');
    assert.equal(txt(S.q('.ssub')), 'Pronto llegará a tu dirección', '🔴 PR-nameless: its sub');
    es.emit('put', '/status', 'cancelled'); es.emit('put', '/cancelled_at', T0 + 5 * 60e3); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Pedido cancelado', '🔴 PR-cancel'); assert.equal(es.closed, true, '🔴 PR-cancel: the stream closed');
  } finally { S.w.close(); }
  const { ES: ES2, made: m2 } = fakeES();
  const N = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES2 }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try { await flush(); await placeShellCash(N); await flush(); N.click('[data-act="order-close"]'); await flush(); assert.equal(m2[0].closed, true, '🔴 PR-live: close ⇒ the stream closed'); } finally { N.w.close(); }
});
// ── MOCKUP-capp-native-store-update (owner 2026-11-01: A + B, «Ahora no», state 3 without a reference, state 4 = one cart line) —
// the INSTALLED app; the signals are INJECTED here (runtime.store from runtime.store_urls; the «latest native build» signal) ──
const STORE_RT = { ...RUNTIME, native: true, store: { name: 'App Store', url: 'https://apps.apple.com/app/id1234567890' } };
const F426 = (script) => (u, i) => { if (u.startsWith('/x/q')) return quoteOk(u, i); if (u.startsWith('/x/c')) { const n = script.shift(); return n === 'network' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ status: n.status, ok: n.status === 200, json: async () => n.json }); } return Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: false }) }); };
async function toShellPlace(S) {
  await toShellCheckout(S);
  const type = (sel, v) => { const el = S.q(sel); assert.ok(el, `premise: ${sel}`); el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
  S.click('[data-act="pin"]'); await flush(); S.click('[data-act="pin-done"]'); await flush();
  type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); await flush();
  S.click('[data-act="pay"][data-val="cash"]'); await flush();
  S.click('#cta'); await flush();   /* r7 (owner 11-09): cash never reaches the tip step — «Hacer pedido» places directly */
  S.click('#layer [data-act="placing-go"]'); await flush(); await flush();
}
const GEO_OK2 = { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) };
test('store-update state 2: the installed app\'s 426 on a send ⇒ the calm sheet «Actualizá la app para hacer pedidos» + «Abrir App Store» (opens the store URL) + «Ahora no» (closes; nothing re-sent)', async () => {
  const opened = [];
  const S = bootShell({ runtime: STORE_RT, apiFetch: F426([{ status: 426, json: { error: 'client_update_required', app: 'orders', required_compat: 3 } }]), geolocation: GEO_OK2 });
  try {
    S.w.open = (u) => { opened.push(u); return null; };
    await flush(); await toShellPlace(S);
    assert.equal(txt(S.q('#layer .errsheet h2')), 'Actualizá la app para hacer pedidos', '🔴 SU-2: the drawn sheet');
    assert.equal(txt(S.q('#layer .errsheet p')), 'Esta versión ya no puede enviar pedidos. Tu carrito se guarda tal cual y te espera cuando volvás.');
    assert.deepEqual(S.qa('#layer .errsheet .acts button').map((b) => b.textContent), ['Abrir App Store', 'Ahora no'], '🔴 SU-2: the drawn actions');
    assert.ok(S.q('#layer .errsheet .icon.calm'), 'the calm icon, never the error red');
    S.click('#layer [data-act="store-open"]'); await flush();
    assert.deepEqual(opened, ['https://apps.apple.com/app/id1234567890'], '🔴 SU-2: «Abrir App Store» opens the store URL');
    S.click('#layer [data-act="lclose"]'); await flush();
    assert.equal(S.q('#layer .errsheet'), null, '«Ahora no» closes'); assert.equal(S.ui.store().ui.state.screen, 'checkout', 'back on the checkout as it was');
  } finally { S.w.close(); }
});
test('store-update state 3: a 426 while the identity is kept in flight ⇒ «Actualizá la app para seguir» + «Tu carrito también se guarda.» — no order reference', async () => {
  const S = bootShell({ runtime: STORE_RT, apiFetch: F426(['network', { status: 426, json: { error: 'client_update_required', app: 'orders', required_compat: 3 } }]), geolocation: GEO_OK2 });
  try {
    await flush(); await toShellPlace(S);
    assert.ok(S.q('#layer [data-act="err-retry"]'), 'premise: the lost send ⇒ «Sin conexión» with «Reintentar»');
    S.click('#layer [data-act="err-retry"]'); await flush(); await flush(); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), 'Actualizá la app para seguir', '🔴 SU-3: the in-flight sheet');
    assert.equal(txt(S.q('#layer .errsheet .note')), 'Tu carrito también se guarda.');
    assert.ok(!/Referencia/.test(txt(S.q('#layer .errsheet')) || ''), '🔴 SU-3: no order reference (owner)');
    assert.deepEqual(S.qa('#layer .errsheet .acts button').map((b) => b.textContent), ['Abrir App Store', 'Ahora no']);
  } finally { S.w.close(); }
});
test('store-update: WITHOUT a store (no runtime.store_urls yet, or the website) a 426 shows NO store sheet — today\'s shared behaviour stays (advisor ruling (i))', async () => {
  const S = bootShell({ runtime: { ...RUNTIME, native: true }, apiFetch: F426([{ status: 426, json: { error: 'client_update_required', app: 'orders', required_compat: 3 } }]), geolocation: GEO_OK2 });
  try { await flush(); await toShellPlace(S); assert.ok(!/Actualizá la app/.test(txt(S.q('#layer')) || ''), '🔴 SU-none: no store sheet without a store'); assert.equal(S.q('[data-act="store-open"]'), null); } finally { S.w.close(); }
});
test('store-update: with a store, the shared coordinator gets a NO-RELOAD adapter (a bundled app cannot reload itself newer; the store sheet replaces its notice)', async () => {
  const reg = []; const SCstub = { inert: false, registerAdapter: (a) => reg.push(a), identity: { build: 'b2' } };
  const S = bootShell({ runtime: STORE_RT, mountExtra: { SherpaClient: SCstub } });
  try { await flush(); assert.equal(reg.length, 1, '🔴 SU-adapter: registered'); assert.equal(reg[0].canReload({ mode: 'checkout' }), false, '🔴 SU-adapter: never reloads'); assert.equal(typeof reg[0].notice, 'function'); } finally { S.w.close(); }
  const reg2 = []; const N = bootShell({ runtime: { ...RUNTIME, native: true }, mountExtra: { SherpaClient: { inert: false, registerAdapter: (a) => reg2.push(a), identity: { build: 'b2' } } } });
  try { await flush(); assert.equal(reg2.length, 0, 'no store ⇒ no adapter (today\'s behaviour)'); } finally { N.w.close(); }
});
test('store-update state 4: back from the store on a NEW build ⇒ the cart says «App actualizada. Tu carrito sigue aquí.» once; closed ⇒ gone; the same build ⇒ never', async () => {
  const storage = memStorage({ 'capp:app_build': 'b1' });
  const S = bootShell({ storage, runtime: { ...RUNTIME, native: true }, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try {
    await flush();
    assert.equal(storage.getItem('capp:app_build'), 'b2', 'the device records the new build at once');
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    const ui = S.ui.store().ui; const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
    ui.cart.inc(plain.key); ui.render(); S.click('#cart-bar'); await flush();
    assert.equal(txt(S.q('#layer .cartnote')), 'App actualizada. Tu carrito sigue aquí.', '🔴 SU-4: the one cart line');
    S.click('#layer [data-act="cartclose"]'); await flush(); S.click('#cart-bar'); await flush();
    assert.ok(!S.qa('#layer .cartnote').some((n) => /App actualizada/.test(n.textContent)), '🔴 SU-4: gone once the cart was closed');
  } finally { S.w.close(); }
  const s2 = memStorage({ 'capp:app_build': 'b2' });
  const N = bootShell({ storage: s2, runtime: { ...RUNTIME, native: true }, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try {
    await flush(); N.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    const ui = N.ui.store().ui; const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
    ui.cart.inc(plain.key); ui.render(); N.click('#cart-bar'); await flush();
    assert.ok(!N.qa('#layer .cartnote').some((n) => /App actualizada/.test(n.textContent)), 'the same build ⇒ no line');
  } finally { N.w.close(); }
});
test('store-update state 1: with a store AND the «newer build» signal — the Inicio line A «Hay una versión nueva de la app.» + «Actualizar» (opens the store, hidden until the next day); the Cuenta row B; no signal ⇒ neither', async () => {
  const opened = [], clock = { t: T0 };
  const S = bootShell({ now: clock, runtime: STORE_RT, mountExtra: { updateAvailable: () => true } });
  try {
    S.w.open = (u) => { opened.push(u); return null; };
    await flush();
    assert.equal(txt(S.q('.home-body .closednote.hnote span')), 'Hay una versión nueva de la app.', '🔴 SU-1A: the Inicio line');
    S.click('[data-act="app-update"]'); await flush();
    assert.deepEqual(opened, ['https://apps.apple.com/app/id1234567890'], '🔴 SU-1A: «Actualizar» opens the store');
    assert.equal(S.q('[data-act="app-update"]'), null, '🔴 SU-1A: hidden after the tap');
    clock.t = T0 + 30 * 3600e3; S.click('.tabbar [data-tab="search"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush();
    assert.ok(S.q('[data-act="app-update"]'), '🔴 SU-1A: back the next day');
  } finally { S.w.close(); }
  const row = dom(CappHome.accountMemberHtml(VM({ tab: 'account', acct: { name: 'Ana', phone: '+504 9999-0000', email: 'a@b.hn', promos: true, settled: true }, updateRow: 'App Store' })));
  assert.equal(txt(row.querySelector('[data-act="app-update-row"]')), 'Actualizar la app Hay una versión nueva en App Store', '🔴 SU-1B: the Cuenta row');
  const N = bootShell({ runtime: STORE_RT });
  try { await flush(); assert.equal(N.q('[data-act="app-update"]'), null, 'no signal ⇒ no line (fail closed)'); } finally { N.w.close(); }
  const F = bootShell({ runtime: STORE_RT, mountExtra: { updateAvailable: () => false } });
  try { await flush(); assert.equal(F.q('[data-act="app-update"]'), null, '🔴 SU-1: the signal says no newer build ⇒ no line'); } finally { F.w.close(); }
});
test('store-update state 4 (frozen): back on a new build with a cart FROZEN for a placement ⇒ «App actualizada. Estamos revisando tu pedido.» above frame 10\'s line, its controls still disabled', async () => {
  const S = bootShell({ storage: owned({ ...frozenCart(), 'capp:app_build': 'b1' }), runtime: { ...RUNTIME, native: true }, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try {
    await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); S.click('#cart-bar'); await flush();
    assert.deepEqual(S.qa('#layer .cartnote .cn-l').map((x) => x.textContent), ['App actualizada. Estamos revisando tu pedido.', 'Tu pedido se está confirmando; no se puede cambiar mientras tanto.'], '🔴 SU-4b: the two drawn lines');
    assert.ok(S.qa('#layer .cline.frozen button').every((b) => b.disabled), 'frame 10 unchanged');
    assert.equal(txt(S.q('#layer [data-act="frozen-status"]')), 'Ver estado del pedido');
  } finally { S.w.close(); }
});
test('store-update r2 (state 3 safety): the in-flight sheet keeps the retained placement record and the cart byte-for-byte (nothing cleared by the sheet)', async () => {
  const storage = owned();
  const S = bootShell({ storage, runtime: STORE_RT, apiFetch: F426(['network', { status: 426, json: { error: 'client_update_required', app: 'orders', required_compat: 3 } }]), geolocation: GEO_OK2 });
  try {
    await flush(); await toShellPlace(S);
    const place0 = recOf(storage.getItem('capp:x_pizza:pending_place')), cart0 = recOf(storage.getItem('capp:x_pizza:cart'));
    assert.ok(place0 && JSON.parse(place0).dispatched >= 1, 'premise: the lost send retained its record');
    S.click('#layer [data-act="err-retry"]'); await flush(); await flush(); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), 'Actualizá la app para seguir', 'premise: state 3');
    const place1 = JSON.parse(recOf(storage.getItem('capp:x_pizza:pending_place')) || 'null');
    assert.ok(place1 && place1.order_id === JSON.parse(place0).order_id, '🔴 SU-r2-3: the retained placement record survives the sheet (same identity)');
    assert.equal(recOf(storage.getItem('capp:x_pizza:cart')), cart0, '🔴 SU-r2-3: the cart is untouched');
    S.click('#layer [data-act="lclose"]'); await flush();
    assert.ok(recOf(storage.getItem('capp:x_pizza:pending_place')), '🔴 SU-r2-3: «Ahora no» keeps it too');
  } finally { S.w.close(); }
});
test('store-update r2 (round trip): «Abrir App Store» records the store; the NEW build reopens THAT store with its cart open and the «App actualizada» line; the same build never; a first install is never «updated»', async () => {
  const storage = owned({ 'capp:app_build': 'b1' });
  const A = bootShell({ storage, runtime: STORE_RT, apiFetch: F426([{ status: 426, json: { error: 'client_update_required', app: 'orders', required_compat: 3 } }]), geolocation: GEO_OK2, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b1' } } } });
  try { A.w.open = () => null; await flush(); await toShellPlace(A); A.click('#layer [data-act="store-open"]'); await flush(); } finally { A.w.close(); }
  assert.equal(JSON.parse(recOf(storage.getItem('capp:store_handoff')) || '{}').rid, 'x_pizza', '🔴 SU-r2-2: the store left for is recorded');
  const cart0 = recOf(storage.getItem('capp:x_pizza:cart')); assert.ok(cart0, 'premise: the cart persisted');
  // the SAME build relaunched (the customer came back without updating): no reopen, the handoff kept for the real update
  const Same = bootShell({ storage, runtime: STORE_RT, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b1' } } } });
  try { await flush(); await flush(); assert.equal(Same.ui.store(), null, 'same build ⇒ Inicio as usual'); } finally { Same.w.close(); }
  assert.ok(recOf(storage.getItem('capp:store_handoff')), 'the handoff waits for the new build');
  // the NEW build: that store, its cart open, the line
  const B = bootShell({ storage, runtime: STORE_RT, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try {
    await flush(); await flush(); await flush();
    assert.equal(B.ui.store() && B.ui.store().rid, 'x_pizza', '🔴 SU-r2-2: the new build reopens THAT store');
    assert.equal(B.ui.store().ui.state.layerKind, 'cart', '🔴 SU-r2-2: with its cart open');
    assert.equal(txt(B.q('#layer .cartnote')), 'App actualizada. Tu carrito sigue aquí.', 'the drawn line');
    assert.deepEqual(JSON.parse(recOf(storage.getItem('capp:x_pizza:cart'))).lines, JSON.parse(cart0).lines, 'the cart\'s lines as they were (a 426 on the FIRST send released the identity, capp-api.js:604, so reconciliation lifts its freeze)');
    assert.equal(recOf(storage.getItem('capp:store_handoff')), null, 'one-shot');
  } finally { B.w.close(); }
  // a FIRST install (no previous build on the device): never «updated», nothing reopened; the build is recorded
  const fresh = owned({ ...frozenCart() });
  const F = bootShell({ storage: fresh, runtime: STORE_RT, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b9' } } } });
  try {
    await flush(); F.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); F.click('#cart-bar'); await flush();
    assert.ok(!F.qa('#layer .cartnote .cn-l').some((x) => /App actualizada/.test(x.textContent)), '🔴 SU-r2-3: a first install is never «updated»');
    assert.equal(fresh.getItem('capp:app_build'), 'b9', 'the first build recorded');
  } finally { F.w.close(); }
});
// ── «PEDIDOS» (owner 11-01) against getMyOrders — NOTE-getMyOrders (3a, APPROVED): a CONTRACT-FAITHFUL fake, not laxer than the note:
// GET only, no body; the token ONLY in x-firebase-id-token (customer, else 401; a tombstone 403); EXACTLY ?context=platform[&limit][&cursor]
// (else 400); one bounded page (limit 1–50, default 20) newest first with an opaque base64url {ts,id} cursor; the Row WHITELIST; active =
// a status outside {cancelled, delivered, completed}. Entries come from the REAL writer (create-order-build.attachCustomerAttribution) ──
const { attachCustomerAttribution } = FN_REQ('./create-order-build');
function userOrderEntry(uid, orderId, { ts, total, orderType = 'delivery', items_text = '1x Margherita (L250)', items = [{ name: 'Margherita', qty: 1 }], restaurantId = 'x_pizza', status = 'new' }) {
  const u = { [`orders/${orderId}`]: { status } };
  attachCustomerAttribution(u, orderId, uid, { now: ts, total, orderType, items_text, restaurantId, items, tables: FN_REQ('./test/_code-tables').codeTables(restaurantId) });   // the REAL writer, handed the tables that price the order (B5: they state the pair), as createOrder does
  return u[`user_orders/${uid}/${orderId}`];
}
// the RECEIPT detail mode = 3a's REAL projector (advisor 11-14): my-orders.js projectReceipt, loaded from the PINNED 3a ref with every
// file it requires from that same commit (test/ref-require.mjs) — not yet in this base. The ref is the ONE 3a ref that also produced
// fixtures/c3r-v2 (its handler's receipts) — feat/my-orders-3a = snapshot-v2-3a + rider-first-name-3a: the pin cell («C-3r v2 RCPT-PIN») holds both to the same blob. Replaces the hand-copied replica
// V-3 (advisor 11-27 ruling A): re-pinned to 3a's single V-3 pin fb308456f (feat/my-orders-3a-asm15 = my-orders-3a landed on asm14 + track_token)
const MO3A_REF = 'fb308456f275f11fdb6c188b732781359ba362be', MO3A_BLOB = '05f21f11636bf6846e85a8d78345a038170a3c92';
const MO3A = refLoader(ROOT, MO3A_REF);
const MOL = MO3A.require('xpizza-functions/my-orders.js'), { projectReceipt } = MOL;   // ONE 3a ref (feat/my-orders-3a): the receipt AND the list handler
// «Volver a pedir» (getMyOrders' approved delta): each recipe line gains dish_id = the store's canonical dish id for its stored key,
// from the REAL resolver (canonical-binding identityMap) over a D4-a context — here built from the SERVED menu (each dish's legacy key
// by the real itemPricingKey → its served dish_id); no context ⇒ null on every line (the server's own rule)
const MPRC = FN_REQ('./menu-pricing');
function servedCtx(rid, { drop = [] } = {}) {
  const m = PROV[rid].envelope.menu; const km = MPRC.keyModeOfTables(PROV[rid].tables);   // B5: the key mode the PUBLISHED version states (no restaurant default)
  return { availability: 'available', attached: true, usableAsIdentity: true,
    objects: m.dishes.filter((d) => d.dish_id && !drop.includes(MPRC.itemPricingKey(d, rid, km))).map((d) => ({ kind: 'dish', legacyKey: MPRC.itemPricingKey(d, rid, km), canonicalId: String(d.dish_id) })) };
}
function myOrdersServer(db, { deleted = new Set(), gate = null, orders = {}, rgate = null, rdelay = 0, contextFor = () => null, claimless = false, receipts = {}, down = null } = {}) {
  const calls = [], rx = { inflight: 0, max: 0 };
  const handler = (u, i = {}) => {
    if (down && down.on) { calls.push({ url: String(u), down: true }); return Promise.reject(new TypeError('Failed to fetch')); }   // V-3: the transport fails (never a made-up body)
    const url = new URL(u, 'https://fn.test'); calls.push({ url: url.toString(), headers: i.headers || {}, method: i.method || 'GET', body: i.body });
    const out = (status, json) => ({ status, json: async () => json });
    if ((i.method || 'GET') !== 'GET' || i.body != null) return out(400, { ok: false, reason: 'bad_request' });
    const tok = (i.headers || {})['x-firebase-id-token'];
    // the fake verifyIdToken: the Firebase ID token's payload (the real writer's JWT shape, TOK) — a string user_id AND customer === true
    // (the contract; Codex Pedidos r1), else 401
    let uid = null; try { const pl = JSON.parse(Buffer.from(String(tok).split('.')[1], 'base64url').toString()); if (pl && typeof pl.user_id === 'string' && pl.customer === true) uid = pl.user_id; } catch (_) { uid = null; }
    if (claimless) uid = null;   // C-3r W3: a token WITHOUT the customer claim (the contract's 401)
    if (!uid) return out(401, { ok: false, reason: 'unauthenticated' });
    if (deleted.has(uid)) return out(403, { ok: false, reason: 'deleted' });
    const keys = [...url.searchParams.keys()];
    if (keys.some((k) => !['context', 'limit', 'cursor', 'order_id'].includes(k)) || new Set(keys).size !== keys.length || url.searchParams.get('context') !== 'platform') return out(400, { ok: false, reason: 'bad_request' });
    if (url.searchParams.has('order_id')) {   // the detail mode: order_id ALONE, the createOrder id rule; 2 point reads; ONE uniform 404
      const id = url.searchParams.get('order_id');
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || url.searchParams.has('limit') || url.searchParams.has('cursor')) return out(400, { ok: false, reason: 'bad_request' });
      const entry = (db[uid] || {})[id], order = orders[id];
      // C-3r v2: a receipt PRODUCED by 3a's real handler (fixtures/c3r-v2) is served verbatim for its own order id (still owner-gated)
      const res = !entry || typeof entry !== 'object' || !order || typeof order !== 'object' || order.customer_uid !== uid ? out(404, { ok: false, reason: 'not_found' }) : receipts[id] ? out(receipts[id].status, JSON.parse(JSON.stringify(receipts[id].body))) : out(200, { ok: true, receipt: projectReceipt(id, entry, order) });
      if (rdelay) { rx.inflight++; rx.max = Math.max(rx.max, rx.inflight); return new Promise((ok) => VC.setTimeout(() => { rx.inflight--; ok(res); }, rdelay)); }   // a SLOW server: the prefetch cells count concurrency (on the cell's virtual clock — step 9: every shell cell has one)
      const g = typeof rgate === 'function' ? rgate(id) : rgate;   // a function ⇒ one gate per call (the overlapping-read cells)
      return g ? g.then(() => res) : res;
    }
    // the LIST mode = 3a's REAL getMyOrders handler (advisor 11-14, C-2 rider name, source (a)): makeMyOrders from the pinned 3a ref, on
    // an RTDB holding THIS fake's stores (user_orders = db, orders = orders) — its query (orderByChild ts / endBefore / limitToLast), its
    // projectRow + dish ids + display_number + the rider's first name (fnOf: owner re-checked) — no hand-composed copy. The checks above
    // stay in front (the contract's 400 / 401 / 403); the stand-ins are the token check (verifyIdToken → the claims decoded above) and
    // the rate limiter (always allowed)
    const r = { status: null, body: null };
    const resx = { set() { return resx; }, status(c) { r.status = c; return resx; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return resx; } };
    const { getMyOrders } = MOL.makeMyOrders({ getDatabase: () => fakeRtdb({ user_orders: db, orders }), getAuth: () => ({ verifyIdToken: async () => ({ uid, customer: true }) }),
      checkRateLimit: async () => ({ allowed: true }), resolveContext: async (rid) => contextFor(rid) });
    const res = getMyOrders({ method: 'GET', query: Object.fromEntries(url.searchParams), body: {}, get: (h) => (String(h).toLowerCase() === 'x-firebase-id-token' ? tok : undefined) }, resx).then(() => out(r.status, r.body));
    return gate ? gate.then(() => res) : res;   // a DELAYED answer (the identity-switch cells)
  };
  return { handler, calls, rx };
}
test('getMyOrders fake: as strict as the note — 401 without / with a non-customer token, 403 for a tombstone, 400 for an extra key / a body / a bad limit or cursor, paging exact across 45 rows (no dup, no gap), the projection a whitelist', async () => {
  const db = { u_ana: {} }; for (let k = 0; k < 45; k++) db.u_ana[`XP-${String(k).padStart(3, '0')}`] = { ...userOrderEntry('u_ana', `XP-${k}`, { ts: T0 - (k % 7) * 1000, total: 340, status: 'delivered' }), secret_internal: 'x' };
  const { handler } = myOrdersServer(db, { deleted: new Set(['u_gone']) });
  const NC = `${b64u({ alg: 'RS256' })}.${b64u({ user_id: 'u_ana', customer: false, exp: Math.floor((T0 + 3600e3) / 1000) })}.sig`;
  const call = async (q, h = { 'x-firebase-id-token': TOK('u_ana') }, extra = {}) => { const r = await handler(`https://fn.test/getMyOrders${q}`, { method: 'GET', headers: h, ...extra }); return [r.status, await r.json()]; };
  assert.equal((await call('?context=platform', {}))[0], 401); assert.equal((await call('?context=platform', { 'x-firebase-id-token': NC }))[0], 401); assert.equal((await call('?context=platform', { 'x-firebase-id-token': 'garbage' }))[0], 401);
  assert.equal((await call('?context=platform', { 'x-firebase-id-token': TOK('u_gone') }))[0], 403);
  for (const q of ['?context=platform&uid=u_x', '?context=other', '?context=platform&limit=0', '?context=platform&limit=51', '?context=platform&cursor=@@']) assert.equal((await call(q))[0], 400, q);
  assert.equal((await call('?context=platform', undefined, { body: '{}' }))[0], 400);
  const seen = []; let cursor = null;
  do { const [st, j] = await call(`?context=platform&limit=10${cursor ? `&cursor=${cursor}` : ''}`); assert.equal(st, 200); seen.push(...j.past.map((r) => r.order_id)); assert.ok(j.past.every((r) => !('secret_internal' in r)), 'the whitelist'); cursor = j.next_cursor; } while (cursor);
  assert.equal(seen.length, 45); assert.equal(new Set(seen).size, 45, 'no dup, no gap');
});
async function pedidosBoot(db, opts = {}) {
  const mo = myOrdersServer(db, opts);
  const g = g7Server();
  const fetch = async (u, i) => { const pth = u.split('?')[0];   // C-2: the rating endpoints go to the test's rating server (opts.rate)
    if (opts.rate && (pth.endsWith('/getMyRating') || pth.endsWith('/rateOrder'))) return opts.rate.handler(u, i);
    if (opts.addr && (pth.endsWith('/getMyProfile') || pth.endsWith('/useMyAddress') || pth.endsWith('/deleteMyAddress') || pth.endsWith('/editMyAddress'))) return opts.addr.handler(u, i);   // C-DIR-1 + V-10
    if (opts.fav && (pth.endsWith('/getMyFavorites') || pth.endsWith('/setFavorite'))) return opts.fav.handler(u, i);   // C-1b
    if (opts.del && pth.endsWith('/deleteAccount')) return opts.del.handler(u, i);   // C-1: the account deletion (S-3's handler bodies)
    if (opts.legal && pth.endsWith('/getSignupConfig')) return opts.legal.handler(u, i);   // C-2: the platform's legal URLs (the REAL getSignupConfig)
    if (opts.push && /CustomerPush/.test(pth)) return opts.push.handler(u, i);   // push stage 2: 3a's REAL customer-push handlers
    return pth.endsWith('/getMyOrders') ? mo.handler(u, i) : g.fetch(u, i); };
  const fb = fakeFirebase({ persisted: 'u_ana', tokExp: T0 + 3600e3, ...(opts.fbOpts || {}) });
  const S = bootShell({ auth: 'unresolved', storage: opts.storage || g7Store(G7_PROFILE({ promos: true })), runtime: opts.runtime || G7_RUNTIME, now: opts.now, url: opts.url, readPublic: opts.readPublic, ...(opts.preMount ? { preMount: opts.preMount } : {}), mountExtra: { loadSdk: fb.loadSdk, signupFetch: fetch, ...(opts.mountExtra || {}), ...(opts.routing ? { routing: true } : {}), ...(opts.mountExtra || {}) }, apiFetch: opts.apiFetch, geolocation: opts.geolocation, ...(opts.search ? { search: opts.search } : {}), ...(opts.envelope ? { envelope: opts.envelope } : {}), ...(opts.preMount ? { preMount: opts.preMount } : {}), ...(opts.dirScript ? { dirScript: opts.dirScript } : {}), ...(opts.media ? { media: opts.media } : {}) });
  if (!opts.noFlush) { await flush(); await flush(); }
  return { S, mo, fb, g };
}
test('Pedidos (member): the rows from getMyOrders (the real writer\'s entries) — the active order\'s card (status, «Orden #N» only when numbered, no tracking without its token), the past rows (store, «Sáb 11 oct · L 340», items_text AS GIVEN); the token only in the header; «Volver a pedir» hidden (interim)', async () => {
  const db = { u_ana: {
    'XP-ACT1': userOrderEntry('u_ana', 'XP-ACT1', { ts: T0 - 10 * 60e3, total: 615, status: 'preparing', items_text: '1x Carnivora (L340), 1x Crispy Bacon (L210)' }),
    'XP-OLD1': userOrderEntry('u_ana', 'XP-OLD1', { ts: Date.UTC(2026, 9, 12, 1, 42), total: 370, status: 'delivered' }),
    'LM-OLD2': userOrderEntry('u_ana', 'LM-OLD2', { ts: Date.UTC(2026, 9, 4, 2, 10), total: 455, status: 'cancelled', restaurantId: 'la_musa', items_text: '2x Pad Thai (L210)', items: [] }) } };
  const { S, mo } = await pedidosBoot(db);
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos');
    assert.equal(mo.calls.length, 1, '🔴 PED-1: ONE read per visit');
    const c = mo.calls[0], url = new URL(c.url);
    assert.deepEqual([...url.searchParams.entries()], [['context', 'platform'], ['limit', '20']], '🔴 PED-1: exactly the contract\'s query');
    const tk = c.headers['x-firebase-id-token'] || ''; assert.ok(tk.split('.').length === 3, '🔴 PED-1: the ID token in its header'); assert.ok(!c.url.includes(tk.split('.')[1]), '🔴 PED-1: never in the URL');
    const NAME = (rid) => SC.complete.body.restaurants.find((r) => r.restaurant_id === rid).name;   // the directory's own names (data)
    const card = S.q('.ocard.active');
    assert.equal(txt(card.querySelector('.t b')), NAME('x_pizza')); assert.equal(txt(card.querySelector('.st')), 'Tu pedido se está preparando', 'the v6 status words');
    assert.ok(!/Orden #/.test(txt(card.querySelector('.t span'))), 'no number on the row ⇒ no «Orden #»');
    // V-3 (b), design (A) approved: a member's live server row IS trackable from any device — «Ver seguimiento» reads the receipt ONCE for its
    // token (V3-XDEV / V3-XDEV-FINAL); the list itself still carries none
    assert.ok(card.querySelector('[data-act="go-order"]'), 'a member\'s live server row ⇒ «Ver seguimiento» (cross-device, V-3 b)');
    assert.equal(txt(card.querySelector('.items')), '1x Carnivora (L340), 1x Crispy Bacon (L210)', '🔴 PED-1: items_text as given');
    const rows = S.qa('.orows .orow').map((r) => [txt(r.querySelector('.t b')), txt(r.querySelector('.t .m'))]);
    assert.deepEqual(rows, [[NAME('x_pizza'), 'Dom 11 oct · L 370'], [NAME('la_musa'), 'Sáb 3 oct · L 455']], '🔴 PED-1: the past rows, newest first, v6\'s date');
    assert.equal(S.q('[data-act="reorder"]'), null, '🔴 PED-1: «Volver a pedir» hidden until dish_id ships'); assert.equal(S.q('.otabs'), null, 'no tabs without the second one');
  } finally { S.w.close(); }
});
test('Pedidos: a refused / failed read (401, 403, offline) claims NO empty state; a guest gets v6\'s empty state with NO read', async () => {
  // C-3r W3: every refusal the title names RUNS — 401 (a token without the customer claim: the server's own 401), 403 (tombstone),
  // offline (the transport rejects)
  const OFFLINE = { then: () => Promise.reject(new Error('network')) };
  for (const [label, opts] of [['401 unauthenticated', { claimless: true }], ['403 tombstone', { deleted: new Set(['u_ana']) }], ['offline', { gate: OFFLINE }]]) {
    const { S, mo } = await pedidosBoot({ u_ana: {} }, opts);
    try { S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); assert.ok(mo.calls.length >= 1, `premise: ${label} — the read was made`); assert.equal(S.q('.oempty'), null, `🔴 PED-2: ${label} ⇒ never «Todavía no tenés pedidos»`); } finally { S.w.close(); }
  }
  const G = bootShell({ runtime: { ...RUNTIME, guestCardOnly: true } });
  try {
    await flush(); G.click('.tabbar [data-tab="orders"]'); await flush(); assert.equal(txt(G.q('.oempty b')), 'Todavía no tenés pedidos', '🔴 PED-2: a guest\'s empty state (v6)'); assert.equal(txt(G.q('.oempty .primary')), 'Explorar restaurantes');
    G.click('.oempty .primary'); await flush();   // C-3r W4: the empty state's CTA goes to Inicio
    assert.equal(G.q('.tabbar [data-tab="home"]').getAttribute('aria-current'), 'true', '🔴 PED-2 W4: «Explorar restaurantes» ⇒ Inicio');
  } finally { G.w.close(); }
  // C-3r W2: a guest on the WIRED member transport (signed out: no persisted user, no profile) makes NO history read at all
  const { S: W, mo: wmo } = await pedidosBoot({ u_ana: { 'XP-1': { ts: 1, restaurant: 'x_pizza', status: 'delivered', items: [] } } }, { fbOpts: { persisted: null }, storage: memStorage({}) });
  try { W.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); assert.equal(wmo.calls.length, 0, '🔴 PED-2 W2: a guest makes NO getMyOrders read'); assert.ok(W.q('.oempty'), 'the guest\'s empty state'); } finally { W.w.close(); }
});
test('Pedidos: THIS device\'s active order — its card (v6 «Orden #N · hoy · …», the sent lines) opens its live screen; it survives a reload (the local record) and a reload of /r/{rid}/pago lands on its screen; a final status drops it', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12', storage = memStorage();
  const readPublic = async (u) => ({ ok: true, json: async () => (u.includes('/display_number') ? 47 : null) });
  const S = bootShell({ storage, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic, mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: GEO_OK2 });
  try {
    await flush(); await placeShellCash(S); await flush(900);
    S.click('[data-act="order-close"]'); await flush();
    const card = S.q('.ocard.active'); assert.ok(card, '🔴 PED-3: the device\'s active card');
    assert.match(txt(card.querySelector('.t span')), /^Orden #47 · hoy · \d{1,2}:\d{2} [ap]\.m\. · L \d/, '🔴 PED-3: v6\'s line');
    S.click('.ocard.active [data-act="go-order"]'); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', '🔴 PED-3: «Ver seguimiento» ⇒ its live screen'); assert.equal(made.filter((e) => !e.closed).length, 1, 'the stream resumed');
  } finally { S.w.close(); }
  assert.ok(recOf(storage.getItem('capp:active_order')), 'premise: the local record');
  const R = bootShell({ storage, runtime: RUNTIME });
  try { await flush(); R.click('.tabbar [data-tab="orders"]'); await flush(); assert.ok(R.q('.ocard.active'), '🔴 PED-3: survives a reload'); } finally { R.w.close(); }
  const L = routeShell('/r/x_pizza/pago', { storage, runtime: RUNTIME });
  try { await flush(); await flush(); assert.equal(txt(L.q('.mk-title')), 'Pedido recibido', '🔴 PED-3: a reload of its URL ⇒ its screen'); } finally { L.w.close(); }
  const { ES: ES2, made: m2 } = fakeES();
  const F = bootShell({ storage, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, mountExtra: { EventSource: ES2 } });
  try {
    await flush(); F.click('.tabbar [data-tab="orders"]'); await flush();
    m2[0].emit('put', '/', trackingRecordOf(TOKEN)); m2[0].emit('put', '/status', 'delivered'); await flush();
    assert.equal(recOf(storage.getItem('capp:active_order')), null, '🔴 PED-3: a final status drops the record');
  } finally { F.w.close(); }
});
test('Pedidos: the device\'s active record is written AT placement (no live channel needed: no RTDB base, no stream, no number read)', async () => {
  const storage = memStorage();
  const S = bootShell({ storage, runtime: RUNTIME, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2 });
  try {
    await flush(); await placeShellCash(S);
    const rec = JSON.parse(recOf(storage.getItem('capp:active_order')) || 'null');
    assert.ok(rec && rec.order && rec.order.token === 'tok_abcdefgh12' && rec.order.rid === 'x_pizza', '🔴 PED-6: the record (token + the sent snapshot) at placement');
    assert.ok(Array.isArray(rec.order.lines) && rec.order.lines.length === 1 && rec.order.grant === null, 'the snapshot; never the grant');
    assert.ok(rec.exp - rec.order.placedAt === 24 * 3600e3, 'until final or 24 h');
  } finally { S.w.close(); }
});
// C-3r G4 (v6 tabbar, per the frame: the PHONE «Pedidos» tab carries the active-order dot; D-3 r3's desktop bar draws none):
// the dot follows THIS device's active order (its local record), from the first paint after a reload; none without one
test('C-3r G4: the phone «Pedidos» tab shows the active-order dot while this device has an active order (also after a reload); none without one; the desktop bar draws none', async () => {
  const { ES } = fakeES(); const TOKEN = 'tok_abcdefgh12', storage = memStorage();
  const readPublic = async (u) => ({ ok: true, json: async () => (u.includes('/display_number') ? 47 : null) });
  const dot = (X) => X.q('.tabbar [data-tab="orders"] .badge.dot');
  const N = bootShell({ storage: memStorage(), runtime: RUNTIME });
  try { await flush(); assert.equal(dot(N), null, '🔴 PED-G4: no active order ⇒ no dot'); } finally { N.w.close(); }
  const S = bootShell({ storage, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic, mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: GEO_OK2 });
  try {
    await flush(); await placeShellCash(S); await flush(900);
    S.click('[data-act="order-close"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush();
    assert.ok(dot(S), '🔴 PED-G4: an active order on this device ⇒ the dot on «Pedidos»');
  } finally { S.w.close(); }
  const R = bootShell({ storage, runtime: RUNTIME });
  try { await flush(); assert.ok(dot(R), '🔴 PED-G4: after a reload, the dot at the first paint (the local record)'); assert.equal(R.q('.desknav .badge'), null, 'the desktop bar draws no dot (D-3 r3)'); } finally { R.w.close(); }
});
test('Pedidos: cold link /pedidos hydrates the screen; leaving reflects the URL', async () => {
  const S = routeShell('/pedidos', { runtime: { ...RUNTIME, guestCardOnly: true } });
  try { await flush(); await flush(); assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 PED-4: /pedidos ⇒ Pedidos'); S.click('.tabbar [data-tab="home"]'); await flush(); assert.equal(new URL(S.w.location.href).pathname, '/'); } finally { S.w.close(); }
});
test('C-3r G3 (D-4a Phase 1 = URL REFLECTION by replaceState, no Forward): a TAP on Pedidos writes /pedidos; a past receipt opened from it, then the device Back ⇒ Pedidos again with /pedidos reflected; no Forward entry', async () => {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-G3', {});
  const { S } = await pedidosBoot(db, { orders, routing: true, url: 'https://app.test/' });
  try {
    assert.equal(where(S), '/', 'premise: Inicio');
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(where(S), '/pedidos', '🔴 PED-G3: the tap reflects /pedidos'); assert.equal(txt(S.q('.pagehead h1')), 'Pedidos');
    await openPastReceipt(S, 'XP-G3');
    assert.ok(S.q('.mk-card'), 'premise: the receipt is drawn over Pedidos (no route of its own: the URL stays /pedidos)');
    const len = S.w.history.length;
    S.w.history.back(); await flush(); await flush();
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 PED-G3: the device Back ⇒ Pedidos'); assert.equal(where(S), '/pedidos', '🔴 PED-G3: Back reflects /pedidos');
    assert.ok(S.w.history.length <= len, '🔴 PED-G3: no entry was pushed for Forward (replaceState only)');
  } finally { S.w.close(); }
});
test('getMyOrders client: ONLY the Row whitelist survives; a malformed row is dropped; the token rides the header of a GET', async () => {
  const A = require('./capp-signup-api.js');
  assert.deepEqual(A.rowOf({ order_id: 'XP-1', ts: 1, total: 340, order_type: 'delivery', restaurant: 'x_pizza', status: 'new', items_text: 'x', items: [{ key: 'A', qty: 1 }], customer_phone: '+504', uid: 'u' }),
    { order_id: 'XP-1', ts: 1, total: 340, order_type: 'delivery', restaurant: 'x_pizza', status: 'new', items_text: 'x', items: [{ key: 'A', qty: 1 }] }, '🔴 PED-5: the whitelist');
  for (const bad of [null, {}, { order_id: '<x>', ts: 1, restaurant: 'x_pizza' }, { order_id: 'XP-1', ts: 'x', restaurant: 'x_pizza' }, { order_id: 'XP-1', ts: 1, restaurant: 'X PIZZA' }]) assert.equal(A.rowOf(bad), null, JSON.stringify(bad));
  const seen = []; const api = A.createSignupApi({ endpoints: { getMyOrders: 'https://fn.test/getMyOrders' }, fetch: async (u, i) => { seen.push([u, i]); return { status: 200, json: async () => ({ ok: true, active: [], past: [], next_cursor: null }) }; } });
  await api.getMyOrders({ idToken: 'tok:u_ana', limit: 20 });
  assert.deepEqual(seen[0][1], { method: 'GET', headers: { 'x-firebase-id-token': 'tok:u_ana' } }, '🔴 PED-5: a GET, the token in its header, no body');
});
test('store-update r3 (Codex r2 #1): back on a new build with an UNRESOLVED card placement (valid credentials) ⇒ its verification starts by itself — a status request with no tap', async () => {
  const t0 = T0, polls = [];
  const storage = owned({ ...frozenCart(), 'capp:app_build': 'b1',
    'capp:x_pizza:pending_pay': JSON.stringify({ order_id: ORDER, t: 'pt_9', rid: 'x_pizza', cart_gen: 'g_1', order: null, ts: t0 }),
    'capp:x_pizza:pending_place': JSON.stringify({ order_id: ORDER, method: 'online', card: true, issued: true, dispatched: 1, cart_gen: 'g_1', ts: t0, last_send: t0, expires_at: t0 + 3600e3 }),
    'capp:store_handoff': JSON.stringify({ v: 1, rid: 'x_pizza', at: t0 - 60e3, build: 'b1' }) });
  const apiFetch = async (u) => { if (u.startsWith('/x/s')) polls.push(u); return { status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'pending' } : { ok: false }) }; };
  const S = bootShell({ storage, runtime: STORE_RT, apiFetch, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try {
    await flush(); await flush(); await flush();
    assert.equal(S.ui.store() && S.ui.store().rid, 'x_pizza', 'premise: the store reopened');
    assert.ok(polls.length >= 1, '🔴 SU-r3-1: the unresolved order\'s status is read with no tap');
    assert.ok(recOf(storage.getItem('capp:x_pizza:pending_place')), 'its record kept (a pending answer never clears it)');
  } finally { S.w.close(); }
});
test('store-update r3 (Codex r2 #2): an OFFLINE first launch of the new build (directory 503) keeps the handoff; the next (online) launch on that build still restores the store, its cart open, the line', async () => {
  const storage = owned({ 'capp:app_build': 'b1', 'capp:store_handoff': JSON.stringify({ v: 1, rid: 'x_pizza', at: T0 - 60e3, build: 'b1' }),
    'capp:x_pizza:cart': (() => { const m = CappMenu.adaptMenu(PROV.x_pizza.envelope); const d = m.dishes.find((x) => !x.launcher && !x.variantOf && !m.pickupOnlyCats.has(String(x.cat))); return JSON.stringify({ v: 2, lines: [{ key: d.key, qty: 1, ex: [{}], added: 1 }], rid: 'x_pizza', mode: 'delivery' }); })() });
  const A = bootShell({ storage, dirScript: ['unavailable_503'], runtime: STORE_RT, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try { await flush(); await flush(); assert.equal(A.ui.store(), null, 'premise: offline — nothing mounted'); } finally { A.w.close(); }
  assert.ok(recOf(storage.getItem('capp:store_handoff')), '🔴 SU-r3-2: the handoff survives the failed launch');
  assert.equal(storage.getItem('capp:app_build'), 'b2', 'premise: the device already recorded the new build');
  const B = bootShell({ storage, runtime: STORE_RT, mountExtra: { SherpaClient: { inert: true, identity: { build: 'b2' } } } });
  try {
    await flush(); await flush(); await flush();
    assert.equal(B.ui.store() && B.ui.store().rid, 'x_pizza', '🔴 SU-r3-2: the online relaunch restores the store');
    assert.equal(B.ui.store().ui.state.layerKind, 'cart'); assert.equal(txt(B.q('#layer .cartnote')), 'App actualizada. Tu carrito sigue aquí.');
    assert.equal(recOf(storage.getItem('capp:store_handoff')), null, 'cleared only now, after the mount');
  } finally { B.w.close(); }
});
// ── «Pedidos» r2 (Codex Pedidos r1) — RED-first per repro ──
test('Pedidos r2 P1 identity: Ana\'s history read still in flight when the SDK signs her out ⇒ it NEVER paints (the guest sees v6\'s empty state); a new admission loads its own', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const db = { u_ana: { 'XP-OLD1': userOrderEntry('u_ana', 'XP-OLD1', { ts: Date.UTC(2026, 9, 12, 1, 42), total: 370, status: 'delivered' }) } };
  const { S, mo, fb } = await pedidosBoot(db, { gate });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush();
    assert.equal(mo.calls.length, 1, 'premise: Ana\'s read in flight');
    const { authMod } = await fb.loadSdk(); await authMod.signOut(); await flush(); await flush();
    release(); await flush(); await flush();
    assert.equal(S.qa('.orows .orow').length, 0, '🔴 PED-r2-1: Ana\'s delayed rows never paint for the next person');
    assert.equal(txt(S.q('.oempty b')), 'Todavía no tenés pedidos', 'the guest\'s own (empty) view');
  } finally { S.w.close(); }
});
async function shellPlaceTolerant(S) {   // a placement that types only the fields the checkout draws (a member's are filled)
  await toShellCheckout(S);
  const type = (sel, v) => { const el = S.q(sel); if (!el) return; el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
  S.click('[data-act="pin"]'); await flush(); S.click('[data-act="pin-done"]'); await flush();
  type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); await flush();
  if (S.q('[data-act="pay"][data-val="cash"]')) { S.click('[data-act="pay"][data-val="cash"]'); await flush(); }
  S.click('#cta'); await flush();   /* r7 (owner 11-09): cash never reaches the tip step — «Hacer pedido» places directly */
  S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
}
test('Pedidos r2 P1 shared device: a GUEST\'s active order is dropped when a DIFFERENT member signs in (unclaimed); a MEMBER\'s is hidden from the next person — no card, no restore, no URL', async () => {
  const RT_SU = { ...RUNTIME, signup: SU_RUNTIME.signup };   // guest cash allowed, the shell's own sign-in
  const st = memStorage();
  const fb = fakeFirebase();
  const G = bootShell({ storage: st, runtime: RT_SU, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  try {
    await flush(); await shellPlaceTolerant(G);
    assert.equal(JSON.parse(recOf(st.getItem('capp:active_order'))).order.owner, 'guest', 'premise: the guest owns it');
    G.click('[data-act="order-close"]'); await flush();
    await signInViaSheet(G); G.click(suHost(G).querySelector('[data-su="finish"]')); await flush(); await flush(); await flush();
    assert.ok(st.getItem('capp:member_complete'), 'premise: Ana is now the member');
    assert.equal(recOf(st.getItem('capp:active_order')), null, '🔴 PED-r2-2: an unclaimed guest record is dropped for a different member');
    G.click('.tabbar [data-tab="orders"]'); await flush();
    assert.equal(G.q('.ocard.active'), null, '🔴 PED-r2-2: no card for the member');
  } finally { G.w.close(); }
  // a MEMBER's own record: Ana places, signs out ⇒ the guest after her sees nothing and cannot restore it
  const db = { u_ana: {} };
  const { S, fb: fbA } = await pedidosBoot(db, { storage: (() => { const s2 = g7Store(G7_PROFILE({ promos: true })); return s2; })(), runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh34' })), geolocation: GEO_OK2 });
  let store2;
  try {
    await shellPlaceTolerant(S);
    store2 = S.ui;   // keep the window's storage via the record below
    assert.ok(S.q('.mk-title'), 'premise: Ana\'s order screen');
    const { authMod } = await fbA.loadSdk(); await authMod.signOut(); await flush(); await flush();
    assert.equal(S.q('.mk-title'), null, '🔴 PED-r2-2: leaving her order screen on sign-out');
    S.click('.tabbar [data-tab="orders"]'); await flush();
    assert.equal(S.q('.ocard.active'), null, '🔴 PED-r2-2: the next person sees no card');
  } finally { S.w.close(); }
});
test('Pedidos r2 P2 expiry: the 24 h bound is LIVE (an open session past 24 h drops the card and the record) and a restore validates the record\'s age from placedAt (a tampered far exp is refused)', async () => {
  const clock = { t: T0 }, storage = memStorage();
  const S = bootShell({ storage, now: clock, runtime: RUNTIME, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2 });
  let rec;
  try {
    await flush(); await placeShellCash(S); S.click('[data-act="order-close"]'); await flush();
    assert.ok(S.q('.ocard.active'), 'premise: the card'); rec = JSON.parse(recOf(storage.getItem('capp:active_order')));
    clock.t = T0 + 25 * 3600e3; S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.tabbar [data-tab="orders"]'); await flush();
    assert.equal(S.q('.ocard.active'), null, '🔴 PED-r2-3: past 24 h ⇒ no card'); assert.equal(recOf(storage.getItem('capp:active_order')), null, '🔴 PED-r2-3: the record dropped');
  } finally { S.w.close(); }
  const old = memStorage({ 'capp:active_order': tagRec('guest', JSON.stringify({ ...rec, order: { ...rec.order, placedAt: T0 - 30 * 86400e3 }, exp: T0 + 86400e3 })) });
  const R = bootShell({ storage: old, now: { t: T0 }, runtime: RUNTIME });
  try { await flush(); R.click('.tabbar [data-tab="orders"]'); await flush(); assert.equal(R.q('.ocard.active'), null, '🔴 PED-r2-3: a 30-day-old record with a stretched exp never restores'); } finally { R.w.close(); }
  // a RECENT order whose stored exp was stretched (≠ placedAt + 24 h): the record is not trusted at restore
  const stretched = memStorage({ 'capp:active_order': tagRec('guest', JSON.stringify({ ...rec, order: { ...rec.order, placedAt: T0 - 3600e3 }, exp: T0 + 30 * 86400e3 })) });
  const R2 = bootShell({ storage: stretched, now: { t: T0 }, runtime: RUNTIME });
  try { await flush(); R2.click('.tabbar [data-tab="orders"]'); await flush(); assert.equal(R2.q('.ocard.active'), null, '🔴 PED-r2-3: exp must be placedAt + 24 h — a stretched record is refused'); } finally { R2.w.close(); }
});
test('Pedidos r2 P2: a final status while ON Pedidos clears the active card there', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12';
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: GEO_OK2 });
  try {
    await flush(); await placeShellCash(S); S.click('[data-act="order-close"]'); await flush();
    assert.ok(S.q('.ocard.active'), 'premise: the card on Pedidos');
    const es = made.filter((e) => !e.closed).at(-1); assert.ok(es, 'premise: the live stream on Pedidos');
    es.emit('put', '/', trackingRecordOf(TOKEN)); es.emit('put', '/status', 'delivered'); await flush();
    assert.equal(S.q('.ocard.active'), null, '🔴 PED-r2-4: delivered ⇒ the card gone from Pedidos');
  } finally { S.w.close(); }
});
test('Pedidos r2 P2: a cold /pedidos for a member BEFORE admission waits (never «Todavía no tenés pedidos»), then loads her rows', async () => {
  const db = { u_ana: { 'XP-OLD1': userOrderEntry('u_ana', 'XP-OLD1', { ts: Date.UTC(2026, 9, 12, 1, 42), total: 370, status: 'delivered' }) } };
  const { S, mo } = await pedidosBoot(db, { url: 'https://app.test/pedidos', routing: true, noFlush: true });
  try {
    assert.equal(S.q('.oempty'), null, '🔴 PED-r2-5: no empty state before admission');
    await flush(); await flush(); await flush();
    assert.equal(mo.calls.length, 1, '🔴 PED-r2-5: the read once admitted'); assert.equal(S.qa('.orows .orow').length, 1, 'her row');
  } finally { S.w.close(); }
});
test('Pedidos r2: the server\'s items_text wins over the device snapshot when it lists the same order; invalid supplied args are refused; history rows are not controls', async () => {
  const db = { u_ana: {} };
  const reply = (b) => { db.u_ana[b.order_id] = userOrderEntry('u_ana', b.order_id, { ts: T0, total: 615, status: 'new', items_text: '1x Carnivora (L340)' }); return { ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh56' }; };
  const { S } = await pedidosBoot(db, { runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH(reply), geolocation: GEO_OK2 });
  try {
    await shellPlaceTolerant(S); S.click('[data-act="order-close"]'); await flush(); await flush();
    assert.equal(txt(S.q('.ocard.active .items')), '1x Carnivora (L340)', '🔴 PED-r2-8: the server row\'s items_text, verbatim, over the snapshot');
    assert.equal(S.qa('.ocard.active').length, 1, 'one card for the order (local + server merged)');
  } finally { S.w.close(); }
  const A = require('./capp-signup-api.js');
  const api = A.createSignupApi({ endpoints: { getMyOrders: 'https://fn.test/getMyOrders' }, fetch: async () => { throw new Error('no request may leave'); } });
  for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { cursor: '@@' }, { cursor: 5 }]) assert.deepEqual(await api.getMyOrders({ idToken: 't', ...bad }), { ok: false, reason: 'bad_request' }, `🔴 PED-r2-6: ${JSON.stringify(bad)} refused locally`);
  const H = require('./capp-home.js');
  const html = H.ordersHtml({ tab: 'orders', cartN: 0, orders: { phase: 'ready', active: [], past: [{ store: { id: 'x_pizza', name: 'X', logo: '' }, oid: 'P1', dateText: 'Dom 11 oct', total: 370, itemsLine: '1x A' }] } });
  assert.ok(!/<button class="orow-main"|data-act="go-receipt"/.test(html), '🔴 PED-r2-7: a row without receipt data is not a control');
});
// ── «Pedidos» r3 (Codex Pedidos r2) — RED-first ──
test('Pedidos r3 P1: an SDK switch Ana → Bob while Bob\'s token is still pending ⇒ Ana\'s held history answer NEVER paints (the invalidation is synchronous on the identity event)', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const hold = { on: false, q: [] };
  const db = { u_ana: { 'XP-OLD1': userOrderEntry('u_ana', 'XP-OLD1', { ts: Date.UTC(2026, 9, 12, 1, 42), total: 370, status: 'delivered' }) }, u_bob: {} };
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, fb } = await pedidosBoot(db, { gate, storage: st, fbOpts: { hold } });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush();
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));   // Bob completed on this device before (his session is admissible)
    hold.on = true;   // Bob's token read will wait
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();
    assert.ok(!S.ui.state.member || S.ui.state.member.uid !== 'u_ana', '🔴 PED-r3-1: the switch drops Ana AT ONCE (the admitted member) while Bob\'s token is pending');
    release(); await flush(); await flush();
    assert.equal(S.qa('.orows .orow').length, 0, '🔴 PED-r3-1: Ana\'s answer never paints during the switch to Bob');
    hold.on = false; for (const f of hold.q.splice(0)) f(); await flush();
  } finally { S.w.close(); }
});
test('Pedidos r3 P2/P3: a FINAL status reconciles the same order\'s cached server row (no card comes back); a server items_text of \'\' is kept as supplied', async () => {
  const { ES, made } = fakeES(); const db = { u_ana: {} }; let ITEMS = '1x Carnivora (L340)';
  const reply = (b) => { db.u_ana[b.order_id] = userOrderEntry('u_ana', b.order_id, { ts: T0, total: 615, status: 'new', items_text: ITEMS }); return { ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh78' }; };
  const { S } = await pedidosBoot(db, { runtime: { ...G7_RUNTIME, guestCardOnly: undefined, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH(reply), geolocation: GEO_OK2 });
  try {
    await shellPlaceTolerant(S); S.click('[data-act="order-close"]'); await flush(); await flush();
    assert.equal(S.qa('.ocard.active').length, 1, 'premise: the card (local + its server row)');
    const es = made.filter((e) => !e.closed).at(-1); es.emit('put', '/', trackingRecordOf('tok_abcdefgh78')); es.emit('put', '/status', 'delivered'); await flush();
    assert.equal(S.qa('.ocard.active').length, 0, '🔴 PED-r3-2: the cached server row never re-adds a delivered order');
  } finally { S.w.close(); }
  ITEMS = '';
  const db2 = { u_ana: {} };
  const reply2 = (b) => { db2.u_ana[b.order_id] = userOrderEntry('u_ana', b.order_id, { ts: T0, total: 615, status: 'new', items_text: '' }); return { ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh90' }; };
  const { S: S2 } = await pedidosBoot(db2, { runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH(reply2), geolocation: GEO_OK2 });
  try { await shellPlaceTolerant(S2); S2.click('[data-act="order-close"]'); await flush(); await flush(); assert.equal(S2.q('.ocard.active .items'), null, '🔴 PED-r3-3: the server\'s \'\' as supplied (never the snapshot\'s lines)'); } finally { S2.w.close(); }
});
test('Pedidos r3 regressions: a member\'s /r/{rid}/pago reload waits for her admission and lands on her order screen; a cold /pedidos resumes her live stream once admitted', async () => {
  const db = { u_ana: {} }; const st = g7Store(G7_PROFILE({ promos: true }));
  const { S } = await pedidosBoot(db, { storage: st, runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2 });
  try { await shellPlaceTolerant(S); assert.equal(JSON.parse(recOf(st.getItem('capp:active_order'))).order.owner, 'u:u_ana', 'premise: Ana owns it'); } finally { S.w.close(); }
  const { S: R } = await pedidosBoot(db, { storage: st, url: 'https://app.test/r/x_pizza/pago', routing: true, noFlush: true });
  try { await flush(); await flush(); await flush(); assert.equal(txt(R.q('.mk-title')), 'Pedido recibido', '🔴 PED-r3-4: the member\'s reload of her order URL lands on it after admission'); } finally { R.w.close(); }
  const { ES, made } = fakeES();
  const { S: P } = await pedidosBoot(db, { storage: st, url: 'https://app.test/pedidos', routing: true, noFlush: true, runtime: { ...G7_RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES } });
  try { await flush(); await flush(); await flush(); assert.ok(P.q('.ocard.active'), 'premise: her card'); assert.equal(made.filter((e) => !e.closed).length, 1, '🔴 PED-r3-5: her live stream resumed after admission'); } finally { P.w.close(); }
});
test('Pedidos r3 P2 (Codex r3): the deferred /r/{rid}/pago is a held intent — any user navigation or gesture before the admission voids it (never yanked back to «Pedido recibido»); untouched, it still lands', async () => {
  const db = { u_ana: {} }; const st = g7Store(G7_PROFILE({ promos: true }));
  const { S } = await pedidosBoot(db, { storage: st, runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2 });
  try { await shellPlaceTolerant(S); assert.equal(JSON.parse(recOf(st.getItem('capp:active_order'))).order.owner, 'u:u_ana', 'premise: Ana owns it'); } finally { S.w.close(); }
  const reload = async (act) => {
    const hold = { on: true, q: [] };
    const { S: R } = await pedidosBoot(db, { storage: st, url: 'https://app.test/r/x_pizza/pago', routing: true, noFlush: true, fbOpts: { hold } });
    try {
      await flush(); await flush(); await flush();
      assert.equal(R.q('.mk-title'), null, 'premise: the admission is held (the intent is deferred)');
      await act(R);
      hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush(); await flush();
      return { title: R.q('.mk-title') ? txt(R.q('.mk-title')) : null, path: new URL(R.w.location.href).pathname, gq: R.q('#gq') ? R.q('#gq').value : null };
    } finally { R.w.close(); }
  };
  const nav = await reload(async (R) => { R.click('.tabbar [data-tab="search"]'); await flush(); const i = R.q('#gq'); i.focus(); i.value = 'pad'; i.dispatchEvent(new R.w.Event('input', { bubbles: true })); await flush(); });
  assert.equal(nav.title, null, '🔴 PED-r3-P2a: Buscar + typing, then the admission ⇒ NOT yanked to «Pedido recibido»');
  assert.equal(nav.gq, 'pad', '🔴 PED-r3-P2a: still on Buscar with her query');
  const key = await reload(async (R) => { R.w.document.body.dispatchEvent(new R.w.KeyboardEvent('keydown', { bubbles: true, key: 'a' })); await flush(); });
  assert.equal(key.title, null, '🔴 PED-r3-P2b: a gesture with no navigation (a key) also voids the deferred intent');
  const none = await reload(async () => {});
  assert.equal(none.title, 'Pedido recibido', 'control: untouched, the held intent still lands on her order after admission');
});
// ── the RECEIPT (NOTE-getMyOrders-receipt, 3a 75eed212 APPROVED): a past row opens v6's order screen in its past state. The orders come
// from the REAL intake chain, as 3a's own cells build them: storedCtx (a minted envío ctx) → DW.withDelivery → pricedLineItems (x_pizza's
// factura lines) → buildCreateOrderUpdates → attachCustomerAttribution
const RC = { P: FN_REQ('./delivery/delivery-pricing'), DW: FN_REQ('./delivery/delivery-wire'), FP: FN_REQ('./factura/pricing'), MP: FN_REQ('./menu-pricing'), CB: FN_REQ('./create-order-build'), MZ: FN_REQ('./materialize'), tablesOf: (rid) => FN_REQ('./test/_code-tables').codeTables(rid) };
// the real placement — test/place-real.mjs (one source with the C-3r v2 fixture generator); this file's functions tree
function placeReal(db, orders, uid, id, o) { return placeRealWith(o && o.rc ? o.rc : RC, T0, db, orders, uid, id, o); }
// the v1 WRITER (3a's my-orders-3a landing, 11-28: this tree's writer stores price_snapshot v2): the SAME real pieces at asm14 dceaa384c —
// the last main whose createOrder wrote v1, so every v1 snapshot still on a member's history is that writer's own output (rule 29)
const V1_REF = 'dceaa384c6ee496dfdfb91fec88090c5cb863521';
const RC_V1 = (() => { const R = refLoader(ROOT, V1_REF), q = (m) => R.require(`xpizza-functions/${m}.js`);
  return { P: q('delivery/delivery-pricing'), DW: q('delivery/delivery-wire'), FP: q('factura/pricing'), MP: q('menu-pricing'), CB: q('create-order-build'), MZ: q('materialize') }; })();
const rrows = (R) => R.qa('.receipt .rbody .rrow, .receipt2 .rrow').map(txt);
async function openPastReceipt(S, oid) {
  S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
  const b = S.q(`.orow-main[data-act="go-receipt"][data-oid="${oid}"]`); assert.ok(b && b.tagName === 'BUTTON', `premise: the past row ${oid} is v6's control`);
  S.click(b); await flush(); await flush();
}
test('Receipt (x_pizza delivery, cash): the past row is v6\'s «Ver el recibo» control; the screen = the PAST order screen — its priced lines, Envío / Descuento / Propina / Total, «Efectivo», her own address; the read is ?context=platform&order_id alone, the token in its header', async () => {
  const db = {}, orders = {};
  const { o } = placeReal(db, orders, 'u_ana', 'XP-R1', { tip: 2000, promo: 500, display_number: 47 });
  const { S, mo } = await pedidosBoot(db, { orders });
  try {
    await openPastReceipt(S, 'XP-R1');
    const row = mo.calls.at(-1), url = new URL(row.url);
    assert.deepEqual([...url.searchParams.entries()], [['context', 'platform'], ['order_id', 'XP-R1']], '🔴 RC-1: exactly the detail query');
    assert.ok((row.headers['x-firebase-id-token'] || '').split('.').length === 3 && !row.url.includes('eyJ'), '🔴 RC-1: the token in its header, never the URL');
    assert.equal(txt(S.q('.mk-title')), '¡Pedido entregado!', '🔴 RC-2: v6\'s past state (the done title)');
    assert.equal(txt(S.q('.mk-num')), 'Orden #47 · Lun 19 oct, 7:05 p.m.');   // V-3 Q3 (approved): a past receipt says WHEN it was placed, never the live screen's WhatsApp line
    const tg = S.q('.receipt .toggle[data-act="order-receipt"]'); assert.equal(tg && tg.getAttribute('aria-expanded'), 'true', '🔴 RC-2: «Resumen del pedido» OPEN on a past order (v6)');
    assert.equal(S.q('.receipt .rbody[hidden]'), null);
    const L = o.items[0];
    assert.deepEqual(rrows(S).slice(0, 5), [`${L.qty}× ${L.description} L ${Math.round(L.line_gross_cents / 100)}`, 'Envío L 40', 'Descuento − L 5', 'Propina L 20', `Total L ${Math.round(o.total_cents / 100)}`], '🔴 RC-3: the real writer\'s priced line, then v6\'s rows from the present totals');
    assert.deepEqual(rrows(S).slice(5), ['Pago Efectivo al entregar'], '🔴 RC-4: the cash tender; NO «Estado» on a past cash order (advisor 11-01: «Se cobra al entregar» is false once done), no «Cuándo» (no slot — never guessed), no WhatsApp row');
    assert.ok(!/1,000|1000/.test(S.q('.mk-sheet').textContent), '🔴 RC-4: cash_tendered_cents is read, never drawn (advisor 11-01)');
    assert.equal(txt(S.q('.mk-card')), 'Detalles de entrega Col. Palmira, Tegucigalpa casa azul', '🔴 RC-5: her own address + details (never coordinates)');
    assert.equal(S.q('[data-act="order-share"]'), null, 'no «Compartir seguimiento» on a past order');
    assert.ok(!/14\.07|sin cebolla|50499990000|tk_XP/.test(S.q('.mk-sheet').textContent), '🔴 RC-5: no coordinates / notes / phone / token on the screen');
    S.click('[data-act="order-close"]'); await flush();
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 RC-6: the close returns to «Pedidos» (v6)');
    const n = mo.calls.length; await openPastReceipt(S, 'XP-R1');
    assert.equal(mo.calls.filter((c) => c.url.includes('order_id')).length, 1, '🔴 RC-6: a reopen is instant from the kept receipt (ONE read)'); assert.ok(mo.calls.length >= n);
    S.click('[data-act="order-again"]'); await flush(); assert.ok(S.q('.tabbar [data-tab="home"][aria-current="true"]'), '🔴 RC-6: «Hacer otro pedido» ⇒ Inicio');
  } finally { S.w.close(); }
});
test('Receipt (x_pizza delivery, ONLINE card through the real confirm patch, no promo): Envío + Propina + Total from the real breakdown (promo 0 draws no row); «Tarjeta» + «Confirmado» on a delivered card order; no reference anywhere', async () => {
  const db = {}, orders = {};
  const { o } = placeReal(db, orders, 'u_ana', 'XP-ON1', { pay: 'online', tip: 2000, promo: 0 });
  assert.equal(o.customer_uid, 'u_ana', 'premise: the confirm patch keeps the owner'); assert.equal(o.payment_method, 'online');
  const { S } = await pedidosBoot(db, { orders });
  try {
    await openPastReceipt(S, 'XP-ON1');
    const L = o.items[0];
    assert.deepEqual(rrows(S), [`${L.qty}× ${L.description} L ${Math.round(L.line_gross_cents / 100)}`, 'Envío L 40', 'Propina L 20', 'Total L 708', 'Pago Tarjeta', 'Estado Confirmado'], '🔴 RC-15: the online charge\'s receipt (no «Descuento» for a 0 promo)');
    assert.ok(!/PixelPay|referenc|tk_XP/i.test(S.q('.mk-sheet').textContent), 'no processor / reference / token');
  } finally { S.w.close(); }
});
test('Receipt (la_musa pickup, card): no priced lines ⇒ v6\'s rows from the items_text lines WITHOUT amounts + the totals; «Tarjeta» with NO digits; «Recoger en» the store', async () => {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'LM-R2', { rid: 'la_musa', type: 'pickup', pay: 'card_delivery', items_text: '1x Pad Thai (L210) [+ 1x Huevo] | 2x Spring Rolls (L90)', status: 'completed' });
  const { S } = await pedidosBoot(db, { orders });
  try {
    await openPastReceipt(S, 'LM-R2');
    assert.equal(txt(S.q('.mk-title')), '¡Gracias por tu compra!', 'a pickup\'s done state');
    assert.deepEqual(rrows(S), ['1× Pad Thai + 1× Huevo', '2× Spring Rolls', 'Total L 648', 'Pago Tarjeta', 'Estado Confirmado'], '🔴 RC-7: the items_text lines (no amount, no L 0), no Envío on a pickup, «Tarjeta» only');
    assert.ok(!/\d{4}/.test(S.q('.receipt:last-of-type').textContent), '🔴 RC-7: no card digits');
    const NAME = SC.complete.body.restaurants.find((r) => r.restaurant_id === 'la_musa').name;
    assert.ok(txt(S.q('.mk-card')).startsWith(`Recoger en ${NAME}`), '🔴 RC-7: the directory\'s store');
  } finally { S.w.close(); }
});
test('Receipt: a refused read (another account\'s id ⇒ the uniform 404) or offline leaves the row\'s own screen — no tender / address guessed, no crash; the fake is as strict as the contract', async () => {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-R3', { status: 'delivered', items_text: '1x Carnivora (L340)' });
  orders['XP-R3'].customer_uid = 'u_bob';   // the order record is not hers ⇒ 404, like an unknown id
  const { S, mo } = await pedidosBoot(db, { orders });
  try {
    const call = async (q) => { const r = await mo.handler(`https://fn.test/getMyOrders${q}`, { method: 'GET', headers: { 'x-firebase-id-token': TOK('u_ana') } }); return r.status; };
    assert.deepEqual([await call('?context=platform&order_id=XP-R3'), await call('?context=platform&order_id=NOPE'), await call('?context=platform&order_id=XP-R3&limit=5'), await call('?context=platform&order_id=a%20b')], [404, 404, 400, 400], 'the fake: uniform 404, order_id alone, the id rule');
    await openPastReceipt(S, 'XP-R3');
    assert.equal(txt(S.q('.mk-title')), '¡Pedido entregado!', 'the row\'s status');
    assert.deepEqual(rrows(S), ['1× Carnivora', 'Total L 688'], '🔴 RC-8: the row\'s items_text + total only; no Pago / Estado (the tender is unknown — never «Efectivo» by default)');
    assert.equal(txt(S.q('.mk-card .v')), '', 'no address guessed');
  } finally { S.w.close(); }
});
test('Receipt identity: Ana\'s receipt read in flight when the SDK signs her out ⇒ it NEVER paints; the receipt screen is left for «Pedidos»', async () => {
  const db = {}, orders = {}; let release; const rgate = new Promise((r) => { release = r; });
  placeReal(db, orders, 'u_ana', 'XP-R4', { display_number: 52 });
  const { S, fb } = await pedidosBoot(db, { orders, rgate });
  try {
    await openPastReceipt(S, 'XP-R4');
    assert.ok(S.q('.mk-title'), 'premise: the receipt screen (from the row) while the read is held');
    await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
    release(); await flush(); await flush();
    assert.equal(S.q('.mk-title'), null, '🔴 RC-9: off the receipt screen after the identity change');
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 RC-9: the identity hook lands on «Pedidos» (never a blank / Inicio fallback under the receipt tab)');
    assert.ok(!/Palmira|#52/.test(S.w.document.body.textContent), '🔴 RC-9: nothing of Ana\'s receipt painted after she left');
  } finally { S.w.close(); }
});
test('Receipt NO REFLOW (advisor 11-01, option A): on a miss the screen ENDS before the first block that needs the receipt — no address card, no summary, no CTA, no spinner; the fill goes IN PLACE: every node drawn before is the same node with the same text', async () => {
  const db = {}, orders = {}; let release; const rgate = new Promise((r) => { release = r; });
  placeReal(db, orders, 'u_ana', 'XP-R5', { display_number: 61 });
  const { S } = await pedidosBoot(db, { orders, rgate });
  try {
    await openPastReceipt(S, 'XP-R5');
    const sheet = S.q('.mk-sheet'); assert.ok(sheet, 'premise: the past screen');
    assert.equal(S.q('.mk-card'), null, '🔴 RC-11: a delivery\'s address card waits (it needs the receipt)');
    assert.equal(S.q('.receipt'), null, '🔴 RC-11: no summary yet'); assert.equal(S.q('[data-act="order-again"]'), null, '🔴 RC-11: the CTA is never drawn above a late block');
    assert.ok(!/Cargando|spinner|skeleton/i.test(sheet.outerHTML), 'no spinner / skeleton');
    const before = [...sheet.children].filter((n) => !n.hasAttribute('data-rc-tail')).map((n) => [n, n.textContent]);
    const mapEl = S.q('.order-map'), mapTxt = mapEl.textContent;
    release(); await flush(); await flush(); await flush();
    assert.equal(S.q('.mk-sheet'), sheet, '🔴 RC-11: the sheet itself is kept (no re-render)');
    for (const [n, t] of before) { assert.ok(n.isConnected && n.parentNode === sheet, `🔴 RC-11: ${n.className} still the same node`); assert.equal(n.textContent, t, `🔴 RC-11: ${n.className} text unchanged`); }
    assert.equal(S.q('.order-map'), mapEl, 'the map is the same node'); assert.equal(mapEl.textContent, mapTxt);
    assert.deepEqual([...sheet.children].slice(0, before.length), before.map(([n]) => n), '🔴 RC-11: the tail is APPENDED after them, in order');
    assert.ok(S.q('.mk-card') && S.q('.receipt') && S.q('[data-act="order-again"]'), 'the tail landed');
    assert.equal(S.q('[data-rc-tail]'), null, 'the marker is gone');
  } finally { S.w.close(); }
});
test('Receipt: a FAILED read on a miss fills the row\'s own tail in place (items_text lines + total, no tender) — never stuck held', async () => {
  const db = {}, orders = {}; let release; const rgate = new Promise((r) => { release = r; });
  placeReal(db, orders, 'u_ana', 'XP-R6', { items_text: '1x Carnivora (L340)' }); orders['XP-R6'].customer_uid = 'u_bob';
  const { S } = await pedidosBoot(db, { orders, rgate });
  try {
    await openPastReceipt(S, 'XP-R6'); assert.ok(S.q('[data-rc-tail]'), 'premise: held'); release(); await flush(); await flush(); await flush();
    assert.equal(S.q('[data-rc-tail]'), null, '🔴 RC-12: released on a refusal');
    assert.deepEqual(rrows(S), ['1× Carnivora', 'Total L 688'], '🔴 RC-12: the row\'s own tail'); assert.ok(S.q('[data-act="order-again"]'));
  } finally { S.w.close(); }
});
test('Receipt PREFETCH (advisor 11-01, 3a): after «Pedidos» paints, at idle, the first ≤ 5 past rows\' receipts — ONE at a time; a prefetched receipt opens complete at once (no hold, no second read); the 6th+ are never read ahead', async () => {
  const db = {}, orders = {};
  for (let k = 0; k < 7; k++) placeReal(db, orders, 'u_ana', `XP-P${k}`, { ts: T0 - (k + 1) * 86400e3 });
  const { S, mo } = await pedidosBoot(db, { orders, rdelay: 20 });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    await flush(600); await flush();
    const rq = () => mo.calls.filter((c) => c.url.includes('order_id=')).map((c) => new URL(c.url).searchParams.get('order_id'));
    assert.deepEqual(rq(), ['XP-P0', 'XP-P1', 'XP-P2', 'XP-P3', 'XP-P4'], '🔴 RC-13: exactly the first 5 visible past rows, in order');
    assert.equal(mo.rx.max, 1, '🔴 RC-13: ONE at a time (never a fan-out)');
    S.click(S.q('.orow-main[data-oid="XP-P2"]'));
    const sheet = S.q('.mk-sheet');   // the tap's own (synchronous) paint
    assert.ok(sheet, 'premise: painted on the tap');
    assert.equal(S.q('[data-rc-tail]'), null, '🔴 RC-13: a prefetched receipt opens complete (no hold)'); assert.ok(S.q('.receipt'));
    await flush(); await flush();
    assert.equal(S.q('.mk-sheet'), sheet, '🔴 RC-13: and is never re-rendered after it opens (no second paint)');
    assert.equal(rq().length, 5, 'no second read');
  } finally { S.w.close(); }
});
test('Receipt PREFETCH stops on an identity change: an SDK switch Ana → Bob mid-prefetch ⇒ none of Ana\'s remaining receipts is requested (never with Bob\'s token)', async () => {
  const db = { u_bob: {} }, orders = {};
  for (let k = 0; k < 5; k++) placeReal(db, orders, 'u_ana', `XP-Q${k}`, { ts: T0 - (k + 1) * 86400e3 });
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, mo, fb } = await pedidosBoot(db, { orders, rdelay: 60, storage: st });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const rq = () => mo.calls.filter((c) => c.url.includes('order_id=')).length;
    for (let i = 0; i < 40 && rq() < 1; i++) await flush(20);
    assert.ok(rq() >= 1, 'premise: the prefetch started');
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();
    const at = rq(); await flush(500); await flush();
    assert.ok(at < 5, 'premise: switched before the end');
    assert.equal(rq(), at, '🔴 RC-14: no receipt of Ana\'s requested after the switch');
  } finally { S.w.close(); }
});
// Codex rcpt r1 #3: overlapping reads — a late answer is never painted on (or cached over) a newer one
const gates = () => { const q = []; return { q, fn: () => new Promise((r) => q.push(r)) }; };
test('Receipt overlap: A held, back, B opened and held; A lands first ⇒ NOT drawn on B\'s screen; B lands ⇒ B\'s tail', async () => {
  const db = {}, orders = {}, G = gates();
  placeReal(db, orders, 'u_ana', 'XP-A1', { ts: T0 - 86400e3, items_text: '1x Carnivora (L340)' });
  placeReal(db, orders, 'u_ana', 'XP-B1', { ts: T0 - 2 * 86400e3, type: 'pickup', pay: 'card_delivery', items_text: '1x Crispy Bacon (L210)' });
  const { S } = await pedidosBoot(db, { orders, rgate: G.fn });
  try {
    await openPastReceipt(S, 'XP-A1'); S.click('[data-act="order-close"]'); await flush();
    await openPastReceipt(S, 'XP-B1'); const n = G.q.length; assert.ok(n >= 2, 'premise: both reads held');
    G.q[0](); await flush(); await flush();
    assert.ok(S.q('[data-rc-tail]'), '🔴 RC-16: B is still held — A\'s answer filled nothing here');
    assert.ok(!/Palmira/.test(S.q('.mk-sheet').textContent), '🔴 RC-16: A\'s address never on B\'s screen');
    for (const r of G.q.slice(1)) r(); await flush(); await flush();
    assert.deepEqual(rrows(S).slice(-2), ['Pago Tarjeta', 'Estado Confirmado'], 'B\'s own tail');
  } finally { S.w.close(); }
});
// Codex #428 #2 (re-modelled): a document whose SDK switched identity LEAVES (r3) and is sealed — it never admits anyone again, so the
// «Ana again» is a NEW document (her reload). Its new read B lands, THEN the old document's late read A ⇒ a reopen still shows B's details
test('Receipt overlap across identities (Codex r1 #3): Ana\'s read A held → Bob → Ana again; her NEW read B (updated details) lands, THEN the old A ⇒ a reopen shows B\'s details (A never overwrites the kept receipt)', async () => {
  const db = { u_bob: {} }, orders = {}, G = gates();
  placeReal(db, orders, 'u_ana', 'XP-X1', {});
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, fb } = await pedidosBoot(db, { orders, rgate: G.fn, storage: st });
  let R = null;
  try {
    await openPastReceipt(S, 'XP-X1'); assert.equal(G.q.length, 1, 'premise: read A held');
    const { authMod } = await fb.loadSdk();
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' })); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush();
    assert.equal(S.replaced.length, 1, 'premise: the switch made the old document leave (sealed; it reloads)');
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_ana' }));   // Ana signs in again: a NEW document
    ({ S: R } = await pedidosBoot(db, { orders, rgate: G.fn, storage: st }));
    assert.equal(R.ui.state.member && R.ui.state.member.uid, 'u_ana', 'premise: Ana admitted again (the new document)');
    orders['XP-X1'].address_details = 'portón verde (actualizado)';
    await openPastReceipt(R, 'XP-X1');
    assert.ok(G.q.length >= 2, 'premise: a NEW read B');
    for (const r of G.q.slice(1)) r(); await flush(); await flush();
    assert.ok(/portón verde/.test(txt(R.q('.mk-card'))), 'premise: B drawn');
    G.q[0](); await flush(); await flush();   // the OLD document's late read A
    R.click('[data-act="order-close"]'); await flush(); await openPastReceipt(R, 'XP-X1');
    assert.ok(/portón verde/.test(txt(R.q('.mk-card'))), '🔴 RC-17: the late OLD read never overwrote the kept receipt');
  } finally { S.w.close(); if (R) R.w.close(); }
});
// ── «Volver a pedir» (advisor 11-01: BY DATA — a line is reorderable when it carries the canonical dish_id; an all-null store has
// no pill and no section). Recipes from the REAL writer (attachCustomerAttribution → normalizeReorderItems), dish_id from the REAL
// resolver over the served menu (x_pizza eligible; la_musa: no context ⇒ every line null — the owner-run identity check)
const AGAIN_CTX = (rid) => (rid === 'x_pizza' ? servedCtx('x_pizza') : null);
const cartOfSt = (st, rid) => { try { return JSON.parse(recOf(st.getItem(`capp:${rid}:cart`))); } catch (_) { return null; } };
async function againBoot(extra = {}) {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-V1', { ts: T0 - 86400e3, ...(extra.writer === 'v1' ? { rc: RC_V1 } : {}) });   // 2× Margherita, Mozzarella on one (the real recipe); writer 'v1': the pre-v2 main's
  placeReal(db, orders, 'u_ana', 'LM-V2', { rid: 'la_musa', type: 'pickup', pay: 'card_delivery', ts: T0 - 2 * 86400e3, items_text: '1x Pad Thai (L210)' });
  const st = extra.storage || g7Store(G7_PROFILE({ promos: true }));
  if (extra.seed) { st.setItem('capp:member_owner', 'u:u_ana'); extra.seed(tagView(st, 'u:u_ana')); }   // r3: her records on her device (the stamp her admission wrote)
  const { S, mo, fb } = await pedidosBoot(db, { orders, storage: st, contextFor: extra.contextFor || AGAIN_CTX, ...(extra.envelope ? { envelope: extra.envelope } : {}), ...(extra.preMount ? { preMount: extra.preMount } : {}), ...(extra.receipts ? { receipts: extra.receipts } : {}), ...(extra.rgate ? { rgate: extra.rgate } : {}) });
  return { S, mo, fb, st, orders, db };
}
test('Volver a pedir — by data: the eligible store\'s row has the pill, the all-null store\'s has none; the tabs appear; «Volver a pedir» lists ONLY the eligible store with its past dish (live menu)', async () => {
  const { S, mo } = await againBoot();
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.ok(S.q('.orow [data-act="reorder"][data-oid="XP-V1"]'), '🔴 VP-1: the x_pizza row (dish_id present) carries «Volver a pedir»');
    assert.equal(S.q('.orow [data-act="reorder"][data-oid="LM-V2"]'), null, '🔴 VP-1: the la_musa row (every dish_id null) has NO pill');
    assert.deepEqual(S.qa('.otabs [role="tab"]').map(txt), ['Pedidos anteriores', 'Volver a pedir'], '🔴 VP-1: v6\'s two tabs');
    S.click('.otabs [data-val="again"]'); await flush(); await flush();
    const secs = S.qa('.agains .again-sec');
    const NAME = (rid) => SC.complete.body.restaurants.find((r) => r.restaurant_id === rid).name;
    assert.deepEqual(secs.map((x) => x.getAttribute('aria-label')), [NAME('x_pizza')], '🔴 VP-2: only the eligible store has a section');
    const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
    assert.ok(marg && S.q(`.agains .dcard [data-act="add-past"][data-id="${marg.dish_id}"]`), '🔴 VP-2: its past dish, by its served dish_id, with «+»');
  } finally { S.w.close(); }
});
test('Volver a pedir — no eligible store at all ⇒ no tabs, no pill (v6 «Pedidos anteriores» only)', async () => {
  const { S } = await againBoot({ contextFor: () => null });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(S.q('.otabs'), null, '🔴 VP-3: no tabs without a reorderable row'); assert.equal(S.q('[data-act="reorder"]'), null, '🔴 VP-3: no pill');
    assert.equal(S.qa('.orows .orow').length, 2, 'the rows themselves');
  } finally { S.w.close(); }
});
test('Volver a pedir — the pill REPLACES that store\'s cart with the order (same dishes, same options), opens the store and its cart, «Pedido cargado en tu carrito»', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const other = PROV.x_pizza.envelope.menu.dishes.find((d) => d.dish_id && d.name !== 'Margherita' && !d.variantOf);
  const { S, st } = await againBoot({ seed: (st) => st.setItem('capp:x_pizza:cart', JSON.stringify({ v: 2, lines: [{ key: String(other.dish_id), qty: 3, ex: [{}, {}, {}], added: 1 }], rid: 'x_pizza', mode: 'delivery' })) });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush(); await flush();
    const ui = S.ui.store(); assert.ok(ui && ui.rid === 'x_pizza', '🔴 VP-4: the store opened');
    const lines = ui.ui.cart.lines();
    const moz = ui.ui.menu.extrasFor(String(marg.dish_id)).find((e) => e.name === 'Mozzarella');
    assert.ok(moz, 'premise: Mozzarella is offered to Margherita on the live menu');
    assert.deepEqual(JSON.parse(JSON.stringify(lines.map((l) => [l.key, l.qty, l.ex]))), [[String(marg.dish_id), 2, [{ [moz.key]: 1 }, {}]]], '🔴 VP-4: the order\'s dishes + options — the previous cart REPLACED (v6)');
    assert.equal(ui.ui.state.layerKind, 'cart', '🔴 VP-4: its cart is open');
    assert.equal(S.q('#toast') && S.q('#toast').textContent, 'Pedido cargado en tu carrito', '🔴 VP-4: v6\'s «Pedido cargado en tu carrito»');
    assert.deepEqual(cartOfSt(st, 'x_pizza').lines.map((l) => l.key), [String(marg.dish_id)], 'the stored cart is the reorder');
  } finally { S.w.close(); }
});
// S2b (PLAN-structure-S2b-r3 §5; Codex r1 P2-6) — with the served extra_keys map, a stored option is matched by its KEY, never by name: a RENAMED
// extra (its key kept) is rebuilt under its new name; a RETIRED key is never rebound to a new extra that reuses its name (dropped, disclosed).
// The recipe comes from the REAL writer (placeReal → attachCustomerAttribution → normalizeReorderItems: { name: 'Mozzarella', count: 1 }).
async function againWithEnvelope(mutate) {
  const saved = PROV.x_pizza.envelope; const env = JSON.parse(JSON.stringify(saved)); mutate(env.menu); PROV.x_pizza.envelope = env;
  return { restore: () => { PROV.x_pizza.envelope = saved; } };
}
test('Volver a pedir — S2b: a RENAMED extra (its key kept, the served extra_keys map) is rebuilt by its key under its new name', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const { restore } = await againWithEnvelope((m) => { const moz = m.extras.find((e) => e.name === 'Mozzarella'); m.extra_keys = Object.fromEntries(m.extras.map((e) => [String(e.id), e === moz ? 'Mozzarella' : e.name])); moz.name = 'Mozzarella Fresca'; });
  try {
    const { S } = await againBoot();
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush(); await flush();
      const ui = S.ui.store().ui;
      const moz = ui.menu.extrasFor(String(marg.dish_id)).find((e) => e.extra_key === 'Mozzarella');
      assert.ok(moz && moz.name === 'Mozzarella Fresca', 'premise: the renamed extra is offered under its new name with its kept key');
      assert.deepEqual(JSON.parse(JSON.stringify(ui.cart.lines().map((l) => [l.key, l.qty, l.ex]))), [[String(marg.dish_id), 2, [{ [moz.key]: 1 }, {}]]], '🔴 S2B-REORDER-RENAMED: rebuilt by its key');
    } finally { S.w.close(); }
  } finally { restore(); }
});
test('Volver a pedir — S2b: a RETIRED key is never rebound to a new extra that reuses its name — the line is dropped and disclosed', async () => {
  const { restore } = await againWithEnvelope((m) => { const moz = m.extras.find((e) => e.name === 'Mozzarella'); m.extra_keys = Object.fromEntries(m.extras.map((e) => [String(e.id), e === moz ? 'i_aaaaaaaaaabt' : e.name])); });
  try {
    const { S } = await againBoot();
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush(); await flush();
      const ui = S.ui.store().ui;
      assert.deepEqual(JSON.parse(JSON.stringify(ui.cart.lines())), [], '🔴 S2B-REORDER-NO-REBIND: the stored Mozzarella (a retired key) is not the new «Mozzarella»');
      assert.equal(txt(S.q('.cartnote')), '2 platos ya no están disponibles', '🔴 S2B-REORDER-NO-REBIND: disclosed (the line was 2× Margherita)');
    } finally { S.w.close(); }
  } finally { restore(); }
});
test('Volver a pedir — MIXED nulls within one order: the resolvable line is rebuilt, the null one is dropped AND disclosed («1 plato ya no está disponible»)', async () => {
  const db = {}, orders = {};
  const { o, e } = placeReal(db, orders, 'u_ana', 'XP-V3', { ts: T0 - 86400e3 });
  const pep = Object.keys(MPRC.MENU_BY_RESTAURANT.x_pizza).find((k) => k !== 'Margherita' && PROV.x_pizza.envelope.menu.dishes.some((d) => d.name === k && d.dish_id));
  e.items.push({ key: pep, qty: 1 }); void o;   // a second recipe line (what normalizeReorderItems stores for a second dish)
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S } = await pedidosBoot(db, { orders, storage: st, contextFor: (rid) => (rid === 'x_pizza' ? servedCtx('x_pizza', { drop: [pep] }) : null) });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.orow [data-act="reorder"][data-oid="XP-V3"]'); await flush(); await flush(); await flush();
    const ui = S.ui.store().ui;
    assert.deepEqual(JSON.parse(JSON.stringify(ui.cart.lines().map((l) => l.qty))), [2], '🔴 VP-5: the resolvable line only');
    assert.equal(txt(S.q('.cartnote')), '1 plato ya no está disponible', '🔴 VP-5: the null line DISCLOSED (never silent)');
  } finally { S.w.close(); }
});
test('Volver a pedir — a cart MID-PLACEMENT (a pending placement record / a frozen cart) is NEVER overwritten: the store opens on its own state', async () => {
  // (advisor 11-02: the store's OWN predicate decides — a cart frozen for a placement is read-only there, so it is here)
  for (const seed of [(st) => st.setItem('capp:x_pizza:cart', JSON.stringify({ ...JSON.parse(frozenCart()['capp:x_pizza:cart']) }))]) {
    const { S, st } = await againBoot({ seed });
    const before = recOf(st.getItem('capp:x_pizza:cart'));
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush(); await flush();
      assert.equal(recOf(st.getItem('capp:x_pizza:cart')), before, '🔴 VP-6: the stored cart untouched');
      assert.notEqual(S.q('#toast') && S.q('#toast').textContent, 'Pedido cargado en tu carrito', '🔴 VP-6: no «cargado» claim');
    } finally { S.w.close(); }
  }
});
test('Volver a pedir — «+» on a past dish adds ONE to that store\'s cart, stays on «Pedidos», «Agregado · {store}»', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const { S, st } = await againBoot();
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.otabs [data-val="again"]'); await flush(); await flush();
    S.click(`.agains [data-act="add-past"][data-id="${marg.dish_id}"]`); await flush();
    S.click(`.agains [data-act="add-past"][data-id="${marg.dish_id}"]`); await flush();
    const c = cartOfSt(st, 'x_pizza');
    assert.deepEqual(c.lines.map((l) => [l.key, l.qty]), [[String(marg.dish_id), 2]], '🔴 VP-7: one more per tap, in THAT store\'s cart');
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', '🔴 VP-7: still on «Pedidos»');
    const NAME = SC.complete.body.restaurants.find((r) => r.restaurant_id === 'x_pizza').name;
    assert.equal(S.q('#toast').textContent, `Agregado · ${NAME}`);
  } finally { S.w.close(); }
});
test('Volver a pedir — «+» over a PURCHASED cart (a placed marker for its generation): the store\'s own reconcile clears it, the dish starts a NEW cart (a new generation) — the purchased lines never come back', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const seed = (st) => { st.setItem('capp:x_pizza:cart', JSON.stringify({ v: 2, lines: [{ key: String(marg.dish_id), qty: 1, ex: [{}], added: 1 }], rid: 'x_pizza', mode: 'delivery', cart_gen: 'g_9' }));
    st.setItem('capp:x_pizza:placed', JSON.stringify({ order_id: 'XP-DONE', cart_gen: 'g_9', outcome: 'placed', at: T0 })); };
  const { S, st } = await againBoot({ seed });
  try {
    const before = recOf(st.getItem('capp:x_pizza:cart'));
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.otabs [data-val="again"]'); await flush(); await flush();
    S.click(`.agains [data-act="add-past"][data-id="${marg.dish_id}"]`); await flush(); await flush();
    void before; const after = cartOfSt(st, 'x_pizza');
    assert.deepEqual(after.lines.map((l) => [l.key, l.qty]), [[String(marg.dish_id), 1]], '🔴 VP-9: ONE new line — the purchased one never resurrected');
    assert.ok(typeof after.cart_gen === 'string' && after.cart_gen !== 'g_9', '🔴 VP-9: a NEW cart generation (never the purchased one\'s)');
  } finally { S.w.close(); }
});
// ── Volver a pedir r2 (Codex VP r1) ──
test('Volver a pedir r2 (Codex VP r1 #2, the REAL held flow): a pill tapped while the menu cannot load yet, then RELEASED («Cerrar» on the app\'s error sheet) or the identity changes ⇒ a later menu opens nothing and applies no recipe', async () => {
  const other = PROV.x_pizza.envelope.menu.dishes.find((d) => d.dish_id && d.name !== 'Margherita' && !d.variantOf);
  const OWN = JSON.stringify({ v: 2, lines: [{ key: String(other.dish_id), qty: 1, ex: [{}], added: 1 }], rid: 'x_pizza', mode: 'delivery' });
  for (const how of ['release', 'identity']) {
    let xp = how === 'release' ? 'fail' : 'hold';
    const { S, st, fb } = await againBoot({ envelope: (rid) => (rid === 'x_pizza' ? xp : 'ok'), seed: (st) => st.setItem('capp:x_pizza:cart', OWN) });
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush();
      assert.equal(S.ui.store(), null, 'premise: held (the menu is not here)');
      if (how === 'release') {
        assert.ok(S.q('[data-act="menu-close"]'), 'premise: the app\'s menu error sheet (frame 15) with «Cerrar»');
        S.click('[data-act="menu-close"]'); await flush();
        assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', 'premise: still on «Pedidos» (no navigation since the release)');
      } else {
        await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
        while (S.pend.x_pizza && S.pend.x_pizza.length) S.release('x_pizza');
        await flush(); await flush(); await flush();
      }
      assert.equal(S.ui.store(), null, `🔴 VP-12 ${how}: the late menu opens NO store`);
      if (how === 'identity') {   // r3 (owner 11-19) re-pointed: the sign-out restarts the app and her cart leaves with her — no recipe landed
        assert.equal(recOf(st.getItem('capp:x_pizza:cart')), null, '🔴 VP-12 identity: no recipe applied to the cart (her cart left the device with her)');
        assert.equal(S.replaced.length, 1, 'premise: the sign-out restarted the app');
        const { S: F } = await relaunch(st, null);
        try {
          await until(() => F.q('.rlist .rcard[data-rid="x_pizza"]')); F.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
          assert.ok(F.ui.store() && F.ui.store().rid === 'x_pizza', 'premise: the store opened on the plain tap (the restarted app)');
          assert.deepEqual(J(F.ui.store().ui.cart.lines().map((l) => l.key)), [], '🔴 VP-12 identity: the restarted app\'s cart carries no stale «Volver a pedir»');
        } finally { F.w.close(); }
        continue;
      }
      assert.equal(recOf(st.getItem('capp:x_pizza:cart')), OWN, `🔴 VP-12 ${how}: no recipe applied to the cart`);
      // and a LATER plain visit of that store shows THEIR cart — no left-over recipe. After the release: straight from «Pedidos»
      // (its «Volver a pedir» store header — no navigation in between); after the identity change: from Inicio
      xp = 'ok';
      if (how === 'release') { S.ui.cache.get('x_pizza'); await flush(); await flush();   // the menu arrives in the background (a revalidation), still on «Pedidos»
        S.click('.otabs [data-val="again"]'); await flush(); S.click('.agains .urow[data-act="open-store"][data-rid="x_pizza"]'); }
      else { S.click('.tabbar [data-tab="home"]'); await flush(); await flush(); while (S.pend.x_pizza && S.pend.x_pizza.length) S.release('x_pizza'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); }
      await flush(); await flush(); await flush();
      assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', 'premise: the store opened on the plain tap');
      assert.deepEqual(JSON.parse(JSON.stringify(S.ui.store().ui.cart.lines().map((l) => [l.key, l.qty]))), [[String(other.dish_id), 1]], `🔴 VP-12 ${how}: the customer's own cart, no stale «Volver a pedir»`);
    } finally { S.w.close(); }
  }
});
test('Volver a pedir r2 — the recipe by its DATA (Codex VP r1 #3/#4/#20): options strictly by kind (a name is never matched as an id), a malformed options container, an unknown recipe_format and count > qty ⇒ unavailable + disclosed — never a plain dish', async () => {
  const moz = (() => { const m = CappMenu.adaptMenu(PROV.x_pizza.envelope); const d = m.dishes.find((x) => x.name === 'Margherita'); return m.extrasFor(d.key).find((e) => e.name === 'Mozzarella'); })();
  assert.ok(moz && String(moz.id) !== 'Mozzarella', 'premise: the extra\'s legacy id differs from its name');
  const cases = [
    ['a NAME-kind option carrying the legacy id', (e) => { e.items[0].options = [{ name: String(moz.id), count: 1 }]; }],
    ['a malformed options container', (e) => { e.items[0].options = { name: 'Mozzarella' }; }],
    ['a mixed-kind option', (e) => { e.items[0].options = [{ name: 'Mozzarella', id: 'x', count: 1 }]; }],
    ['count > qty', (e) => { e.items[0].options = [{ name: 'Mozzarella', count: 3 }]; }],
  ];
  for (const [label, mut] of cases) {
    const db = {}, orders = {};
    const { e } = placeReal(db, orders, 'u_ana', 'XP-W1', { ts: T0 - 86400e3 }); mut(e);
    const { S } = await pedidosBoot(db, { orders, contextFor: AGAIN_CTX });
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      const pill = S.q('.orow [data-act="reorder"][data-oid="XP-W1"]');
      if (label === 'a malformed options container' || label === 'a mixed-kind option') { assert.equal(pill, null, `🔴 VP-13 ${label}: the line is null ⇒ no pill`); continue; }
      S.click(pill); await flush(); await flush(); await flush();
      assert.equal(JSON.parse(JSON.stringify(S.ui.store().ui.cart.lines())).length, 0, `🔴 VP-13 ${label}: not rebuilt`);
      assert.equal(txt(S.q('.cartnote')), '2 platos ya no están disponibles', `🔴 VP-13 ${label}: disclosed`);
    } finally { S.w.close(); }
  }
  const db = {}, orders = {}; const { e } = placeReal(db, orders, 'u_ana', 'XP-W2', { ts: T0 - 86400e3 }); e.recipe_format = 'canonical';
  const { S } = await pedidosBoot(db, { orders, contextFor: AGAIN_CTX });
  try { S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); assert.equal(S.q('[data-act="reorder"]'), null, '🔴 VP-14: a format this build does not rebuild ⇒ no pill'); } finally { S.w.close(); }
});
test('Volver a pedir r2 — «+» (Codex VP r1 #5/#7/#8): an existing line the live menu no longer carries ⇒ nothing written (the store opens and discloses); a SOLD-OUT dish ⇒ its store, nothing added', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const plus = async (S) => { S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); S.click('.otabs [data-val="again"]'); await flush(); await flush(); S.click(`.agains [data-act="add-past"][data-id="${marg.dish_id}"]`); await flush(); await flush(); };
  const GONE = JSON.stringify({ v: 2, lines: [{ key: 'GONE_DISH', qty: 2, ex: [{}, {}], added: 1 }], rid: 'x_pizza', mode: 'delivery' });
  { const { S, st } = await againBoot({ seed: (st) => st.setItem('capp:x_pizza:cart', GONE) });
    try { await plus(S); assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', '🔴 VP-15: the store opens (its own disclosure)'); assert.ok(!(S.q('#toast') && S.q('#toast').textContent.startsWith('Agregado')), '🔴 VP-15: no silent «Agregado» over a shortened cart'); void st; } finally { S.w.close(); } }
  { const { S, st } = await againBoot({ seed: (st) => st.setItem('capp:avail:x_pizza', JSON.stringify([String(marg.dish_id)])) });
    try { await plus(S); assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', '🔴 VP-17: a sold-out dish ⇒ its store'); const c = cartOfSt(st, 'x_pizza'); assert.ok(!c || !c.lines.some((l) => l.key === String(marg.dish_id) && l.qty > 0), '🔴 VP-17: nothing added to the cart (C-3r W1: no longer `|| true`)'); assert.ok(!(S.q('#toast') && S.q('#toast').textContent.startsWith('Agregado')), '🔴 VP-17: nothing added'); } finally { S.w.close(); } }
});
// G2 (advisor 11-16): an existing line whose EXTRA the live menu no longer offers is TRIMMED by the restore — never a silent
// «Agregado» over that changed cart either: the store opens and discloses (its own extra-removed note)
test('TRIM-ADDPAST: «+» on a past dish over a cart whose extra was deleted ⇒ the store opens (its own disclosure); no silent «Agregado»', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const TRIMMED = JSON.stringify({ v: 2, lines: [{ key: String(marg.dish_id), qty: 1, ex: [{ GONE_EXTRA: 1 }], added: 1, xn: { GONE_EXTRA: 'Queso extra' } }], rid: 'x_pizza', mode: 'delivery' });
  const { S } = await againBoot({ seed: (st) => st.setItem('capp:x_pizza:cart', TRIMMED) });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); S.click('.otabs [data-val="again"]'); await flush(); await flush();
    S.click(`.agains [data-act="add-past"][data-id="${marg.dish_id}"]`); await flush(); await flush();
    assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', '🔴 TRIM-ADDPAST: the store opens (its own disclosure)');
    assert.ok(!(S.q('#toast') && S.q('#toast').textContent.startsWith('Agregado')), '🔴 TRIM-ADDPAST: no silent «Agregado» over a trimmed cart');
  } finally { S.w.close(); }
});
test('Volver a pedir r2 (Codex VP r1 #6): the rebuilt cart records the prices ON SHOW (provenance) — a later change is the cart\'s own priceChanges()', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const { S, st } = await againBoot();
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush(); await flush();
    const ui = S.ui.store().ui, moz = ui.menu.extrasFor(String(marg.dish_id)).find((e) => e.name === 'Mozzarella');
    const c = cartOfSt(st, 'x_pizza'), L = c.lines.find((l) => l.key === String(marg.dish_id));
    const cents = (v) => Math.round(Number(v) * 100), b = cents(ui.menu.dish(String(marg.dish_id)).price);
    assert.deepEqual(L.seen, [{ b, x: { [moz.key]: cents(moz.price) } }, { b, x: {} }], '🔴 VP-18: seen = the live prices at the rebuild');
    assert.deepEqual(JSON.parse(JSON.stringify(ui.cart.priceChanges())), [], 'nothing changed yet');
  } finally { S.w.close(); }
});
// ── C-3r G1 (advisor 11-13, option A ruling): the frame-13 price note on «Volver a pedir» against the PAST order, from S-D's v1
// price_snapshot (the REAL writer: attachCustomerAttribution → reorderPriceSnapshot, served by the real getMyOrders core). A v1
// snapshot carries the DISH price only (unit_cents), so: a dish price change since the order ⇒ the note, exact from → to; an EXTRA's
// change ⇒ no note (extras are compared at the live price — the v1 rule; v2 extras_cents upgrades it); no snapshot ⇒ no note.
// The cart always shows and charges the live price; the note is the courtesy disclosure, never an invented past price.
const G1_PRICE = (patch) => { const env = J(PROV.x_pizza.envelope); patch(env.menu); return env; };
// writer: 'v1' — the order as the pre-v2 main stored it (RC_V1, the v1 RULE cells); 'v2' — as THIS tree's writer stores it now (the C-3r v2
// cells, whose receipts are 3a's fixture from the same writer). Each premise is that writer's own output, never a hand-built shape
async function g1Reorder(patch, { dropSnapshot = false, receipts, writer = 'v1' } = {}) {
  const { S, st, db } = await againBoot({ ...(writer === 'v1' ? { writer: 'v1' } : {}), envelope: (rid) => (rid === 'x_pizza' ? 'hold' : 'ok'), ...(receipts ? { receipts } : {}) });
  const e = db.u_ana['XP-V1'];
  if (writer === 'v1') assert.deepEqual(J(e.price_snapshot), { v: 1, lines: [{ unit_cents: 29900, line_cents: 64800 }] }, 'premise: the v1 writer\'s snapshot (2× Margherita L 299, Mozzarella once)');
  else assert.deepEqual(J(e.price_snapshot), J(C3V2.price_snapshot), 'premise: this tree\'s writer stores the SAME v2 snapshot 3a\'s receipt fixture serves');
  if (dropSnapshot) delete e.price_snapshot;   // an entry written before S-D (the base writer) — the row carries no snapshot
  S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
  S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush();
  S.release('x_pizza', G1_PRICE(patch)); await flush(); await flush(); await flush();
  return { S, st, db };
}
const g1Changes = (S) => JSON.parse(JSON.stringify(S.ui.store().ui.cart.priceChanges())).map((c) => [c.name, c.sig ? 'extra' : 'plain', c.fromCents, c.toCents]);
test('C-3r G1 v1 RULE (advisor 11-13, after Codex C-3r r1 P2): a dish price changed since the order ⇒ the frame-13 note ONLY for the OPTION-LESS configuration (unit = unit_cents exactly; struck old subtotal = unit_cents × n); the configuration WITH an extra gets NO note under v1', async () => {
  const { S } = await g1Reorder((m) => { m.dishes.find((d) => d.name === 'Margherita').price = 309; });
  try {
    assert.deepEqual(g1Changes(S), [['Margherita', 'plain', 29900, 30900]], '🔴 G1-dish: only the option-less configuration, exact from → to');
    const notes = S.qa('.cartnote[role="status"] .cn-l').map((x) => x.textContent);
    assert.deepEqual(notes, ['Cambió el precio de Margherita: antes L 299, ahora L 309.'], '🔴 G1-dish: the one frame-13 line, exact');
    assert.deepEqual(S.qa('.cline .cl-old').map((x) => x.textContent), ['L 299'], '🔴 G1-dish: the ONE struck old subtotal = unit_cents × 1');
  } finally { S.w.close(); }
});
test('C-3r G1 v1 RULE — Codex C-3r r1 P2 repro (Margherita 299→309 AND Mozzarella 50→60): never an «antes» built from the snapshot dish + a LIVE extra (it would read «antes L 359»; the configuration really cost L 349) — the extra configuration gets no note, the plain one is exact', async () => {
  const { S } = await g1Reorder((m) => { m.dishes.find((d) => d.name === 'Margherita').price = 309; m.extras.find((x) => x.name === 'Mozzarella').price = 60; });
  try {
    const notes = S.qa('.cartnote[role="status"] .cn-l').map((x) => x.textContent);
    assert.ok(!notes.some((n) => /L 359|L 349|Mozzarella/.test(n)), `🔴 G1-mixed: no configured «antes» from mixed sources (${notes.join(' | ')})`);
    assert.deepEqual(notes, ['Cambió el precio de Margherita: antes L 299, ahora L 309.'], '🔴 G1-mixed: only the provable line');
    assert.deepEqual(S.qa('.cline .cl-old').map((x) => x.textContent), ['L 299'], '🔴 G1-mixed: only the provable struck subtotal');
  } finally { S.w.close(); }
});
test('C-3r G1 v1 RULE (advisor 11-13, option A): an EXTRA\'s price changed but the dish\'s did not ⇒ NO note (a v1 snapshot has no extra prices; the cart shows the live price)', async () => {
  const { S } = await g1Reorder((m) => { m.extras.find((x) => x.name === 'Mozzarella').price = 60; });
  try {
    assert.deepEqual(g1Changes(S), [], '🔴 G1-v1-extra: no change recorded for an extra under a v1 snapshot');
    assert.equal(S.q('.cartnote[role="status"] .cn-l'), null, '🔴 G1-v1-extra: no note');
  } finally { S.w.close(); }
});
test('C-3r G1 (no snapshot — an entry from before S-D): the dish price changed ⇒ NO note; live prices only (never an invented past price)', async () => {
  const { S } = await g1Reorder((m) => { m.dishes.find((d) => d.name === 'Margherita').price = 309; }, { dropSnapshot: true });
  try {
    assert.deepEqual(g1Changes(S), [], '🔴 G1-none: no snapshot ⇒ no change recorded');
    assert.equal(S.q('.cartnote[role="status"] .cn-l'), null, '🔴 G1-none: no note');
  } finally { S.w.close(); }
});
test('Volver a pedir r3 (Codex VP r2 #3): a pill held on a loading menu, then the customer goes to Buscar ⇒ the late menu opens NOTHING (the held tap is void with the reorder)', async () => {
  const { S } = await againBoot({ envelope: (rid) => (rid === 'x_pizza' ? 'hold' : 'ok') });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush();
    assert.equal(S.ui.store(), null, 'premise: held');
    S.click('.tabbar [data-tab="search"]'); await flush();
    while (S.pend.x_pizza && S.pend.x_pizza.length) S.release('x_pizza');
    await flush(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 VP-21: the abandoned store never opens');
    assert.ok(S.q('#gq'), 'still on Buscar');
  } finally { S.w.close(); }
});
test('Volver a pedir (advisor 11-02): «+» from «Pedidos» and «+» INSIDE the store leave the SAME stored AND in-memory cart, from every starting state (empty, other lines, the same dish, purchased, frozen, every write failing)', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita'), M = String(marg.dish_id);
  const other = PROV.x_pizza.envelope.menu.dishes.find((d) => d.dish_id && d.name !== 'Margherita' && !d.variantOf), O = String(other.dish_id);
  const cartJ = (lines, extra) => JSON.stringify({ v: 2, lines, rid: 'x_pizza', mode: 'delivery', ...extra });
  const STATES = {
    empty: {},
    'other lines': { 'capp:x_pizza:cart': cartJ([{ key: O, qty: 1, ex: [{}], added: 1 }], { cart_gen: 'G1' }) },
    'the same dish': { 'capp:x_pizza:cart': cartJ([{ key: M, qty: 1, ex: [{}], added: 1 }], { cart_gen: 'G1', mode: 'pickup' }) },
    purchased: { 'capp:x_pizza:cart': cartJ([{ key: M, qty: 1, ex: [{}], added: 1 }], { cart_gen: 'g_9' }), 'capp:x_pizza:placed': JSON.stringify({ order_id: 'XP-DONE', cart_gen: 'g_9', outcome: 'placed', at: T0 }) },
    frozen: frozenCart(),
    'every cart write fails': { failWrites: true },
  };
  const norm = (raw, seedRaw) => { if (raw == null) return null; const c = JSON.parse(raw), sg = seedRaw ? JSON.parse(seedRaw).cart_gen : undefined;
    return { ...c, cart_gen: c.cart_gen === sg ? 'KEPT' : typeof c.cart_gen === 'string' ? 'NEW' : c.cart_gen }; };
  // the store's IN-MEMORY cart too (Codex VP r5 #2): opened by a plain tap when «+» from Pedidos did not already open it
  const memOf = async (S) => { if (!S.ui.store()) { S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush(); }
    return JSON.parse(JSON.stringify(S.ui.store().ui.cart.lines().map((l) => [l.key, l.qty, l.ex]))); };
  for (const [name, seedMap0] of Object.entries(STATES)) {
    const { failWrites, ...seedMap } = seedMap0;
    const seed = (st) => { for (const [k, v] of Object.entries(seedMap)) st.setItem(k, v); };
    // the failing write lives on the DEVICE storage itself (C-7: the seed writes through a tagging view — a stub on the view is never reached)
    const device = () => { if (!failWrites) return undefined; const st = g7Store(G7_PROFILE({ promos: true })), set = st.setItem.bind(st); st.setItem = (k, v) => { if (k === 'capp:x_pizza:cart') throw new Error('quota'); return set(k, v); }; return st; };
    let fromPedidos, fromStore;
    { const { S, st } = await againBoot({ seed, storage: device() });
      try { S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); S.click('.otabs [data-val="again"]'); await flush(); await flush();
        S.click(`.agains [data-act="add-past"][data-id="${M}"]`); await flush(); await flush();
        const said = !!(S.q('#toast') && S.q('#toast').textContent.startsWith('Agregado'));
        fromPedidos = { stored: norm(recOf(st.getItem('capp:x_pizza:cart')), seedMap['capp:x_pizza:cart']), memory: await memOf(S) };
        if (failWrites) assert.equal(said, false, '🔴 VP-eq: a failed persist never says «Agregado»'); } finally { S.w.close(); } }
    { const { S, st } = await againBoot({ seed, storage: device() });
      try { await flush(); S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
        const b = S.q(`[data-act="inc"][data-id="${M}"]`); assert.ok(b, `premise (${name}): the store's own «+»`); S.click(b); await flush(); await flush();
        fromStore = { stored: norm(recOf(st.getItem('capp:x_pizza:cart')), seedMap['capp:x_pizza:cart']), memory: await memOf(S) }; } finally { S.w.close(); } }
    assert.deepEqual(fromPedidos, fromStore, `🔴 VP-eq «${name}»: the same stored AND in-memory cart as a «+» inside the store`);
  }
});
test('Volver a pedir — a held reorder is VOID once the customer goes elsewhere: a later plain visit of the store keeps its own cart', async () => {
  const other = PROV.x_pizza.envelope.menu.dishes.find((d) => d.dish_id && d.name !== 'Margherita' && !d.variantOf);
  const { S, st } = await againBoot({ seed: (st) => st.setItem('capp:x_pizza:cart', JSON.stringify({ v: 2, lines: [{ key: String(other.dish_id), qty: 1, ex: [{}], added: 1 }], rid: 'x_pizza', mode: 'delivery' })) });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const rd = S.ui.state; void rd;
    S.w.document.querySelector('.orow [data-act="reorder"][data-oid="XP-V1"]');
    // the reorder is armed but the customer leaves for Buscar before any store mounts (the tab is a user navigation)
    S.ui.state.reorder = { rid: 'x_pizza', lines: [] };
    S.click('.tabbar [data-tab="search"]'); await flush();
    assert.equal(S.ui.state.reorder, null, '🔴 VP-8: leaving voids the held reorder');
  } finally { S.w.close(); }
});
test('Receipt API (capp-signup-api.getReceipt): the contract whitelist — injected fields never survive; a malformed line ⇒ lines null; absent totals stay absent; a bad id is refused with NO request; a receipt for another id ⇒ failed', async () => {
  const A = require('./capp-signup-api.js'); const sent = [];
  const mk = (json, status = 200) => A.createSignupApi({ endpoints: { getMyOrders: 'https://fn.test/getMyOrders' }, fetch: async (u, i) => { sent.push([u, i]); return { status, json: async () => json }; } });
  const base = { order_id: 'XP-9', ts: 1, restaurant: 'x_pizza', order_type: 'delivery', status: 'delivered', lines: [{ qty: 1, description: 'A', line_cents: 100, cost: 1 }], items_text: '1x A', totals: { total_cents: 100, tip_cents: 'x' },
    tender: { method: 'card', last4: '4242', reference: 'R' }, address: { detected: 'D', details: 'X', area: 'P', lat: 14 }, tracking_token: 'tk', customer_phone: '5049', payment_reference: 'ref', lat: 14 };
  const r = await mk({ ok: true, receipt: base }).getReceipt({ idToken: 't', orderId: 'XP-9' });
  assert.deepEqual(r, { ok: true, receipt: { order_id: 'XP-9', ts: 1, restaurant: 'x_pizza', order_type: 'delivery', status: 'delivered', lines: [{ qty: 1, description: 'A', line_cents: 100 }], items_text: '1x A', totals: { total_cents: 100 }, tender: { method: 'card' }, address: { detected: 'D', details: 'X', area: 'P' } } }, '🔴 RC-10: the whitelist, field by field');
  assert.equal((await mk({ ok: true, receipt: { ...base, lines: [{ qty: 1, description: 'A', line_cents: 100 }, { qty: 0, description: 'B', line_cents: 1 }] } }).getReceipt({ idToken: 't', orderId: 'XP-9' })).receipt.lines, null, '🔴 RC-10: one malformed line ⇒ null (the items_text lines)');
  assert.equal('address' in (await mk({ ok: true, receipt: { ...base, order_type: 'pickup' } }).getReceipt({ idToken: 't', orderId: 'XP-9' })).receipt, false, 'no address on a pickup');
  const cash = await mk({ ok: true, receipt: { ...base, tender: { method: 'cash', cash_tendered_cents: 50000 } } }).getReceipt({ idToken: 't', orderId: 'XP-9' }); assert.deepEqual(cash.receipt.tender, { method: 'cash', cash_tendered_cents: 50000 });
  assert.deepEqual(await mk({ ok: true, receipt: base }).getReceipt({ idToken: 't', orderId: 'XP-8' }), { ok: false, reason: 'failed' }, '🔴 RC-10: a receipt for ANOTHER id is never used');
  assert.deepEqual(await mk({ ok: false, reason: 'not_found' }, 404).getReceipt({ idToken: 't', orderId: 'XP-9' }), { ok: false, reason: 'not_found' });
  const n = sent.length;
  for (const id of ['', 'a b', 'x'.repeat(65), null, 'XP/9']) assert.deepEqual(await mk({}).getReceipt({ idToken: 't', orderId: id }), { ok: false, reason: 'bad_request' }, String(id));
  assert.deepEqual(await mk({}).getReceipt({ orderId: 'XP-9' }), { ok: false, reason: 'unauthenticated' });
  assert.equal(sent.length, n, '🔴 RC-10: a refused argument sends NOTHING');
});
// Pagination (advisor ruling 2026-11-01): ONE page of 20 — v6 draws no «load more»; next_cursor is deliberately not followed (not a defect)
test('capp-dark §3: the SHELL\'s own live map (the Inicio pin editor) is built in the OS theme and restyled in place on a flip; destroy detaches', async () => {
  let dark = true; const ls = new Set();
  const media = { matchMedia: (q) => ({ get matches() { return q === '(prefers-color-scheme: dark)' ? dark : false; }, addEventListener: (t, f) => ls.add(f), removeEventListener: (t, f) => ls.delete(f), addListener: (f) => ls.add(f), removeListener: (f) => ls.delete(f) }) };
  const flip = (v) => { dark = v; for (const f of [...ls]) f(); };
  const S = bootShell({ media, runtime: { ...RUNTIME, mapsKey: 'k_test' } });
  try {
    const made = [];
    S.w.google = { maps: { Map: class { constructor(el, o) { this.styles = o.styles; this.sets = 0; made.push(this); } addListener() {} getCenter() { return null; } setOptions(o) { this.sets++; if ('styles' in o) this.styles = o.styles; } } } };
    await flush(); S.click('[data-act="addr"]'); S.click('[data-act="addr-new"]'); await flush(); await flush();
    const m = made.at(-1); assert.ok(m, 'premise: the pin editor\'s map');
    assert.equal(m.styles, S.w.CappTheme.MAP_DARK, '🔴 DK-pinmap: built dark');
    flip(false); await flush(); assert.equal(m.styles, null, '🔴 DK-pinmap: restyled light in place'); assert.equal(made.length, 1, 'no new map');
    S.ui.destroy(); flip(true); await flush(); assert.equal(m.sets, 1, '🔴 DK-pinmap: destroy detaches the subscription');
  } finally { S.w.close(); }
});
test('capp-dark §4: the INSTALLED app\'s status-bar icons follow the theme — once at boot, then exactly ONE native call per real flip (the media event, or the resume re-read when that event was lost); the web (no plugin) is a no-op; destroy detaches', async () => {
  let dark = true; const ls = new Set();
  const media = { matchMedia: (q) => ({ get matches() { return q === '(prefers-color-scheme: dark)' ? dark : false; }, addEventListener: (t, f) => ls.add(f), removeEventListener: (t, f) => ls.delete(f), addListener: (f) => ls.add(f), removeListener: (f) => ls.delete(f) }) };
  const calls = [];
  const S = bootShell({ media, preMount: (w) => { w.Capacitor = { getPlatform: () => 'android', Plugins: { StatusBar: { setStyle: (o) => { calls.push(o.style); return Promise.resolve(); } } } }; } });
  try {
    await flush();
    assert.deepEqual(calls, ['DARK'], '🔴 DK-bar: at boot, light icons on the dark page (Style.Dark)');
    dark = false; for (const f of [...ls]) f(); await flush();
    assert.deepEqual(calls, ['DARK', 'LIGHT'], '🔴 DK-bar: ONE call on the flip');
    for (const f of [...ls]) f(); await flush(); assert.equal(calls.length, 2, 'no call without a real change');
    dark = true;   // the media event is LOST while backgrounded: only the NATIVE resume (Capacitor's `resume` document event) reconciles
    S.w.document.dispatchEvent(new S.w.Event('resume')); await flush();
    assert.deepEqual(calls, ['DARK', 'LIGHT', 'DARK'], '🔴 DK-bar: the native resume re-reads — exactly one call, no visibilitychange (Codex dark r1 #2)');
    S.ui.destroy(); dark = false; for (const f of [...ls]) f(); await flush();
    assert.equal(calls.length, 3, '🔴 DK-bar: destroy detaches');
  } finally { S.w.close(); }
  const W = bootShell({ media });   // the web: no Capacitor bridge
  try { await flush(); dark = !dark; for (const f of [...ls]) f(); await flush(); assert.ok(W.q('.app'), 'the web shell runs with no plugin'); } finally { W.w.close(); }
});
// ── C-6a (D-3 r3): the tab titles across the REAL navigation; the desktop footer; the member's «Direcciones» row ──
test('C-6a titles: the tab follows every screen — Inicio (the directory\'s city), Buscar with its query, the store, a dish, the cart, Entrega & Pago, Pedidos, Cuenta', async () => {
  const S = bootShell(); await flush();
  const CITY = SC.complete.body.platform.city_label, NAME = SC.complete.body.restaurants.find((r) => r.restaurant_id === 'x_pizza').name;
  assert.equal(S.w.document.title, CITY ? `Sherpa — Pedí a domicilio en ${CITY}` : 'Sherpa — Pedí a domicilio', '🔴 SEO-title: Inicio');
  S.click('.tabbar [data-tab="search"]'); await flush();
  const i = S.q('#gq'); i.value = 'pizza'; i.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
  assert.equal(S.w.document.title, '«pizza» — Buscar · Sherpa', '🔴 SEO-title: Buscar');
  S.click('.tabbar [data-tab="home"]'); await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  assert.equal(S.w.document.title, `${NAME} — menú y pedidos a domicilio · Sherpa`, '🔴 SEO-title: the store');
  const ui = S.ui.store().ui, d = ui.menu.dishes.find((x) => !x.launcher && !x.variantOf);
  assert.ok(ui.openDetail(d.key), 'premise: the dish sheet'); await flush();
  assert.equal(S.w.document.title, `${d.name} · ${NAME} · Sherpa`, '🔴 SEO-title: a dish');
  S.click('#detail-overlay[data-act="dclose"]'); await flush();   // the sheet's own close (the overlay)
  ui.cart.inc(d.key); ui.openCart(); await flush();
  assert.equal(S.w.document.title, `Tu pedido · ${NAME} · Sherpa`, '🔴 SEO-title: the cart');
  S.w.close();
  const A = bootShell(); await flush(); A.click('.tabbar [data-tab="orders"]'); await flush();
  try { assert.equal(A.w.document.title, 'Pedidos · Sherpa', '🔴 SEO-title: Pedidos'); } finally { A.w.close(); }
});
// DEFLAKE (advisor 11-13): the footer's legal read waits for the browser's IDLE (askLegal: requestIdleCallback, else 200 ms). A cell
// that waits a FIXED time for it races the boot under load; these cells OWN the idle instead (held, released) — order, never time
const heldIdle = () => { const q = []; return { q, pre: (w) => { w.matchMedia = fakeMedia(true).matchMedia; w.requestIdleCallback = (f) => { q.push(f); return q.length; }; }, run: async () => { for (const f of q.splice(0)) f({ didTimeout: false, timeRemaining: () => 50 }); await flush(); await flush(); } }; };
test('C-6a footer: on the DESKTOP Inicio, last in the body — Ayuda at once; Términos / Privacidad once the platform\'s legal URLs arrive (fetched ONCE at idle, kept on the device); hidden on the phone', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })), I = heldIdle();
  const { S } = await pedidosBoot({}, { storage: st, runtime: { ...G7_RUNTIME, supportWhatsapp: '50497952893' }, preMount: I.pre });
  try {
    await I.run();   // the idle fires: the legal read lands
    const f = S.q('.home-body > footer.dfoot'); assert.ok(f, '🔴 SEO-foot: the footer, in the Inicio body');
    assert.deepEqual([...f.querySelectorAll('li')].map((x) => x.textContent), ['Ayuda', 'Términos', 'Privacidad'], '🔴 SEO-foot: the legal links once known');
    assert.equal(f.querySelector('a').getAttribute('href'), 'https://legal.test/t', 'the platform\'s own URL');
    assert.deepEqual(JSON.parse(st.getItem('capp:legal')), { terms: 'https://legal.test/t', privacy: 'https://legal.test/p' }, 'kept on the device (cached-first next time)');
  } finally { S.w.close(); }
  const P = bootShell(); await flush();
  try { assert.equal(P.q('footer.dfoot'), null, '🔴 SEO-foot: the phone renders no footer (its DOM unchanged)'); } finally { P.w.close(); }
});
test('C-6a r2 (Codex r1 #1-#5): the footer\'s Ayuda opens the platform support chat; the legal slots are reserved until they land (no shift); nothing is fetched once Inicio was left before idle; a failing storage write never loses the links; the footer is on every Inicio state', async () => {
  // DEFLAKE (advisor 11-13): the legal read waits for the browser's IDLE (askLegal: requestIdleCallback, else a 200 ms timer). The cell
  // used to race it with fixed 400 ms sleeps — under load the boot's own flushes outlasted 200 ms and the read landed BEFORE the
  // «reserved» premise was checked (3a: a different cell each run at load ~20). Now each block OWNS the idle: requestIdleCallback is
  // held and released by the cell, so every assertion is about ORDER (before / after the idle), never about wall time.
  const RT = { ...G7_RUNTIME, supportWhatsapp: '50497952893' };
  { const I = heldIdle(); const { S } = await pedidosBoot({}, { runtime: RT, preMount: I.pre });
    try {
      const li = () => [...S.q('footer.dfoot').querySelectorAll('li')].map((x) => [x.textContent, x.className]);
      assert.equal(I.q.length, 1, 'premise: the legal read is waiting for the idle');
      assert.deepEqual(li(), [['Ayuda', ''], ['Términos', 'rsv'], ['Privacidad', 'rsv']], '🔴 C6A-2: the slots reserved before the fetch (the same row composition)');
      await I.run();
      assert.deepEqual(li(), [['Ayuda', ''], ['Términos', ''], ['Privacidad', '']], 'the real links in the same slots');
      const opened = []; S.w.open = (u) => opened.push(u);
      S.click('footer.dfoot [data-act="site-help"]'); await flush();
      assert.deepEqual(opened, ['https://wa.me/50497952893'], '🔴 C6A-1: Ayuda = the platform support chat');
    } finally { S.w.close(); } }
  { const I = heldIdle(); const { S, g } = await pedidosBoot({}, { runtime: RT, preMount: I.pre, noFlush: true });
    const cfg = () => g.sent.filter((x) => x[0] === 'getSignupConfig').length;
    try {
      await flush(); S.click('.desknav [data-tab="orders"]'); await flush();   // left Inicio BEFORE the idle fired
      await I.run();   // the idle fires now — off Inicio
      assert.equal(S.q('footer.dfoot'), null, 'premise: off Inicio');
      assert.equal(cfg(), 0, '🔴 C6A-3: nothing fetched once Inicio was left before idle');
      S.click('.desknav [data-tab="home"]'); await flush(); await I.run();
      assert.equal(cfg(), 1, 'asked again on return — once');
    } finally { S.w.close(); } }
  { const st = g7Store(G7_PROFILE({ promos: true })); const set = st.setItem.bind(st); st.setItem = (k, v) => { if (k === 'capp:legal') throw new Error('quota'); return set(k, v); };
    const I = heldIdle(); const { S } = await pedidosBoot({}, { runtime: RT, storage: st, preMount: I.pre });
    try { await I.run();
      assert.deepEqual([...S.q('footer.dfoot').querySelectorAll('a')].map((a) => a.textContent), ['Términos', 'Privacidad'], '🔴 C6A-4: a failed storage write never loses the links (kept in memory)'); } finally { S.w.close(); } }
  { const E = bootShell({ media: fakeMedia(true), dirScript: ['fail'] }); await flush(); await flush();
    try { assert.ok(E.q('.home-body footer.dfoot'), '🔴 C6A-5: the footer on Inicio\'s error state too'); } finally { E.w.close(); } }
});

test('C-6a «Direcciones» (D-3 r3 frame 6) — superseded by C-DIR-1 (advisor 11-13: v6 :2170 governs): the member\'s Cuenta row after «Pedidos» opens v6\'s «Direcciones» screen', async () => {
  const { S } = await pedidosBoot({});
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); await flush();
    const rows = S.qa('.rows .rowbtn').map((b) => b.querySelector('.t').firstChild.textContent);
    assert.deepEqual(rows.slice(0, 3), ['Pedidos', 'Direcciones', 'Notificaciones'], '🔴 SEO-dir: the row, between Pedidos and Notificaciones');
    S.click('.rowbtn[data-act="addresses"]'); await flush();
    assert.equal(txt(S.q('.topbar h1')), 'Direcciones', '🔴 SEO-dir: v6\'s «Direcciones» opens (the interim location-sheet link is superseded)');
  } finally { S.w.close(); }
});
// ── C-6b (D-3 r3 f1a/f1b): the desktop top bar and the Inicio heading ──
test('C-6b bar: brand · «Entregar en» pill (the location sheet) · the search field that IS Buscar (the query, «live», on Buscar) · Inicio · Pedidos · Cuenta — no separate Buscar button', async () => {
  const S = bootShell({ media: fakeMedia(true) }); await flush();
  try {
    const nav = S.q('.desknav'); assert.ok(nav && S.q('.app').classList.contains('desk'), 'premise: the desk');
    assert.equal(nav.querySelector('.lock').textContent, 'Sherpa');
    const pill = nav.querySelector('.dn-addr'); assert.ok(pill && /Entregar en/.test(pill.textContent), '🔴 DN-1: the address pill');
    assert.deepEqual([...nav.querySelectorAll('.right .nb')].map((b) => b.textContent), ['Inicio', 'Pedidos', 'Cuenta'], '🔴 DN-1: Inicio · Pedidos · Cuenta (the v6 «Buscar» button is the field now)');
    assert.equal(nav.querySelector('.dn-search').textContent, 'Buscá restaurantes o platos', 'the field\'s placeholder');
    S.click(pill); await flush(); assert.ok(S.q('#layer .sheet, #layer [role="dialog"]'), '🔴 DN-2: the pill opens the location sheet');
    S.click('[data-act="addr-close"], #layer .scrim, #layer [data-act="close"]'); await flush();
    S.click('.desknav .dn-search'); await flush();
    assert.ok(S.q('#gq'), '🔴 DN-3: the field opens Buscar');
    const i = S.q('#gq'); i.value = 'pizza'; i.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    const f = S.q('.desknav .dn-search'); assert.ok(f.classList.contains('live') && /pizza/.test(f.textContent), '🔴 DN-3: on Buscar the field shows the query, live');
  } finally { S.w.close(); }
});
test('C-6b bar: a member\'s initial in the Cuenta avatar; the guest\'s person icon', async () => {
  const { S } = await pedidosBoot({}, { preMount: (w) => { w.matchMedia = fakeMedia(true).matchMedia; } });
  try { const av = S.q('.desknav .nb.acct .av'); assert.ok(av && /^[A-ZÁÉÍÓÚÑ]$/.test(av.textContent), `🔴 DN-4: the member's initial (${av && av.textContent})`); } finally { S.w.close(); }
  const G = bootShell({ media: fakeMedia(true) }); await flush();
  try { assert.equal(G.q('.desknav .nb.acct .av'), null); assert.ok(G.q('.desknav .nb.acct svg'), 'the guest: the person icon'); } finally { G.w.close(); }
});
test('C-6b heading: the desktop Inicio H1 «Pedí a domicilio en {the directory\'s city}» + the approved sub; the guest promo only where sign-up exists; none for a member; the phone keeps its own head', async () => {
  const CITY = SC.complete.body.platform.city_label;
  const D = bootShell({ media: fakeMedia(true) }); await flush();
  try {
    assert.equal(D.q('.h1row h1').textContent, CITY ? `Pedí a domicilio en ${CITY}` : 'Pedí a domicilio', '🔴 DN-5: the H1 from the data');
    assert.equal(D.q('.h1row p').textContent, 'Restaurantes de tu zona, con envío por Sherpa. Entregamos solo en Honduras.');
    assert.equal(D.q('.h1row .promo'), null, '🔴 DN-6: no sign-up ⇒ no «Creá tu cuenta» card');
    assert.equal(D.q('.home-head'), null, 'the desk: the bar\'s pill replaces the phone head — no empty header above the H1 (Codex C-6b r1 #4)');
  } finally { D.w.close(); }
  const G = bootShell({ media: fakeMedia(true), auth: 'unresolved', runtime: SU_RUNTIME, mountExtra: { loadSdk: fakeFirebase({}).loadSdk } }); await flush(); await flush(); await flush();
  try { assert.ok(/Creá tu cuenta y pagá en efectivo/.test(G.q('.h1row .promo') ? G.q('.h1row .promo').textContent : ''), '🔴 DN-6: the guest\'s approved promo card where sign-up exists'); } finally { G.w.close(); }
  const { S: M } = await pedidosBoot({}, { preMount: (w) => { w.matchMedia = fakeMedia(true).matchMedia; } });
  try { assert.equal(M.q('.h1row .promo'), null, '🔴 DN-6: a member\'s sample card has no data ⇒ absent'); } finally { M.w.close(); }
  const P = bootShell(); await flush();
  try { assert.equal(P.q('.h1row'), null, '🔴 DN-7: the phone: no H1 row (its DOM unchanged)'); assert.notEqual(P.w.getComputedStyle(P.q('.home-head .addr-btn')).display, 'none', 'the phone keeps its addr-btn'); } finally { P.w.close(); }
});
test('Cuenta «Ayuda» (advisor 11-02: it was a DEAD control — the host never handled `help`): the guest\'s and the member\'s row open the platform support chat; no support number ⇒ no row', async () => {
  const GR = { ...RUNTIME, guestCardOnly: true };
  for (const [label, rt] of [['guest', { ...GR, supportWhatsapp: '50497952893' }]]) {
    const S = bootShell({ auth: 'guest', runtime: rt }); await flush();
    try { S.click('.tabbar [data-tab="account"]'); await flush(); const opened = []; S.w.open = (u) => opened.push(u);
      S.click('.rowbtn[data-act="site-help"]'); await flush(); assert.deepEqual(opened, ['https://wa.me/50497952893'], `🔴 AY-1 ${label}: the support chat`); } finally { S.w.close(); }
  }
  const { S: M } = await g7Boot({ runtime: { ...G7_RUNTIME, supportWhatsapp: '50497952893' } });
  try { M.click('.tabbar [data-tab="account"]'); await flush(); const opened = []; M.w.open = (u) => opened.push(u);
    M.click('.rowbtn[data-act="site-help"]'); await flush(); assert.deepEqual(opened, ['https://wa.me/50497952893'], '🔴 AY-1 member: the support chat'); } finally { M.w.close(); }
  const N = bootShell({ auth: 'guest', runtime: GR }); await flush();
  try { N.click('.tabbar [data-tab="account"]'); await flush(); assert.equal(N.qa('.rowbtn').some((b) => /Ayuda/.test(b.textContent)), false, '🔴 AY-2: no support number ⇒ no «Ayuda» row'); assert.equal(N.q('[data-act="help"]'), null, 'never the dead host event'); } finally { N.w.close(); }
});
// ── C-6b part 2 (D-3 r3 f1a/f1b; advisor rulings 11-02): the desktop Inicio rows ──
const SIX = (() => { const base = SC.complete.body, xp = base.restaurants[0]; const extra = [3, 4, 5, 6].map((k) => ({ ...xp, restaurant_id: `tienda_${k}`, name: `Tienda ${k}`, order_id_prefix: `T${k}` }));
  return { status: SC.complete.status, body: { ...base, restaurants: [...base.restaurants, ...extra] }, etag: '"six"' }; })();
const deskSix = async (media = fakeMedia(true)) => { const S = bootShell({ media, dirScript: [SIX], envelope: (rid) => (PROV[rid] ? 'ok' : 'fail') }); await flush(); await flush(); return S; };
test('C-6b rows: the desk Inicio = «Destacados» a 4-up grid («Ver todo» + ‹ ›) · the REAL dish rows (row of dishes, ‹ ›) · «Todos los restaurantes» the 3-up grid — no «Platos populares»; the phone rows unchanged', async () => {
  const S = await deskSix();
  try {
    const secs = S.qa('.home-body > .hsec').map((x) => x.getAttribute('aria-label'));
    assert.equal(secs[0], 'Destacados'); assert.equal(secs[secs.length - 1], 'Todos los restaurantes'); assert.ok(!secs.includes('Platos populares'), '🔴 RW-1: no row without its data');
    const feat = S.q('.hsec[aria-label="Destacados"]');
    assert.ok(feat.querySelector('.rgrid.rgrid4'), '🔴 RW-1: the 4-up grid'); assert.equal(feat.querySelectorAll('.rgrid4 .rcard').length, 4, '🔴 RW-1: four per page');
    assert.ok(feat.querySelector('.acts [data-act="seeall"]') && /Ver todo/.test(feat.querySelector('.seeall').textContent), '🔴 RW-1: «Ver todo» on the store row');
    const [prev, next] = feat.querySelectorAll('.acts .nxt'); assert.ok(prev.disabled && !next.disabled, 'page 1: ‹ off, › on');
    assert.ok(S.q('.hsec[aria-label="Todos los restaurantes"] .rgrid'), '🔴 RW-1: «Todos» the 3-up grid'); assert.equal(S.qa('.hsec[aria-label="Todos los restaurantes"] .rcard').length, 6);
    for (const d of S.qa('.home-body > .hsec').filter((x) => x.querySelector('.hrow'))) { assert.ok(d.querySelector('.hrow.dishes'), `${d.getAttribute('aria-label')}: the row of dishes`); assert.equal(d.querySelector('[data-act="seeall"]'), null, '🔴 RW-1: no «Ver todo» on a dish row (no «all dishes» page)'); }
  } finally { S.w.close(); }
  const P = bootShell({ dirScript: [SIX], envelope: (rid) => (PROV[rid] ? 'ok' : 'fail') }); await flush(); await flush();
  try { assert.equal(P.q('.rgrid'), null, '🔴 RW-2: the phone keeps its own rows'); assert.ok(P.q('.rlist'), 'the phone list'); assert.equal(P.q('[data-act="seeall"]'), null); } finally { P.w.close(); }
});
test('C-6b rows: «Destacados» pages by 4 (‹ › follow the page; a filter starts over at page 1); «Ver todo» scrolls to «Todos los restaurantes»', async () => {
  const S = await deskSix();
  try {
    const page = () => S.qa('.hsec[aria-label="Destacados"] .rcard').map((c) => c.dataset.rid), btn = (a) => S.q(`.hsec[aria-label="Destacados"] [data-act="${a}"]`);
    const p1 = page(); S.click(btn('feat-next')); await flush();
    const p2 = page(); assert.equal(p2.length, 2, '🔴 RW-3: page 2 = the remaining two'); assert.ok(p2.every((r) => !p1.includes(r)), 'no repeats');
    assert.ok(btn('feat-next').disabled && !btn('feat-prev').disabled, '🔴 RW-3: the last page: › off, ‹ on');
    S.click(btn('feat-prev')); await flush(); assert.deepEqual(page(), p1, 'back to page 1');
    S.click(btn('feat-next')); await flush(); const chip = S.q('.fchip[data-act="filter"]');
    assert.ok(chip, 'premise: a filter chip'); S.click(chip); await flush(); S.click(S.q('.fchip[data-act="filter"]')); await flush();
    assert.ok(btn('feat-prev') && btn('feat-prev').disabled && page().length === 4, '🔴 RW-3: a filter starts the grid over at page 1');
    let scrolled = null; S.w.HTMLElement.prototype.scrollIntoView = function () { scrolled = this.getAttribute('aria-label'); };
    S.click(S.q('[data-act="seeall"]')); await flush(); assert.equal(scrolled, 'Todos los restaurantes', '🔴 RW-4: «Ver todo» ⇒ the full grid');
  } finally { S.w.close(); }
});
test('C-6b rows: a dish row\'s ‹ › follow its scroll — ‹ off at the start, › off at the end or with nothing to scroll (never a dead arrow)', async () => {
  const S = await deskSix();
  try {
    const sec = S.qa('.home-body > .hsec').find((x) => x.querySelector('.hrow.dishes')); assert.ok(sec, 'premise: a real dish row (the fixture\'s house dishes)');
    const row = sec.querySelector('.hrow.dishes'), prev = sec.querySelector('[data-act="rowprev"]'), next = sec.querySelector('[data-act="rownext"]');
    assert.ok(prev.disabled && next.disabled, '🔴 RW-5: jsdom has no overflow ⇒ both arrows off (nothing to scroll)');
    let left = 0; Object.defineProperties(row, { scrollWidth: { configurable: true, get: () => 1000 }, clientWidth: { configurable: true, get: () => 400 }, scrollLeft: { configurable: true, get: () => left } });
    row.dispatchEvent(new S.w.Event('scroll')); assert.ok(prev.disabled && !next.disabled, '🔴 RW-5: overflow at the start: › on');
    left = 300; row.dispatchEvent(new S.w.Event('scroll')); assert.ok(!prev.disabled && !next.disabled, 'mid-row: both on');
    left = 600; row.dispatchEvent(new S.w.Event('scroll')); assert.ok(!prev.disabled && next.disabled, '🔴 RW-5: the end: › off');
  } finally { S.w.close(); }
});
// LAST in the file (node:test runs a file's tests in order): every timer above stayed within setTimeout's range
test('store promo r4 #5: no TimeoutOverflowWarning anywhere in this file (token timers are bounded by the 48 h plausibility cap)', () => {
  const over = WARNINGS.filter((w) => w && w.name === 'TimeoutOverflowWarning');
  assert.equal(over.length, 0, `🔴 store promo r4: ${over.length} TimeoutOverflowWarning(s): ${over.map((w) => w.message).join(' | ').slice(0, 200)}`);
});
// ── C-6b r2 (Codex C-6b r1 #1–#4) ──
test('C-6b r2 crossing: the shell\'s desk-only DOM follows the breakpoint BOTH ways — phone→desk gains the H1 row + grids, desk→phone drops them; the page, the paging and the query survive', async () => {
  const media = fakeMedia(true), S = await deskSix(media);
  try {
    const page = () => S.qa('.hsec[aria-label="Destacados"] .rcard').map((c) => c.dataset.rid);
    assert.ok(S.q('.h1row') && S.q('.rgrid4'), 'premise: the desk Inicio');
    S.click(S.q('.hsec[aria-label="Destacados"] [data-act="feat-next"]')); await flush(); const p2 = page(); assert.equal(p2.length, 2, 'premise: page 2');
    media.set(false); await flush(DESK_SETTLE); await flush();
    assert.ok(!S.q('.app').classList.contains('desk'), 'premise: the phone now');
    assert.equal(S.q('.h1row'), null, '🔴 XB-1: desk→phone drops the H1 row');
    assert.equal(S.q('.rgrid'), null, '🔴 XB-1: desk→phone drops the desk grids');
    assert.equal(S.q('[data-act="seeall"]'), null, '🔴 XB-1: … and «Ver todo»');
    assert.equal(S.q('footer.dfoot'), null, 'and the desk footer');
    assert.ok(S.q('.home-head .addr-btn') && S.q('.hrow'), '🔴 XB-1: the phone\'s own head and rows');
    media.set(true); await flush(DESK_SETTLE); await flush();
    assert.ok(S.q('.h1row') && S.q('.rgrid4'), '🔴 XB-2: phone→desk gains the H1 row and the grids');
    assert.deepEqual(page(), p2, '🔴 XB-2: the paging survives the round trip');
    S.click('.desknav .dn-search'); await flush(); const i = S.q('#gq'); i.value = 'pizza'; i.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    media.set(false); await flush(DESK_SETTLE); await flush();
    assert.equal(S.q('#gq') && S.q('#gq').value, 'pizza', '🔴 XB-3: Buscar keeps its query across the crossing');
    media.set(true); await flush(DESK_SETTLE); await flush();
    assert.ok(/pizza/.test(S.q('.desknav .dn-search').textContent), '🔴 XB-3: … and the bar shows it again on the desk');
  } finally { S.w.close(); }
});
test('C-6b r2 arrows: a disabled ‹ › LOOKS disabled on the desk (D-3 r3: opacity .35, default cursor) — the style, not only the property', async () => {
  const S = await deskSix();
  try {
    const prev = S.q('.hsec[aria-label="Destacados"] [data-act="feat-prev"]'), next = S.q('.hsec[aria-label="Destacados"] [data-act="feat-next"]');
    assert.ok(prev && prev.disabled && next && !next.disabled, 'premise: ‹ off, › on at page 1');
    const cs = S.w.getComputedStyle(prev), on = S.w.getComputedStyle(next);
    assert.equal(cs.opacity, '0.35', '🔴 AR-1: the disabled arrow is dimmed'); assert.equal(cs.cursor, 'default', '🔴 AR-1: … with the default cursor');
    assert.notEqual(on.opacity, '0.35', 'the enabled arrow is not');
  } finally { S.w.close(); }
});
test('C-6b r2 promo: while auth is UNRESOLVED (sign-up on) the guest card\'s footprint is reserved — same markup, invisible, aria-hidden; a guest sees it; a member has none (no H1-row shift when a guest resolves)', () => {
  const html = (auth) => { const d = dom(CappHome.homeHtml(VM({ desk: true, signupOn: true, auth }))); return d.querySelector('.h1row .promo'); };
  const u = html('unresolved'), g = html('guest'), m = html('member');
  assert.ok(u, '🔴 PR-1: the slot is there while unresolved');
  assert.equal(u.style.visibility, 'hidden', '🔴 PR-1: invisible'); assert.equal(u.getAttribute('aria-hidden'), 'true', 'and out of the a11y tree');
  assert.ok(g && g.style.visibility === '' && !g.hasAttribute('aria-hidden'), '🔴 PR-1: the guest sees it');
  assert.equal(u.innerHTML, g.innerHTML, '🔴 PR-1: the SAME content ⇒ the same footprint (resolving to guest never moves the row)');
  assert.ok(!/envío gratis/i.test(g.textContent), '🔴 COPY-ENVIO (owner 11-18, rule 10): no «envío gratis» promise on the guest card — the customer may not get it');
  assert.equal(g.querySelector('.t span'), null, 'V-5 (owner 11-27): the card is its title alone (no rewards sub-line)');
  assert.equal(m, null, 'a member: no card');
  assert.equal(dom(CappHome.homeHtml(VM({ desk: true, signupOn: false, auth: 'unresolved' }))).querySelector('.h1row .promo'), null, 'no sign-up ⇒ no slot at all');
});
test('C-6b r2 head: the desk renders NO empty header above the H1 (the bar has the address) — only the location-denied message keeps it; the phone keeps its head', () => {
  const q = (over, sel) => dom(CappHome.homeHtml(VM(over))).querySelector(sel);
  assert.equal(q({ desk: true }, '.home-head'), null, '🔴 HH-1: no empty desk header (the H1 sits where D-3 r3 draws it)');
  assert.ok(q({ desk: true, locDenied: true }, '.home-head .locrow'), '🔴 HH-1: the location-denied message stays on the desk');
  assert.ok(q({}, '.home-head .addr-btn'), 'the phone keeps its head');
});
// ── C-6c (D-3 r3 frames 2a/2b/3, approved; advisor calls 1–8, 11-02): the desktop store page + the two-pane item dialog ──
async function deskStoreAt(opts = {}, rid = 'x_pizza') {
  const media = opts.media || fakeMedia(true); const S = bootShell({ ...opts, media });
  const sel = `.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="${rid}"]`;
  await until(() => S.q(sel)); S.click(sel); await flush();
  assert.ok(S.q('.sinfo'), `premise: the ${rid} desk store page`);
  return { S, media, ui: S.ui.store().ui };
}
const deskCfg = (S) => S.ui.store().ui.config || null;
test('C-6c page: the shell\'s top bar (no tab current) above storewrap = the menu scroller + the cart aside; hero + the logo over its edge; identity (name, facts) + tools (Delivery/Pickup, the fee and ETA cells, «Buscar en»); the rail beside two-column cards — no phone header, no «Más información»', async () => {
  const { S } = await deskStoreAt();
  try {
    const scr = S.q('.screen'), nav = scr.querySelector(':scope > .desknav');
    assert.ok(nav && nav.nextElementSibling && nav.nextElementSibling.classList.contains('storewrap'), '🔴 SP-1: the top bar sits above the store page');
    assert.deepEqual([...nav.querySelectorAll('[aria-current="true"]')], [], '🔴 SP-1: no tab is current on a store');
    const wrap = S.q('.storewrap'); assert.deepEqual([...wrap.children].map((c) => c.id || c.tagName.toLowerCase()), ['scroller', 'aside'], 'the menu scroller + the cart aside');
    assert.ok(S.q('#scroller').classList.contains('store-main'));
    assert.ok(S.q('.shero > .hero#hero img') && S.q('.shero > .avatar'), '🔴 SP-1: the hero + the logo plate over it (outside the clipped hero)');
    const name = S.q('.sinfo .brandname').textContent; assert.ok(name.length > 0, 'premise: the store name');
    assert.ok(/^(Abierto|Cerrado)/.test(txt(S.q('.sinfo .facts'))), '🔴 SP-1: the facts lead with the open state');
    assert.equal(S.qa('.sinfo .tools .seg [data-act="mode"]').length, 2, 'Delivery / Pickup');
    assert.equal(S.q('.sinfo .ssearch[data-act="ssearch"]').textContent, `Buscar en ${name}`, '🔴 SP-1: «Buscar en {name}» = the in-store search');
    assert.ok(!/Más información/.test(S.q('.sinfo').textContent), '🔴 SP-1: no «Más información» (no store-info surface ⇒ no dead control)');
    for (const sel of ['#top', '#stick', '.store-nav', '.tabsbar']) assert.equal(S.q(sel), null, `🔴 SP-1: the phone header (${sel}) is not on the desk page`);
    const secs = S.qa('.scontent > .sec'), rail = S.qa('.catnav [data-act="jump"]');
    assert.ok(secs.length >= 2, 'premise: two sections');
    assert.equal(S.q('.catnav h3').textContent, 'Menú');
    assert.deepEqual(rail.map((b) => b.dataset.jump), secs.map((s) => s.dataset.sec), '🔴 SP-2: the rail = the real categories, in order (no «Destacados» entry)');
    assert.deepEqual(rail.map((b) => b.textContent), secs.map((s) => s.querySelector('.sechead h2').textContent));
    assert.ok(/^Hoy \S.* – \S/.test(S.q('.catnav .hours').textContent), `🔴 SP-2: today's hours in the rail (${S.q('.catnav .hours').textContent})`);
    for (const s of secs) assert.ok(s.querySelector(':scope > .icards'), '🔴 SP-3: two-column item cards in every section');
  } finally { S.w.close(); }
});
test('C-6c cards: name · 2-line description · price, the + on the photo (an item without one: no photo pane, the + inline); the SAME overlay and cart path as the phone', async () => {
  const { S, ui } = await deskStoreAt();
  try {
    const plain = ui.menu.dishes.filter((d) => !d.launcher && !d.variantOf);
    const withImg = plain.find((d) => d.img), noImg = plain.find((d) => !d.img);
    assert.ok(withImg && noImg, 'premise: the fixture has dishes with and without a photo');
    const c1 = S.q(`#dish-${withImg.key}`), c2 = S.q(`#dish-${noImg.key}`);
    assert.ok(c1.classList.contains('icard') && c2.classList.contains('icard'));
    assert.deepEqual([...c1.querySelector('.txt').children].map((x) => x.className).filter((k) => k !== 'pills'), withImg.desc || withImg.d ? ['nm', 'ds', 'pr'] : ['nm', 'pr'], '🔴 SP-3: name · description · price');
    assert.ok(c1.querySelector('.nm').textContent.length > 0 && /^L /.test(c1.querySelector('.pr').textContent), `the name and the price (${c1.querySelector('.pr').textContent})`);
    assert.ok(c1.querySelector('.thumb:not(.noimg) img') && c1.querySelector('.thumb .qty-add-btn'), '🔴 SP-3: the + on the photo');
    assert.ok(c2.querySelector('.thumb.noimg .qty-add-btn') && !c2.querySelector('img'), '🔴 SP-3: no photo ⇒ no photo pane (no empty well), the + kept');
    S.click(c1.querySelector('.qty-add-btn')); await flush();
    assert.equal(S.q(`#dish-${withImg.key} .qty-ctrl-num`).textContent, '1', '🔴 SP-3: the card\'s + adds through the store\'s own path (the stepper shows 1)');
    assert.ok(/ · 1 /.test(S.q('.deskcart .sheethead small').textContent + ' '), 'the aside follows');
  } finally { S.w.close(); }
});
test('C-6c rail: a category jumps the menu scroller to its section; the section in view marks its category (aria-current)', async () => {
  const { S } = await deskStoreAt();
  try {
    const sc = S.q('#scroller'), secs = S.qa('.scontent > .sec'), rail = () => S.qa('.catnav [data-act="jump"]');
    const calls = []; sc.scrollTo = (o) => calls.push(o);
    S.click(rail()[1]); await flush();
    assert.equal(calls.length, 1, '🔴 SP-4: the jump scrolls the menu'); assert.equal(calls[0].behavior, 'smooth');
    // jsdom has no layout (every rect 0 ⇒ the spy's first pass marks the LAST section) — so the cell scrolls to each end in turn
    sc.getBoundingClientRect = () => ({ top: 0 });
    const scrollTo = async (i) => { secs.forEach((s, k) => { s.getBoundingClientRect = () => ({ top: k < i ? -400 : k === i ? 10 : 900 }); }); sc.dispatchEvent(new S.w.Event('scroll')); await flush(); };
    for (const i of [0, secs.length - 1, 0]) { await scrollTo(i);
      assert.deepEqual(rail().map((b) => b.getAttribute('aria-current')), secs.map((s, k) => String(k === i)), `🔴 SP-4: the section in view is current (${i})`); }
  } finally { S.w.close(); }
});
test('C-6c tools: delivery ⇒ the fee cell («Envío desde L 45 · según tu dirección», its ⓘ = the fee sheet) + the ETA cell («a–b min · llega aprox.»); Pickup ⇒ the pickup ETA + «Recogé en»; the mode switch is the store\'s own', async () => {
  const { S } = await deskStoreAt();
  try {
    const cells = () => S.qa('.sinfo .cells > div').map((d) => txt(d));
    assert.deepEqual(cells(), ['Envío desde L 45 según tu dirección', '30–45 min llega aprox.'], '🔴 SP-5: the two delivery cells');
    S.click('.sinfo .cells .infobtn[data-act="feeinfo"]'); await flush();
    assert.ok(S.q('#layer .sheet, #layer [role="dialog"]'), '🔴 SP-5: the fee ⓘ opens the fee sheet');
    S.click('#layer [data-act="lclose"]'); await flush();
    S.click('.sinfo .seg [data-val="pickup"]'); await flush();
    assert.equal(S.q('.sinfo .seg [data-val="pickup"]').getAttribute('aria-pressed'), 'true');
    const p = cells(); assert.ok(p.length >= 1 && !p.some((c) => /Envío/.test(c)), `🔴 SP-5: pickup has no fee cell (${p.join(' | ')})`);
    assert.ok(p.some((c) => /Listo en|Recogé en/.test(c)), 'the pickup facts');
  } finally { S.w.close(); }
});
test('C-6c bar on a store: Inicio / Pedidos / Cuenta / the search field leave the store for the shell\'s screen; the address pill ⇒ Inicio with the location sheet', async () => {
  for (const [sel, want] of [['.desknav .nb[data-tab="home"]', () => '.h1row'], ['.desknav .dn-search', () => '#gq'], ['.desknav .nb[data-tab="orders"]', () => '.pagehead']]) {
    const { S } = await deskStoreAt();
    try { S.click(sel); await flush(); await flush();
      assert.equal(S.ui.store(), null, `🔴 SP-6: ${sel} leaves the store`); assert.ok(S.q(want()), `🔴 SP-6: ${sel} ⇒ ${want()}`); } finally { S.w.close(); }
  }
  const { S } = await deskStoreAt();
  try { S.click('.desknav .dn-addr'); await flush(); await flush();
    assert.equal(S.ui.store(), null); assert.ok(S.q('.h1row'), 'Inicio'); assert.ok(S.q('#layer .sheet, #layer [role="dialog"]'), '🔴 SP-6: the address pill opens the location sheet over Inicio'); } finally { S.w.close(); }
  const { S: P } = await deskStoreAt();
  try { P.click('.sinfo .seg [data-val="pickup"]'); await flush(); assert.ok(P.ui.store(), 'premise: the store\'s own controls still belong to the store (the shell ignores them)'); } finally { P.w.close(); }
});
test('C-6c aside: «Tu pedido» · «{store}» (+ « · N …» with lines); the drawn empty state; the guest\'s card-only note only under runtime.guestCardOnly — a guest yes, flag off no (advisor call 7)', async () => {
  const { S } = await deskStoreAt();
  try {
    const name = S.q('.sinfo .brandname').textContent, small = () => S.q('.deskcart .sheethead small').textContent;
    assert.equal(small(), name, '🔴 SP-7: the empty aside names the store');
    assert.equal(txt(S.q('.deskcart .empty')), 'Tu pedido está vacío Agregá platos del menú y aparecen aquí.', '🔴 SP-7: the drawn empty state');
    assert.equal(S.q('.deskcart .empty button'), null, 'no CTA on the empty aside');
    S.click('.qty-add-btn'); await flush();
    assert.ok(small().startsWith(name + ' · 1'), `🔴 SP-7: «{store} · N …» (${small()})`);
    assert.equal(S.q('.deskcart .cnote'), null, '🔴 SP-7: guest rules OFF ⇒ no card-only note');
  } finally { S.w.close(); }
  const { S: G } = await deskStoreAt({ auth: 'guest', runtime: { ...RUNTIME, guestCardOnly: true } });
  try {
    G.click('.qty-add-btn'); await flush();
    assert.equal(txt(G.q('.deskcart .cnote')), 'Pagás con tarjeta. Creá una cuenta para pagar en efectivo.', '🔴 SP-7: the guest\'s card-only note under the guest rules');
    assert.ok(G.q('.deskcart .cnote').nextElementSibling.classList.contains('ctot'), 'before the totals');
  } finally { G.w.close(); }
  const { S: U } = await deskStoreAt({ auth: 'unresolved', runtime: { ...RUNTIME, guestCardOnly: true } });
  try { U.click('.qty-add-btn'); await flush(); assert.equal(U.q('.deskcart .cnote'), null, 'an unresolved session: no claim'); } finally { U.w.close(); }
});
cfTest('C-6c header auth: the desk page\'s promo pill resolves IN PLACE (reserved while unresolved, shown for a guest) — the page is not re-rendered', ['promo_free_counterfactual'], async () => {
  const la = liveAuth('unresolved');
  const { S } = await deskStoreAt({ mountExtra: { auth: la.a } });
  try {
    const pill = S.q('.sinfo .pill.deal'); assert.ok(pill, 'premise: the reserved pill (promo store)');
    assert.equal(pill.getAttribute('aria-hidden'), 'true', 'reserved while unresolved');
    const info = S.q('.sinfo'), sc = S.q('#scroller');
    la.set('guest'); await flush();
    assert.equal(S.q('.sinfo'), info, '🔴 SP-8: in place'); assert.equal(S.q('#scroller'), sc);
    assert.equal(S.q('.sinfo .pill.deal').getAttribute('aria-hidden'), null, '🔴 SP-8: the guest pill shown');
    assert.ok(/Envío desde L 45/.test(txt(S.q('.sinfo .cells'))), 'the fee cell unchanged for a guest');
  } finally { S.w.close(); }
});
test('C-6c dialog (frame 3): the desk dish dialog = two panes (photo | options) + the pinned bar; the HEADING takes focus (aria-labelledby), ✕ before it; close ⇒ back to the opener; no photo ⇒ one column; adding is the store\'s own path', async () => {
  const { S, ui } = await deskStoreAt();
  try {
    const plain = ui.menu.dishes.filter((d) => !d.launcher && !d.variantOf), a = plain.find((d) => d.img), b = plain.find((d) => !d.img);
    const opener = S.q(`#dish-${a.key} .txt`); opener.focus(); S.click(opener); await flush();
    const m = S.q('#detail-modal');
    assert.ok(m.classList.contains('open') && m.classList.contains('wide'), '🔴 SD-1: the wide dialog');
    assert.equal(m.getAttribute('aria-labelledby'), 'detail-name');
    const h = S.q('#detail-name'); assert.equal(h.tagName, 'H2'); assert.equal(h.getAttribute('tabindex'), '-1');
    assert.equal(S.w.document.activeElement, h, '🔴 SD-1: focus on the item name (the approved a11y spec)');
    assert.equal(S.q('#detail-header-title').textContent, S.q('.sinfo .brandname').textContent, 'the header names the store (frame 3)');
    const db = S.q('#detail-dbody'); assert.deepEqual([...db.children].map((c) => c.id), ['detail-dphoto', 'detail-scroll'], '🔴 SD-1: photo | options');
    assert.ok(S.q('#detail-dphoto img') && S.q('#detail-dphoto .lgtag'), 'the photo pane + the store tag'); assert.equal(S.q('#detail-dphoto img').getAttribute('alt'), '', 'decorative');
    assert.equal(S.q('#detail-scroll .detail-photo'), null, '🔴 SD-1: the options pane has no second photo');
    assert.ok(!db.classList.contains('nophoto'));
    const order = [...S.q('#detail-scroll .detail-body').children].map((c) => c.className); assert.equal(order[0], 'detail-name', 'name first');
    // advisor 11-02: ✕ is the NEXT Tab stop after the heading (frame 3), still drawn in the header's slot
    const tabs = [...m.querySelectorAll('#detail-name, button:not([disabled]), [tabindex="0"], input, a[href]')];
    assert.equal(tabs[tabs.indexOf(h) + 1], S.q('#detail-close'), '🔴 SD-4: Tab from the heading reaches ✕ first');
    assert.equal(S.q('.detail-header button'), null, '🔴 SD-4: no ✕ left in the header DOM (it would come before the heading)');
    assert.ok(S.q('.detail-header > .detail-close-slot[aria-hidden="true"]'), 'the header keeps its slot (its layout unchanged)');
    const cs = S.w.getComputedStyle(S.q('#detail-close')); assert.equal(cs.position, 'absolute', '🔴 SD-4: ✕ is drawn in the header slot by CSS'); assert.equal(cs.left, '16px');
    S.click('#detail-close'); await flush();
    assert.ok(!S.q('#detail-modal').classList.contains('open'), 'closed');
    assert.equal(S.w.document.activeElement, S.q(`#dish-${a.key} .txt`), '🔴 SD-1: focus returns to the opener');
    S.click(`#dish-${a.key} .txt`); await flush(); S.click('#detail-cta'); await flush();
    assert.ok(/ · 1 /.test(S.q('.deskcart .sheethead small').textContent + ' '), '🔴 SD-2: «Agregar» adds through the store\'s path');
    if (S.q('#detail-modal').classList.contains('open')) { S.click('#detail-close'); await flush(); }
    S.click(`#dish-${b.key} .txt`); await flush();
    assert.ok(S.q('#detail-dbody').classList.contains('nophoto'), '🔴 SD-3: no photo ⇒ one column'); assert.equal(S.q('#detail-dphoto').innerHTML, '', 'no empty well');
  } finally { S.w.close(); }
});
test('C-6c crossing: desk→phone the store re-renders as the phone page (its own header back, the desk page gone), the cart kept; phone→desk back to the desk page', async () => {
  const { S, media } = await deskStoreAt();
  try {
    S.click('.qty-add-btn'); await flush();
    media.set(false); await flush(DESK_SETTLE); await flush();
    assert.equal(S.q('.sinfo'), null, '🔴 SX-1: no desk page on the phone'); assert.ok(S.q('#top') && S.q('#stick'), '🔴 SX-1: the phone header');
    assert.equal(S.q('.screen > .desknav'), null, 'no top bar on the phone store');
    assert.ok(/1/.test(S.q('#cart-bar').textContent), 'the cart kept');
    media.set(true); await flush(DESK_SETTLE); await flush();
    assert.ok(S.q('.sinfo') && S.q('.screen > .desknav'), '🔴 SX-2: back to the desk page');
  } finally { S.w.close(); }
});
test('C-6c featured + badges: house-tagged dishes ⇒ «La casa recomienda» in the drawn 5-card row (no «Lo más pedido», no rail entry); a dish\'s badge sits in the pill slot after the price, its text and colour unchanged', async () => {
  const orig = PROV.x_pizza.envelope, env = JSON.parse(JSON.stringify(orig)), ds = env.menu.dishes.filter((d) => d.img).slice(0, 2);
  assert.equal(ds.length, 2, 'premise: two photographed dishes in the fixture'); for (const d of ds) d.tags = ['chefs_pick'];
  PROV.x_pizza.envelope = env;
  try {
    const { S } = await deskStoreAt();
    try {
      const f = S.q('.scontent > .hfeat'); assert.ok(f, '🔴 SP-9: the house row');
      assert.equal(f.getAttribute('aria-label'), 'La casa recomienda'); assert.equal(f.querySelector('.sechead h2').textContent, 'La casa recomienda');
      assert.equal(f.querySelector('.sechead span'), null, '🔴 SP-9: no «Lo más pedido» sub (a false claim)');
      assert.equal(f.querySelectorAll('.featured > .card').length, 2, 'its own data');
      assert.ok(f.querySelector('.featured .card .ph .qty-add-btn'), 'the + on its photo');
      assert.ok(!S.qa('.catnav [data-act="jump"]').some((b) => /recomienda|Destacados/.test(b.textContent)), '🔴 SP-9: no rail entry for it');
      const card = S.q(`.icards #dish-${ds[0].id}`) || S.qa('.icards .icard').find((c) => c.querySelector('.pills'));
      assert.ok(card, 'premise: the tagged dish\'s card'); const pills = card.querySelector('.txt > .pills');
      assert.ok(pills && pills.previousElementSibling.classList.contains('pr'), '🔴 SP-9: the badge in the pill slot, after the price');
      const mk = pills.querySelector('.mark'); assert.ok(mk && mk.textContent.length > 0 && /^var\(--/.test(mk.style.color), `the badge's own text and colour token (${mk && mk.getAttribute('style')})`);
    } finally { S.w.close(); }
  } finally { PROV.x_pizza.envelope = orig; }
});
test('C-6c dialog ✕ (advisor 11-02): the PHONE dish sheet keeps its ✕ in the header, before the title (its DOM unchanged)', async () => {
  const { S, plain } = await deskStore(false, 0);
  try {
    S.click(`#dish-${plain[0].key} .txtbtn, #dish-${plain[0].key} [data-act="open"]`); await flush();
    assert.ok(S.q('#detail-modal').classList.contains('open') && !S.q('#detail-modal').classList.contains('wide'), 'premise: the phone sheet');
    assert.equal(S.q('.detail-header > #detail-close'), S.q('.detail-header').firstElementChild, '🔴 SD-5: the phone ✕ stays the header\'s first child');
    assert.equal(S.q('.detail-close-slot'), null);
  } finally { S.w.close(); }
});
// ── C-6c r2 (Codex C-6c r1 #1–#5) ──
const tagHouse = () => { const orig = PROV.x_pizza.envelope, env = JSON.parse(JSON.stringify(orig)), ds = env.menu.dishes.filter((d) => d.img).slice(0, 2);
  for (const d of ds) d.tags = ['chefs_pick']; PROV.x_pizza.envelope = env; return { ds, restore: () => { PROV.x_pizza.envelope = orig; } }; };
test('C-6c r2 narrow desk: 1024–1279 px stacks the identity row, narrows the rail and puts the cards in ONE column (the CSS rule; the renders are the Chrome batch\'s)', () => {
  const CSS = readFileSync(join(HERE, 'capp.css'), 'utf8');
  const m = CSS.match(/@media \(max-width:1279\.98px\)\{([\s\S]*?)\n\}/); assert.ok(m, '🔴 NB-1: the 1024–1279 rule');
  const body = m[1];
  assert.ok(/\.app\.desk \.icards\{grid-template-columns:minmax\(0,1fr\)\}/.test(body), '🔴 NB-1: one card column');
  assert.ok(/\.app\.desk \.sinfo\{grid-template-columns:minmax\(0,1fr\)\}/.test(body), '🔴 NB-1: the identity row stacks');
  assert.ok(/\.app\.desk \.sgrid\{grid-template-columns:180px minmax\(0,1fr\)/.test(body), '🔴 NB-1: the narrower rail');
  assert.ok(!/(^|\})\s*\.(?!app\.desk)/.test(body.trim()), 'desk-scoped only (the phone shell never matches)');
});
test('C-6c r2 crossing with the dish dialog open: focus stays IN the dialog (the phone sheet\'s ✕), never BODY; back on the desk the heading', async () => {
  const { S, media, ui } = await deskStoreAt();
  try {
    const a = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && d.img);
    S.click(`#dish-${a.key} .txt`); await flush();
    assert.equal(S.w.document.activeElement, S.q('#detail-name'), 'premise: the heading has focus');
    media.set(false); await flush(DESK_SETTLE); await flush();
    const ae = S.w.document.activeElement;
    assert.ok(S.q('#detail-modal').classList.contains('open') && !S.q('#detail-modal').classList.contains('wide'), 'premise: the phone sheet, still open');
    assert.ok(ae && ae !== S.w.document.body && S.q('#detail-modal').contains(ae), `🔴 XF-1: focus inside the sheet (${ae && (ae.id || ae.tagName)})`);
    assert.equal(ae, S.q('#detail-close'), 'the phone sheet\'s ✕');
  } finally { S.w.close(); }
});
test('C-6c r2 sold featured dish: «La casa recomienda» shows «Agotado» in the price slot, dimmed, no «+» — like the category cards; its add is refused', async () => {
  const T = tagHouse();
  try {
    const sold = T.ds[0].id;
    const { S, ui } = await deskStoreAt({ mountExtra: { readAvailability: async (rid, menu) => menu.dishes.filter((d) => String(d.id) === String(sold)).map((d) => d.key) } });
    try {
      await until(() => S.q('.icards .icard.sold-out'));   // the availability landed (the CATEGORY card shows it — independent of the row under test)
      const card = S.q('.hfeat .card.sold-out'); assert.ok(card, '🔴 SF-1: the sold featured card is marked');
      assert.equal(card.querySelector('.pr').textContent, 'Agotado', '🔴 SF-1: «Agotado» in the price slot');
      const add = card.querySelector('.qty-add-btn'); assert.ok(add, 'premise: the overlay is the shared one');
      assert.equal(S.w.getComputedStyle(add).display, 'none', '🔴 SF-1: no «+» on a sold dish');
      assert.equal(S.w.getComputedStyle(card).opacity, '0.55', '🔴 SF-1: dimmed like the category cards');
      const live = S.qa('.hfeat .card:not(.sold-out)'); assert.ok(live.length === 1 && /^L /.test(live[0].querySelector('.pr').textContent), 'the other featured dish keeps its price');
      S.click(add); await flush(); assert.equal(ui.snapshot && cartCount(S), 0, '🔴 SF-1: the store\'s add guard refuses it');
    } finally { S.w.close(); }
  } finally { T.restore(); }
});
function cartCount(S) { const t = S.q('.deskcart .sheethead small').textContent; const m = t.match(/ · (\d+)/); return m ? Number(m[1]) : 0; }
test('C-6c r2 auth → the aside: the guest\'s card-only note appears when auth RESOLVES to guest (no store re-render), under the guest rules', async () => {
  const la = liveAuth('unresolved');
  const { S } = await deskStoreAt({ runtime: { ...RUNTIME, guestCardOnly: true }, mountExtra: { auth: la.a } });
  try {
    S.click('.qty-add-btn'); await flush();
    assert.equal(S.q('.deskcart .cnote'), null, 'premise: unresolved ⇒ no claim');
    const info = S.q('.sinfo'), sc = S.q('#scroller');
    la.set('guest'); await flush();
    assert.equal(txt(S.q('.deskcart .cnote')), 'Pagás con tarjeta. Creá una cuenta para pagar en efectivo.', '🔴 AN-1: the note follows the auth');
    assert.equal(S.q('.sinfo'), info, 'no store re-render'); assert.equal(S.q('#scroller'), sc);
  } finally { S.w.close(); }
});
test('C-6c r2 featured row: never clipped — the five cards share the width (≤ 150 px, ≥ 110 px) and the row scrolls where they cannot', async () => {
  const T = tagHouse();
  try {
    const { S } = await deskStoreAt();
    try {
      const row = S.q('.hfeat .featured'), cs = S.w.getComputedStyle(row);
      assert.equal(cs.overflowX, 'auto', '🔴 FR-1: the row scrolls (no overflow:hidden clipping)');
      const c = S.w.getComputedStyle(row.querySelector('.card'));
      assert.equal(c.minWidth, '110px'); assert.equal(c.maxWidth, '150px'); assert.ok(/^1 1 /.test(c.flex) || c.flexGrow === '1', `🔴 FR-1: the cards flex to the width (${c.flex})`);
    } finally { S.w.close(); }
  } finally { T.restore(); }
});
// ── C-6d (D-3 r3 frames 4a/4b/5, approved; advisor calls 1–8, 11-02): the desktop checkout + the live order panel ──
async function deskCheckout(opts = {}) {
  const { S, ui, media } = await deskStoreAt(opts);
  const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
  S.click(`#dish-${plain.key} .qty-add-btn`); await flush();
  S.click('.deskcart [data-act="checkout"]'); await flush(); await flush();
  assert.equal(ui.state.screen, 'checkout', 'premise: the desk checkout');
  return { S, ui, media };
}
test('C-6d checkout: its own bar («Volver a la tienda» · the Sherpa lock · «Pago seguro»), NO top bar, the H1 in column A over the approved sections; column B = store card → the CTA → «Tu pedido» → fine print; no paybar', async () => {
  const { S } = await deskCheckout();
  try {
    const flow = S.q('.flow');
    assert.ok(flow.firstElementChild.classList.contains('ckbar'), '🔴 CK-1: the checkout bar first');
    assert.equal(S.q('.ckbar .backtxt').textContent, 'Volver a la tienda'); assert.equal(S.q('.ckbar .backtxt').dataset.act, 'addmore', 'the existing back-to-the-menu act');
    const lock = S.q('.ckbar .lock'); assert.equal(lock && lock.textContent, 'Sherpa', '🔴 CK-1: the centred Sherpa lock (the host\'s)');
    assert.equal(S.q('.ckbar .sec-lock').textContent, 'Pago seguro');
    assert.equal(S.q('.desknav'), null, '🔴 CK-1: no top bar on the checkout (nothing competes with finishing)');
    assert.equal(S.q('.flowbar'), null, 'the v6 flowbar is replaced'); assert.equal(S.q('.paybar'), null, '🔴 CK-1: the CTA left the paybar');
    const a = S.q('.col-a'); assert.ok(a.firstElementChild.matches('h1.flowtitle') && a.firstElementChild.textContent === 'Entrega & Pago', '🔴 CK-1: the H1 heads column A');
    assert.deepEqual([...a.querySelectorAll(':scope > section')].map((x) => x.getAttribute('aria-label')), ['Entrega', 'Tus datos', 'Pago']);
    const b = [...S.q('.col-b').children].map((x) => x.id || x.className.split(' ')[0]);
    assert.deepEqual(b.filter((k) => k !== 'guestline'), ['storecard', 'cta', 'fsec', 'finenote'], `🔴 CK-2: column B in the leaders' order (${b.join(', ')})`);
    assert.equal(S.qa('#cta').length, 1, 'ONE CTA');
  } finally { S.w.close(); }
});
test('C-6d checkout CTA: the SAME control as the phone — id, act, label and disabled state identical for the same order state', async () => {
  const D = await deskCheckout(), P = await deskStore(false, 0);
  try {
    const plain = P.ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !P.ui.menu.pickupOnlyCats.has(String(d.cat)));
    P.S.click(`#dish-${plain.key} .qty-add-btn`); await flush(); P.S.click('#cart-bar'); P.S.click('[data-act="checkout"]'); await flush(); await flush();
    const d = D.S.q('#cta'), p = P.S.q('#cta');
    assert.ok(d && p, 'premise: both CTAs');
    assert.deepEqual([d.dataset.act, d.textContent, d.disabled], [p.dataset.act, p.textContent, p.disabled], '🔴 CK-3: the desk CTA is the phone\'s');
  } finally { D.S.w.close(); P.S.w.close(); }
});
test('C-6d checkout: «Volver a la tienda» returns to the store with the cart; the summary is open by default and its toggle closes / reopens it', async () => {
  const { S, ui } = await deskCheckout();
  try {
    const box = () => S.q('.col-b .osum.box');
    assert.equal(box().querySelector('.toggle').getAttribute('aria-expanded'), 'true', '🔴 CK-4: open by default (frame 4a)'); assert.ok(box().querySelector('.lines .osline'));
    S.click('.col-b .osum .toggle'); await flush(); assert.equal(box().querySelector('.toggle').getAttribute('aria-expanded'), 'false', '🔴 CK-4: the first click closes it'); assert.equal(box().querySelector('.lines'), null);
    S.click('.col-b .osum .toggle'); await flush(); assert.equal(box().querySelector('.toggle').getAttribute('aria-expanded'), 'true', 'and reopens');
    assert.ok(/1/.test(box().querySelector('.toggle').textContent), '«Tu pedido · N …»');
    S.click('.ckbar .backtxt'); await flush();
    assert.equal(ui.state.screen, 'store', '🔴 CK-5: back to the store'); assert.ok(/ · 1/.test(S.q('.deskcart .sheethead small').textContent), 'the cart kept');
  } finally { S.w.close(); }
});
test('C-6d checkout totals + fine print: delivery ⇒ «Propina · Se elige en el siguiente paso» and «Sherpa lo entrega»; pickup ⇒ neither; the Terms sentence only with the platform\'s https Terms link', async () => {
  const { S } = await deskCheckout();
  try {
    const rows = () => S.qa('.col-b .ostot .sumrow').map((r) => txt(r));
    assert.ok(rows().includes('Propina Se elige en el siguiente paso'), `🔴 CK-6: the tip row on delivery (${rows().join(' | ')})`);
    assert.equal(txt(S.q('.col-b .finenote')), 'El restaurante prepara tu pedido; Sherpa lo entrega.', '🔴 CK-6: no Terms link known ⇒ no Terms sentence');
    S.click('[data-act="type"][data-val="pickup"]'); await flush();
    assert.ok(!rows().some((r) => /^Propina/.test(r)), '🔴 CK-6: pickup has no tip step ⇒ no tip row');
    assert.equal(S.q('.col-b .finenote'), null, '🔴 CK-6: pickup ⇒ no «Sherpa lo entrega» (and no Terms link) ⇒ no fine print');
  } finally { S.w.close(); }
  const L = await deskCheckout({ storage: memStorage({ 'capp:legal': JSON.stringify({ terms: 'https://legal.test/t', privacy: 'https://legal.test/p' }) }) });
  try {
    const a = L.S.q('.col-b .finenote a'); assert.ok(a, '🔴 CK-7: the Terms sentence with the real link');
    assert.equal(a.getAttribute('href'), 'https://legal.test/t'); assert.equal(a.textContent, 'Términos de Sherpa');
    assert.equal(L.S.q('.col-b .finenote').textContent, 'Al continuar aceptás los Términos de Sherpa. El restaurante prepara tu pedido; Sherpa lo entrega.', '🔴 CK-7: both sentences on a delivery');
  } finally { L.S.w.close(); }
  const B = await deskCheckout({ storage: memStorage({ 'capp:legal': JSON.stringify({ terms: 'http://legal.test/t' }) }) });
  try { assert.equal(B.S.q('.col-b .finenote a'), null, '🔴 CK-7: a non-https Terms URL is never linked'); } finally { B.S.w.close(); }
});
test('C-6d checkout: the guest\'s next step is ONLY the true sentence (never «No se cobra…», advisor call 5); the store card is static with a window', async () => {
  const { S } = await deskCheckout({ auth: 'guest', runtime: { ...RUNTIME, guestCardOnly: true } });
  try {
    assert.equal(txt(S.q('.col-b .guestline')), 'Después del código de WhatsApp se abre el pago seguro con tarjeta.', '🔴 CK-8: the guest line');
    assert.ok(!/No se cobra/.test(S.q('.col-b').textContent), '🔴 CK-8: no unverifiable money claim');
    const card = S.q('.col-b .storecard'); assert.equal(card.tagName, 'DIV', '🔴 CK-9: a static card (no control)'); assert.equal(card.querySelector('button, a, svg.chev'), null, '🔴 CK-9: no chevron (it would read as a control)');
    assert.ok(/llega en \d+–\d+ min/.test(card.textContent), `🔴 CK-9: the arrival window (${card.textContent})`);
  } finally { S.w.close(); }
  const { S: N } = await deskCheckout();
  try { assert.equal(N.q('.col-b .guestline'), null, 'guest rules off ⇒ no guest line'); } finally { N.w.close(); }
});
// LF-1 (the offers SBS 11-15, defect A): the checkout's logo chip (capp-ui logoChip — the store card, «Tu pedido», the receipt) is the
// D6 plate too: a logo that fails to load becomes the initials, through the shell's ONE listener — never an empty disc
test('LF-1 (D6 on the checkout): a store-card logo that FAILS to load becomes the initials plate', async () => {
  const { S } = await deskCheckout();
  try {
    const img = S.q('.col-b .storecard .lg img');
    assert.ok(img, 'premise: the directory\'s logo is drawn as an image');
    img.dispatchEvent(new S.w.Event('error'));
    const chip = S.q('.col-b .storecard .lg');
    assert.ok(chip.classList.contains('txt') && chip.textContent === 'XP' && !chip.querySelector('img'), `🔴 LF-1: a failed checkout logo ⇒ the «XP» plate (${chip.outerHTML.slice(0, 160)})`);
  } finally { S.w.close(); }
});
test('C-6d order panel (frame 5): on the desk «Orden #N» moves after the receipt (before the share line); the phone / no desk flag is byte-identical; a past receipt keeps its order', () => {
  const CappOrder = require('./capp-order.js');
  const o = { mode: 'delivery', status: 'out', storeName: 'Tienda', display_number: 12, driver: 'Marvin', addr: 'Col. Centro', windowText: '7:40 – 7:55 p. m.', lines: [{ n: 1, name: 'Plato', total: 100 }], fee: 45, pay: 'cash' };
  const c = { entry: 'app', now: Date.UTC(2026, 10, 2, 18), helpOk: false, shareOk: true };
  const order = (html) => { const d = dom(html); return [...d.querySelector('.mk-sheet').children].map((x) => x.className.split(' ')[0]); };
  const desk = order(CappOrder.orderHtml(o, { ...c, desk: true })), phone = order(CappOrder.orderHtml(o, c));
  assert.ok(phone.indexOf('mk-num') < phone.indexOf('segbar'), 'premise: the phone draws the number above the bar');
  assert.ok(desk.indexOf('mk-num') > desk.lastIndexOf('receipt') && desk.indexOf('mk-num') < desk.indexOf('shareline'), `🔴 OD-1: desk = … receipt → number → share (${desk.join(', ')})`);
  assert.equal(CappOrder.orderHtml(o, { ...c, desk: false }), CappOrder.orderHtml(o, c), '🔴 OD-1: no desk flag ⇒ byte-identical');
  assert.equal(CappOrder.orderHtml(o, { ...c, past: true, desk: true }), CappOrder.orderHtml(o, { ...c, past: true }), '🔴 OD-1: a past receipt keeps its order (its tail streams in place)');
  const CSS = readFileSync(join(HERE, 'capp.css'), 'utf8');
  assert.ok(/\.app\.desk \.mk-sheet \.mk-title,\.app\.desk \.mk-sheet \.mk-window\{text-align:left\}/.test(CSS), '🔴 OD-2: left-aligned on the desk');
});
test('C-6d order panel through the SHELL: a placed order\'s screen on the desk carries the desk order (the shell passes the view); the phone keeps its own', async () => {
  const media = fakeMedia(false);
  const S = bootShell({ media, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: true, json: async () => 47 }), apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush(); await placeShellCash(S); await until(() => S.q('.mk-num'), 6000);
    const kids = () => [...S.q('.mk-sheet').children].map((x) => x.className.split(' ')[0]);
    assert.ok(kids().indexOf('mk-num') < kids().indexOf('segbar'), 'premise: the phone order');
    media.set(true); await flush(DESK_SETTLE); await flush();
    assert.ok(S.q('.app').classList.contains('desk') && S.q('.screen > .desknav'), 'premise: the desk, with its top bar');
    const k = kids(); assert.ok(k.indexOf('mk-num') > k.indexOf('segbar'), `🔴 OD-3: the shell draws the desk order (${k.join(', ')})`);
  } finally { S.w.close(); }
});
// ── advisor 11-02: the PHONE «La casa recomienda» row presents a sold dish like a sold category row (an intended phone DOM delta) ──
test('phone house row: a sold house dish shows «Agotado» in the price slot with P\'s inert «+» (.sold-out), like the category rows; the add is refused; an available one is unchanged', async () => {
  const T = tagHouse();
  try {
    const sold = T.ds[0].id;
    const S = await promoStore({ mountExtra: { readAvailability: async (rid, menu) => menu.dishes.filter((d) => String(d.id) === String(sold)).map((d) => d.key) } });
    try {
      await until(() => S.q('.content .row.sold-out'));   // the availability landed (the category row shows it)
      const cards = S.qa('.toprow .card'); assert.equal(cards.length, 2, 'premise: the two tagged house dishes');
      const so = S.q('.toprow .card.sold-out'); assert.ok(so, '🔴 PH-1: the sold house card is marked');
      assert.equal(so.querySelector('.prrow .mute').textContent, 'Agotado', '🔴 PH-1: «Agotado» in the price slot');
      const add = so.querySelector('.qty-add-btn'), cs = S.w.getComputedStyle(add);
      assert.equal(cs.pointerEvents, 'none', '🔴 PH-1: the + is inert (P\'s .sold-out)'); assert.equal(cs.opacity, '0.4');
      const live = S.q('.toprow .card:not(.sold-out)'); assert.ok(live && /^L /.test(live.querySelector('.prrow .mute').textContent), 'the available house dish keeps its price');
      S.click(add); await flush(); assert.ok(/Tu pedido/.test(S.q('#cart-bar').textContent), '🔴 PH-1: the add is refused (the cart stays empty)');
      assert.equal(S.q('.app').classList.contains('desk'), false, 'the phone shell');
    } finally { S.w.close(); }
  } finally { T.restore(); }
});
// ── C-2 · the post-delivery rating sheet (PLAN §C-2; MOCKUP D-3 r3 §9.2; advisor rulings 11-02) ──
// THE RATING SERVER: 3a's real semantics @ 1958b8ed, line for line where the client can observe them — myRatingCore (the generic 403 for
// a non-customer token / not the order's customer / an unknown order; strict ?order_id; the payload only for a LIVE node owned by the
// caller; the window from fulfilled_at) and rateOrderCore + rating-v2 (parseRequest: an invalid body ⇒ the generic 403; dish votes ⊆ the
// order's purchased dishes ⇒ else 400 dish_not_purchased; v2Updater: not_fulfilled / deleted ⇒ closed / window_closed; absent fields
// kept, `dishes` replaced WHOLE). Bodies = fixtures/c2/rating-contract.json's shapes (3a's own tests).
const RATE_W = 604800000;
function ratingServer({ now = () => T0, delay = 5 } = {}) {
  const orders = {}, nodes = {}, purchased = {}, calls = [], rx = { inflight: 0, max: 0 }, tomb = new Set(), unresolvable = new Set();
  let held = null;   // holdNext(): the NEXT getMyRating answer waits for the returned release (a pending «Valorar», Codex #523)
  const GEN = { ok: false, error: 'not_allowed' };
  const out = (status, json) => ({ status, ok: status === 200, json: async () => JSON.parse(JSON.stringify(json)) });
  // rate-order.customerUidOf: a verified CUSTOMER token, never a handheld, the uid not tombstoned (deleted_uids) — else the generic 403
  const uidOf = (tok) => { try { const pl = JSON.parse(Buffer.from(String(tok).split('.')[1], 'base64url').toString()); return pl && typeof pl.user_id === 'string' && pl.customer === true && pl.handheld !== true && !tomb.has(pl.user_id) ? pl.user_id : null; } catch (_) { return null; } };
  const OID = /^[A-Za-z0-9_-]{1,64}$/, thumb = (v) => v === 1 || v === -1, own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  function parse(b) {   // rating-v2.parseRequest, the v2 kind (the only one this client sends)
    if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.order_id !== 'string' || !OID.test(b.order_id)) return null;
    const keys = Object.keys(b).filter((k) => k !== 'order_id');
    if (!keys.length || keys.some((k) => !['store', 'dishes', 'delivery', 'comment'].includes(k))) return null;
    const f = {};
    if (own(b, 'store')) { if (!(b.store === null || (Number.isInteger(b.store) && b.store >= 1 && b.store <= 5))) return null; f.store = b.store; }
    if (own(b, 'delivery')) { if (!(b.delivery === null || thumb(b.delivery))) return null; f.delivery = b.delivery; }
    if (own(b, 'comment')) { if (b.comment === null) f.comment = null; else if (typeof b.comment === 'string' && b.comment.length <= 500) f.comment = b.comment.trim() || null; else return null; }
    if (own(b, 'dishes')) { const d = b.dishes; if (!d || typeof d !== 'object' || Array.isArray(d)) return null; const ids = Object.keys(d); if (ids.length > 30 || ids.some((id) => !/^[A-Za-z0-9_-]{1,64}$/.test(id) || !thumb(d[id]))) return null; f.dishes = { ...d }; }
    return { orderId: b.order_id, fields: f };
  }
  async function handler(u, i = {}) {
    const url = new URL(u, 'https://fn.test'), pth = url.pathname, method = i.method || 'GET';
    calls.push({ path: pth.split('/').pop(), url: url.toString(), method, headers: i.headers || {}, body: i.body == null ? null : JSON.parse(i.body) });
    if (held && pth.endsWith('/getMyRating')) { const h = held; held = null; await h; }
    rx.inflight++; rx.max = Math.max(rx.max, rx.inflight); if (delay) await new Promise((r) => VC.setTimeout(r, delay)); rx.inflight--;   // the latency runs on the cell's virtual clock; delay 0 = no clock needed (a direct handler call)
    const uid = uidOf((i.headers || {})['x-firebase-id-token']);
    if (pth.endsWith('/getMyRating')) {
      if (method !== 'GET') return out(405, { ok: false, error: 'method_not_allowed' });
      const keys = [...url.searchParams.keys()], oid = url.searchParams.get('order_id');
      if (keys.some((k) => k !== 'order_id') || keys.length !== 1 || !OID.test(oid || '')) return out(400, { ok: false, error: 'bad_request' });
      if (!uid || !orders[oid] || orders[oid].customer_uid !== uid) return out(403, GEN);
      const n = nodes[oid], mine = n && n.state === 'live' && n.owner_uid === uid && !tomb.has(n.owner_uid) ? n : null;   // readCountable: live, owner not tombstoned
      const until = n && n.state !== 'deleted' && Number.isFinite(n.fulfilled_at) ? n.fulfilled_at + RATE_W : null;
      return out(200, { ok: true, rating: mine ? { store: mine.store ?? null, dishes: mine.dishes || {}, delivery: mine.delivery ?? null, comment: mine.comment ?? null, legacy_thumb: mine.legacy_thumb ?? null, rated_at: mine.rated_at ?? null, edited_at: mine.edited_at ?? null } : null,
        can_rate: until != null && now() <= until, editable_until: until });
    }
    if (method !== 'POST') return out(405, { ok: false, error: 'method_not_allowed' });
    let b = null; try { b = JSON.parse(i.body); } catch (_) { b = null; }
    const req = parse(b); if (!req) return out(403, GEN);
    if (!uid || !orders[req.orderId] || orders[req.orderId].customer_uid !== uid) return out(403, GEN);
    let dishesUnavailable = false;   // purchasedDishIds: an unusable identity context ⇒ the dish votes DROPPED, the rest recorded
    if (req.fields.dishes && Object.keys(req.fields.dishes).length) {
      if (unresolvable.has(req.orderId)) { delete req.fields.dishes; dishesUnavailable = true; }
      else if (Object.keys(req.fields.dishes).some((id) => !(purchased[req.orderId] || new Set()).has(id))) return out(400, { ok: false, error: 'dish_not_purchased' });
    }
    if (!Object.keys(req.fields).length) return out(200, { ok: true, dishes: 'unavailable' });
    const cur = nodes[req.orderId];
    if (!cur || !Number.isFinite(cur.fulfilled_at)) return out(409, { ok: false, error: 'not_fulfilled' });
    if (cur.state === 'deleted') return out(403, GEN);
    if (now() > cur.fulfilled_at + RATE_W) return out(409, { ok: false, error: 'window_closed' });
    const first = cur.rated_at == null || (cur.store == null && !Object.keys(cur.dishes || {}).length && cur.delivery == null && cur.comment == null);
    nodes[req.orderId] = { ...cur, ...req.fields, ...(req.fields.dishes ? { dishes: req.fields.dishes } : {}), state: 'live', rated_at: cur.rated_at ?? now(), ...(first ? {} : { edited_at: now() }), owner_uid: cur.owner_uid ?? uid };
    return out(200, { ok: true, ...(dishesUnavailable ? { dishes: 'unavailable' } : {}) });
  }
  return { handler, calls, rx, nodes, holdNext: () => { let r; held = new Promise((x) => { r = x; }); return r; }, tombstone: (uid) => tomb.add(uid), unresolvable: (oid) => unresolvable.add(oid),
    own: (oid, uid, dishIds = []) => { orders[oid] = { customer_uid: uid }; purchased[oid] = new Set(dishIds); },
    fulfil: (oid, at = now()) => { const n = nodes[oid]; if (n && (n.state === 'deleted' || Number.isFinite(n.fulfilled_at))) return; nodes[oid] = { ...(n || { store: null, dishes: {}, delivery: null, comment: null, legacy_thumb: null, rated_at: null, state: 'live', owner_uid: null }), fulfilled_at: at }; } };
}
const RATE_RT = (extra = {}) => ({ ...G7_RUNTIME, rtdbBase: 'https://rtdb.test', ratings: true, ...extra });
// a member (Ana) places a real cash delivery on THIS device; the server learns the order and its purchased dishes FROM THE BODY SENT
async function memberDelivered({ storage, runtime = RATE_RT(), rate = ratingServer(), deliver = true } = {}) {
  const { ES, made } = fakeES(); let placed = null;
  const { S, mo, fb } = await pedidosBoot({}, { runtime, rate, storage, mountExtra: { EventSource: ES }, geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) },
    apiFetch: ORDER_FETCH((b) => { placed = b; rate.own(b.order_id, 'u_ana', [...new Set(b.items.map((it) => it.dish_id).filter(Boolean))]); return { ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' }; }) });
  await shellPlaceTolerant(S);
  assert.ok(placed && S.q('.mk-sheet'), 'premise: the member\'s order was placed and its screen shows');
  if (deliver) { const es = made[0]; es.emit('put', '/', trackingRecordOf('tok_abcdefgh12')); rate.fulfil(placed.order_id); es.emit('put', '/status', 'delivered'); await flush(); }
  return { S, mo, fb, rate, placed, ES, made };
}
const menuName = (rid, id) => (PROV[rid].envelope.menu.dishes.find((d) => String(d.dish_id) === id) || {}).name;
test('C-2 entry before delivery: a member\'s order that is NOT yet delivered has no rating entry and makes no rating read', async () => {
  const { S, rate } = await memberDelivered({ deliver: false });
  try {
    await flush(400);
    assert.equal(S.q('.rate-cta'), null, '🔴 C2-13: no entry before the order is delivered'); assert.equal(rate.calls.length, 0, '🔴 C2-13: no read');
  } finally { S.w.close(); }
});
test('C-2 entry (frame 9.2): a member\'s DELIVERED order screen reserves «Valorar tu pedido» while its rating is read (no reflow), then draws it; the sheet: «¿Cómo estuvo tu pedido?», the store, 5 stars + word, the PURCHASED dishes by name, «Tu repartidor de Sherpa», the comment, «Enviar» only once something is set', async () => {
  const { S, rate, placed } = await memberDelivered();
  try {
    const cta = () => S.q('.mk-sheet .rate-cta');
    assert.ok(cta() && cta().style.visibility === 'hidden' && cta().getAttribute('aria-hidden') === 'true', '🔴 C2-1: the button\'s box is reserved while the read is in flight');
    await until(() => cta() && cta().style.visibility !== 'hidden');
    assert.equal(txt(cta()), 'Valorar tu pedido', '🔴 C2-1: the entry'); assert.equal(rate.calls.filter((c) => c.path === 'getMyRating').length, 1, 'ONE read');
    const g = rate.calls.find((c) => c.path === 'getMyRating'); assert.equal(g.url, `https://fn.test/getMyRating?order_id=${placed.order_id}`); assert.equal(g.headers['x-firebase-id-token'], TOK('u_ana'), 'the member\'s token');
    S.click(cta()); await until(() => S.q('#layer .rate'));
    const L = S.q('#layer');
    assert.equal(txt(L.querySelector('h2')), '¿Cómo estuvo tu pedido?'); assert.equal(S.w.document.activeElement, L.querySelector('#rate-h'), 'focus on the heading');
    assert.equal(L.querySelectorAll('.stars [data-act="rate-star"]').length, 5);
    const bought = [...new Set(placed.items.map((it) => it.dish_id).filter(Boolean))];
    assert.deepEqual([...L.querySelectorAll('[data-act="rate-dish"][data-val="1"]')].map((b) => b.dataset.id), bought, '🔴 C2-2: one row per distinct PURCHASED dish (the sent lines\' dish ids)');
    assert.deepEqual([...L.querySelectorAll('.rrow2 .t')].map(txt).slice(0, bought.length), bought.map((id) => menuName('x_pizza', id)), '🔴 C2-2: named from the store\'s menu');
    assert.ok([...L.querySelectorAll('.rrow2 .t')].some((t) => txt(t) === 'Tu repartidor de Sherpa'), '🔴 C2-2: the delivery row, no name');
    assert.ok(L.querySelector('[data-act="rate-send"]').disabled, '🔴 C2-2: nothing set ⇒ «Enviar» off');
    S.click(L.querySelector('[data-act="rate-star"][data-val="4"]')); await flush();
    assert.equal(txt(S.q('#layer .stars .word')), 'Muy bueno'); assert.equal(S.qa('#layer .stars button.on').length, 4);
    assert.ok(!S.q('#layer [data-act="rate-send"]').disabled, 'something set ⇒ «Enviar» on');
  } finally { S.w.close(); }
});
test('C-2 send: «Enviar» sends EXACTLY what was set (rateOrder v2) with the member\'s token; the sheet closes, the screen says «Ver tu calificación»; reopening shows it', async () => {
  const { S, rate, placed } = await memberDelivered();
  try {
    await until(() => S.q('.mk-sheet .rate-cta') && S.q('.mk-sheet .rate-cta').style.visibility !== 'hidden');
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    const bought = [...new Set(placed.items.map((it) => it.dish_id).filter(Boolean))];
    S.click('#layer [data-act="rate-star"][data-val="5"]'); await flush();
    S.click(`#layer [data-act="rate-dish"][data-id="${bought[0]}"][data-val="1"]`); await flush();
    S.click('#layer [data-act="rate-del"][data-val="-1"]'); await flush();
    const ta = S.q('#rate-comment'); ta.value = '  Muy rica  '; ta.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click('#layer [data-act="rate-send"]'); await until(() => !S.q('#layer .rate'));
    const w = rate.calls.filter((c) => c.path === 'rateOrder');
    assert.equal(w.length, 1, 'ONE write'); assert.equal(w[0].headers['x-firebase-id-token'], TOK('u_ana'));
    assert.deepEqual(w[0].body, { order_id: placed.order_id, store: 5, dishes: { [bought[0]]: 1 }, delivery: -1, comment: 'Muy rica' }, '🔴 C2-3: exactly the set fields');
    assert.equal(rate.nodes[placed.order_id].store, 5, 'the server recorded it');
    assert.equal(txt(S.q('.mk-sheet .rate-cta')), 'Ver tu calificación', '🔴 C2-3: the entry follows');
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    assert.equal(S.qa('#layer .stars button.on').length, 5, 'reopened with its stars'); assert.equal(S.q('#rate-comment').value, 'Muy rica');
    assert.ok(S.q('#layer [data-act="rate-send"]').disabled, 'unchanged ⇒ nothing to send');
  } finally { S.w.close(); }
});
test('C-2 Pedidos (frame 9.3): delivered rows inside the window read their rating — AT MOST 5 per view, ONE at a time, the line reserved — «Valorar» · «★ n tu calificación» · «Sin calificar»; older rows nothing; an EDIT from the row opens prefilled (getMyRating) and sends only the change', async () => {
  const rate = ratingServer(), db = {}, orders = {};
  const D = 86400e3, ids = ['XP-R1', 'XP-R2', 'XP-R3', 'XP-R4', 'XP-R5', 'XP-R6', 'XP-OLD'];
  ids.forEach((id, k) => placeReal(db, orders, 'u_ana', id, { ts: id === 'XP-OLD' ? T0 - 9 * D : T0 - (k + 1) * 3600e3 }));
  const marg = String(PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita').dish_id);
  for (const id of ids) { rate.own(id, 'u_ana', [marg]); rate.fulfil(id, T0 - 2 * D); }
  rate.fulfil('XP-R2', T0 - 2 * D); rate.nodes['XP-R2'] = { ...rate.nodes['XP-R2'], store: 5, dishes: { [marg]: 1 }, comment: 'Rica', rated_at: T0 - D, owner_uid: 'u_ana' };   // as the writer leaves it
  rate.nodes['XP-R3'] = { ...rate.nodes['XP-R3'], fulfilled_at: T0 - 8 * D };   // fulfilled 8 days ago, never rated: the window is over
  const { S } = await pedidosBoot(db, { orders, rate, runtime: RATE_RT(), contextFor: AGAIN_CTX });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    await until(() => rate.calls.filter((c) => c.path === 'getMyRating').length >= 5, 8000); await flush(300);
    assert.equal(rate.rx.max, 1, '🔴 C2-4: one at a time');
    const reads = rate.calls.filter((c) => c.path === 'getMyRating').map((c) => new URL(c.url).searchParams.get('order_id'));
    assert.equal(reads.length, 5, `🔴 C2-4: the cap — 5 reads for the view (${reads.join(',')})`);
    await until(() => !S.q('.orow .rate-line[aria-hidden="true"]'), 4000);
    assert.ok(!reads.includes('XP-OLD'), 'an order older than the window is never read');
    const line = (id) => { const r = S.q(`.orow [data-oid="${id}"]`) ? S.q(`.orow [data-oid="${id}"]`).closest('.orow') : null; const l = r && r.querySelector('.rate-line'); return l ? txt(l) : null; };
    assert.equal(line('XP-R1'), 'Valorar', '🔴 C2-4: unrated, open'); assert.equal(line('XP-R2'), '5 tu calificación', '🔴 C2-4: rated (stars)'); assert.equal(line('XP-R3'), 'Sin calificar', '🔴 C2-4: past the window');
    assert.equal(line('XP-R6'), null, 'beyond the cap: nothing'); assert.equal(line('XP-OLD'), null, 'older: nothing');
    S.click(S.q('.orow .rate-go[data-oid="XP-R2"]')); await until(() => S.q('#layer .rate'));
    assert.equal(S.qa('#layer .stars button.on').length, 5, '🔴 C2-5: prefilled from getMyRating'); assert.equal(S.q('#rate-comment').value, 'Rica');
    assert.ok(S.q(`#layer [data-act="rate-dish"][data-id="${marg}"][data-val="1"]`).classList.contains('on'), 'its dish vote');
    const ta = S.q('#rate-comment'); ta.value = 'Riquísima'; ta.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click('#layer [data-act="rate-send"]'); await until(() => !S.q('#layer .rate'));
    assert.deepEqual(rate.calls.filter((c) => c.path === 'rateOrder').map((c) => c.body), [{ order_id: 'XP-R2', comment: 'Riquísima' }], '🔴 C2-5: an edit sends ONLY the change');
    assert.equal(rate.nodes['XP-R2'].store, 5, 'the server kept the rest');
  } finally { S.w.close(); }
});
test('C-2 nudge: the delivered order THIS device placed opens the sheet ONCE on the next app open (at idle, over Inicio); «Ahora no» retires it for good; a rated order never nudges', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })), rate = ratingServer();
  const A = await memberDelivered({ storage: st, rate }); A.S.w.close();
  const open = async () => { const { S } = await pedidosBoot({}, { runtime: RATE_RT(), rate, storage: st }); await flush(); await flush(400); return S; };
  const B = await open();
  try {
    await until(() => B.q('#layer .rate'), 4000);
    assert.equal(B.ui.state.tab, 'home', '🔴 C2-6: over Inicio'); assert.equal(B.ui.store(), null);
    B.click('#layer [data-act="rate-later"]'); await flush();
    assert.equal(B.q('#layer .rate'), null, 'closed');
  } finally { B.w.close(); }
  const C = await open();
  try { await flush(600); assert.equal(C.q('#layer .rate'), null, '🔴 C2-6: «Ahora no» ⇒ never again'); } finally { C.w.close(); }
  const st2 = g7Store(G7_PROFILE({ promos: true })), r2 = ratingServer();
  const D = await memberDelivered({ storage: st2, rate: r2 });
  D.rate.nodes[D.placed.order_id] = { ...D.rate.nodes[D.placed.order_id], store: 3, rated_at: T0, owner_uid: 'u_ana' }; D.S.w.close();   // rated elsewhere meanwhile
  const { S: E } = await pedidosBoot({}, { runtime: RATE_RT(), rate: r2, storage: st2 });
  try { await flush(); await flush(800); assert.equal(E.q('#layer .rate'), null, '🔴 C2-6: an already-rated order never nudges'); } finally { E.w.close(); }
  const before = r2.calls.filter((c) => c.path === 'getMyRating').length;
  const { S: F } = await pedidosBoot({}, { runtime: RATE_RT(), rate: r2, storage: st2 });
  try { await flush(); await flush(800); assert.equal(r2.calls.filter((c) => c.path === 'getMyRating').length, before, '🔴 C2-6: a rated candidate is RETIRED — never read again on later opens'); } finally { F.w.close(); }
});
test('C-2 gates: the flag OFF ⇒ no entry and ZERO rating reads; a GUEST\'s delivered order ⇒ no entry (no server path); the dish rows are ONLY the purchased ones (never the whole menu)', async () => {
  const off = await memberDelivered({ runtime: RATE_RT({ ratings: undefined }) });
  try { await flush(400); assert.equal(off.S.q('.rate-cta'), null, '🔴 C2-7: flag off ⇒ no entry'); assert.equal(off.rate.calls.length, 0, '🔴 C2-7: no read at all'); } finally { off.S.w.close(); }
  const { S, rate, placed } = await memberDelivered();
  try {
    await until(() => S.q('.mk-sheet .rate-cta') && S.q('.mk-sheet .rate-cta').style.visibility !== 'hidden');
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    const shown = S.qa('#layer [data-act="rate-dish"][data-val="1"]').map((b) => b.dataset.id), bought = new Set(placed.items.map((it) => it.dish_id).filter(Boolean));
    assert.ok(shown.length >= 1 && shown.every((id) => bought.has(id)), '🔴 C2-8: only the purchased dishes are offered');
    assert.ok(PROV.x_pizza.envelope.menu.dishes.length > shown.length, 'premise: the menu has more dishes than the order');
  } finally { S.w.close(); }
});
test('C-2 read-only + errors: past the window a rating is SHOWN, not editable («Cerrar», no «Enviar», controls off, no «Podés cambiarla»); a send the server answers window_closed keeps the sheet with its message', async () => {
  const rate = ratingServer(), db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-L1', { ts: T0 - 3600e3 });
  const marg = String(PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita').dish_id);
  rate.own('XP-L1', 'u_ana', [marg]); rate.fulfil('XP-L1', T0 - 8 * 86400e3);
  rate.nodes['XP-L1'] = { ...rate.nodes['XP-L1'], store: 2, rated_at: T0 - 7.5 * 86400e3, owner_uid: 'u_ana' };
  const { S } = await pedidosBoot(db, { orders, rate, runtime: RATE_RT(), contextFor: AGAIN_CTX });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await until(() => S.q('.orow .rate-go[data-oid="XP-L1"]'));
    S.click('.orow .rate-go[data-oid="XP-L1"]'); await until(() => S.q('#layer .rate'));
    assert.equal(S.q('#layer [data-act="rate-send"]'), null, '🔴 C2-9: no «Enviar» past the window');
    assert.equal(txt(S.q('#layer [data-act="rate-later"]')), 'Cerrar');
    assert.ok(S.qa('#layer [data-act="rate-star"]').every((b) => b.disabled) && S.q('#rate-comment').disabled, '🔴 C2-9: read-only');
    assert.equal(S.qa('#layer .stars button.on').length, 2, 'its stars shown');
    assert.equal(txt(S.q('#layer .fine')), 'Tu calificación es anónima para el restaurante.', '🔴 C2-9: no «Podés cambiarla» once it cannot change');
  } finally { S.w.close(); }
  let t = T0; const r2 = ratingServer({ now: () => t });
  const { S: E, placed } = await memberDelivered({ rate: r2 });
  try {
    await until(() => E.q('.mk-sheet .rate-cta') && E.q('.mk-sheet .rate-cta').style.visibility !== 'hidden');
    E.click('.mk-sheet .rate-cta'); await until(() => E.q('#layer .rate'));
    E.click('#layer [data-act="rate-star"][data-val="3"]'); await flush();
    t = T0 + RATE_W + 1;   // the window closes while the sheet is open
    E.click('#layer [data-act="rate-send"]'); await until(() => E.q('#layer .rate-err'));
    assert.equal(txt(E.q('#layer .rate-err')), 'Ya no se puede calificar este pedido.', '🔴 C2-10: the server\'s answer, in words');
    assert.ok(E.q('#layer .rate'), 'the sheet stays'); assert.equal(r2.nodes[placed.order_id].store, null, 'nothing recorded');
  } finally { E.w.close(); }
});
test('C-2 guests: a GUEST\'s delivered order has NO rating entry and makes ZERO rating reads (no guest server path)', async () => {
  const { ES, made } = fakeES(), rate = ratingServer();
  const S = bootShell({ auth: 'guest', runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test', ratings: true, signup: SU_RUNTIME.signup }, mountExtra: { EventSource: ES, loadSdk: fakeFirebase({}).loadSdk, signupFetch: (u, i) => (/\/(getMyRating|rateOrder)$/.test(u.split('?')[0]) ? rate.handler(u, i) : signupServer(ANA).fetch(u, i)) },
    apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush(); await placeShellCash(S);
    made[0].emit('put', '/', trackingRecordOf('tok_abcdefgh12')); made[0].emit('put', '/status', 'delivered'); await flush(); await flush(400);
    assert.equal(txt(S.q('.mk-title')), '¡Pedido entregado!', 'premise: delivered');
    assert.equal(S.q('.rate-cta'), null, '🔴 C2-11: no entry for a guest'); assert.equal(rate.calls.length, 0, '🔴 C2-11: zero rating reads');
  } finally { S.w.close(); }
});
test('C-2 the send diff (capp-rate): a first rating sends only what is set; an edit only what changed — `dishes` WHOLE (the writer replaces it), earlier votes the sheet could not show KEPT; a cleared thumb ⇒ null; the five words', () => {
  const R = require('./capp-rate.js');
  assert.deepEqual(R.WORDS, ['Malo', 'Regular', 'Bueno', 'Muy bueno', 'Excelente']);
  assert.deepEqual(R.fieldsToSend(null, { store: null, dishes: { a: 1, x: 1 }, delivery: null, comment: '   ' }, ['a']), { dishes: { a: 1 } }, '🔴 RD-1: only set fields, only offered dishes, a blank comment dropped');
  const ini = { store: 4, dishes: { a: 1, hidden: -1 }, delivery: 1, comment: 'Rica' };
  assert.deepEqual(R.fieldsToSend(ini, R.fromRating(ini), ['a']), {}, '🔴 RD-1: unchanged ⇒ nothing');
  assert.deepEqual(R.fieldsToSend(ini, { ...R.fromRating(ini), dishes: { a: -1 } }, ['a']), { dishes: { hidden: -1, a: -1 } }, '🔴 RD-1: the WHOLE map, the unshown vote kept');
  assert.deepEqual(R.fieldsToSend(ini, { ...R.fromRating(ini), delivery: null, comment: ' Riquísima ' }, ['a']), { delivery: null, comment: 'Riquísima' }, 'a cleared thumb ⇒ null; the comment trimmed');
  assert.deepEqual(R.dishesOf(['a', 'a', 'b', 'c', 'z'], (id) => ({ a: 'Pizza', c: 'Pan' })[id] || null), [{ id: 'a', name: 'Pizza' }, { id: 'c', name: 'Pan' }], '🔴 RD-2: distinct, nameable only');
});
// ── C-2 rider name (advisor 11-14; owner-approved copy «Tu repartidor, {Nombre}»): the rider's FIRST name from the order's Pedidos ROW
// (source (a): no extra read, no pop-in). Real pieces end to end: the order (place-real), the name SNAPSHOTTED by 3a's REAL
// writeDeliveryAttribution (the delivery CAS winner copies driver_accounts/<uid>/first_name, normalized) and served by 3a's REAL
// getMyOrders list handler (non-null ONLY for a fulfilled delivery whose order is the caller's) — both from feat/my-orders-3a ──
const DATTR = MO3A.require('xpizza-functions/driver-attribution.js');
async function stampRider(orders, id, driverUid, firstName) {   // driver_accounts/<uid>/first_name = what Central typed (server-written)
  const accts = firstName === undefined ? {} : { [driverUid]: { first_name: firstName } };
  const w = await DATTR.writeDeliveryAttribution(fakeRtdb({ orders, driver_accounts: accts }), id, driverUid);
  assert.equal(w.written, true, 'premise: the delivery CAS winner wrote the attribution');
  return w;
}
async function riderSheet(id, setup) {
  const rate = ratingServer(), db = {}, orders = {};
  placeReal(db, orders, 'u_ana', id, { ts: T0 - 3600e3 });
  await setup({ db, orders });
  rate.own(id, 'u_ana', []); rate.fulfil(id, T0 - 3600e3);
  const { S } = await pedidosBoot(db, { orders, rate, runtime: RATE_RT(), contextFor: AGAIN_CTX });
  S.click('.tabbar [data-tab="orders"]'); await flush(); await until(() => S.q(`.orow .rate-go[data-oid="${id}"]`));
  S.click(`.orow .rate-go[data-oid="${id}"]`); await until(() => S.q('#layer .rate'));
  const del = S.q('#layer [data-act="rate-del"]'), row = del && del.closest('.rrow2');
  return { S, line: row ? txt(row.querySelector('.t')) : null, orders };
}
test('C-2 rider name: a delivered DELIVERY whose rider has a first name ⇒ «Tu repartidor, María José» (the snapshot, never the cascade\'s display name)', async () => {
  const { S, line, orders } = await riderSheet('XP-N1', async ({ orders }) => { const w = await stampRider(orders, 'XP-N1', 'drv_1', '  María   José '); assert.equal(w.first, 'María José', 'premise: the writer\'s normalized snapshot'); });
  try {
    assert.equal(orders['XP-N1'].delivered_by_first_name, 'María José', 'premise: stamped on the order');
    assert.equal(line, 'Tu repartidor, María José', '🔴 RN-1: the rider\'s first name, as served');
  } finally { S.w.close(); }
});
// owed SBS 11-14 (16b; advisor ruling): at the 24-char maximum the name wrapped mid-name («…María Fernanda / Guadalupe»). The name is
// ONE unit after the comma: when the line cannot hold it, it breaks AFTER the comma — the full name alone on line 2. Codex #143 P2: a
// nowrap unit OVERFLOWS the text column into the thumbs at 320 px (182 px column, ~224 px name) — so the unit is an inline-block capped
// at the column (max-width 100 %) with normal wrapping inside: it moves whole while it fits, and wraps at ITS OWN spaces when it cannot
// (no overflow, no ellipsis). The 320 / 360 / 390 px geometry (name box inside the column, clear of the thumbs) is the slot's layout cell.
test('C-2 rider name (16b): the name is ONE unit after «Tu repartidor, » — a 24-char name (the writer\'s max) moves whole, never overflows', async () => {
  const NAME = 'María Fernanda Guadalupe';
  const { S, line } = await riderSheet('XP-N9', async ({ orders }) => { const w = await stampRider(orders, 'XP-N9', 'drv_9', NAME); assert.equal(w.first, NAME, 'premise: 24 chars kept whole by the writer'); });
  try {
    assert.equal(NAME.length, 24); assert.equal(line, `Tu repartidor, ${NAME}`, 'the approved copy, unchanged');
    const t = S.q('#layer [data-act="rate-del"]').closest('.rrow2').querySelector('.t'), who = t.querySelector('.who');
    assert.ok(who && who.textContent === NAME, '🔴 RN-WRAP: the name is its own unit');
    const cs = S.w.getComputedStyle(who);
    assert.equal(cs.display, 'inline-block', '🔴 RN-UNIT: the name moves as ONE box while it fits (the break is after the comma)');
    assert.equal(cs.maxWidth, '100%', '🔴 RN-FIT: the name box is capped at the text column (Codex #143: never into the thumbs)');
    assert.notEqual(cs.whiteSpace, 'nowrap', '🔴 RN-FIT: a name wider than the column wraps at its own spaces — nowrap overflows (Codex #143)');
    assert.equal(who.previousSibling && who.previousSibling.nodeValue, 'Tu repartidor, ', 'the break opportunity is the space after the comma');
  } finally { S.w.close(); }
});
test('C-2 rider name: no first name on the rider\'s account (the writer stamps none) ⇒ the fallback «Tu repartidor de Sherpa»', async () => {
  const { S, line, orders } = await riderSheet('XP-N2', async ({ orders }) => { await stampRider(orders, 'XP-N2', 'drv_2', undefined); });
  try {
    assert.equal(orders['XP-N2'].delivered_by_first_name, undefined, 'premise: nothing stamped');
    assert.equal(line, 'Tu repartidor de Sherpa', '🔴 RN-FALLBACK: null ⇒ the fallback, never «Tu repartidor, »');
  } finally { S.w.close(); }
});
test('C-2 rider name: only a FULFILLED DELIVERY row carries a name — a cancelled delivery and a pickup that were stamped come back without one (the real list handler + the client\'s rowOf), the delivered control keeps it', async () => {
  // a cancelled order has no «Valorar» (the sheet is unreachable), so this cell reads the list as the app parses it
  const A = require('./capp-signup-api.js'), db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-N3', { ts: T0 - 3 * 3600e3 }); placeReal(db, orders, 'u_ana', 'XP-N5', { ts: T0 - 2 * 3600e3, type: 'pickup' }); placeReal(db, orders, 'u_ana', 'XP-N6', { ts: T0 - 3600e3 });
  for (const [id, drv, n] of [['XP-N3', 'drv_3', 'Luis'], ['XP-N5', 'drv_5', 'Rosa'], ['XP-N6', 'drv_6', 'Ana']]) await stampRider(orders, id, drv, n);
  orders['XP-N3'].status = 'cancelled'; db.u_ana['XP-N3'].status = 'cancelled';
  const r = await myOrdersServer(db, { orders, contextFor: AGAIN_CTX }).handler('https://fn.test/getMyOrders?context=platform', { method: 'GET', headers: { 'x-firebase-id-token': TOK('u_ana') } });
  const j = await r.json(); assert.equal(r.status, 200);
  const rows = Object.fromEntries(j.past.map(A.rowOf).filter(Boolean).map((x) => [x.order_id, x.driver_first_name === undefined ? null : x.driver_first_name]));
  assert.deepEqual(rows, { 'XP-N6': 'Ana', 'XP-N5': null, 'XP-N3': null }, '🔴 RN-NOTDELIVERED: the name rides a fulfilled delivery row only');
});
test('C-2 rider name: ANOTHER member\'s order (the history entry points at an order whose customer_uid is not the caller\'s) never leaks its rider\'s name', async () => {
  const { S, line } = await riderSheet('XP-N4', async ({ orders }) => { await stampRider(orders, 'XP-N4', 'drv_4', 'Carla'); orders['XP-N4'].customer_uid = 'u_bea'; });
  try { assert.equal(line, 'Tu repartidor de Sherpa', '🔴 RN-OWNER: no other member\'s rider name'); } finally { S.w.close(); }
});
test('C-2 rider name (presenter): the name is HTML-escaped (the sheet never renders markup from the row), and a pickup has no rider line at all', () => {
  const R = require('./capp-rate.js'), d = new JSDOM('<!doctype html><div id="x"></div>').window.document;
  const vm = (o) => ({ storeName: 'S', num: null, dishes: [], delivery: true, driverName: null, value: R.fromRating(null), initial: null, editable: true, sending: false, error: null, ...o });
  d.getElementById('x').innerHTML = R.sheetHtml(vm({ driverName: '<img src=x onerror=alert(1)>Ana' }));
  assert.equal(d.querySelector('#x img'), null, '🔴 RN-ESC: no markup from the name');
  assert.ok([...d.querySelectorAll('.rrow2 .t')].some((t) => t.textContent === 'Tu repartidor, <img src=x onerror=alert(1)>Ana'), '🔴 RN-ESC: shown as text');
  d.getElementById('x').innerHTML = R.sheetHtml(vm({ delivery: false, driverName: 'Ana' }));
  assert.ok(!/Tu repartidor/.test(d.getElementById('x').textContent), 'a pickup: no rider line');
});
test('C-2 pickup: a PICKUP order\'s sheet has no «La entrega» row (the delivery thumbs exist only for a delivery)', async () => {
  const rate = ratingServer(), db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-P1', { ts: T0 - 3600e3, type: 'pickup' });
  rate.own('XP-P1', 'u_ana', []); rate.fulfil('XP-P1', T0 - 3600e3);
  const { S } = await pedidosBoot(db, { orders, rate, runtime: RATE_RT(), contextFor: AGAIN_CTX });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await until(() => S.q('.orow .rate-go[data-oid="XP-P1"]'));
    S.click('.orow .rate-go[data-oid="XP-P1"]'); await until(() => S.q('#layer .rate'));
    assert.equal(S.q('#layer [data-act="rate-del"]'), null, '🔴 C2-12: no delivery thumbs on a pickup');
    assert.ok(!/La entrega/.test(S.q('#layer .rate').textContent), 'no «La entrega» section');
  } finally { S.w.close(); }
});
// ── C-5 · the help sheet (PLAN §C-5; MOCKUP D-3 r3 §9.6; advisor 11-02: WhatsApp only, the ticket reasons OFF) ──
async function helpOrder(supportWhatsapp = '50490000001') {
  const opened = [];
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test', supportWhatsapp }, readPublic: async () => ({ ok: true, json: async () => 47 }),
    apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  S.w.open = (u) => { opened.push(u); return null; };
  await flush(); await placeShellCash(S); await until(() => S.q('.mk-num'), 6000);
  return { S, opened };
}
test('C-5 sheet (frame 9.6): «Ayuda» on the order screen ⇒ «Ayuda con tu pedido», its order («Orden #N · store · llega …»), «Escribinos por WhatsApp» and the fine print — and NOTHING of tickets (no reasons, no «Otra cosa»)', async () => {
  const { S } = await helpOrder();
  try {
    S.click('[data-act="order-help"]'); await flush();
    const L = S.q('#layer .helpsheet'); assert.ok(L, '🔴 H-1: the sheet');
    assert.equal(txt(L.querySelector('h2')), 'Ayuda con tu pedido'); assert.equal(S.w.document.activeElement, L.querySelector('#help-h'), 'focus on its heading');
    const store = S.q('.mk-label') ? txt(S.q('.mk-label')).split(' · ')[0] : '';
    assert.ok(new RegExp(`^Orden #47 · ${store.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( · llega .+)?$`).test(txt(L.querySelector('.ctx'))), `🔴 H-1: the order's context (${txt(L.querySelector('.ctx'))})`);
    assert.equal(txt(L.querySelector('[data-act="help-wa"]')), 'Escribinos por WhatsApp');
    assert.equal(txt(L.querySelector('.fine')), 'Abre WhatsApp con el número de tu orden ya escrito. Central de despacho responde en minutos mientras tu pedido está activo.');
    assert.ok(!/Falta algo|Me llegó otro pedido|Va tarde|Otra cosa/.test(L.textContent), '🔴 H-1: the ticket reasons are OFF — nothing of them renders');
  } finally { S.w.close(); }
});
test('C-5 link: «Escribinos por WhatsApp» opens wa.me to the CONFIGURED support number (never another) with «#N»; the sheet closes; scrim and Escape close it too', async () => {
  const { S, opened } = await helpOrder('50490000001');
  try {
    S.click('[data-act="order-help"]'); await flush();
    S.click('#layer [data-act="help-wa"]'); await flush();
    assert.deepEqual(opened, ['https://wa.me/50490000001?text=' + encodeURIComponent('Hola, tengo un problema con mi pedido #47')], '🔴 H-2: the configured number + the order number');
    assert.equal(S.q('#layer .helpsheet'), null, 'closed after the jump');
    S.click('[data-act="order-help"]'); await flush(); S.click('#layer .scrim[data-act="help-close"]'); await flush();
    assert.equal(S.q('#layer .helpsheet'), null, '🔴 H-2: the scrim closes it');
    S.click('[data-act="order-help"]'); await flush(); S.w.document.dispatchEvent(new S.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flush();
    assert.equal(S.q('#layer .helpsheet'), null, '🔴 H-2: Escape closes it');
  } finally { S.w.close(); }
});
test('C-5 entries: the Pedidos active card\'s «Ayuda» opens the SAME sheet for its order; a past receipt\'s «Ayuda» too (no arrival line once done)', async () => {
  const { S, opened } = await helpOrder();
  try {
    S.click('[data-act="order-close"]'); await flush(); await flush();
    const b = S.q('.ocard.active [data-act="orders-help"]'); assert.ok(b, 'premise: the active card with «Ayuda»');
    S.click(b); await flush();
    assert.ok(S.q('#layer .helpsheet') && /^Orden #47/.test(txt(S.q('#layer .helpsheet .ctx'))), '🔴 H-3: the card\'s order in the sheet');
    S.click('#layer [data-act="help-wa"]'); await flush();
    assert.equal(opened.at(-1), 'https://wa.me/50490000001?text=' + encodeURIComponent('Hola, tengo un problema con mi pedido #47'), '🔴 H-3: its link');
  } finally { S.w.close(); }
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-H1', { ts: T0 - 3600e3, display_number: 61 });
  const { S: R } = await pedidosBoot(db, { orders, runtime: { ...G7_RUNTIME, supportWhatsapp: '50490000001' } });
  try {
    const op = []; R.w.open = (u) => { op.push(u); return null; };
    R.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    R.click('.orow [data-act="go-receipt"][data-oid="XP-H1"]'); await until(() => R.q('[data-act="order-help"]'));
    R.click('[data-act="order-help"]'); await flush();
    assert.ok(R.q('#layer .helpsheet'), '🔴 H-4: the receipt\'s «Ayuda» opens the sheet');
    assert.ok(!/llega/.test(txt(R.q('#layer .helpsheet .ctx')) || ''), '🔴 H-4: no arrival line on a done order');
    R.click('#layer [data-act="help-wa"]'); await flush();
    assert.equal(op.length, 1); assert.ok(op[0].startsWith('https://wa.me/50490000001?text='), '🔴 H-4: the configured number');
  } finally { R.w.close(); }
});
// ── C-2 r2 (Codex C-2 r1 #1–#5) ──
test('C-2 r2 server truth: a write whose dish votes the server could NOT keep (dishes:\'unavailable\') is DISCLOSED in the sheet, and the votes are not shown as saved — reopening shows the server\'s record', async () => {
  const { S, rate, placed } = await memberDelivered();
  try {
    rate.unresolvable(placed.order_id);   // the store's identity context is unusable right now
    await until(() => S.q('.mk-sheet .rate-cta') && S.q('.mk-sheet .rate-cta').style.visibility !== 'hidden');
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    const dish = S.q('#layer [data-act="rate-dish"][data-val="1"]'); assert.ok(dish, 'premise: a dish row');
    S.click('#layer [data-act="rate-star"][data-val="4"]'); await flush(); S.click(S.q('#layer [data-act="rate-dish"][data-val="1"]')); await flush();   // re-queried: a tap re-renders the sheet
    S.click('#layer [data-act="rate-send"]'); await until(() => rate.calls.filter((c) => c.path === 'getMyRating').length >= 2); await flush(200);   // the write + the re-read
    assert.ok(rate.calls.some((c) => c.path === 'rateOrder' && c.body.dishes), 'premise: the dish vote WAS sent');
    assert.ok(S.q('#layer .rate'), '🔴 R2-1: the sheet stays open to disclose');
    assert.equal(S.q('#layer .rate-note') && txt(S.q('#layer .rate-note')), 'Guardamos tu calificación, pero no pudimos guardar tu opinión de los platos.', '🔴 R2-1: disclosed in the sheet');
    assert.deepEqual(rate.nodes[placed.order_id].dishes, {}, 'premise: the server kept no dish vote');
    assert.equal(S.q('#layer [data-act="rate-dish"].on'), null, '🔴 R2-1: the sheet shows the SERVER\'s record (no vote)');
    assert.equal(S.qa('#layer .stars button.on').length, 4, 'the stars were saved');
    S.click('#layer [data-act="rate-later"]'); await flush();
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    assert.equal(S.q('#layer [data-act="rate-dish"].on'), null, '🔴 R2-1: reopened — still the server\'s record');
  } finally { S.w.close(); }
});
test('C-2 r2 Pedidos views: leaving and re-entering never runs two batches — ONE read at a time across views, no order read twice, ≤ 5 per view', async () => {
  const rate = ratingServer({ delay: 400 }), db = {}, orders = {};   // a SLOW server: a left view's read is still in flight when the next view starts
  const ids = ['XP-V1', 'XP-V2', 'XP-V3', 'XP-V4', 'XP-V5', 'XP-V6', 'XP-V7'];
  ids.forEach((id, k) => placeReal(db, orders, 'u_ana', id, { ts: T0 - (k + 1) * 3600e3 }));
  for (const id of ids) { rate.own(id, 'u_ana', []); rate.fulfil(id, T0 - 3600e3); }
  const { S } = await pedidosBoot(db, { orders, rate, runtime: RATE_RT(), contextFor: AGAIN_CTX });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await until(() => rate.calls.some((c) => c.path === 'getMyRating'));
    S.click('.tabbar [data-tab="home"]'); await flush();
    const atLeave = rate.calls.filter((c) => c.path === 'getMyRating').length;
    await flush(900);
    assert.equal(rate.calls.filter((c) => c.path === 'getMyRating').length, atLeave, '🔴 R2-2: a LEFT view starts no further read');
    S.click('.tabbar [data-tab="orders"]'); await flush();
    await until(() => rate.rx.inflight === 1, 4000);   // a read in flight — now leave and come back AT ONCE
    S.click('.tabbar [data-tab="home"]'); S.click('.tabbar [data-tab="orders"]'); await flush();
    await until(() => !S.q('.orow .rate-line[aria-hidden="true"]'), 15000); await flush(300);
    const reads = rate.calls.filter((c) => c.path === 'getMyRating').map((c) => new URL(c.url).searchParams.get('order_id'));
    assert.equal(rate.rx.max, 1, '🔴 R2-2: one read at a time, across views');
    assert.equal(new Set(reads).size, reads.length, `🔴 R2-2: no order read twice (${reads.join(',')})`);
    assert.ok(reads.length <= 10 && reads.length >= 5, 'within two views\' caps');
  } finally { S.w.close(); }
});
test('C-2 r2 dish ids: the client\'s rule IS the server\'s (rating-v2.dishIdOk = identity-registry.validIdShape ∧ ¬RTDB_KEY_UNSAFE) — the same answer for every edge id; the RTDB rule\'s source byte-equal', () => {
  const A = require('./capp-signup-api.js'), R = require('./capp-rate.js'), { validIdShape } = FN_REQ('./catalog/identity-registry');
  const local = join(ROOT, 'xpizza-functions/ratings/rating-v2.js');
  let src = null; try { src = readFileSync(local, 'utf8'); } catch (_) { src = execFileSync('git', ['show', '1958b8ed:xpizza-functions/ratings/rating-v2.js'], { cwd: ROOT, encoding: 'utf8' }); }   // 3a's, until it lands here
  const lit = (src.match(/const RTDB_KEY_UNSAFE = (\/.*\/);/) || [])[1]; assert.ok(lit, 'premise: the server\'s RTDB key rule');
  assert.equal(String(A.RTDB_KEY_UNSAFE), lit, '🔴 R2-3: the RTDB key rule, byte-equal to the server\'s');
  const UNSAFE = new Function(`return ${lit};`)(), server = (id) => validIdShape(id) && !UNSAFE.test(id);
  const corpus = ['D9XRZ89WJ6', 'dish:one', 'a'.repeat(64), 'a'.repeat(65), 'a'.repeat(200), 'a'.repeat(201), '__reserved__', '__x', 'x__', '_', '.', '..', '...', 'a.b', 'a$b', 'a#b', 'a[b', 'a]b', 'a/b', '\u0000', 'a\u001fb', 'a\u007fb', 'plato-ñ', 'con espacio', '', 'x_pizza-dish-7'];
  for (const id of corpus) { assert.equal(A.dishIdOk(id), server(id), `🔴 R2-3: «${id.slice(0, 24)}» — the transport answers like the server`); assert.equal(R.dishIdOk(id), server(id), `🔴 R2-3: «${id.slice(0, 24)}» — the sheet too`); }
});
test('C-2 r2 the fake is contract-strict (rule 29): a HANDHELD customer token and a TOMBSTONED caller get the generic 403; a tombstoned owner\'s node is never shown', async () => {
  const rate = ratingServer({ delay: 0 }); rate.own('XP-F1', 'u_ana'); rate.fulfil('XP-F1'); rate.nodes['XP-F1'] = { ...rate.nodes['XP-F1'], store: 4, rated_at: T0, owner_uid: 'u_ana' };   // no shell, no clock: the handler is called directly
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), tok = (pl) => `${b64({ alg: 'RS256' })}.${b64(pl)}.sig`;
  const get = async (t) => { const r = await rate.handler('https://fn.test/getMyRating?order_id=XP-F1', { method: 'GET', headers: { 'x-firebase-id-token': t } }); return [r.status, await r.json()]; };
  assert.deepEqual(await get(tok({ user_id: 'u_ana', customer: true, handheld: true })), [403, { ok: false, error: 'not_allowed' }], '🔴 R2-4: a handheld token is never a customer');
  assert.equal((await get(TOK('u_ana')))[1].rating.store, 4, 'premise: shown to its owner');
  rate.tombstone('u_ana');
  assert.deepEqual(await get(TOK('u_ana')), [403, { ok: false, error: 'not_allowed' }], '🔴 R2-4: a tombstoned caller ⇒ the generic 403');
});
test('C-2 r2 geometry: the reserved entry, «Valorar tu pedido» and «Ver tu calificación» have ONE height — whichever state lands, nothing moves', async () => {
  const { S } = await memberDelivered();
  try {
    const h = (html) => { const d = S.w.document.createElement('div'); d.className = 'mk-sheet'; d.innerHTML = html; S.q('.screen').appendChild(d); const v = S.w.getComputedStyle(d.firstElementChild).minHeight; d.remove(); return v; };
    const R = require('./capp-rate.js');
    assert.deepEqual([h(R.ctaHtml('pending')), h(R.ctaHtml('rate')), h(R.ctaHtml('rated'))], ['54px', '54px', '54px'], '🔴 R2-5: one height for every state');
  } finally { S.w.close(); }
});
test('C-2 r2 re-read: after a write the sheet and the entry show the SERVER\'s record (another device\'s comment, written meanwhile, appears) — never the local guess', async () => {
  const { S, rate, placed } = await memberDelivered();
  try {
    await until(() => S.q('.mk-sheet .rate-cta') && S.q('.mk-sheet .rate-cta').style.visibility !== 'hidden');
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    rate.nodes[placed.order_id] = { ...rate.nodes[placed.order_id], comment: 'Desde la otra app', rated_at: T0, owner_uid: 'u_ana' };   // another device, meanwhile
    S.click('#layer [data-act="rate-star"][data-val="4"]'); await flush();
    S.click('#layer [data-act="rate-send"]'); await until(() => !S.q('#layer .rate'));
    S.click('.mk-sheet .rate-cta'); await until(() => S.q('#layer .rate'));
    assert.equal(S.q('#rate-comment').value, 'Desde la otra app', '🔴 R2-6: the server\'s record (re-read), not the local merge');
    assert.equal(S.qa('#layer .stars button.on').length, 4);
  } finally { S.w.close(); }
});
// ── C-5 r2 / C-2 (Codex C-5 r1): the help and rating sheets are CONTAINED modals ──
const key = (S, k, shift = false) => S.w.document.dispatchEvent(new S.w.KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true }));
function trapCells(S, label) {
  const scr = S.q('.app > .screen'); assert.ok(scr.hasAttribute('inert') && scr.getAttribute('aria-hidden') === 'true', `🔴 MD-1 ${label}: the screen behind is inert`);
  const f = S.qa('#layer button:not([disabled]),#layer textarea:not([disabled])'), first = f[0], last = f[f.length - 1];
  last.focus(); key(S, 'Tab'); assert.equal(S.w.document.activeElement, first, `🔴 MD-2 ${label}: Tab from the last control wraps to the first`);
  S.q('#layer h2').focus(); key(S, 'Tab', true); assert.equal(S.w.document.activeElement, last, `🔴 MD-2 ${label}: Shift+Tab from the heading wraps to the last`);
  S.q('.app > .screen button') && S.q('.app > .screen button').focus(); key(S, 'Tab');
  assert.ok(S.q('#layer').contains(S.w.document.activeElement), `🔴 MD-2 ${label}: focus outside ⇒ Tab brings it in`);
}
test('C-5 r2 help sheet: contained (the screen inert, Tab cycles inside) and EVERY close — scrim, Escape, the WhatsApp jump — gives focus back to «Ayuda»', async () => {
  const { S } = await helpOrder();
  try {
    const opener = () => S.q('[data-act="order-help"]');
    for (const [how, close] of [['scrim', () => S.click('#layer .scrim[data-act="help-close"]')], ['Escape', () => key(S, 'Escape')], ['WhatsApp', () => S.click('#layer [data-act="help-wa"]')]]) {
      opener().focus(); S.click(opener()); await flush();
      trapCells(S, `help/${how}`);
      close(); await flush();
      assert.equal(S.q('#layer .helpsheet'), null, `closed by ${how}`);
      assert.ok(!S.q('.app > .screen').hasAttribute('inert'), `🔴 MD-1 help/${how}: the screen live again`);
      assert.equal(S.w.document.activeElement, opener(), `🔴 MD-3 help/${how}: focus back on «Ayuda»`);
    }
    opener().blur(); assert.notEqual(S.w.document.activeElement, opener(), 'premise: nothing focused'); S.click(opener()); await flush(); key(S, 'Escape'); await flush();   // a click that did not focus it (Safari)
    assert.equal(S.w.document.activeElement, opener(), '🔴 MD-3: the tapped control is the opener even when the click did not focus it');
  } finally { S.w.close(); }
});
test('C-5 r2 rating sheet: contained too, and «Ahora no» / Escape / «Enviar» give focus back to its entry', async () => {
  const { S } = await memberDelivered();
  try {
    await until(() => S.q('.mk-sheet .rate-cta') && S.q('.mk-sheet .rate-cta').style.visibility !== 'hidden');
    const opener = () => S.q('.mk-sheet .rate-cta');
    for (const [how, close] of [['Ahora no', () => S.click('#layer [data-act="rate-later"]')], ['Escape', () => key(S, 'Escape')]]) {
      opener().focus(); S.click(opener()); await until(() => S.q('#layer .rate'));
      trapCells(S, `rate/${how}`);
      close(); await flush();
      assert.equal(S.q('#layer .rate'), null, `closed by ${how}`); assert.equal(S.w.document.activeElement, opener(), `🔴 MD-3 rate/${how}: focus back on the entry`);
    }
    opener().focus(); S.click(opener()); await until(() => S.q('#layer .rate'));
    S.click('#layer [data-act="rate-star"][data-val="5"]'); await flush(); S.click('#layer [data-act="rate-send"]'); await until(() => !S.q('#layer .rate'));
    assert.equal(S.w.document.activeElement, opener(), '🔴 MD-3 rate/Enviar: focus back on the (re-rendered) entry');
  } finally { S.w.close(); }
});

// ── S2: the total changes after the card hold — the shell wiring (CONTRACT-sdk-customer r4 §1–§3; runtime.sdkPay, dark until D4).
// The view arrives through the strict test fake (exact key sets, the closed enum) on the projection's own node; GET / POST through a
// logged fake server. A guest has no adjust grant yet (the SDK checkout is not built) ⇒ the view only, no calls.
const PAY_EP = { getPayAdjust: '/x/ga', respondPayAdjust: '/x/ra' };
const PAY_RT = (rt) => ({ ...rt, rtdbBase: 'https://rtdb.test', sdkPay: { endpoints: PAY_EP } });
const payConsent = (outcome, o = {}) => ({ adjustment_id: 'adj-2', outcome, old_total_cents: 58500, new_total_cents: 62500, delta_cents: 4000, expires_at: T0 + 10 * 60e3, changes: [payLine('line_added', 'Agua Pura 600 ml', 4000)], ...o });
const payDec = (seq) => payView({ seq, total_cents: 52000, revision: 1, card: { brand: 'visa', last4: '4242' }, notice: { kind: 'decrease', revision: 1, old_total_cents: 58500, new_total_cents: 52000, changes: [payLine('line_unavailable', 'Pan de ajo', -6500)] } });
const payInc = (seq, outcome, v = {}, c = {}) => payView({ seq, total_cents: 58500, card: { brand: 'visa', last4: '4242' }, consent: payConsent(outcome, c), ...v });
function payServer(reply) { const log = []; return { log, fetch: async (u, i = {}) => { const e = { u, method: i.method || 'GET', auth: (i.headers && i.headers.Authorization) || null, body: i.body ? JSON.parse(i.body) : null }; log.push(e); const r = reply(e); return { ok: !!r, status: r ? 200 : 503, json: async () => r }; } }; }

test('S2 shell · guest: the projection streams beside order_tracking (its own node); A + the Pago block in place; C read-only (no grant ⇒ no calls); an older seq never replaces a newer view; the view is never persisted', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12', storage = memStorage(), srv = payServer(() => null);
  const S = bootShell({ storage, runtime: PAY_RT(RUNTIME), readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES, payFetch: srv.fetch }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: GEO_OK2 });
  try {
    await flush(); await placeShellCash(S); await flush();
    const pv = made.find((e) => e.url === `https://rtdb.test/order_pay_view/${TOKEN}.json`);
    assert.ok(pv, `🔴 S2-shell: the projection streams by token (${made.map((e) => e.url).join(', ')})`);
    assert.equal(S.q('.notecard'), null, 'no view yet ⇒ today\'s screen');
    pv.emit('put', '/', payDec(1)); await flush();
    assert.equal(txt(S.q('.notecard b')), 'Actualizamos tu total', '🔴 S2-shell-A: the decrease notice in place');
    assert.equal(txt(S.q('.payline .mute')), 'Se cobra al recibir tu pedido.', '🔴 S2-shell: the Pago rows in «Pago y entrega»');
    pv.emit('put', '/', payInc(3, 'pending')); await flush();
    const sh = S.q('#layer .errsheet h2');
    assert.equal(txt(sh), 'X Pizza cambió tu pedido', '🔴 S2-shell-C: the consent sheet, the restaurant from the directory');
    assert.equal(S.q('#layer [data-act="adj-accept"]'), null, '🔴 S2-shell-C: a guest without a grant answers nothing (read-only)');
    pv.emit('put', '/', payDec(2)); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), 'X Pizza cambió tu pedido', '🔴 S2-shell-seq: an older seq never replaces the newer view');
    assert.equal(srv.log.length, 0, '🔴 S2-shell: no GET / POST without authority');
    const tr = made.find((e) => e.url === `https://rtdb.test/order_tracking/${TOKEN}.json`); tr.emit('put', '/', trackingRecordOf(TOKEN)); tr.emit('put', '/status', 'preparing'); await flush();   // a live change re-saves the device record
    const rec = JSON.parse(recOf(storage.getItem('capp:active_order')) || 'null');
    assert.ok(rec && rec.order && !('payAdj' in rec.order) && rec.order.pay === 'cash', '🔴 S2-shell: the projection is never written to the device record (the tender is)');
  } finally { S.w.close(); }
});

test('S2 shell · dark: runtime.sdkPay absent ⇒ no projection stream, no notice, today\'s Pago rows', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12';
  const S = bootShell({ runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: GEO_OK2 });
  try {
    await flush(); await placeShellCash(S); await flush();
    assert.deepEqual(made.map((e) => e.url), [`https://rtdb.test/order_tracking/${TOKEN}.json`], '🔴 S2-dark-shell: ONE stream, no projection');
  } finally { S.w.close(); }
});

const ACTIVE_REC = (TOKEN, placedAt) => JSON.stringify({ v: 1, exp: placedAt + 24 * 3600e3, order: { rid: 'x_pizza', order_id: 'XP-9', token: TOKEN, mode: 'delivery', status: 'new', owner: 'u:u_ana', placedAt, storeName: 'X. Pizza', branch: '', storeAddr: '',
  lines: [{ n: 1, name: 'Carnivora', extras: '', total: 340, dish_id: null }], fee: 45, tip: 20, total: 405, pay: 'online', addr: 'Col. Trejo', details: '', notes: '', whenText: 'Lo antes posible', phoneText: '', display_number: null, windowText: null, driver: null, stacked: false, doneAt: null, offerDone: true } });
// wrapper: no injected payFetch — the production path, the page's SherpaClient present before mount (sherpa-client.js loads first)
function payMember({ reply, rt = {}, wrapper = false, fbOpts = {} }) {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12', srv = payServer(reply), fb = fakeFirebase({ persisted: 'u_ana', ...fbOpts }), via = [];
  const storage = owned({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }), 'capp:member_profile': JSON.stringify(ANA_PROF), 'capp:active_order': ACTIVE_REC(TOKEN, T0) }, 'u:u_ana');
  const preMount = wrapper ? (w) => { w.SherpaClient = { fetch: (u, i) => { via.push(String(u)); return srv.fetch(u, i); } }; } : null;
  const S = routeShell('/r/x_pizza/pago', { auth: 'unresolved', storage, preMount, runtime: { ...PAY_RT(SU_RUNTIME), ...rt }, readPublic: async () => ({ ok: false }), mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch, EventSource: ES, ...(wrapper ? {} : { payFetch: srv.fetch }) } });
  return { S, srv, made, TOKEN, via, fb };
}

test('S2 shell · member, the production path (no injected payFetch): getPayAdjust and respondPayAdjust go through SherpaClient.fetch (pselfupdate-wrapper-lint)', async () => {
  const exp = T0 + 10 * 60e3;
  const { S, srv, made, TOKEN, via } = payMember({ wrapper: true, reply: (e) => e.method === 'GET' ? { view: payInc(2, 'pending'), server_now: exp - 120000 } : { outcome: 'action_required', view: payInc(3, 'action_required'), server_now: exp - 100000 } });
  try {
    await until(() => S.ui.state.member && made.some((e) => e.url.includes('/order_pay_view/'))); await flush();
    made.find((e) => e.url === `https://rtdb.test/order_pay_view/${TOKEN}.json`).emit('put', '/', payInc(2, 'pending'));
    await until(() => srv.log.length >= 1); await flush();
    assert.deepEqual(via, ['/x/ga?order_id=XP-9'], `🔴 S2-shell-wrap: getPayAdjust through SherpaClient.fetch (${JSON.stringify(via)})`);
    S.click('#layer [data-act="adj-accept"]'); await until(() => srv.log.length >= 2); await flush();
    assert.deepEqual(via, ['/x/ga?order_id=XP-9', '/x/ra'], '🔴 S2-shell-wrap: respondPayAdjust through SherpaClient.fetch');
  } finally { S.w.close(); }
});

test('S2 shell · member: C anchors its countdown on the GET\'s server_now (Bearer); «Aceptar» POSTs {order_id, adjustment_id, accept} ⇒ the reply\'s view (E with the well); the stream\'s accepted ⇒ D', async () => {
  const exp = T0 + 10 * 60e3;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => e.method === 'GET' ? { view: payInc(2, 'pending'), server_now: exp - 120000 } : { outcome: 'action_required', view: payInc(3, 'action_required'), server_now: exp - 100000 } });
  try {
    await until(() => S.ui.state.member && made.some((e) => e.url.includes('/order_pay_view/'))); await flush();
    const pv = made.find((e) => e.url === `https://rtdb.test/order_pay_view/${TOKEN}.json`);
    pv.emit('put', '/', payInc(2, 'pending')); await until(() => srv.log.length >= 1); await flush();
    const g = srv.log[0];
    assert.ok(g && g.method === 'GET' && g.u === '/x/ga?order_id=XP-9' && /^Bearer \S+/.test(g.auth || ''), `🔴 S2-shell-GET: getPayAdjust by order with the member's token (${JSON.stringify(g)})`);
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 2 min para responder', '🔴 S2-shell-anchor: the countdown from the server\'s clock, not the device\'s');
    S.click('#layer [data-act="adj-accept"]'); await until(() => srv.log.length >= 2); await flush();
    const p = srv.log[1];
    assert.ok(p && p.method === 'POST' && p.u === '/x/ra' && /^Bearer /.test(p.auth || ''), '🔴 S2-shell-POST: respondPayAdjust with the member\'s token');
    assert.deepEqual(p && p.body, { order_id: 'XP-9', adjustment_id: 'adj-2', accept: true }, '🔴 S2-shell-POST: exactly the contract\'s body (the customer supplies only accept)');
    assert.ok(S.q('#layer .ring') && S.q('#layer #adj-3ds'), '🔴 S2-shell-E: the reply\'s view ⇒ E with the challenge well');
    pv.emit('put', '/', payInc(4, 'accepted', { total_cents: 62500, revision: 1 })); await flush();
    assert.equal(S.q('#layer .errsheet'), null, 'D has no sheet');
    assert.match(txt(S.q('.mk-status, .statusrow .ssub')) || '', /^Nuevo total aceptado · /, '🔴 S2-shell-D: the status line leads');
  } finally { S.w.close(); }
});

test('S2 shell · member: «Más información» opens B over C and «Entendido» returns to C; G\'s «Mantener mi pedido» calls nothing and lands on F', async () => {
  const { S, srv, made, TOKEN } = payMember({ reply: () => null });
  try {
    await until(() => S.ui.state.member && made.some((e) => e.url.includes('/order_pay_view/'))); await flush();
    const pv = made.find((e) => e.url === `https://rtdb.test/order_pay_view/${TOKEN}.json`);
    pv.emit('put', '/', payInc(2, 'pending')); await flush();
    S.click('#layer [data-act="adj-more"]'); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), '¿Cómo funciona el cobro?', '🔴 S2-shell-B: help over C');
    S.click('#layer button[data-act="adj-ok"]'); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), 'X. Pizza cambió tu pedido', '🔴 S2-shell-B: back to C');
    pv.emit('put', '/', payInc(3, 'declined')); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), 'No pudimos actualizar tu total', 'G');
    const calls = srv.log.filter((e) => e.method === 'POST').length;
    S.click('#layer [data-act="adj-keep"]'); await flush();
    assert.equal(srv.log.filter((e) => e.method === 'POST').length, calls, '🔴 S2-shell-G: «Mantener mi pedido» on G calls nothing (the decline is final)');
    assert.equal(S.q('#layer .errsheet'), null, 'G closed');
    assert.equal(txt(S.q('.closednote span')), 'Tu pedido sigue como estaba. Total L 585.', '🔴 S2-shell-F: G dismissed ⇒ F');
  } finally { S.w.close(); }
});

// ── Codex HIGH r1 on S2 (4cf1e229): the sheet follows the ORDER as well as the view; the anchor belongs to ONE adjustment and to the
// view it came with; §1.4's re-anchor on reconnect / visibility (and recovery from a failed first GET); entering the order screen
// reconciles; C's decline is submitted as accept:false
const payOpen = (pv) => { for (const f of pv.l.open || []) f({ type: 'open' }); };
const payPv = (made, TOKEN) => made.find((e) => e.url === `https://rtdb.test/order_pay_view/${TOKEN}.json`);
const payTr = (made, TOKEN) => made.find((e) => e.url === `https://rtdb.test/order_tracking/${TOKEN}.json`);

test('S2 shell · Codex r1 P1: the order cancelled under an open consent sheet ⇒ the sheet closes (no «Aceptar nuevo total» over «Pedido cancelado»)', async () => {
  const { S, made, TOKEN } = payMember({ reply: () => null });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await flush();
    assert.ok(S.q('#layer [data-act="adj-accept"]'), 'premise: C is open');
    const tr = payTr(made, TOKEN); tr.emit('put', '/', trackingRecordOf(TOKEN)); tr.emit('put', '/status', 'cancelled'); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Pedido cancelado', 'premise: cancelled');
    assert.equal(S.q('#layer [data-act="adj-accept"]'), null, '🔴 S2-shell-cancel: no consent action survives the cancellation');
    assert.equal(S.q('#layer .errsheet'), null, '🔴 S2-shell-cancel: the sheet closed');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #2: a new adjustment never inherits the previous one\'s (expired) anchor — B with a failed GET still shows C with its buttons', async () => {
  const exp = T0 + 10 * 60e3;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method === 'GET' && srv.log.length === 1 ? { view: payInc(2, 'pending'), server_now: exp + 1000 } : null) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await until(() => srv.log.length >= 1); await flush();
    assert.equal(txt(S.q('.closednote span')), 'Tu pedido sigue como estaba. Total L 585.', 'premise: A expired locally ⇒ F');
    payPv(made, TOKEN).emit('put', '/', payInc(3, 'pending', {}, { adjustment_id: 'adj-3' })); await until(() => srv.log.length >= 2); await flush();
    assert.ok(S.q('#layer [data-act="adj-accept"]'), '🔴 S2-shell-anchor-id: B (its GET failed) is C with its buttons, not A\'s expired F');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #3: a stale reply (an older seq) brings no timing — the countdown keeps the installed view\'s anchor', async () => {
  const exp = T0 + 10 * 60e3;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method === 'GET' ? { view: payInc(5, 'pending'), server_now: exp - 60000 } : { outcome: 'pending', view: payInc(2, 'pending'), server_now: exp - 660000 }) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(5, 'pending')); await until(() => srv.log.length >= 1); await flush();
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 1 min para responder', 'premise: anchored at 60 s');
    S.click('#layer [data-act="adj-accept"]'); await until(() => srv.log.length >= 2); await flush();
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 1 min para responder', '🔴 S2-shell-stale: the stale reply\'s server_now never re-anchors');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #4: §1.4 re-anchor — a stream reconnect and the app becoming visible each GET again; a failed first GET is recovered', async () => {
  const exp = T0 + 10 * 60e3; let n = 0;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method === 'GET' ? (++n === 1 ? null : { view: payInc(2, 'pending'), server_now: exp - 120000 }) : null) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    const pv = payPv(made, TOKEN);
    pv.emit('put', '/', payInc(2, 'pending')); await until(() => srv.log.length >= 1); await flush();
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 3 min para responder', 'premise: the first GET failed ⇒ no anchor yet');
    payOpen(pv); await until(() => srv.log.length >= 2).catch(() => {}); await flush();
    assert.equal(srv.log.filter((e) => e.method === 'GET').length, 2, '🔴 S2-shell-reanchor: a stream (re)open GETs again');
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 2 min para responder', '🔴 S2-shell-reanchor: the failed first GET is recovered');
    S.w.document.dispatchEvent(new S.w.Event('visibilitychange')); await until(() => srv.log.length >= 3).catch(() => {}); await flush();
    assert.equal(srv.log.filter((e) => e.method === 'GET').length, 3, '🔴 S2-shell-reanchor: becoming visible GETs again');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #5: a pending consent that arrived while away is shown on ENTERING the order screen', async () => {
  const { S, made, TOKEN } = payMember({ reply: () => null });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    S.click('.tabbar [data-tab="home"]'); await flush();
    assert.notEqual(S.ui.state.tab, 'order', 'premise: away from the order screen');
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await flush();
    assert.equal(S.q('#layer .errsheet'), null, 'no sheet over another screen');
    S.ui.nav.go({ name: 'order' }); await flush();
    assert.ok(S.q('#layer [data-act="adj-accept"]'), '🔴 S2-shell-enter: entering the order screen opens C');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #7: C\'s «Mantener mi pedido» is submitted as accept:false', async () => {
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method === 'POST' ? { outcome: 'kept', view: payInc(3, 'kept'), server_now: T0 } : null) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await flush();
    S.click('#layer [data-act="adj-keep"]'); await until(() => srv.log.some((e) => e.method === 'POST')); await flush();
    assert.deepEqual(srv.log.find((e) => e.method === 'POST').body, { order_id: 'XP-9', adjustment_id: 'adj-2', accept: false }, '🔴 S2-shell-keep: C\'s decline is accept:false');
    assert.equal(txt(S.q('.closednote span')), 'Tu pedido sigue como estaba. Total L 585.', 'the reply\'s kept ⇒ F');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #5: a pending consent that arrived under another sheet (Ayuda) opens C when that sheet closes', async () => {
  const { S, made, TOKEN } = payMember({ reply: () => null, rt: { supportWhatsapp: '50496112080' } });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    S.click('[data-act="order-help"]'); await flush();
    assert.ok(S.q('#layer .helpsheet'), 'premise: the help sheet is open');
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await flush();
    assert.ok(S.q('#layer .helpsheet') && !S.q('#layer [data-act="adj-accept"]'), 'C never covers the open help sheet');
    S.click('#layer [data-act="help-close"]'); await flush();
    assert.ok(S.q('#layer [data-act="adj-accept"]'), '🔴 S2-shell-modal: C opens once the other sheet closes');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r1 #3 (GET): a stale GET reply (an older seq) brings no timing either', async () => {
  const exp = T0 + 10 * 60e3; let n = 0;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method === 'GET' ? (++n === 1 ? { view: payInc(5, 'pending'), server_now: exp - 60000 } : { view: payInc(2, 'pending'), server_now: exp - 660000 }) : null) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(5, 'pending')); await until(() => srv.log.length >= 1); await flush();
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 1 min para responder', 'premise: anchored at 60 s');
    S.w.document.dispatchEvent(new S.w.Event('visibilitychange')); await until(() => srv.log.length >= 2); await flush();
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 1 min para responder', '🔴 S2-shell-stale-get: the stale GET\'s server_now never re-anchors');
  } finally { S.w.close(); }
});

test('harness (2e: test 35 flaky under load): a paint frame the shell requests runs BEFORE any timer — the home list is drawn by the time a fixed flush ends, at any load', async () => {
  const S = bootShell();
  try {
    const order = []; S.w.requestAnimationFrame(() => order.push('frame')); setTimeout(() => order.push('timer'), 0);
    await flush();
    assert.deepEqual(order, ['frame', 'timer'], '🔴 HARNESS-frame: the frame lands in the microtask drain, before a 0 ms timer');
    assert.ok(S.q('.rlist .rcard[data-rid="x_pizza"]'), 'the list is painted after one flush');
  } finally { S.w.close(); }
});

// ── Codex narrow r2 on S2 (4cf1e229..26f43ac9) ──
test('S2 shell · Codex r2 #1: a newer adjustment arriving while the older one\'s GET is in flight is refreshed once that GET ends (never left unanchored)', async () => {
  const exp = T0 + 10 * 60e3; let releaseA = null; let n = 0;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method !== 'GET' ? null : ++n === 1 ? new Promise((r) => { releaseA = () => r({ view: payInc(2, 'pending'), server_now: exp - 170000 }); }) : { view: payInc(3, 'pending', {}, { adjustment_id: 'adj-3' }), server_now: exp - 100000 }) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await until(() => srv.log.length >= 1); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(3, 'pending', {}, { adjustment_id: 'adj-3' })); await flush();
    assert.equal(srv.log.length, 1, 'premise: A\'s GET still in flight (one at a time)');
    releaseA(); await until(() => srv.log.length >= 2).catch(() => {}); await flush();
    assert.equal(srv.log.filter((e) => e.method === 'GET').length, 2, '🔴 S2-shell-queued: B\'s refresh runs once A\'s GET ends');
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 2 min para responder', '🔴 S2-shell-queued: B is anchored on its own GET');
  } finally { S.w.close(); }
});

test('S2 shell · Codex r2 #3: resuming the order screen with the stream alive GETs again and re-anchors (§1.4)', async () => {
  const exp = T0 + 10 * 60e3; let n = 0;
  const { S, srv, made, TOKEN } = payMember({ reply: (e) => (e.method === 'GET' ? { view: payInc(2, 'pending'), server_now: ++n === 1 ? exp - 170000 : exp - 50000 } : null) });
  try {
    await until(() => S.ui.state.member && payPv(made, TOKEN)); await flush();
    payPv(made, TOKEN).emit('put', '/', payInc(2, 'pending')); await until(() => srv.log.length >= 1); await flush();
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 3 min para responder', 'premise: the first anchor');
    S.click('.tabbar [data-tab="home"]'); await flush();
    assert.ok(!payPv(made, TOKEN).closed, 'premise: the stream stays alive off the order screen');
    S.ui.nav.go({ name: 'order' }); await until(() => srv.log.length >= 2).catch(() => {}); await flush();
    assert.equal(srv.log.filter((e) => e.method === 'GET').length, 2, '🔴 S2-shell-resume: resuming GETs again');
    assert.equal(txt(S.q('#layer .cdown')), 'Tenés 1 min para responder', '🔴 S2-shell-resume: the countdown re-anchored');
  } finally { S.w.close(); }
});

test('harness · REAL frames (advisor 11-08): with jsdom\'s own timer-driven requestAnimationFrame, the home list paints and a tap opens the store — awaited on the paint itself (a MutationObserver), never a sleep', async () => {
  const S = bootShell({ realFrames: true });
  try {
    assert.equal(S.w.requestAnimationFrame.toString().includes('queueMicrotask'), false, '🔴 HARNESS-real: this cell runs jsdom\'s own frames');
    const painted = (sel) => new Promise((res) => { if (S.q(sel)) return res(); const mo = new S.w.MutationObserver(() => { if (S.q(sel)) { mo.disconnect(); res(); } }); mo.observe(S.w.document, { subtree: true, childList: true }); });
    await painted('.rlist .rcard[data-rid="x_pizza"]');
    S.click('.rlist .rcard[data-rid="x_pizza"]');
    await new Promise((res) => { const chk = () => (S.ui.store() ? res() : S.w.requestAnimationFrame(chk)); chk(); });
    assert.ok(S.ui.store(), '🔴 HARNESS-real: the store opened under real frame timing');
  } finally { S.w.close(); }
});

test('S2-checkout 8 (v7): an order placed with the in-app card shows its card in «Pago y entrega» — «Pago · Visa ···· 4242», the Total, «Se cobra al recibir tu pedido.» — before any adjustment projection exists', async () => {
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12', fb = fakeFirebase({ persisted: 'u_ana' });
  const rec = JSON.parse(ACTIVE_REC(TOKEN, T0)); rec.order.sdkCard = { brand: 'visa', last4: '4242' };
  const storage = owned({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }), 'capp:member_profile': JSON.stringify(ANA_PROF), 'capp:active_order': JSON.stringify(rec) }, 'u:u_ana');
  const S = routeShell('/r/x_pizza/pago', { auth: 'unresolved', storage, runtime: PAY_RT(SU_RUNTIME), readPublic: async () => ({ ok: false }), mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch, EventSource: ES, payFetch: payServer(() => null).fetch } });
  try {
    await until(() => S.ui.state.member && made.some((e) => e.url.includes('/order_pay_view/'))); await flush();
    const rows = S.qa('.receipt2 .rrow').map((r) => txt(r));
    assert.ok(rows.includes('Pago Visa ···· 4242') && rows.includes('Total L 405'), `🔴 SDK8: the card + Total rows (${rows.join(' | ')})`);
    assert.equal(txt(S.q('.receipt2 .payline .mute')), 'Se cobra al recibir tu pedido.', '🔴 SDK8: the charge line');
    assert.ok(!rows.some((r) => /Pagado en línea|Confirmado/.test(r)), '🔴 SDK8: never «Pagado en línea / Confirmado» for a held card');
  } finally { S.w.close(); }
});

// ── S3 (D4c-grill/item-s1/S3-DESIGN.md D2; OWNER-APPROVED MOCKUP-item-s3-refusals.html frame A2): «Recargar» (the A1 sheet) asks the
//    SHELL for the fresh menu — a revalidation through the menu cache — and adopts it through the existing adoption (adoptInto: the
//    mount rebuilt, the IN-MEMORY cart carried); the store opens with its cart sheet, which discloses what no longer exists with the
//    existing copy «1 plato ya no está disponible». Nothing was sent or charged. ──
test('S3 A2: «Recargar» re-fetches the menu, adopts it, and opens the cart with «1 plato ya no está disponible»', async () => {
  let refuse = false, hold = false;
  const apiFetch = (u, i) => (u.startsWith('/x/q') ? (refuse ? Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: false, error: 'menu_changed' }) }) : quoteOk(u, i)) : new Promise(() => {}));
  const S = bootShell({ apiFetch, envelope: (rid) => (hold && rid === 'x_pizza' ? 'hold' : 'ok') }); await flush(); await flush();
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
  const ui0 = S.ui.store().ui; const m = ui0.menu;
  const [plain, victim] = m.dishes.filter((d) => !d.launcher && !d.variantOf && !m.pickupOnlyCats.has(String(d.cat)));
  ui0.cart.inc(plain.key); ui0.cart.inc(victim.key); ui0.render(); S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
  assert.equal(ui0.state.screen, 'checkout', 'premise: the checkout is mounted');
  refuse = true; hold = true;
  S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
  assert.equal(S.q('#layer .errsheet h2') && S.q('#layer .errsheet h2').textContent, 'El menú se actualizó, recargá el menú', 'premise: the A1 sheet');
  const calls = S.envCalls.length;
  S.click('#layer [data-act="menu-reload"]'); await flush();
  assert.ok(S.envCalls.length > calls && S.pend.x_pizza && S.pend.x_pizza.length, '🔴 «Recargar» asks the menu cache for the fresh menu (S3-CAPP-A2-FETCH)');
  const fresh = J(PROV.x_pizza.envelope); fresh.menu.dishes = fresh.menu.dishes.filter((d) => d.name !== victim.name);
  refuse = false; S.release('x_pizza', fresh); await flush(); await flush();
  const ui1 = S.ui.store().ui;
  assert.notEqual(ui1, ui0, '🔴 the fresh menu is ADOPTED (S3-CAPP-A2-ADOPT)');
  assert.deepEqual([ui1.state.screen, ui1.state.layerKind], ['store', 'cart'], '🔴 the store opens with its cart sheet (S3-CAPP-A2-CART)');
  assert.ok(txt(S.q('#layer .cartnote')).includes('1 plato ya no está disponible'), `🔴 the existing disclosure (S3-CAPP-A2-NOTE): ${txt(S.q('#layer .cartnote'))}`);
  assert.deepEqual(J(ui1.cart.lines()).map((l) => l.key), [plain.key], 'the vanished dish is dropped; the rest is carried');
});

// ── C-1a (PLAN-capp-c1-build r0, APPROVED 11-13; D-3 r3 frames 9.1 / 9.4): the store's published rating rides the DIRECTORY (directory-2
// `ratings`), from the REAL chain: rating nodes by the real updaters (fulfilmentUpdater → v2Updater) → the real S-B projection
// (buildPublicStats) → the real directory allowlist (ratingsOf), placed in the real ENTRY_FIELDS order over the pinned 5f entry ──
const DIRM = FN_REQ('./directory/directory.js'), AGG = FN_REQ('./ratings/aggregate.js'), RV2 = FN_REQ('./ratings/rating-v2.js');
const DAY = 86400e3;
function c1Stats(rid, { stars = [], firstServedAt = null } = {}) {
  const nodes = stars.map((s, i) => { const o = {}; const n = RV2.fulfilmentUpdater({ restaurantId: rid, fulfilledAt: T0 - 5 * DAY + i }, o)(null); return RV2.v2Updater({ fields: { store: s }, uid: 'u' + i, now: T0 - 4 * DAY + i }, o)(n); });
  return AGG.buildPublicStats({ rid, nowMs: T0, orders: [], ratings: nodes, priceOf: () => null, firstServedAt });
}
// a directory-2 body: the pinned complete generation, every entry rebuilt in the real ENTRY_FIELDS order with `ratings` = ratingsOf(stats)
function c1Body(statsBy) {
  const b = J(SC.complete.body); b.representation_version = DIRM.REPRESENTATION_VERSION;
  b.restaurants = b.restaurants.map((e) => Object.fromEntries(DIRM.ENTRY_FIELDS.map((k) => [k, k === 'ratings' ? DIRM.ratingsOf(statsBy[e.restaurant_id] || null) : (e[k] === undefined ? null : e[k])])));
  return b;
}
const c1Resp = (statsBy) => ({ status: 200, body: c1Body(statsBy), etag: '"c1-' + Object.keys(statsBy).join('-') + '"' });
const TEN = [5, 5, 5, 5, 5, 4, 5, 5, 4, 5];   // 10 live ratings ⇒ avg 4.8
const RATED = () => ({ x_pizza: c1Stats('x_pizza', { stars: TEN }), la_musa: c1Stats('la_musa', { stars: [5, 4], firstServedAt: T0 - 10 * DAY }) });
test('C-1a premise: the real chain publishes x_pizza «4.8 (10)» and la_musa NEW (2 ratings, first served 10 days ago); the body carries the real directory-2 schema', () => {
  const b = c1Body(RATED());
  assert.deepEqual(b.restaurants[0].ratings, { rating_avg: 4.8, rating_count: 10 }, 'x_pizza: ≥ 10 ⇒ avg + count');
  assert.deepEqual(Object.keys(b.restaurants[1].ratings), ['new_until'], 'la_musa: below 10 ⇒ only new_until');
  assert.deepEqual(Object.keys(b.restaurants[0]), DIRM.ENTRY_FIELDS, 'the real entry schema');
});
const ratingText = (el) => (el ? txt(el).replace(/\s+/g, '') : null);
test('C-1a T1 (frame 9.1 phone + 9.4): «★ 4,8 (10)» is the FIRST store fact and the FIRST item of an open home card\'s meta, then «·»', async () => {
  const S = bootShell({ dirScript: [c1Resp(RATED())] }); await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); await flush();
  try {
    const meta = S.q('.rlist .rcard[data-rid="x_pizza"] .meta');
    assert.ok(meta.firstElementChild && meta.firstElementChild.classList.contains('rating'), '🔴 C1-T1: the card meta starts with the rating');
    assert.equal(ratingText(meta.firstElementChild), '4,8(10)', '🔴 C1-T1: comma decimal, exact count');
    assert.equal(txt(meta.firstElementChild.nextElementSibling), '·', 'then the separator');
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const f = S.q('.info .facts');
    assert.ok(f.firstElementChild && f.firstElementChild.classList.contains('rating'), '🔴 C1-T1: the store facts start with the rating');
    assert.equal(ratingText(f.firstElementChild), '4,8(10)'); assert.equal(txt(f.firstElementChild.nextElementSibling), '·');
  } finally { S.w.close(); }
});
test('C-1a T1 desk (frame 9.1 desktop): the rating is the first desk fact', async () => {
  const S = bootShell({ media: fakeMedia(true), dirScript: [c1Resp(RATED())] }); await flush(); await flush();
  try {
    S.click('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"]'); await flush();
    const f = S.q('.sinfo .facts');
    assert.ok(f && f.firstElementChild && f.firstElementChild.classList.contains('rating'), '🔴 C1-T1-desk: the first desk fact');
    assert.equal(ratingText(f.firstElementChild), '4,8(10)');
  } finally { S.w.close(); }
});
test('C-1a T2 (frame 9.1 phone right): below 10 ratings within 60 days of first serving ⇒ «Nuevo en Sherpa», no number; after 60 days ⇒ nothing at all', async () => {
  const S = bootShell({ dirScript: [c1Resp(RATED())] }); await until(() => S.q('.rlist .rcard[data-rid="la_musa"]')); await flush();
  try {
    const meta = S.q('.rlist .rcard[data-rid="la_musa"] .meta');
    assert.equal(meta && meta.firstElementChild && txt(meta.firstElementChild), 'Nuevo en Sherpa', '🔴 C1-T2: the pill first');
    assert.ok(meta.firstElementChild.classList.contains('new') && !S.q('.rlist .rcard[data-rid="la_musa"] .rating'), '🔴 C1-T2: no number, no star');
  } finally { S.w.close(); }
  const old = { x_pizza: c1Stats('x_pizza', { stars: [5] }), la_musa: c1Stats('la_musa', { stars: [5, 4], firstServedAt: T0 - 61 * DAY }) };
  const O = bootShell({ dirScript: [c1Resp(old)] }); await until(() => O.q('.rlist .rcard[data-rid="la_musa"]')); await flush();
  try {
    for (const rid of ['x_pizza', 'la_musa']) {
      const card = O.q(`.rlist .rcard[data-rid="${rid}"]`);
      assert.equal(card.querySelector('.rating, .pill.new'), null, `🔴 C1-T2: ${rid} — nothing (no pill, no empty slot)`);
      assert.ok(!/^·/.test(txt(card.querySelector('.meta'))), `${rid}: no dangling separator`);
    }
  } finally { O.w.close(); }
});
test('C-1a T3 (no pop-in): Home visible with a stored body WITHOUT ratings → the revalidation brings ratings ⇒ the visible cards are unchanged; the next Home entry adopts them', async () => {
  const st = memStorage({ 'capp:directory': JSON.stringify({ v: 1, body: SC.complete.body, etag: SC.complete.headers.ETag, fetched_at: T0 - 60e3 }) });
  const S = bootShell({ storage: st, dirScript: [c1Resp(RATED())] });
  try {
    await flush(); await flush(); await flush();
    assert.ok(S.dirCalls.length >= 1, 'premise: revalidated');
    assert.equal(S.q('.rlist .rcard .rating, .rlist .rcard .pill.new'), null, '🔴 C1-T3: no rating inserted into the visible list');
    S.click('.tabbar [data-tab="search"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush();
    assert.equal(ratingText(S.q('.rlist .rcard[data-rid="x_pizza"] .meta .rating')), '4,8(10)', '🔴 C1-T3: adopted on the next Home entry');
  } finally { S.w.close(); }
});
test('C-1a T5: a degraded / absent `ratings` (null) ⇒ no rating, no pill; the list renders and enters as today', async () => {
  const S = bootShell({ dirScript: [c1Resp({})] }); await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); await flush();
  try {
    assert.equal(S.q('.rcard .rating, .rcard .pill.new'), null, '🔴 C1-T5: nothing drawn');
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); assert.equal(S.q('.info .facts .rating, .info .facts .pill.new'), null, '🔴 C1-T5: the store neither');
  } finally { S.w.close(); }
});
test('C-1a T6 share (frame 9.1): Web Share with the store\'s URL; no Web Share ⇒ the clipboard + «Enlace copiado»; neither ⇒ no share button', async () => {
  const shared = [];
  const S = bootShell({ dirScript: [c1Resp(RATED())], preMount: (w) => { w.navigator.share = async (d) => { shared.push(d); }; } });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    S.click('.store-nav [data-act="share"]'); await flush();
    assert.equal(shared.length, 1, '🔴 C1-T6: navigator.share called'); assert.match(shared[0].url, /\/r\/x_pizza$/, '🔴 C1-T6: the store URL'); assert.ok(shared[0].title, 'with its name');
  } finally { S.w.close(); }
  const copied = [];
  const C = bootShell({ dirScript: [c1Resp(RATED())], preMount: (w) => { delete w.navigator.share; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t) => { copied.push(t); } }, configurable: true }); } });
  try {
    await until(() => C.q('.rlist .rcard[data-rid="x_pizza"]')); C.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    C.click('.store-nav [data-act="share"]'); await flush(); await flush();
    assert.equal(copied.length, 1, '🔴 C1-T6: copied'); assert.match(copied[0], /\/r\/x_pizza$/); assert.equal(txt(C.q('#toast')), 'Enlace copiado', '🔴 C1-T6: «Enlace copiado»');
  } finally { C.w.close(); }
  const N = bootShell({ dirScript: [c1Resp(RATED())], preMount: (w) => { delete w.navigator.share; Object.defineProperty(w.navigator, 'clipboard', { value: undefined, configurable: true }); } });
  try { await until(() => N.q('.rlist .rcard[data-rid="x_pizza"]')); N.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); assert.equal(N.q('[data-act="share"]'), null, '🔴 C1-T6: no API ⇒ no button'); } finally { N.w.close(); }
});
test('C-1a T7 (owner 11-01 «heart shown to guests → sign-in»): a GUEST\'s heart opens the sign-in (ctx favorites), no request; a member\'s heart slot is RESERVED (hidden) until C-1b; unresolved ⇒ reserved', async () => {
  const G = bootShell({ auth: 'guest', dirScript: [c1Resp(RATED())] });
  try {
    await until(() => G.q('.rlist .rcard[data-rid="x_pizza"]')); G.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const h = G.q('.store-nav [data-act="fav"]');
    assert.ok(h && !/visibility/.test(h.getAttribute('style') || '') && h.getAttribute('aria-label') === 'Guardar en favoritos', '🔴 C1-T7: the guest sees the heart');
    const ev0 = G.events.length; G.click(h); await flush();
    assert.deepEqual(G.events.slice(ev0).filter(([n]) => n === 'signin').map(([, d]) => d.ctx), ['favorites'], '🔴 C1-T7: the heart ⇒ the sign-in');
  } finally { G.w.close(); }
  for (const auth of ['unresolved', 'member']) {   // the harness's 'member' here is not ADMITTED (no usable token) ⇒ unresolved too; an admitted member's live heart is C-1b F4
    const M = bootShell({ auth, dirScript: [c1Resp(RATED())] });
    try {
      await until(() => M.q('.rlist .rcard[data-rid="x_pizza"]')); M.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
      const h = M.q('.store-nav [data-act="fav"]');
      assert.ok(h && /visibility:hidden/.test(h.getAttribute('style') || '') && h.getAttribute('aria-hidden') === 'true', `🔴 C1-T7: ${auth} (not admitted) ⇒ the slot reserved, hidden`);
    } finally { M.w.close(); }
  }
});
test('C-1a T4 (advisor 11-13): the store\'s rating is FIXED per mount — a directory revalidation that lands DURING the store visit changes nothing; the next mount adopts it', async () => {
  const B = deferred();
  const eleven = { x_pizza: c1Stats('x_pizza', { stars: [...TEN, 5] }), la_musa: c1Stats('la_musa', { stars: [5, 4], firstServedAt: T0 - 10 * DAY }) };
  const S = bootShell({ dirScript: [c1Resp(RATED()), { p: B.p }] });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); await flush();
    S.click('.tabbar [data-tab="search"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush();   // a revalidation starts (held)
    assert.ok(S.dirCalls.length >= 2, 'premise: a second directory read is in flight');
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.equal(ratingText(S.q('.info .facts .rating')), '4,8(10)', 'premise: mounted with the first body\'s rating');
    B.resolve(c1Resp(eleven)); await flush(); await flush();
    S.click('[data-act="mode"][data-val="pickup"]'); await flush(); S.click('[data-act="mode"][data-val="delivery"]'); await flush();   // the facts RE-RENDER mid-visit
    assert.equal(ratingText(S.q('.info .facts .rating')), '4,8(10)', '🔴 C1-T4: the mounted store\'s rating did not change mid-visit (even across a re-render)');
    S.click('.store-nav [data-act="back"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.equal(ratingText(S.q('.info .facts .rating')), '4,8(11)', '🔴 C1-T4: the next mount adopts it');
  } finally { S.w.close(); }
});

// ── «wake» (OWNER 11-01, DECISIONS:3308): the shell's ONE «first screen ready» (capp-splash.js signalReady) — the moment the native
// overlay fades. Fired by the first SETTLED screen (the store list from the stored body or the network, its error frame, a store);
// never by the cold «Cargando restaurantes…» line ──
const readyOf = (S) => S.w.document.documentElement.getAttribute('data-capp-ready');
test('WAKE-6: a cold boot (the directory still loading) is NOT ready; the live list painted ⇒ READY; a stored list ⇒ READY at the first paint', async () => {
  const C = bootShell({ dirScript: ['hang'] });
  try { await flush(); await flush(); assert.equal(readyOf(C), null, '🔴 WAKE-6: «Cargando…» is not the first screen'); } finally { C.w.close(); }
  const L = bootShell({}); try { await until(() => L.q('.rlist .rcard')); await flush(); assert.equal(readyOf(L), '1', '🔴 WAKE-6: the live list ⇒ READY'); } finally { L.w.close(); }
  const st = memStorage({ 'capp:directory': JSON.stringify({ v: 1, body: SC.complete.body, etag: SC.complete.headers.ETag, fetched_at: T0 - 60e3 }) });
  const P = bootShell({ storage: st, dirScript: ['hang'] });
  try { await flush(); assert.ok(P.q('.rlist .rcard'), 'premise: the stored list painted'); assert.equal(readyOf(P), '1', '🔴 WAKE-6: the stored list ⇒ READY (cached-first)'); } finally { P.w.close(); }
});
test('WAKE-6b: the directory failing (frame 7) is a settled first screen ⇒ READY (the overlay never hides the error)', async () => {
  const E = bootShell({ dirScript: ['unavailable_503'] });
  try { await until(() => E.q('[data-act="dir-retry"]')); await flush(); assert.equal(readyOf(E), '1', '🔴 WAKE-6b: the error frame ⇒ READY'); } finally { E.w.close(); }
});

// SBS asm9 D1 (16b): the DESKTOP Inicio card's meta is the frame's ONE line «● Abierto · Envío desde L 45» (D-3 r3 f1a — no closing
// time, which wrapped it onto three lines with a dangling «·»); the PHONE keeps v6's «Abierto · cierra … · Envío desde …»
test('D1 (C-6b desk, 16b): the open card meta on the desk = «Abierto · Envío desde L 45» (no «cierra»); the phone unchanged', async () => {
  const D = bootShell({ media: fakeMedia(true) });
  try {
    await until(() => D.q('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"] .meta')); await flush();
    assert.equal(txt(D.q('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"] .meta')), 'Abierto · Envío desde L 45', '🔴 D1: the desk card meta, exact to f1a');
  } finally { D.w.close(); }
  const P = bootShell({}); try { await until(() => P.q('.rlist .rcard[data-rid="x_pizza"] .meta')); await flush(); assert.ok(/cierra/.test(txt(P.q('.rlist .rcard[data-rid="x_pizza"] .meta'))), 'the phone keeps its closing time (v6)'); } finally { P.w.close(); }
});

// ── G-B (NOTE-capp-3-gaps-vs-frames; advisor 11-13: the aside's notes → the checkout's notes field): D-3 r3 frame 2a draws, in the
// desk cart aside between the lines and the card-only note, «Agregar notas al restaurante · Sin cebolla, bien cocida…» ──
test('G-B (frame 2a): the DESK aside carries «Agregar notas al restaurante» after the lines; a tap opens the checkout with its notes field OPEN and focused; the phone sheet and an empty aside carry none', async () => {
  const { S, ui } = await deskStore(true, 1);
  try {
    const row = S.q('.deskcart [data-act="cartnotes"]');
    assert.ok(row, '🔴 G-B: the aside row');
    assert.equal(txt(row), 'Agregar notas al restaurante Sin cebolla, bien cocida…', '🔴 G-B: frame 2a\'s copy');
    const kids = [...S.q('.deskcart').children], at = kids.indexOf(row), lastLine = kids.map((k, i) => (k.classList.contains('cline') && k !== row ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    assert.ok(at === lastLine + 1 && kids.slice(at + 1).some((k) => k.classList.contains('ctot')), '🔴 G-B: right after the lines, before the totals');
    S.click('.deskcart [data-act="cartnotes"]'); await flush();
    assert.equal(ui.state.screen, 'checkout', '🔴 G-B: the tap goes to the checkout');
    const notes = S.q('#f-notes');
    assert.ok(notes, '🔴 G-B: the checkout\'s notes field is OPEN (no extra «Agregar notas» tap)');
    assert.equal(S.w.document.activeElement, notes, '🔴 G-B: and focused');
  } finally { S.w.close(); }
  const P = await deskStore(false, 1);
  try { P.S.click('.cart-bar'); await flush(); assert.equal(P.S.qa('[data-act="cartnotes"]').length, 0, 'the phone sheet: no row (frame 2a is the desk)'); } finally { P.S.w.close(); }
  const E = await deskStore(true, 0);
  try { assert.equal(E.S.qa('.deskcart [data-act="cartnotes"]').length, 0, 'an empty aside: no row'); } finally { E.S.w.close(); }
});

// ── RULE 10 (advisor 11-13): a free-delivery claim needs the promo the QUOTE uses — the ONE predicate (CappShell.configFor
// promoFree) requires 5f's `basis: 'pricing'` marker. complete_writer_raw is the pinned writer's output for a promo NOT from the quote's read ──
const RAWDIR = () => ({ status: SC.complete_writer_raw.status, body: SC.complete_writer_raw.body, etag: SC.complete_writer_raw.headers.ETag });   // read inside the RULE 10 cell only
const CLAIM = /Envío gratis|envío es gratis|Gratis/;
cfTest('RULE 10: what the pinned directory writer emits for a promo without the pricing marker ⇒ ZERO free-delivery claims on Inicio and the store, guest and admitted member; the marked promo shows them', ['promo_free_counterfactual', 'complete_writer_raw'], async () => {
  const rawX = SC.complete_writer_raw.body.restaurants.find((e) => e.restaurant_id === 'x_pizza'), markX = SC.promo_free_counterfactual.body.restaurants.find((e) => e.restaurant_id === 'x_pizza');
  assert.ok(rawX.promo && rawX.promo.free_delivery === true && !('basis' in rawX.promo), 'premise: the writer\'s own promo — free_delivery, no marker');
  assert.equal(CappShell.configFor(markX, RUNTIME).promoFree, true, 'premise: the marked promo is a claim (the cell is not vacuous)');
  assert.equal(CappShell.configFor(rawX, RUNTIME).promoFree, false, '🔴 RULE 10: the raw writer promo is NOT a claim (the one predicate)');
  for (const [dir, raw] of [[RAWDIR(), true], ['promo_free_counterfactual', false]]) {
    const G = bootShell({ auth: 'guest', dirScript: [dir] });
    try {
      await until(() => G.q('.rlist .rcard[data-rid="x_pizza"]')); await flush();
      const home = G.w.document.body.textContent;
      G.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); assert.ok(G.q('.info'), 'premise: the store');
      const store = G.w.document.body.textContent;
      if (raw) assert.ok(!CLAIM.test(home) && !CLAIM.test(store), `🔴 RULE 10: the raw writer — no claim for a GUEST (Inicio + store, even hidden): ${(home + store).match(CLAIM)}`);
      else assert.ok(/Envío gratis con tu cuenta/.test(store), 'premise: the marked promo shows the guest pill');
    } finally { G.w.close(); }
    const { S } = await realAuthHome({ persisted: 'u_ana', complete: 'u_ana', prof: ANA_PROF, dirScript: [dir] });
    try {
      assert.ok(S.ui.state.member, 'premise: an admitted member');
      const home = S.w.document.body.textContent;
      S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
      const store = S.w.document.body.textContent;
      if (raw) assert.ok(!CLAIM.test(home) && !CLAIM.test(store), `🔴 RULE 10: the raw writer — no claim for a MEMBER (Inicio + store): ${(home + store).match(CLAIM)}`);
      else assert.ok(/Envío gratis/.test(home), 'premise: the marked promo shows the member\'s «Envío gratis»');
    } finally { S.w.close(); }
  }
});
test('RULE 10 bridge EXPIRY (advisor 11-13): the generator\'s «5f MARKER OVERLAY» may exist ONLY while its pinned writer is eb3d1cb9c AND that writer still emits no marker itself', () => {
  const gen = readFileSync(join(HERE, 'fixtures/s7a2/gen-directory.mjs'), 'utf8');
  if (!gen.includes('5f MARKER OVERLAY')) return;   // the bridge is gone: nothing left to expire
  // re-anchored eb6d9558 → eb3d1cb9c (advisor ruling 11-16): the deployed writer still emits no marker; the next re-pin trips this again
  assert.equal(FX.source.commit, 'eb3d1cb9c9f06491b00d73c5477865775ef7b178', '🔴 bridge EXPIRED: the generator re-pinned — drop the 5f marker overlay (the writer is the source now)');
  const rawPromos = SC.complete_writer_raw.body.restaurants.map((e) => e.promo).filter(Boolean);
  assert.ok(rawPromos.length > 0, 'premise: the raw writer emits a promo');
  assert.ok(rawPromos.every((p) => !('basis' in p)), '🔴 bridge EXPIRED: the pinned writer emits the marker itself — drop the overlay');
});

// ── G-C (NOTE-capp-3-gaps-vs-frames; advisor 11-13): the DESK filter row is the phone's set in D-3 r3 f1a's order — «Abierto ahora ·
// Pickup · Menos de 30 min» + a 4th chip whose label follows the viewer: a member's «Envío gratis» (the rule-10 predicate — never
// today), else «Envío desde L {the LOWEST priced fee}» filtering to the stores at that floor. The phone keeps v6's chips exactly ──
const chipLabels = (html) => [...dom(html).querySelectorAll('.fchip')].map((b) => b.textContent.trim());
const withFees = (fees) => { const b = J(SC.complete.body); for (const e of b.restaurants) if (fees[e.restaurant_id] !== undefined) e.fee = fees[e.restaurant_id]; return b; };
test('G-C1 (f1a): the desk guest\'s filter row — Abierto ahora · Pickup · Menos de 30 min · «Envío desde L 45» (the lowest priced fee); the phone keeps v6\'s three', () => {
  assert.deepEqual(chipLabels(CappHome.homeHtml(VM({ desk: true, auth: 'guest' }))), ['Abierto ahora', 'Pickup', 'Menos de 30 min', 'Envío desde L 45'], '🔴 G-C1: the desk row (f1a)');
  assert.deepEqual(chipLabels(CappHome.homeHtml(VM({ desk: false, auth: 'guest' }))), ['Abierto ahora', 'Pickup', 'Menos de 30 min'], 'the phone: v6 exactly (no fee chip for a guest)');
});
test('G-C2: the fee chip is COMPUTED — the lowest priced fee labels it, and pressing it keeps only the stores at that floor; no priced fee ⇒ no chip', () => {
  const rows = rowsOf(withFees({ la_musa: { state: 'priced', from_cents: 3500 } }));
  assert.deepEqual(chipLabels(CappHome.homeHtml(VM({ desk: true, rows }))).at(-1), 'Envío desde L 35', '🔴 G-C2: the label is the real minimum');
  const d = dom(CappHome.homeHtml(VM({ desk: true, rows, filters: new Set(['fee']) })));
  assert.equal(d.querySelector('.fchip[data-val="fee"]').getAttribute('aria-pressed'), 'true', 'premise: pressed');
  assert.deepEqual([...d.querySelectorAll('.hsec[aria-label="Todos los restaurantes"] .rcard')].map((c) => c.dataset.rid), ['la_musa'], '🔴 G-C2: only the store at the floor');
  const ph = dom(CappHome.homeHtml(VM({ desk: false, rows, filters: new Set(['fee']) })));   // pressed on the desk, then the window narrowed
  assert.deepEqual([...ph.querySelectorAll('.hsec[aria-label="Todos los restaurantes"] .rcard')].map((c) => c.dataset.rid).sort(), ['la_musa', 'x_pizza'], '🔴 G-C2: no HIDDEN filter — the phone has no fee chip, so it filters nothing there');
  const none = rowsOf(withFees({ x_pizza: { state: 'none' }, la_musa: { state: 'none' } }));
  assert.ok(!chipLabels(CappHome.homeHtml(VM({ desk: true, rows: none }))).some((l) => /Envío/.test(l)), '🔴 G-C2: no priced fee ⇒ no fee chip');
});

// ── PLAN-capp-virtual-clock r0 step 0 (advisor 11-13): P1/P2 — ONE clock in production. The shell hands its timers to the store UI
// (CappUI.mount) and the signup transport, and its now() to the signup sheet (the resend countdown) — never a second, real clock ──
function spyGlobals(seen) {
  return (w) => {
    const trap = (name, wrap) => { let v; Object.defineProperty(w, name, { configurable: true, get: () => v, set: (x) => { v = wrap(x); } }); };
    trap('CappUI', (x) => ({ ...x, mount: (d, o) => { seen.ui = o.timers; return x.mount(d, o); } }));
    trap('CappSignupApi', (x) => ({ ...x, createSignupApi: (o) => { seen.suApi = o.timers; return x.createSignupApi(o); } }));
    trap('CappSignup', (x) => ({ ...x, createSignup: (o) => { seen.suNow = o.now; seen.suTimers = o.timers; return x.createSignup(o); } }));
  };
}
test('VC-P1/P2 (production): the shell\'s ONE timers reach the store UI and the signup transport; its now() reaches the signup sheet', async () => {
  const seen = {}, mine = { setTimeout: (f, ms) => { const h = setTimeout(f, ms); if (h && h.unref) h.unref(); return h; }, clearTimeout: (h) => clearTimeout(h), setInterval: (f, ms) => { const h = setInterval(f, ms); if (h && h.unref) h.unref(); return h; }, clearInterval: (h) => clearInterval(h) };
  const myNow = () => T0, fb = fakeFirebase({});
  const S = bootShell({ runtime: SU_RUNTIME, preMount: spyGlobals(seen), mountExtra: { timers: mine, now: myNow, loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.ok(S.q('.info'), 'premise: the store mounted');
    assert.equal(seen.ui, mine, '🔴 P1: CappUI.mount gets the shell\'s timers');
    assert.equal(seen.suApi, mine, '🔴 P1: the signup transport gets the shell\'s timers');
    assert.equal(seen.suTimers, mine, 'premise: the sheet already did');
    assert.equal(seen.suNow, myNow, '🔴 P2: the signup sheet reads the shell\'s now()');
  } finally { S.w.close(); }
});
// step 0's opt-in: bootShell({ clock: true }) runs the shell on the VIRTUAL clock — the view's 120 ms settle fires at exactly +120
// virtual, whatever the machine does meanwhile (a 350 ms real stall moves nothing)
test('VC-H1 bootShell({ clock: true }): the desk→phone switch fires at EXACTLY the view\'s settle (+120 virtual ms) — a real 350 ms stall moves nothing', async () => {
  const media = fakeMedia(true), S = bootShell({ media, clock: true }), SET = require('./capp-view.js').SETTLE_MS;
  assert.equal(SET, 120, 'premise: the view settles in 120 ms');
  try {
    await flush(); assert.ok(S.q('#app').classList.contains('desk'), 'premise: the desk');
    media.set(false);
    const t0 = Date.now(); while (Date.now() - t0 < 350) { /* a real stall (load) */ }
    await flush(0);
    assert.ok(S.q('#app').classList.contains('desk'), '🔴 VC-H1: no virtual time passed ⇒ the debounce has not fired');
    await flush(SET - 1); assert.ok(S.q('#app').classList.contains('desk'), '🔴 VC-H1: settle − 1 ⇒ still the desk');
    await flush(1); assert.ok(!S.q('#app').classList.contains('desk'), '🔴 VC-H1: at the settle ⇒ the phone, exactly');
  } finally { S.w.close(); }
});
// step 9: the clock is virtual BY DEFAULT — the real-by-design names are real cells (a typo or a rename would silently move a paint-frame
// cell onto the virtual clock), those cells boot REAL, and every other cell that ran booted its shells on the virtual clock
test('VC-M the virtual clock is the default: every shell a cell boots is virtual, except the REAL_BY_DESIGN cells (each exactly one cell, booted real)', () => {
  const src = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const names = [...src.matchAll(/^test\('((?:[^'\\]|\\.)*)'/gm)].map((m) => m[1].replace(/\\(.)/g, '$1'));
  assert.deepEqual([...REAL_BY_DESIGN].filter((n) => names.filter((x) => x === n).length !== 1), [], '🔴 VC-M: a real-by-design name that is not exactly one cell');
  assert.deepEqual([...REAL_BY_DESIGN].filter((n) => RAN.has(n) && VC_BOOTED.has(n)), [], '🔴 VC-M: a real-by-design cell booted on the virtual clock');   // the cells that ran this run (a filtered run checks its own)
  assert.deepEqual([...BOOTED_REAL].filter((n) => !REAL_BY_DESIGN.has(n)), [], '🔴 VC-M: a cell booted a shell on the REAL clock');
});

// the leak hunt (advisor 11-13): a cell that leaves its shell window OPEN keeps it rendering on late responses after the cell ended
// (100 cells did — «D-2 mount» and «G7 decision 7» were seen re-rendering during later cells). Runs LAST: no earlier cell's shell
// is still open
test('VC-L no shell window outlives the cell that booted it (late responses never render into a later cell)', () => {
  const open = SHELLS.filter((x) => !x.closed).map((x) => x.cell);
  assert.ok(SHELLS.length > 0, 'premise: shells were booted');
  assert.deepEqual([...new Set(open)].filter((c) => c !== CUR), [], '🔴 VC-L: a shell left open by an earlier cell');
});

// ── PLAN-capp-dish-stats r0 (1) (advisor 11-14): getPublicMenu 1d.4 may carry `dish_stats` (3a's (3)). The fixture is 3a's REAL producer +
// serve path (fixtures/dish-stats/gen-dish-stats.mjs at feat/dish-stats-3a): the capture's 1d.4 body, the rating writers → the
// producer → withDishStats; 'plain' (no stats), 'stats_a' and 'stats_b' (a stats-ONLY change: one dish's votes) ──
const DSX = JSON.parse(readFileSync(join(HERE, 'fixtures/dish-stats/dish-stats.json'), 'utf8'));
const dsEnv = (k) => J(DSX.scenarios[k].envelope);
const plainOf = (v) => (v === undefined ? undefined : J(v));   // a model built in the jsdom window: compared as plain data (its prototypes are the window's)
const fpHex = (env) => require('./capp-checkout.js').menuFingerprint(env);
// PROVENANCE-PIN:BEGIN dish-stats
test('dish-stats fixture: produced by 3a\'s pinned commit — the contents are the pinned generation; the stats scenarios carry the producer\'s doc as served', () => {
  assert.match(DSX.source.commit, /^[0-9a-f]{40}$/, 'the producing commit');
  const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
  assert.equal(createHash('sha256').update(canon(DSX.scenarios)).digest('hex'), DSX.scenarios_sha256, '🔴 the fixture contents are the generation (a hand edit fails)');
  assert.ok(!('dish_stats' in DSX.scenarios.plain.envelope.menu) && DSX.scenarios.plain.envelope.representation_version === '1d.4', 'plain: 1d.4 without stats');
  for (const k of ['stats_a', 'stats_b']) assert.deepEqual(DSX.scenarios[k].envelope.menu.dish_stats, DSX.scenarios[k].produced, `${k}: the producer's dish_stats, served`);
});
// PROVENANCE-PIN:END dish-stats
test('dish-stats (1) F1: a stats-bearing 1d.4 envelope adapts EXACTLY like the same body without stats — plus `dishStats` (the served map, keyed by dish_id); none ⇒ an empty map', () => {
  const pick = (m) => J({ rv: m.representation_version, photos: m.photosAuthoritative, avail: m.availIdentity, dishes: m.dishes, extras: m.extras, categories: m.categories, groups: m.groups });
  const plain = CappMenu.adaptMenu(dsEnv('plain')), a = CappMenu.adaptMenu(dsEnv('stats_a'));
  assert.deepEqual(pick(a), pick(plain), 'the menu content is unchanged by the stats');
  assert.deepEqual(a.dishStats, DSX.scenarios.stats_a.envelope.menu.dish_stats, '🔴 DS-F1: the served dish_stats reach the model');
  assert.deepEqual(plain.dishStats, {}, 'no stats ⇒ an empty map (never undefined)');
  assert.ok(Object.isFrozen(a.dishStats), 'read-only like the rest of the model');
});
test('dish-stats (1) F2: the menu fingerprint is the menu CONTENT — a stats-only change keeps it; a price change moves it', async () => {
  const [p, a, b] = await Promise.all(['plain', 'stats_a', 'stats_b'].map((k) => fpHex(dsEnv(k))));
  assert.equal(a, p, '🔴 DS-F2: the stats never change the fingerprint');
  assert.equal(b, a, '🔴 DS-F2: a stats-only refresh is the SAME menu');
  const repr = dsEnv('stats_a'); repr.menu.dishes[0].price += 10;
  assert.notEqual(await fpHex(repr), a, 'premise: a price change is a different menu');
});
test('dish-stats (1) F3: a stats-only revalidation during the visit adopts NOTHING (no remount at checkout entry; the visit keeps the stats it entered with); the NEXT store entry shows the new ones', async () => {
  const S = bootShell({ envelope: 'hold', storage: memStorage(storedMenu('x_pizza', dsEnv('stats_a'))) });
  try {
    await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const ui0 = S.ui.store().ui;
    assert.deepEqual(plainOf(ui0.menu.dishStats), DSX.scenarios.stats_a.envelope.menu.dish_stats, '🔴 DS-F3: the visit\'s model carries the stats it entered with');
    S.release('x_pizza', dsEnv('stats_b')); await flush(); await flush();
    assert.equal(ui0.orderable(), true, 'premise: the fresh body verified the surface');
    const d = ui0.menu.dishes.find((x) => !x.launcher && !x.variantOf && !ui0.menu.pickupOnlyCats.has(String(x.cat)));
    S.click(`.qty-add-btn[data-id="${d.key}"]`); S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush();
    assert.equal(S.ui.store().ui, ui0, '🔴 DS-F3: no adoption at checkout entry for a stats-only change (the mount is kept)');
    assert.deepEqual(plainOf(ui0.menu.dishStats), DSX.scenarios.stats_a.envelope.menu.dish_stats, 'the visit keeps the stats it entered with');
    assert.equal(S.ui.store().ui.state.screen, 'checkout', 'premise: in the checkout of the SAME mount');
    S.w.history.back(); await until(() => S.ui.store() && S.ui.store().ui.state.screen === 'store'); await flush();   // the device Back (as the cells above)
    if (S.q('#layer [data-act="lclose"], #layer [data-act="close"]')) { S.click(S.q('#layer [data-act="lclose"], #layer [data-act="close"]')); await flush(); }
    S.click('.store-nav [data-act="back"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.deepEqual(plainOf(S.ui.store().ui.menu.dishStats), DSX.scenarios.stats_b.envelope.menu.dish_stats, '🔴 DS-F3: the next entry shows the new stats');
  } finally { S.w.close(); }
});

// ── C-DIR-1 (PLAN-capp-direcciones r0 + rulings; v6 P:2170 / :2179-2184 / :2162 / :1507 / :2264): the member's address book — 3a's getMyProfile
// (S-ADDR-1) read once after paint, cached per member; «en uso» = default_address, persisted through useMyAddress (S-ADDR-2). The pencil
// is INERT, «Agregar dirección» is v6's pin-only step. The served bodies are the REAL writer + 3a's REAL handlers (fixtures/addr) ──
// ADDR_REF (until V-10) = feat/addr-rev-3a @805a5015 (PLAN-3a-addr-rev, APPROVED 11-18): S-ADDR-1 + S-ADDR-2 on main 31f05c8a4 + the selection CAS
// (expected_rev + expected_default, 409 stale_address — the client trusts only «stale» and re-reads) — the ONE server ref
// V-10 (11-27): re-pinned to 3a's edit commit 0d09c0357 (feat/capp-v6-3a-addr on asm14: deleteMyAddress 6cf7bfe92 + editMyAddress) — the
// fixture regenerated from it; every recorded C-DIR-1 scenario is byte-identical to the 805a5015 run (only the V-10 rows are new)
// PROVENANCE-PIN:BEGIN addr
const ADX = JSON.parse(readFileSync(join(HERE, 'fixtures/addr/addr.json'), 'utf8'));
const ADDR_REF = '0d09c0357c395e39c255fbd3cb7d2c0148689d5b';
test('C-DIR-1 ADDR-PIN: the address fixture was produced by 3a\'s REAL handlers at the ONE approved server ref — every recorded blob is that ref\'s', () => {
  assert.equal(ADX.source.commit, ADDR_REF, '🔴 ADDR-PIN: the fixture was generated at the approved 3a ref');
  const files = Object.keys(ADX.source.blobs);
  assert.deepEqual(files.filter((f) => /^xpizza-functions\/(signup-platform|my-address|address-book)\.js$/.test(f)).sort(), ['xpizza-functions/address-book.js', 'xpizza-functions/my-address.js', 'xpizza-functions/signup-platform.js'], 'premise: S-ADDR-1 + S-ADDR-2 + the book module');
  for (const f of files) assert.equal(ADX.source.blobs[f], execFileSync('git', ['rev-parse', `${ADDR_REF}:${f}`], { cwd: join(HERE, '..'), encoding: 'utf8' }).trim(), `🔴 ADDR-PIN: ${f} is the ref's blob`);
});
// PROVENANCE-PIN:END addr
const AID = ADX.ids;
const MYA = refLoader(ROOT, ADDR_REF).require('xpizza-functions/my-address.js');   // V-10: 3a's REAL fieldsOk — the stub's edit rule is the handler's
// THE ADDRESS SERVER STUB (r3; PLAN-3a-addr-rev @805a5015) — never laxer than 3a's handler:
//   · getMyProfile answers the CALLER's own book (the token's uid): u_ana ⇒ the next scenario of `reads` (the last one sticks; default
//     [profile]), anyone else ⇒ the empty book;
//   · useMyAddress enforces the handler's exact body rule (EXACTLY { id, expected_rev, expected_default }, the 400 otherwise — its REAL
//     recorded body), then answers the next scenario of `uses` — consumed when the server ANSWERS (after `ugate`), so a held write lands
//     late in its real order — and ONLY when the client sent that scenario's recorded request byte for byte (else `problems` records it;
//     every cell asserts `problems` empty);
//   · ugate(body, n) ⇒ a promise the n-th write waits on, or 'OFFLINE' (the transport fails: status 0); pgate holds every read.
const ADDR_RE = /^a_[a-f0-9]{6,32}$/;
const addrBodyOk = (b) => !!b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).length === 3 && typeof b.id === 'string' && ADDR_RE.test(b.id)
  && Number.isSafeInteger(b.expected_rev) && b.expected_rev >= 0 && 'expected_default' in b && (b.expected_default === null || (typeof b.expected_default === 'string' && ADDR_RE.test(b.expected_default)));
function addrServer({ profile = 'profile_default_casa', reads = null, uses = ['use_trabajo'], dels = [], edits = [], pgate = null, ugate = null } = {}) {
  const calls = [], problems = []; let prof = profile; const rq = reads ? [...reads] : null, uq = [...uses], dq = [...dels], eq = [...edits]; let wn = 0, rn = 0;
  const whoOf = (i) => { const tk = (i.headers || {})['x-firebase-id-token'] || ''; try { return JSON.parse(Buffer.from(tk.split('.')[1], 'base64url').toString()).sub; } catch (_) { return null; } };
  const reply = (sc) => ({ status: sc.status, json: async () => J(sc.body) });
  const handler = async (u, i = {}) => {
    const ep = u.split('?')[0].split('/').pop(), body = i.body ? JSON.parse(i.body) : null, who = whoOf(i);
    calls.push({ ep, u, method: i.method || 'GET', body, headers: i.headers || {}, who });
    if (ep === 'getMyProfile') {
      if (pgate) await (typeof pgate === 'function' ? pgate(rn++) : pgate);   // book-state: a gate per read (n = 0, 1, …); a rejection = the transport fails (offline)
      if (who && who !== 'u_ana') return reply(ADX.scenarios.profile_empty);
      return reply(ADX.scenarios[rq ? (rq.length > 1 ? rq.shift() : rq[0]) : prof]);
    }
    const n = wn++;
    // V-10: deleteMyAddress — the selection CAS's exact body; editMyAddress — EXACTLY { id, fields, expected_rev, expected_default } with
    // 3a's REAL fieldsOk (the recorded 400 otherwise). Each answers its own recorded queue, byte for byte like useMyAddress
    const isEdit = ep === 'editMyAddress', isDel = ep === 'deleteMyAddress';
    if (isEdit) { const { fields, ...cas } = body || {}; if (!body || Object.keys(body).length !== 4 || !('fields' in body) || !MYA.fieldsOk(fields) || !addrBodyOk(cas)) return reply(ADX.scenarios.v10_edit_bad); }
    else if (!addrBodyOk(body)) return reply(ADX.scenarios.use_bad_shape);
    const g = ugate ? ugate(body, n) : null;
    if (g === 'OFFLINE') throw new Error('offline');
    if (g) await g;
    const name = isEdit ? eq.shift() : isDel ? dq.shift() : uq.shift();
    if (!name) { problems.push(`write ${n} ${JSON.stringify(body)}: no scenario left`); return reply(ADX.scenarios.use_bad_shape); }
    const sc = ADX.scenarios[name];
    if (JSON.stringify(sc.req) !== JSON.stringify(body)) problems.push(`write ${n}: sent ${JSON.stringify(body)}, ${name} was recorded for ${JSON.stringify(sc.req)}`);
    return reply(sc);
  };
  return { handler, calls, problems, profile: (p) => { prof = p; } };
}
const addrWrites = (addr) => addr.calls.filter((c) => c.ep === 'useMyAddress').map((c) => c.body);
const addrReads = (addr) => addr.calls.filter((c) => c.ep === 'getMyProfile');
const addrStored = (st) => { const v = st.getItem('capp:addr:u_ana'); return v ? JSON.parse(v) : null; };
const dirRows = (S) => S.qa('.addrlist .rowbtn').map((b) => [b.dataset.act, b.dataset.id || null, txt(b.querySelector('.t b')) || txt(b.querySelector('.t')), txt(b.querySelector('.t > span'))]);
async function dirBoot(o = {}) {
  const addr = addrServer(o);
  const st = o.storage || g7Store(G7_PROFILE({ promos: true }));
  const b = await pedidosBoot({}, { storage: st, addr, ...(o.fbOpts ? { fbOpts: o.fbOpts } : {}), ...(o.apiFetch ? { apiFetch: o.apiFetch } : {}), ...(o.url ? { url: o.url } : {}), ...(o.runtime ? { runtime: o.runtime } : {}), ...(o.media ? { media: o.media } : {}) });
  await flush(); await flush();
  return { ...b, addr, st };
}
const toAccount = async (S) => { S.click('.tabbar [data-tab="account"]'); await flush(); };
const toDirecciones = async (S) => { await toAccount(S); S.click('[data-act="addresses"]'); await flush(); };
test('C-DIR-1 (v6 :2162): the member\'s Cuenta row «Direcciones» carries the book\'s labels «Trabajo · Casa» (the server\'s order); the read is getMyProfile, after paint, the token in its header', async () => {
  const { S, addr } = await dirBoot();
  try {
    await toAccount(S);
    const row = S.q('.rows [data-act="addresses"]');
    assert.ok(row, '🔴 DIR-1: the member\'s row opens «Direcciones»');
    assert.equal(txt(row.querySelector('.t')), 'Direcciones Trabajo · Casa', '🔴 DIR-1: v6\'s subtitle — the labels joined');
    const reads = addr.calls.filter((c) => c.ep === 'getMyProfile');
    assert.equal(reads.length, 1, '🔴 DIR-1: ONE profile read'); assert.ok(reads[0].headers['x-firebase-id-token'] && !/tok|token/i.test(reads[0].u), 'the token in its header, never the URL');
  } finally { S.w.close(); }
});
test('C-DIR-1 (v6 :2170): «Direcciones» — one row per address «{label}» (+ « · en uso» on the default) / «{detected} · {details}», an INERT pencil, then «Agregar dirección»; back ⇒ Cuenta', async () => {
  const { S } = await dirBoot();
  try {
    await toDirecciones(S);
    assert.equal(txt(S.q('.topbar h1')), 'Direcciones', '🔴 DIR-2: v6\'s top bar');
    assert.deepEqual(dirRows(S), [   // advisor 11-14 (owed SBS): the address in use FIRST, then last_used_at descending (the server sends Trabajo first)
      ['addr-use', AID.casa, 'Casa · en uso', 'Col. Trejo, San Pedro Sula · Casa azul, portón negro'],
      ['addr-use', AID.trabajo, 'Trabajo', 'Blvd. Morazán, Tegucigalpa · Torre 2, piso 5'],
      ['addr-new', null, 'Agregar dirección Poné el pin en tu puerta y describí la referencia', 'Poné el pin en tu puerta y describí la referencia'],
    ], '🔴 DIR-2: exact to v6 :2170');
    // V-10 (owner 11-26/11-27, MOCKUP-capp-address-edit frame 1; supersedes the 11-13 inert ruling): the pencil is its OWN 44 px control
    // beside the row — the row still picks (confirm-first), the pencil edits that same address
    for (const r of S.qa('.addrlist [data-act="addr-use"]')) { const pen = r.parentElement.querySelector('.edbtn'); assert.ok(pen && r.parentElement.classList.contains('addrrow'), '🔴 DIR-2: the pencil beside the row'); assert.deepEqual([pen.dataset.act, pen.dataset.id], ['addr-edit', r.dataset.id], '🔴 V10-PENCIL: the pencil edits THIS address'); assert.equal(r.querySelector('svg.chev'), null, 'no pencil inside the row button'); }
    S.click('.topbar [data-act="addresses-back"]'); await flush();
    assert.ok(S.q('.rows [data-act="addresses"]'), 'back ⇒ Cuenta');
  } finally { S.w.close(); }
});
test('C-DIR-1 (v6 :2179-2184): the «Entregar en» sheet lists the saved addresses (label / detected; the one in use .on) ABOVE «Usar mi ubicación actual» and «Agregar dirección»; a tap selects and closes', async () => {
  const { S } = await dirBoot();
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush();
    const rows = S.qa('#layer nav .navrow').map((b) => [b.dataset.act, b.dataset.id || null, b.classList.contains('on'), txt(b)]);
    assert.deepEqual(rows, [
      ['addr-use', AID.casa, true, 'Casa Col. Trejo, San Pedro Sula'], ['addr-use', AID.trabajo, false, 'Trabajo Blvd. Morazán, Tegucigalpa'],   // in use first (advisor 11-14)
      ['loc-use', null, false, 'Usar mi ubicación actual'], ['addr-new', null, false, 'Agregar dirección'],
    ], '🔴 DIR-4: exact to v6 :2181-2183');
    S.click(`#layer [data-act="addr-use"][data-id="${AID.trabajo}"]`); await flush(); await flush();
    assert.equal(S.q('#layer .sheet'), null, '🔴 DIR-4: the sheet closes'); assert.equal(txt(S.q('.addr-btn .v > span')), 'Trabajo', '🔴 DIR-4: the pill follows');
  } finally { S.w.close(); }
});
test('C-DIR-1 (16b, owed SBS 11-14): the «Entregar en» note never leaves «dirección.» alone — «esta dirección.» is one unit (the mockup\'s line 2)', async () => {
  const { S } = await dirBoot();
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush();
    const note = S.q('#layer .sheethead small');
    assert.equal(note.textContent, 'La zona de cada restaurante se revisa con esta dirección.', '🔴 DIR-NOTE: «esta» and «dirección.» held together (no-break space)');
  } finally { S.w.close(); }
});
// SUPERSEDED by the owner's Q5 (MOCKUP-capp-book-state, 11-23): a list opened BEFORE the read lands is a book NOT LOADED YET — it draws the
// loading line (never «Agregar dirección» alone, which read as an empty book) and fills in place ONCE when the book lands; rule 7 (frozen
// per open) holds for a list opened on a KNOWN book. The next open shows the same book
test('C-DIR-1 (rule 7 + book-state Q5): «Direcciones» opened BEFORE the read lands is LOADING, fills in place once when it lands; the next open shows the book', async () => {
  const G = deferred();
  const { S } = await dirBoot({ pgate: G.p });
  try {
    await toDirecciones(S);
    assert.deepEqual([dirRows(S).map((r) => r[0]), txt(S.q('.addrlist .aload'))], [['addr-new'], 'Cargando tus direcciones…'], 'premise: no book yet — the loading line');
    G.resolve(); await flush(); await flush();
    assert.deepEqual(dirRows(S).map((r) => r[0]), ['addr-use', 'addr-use', 'addr-new'], '🔴 DIR-6 (Q5): the loading list fills in place once');
    S.click('.topbar [data-act="addresses-back"]'); await flush(); S.click('[data-act="addresses"]'); await flush();
    assert.deepEqual(dirRows(S).map((r) => r[0]), ['addr-use', 'addr-use', 'addr-new'], '🔴 DIR-6: the next open shows it');
  } finally { S.w.close(); }
});
test('C-DIR-1 (rule 7) KNOWN: a list opened on a KNOWN book never changes while open — a re-read that drops Casa leaves the visible rows; the next open shows the server\'s book', async () => {
  const { S, addr } = await dirBoot({ reads: ['m3_profile_trabajo', 'm3_profile_nocasa'], uses: ['m3_use_casa_gone'] });
  try {
    await toDirecciones(S);
    const before = dirRows(S).map((r) => r[1]);
    assert.ok(before.includes(AID.casa), 'premise: Casa is listed');
    S.click(`.addrlist [data-act="addr-use"][data-id="${AID.casa}"]`); await flush(); await flush();
    assert.equal(addrReads(addr).length, 2, 'premise: the re-read (Casa gone) landed');
    assert.deepEqual(dirRows(S).map((r) => r[1]), before, '🔴 DIR-6b: nothing removed from (or inserted into) a visible KNOWN list');
    S.click('.topbar [data-act="addresses-back"]'); await flush(); S.click('[data-act="addresses"]'); await flush();
    assert.ok(!dirRows(S).some((r) => r[1] === AID.casa), 'the next open shows the server\'s book');
  } finally { S.w.close(); }
});
test('C-DIR-1 (isolation): SIGN-OUT removes the member\'s book from the device and every surface; a guest\'s sheet is today\'s (no saved rows)', async () => {
  const { S, st } = await dirBoot();
  try {
    await toAccount(S);
    assert.ok(st.getItem('capp:addr:u_ana'), 'premise: the book is on the device');
    S.click('[data-act="signout"]'); await flush(); await flush();
    assert.equal(st.getItem('capp:addr:u_ana'), null, '🔴 DIR-7: the previous member\'s book leaves the device');
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush();
    assert.deepEqual(S.qa('#layer nav .navrow').map((b) => b.dataset.act), ['loc-use', 'addr-new'], '🔴 DIR-7: the guest\'s sheet — no saved rows');
    assert.notEqual(txt(S.q('.addr-btn .v > span')), 'Casa', 'the pill no longer names her address');
  } finally { S.w.close(); }
});
// ── C-DIR-1 SEED (advisor ruling (A) 11-14, its own commit): a member's SAVED address in use seeds the store's checkout — its pin CONFIRMED,
// the row «{label} · {detected}», its details — so the checkout agrees with the pill; the quote / zone run on it as on any pin (an
// out-of-zone address ⇒ today's gate, never another pin); «Ajustar pin» overrides it; a pin / GPS fix chosen after it seeds instead
// (as today); a sign-out / switch can never leave it seeded. Guests are unchanged (their confirmed location seeds, as before) ──
async function seedCheckout(o = {}) {
  const b = await dirBoot(o);
  if (o.pick) { await toDirecciones(b.S); b.S.click(`.addrlist [data-act="addr-use"][data-id="${o.pick}"]`); await flush(); await flush(); b.S.click('.tabbar [data-tab="home"]'); await flush(); }
  b.S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
  const ui = b.S.ui.store().ui; ui.cart.inc(ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat))).key); ui.render();
  b.S.click('#cart-bar'); b.S.click('[data-act="checkout"]'); await flush(); await flush();
  return { ...b, ui };
}
const casaOf = () => ADX.scenarios.profile_default_casa.body.addresses.find((a) => a.id === AID.casa);
const addrBold = (S) => txt(S.q('.urow b[data-addr]'));   // the member's saved row (a plain .urow, v6 :1845) or the pin button (v6 :1846)
test('C-DIR-1 SEED: the member\'s saved address in use (Casa, in x_pizza\'s zone) SEEDS the checkout — its pin confirmed, «Casa · Col. Trejo, San Pedro Sula», its details; no out-of-zone gate', async () => {
  const { S, ui } = await seedCheckout();
  try {
    const c = casaOf(), p = ui.state.flow.pin;
    assert.deepEqual({ lat: p.lat, lng: p.lng, confirmed: p.confirmed }, { lat: c.lat, lng: c.lng, confirmed: true }, '🔴 DIR-SEED: the saved pin, confirmed');
    assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', '🔴 DIR-SEED: the checkout shows the saved address');
    assert.equal(ui.state.flow.details, 'Casa azul, portón negro', '🔴 DIR-SEED: its details (v6 :1804)');
    assert.equal(S.q('.gate[role="alert"]'), null, 'inside the zone: no gate');
  } finally { S.w.close(); }
});
// ── C-DIR-1 (b) (owed SBS 11-14, advisor: v6 :1845's MEMBER row + the host-provided «Entregar en» picker over the checkout) ──
const trabajoOf = () => ADX.scenarios.profile_default_casa.body.addresses.find((a) => a.id === AID.trabajo);
const addrRowOf = (S) => S.q('.urows .urow:has(b[data-addr])');
test('C-DIR-1 (b) ROW (v6 :1845): a member\'s saved address in use ⇒ the plain row «Casa · …», «Tocá el mapa para ajustar el pin», «Cambiar»; «Pin confirmado» after the pin step; never «Pin en el restaurante»', async () => {
  const { S, ui } = await seedCheckout();
  try {
    const row = addrRowOf(S);
    assert.ok(row && !row.matches('[data-act]'), '🔴 DIR-B-ROW: the plain .urow (no pin button)');
    assert.equal(txt(row), 'Casa · Col. Trejo, San Pedro Sula Tocá el mapa para ajustar el pin Cambiar', '🔴 DIR-B-ROW: v6 :1845 exactly');
    assert.ok(row.querySelector('button.act[data-act="co-addr"]'), '🔴 DIR-B-ROW: «Cambiar»');
    S.click('.map[data-act="pin"]'); await flush(); ui.state.pinDraft = { lat: casaOf().lat, lng: casaOf().lng };
    S.click('[data-act="pin-done"]'); await flush(); await flush();
    assert.match(txt(addrRowOf(S)), /Pin confirmado/, '🔴 DIR-B-ROW: confirmed on the pin step');
    assert.ok(!/Pin en el restaurante/.test(S.q('.flow').textContent), 'the recorded deviation: never v6\'s «Pin en el restaurante» for a saved address');
  } finally { S.w.close(); }
});
test('C-DIR-1 (b) PICK: «Cambiar» opens v6\'s «Entregar en» sheet over the checkout (in use first, then «Usar mi ubicación actual» / «Agregar dirección»); picking Trabajo RE-SEEDS the flow and asks a NEW quote (the old one dropped)', async () => {
  const { S, ui } = await seedCheckout();
  try {
    S.click('[data-act="co-addr"]'); await flush();
    assert.equal(ui.state.layerKind, 'addrpick', 'over the checkout (the store\'s own layer)');
    assert.deepEqual(S.qa('#layer nav .navrow').map((b) => [b.dataset.act, b.dataset.id || null]), [['addr-use', AID.casa], ['addr-use', AID.trabajo], ['loc-use', null], ['addr-new', null]], '🔴 DIR-B-PICK: v6\'s exact rows, in use first');
    const oldQ = ui.state.q;
    S.click(`#layer [data-act="addr-use"][data-id="${AID.trabajo}"]`); await flush();
    const t = trabajoOf(), p = ui.state.flow.pin;
    assert.equal(ui.state.layerKind, null, 'the sheet closes');
    assert.deepEqual([p.lat, p.lng], [t.lat, t.lng], '🔴 DIR-B-PICK: the flow re-seeded on Trabajo\'s pin');
    assert.equal(addrBold(S), 'Trabajo · Blvd. Morazán, Tegucigalpa', '🔴 DIR-B-PICK: the row names Trabajo');
    assert.equal(ui.state.flow.details, 'Torre 2, piso 5', '🔴 DIR-B-PICK: the unedited details follow the address');
    assert.ok(ui.state.q === null || ui.state.q !== oldQ, '🔴 DIR-B-PICK: the old quote is never kept');
    assert.ok(String(ui.state.askedKey).includes(String(t.lat)), '🔴 DIR-B-PICK: a new quote asked for the new pin');
    assert.match(txt(addrRowOf(S)), /Tocá el mapa para ajustar el pin/, 'a new pin version: not confirmed on the pin step yet');
  } finally { S.w.close(); }
});
test('C-DIR-1 (b) EDITED: details the customer TYPED are never replaced by a pick', async () => {
  const { S, ui } = await seedCheckout();
  try {
    ui.state.flow.details = 'Portón verde, segunda casa'; ui.render(); await flush();
    S.click('[data-act="co-addr"]'); await flush();
    S.click(`#layer [data-act="addr-use"][data-id="${AID.trabajo}"]`); await flush();
    assert.equal(ui.state.flow.details, 'Portón verde, segunda casa', '🔴 DIR-B-EDITED: an edit is kept');
    assert.equal(addrBold(S), 'Trabajo · Blvd. Morazán, Tegucigalpa', 'the address still moved');
  } finally { S.w.close(); }
});
test('C-DIR-1 (b) ROUTES: «Usar mi ubicación actual» = the store\'s pin step at the device fix; «Agregar dirección» = the pin step at the branch (no Inicio hop)', async () => {
  const { S, ui } = await seedCheckout();
  try {
    S.click('[data-act="co-addr"]'); await flush(); S.click('#layer [data-act="loc-use"]'); await flush();
    assert.equal(ui.state.layerKind, 'pin', '🔴 DIR-B-ROUTE: the pin step (loc-use)'); assert.ok(ui.state.pinDraft && Number.isFinite(ui.state.pinDraft.lat), 'centred on a fix');
    assert.ok(S.ui.store(), 'still in the store (no Inicio hop)');
    S.click('[data-act="lclose"]'); await flush();
    S.click('[data-act="co-addr"]'); await flush(); S.click('#layer [data-act="addr-new"]'); await flush();
    assert.equal(ui.state.layerKind, 'pin', '🔴 DIR-B-ROUTE: the pin step (addr-new)'); assert.ok(S.ui.store(), 'still in the store');
  } finally { S.w.close(); }
});
test('C-DIR-1 SEED: «Ajustar pin» to another point OVERRIDES the saved address — the row no longer names it', async () => {
  const { S, ui } = await seedCheckout();
  try {
    S.click('[data-act="pin"]'); await flush();
    ui.state.pinDraft = { lat: 15.531, lng: -88.021 };   // the schematic map has no pan: the draft a live map would report
    S.click('[data-act="pin-done"]'); await flush(); await flush();
    assert.deepEqual([ui.state.flow.pin.lat, ui.state.flow.pin.lng], [15.531, -88.021], 'premise: the customer moved the pin');
    assert.notEqual(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', '🔴 DIR-SEED override: the moved pin is no longer «Casa»');
  } finally { S.w.close(); }
});
test('C-DIR-1 SEED: a saved address OUTSIDE every zone (Trabajo, ~180 km away) in use ⇒ the zone runs on ITS coordinates — Inicio\'s honest «Ningún restaurante entrega en esta dirección», never a fallback to another pin', async () => {
  const b = await dirBoot({ uses: ['use_trabajo', 'use_casa'] });
  try {
    await toDirecciones(b.S); b.S.click(`.addrlist [data-act="addr-use"][data-id="${AID.trabajo}"]`); await flush(); await flush();
    b.S.click('.tabbar [data-tab="home"]'); await flush();
    assert.equal(txt(b.S.q('.home-body .empty b')), 'Ningún restaurante entrega en esta dirección', '🔴 DIR-SEED out: the zone on the saved address (frame 4)');
    b.S.click(`.addr-btn`); await flush(); b.S.click(`#layer [data-act="addr-use"][data-id="${AID.casa}"]`); await flush(); await flush();
    assert.ok(b.S.q('.rlist .rcard[data-rid="x_pizza"]'), 'back on Casa (inside): the stores return');
  } finally { b.S.w.close(); }
});
test('C-DIR-1 SEED: a device fix chosen AFTER the saved address («Usar mi ubicación actual») takes over — the device location seeds, as today', async () => {
  const near = { latitude: 15.531, longitude: -88.021 };
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:loc_asked', JSON.stringify(1));
  const addr = addrServer();
  const { S } = await pedidosBoot({}, { storage: st, addr, geolocation: { getCurrentPosition: (ok) => ok({ coords: near }) } });
  try {
    await flush(); await flush();
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush(); S.click('#layer [data-act="loc-use"]'); await flush(); await flush();
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const u = S.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
    S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
    assert.deepEqual([u.state.flow.pin.lat, u.state.flow.pin.lng], [near.latitude, near.longitude], '🔴 DIR-SEED device: the later device fix seeds, not the saved address');
    assert.notEqual(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', 'the row is not the saved address');
  } finally { S.w.close(); }
});
test('C-DIR-1 SEED: a SIGN-OUT with the seeded checkout open never leaves the saved address in it (no pin, no details, no row)', async () => {
  const { S, ui, fb, st } = await seedCheckout();
  try {
    assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', 'premise: seeded');
    const { authMod } = await fb.loadSdk(); await authMod.signOut(); await flush(); await flush();
    assert.equal(S.replaced.length, 1, 'premise: the sign-out restarted the app');
  } finally { S.w.close(); }
  // r3 (owner 11-19) re-pointed: the checkout after the sign-out is the RESTARTED app's — it holds none of her saved address
  const { S: F } = await relaunch(st, null);
  try {
    await until(() => F.q('.rlist .rcard[data-rid="x_pizza"]')); F.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const u = F.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
    F.click('#cart-bar'); F.click('[data-act="checkout"]'); await flush(); await flush();
    const f = u.state.flow;
    assert.notDeepEqual([f.pin.lat, f.pin.lng], [casaOf().lat, casaOf().lng], '🔴 DIR-SEED sign-out: the saved pin is gone');
    assert.notEqual(f.details, 'Casa azul, portón negro', '🔴 DIR-SEED sign-out: the saved details are gone');
    assert.ok(!/Casa · Col\. Trejo/.test(F.w.document.body.textContent), '🔴 DIR-SEED sign-out: nothing on screen names her address');
  } finally { F.w.close(); }
});

// ── C-3r v2 (PLAN-3a-capp-member-reads R2.7 / R3.2 / R4.3 / §4.3; advisor 11-14): the reorder reads the snapshot from the RECEIPT through
// readReceipt (cached + de-duplicated; prefetched rows make the tap request-free) under a 1.5 s deadline; ONE owner / generation /
// navigation check runs before applying EITHER outcome (a late success and a late fallback are both dropped). A v2 snapshot carries the
// committed per-extra prices: the frame-13 note is exact for a configuration WITH extras too (component-wise, §4.3). The receipt here is
// 3a's REAL handler's (fixtures/c3r-v2/gen-c3r-v2.mjs at feat/snapshot-v2-3a), served verbatim for its own order ──
const C3V2 = JSON.parse(readFileSync(join(HERE, 'fixtures/c3r-v2/c3r-v2.json'), 'utf8')).scenarios['XP-V1'];
const V2R = { 'XP-V1': C3V2.receipt };
const pvNotes = (S) => S.qa('.cartnote[role="status"] .cn-l').map((x) => x.textContent);
const recipeOfEntry = (e) => J(e.items).map((l) => ({ key: l.key, qty: l.qty, ...(l.options ? { options: l.options } : {}) }));
// PROVENANCE-PIN:BEGIN c3r-v2
const C3J = JSON.parse(readFileSync(join(HERE, 'fixtures/c3r-v2/c3r-v2.json'), 'utf8'));
test('C-3r v2 RCPT-PIN: the receipt projector the fakes serve is 3a\'s REAL one, from the SAME 3a ref + blob that produced fixtures/c3r-v2', () => {
  assert.equal(MO3A.blob('xpizza-functions/my-orders.js'), MO3A_BLOB, '🔴 RCPT-PIN: the composed my-orders.js is the pinned blob');
  assert.equal(C3J.source.commit, MO3A_REF, '🔴 RCPT-PIN: the fixture was generated at the same 3a ref');
  assert.equal(C3J.source.blobs['my-orders.js'], MO3A_BLOB, '🔴 RCPT-PIN: the fixture\'s handler ran the same my-orders.js');
  const r = J(projectReceipt('P1', { ts: 1, restaurant: 'la_musa', price_snapshot: { v: 2, lines: [] } }, { order_type: 'pickup', status: 'delivered', payment_method: 'card_delivery' }));
  assert.deepEqual(r.price_snapshot, { v: 2, lines: [] }, 'premise: 3a step 1\'s passthrough is in the composed projector');
});
// PROVENANCE-PIN:END c3r-v2
// the la_musa gap (advisor 11-14): an ID-keyed order (k = the extra's ID) through the REAL writer (place-real, LM-V1's body) and 3a's
// REAL receipt (LM-V1, served verbatim); the reorder is eligible through the store's own D4-a context (servedCtx)
const LMV1 = C3J.scenarios['LM-V1'];
async function lmReorder(patch) {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'LM-V1', { rid: 'la_musa', type: 'pickup', pay: 'card_delivery', ts: T0 - 2 * 86400e3, items_text: LMV1.receipt.body.receipt.items_text, body: LMV1.body });
  const { S } = await pedidosBoot(db, { orders, contextFor: (rid) => servedCtx(rid), envelope: (rid) => (rid === 'la_musa' ? 'hold' : 'ok'), receipts: { 'LM-V1': LMV1.receipt } });
  assert.deepEqual(recipeOfEntry(db.u_ana['LM-V1']), recipeOfEntry(LMV1), 'premise: the receipt\'s snapshot is aligned with THIS row\'s recipe (id-keyed: dimsum_01 + rice_white, dimsum_02)');
  S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
  assert.ok(S.q('.orow [data-act="reorder"][data-oid="LM-V1"]'), 'premise: the la_musa row is reorderable (its dish_ids from the context)');
  S.click('.orow [data-act="reorder"][data-oid="LM-V1"]'); await flush();
  const env = J(PROV.la_musa.envelope); patch(env.menu); S.release('la_musa', env); await flush(); await flush(); await flush();
  return { S, db };
}
test('C-3r v2 la_musa (id-keyed k): the EXTRA rice_white 50→60 ⇒ the frame-13 note for the configuration WITH it, exact (249 + 50 → 249 + 60), from 3a\'s real receipt; the plain lines unchanged', async () => {
  const { S } = await lmReorder((m) => { m.extras.find((x) => x.id === 'rice_white').price = 60; });
  try {
    assert.deepEqual(g1Changes(S), [['Sichuan Spicy Wonton', 'extra', 29900, 30900]], '🔴 C3R-V2-LM: the configured unit from the receipt\'s committed prices, by the extra\'s ID');
    assert.deepEqual(pvNotes(S), ['Cambió el precio de Sichuan Spicy Wonton + Arroz Blanco: antes L 299, ahora L 309.'], '🔴 C3R-V2-LM: the one frame-13 line, exact');
    assert.equal(S.ui.store().ui.cart.count(), 3, 'the whole order is back: 2 + 1');
  } finally { S.w.close(); }
});
test('C-3r v2 la_musa (id-keyed k): the DISH dimsum_02 248→258 and the extra unchanged ⇒ only the plain line\'s note, exact', async () => {
  const { S } = await lmReorder((m) => { m.dishes.find((d) => d.id === 'dimsum_02').price = 258; });
  try {
    assert.deepEqual(g1Changes(S), [['Pork Belly Buns', 'plain', 24800, 25800]], '🔴 C3R-V2-LM dish: only the changed dish, exact');
    assert.deepEqual(pvNotes(S), ['Cambió el precio de Pork Belly Buns: antes L 248, ahora L 258.'], '🔴 C3R-V2-LM dish: the one frame-13 line');
  } finally { S.w.close(); }
});
test('C-3r v2 §4.3 (3a\'s real v2 receipt): an EXTRA\'s price changed since the order ⇒ the frame-13 note for the configuration WITH it, exact (299 + 50 → 299 + 60); the plain one unchanged', async () => {
  const { S } = await g1Reorder((m) => { m.extras.find((x) => x.name === 'Mozzarella').price = 60; }, { receipts: V2R, writer: 'v2' });
  try {
    assert.deepEqual(g1Changes(S), [['Margherita', 'extra', 34900, 35900]], '🔴 C3R-V2-EXTRA: the configured unit from the receipt\'s committed prices');
    assert.deepEqual(pvNotes(S), ['Cambió el precio de Margherita + Mozzarella: antes L 349, ahora L 359.'], '🔴 C3R-V2-EXTRA: the one frame-13 line, exact');
  } finally { S.w.close(); }
});
test('C-3r v2 §4.3 — the Codex C-3r r1 P2 case, now PROVABLE: Margherita 299→309 AND Mozzarella 50→60 ⇒ BOTH configurations noted, each exact (L 349 → L 369; L 299 → L 309)', async () => {
  const { S, db } = await g1Reorder((m) => { m.dishes.find((d) => d.name === 'Margherita').price = 309; m.extras.find((x) => x.name === 'Mozzarella').price = 60; }, { receipts: V2R, writer: 'v2' });
  try {
    assert.deepEqual(recipeOfEntry(db.u_ana['XP-V1']), recipeOfEntry(C3V2), 'premise: the receipt\'s snapshot is aligned with THIS row\'s recipe (same order, same lines)');
    assert.deepEqual(g1Changes(S), [['Margherita', 'extra', 34900, 36900], ['Margherita', 'plain', 29900, 30900]], '🔴 C3R-V2-BOTH: both configurations, each from its committed components');
    assert.deepEqual(pvNotes(S), ['Cambió el precio de Margherita + Mozzarella: antes L 349, ahora L 369.', 'Cambió el precio de Margherita: antes L 299, ahora L 309.'], '🔴 C3R-V2-BOTH: the two frame-13 lines');
  } finally { S.w.close(); }
});
// R4.3's race cells: the receipt is HELD (one gate per order id — the prefetch and the tap share the in-flight read)
async function raceBoot(extra = {}) {
  const gates = {}; const gate = (id) => (gates[id] = gates[id] || deferred());
  const b = await againBoot({ rgate: (id) => gate(id).p, ...extra });
  b.S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
  return { ...b, gate };
}
const tapReorder = async (S, oid) => { S.click(`.orow [data-act="reorder"][data-oid="${oid}"]`); await flush(); };
test('C-3r v2 R4.3 race — SIGN-OUT during the receipt await ⇒ nothing applied: no store entered, no cart written', async () => {
  const { S, fb, st, gate } = await raceBoot();
  try {
    await tapReorder(S, 'XP-V1');
    assert.equal(S.ui.store(), null, 'premise: the tap waits on the receipt');
    const { authMod } = await fb.loadSdk(); await authMod.signOut(); await flush(); await flush();
    gate('XP-V1').resolve(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-RACE sign-out: no store entered');
    assert.equal(recOf(st.getItem('capp:x_pizza:cart')), null, '🔴 C3R-V2-RACE sign-out: no cart written');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 race — an ACCOUNT SWITCH (A → B) during the await ⇒ A\'s order never reaches B', async () => {
  const { S, fb, st, gate } = await raceBoot();
  try {
    await tapReorder(S, 'XP-V1');
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bea'); await flush(); await flush();
    gate('XP-V1').resolve(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-RACE switch: no store entered for B');
    assert.equal(recOf(st.getItem('capp:x_pizza:cart')), null, '🔴 C3R-V2-RACE switch: A\'s order is not in any cart');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 race — NAVIGATION away during the await ⇒ no forced store entry', async () => {
  const { S, gate } = await raceBoot();
  try {
    await tapReorder(S, 'XP-V1');
    S.click('.tabbar [data-tab="home"]'); await flush();
    gate('XP-V1').resolve(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-RACE navigation: the customer stays where they went');
    assert.ok(S.q('.tabbar [data-tab="home"][aria-current="page"], .tabbar [data-tab="home"].on, .tabbar [data-tab="home"][aria-selected="true"]') || S.q('.rlist, .hsec'), 'premise: on Inicio');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 race — a SECOND reorder: tap X, then Y ⇒ only Y applies, even when X\'s receipt resolves LAST', async () => {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-V1', { ts: T0 - 86400e3 });
  placeReal(db, orders, 'u_ana', 'XP-V3', { ts: T0 - 3 * 86400e3 });
  const gates = {}; const gate = (id) => (gates[id] = gates[id] || deferred());
  const { S } = await pedidosBoot(db, { orders, storage: g7Store(G7_PROFILE({ promos: true })), contextFor: AGAIN_CTX, envelope: (rid) => (rid === 'x_pizza' ? 'hold' : 'ok'), receipts: V2R, rgate: (id) => gate(id).p });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    await tapReorder(S, 'XP-V3');   // X: a v1 receipt (no extra prices)
    await tapReorder(S, 'XP-V1');   // Y: 3a's v2 receipt
    gate('XP-V1').resolve(); await flush(); await flush();
    S.release('x_pizza', G1_PRICE((m) => { m.extras.find((x) => x.name === 'Mozzarella').price = 60; })); await flush(); await flush(); await flush();
    gate('XP-V3').resolve(); await flush(); await flush(); await flush();
    assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', 'premise: Y entered its store');
    assert.deepEqual(g1Changes(S), [['Margherita', 'extra', 34900, 35900]], '🔴 C3R-V2-RACE second: Y\'s v2 snapshot stands — X\'s late receipt changed nothing');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 — TIMEOUT (1.5 s): the reorder proceeds at live prices WITHOUT a historical note (never blocked)', async () => {
  const { S } = await raceBoot({ envelope: (rid) => (rid === 'x_pizza' ? 'hold' : 'ok') });
  try {
    await tapReorder(S, 'XP-V1');
    assert.equal(S.ui.store(), null, 'premise: waiting');
    await flush(1600);
    S.release('x_pizza', G1_PRICE((m) => { m.dishes.find((d) => d.name === 'Margherita').price = 309; })); await flush(); await flush(); await flush();   // the store's menu lands
    assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', '🔴 C3R-V2-TIMEOUT: the deadline releases the reorder');
    assert.deepEqual(pvNotes(S), [], '🔴 C3R-V2-TIMEOUT: no snapshot ⇒ no historical note');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 — SIGN-OUT during the TIMEOUT ⇒ the fallback is dropped too (the check guards BOTH outcomes)', async () => {
  const { S, fb, st } = await raceBoot();
  try {
    await tapReorder(S, 'XP-V1');
    const { authMod } = await fb.loadSdk(); await authMod.signOut(); await flush();
    await flush(1600); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-TIMEOUT-SIGNOUT: no store entered after the deadline');
    assert.equal(recOf(st.getItem('capp:x_pizza:cart')), null, '🔴 C3R-V2-TIMEOUT-SIGNOUT: no cart written');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 race — a SECOND reorder: tap X, then Y; X\'s receipt resolves FIRST (Y still pending) ⇒ X is dropped (an older tap) — no store opens for it; Y then enters', async () => {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-V1', { ts: T0 - 86400e3 });
  placeReal(db, orders, 'u_ana', 'XP-V3', { ts: T0 - 3 * 86400e3 });
  const gates = {}; const gate = (id) => (gates[id] = gates[id] || deferred());
  // the store's menu is AVAILABLE (as a cached menu usually is): an applied continuation mounts the store at once — nothing masks it
  const { S } = await pedidosBoot(db, { orders, storage: g7Store(G7_PROFILE({ promos: true })), contextFor: AGAIN_CTX, receipts: V2R, rgate: (id) => gate(id).p });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    await tapReorder(S, 'XP-V3');   // X
    await tapReorder(S, 'XP-V1');   // Y
    gate('XP-V3').resolve(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-RACE older: X (an older tap) never enters, though its receipt landed first');
    gate('XP-V1').resolve(); await flush(); await flush();
    assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', '🔴 C3R-V2-RACE older: Y (the latest tap) enters');
  } finally { S.w.close(); }
});
// Codex backfill (asm10 reconciliation, P2 on fa9cbc169): the tap generation advanced only on ANOTHER reorder — a round trip back to the
// same tab passed the «still where they tapped» check, and a dish added meanwhile was replaced by the late reorder. ANY navigation and
// ANY cart action now void the pending tap
test('C-3r v2 R4.3 race — a ROUND TRIP (Pedidos → Inicio → Pedidos) during the await ⇒ the old tap is void: no store opens', async () => {
  const { S, st, gate } = await raceBoot();
  try {
    await tapReorder(S, 'XP-V1');
    S.click('.tabbar [data-tab="home"]'); await flush(); await flush();
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(txt(S.q('.pagehead h1')), 'Pedidos', 'premise: back on «Pedidos» (the tab the tap was made on)');
    gate('XP-V1').resolve(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-RACE round trip: a newer navigation voids the pending reorder');
    assert.equal(recOf(st.getItem('capp:x_pizza:cart')), null, '🔴 C3R-V2-RACE round trip: no cart written');
  } finally { S.w.close(); }
});
test('C-3r v2 R4.3 race — a CART ACTION («+» on a past dish) during the await ⇒ the old tap is void: the added dish stays, no store opens', async () => {
  const marg = PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita');
  const { S, st, gate } = await raceBoot();
  try {
    await tapReorder(S, 'XP-V1');
    S.click('.otabs [data-val="again"]'); await flush(); await flush();
    S.click(`.agains [data-act="add-past"][data-id="${marg.dish_id}"]`); await flush(); await flush();
    assert.deepEqual(cartOfSt(st, 'x_pizza').lines.map((l) => [l.key, l.qty]), [[String(marg.dish_id), 1]], 'premise: the «+» landed in the cart');
    gate('XP-V1').resolve(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 C3R-V2-RACE cart action: a newer cart action voids the pending reorder');
    assert.deepEqual(cartOfSt(st, 'x_pizza').lines.map((l) => [l.key, l.qty]), [[String(marg.dish_id), 1]], '🔴 C3R-V2-RACE cart action: the dish added meanwhile is never replaced');
  } finally { S.w.close(); }
});

// ── C-1b (PLAN-capp-c1-build r0 §5 option C; D-3 r3 9.4 «Para vos» + the store heart): the member's favorites through 3a's
// getMyFavorites / setFavorite. The fake answers in the REAL handler's bodies (fixtures/c1b/favorites-contract.json, generated
// from my-favorites.js @990cf8c4) and keeps the book's state so a toggle is read back like the server's ──
const FAVC = JSON.parse(readFileSync(join(HERE, 'fixtures/c1b/favorites-contract.json'), 'utf8')).scenarios;
// refuse: a scenario key for every write, or (body) ⇒ key | null; gate: (ep, body) ⇒ a promise the answer waits on (a late response)
function favServer({ favs = [], recent = [], refuse = null, gate = null } = {}) {
  const st = { favs: [...favs], recent: [...recent] }, calls = [];
  const out = (status, json) => ({ status, json: async () => JSON.parse(JSON.stringify(json)) });
  const handler = async (u, i = {}) => {
    const url = new URL(u), body = i.body ? JSON.parse(i.body) : null, tok = (i.headers || {})['x-firebase-id-token'];
    const ep = url.pathname.split('/').pop(); calls.push({ ep, url: url.toString(), body, tok });
    if (!tok) return out(FAVC.unauth.status, FAVC.unauth.body);
    const snap = ep === 'getMyFavorites' ? { ok: true, favorites: [...st.favs], more: false, recent: st.recent } : null;   // a read is the state AT the request
    const g = gate && gate(ep, body); if (g) await g;
    if (snap) return out(200, snap);
    const rf = typeof refuse === 'function' ? refuse(body) : refuse;
    if (rf) return out(FAVC[rf].status, FAVC[rf].body);
    if (body.on) { if (!st.favs.includes(body.rid)) st.favs.unshift(body.rid); } else st.favs = st.favs.filter((x) => x !== body.rid);
    return out(200, { ok: true, on: body.on });
  };
  return { handler, st, calls, reads: () => calls.filter((c) => c.ep === 'getMyFavorites').length };
}
const PV = (S) => S.q('.hsec[aria-label="Para vos"]');
const pvCards = (S) => [...(PV(S) || { querySelectorAll: () => [] }).querySelectorAll('.rcard')].map((c) => [c.dataset.rid, !!c.querySelector('.heart.on'), c.querySelector('.again') ? txt(c.querySelector('.again')) : '']);
const reEnterHome = async (S) => { S.click('.tabbar [data-tab="search"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush(); };
const DAY_MS = 86400e3;
test('C-1b F1 (9.4, no pop-in): a member with NO cached book sees no «Para vos» in this visit (the read lands after paint); the next Inicio entry shows favorites first, then recent — the heart on a favorite, «Pediste el …» on a recent order', async () => {
  const fav = favServer({ favs: ['la_musa'], recent: [{ rid: 'x_pizza', last_at: T0 - 3 * DAY_MS }] });
  const { S } = await pedidosBoot({}, { fav });
  try {
    await flush(); await flush();
    assert.equal(PV(S), null, '🔴 C1B-F1: nothing inserted into the visible Inicio');
    assert.equal(fav.reads(), 1, 'premise: ONE member read, after paint');
    await reEnterHome(S);
    assert.deepEqual(pvCards(S), [['la_musa', true, ''], ['x_pizza', false, 'Pediste el 17 oct']], '🔴 C1B-F1: favorites first, then recent; the heart; «Pediste el 17 oct»');
    assert.equal(txt(PV(S).querySelector('h2')), 'Para vos'); assert.equal(txt(PV(S).querySelector('.hd p')), 'Tus favoritos y los que ya pediste');
    const order = [...S.qa('.home-body .hsec')].map((x) => x.getAttribute('aria-label'));
    assert.ok(order.indexOf('Para vos') >= 0 && order.indexOf('Para vos') < order.indexOf('Destacados'), '🔴 C1B-F1: «Para vos» before «Destacados» (9.4)');
  } finally { S.w.close(); }
});
test('C-1b F2 (cached-first): entering Inicio, an admitted member\'s persisted book paints «Para vos» AT ONCE — the network read still pending; a guest sees no row and makes no read', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: ['x_pizza'], recent: [] }));
  const fav = favServer({ favs: ['x_pizza'], gate: (ep) => (ep === 'getMyFavorites' ? new Promise(() => {}) : null) });   // the read never answers
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try { await flush(); await reEnterHome(S); assert.deepEqual(pvCards(S).map((x) => x[0]), ['x_pizza'], '🔴 C1B-F2: the cached row at once (no network needed)'); } finally { S.w.close(); }
  const gfav = favServer({ favs: ['x_pizza'] });
  const { S: G } = await pedidosBoot({}, { fav: gfav, fbOpts: { persisted: null }, storage: memStorage({}) });
  try { await flush(); await reEnterHome(G); assert.equal(PV(G), null, '🔴 C1B-F2: a guest has no «Para vos»'); assert.equal(gfav.reads(), 0, '🔴 C1B-F2: and no read'); } finally { G.w.close(); }
});
test('C-1b F3: a card\'s heart toggles IN PLACE (optimistic) through setFavorite; a refusal (the 50 cap, 409) reverts it with a calm toast', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] }));
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); await reEnterHome(S);   // the row is decided at a visit's first paint (rule 7)
    S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="x_pizza"]'); await flush();
    assert.equal(pvCards(S)[0][1], true, '🔴 C1B-F3: the heart fills at once');
    const w = fav.calls.filter((c) => c.ep === 'setFavorite');
    assert.deepEqual(w.map((c) => c.body), [{ context: 'platform', rid: 'x_pizza', on: true }], '🔴 C1B-F3: ONE setFavorite');
    assert.ok(w[0].tok && !/auth=/.test(w[0].url), 'the token in the header');
    assert.ok(S.q('.app').textContent.length > 0 && JSON.parse(st.getItem('capp:fav:u_ana')).favorites.includes('x_pizza'), 'persisted');
  } finally { S.w.close(); }
  const st2 = g7Store(G7_PROFILE({ promos: true })); st2.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] }));
  const R = await pedidosBoot({}, { fav: favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }], refuse: 'set_too_many' }), storage: st2 });
  try {
    await flush(); await reEnterHome(R.S); R.S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="x_pizza"]'); await flush(); await flush();
    assert.equal(pvCards(R.S)[0][1], false, '🔴 C1B-F3: a refusal reverts the heart');
    assert.equal(txt(R.S.q('#toast')), 'Llegaste a 50 favoritos. Quitá uno para guardar otro.', '🔴 C1B-F3: and says so — the owner-approved cap copy (11-14), exact');
  } finally { R.S.w.close(); }
});
test('C-1b F4 (9.1): a MEMBER\'s store heart is shown, pressed for a favorite; a tap unsaves it through setFavorite', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: ['x_pizza'], recent: [] }));
  const fav = favServer({ favs: ['x_pizza'] });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const h = S.q('.store-nav [data-act="fav"]');
    assert.ok(h && !/visibility/.test(h.getAttribute('style') || ''), '🔴 C1B-F4: the member sees the heart');
    assert.equal(h.getAttribute('aria-pressed'), 'true', '🔴 C1B-F4: pressed for a favorite'); assert.equal(h.getAttribute('aria-label'), 'Quitar de favoritos');
    S.click(h); await flush();
    assert.deepEqual(fav.calls.filter((c) => c.ep === 'setFavorite').map((c) => c.body), [{ context: 'platform', rid: 'x_pizza', on: false }], '🔴 C1B-F4: unsaved');
    assert.equal(S.q('.store-nav [data-act="fav"]').getAttribute('aria-pressed'), 'false', '🔴 C1B-F4: the heart empties at once');
  } finally { S.w.close(); }
});
test('C-1b F5 (rule 20 + privacy): signing out clears the member\'s cached book from the device; the next person sees no row of theirs', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: ['x_pizza'], recent: [] }));
  const { S, fb } = await pedidosBoot({}, { fav: favServer({ favs: ['x_pizza'] }), storage: st });
  try {
    await flush(); await reEnterHome(S); assert.ok(PV(S), 'premise: Ana\'s row');
    const { authMod } = await fb.loadSdk(); await authMod.signOut(); await flush(); await flush();
    assert.equal(st.getItem('capp:fav:u_ana'), null, '🔴 C1B-F5: the book removed from the device');
    await reEnterHome(S); assert.equal(PV(S), null, '🔴 C1B-F5: no row after sign-out');
  } finally { S.w.close(); }
});

// ── Codex HIGH r1 on asm9b (C-1b state handling) — each cell reproduces Codex's schedule ──
const TOKB = (uid) => `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({ sub: uid, user_id: uid, customer: true, exp: Math.floor((T0 + 3600e3) / 1000) })}.sig`;
async function switchTo(S, fb, st, uid) { const { authMod } = await fb.loadSdk(); st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid })); await authMod.signInWithCustomToken(null, 'ct:' + uid); await flush(); await flush(); }
const bookOf = (st, uid = 'u_ana') => { try { return JSON.parse(st.getItem(`capp:fav:${uid}`)).favorites; } catch (_) { return null; } };
test('Codex P1 (identity): a heart tapped as Ana whose TOKEN read is still pending when Bob signs in is DROPPED — never dispatched under Bob, never applied to Bob', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] }));
  const hold = { on: false, q: [] }, fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] });
  const { S, fb } = await pedidosBoot({}, { fav, storage: st, fbOpts: { hold } });
  try {
    await flush(); await reEnterHome(S); assert.ok(PV(S), 'premise: Ana\'s row');
    hold.on = true; S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="x_pizza"]'); await flush();
    hold.on = false; await switchTo(S, fb, st, 'u_bob');
    for (const r of hold.q.splice(0)) r(); await flush(); await flush();
    assert.equal(fav.calls.filter((c) => c.ep === 'setFavorite').length, 0, '🔴 P1: nothing dispatched after the identity changed');
    assert.ok(!(bookOf(st, 'u_bob') || []).includes('x_pizza'), '🔴 P1: nothing applied to Bob');
  } finally { S.w.close(); }
});
test('Codex P1 (A→B→A): Ana\'s OLD refusal landing after Bob and Ana again never rolls back the NEW session\'s book', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }] }));
  const held = []; let first = true;
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }], refuse: (b) => (b.rid === 'x_pizza' ? 'set_too_many' : null),
    gate: (ep, b) => (ep === 'setFavorite' && b.rid === 'x_pizza' && first ? (first = false, new Promise((r) => held.push(r))) : null) });
  const { S, fb } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); await reEnterHome(S); S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="x_pizza"]'); await flush();
    assert.equal(held.length, 1, 'premise: Ana\'s x_pizza save is in flight');
    await switchTo(S, fb, st, 'u_bob');
    assert.equal(S.replaced.length, 1, 'premise: the switch restarted the app');
    // r3 (owner 11-19) re-pointed: «Ana again» is a NEW app (the old page still holds her stale save) — the stale answer lands there,
    // never on the new session's book or screen
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_ana' }));
    const { S: F } = await relaunch(st, 'u_ana', { fav });
    try {
      await flush(); await reEnterHome(F);
      F.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="la_musa"]'); await flush(); await flush();
      assert.ok(bookOf(st).includes('la_musa'), 'premise: the NEW session saved la_musa');
      const t0 = txt(F.q('#toast') || F.q('body'));
      held[0](); await flush(); await flush();
      assert.ok(bookOf(st).includes('la_musa'), '🔴 P1: the stale rollback never lands on the new session');
      assert.ok(!/máximo/.test(txt(F.q('#toast'))) || /máximo/.test(t0), '🔴 P1: the stale refusal never speaks to the new session (no toast)');
    } finally { F.w.close(); }
  } finally { S.w.close(); }
});
test('Codex P2 (read × save): a getMyFavorites snapshot that started BEFORE a save and lands AFTER it never erases the save', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] }));
  const held = [];
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }], gate: (ep) => (ep === 'getMyFavorites' ? new Promise((r) => held.push(r)) : null) });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); assert.equal(held.length, 1, 'premise: the read is in flight (its snapshot: no favorites)'); await reEnterHome(S);
    S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="x_pizza"]'); await flush(); await flush();
    assert.ok(fav.st.favs.includes('x_pizza'), 'premise: the save landed on the server');
    held[0](); await flush(); await flush();
    assert.ok(bookOf(st).includes('x_pizza'), '🔴 P2: the late snapshot did not erase the save (persisted)');
    assert.equal(pvCards(S)[0][1], true, '🔴 P2: the heart stays filled');
  } finally { S.w.close(); }
});
test('Codex P2 (rollback per rid): a 409 on x_pizza landing AFTER la_musa was saved reverts ONLY x_pizza', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }] }));
  const held = [];
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }], refuse: (b) => (b.rid === 'x_pizza' ? 'set_too_many' : null),
    gate: (ep, b) => (ep === 'setFavorite' && b.rid === 'x_pizza' ? new Promise((r) => held.push(r)) : null) });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); await reEnterHome(S);
    S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="x_pizza"]'); await flush();
    S.click('.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="la_musa"]'); await flush(); await flush();
    held[0](); await flush(); await flush();
    assert.deepEqual(bookOf(st), ['la_musa'], '🔴 P2: only x_pizza reverted; la_musa kept');
  } finally { S.w.close(); }
});
test('Codex P2 (rule 7): a member admitted AFTER Inicio\'s first paint (a delayed token) gets NO «Para vos» inserted into the visible Inicio; the next entry shows it', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: ['x_pizza'], recent: [] }));
  const hold = { on: true, q: [] };
  const { S } = await pedidosBoot({}, { fav: favServer({ favs: ['x_pizza'] }), storage: st, fbOpts: { hold }, noFlush: true });
  try {
    await flush(); assert.ok(S.q('.rlist .rcard'), 'premise: Inicio painted while the session is unresolved');
    const before = [...S.qa('.home-body .hsec')].map((x) => x.getAttribute('aria-label'));
    hold.on = false; for (const r of hold.q.splice(0)) r(); await flush(); await flush(); await flush();
    assert.ok(S.ui.state.member, 'premise: admitted now');
    assert.deepEqual([...S.qa('.home-body .hsec')].map((x) => x.getAttribute('aria-label')), before, '🔴 P2 (rule 7): no section inserted into the visible Inicio');
    await reEnterHome(S); assert.ok(PV(S), '🔴 P2: «Para vos» on the next Inicio entry');
  } finally { S.w.close(); }
});
// ── Codex HIGH r2 on asm9b: the robust model (advisor 11-13) — CONFIRMED = the last server truth per rid; at most ONE write in
// flight per rid plus a coalesced «desired»; the UI = confirmed overlaid with desired; a read updates CONFIRMED only for rids with
// no write since it started; a failure clears that rid's pending (the UI falls back to confirmed) ──
const heartOf = (S, rid) => { const c = S.q(`.hsec[aria-label="Para vos"] .rcard[data-rid="${rid}"]`); return c ? !!c.querySelector('.heart.on') : null; };
const tapPv = (S, rid) => S.click(`.hsec[aria-label="Para vos"] [data-act="fav-card"][data-rid="${rid}"]`);
const writes = (fav) => fav.calls.filter((c) => c.ep === 'setFavorite').map((c) => `${c.body.rid}:${c.body.on}`);
test('Codex r2 P2 schedule 1: toggle → read STARTS → save succeeds → read answers ⇒ the favorite is kept (UI and the persisted book)', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] }));
  const held = [], hold = { on: true, q: [] };
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }], gate: (ep) => (ep === 'getMyFavorites' ? new Promise((r) => held.push(r)) : null) });
  const { S } = await pedidosBoot({}, { fav, storage: st, fbOpts: { hold }, noFlush: true });
  try {
    // admit Ana, but keep the book read's OWN token held: the read has not started
    // C-DIR-1 (merge-forward 11-18): a member's address-book read (capp-shell-ui bookIdentity, after paint) ALSO waits on a token, and
    // it asks FIRST — wait for both waiters, let the book's (the first) through, and prove the favorites read has still not started
    for (let i = 0; i < 12 && !(S.ui.state.member && hold.q.length === 2 && fav.reads() === 0); i++) { await flush(); if (!S.ui.state.member) for (const r of hold.q.splice(0)) r(); }
    assert.ok(S.ui.state.member && hold.q.length === 2, 'premise: admitted; the book read and the favorites read both wait on a token');
    hold.q.shift()(); await flush(); await flush();
    assert.equal(fav.reads(), 0, 'premise: the released token was the book read\'s, not the favorites read\'s');
    assert.ok(S.ui.state.member && hold.q.length === 1 && fav.reads() === 0, 'premise: admitted; the read waits on its token');
    const readTok = hold.q.shift();
    await reEnterHome(S); assert.equal(heartOf(S, 'x_pizza'), false, 'premise: the cached row, x_pizza not a favorite');
    tapPv(S, 'x_pizza'); await flush();   // the save waits on ITS token
    assert.equal(hold.q.length, 1, 'premise: the save\'s token queued after the read\'s');
    const saveTok = hold.q.shift(); hold.on = false;
    readTok(); await flush(); assert.equal(fav.reads(), 1, 'premise: the read STARTED (its snapshot: no favorites)');
    saveTok(); await flush(); await flush();
    assert.ok(fav.st.favs.includes('x_pizza'), 'premise: the save succeeded on the server');
    held[0](); await flush(); await flush();
    assert.equal(heartOf(S, 'x_pizza'), true, '🔴 r2 S1: the heart stays filled after the older snapshot lands');
    assert.ok((bookOf(st) || []).includes('x_pizza'), '🔴 r2 S1: the persisted book keeps the saved favorite');
  } finally { S.w.close(); }
});
test('Codex r2 P2 schedule 2: one restaurant tapped on, then off, while the first save is pending — every save fails ⇒ NOT a favorite (as confirmed)', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }] }));
  const held = [];
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }], refuse: 'set_unknown', gate: (ep) => (ep === 'setFavorite' ? new Promise((r) => held.push(r)) : null) });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); await reEnterHome(S);
    tapPv(S, 'x_pizza'); await flush(); tapPv(S, 'x_pizza'); await flush();
    assert.equal(heartOf(S, 'x_pizza'), false, 'premise: the last tap shows off');
    for (let i = 0; i < 4; i++) { for (const r of held.splice(0)) r(); await flush(); await flush(); }
    assert.equal(heartOf(S, 'x_pizza'), false, '🔴 r2 S2: no save succeeded ⇒ the heart shows the confirmed state (off)');
    assert.ok(!(bookOf(st) || []).includes('x_pizza'), '🔴 r2 S2: the persisted book is not favorited');
  } finally { S.w.close(); }
});
test('Codex r2: rapid taps coalesce per restaurant — on/off/on while the first save is pending ⇒ ONE save; on/off ⇒ the second save carries the latest wish', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }] }));
  const held = [];
  const fav = favServer({ recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }], gate: (ep) => (ep === 'setFavorite' ? new Promise((r) => held.push(r)) : null) });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); await reEnterHome(S);
    tapPv(S, 'x_pizza'); await flush(); tapPv(S, 'x_pizza'); await flush(); tapPv(S, 'x_pizza'); await flush();
    assert.equal(heartOf(S, 'x_pizza'), true, 'premise: the last tap shows on');
    for (let i = 0; i < 4; i++) { for (const r of held.splice(0)) r(); await flush(); await flush(); }
    assert.deepEqual(writes(fav), ['x_pizza:true'], '🔴 r2 coalesce: on/off/on ⇒ one save (the wish equals what the first save confirmed)');
    assert.equal(heartOf(S, 'x_pizza'), true, '🔴 r2 coalesce: on');
    tapPv(S, 'la_musa'); await flush(); tapPv(S, 'la_musa'); await flush();
    for (let i = 0; i < 4; i++) { for (const r of held.splice(0)) r(); await flush(); await flush(); }
    assert.deepEqual(writes(fav).slice(1), ['la_musa:true', 'la_musa:false'], '🔴 r2 coalesce: on/off ⇒ the settled save is followed by the latest wish');
    assert.ok(!fav.st.favs.includes('la_musa') && heartOf(S, 'la_musa') === false && !(bookOf(st) || []).includes('la_musa'), '🔴 r2 coalesce: the server, the heart and the book end off');
  } finally { S.w.close(); }
});
test('Codex r2: a read racing a write — the read updates CONFIRMED for the untouched restaurant, never for the one with a write in flight', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: [], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }] }));
  const heldR = [], heldW = [];
  const fav = favServer({ favs: ['la_musa'], recent: [{ rid: 'x_pizza', last_at: T0 - DAY_MS }, { rid: 'la_musa', last_at: T0 - 2 * DAY_MS }],   // la_musa: saved on another device
    gate: (ep) => (ep === 'getMyFavorites' ? new Promise((r) => heldR.push(r)) : ep === 'setFavorite' ? new Promise((r) => heldW.push(r)) : null) });
  const { S } = await pedidosBoot({}, { fav, storage: st });
  try {
    await flush(); assert.equal(heldR.length, 1, 'premise: the read is in flight'); await reEnterHome(S);
    tapPv(S, 'x_pizza'); await flush(); assert.equal(heldW.length, 1, 'premise: the x_pizza save is in flight');
    heldR[0](); await flush(); await flush();
    assert.equal(heartOf(S, 'la_musa'), true, '🔴 r2 race: the read lands la_musa (no write of it)');
    assert.equal(heartOf(S, 'x_pizza'), true, '🔴 r2 race: x_pizza keeps the pending wish (its write is in flight)');
    heldW[0](); await flush(); await flush();
    assert.deepEqual([...(bookOf(st) || [])].sort(), ['la_musa', 'x_pizza'], '🔴 r2 race: both confirmed and persisted');
  } finally { S.w.close(); }
});

// ── C1b-P2 / P3 (the functional SBS 11-14, CLASSIFICATION-fx.md; advisor: exact to D-3 r3 9.4): a «Para vos» card's meta is ONE line
// «[★ rating ·] ● Abierto [· Pediste el …]» — no closing time, no fee (16b: it wrapped with a dangling «·» on both layouts); the phone
// header carries the row's «›» like every other phone row. The other rows' cards are unchanged ──
const pvVm = (desk) => { const rows = rowsOf(SC.complete.body), x = rows.find((r) => r.rid === 'x_pizza'), l = rows.find((r) => r.rid === 'la_musa');
  return VM({ desk, auth: 'member', rows, paraVos: [{ r: CappHome.storeOf(x), fav: true, again: '11 nov' }, { r: CappHome.storeOf(l), fav: true, again: null }] }); };
test('C1b-P2 (9.4, 16b): a «Para vos» card\'s meta = «● Abierto · Pediste el …» — no closing time, no fee — on the phone and the desk; the other rows keep theirs', () => {
  for (const desk of [false, true]) {
    const d = dom(CappHome.homeHtml(pvVm(desk))), pv = d.querySelector('.hsec[aria-label="Para vos"]');
    assert.ok(pv, 'premise: the row');
    const metas = [...pv.querySelectorAll('.rcard')].map((c) => [c.dataset.rid, txt(c.querySelector('.meta'))]);
    assert.deepEqual(metas, [['x_pizza', 'Abierto · Pediste el 11 nov'], ['la_musa', 'Abierto']], `🔴 C1B-P2: 9.4's one line (${desk ? 'desk' : 'phone'})`);
    const other = [...d.querySelectorAll('.hsec:not(.paravos) .rcard[data-rid="x_pizza"] .meta')].map(txt);
    // the other rows keep THEIR line: «cierra» on the phone; the desk's one line has none (offers' SBS asm9 D1 — CH-ABIERTO-3 pins both)
    assert.ok(other.length && other.every((t) => (desk ? /^Abierto · \S/.test(t) && !/cierra/.test(t) : /cierra/.test(t))), `the other rows keep their meta (${desk ? 'desk' : 'phone'}): ${other}`);
  }
});
// CH-ABIERTO-3 (advisor 11-15): the «Abierto» meta line was HAND-RESOLVED in the offers ⨯ push merge 8839193d (offers: the desk hides
// «cierra»; push: a «Para vos» card hides «cierra» AND the fee, and adds «Pediste el …»). Each intent pinned on the real renderer
test('CH-ABIERTO-3 (the 8839193d resolution): «Para vos» ⇒ no «cierra», no fee, «Pediste el»; desk ⇒ the fee, no «cierra»; phone ⇒ both', () => {
  const x = rowsOf(SC.complete.body).find((r) => r.rid === 'x_pizza');
  const fee = txt(dom(`<b>${CappHome.feeHtml(CappHome.storeOf(x), 'member')}</b>`).querySelector('b'));
  assert.ok(fee, 'premise: x_pizza shows a fee to a member');
  const metas = (desk) => { const d = dom(CappHome.homeHtml(pvVm(desk)));
    return { pv: txt(d.querySelector('.hsec[aria-label="Para vos"] .rcard[data-rid="x_pizza"] .meta')), all: txt(d.querySelector('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"] .meta')) }; };
  for (const desk of [false, true]) {
    const m = metas(desk);
    assert.ok(!/cierra/.test(m.pv) && !m.pv.includes(fee) && /Pediste el 11 nov/.test(m.pv), `🔴 CH-ABIERTO-3 (a): «Para vos» (${desk ? 'desk' : 'phone'}) = no «cierra», no fee, «Pediste el»: ${m.pv}`);
  }
  const dk = metas(true), ph = metas(false);
  assert.ok(dk.all.includes(fee) && !/cierra/.test(dk.all), `🔴 CH-ABIERTO-3 (b): the desk, not «Para vos» = the fee, no «cierra»: ${dk.all}`);
  assert.ok(/cierra/.test(ph.all) && ph.all.includes(fee), `🔴 CH-ABIERTO-3 (c): the phone, not «Para vos» = «cierra» and the fee: ${ph.all}`);
});
test('C1b-P3 (9.4): the PHONE «Para vos» header carries the row\'s «›» (rownext — the same control as every phone row)', () => {
  const pv = dom(CappHome.homeHtml(pvVm(false))).querySelector('.hsec[aria-label="Para vos"]');
  const b = pv && pv.querySelector('.hd > button.nxt[data-act="rownext"]');
  assert.ok(b, '🔴 C1B-P3: the header «›»');
  assert.equal(b.getAttribute('aria-label'), 'Ver más de Para vos', 'the row label, as the other rows');
  assert.ok(pv.querySelector('.hrow'), 'premise: the row it scrolls');
});

// C1b-P3 (advisor 11-14): the DESK «Para vos» pages 4 at a time with ‹ ›, exactly like «Destacados» (shown only past 4 stores, reset per
// Inicio visit); NO «Ver todo» (no destination is designed — a link to the wrong list would mislead). The phone row scrolls (its «›»).
// The five stores: the directory writer's five_stores scenario (gen-directory.mjs: three DECLARED fake stores beside the two)
test('C1b-P3 (9.4 desk): «Para vos» past 4 stores pages 4 at a time — ‹ › like «Destacados» (prev disabled on the first page, next on the last; clamped), no «Ver todo»; ≤ 4 ⇒ no arrows; the phone is never paged', () => {
  const rows = rowsOf(SC.five_stores.body), pv = rows.map((r) => ({ r: CappHome.storeOf(r), fav: true, again: null })), ids = rows.map((r) => r.rid);
  assert.equal(ids.length, 5, 'premise: the writer\'s five stores');
  const at = (over) => dom(CappHome.homeHtml(VM({ desk: true, auth: 'member', rows, paraVos: pv, ...over }))).querySelector('.hsec[aria-label="Para vos"]');
  const state = (sec) => ({ cards: [...sec.querySelectorAll('.rcard')].map((c) => c.dataset.rid), prev: sec.querySelector('.hd [data-act="pv-prev"]'), next: sec.querySelector('.hd [data-act="pv-next"]') });
  const p0 = state(at({}));
  assert.deepEqual(p0.cards, ids.slice(0, 4), '🔴 C1B-P3: the first page = 4 cards');
  assert.ok(p0.prev && p0.prev.disabled && p0.next && !p0.next.disabled, '🔴 C1B-P3: ‹ disabled, › live on the first page');
  assert.equal(p0.prev.getAttribute('aria-label'), 'Anterior · Para vos', 'the arrows\' labels, as «Destacados»');
  const p1 = state(at({ pvPage: 1 }));
  assert.deepEqual(p1.cards, ids.slice(4), '🔴 C1B-P3: the second page');
  assert.ok(!p1.prev.disabled && p1.next.disabled, '🔴 C1B-P3: › disabled on the last page');
  assert.deepEqual(state(at({ pvPage: 9 })).cards, ids.slice(4), 'clamped to the last page');
  assert.equal(at({}).querySelector('.hd [data-act="seeall"]'), null, '🔴 C1B-P3: no «Ver todo» on «Para vos»');
  const two = state(at({ paraVos: pv.slice(0, 2) }));
  assert.ok(!two.prev && !two.next && two.cards.length === 2, '≤ 4 stores ⇒ no arrows');
  const ph = dom(CappHome.homeHtml(VM({ desk: false, auth: 'member', rows, paraVos: pv, pvPage: 1 }))).querySelector('.hsec[aria-label="Para vos"]');
  assert.deepEqual([...ph.querySelectorAll('.rcard')].map((c) => c.dataset.rid), ids, 'the phone: every card in its scrolling row (never paged)');
});
test('C1b-P3 (shell): a desk member taps › ⇒ the next «Para vos» page; the next Inicio entry starts again at the first page', async () => {
  const rids = rowsOf(SC.five_stores.body).map((r) => r.rid);
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: rids, recent: [] }));
  const { S } = await pedidosBoot({}, { fav: favServer({ favs: rids }), storage: st, dirScript: ['five_stores'], media: fakeMedia(true) });
  try {
    const cards = () => [...S.qa('.hsec[aria-label="Para vos"] .rcard')].map((c) => c.dataset.rid);
    await flush(); await reEnterHome(S); await until(() => PV(S)); await flush();   // the row is decided at a visit's first paint (rule 7): the next entry
    assert.deepEqual(cards(), rids.slice(0, 4), '🔴 C1B-P3: the desk\'s first page = 4 cards (the cached book)');
    S.click('.hsec[aria-label="Para vos"] [data-act="pv-next"]'); await flush();
    assert.deepEqual(cards(), rids.slice(4), '🔴 C1B-P3: › shows the next page');
    await reEnterHome(S); await until(() => PV(S)); await flush();
    assert.deepEqual(cards(), rids.slice(0, 4), '🔴 C1B-P3: a new Inicio visit starts at the first page');
  } finally { S.w.close(); }
});

// rule 11 (owed SBS 11-14, advisor ruling): Inicio's cards read the ARRIVAL WINDOW — delivery and, under the «Pickup» filter, «Listo en
// {a}–{b} min» — never a lone «≈ N min» / «N min» (the filter chip «Menos de 30 min» is a filter, not a time the order takes)
test('rule 11 guard (Inicio): every store card\'s time is a window — delivery and the Pickup filter', async () => {
  const S = bootShell(); await flush();
  try {
    const lone = (s) => (s.replace(/\s+/g, ' ').match(/(?:\d+\s*–\s*)?≈?\s*\d+\s*min\b/g) || []).filter((m) => !/\d+\s*–\s*\d+\s*min/.test(m));
    const all = () => S.qa('.rcard, .scard').map((c) => txt(c)), cards = () => S.qa('.scard').map((c) => txt(c));   // every card is scanned; the pickup window is «Destacados»' (scard; the list cards keep the delivery window)
    assert.ok(cards().length, 'premise: store cards');
    assert.deepEqual(all().flatMap(lone), [], '🔴 R11-HOME: delivery');
    const pk = S.q('.fchip[data-val="pickup"]'); assert.ok(pk, 'premise: the Pickup filter');
    S.click(pk); await flush();
    assert.equal(S.q('.fchip[data-val="pickup"]').getAttribute('aria-pressed'), 'true', 'premise: the Pickup filter is on');
    assert.deepEqual(all().flatMap(lone), [], '🔴 R11-HOME: pickup');
    assert.ok(cards().some((c) => /Listo en \d+–\d+ min/.test(c)), `the pickup window shows: ${cards().join(' | ')}`);
  } finally { S.w.close(); }
});

// ── push stage 2 (MOCKUP-capp-push r1, owner-approved 11-14): the shell's wiring. The server is 3a's REAL customer-push.js at
// 472177443 (APPROVED: install_id, the prefs rev CAS, a register never consents; refLoader: the module + its require closure from ONE sha) over 3a's strict RTDB double; the phone is the fake of
// @capacitor/push-notifications 8.1.1 (capp-push.test PUSH-PIN) behind a Capacitor bridge present before the shell mounts ──
const { refLoader: pushRef } = await import('./test/ref-require.mjs');
const { createFakePushPlugin } = await import('./test/fake-push-plugin.mjs');
const PUSH_3A = refLoader3a();
function refLoader3a() { const R = pushRef(join(HERE, '..'), '4721774431f6c93dd51b7bf3d523e4ac791dc126'); return { CP: R.require('xpizza-functions/customer-push.js'), fakeRtdb: R.require('xpizza-functions/test/_fake-rtdb-sdk.js').fakeRtdb }; }
function pushServer3a({ failSet = false, failUnreg = () => false, policy = null } = {}) {
  const db = PUSH_3A.fakeRtdb({ ...(policy ? { platform_config: { push: policy } } : {}), user_profiles: { u_ana: { phone: '50496123344', phone_hash: 'ph_a', created_at: 1, last_login: 1 } } }, { strict: true });
  const sub = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8')).sub; } catch (_) { return null; } };
  const auth = { verifyIdToken: async (t) => { const u = sub(t); if (!u) throw new Error('bad token'); return { uid: u, customer: true }; } };
  const h = PUSH_3A.CP.makeCustomerPush({ getDatabase: () => db, getAuth: () => auth, now: () => T0, checkRateLimit: async () => ({ allowed: true }) });
  const calls = []; let held = null;   // holdNext(name): that call's ANSWER (the server already acted) waits for the release (Codex #523 #4)
  const handler = async (url, init = {}) => {
    const u = new URL(url), name = u.pathname.split('/').pop(), headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? JSON.parse(init.body) : undefined; calls.push({ name, url, headers, body });
    if (failSet && name === 'setCustomerPushPrefs') return { status: 503, json: async () => ({ ok: false, reason: 'unavailable' }) };
    if (name === 'unregisterCustomerPushToken' && failUnreg()) return { status: 503, json: async () => ({ ok: false, reason: 'unavailable' }) };
    const req = { method: init.method || 'GET', query: Object.fromEntries(u.searchParams), body, headers, get: (x) => headers[String(x).toLowerCase()] };
    const res = { code: 200, body: null, set() { return res; }, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
    const e = console.error; console.error = () => {}; try { await h[name](req, res); } finally { console.error = e; }
    if (held && held.name === name) { const x = held; held = null; await x.p; }
    return { status: res.code, json: async () => res.body };
  };
  // another of the person's devices, straight to 3a (same session identity)
  const other = async (name, body) => { const r = await handler(`https://fn.test/${name}?context=platform`, { method: 'POST', headers: { 'x-firebase-id-token': TOK('u_ana') }, body: JSON.stringify(body) }); calls.pop(); return r.json(); };
  return { db, calls, handler, other, holdNext: (name) => { let r; held = { name, p: new Promise((x) => { r = x; }) }; return r; }, prefs: () => { const p = db.get(`${PUSH_3A.CP.PREFS}/u_ana`) || {}; return [p.pedidos, p.promociones, p.rev]; }, tokens: () => Object.keys(db.get(PUSH_3A.CP.TOKENS) || {}).length };
}
const PUSH_RT = { ...G7_RUNTIME, guestCardOnly: undefined, push: true, rtdbBase: 'https://rtdb.test' };
async function pushBoot({ fake = {}, platform = 'android', runtime = PUSH_RT, storage, srv = pushServer3a(), noBridge = false, fbOpts, db = { u_ana: {} }, orders, del } = {}) {
  const f = createFakePushPlugin(fake);
  const { ES, made } = fakeES();
  const pre = noBridge ? null : (w) => { w.Capacitor = { getPlatform: () => platform, Plugins: { PushNotifications: f.plugin } }; };
  const r = await pedidosBoot(db, { ...(orders ? { orders } : {}), ...(del ? { del } : {}), storage: storage || g7Store(G7_PROFILE({ promos: true })), runtime, push: srv, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh56' })), geolocation: GEO_OK2,
    readPublic: async (u) => ({ ok: true, json: async () => (u.includes('/display_number') ? 47 : null) }), mountExtra: { EventSource: ES }, ...(pre ? { preMount: pre } : {}), ...(fbOpts ? { fbOpts } : {}) });
  return { ...r, f, srv, made };
}
const pushTxt = (S) => txt(S.q('.mk-num span'));
const osAsks = (f) => f.of('checkPermissions').length + f.of('requestPermissions').length + f.of('register').length;   // the tap listener is not an ask
// C-4 iOS (advisor 12-08): the platform comes from the bridge (Capacitor.getPlatform()) — on an iPhone the shell registers `ios` end to end:
// the body, 3a's REAL handler accepting and STORING it, and no Android channel ever made (the driver app's hard-coded 'android' is not ours)
test('PUSH-SHELL-IOS (C-4 iOS): on iOS the shell registers platform «ios» end to end — the body, 3a\'s real handler stores it, no channels', async () => {
  const { S, f, srv } = await pushBoot({ platform: 'ios' });
  try {
    await shellPlaceTolerant(S); await until(() => S.q('.mk-num'));
    S.click('.px-ask [data-act="push-on"]'); await until(() => !S.q('.px-ask'));
    const reg = srv.calls.find((c) => c.name === 'registerCustomerPushToken');
    assert.ok(reg, 'premise: registered');
    assert.equal(reg.body.platform, 'ios', '🔴 PUSH-SHELL-IOS: the body says ios (from Capacitor.getPlatform())');
    assert.equal(srv.tokens(), 1, '🔴 PUSH-SHELL-IOS: 3a\'s real handler accepted it');
    assert.ok(JSON.stringify(srv.db.get(PUSH_3A.CP.TOKENS) || {}).includes('"platform":"ios"'), '🔴 PUSH-SHELL-IOS: …and stored platform ios');
    assert.deepEqual(f.of('createChannel'), [], '🔴 PUSH-SHELL-IOS: no Android channel on iOS');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-1 (frames 1 → 1d): a member\'s «Pedido recibido» shows the soft card under the status line; «Activar avisos» ⇒ the system prompt, the token to 3a under the member\'s ID token, the toast only, the card gone, the order line', async () => {
  const { S, f, srv } = await pushBoot();
  try {
    await shellPlaceTolerant(S); await until(() => S.q('.mk-num'));
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', 'premise');
    const card = S.q('.mk-sheet .px-ask'); assert.ok(card, '🔴 PUSH-SHELL-1: the soft card');
    assert.ok(card.previousElementSibling && card.previousElementSibling.classList.contains('mk-status'), '🔴 PUSH-SHELL-1: right under the status line (frame 1)');
    assert.equal(pushTxt(S), '· Te avisamos por WhatsApp', 'before opt-in: v6\'s line');
    assert.equal(osAsks(f), 0, '🔴 PUSH-SHELL-1: nothing asks the OS before the tap');
    S.click('.px-ask [data-act="push-on"]'); await until(() => !S.q('.px-ask'));
    assert.equal(f.of('requestPermissions').length, 1, 'the system prompt, once');
    const reg = srv.calls.find((c) => c.name === 'registerCustomerPushToken');
    assert.deepEqual(reg.body, { token: 'fcm_tok_test_0001', platform: 'android', app_build: reg.body.app_build, install_id: reg.body.install_id, pedidos: true, promociones: false }, '🔴 PUSH-SHELL-1: §6b — pedidos on, ofertas off');
    assert.match(reg.body.install_id, /^[A-Za-z0-9_-]{16,64}$/, '🔴 PUSH-SHELL-1: this installation\'s id');
    assert.equal(JSON.parse(Buffer.from(reg.headers['x-firebase-id-token'].split('.')[1], 'base64url').toString()).sub, 'u_ana', '🔴 PUSH-SHELL-1: under the member\'s ID token');
    assert.equal(srv.tokens(), 1, '3a stored the token');
    assert.equal(txt(S.q('#toast')), 'Avisos activados', '🔴 PUSH-SHELL-1: the toast only (frame 1d)');
    assert.equal(pushTxt(S), '· Te avisamos con una notificación', '🔴 PUSH-SHELL-1: the order line once push is on');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-2: «Ahora no» ⇒ the card goes, nothing asks the OS, the snooze is kept; an OS denial ⇒ the card goes and the line stays WhatsApp', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, f } = await pushBoot({ storage: st });
  try {
    await shellPlaceTolerant(S); await until(() => S.q('.px-ask') && S.q('.mk-num'));
    S.click('.px-ask [data-act="push-later"]'); await flush();
    assert.equal(S.q('.px-ask'), null, '🔴 PUSH-SHELL-2: «Ahora no» ⇒ gone'); assert.equal(osAsks(f), 0, 'the OS never asked');
    assert.equal(JSON.parse(st.getItem('capp:push:v1')).snoozes, 1, '🔴 PUSH-SHELL-2: the snooze is kept (30 days, owner Q2)');
  } finally { S.w.close(); }
  const D = await pushBoot({ fake: { onRequest: 'denied' } });
  try {
    await shellPlaceTolerant(D.S); await until(() => D.S.q('.px-ask') && D.S.q('.mk-num'));
    D.S.click('.px-ask [data-act="push-on"]'); await until(() => !D.S.q('.px-ask'));
    assert.equal(D.srv.calls.length, 0, 'denied ⇒ nothing sent'); assert.equal(pushTxt(D.S), '· Te avisamos por WhatsApp', '🔴 PUSH-SHELL-2: denied ⇒ the WhatsApp line stays');
    assert.notEqual(txt(D.S.q('#toast')), 'Avisos activados');
  } finally { D.S.w.close(); }
});
test('PUSH-SHELL-3 (notificaciones 2b, owner 11-16): ONE «Notificaciones» row right after Direcciones, no «Promociones»; its grouped screen — the phone switches are the push consent (setPrefs under the member\'s token); a refused save reverts', async () => {
  const { S, srv } = await pushBoot();
  try {
    S.click('.tabbar [data-tab="account"]'); await flush();
    const rows = g7Rows(S); assert.equal(rows[rows.indexOf(rows.find((r) => r.startsWith('Direcciones'))) + 1], 'Notificaciones Pedidos y ofertas', '🔴 PUSH-SHELL-3: right after Direcciones (the email + WhatsApp consent is on ⇒ «Pedidos y ofertas»)');
    assert.equal(rows.filter((r) => r.startsWith('Notificaciones')).length, 1, '🔴 NOTIFS-ONE-ROW: ONE row'); assert.ok(!rows.some((r) => r.startsWith('Promociones')), '🔴 NOTIFS-ONE-ROW: no «Promociones» row');
    S.click('[data-act="sub-notifs"]'); await flush(); await flush();
    assert.equal(txt(S.q('.topbar h1')), 'Notificaciones'); assert.equal(S.w.document.title, 'Notificaciones · Sherpa');
    const sw = (k) => S.q(`.switch[data-k="${k}"]`);
    assert.deepEqual([sw('pedidos').getAttribute('aria-checked'), sw('promociones').getAttribute('aria-checked')], ['false', 'false'], 'not registered ⇒ both off');
    S.click(sw('pedidos')); await until(() => srv.calls.some((c) => c.name === 'registerCustomerPushToken'));
    await until(() => sw('pedidos') && sw('pedidos').getAttribute('aria-checked') === 'true');
    assert.deepEqual(srv.calls.find((c) => c.name === 'registerCustomerPushToken').body.pedidos, true, '🔴 PUSH-SHELL-3: «Pedidos · En tu teléfono» on = the opt-in');
    S.click(sw('promociones')); await until(() => srv.calls.some((c) => c.name === 'setCustomerPushPrefs')); await flush();
    assert.deepEqual(srv.calls.find((c) => c.name === 'setCustomerPushPrefs').body, { pedidos: true, promociones: true, expected_rev: 1 }, '🔴 PUSH-SHELL-3: «Ofertas · En tu teléfono» on = setPrefs (consent per channel), on the rev it was drawn from');
    assert.deepEqual([(srv.db.get(`${PUSH_3A.CP.PREFS}/u_ana`) || {}).offers_consent].map((o) => o && [o.channel, o.value]), [['push', true]], '3a recorded the push-offers consent');
    assert.equal(sw('promociones').getAttribute('aria-checked'), 'true');
    S.click('[data-act="notifs-back"]'); await flush();
    assert.ok(g7Rows(S).includes('Notificaciones Pedidos y ofertas'), '🔴 PUSH-SHELL-3: the row\'s subtitle');
  } finally { S.w.close(); }
  const F = await pushBoot({ srv: pushServer3a({ failSet: true }), fake: { permission: 'granted' } });
  try {
    F.S.click('.tabbar [data-tab="account"]'); await flush(); F.S.click('[data-act="sub-notifs"]'); await flush();
    F.S.click('.switch[data-k="pedidos"]'); await until(() => F.S.q('.switch[data-k="pedidos"]').getAttribute('aria-checked') === 'true');
    F.S.click('.switch[data-k="promociones"]'); await until(() => F.srv.calls.some((c) => c.name === 'setCustomerPushPrefs')); await flush(); await flush();
    assert.equal(F.S.q('.switch[data-k="promociones"]').getAttribute('aria-checked'), 'false', '🔴 PUSH-SHELL-3: refused ⇒ back to its value');
    assert.equal(txt(F.S.q('#toast')), 'No se guardó el cambio. Intentá de nuevo.');
  } finally { F.S.w.close(); }
});
test('NOTIFS-SAME-CONSENT (2b, native): «Por correo y WhatsApp» writes ONLY G7\'s consent (setPromos, the same body) and the phone «Ofertas» ONLY the push prefs — never each other\'s', async () => {
  const { S, srv, g } = await pushBoot({ fake: { permission: 'granted' } });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush(); await until(() => S.q('.switch[data-k="pedidos"]') && S.q('.switch[data-k="pedidos"]').getAttribute('aria-disabled') === null);
    const pushN = () => srv.calls.filter((c) => c.name !== 'getCustomerPushPrefs').length;
    const p0 = pushN(); S.click('[data-act="promos"]'); await flush(); await flush();
    assert.deepEqual(g.sent.filter((x) => x[0] === 'setPromos').map((x) => [x[1], x[2]]), [[{ context: 'platform', value: false }, TOK('u_ana')]], '🔴 NOTIFS-SAME-CONSENT: the email + WhatsApp switch = setPromos, G7\'s body');
    assert.equal(pushN(), p0, '🔴 NOTIFS-SAME-CONSENT: no push call for the email + WhatsApp consent');
    S.click('.switch[data-k="promociones"]'); await until(() => srv.calls.some((c) => c.name === 'registerCustomerPushToken' || c.name === 'setCustomerPushPrefs')); await flush(); await flush();
    assert.equal(g.sent.filter((x) => x[0] === 'setPromos').length, 1, '🔴 NOTIFS-SAME-CONSENT: the phone offers switch never writes the email + WhatsApp consent');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-4 (frame 2 denied, owner Q5): the OS denied ⇒ the quiet card, both switches off + inert; «Abrir Ajustes» is the host event open-os-settings; the row reads «Apagadas en tu teléfono»', async () => {
  const { S, srv } = await pushBoot({ fake: { permission: 'denied' } });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await until(() => S.q('.px-quiet'));
    assert.equal(txt(S.q('.px-quiet .t b')), 'Avisos apagados');
    assert.equal(S.qa('.switch[aria-disabled="true"]').length, 2); assert.equal(S.q('[data-act="push-pref"]'), null, '🔴 PUSH-SHELL-4: no live phone switch');
    assert.ok(S.q('button.switch[data-act="promos"]') && promosRow(S).getAttribute('aria-disabled') === null, '🔴 NOTIFS-DENIED-SHELL: the email + WhatsApp consent stays live');
    S.click('.px-quiet [data-act="push-settings"]'); await flush();
    assert.deepEqual(S.events.filter((e) => e[0] === 'open-os-settings'), [['open-os-settings', {}]], '🔴 PUSH-SHELL-4: the host opens Ajustes');
    S.click('[data-act="notifs-back"]'); await flush();
    assert.ok(g7Rows(S).includes('Notificaciones Apagadas en tu teléfono'), '🔴 PUSH-SHELL-4: the denied subtitle');
    assert.equal(srv.calls.filter((c) => c.name !== 'getCustomerPushPrefs').length, 0, 'nothing registered');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-GATE: the push UI renders ONLY behind the native push flag — flag off, the web, a guest or no bridge ⇒ no card, no phone rows, no denied card, not one plugin call (the member\'s «Notificaciones» row and screen stay: 2b, advisor 11-16)', async () => {
  for (const [what, o] of [['flag off', { runtime: { ...PUSH_RT, push: undefined } }], ['web', { platform: 'web' }], ['no bridge', { noBridge: true }], ['denied, flag off', { runtime: { ...PUSH_RT, push: undefined }, fake: { permission: 'denied' } }]]) {
    const { S, f, srv } = await pushBoot(o);
    try {
      await shellPlaceTolerant(S); await until(() => S.q('.mk-num'));
      assert.equal(S.q('.px-ask'), null, `🔴 PUSH-GATE ${what}: no card`); assert.equal(pushTxt(S), '· Te avisamos por WhatsApp', `${what}: v6's line`);
      S.click('[data-act="order-close"]'); await flush(); S.click('.tabbar [data-tab="account"]'); await flush();
      assert.ok(g7Rows(S).includes('Notificaciones Pedidos y ofertas'), `🔴 NOTIFS-ONE-ROW ${what}: the member's ONE row (no push in its subtitle)`);
      S.click('[data-act="sub-notifs"]'); await flush(); await flush();
      assert.equal(S.q('[data-act="push-pref"]'), null, `🔴 PUSH-GATE ${what}: no phone rows`); assert.ok(S.q('button.switch[data-act="promos"]'), `${what}: the consent switch`);
      assert.equal(S.q('.px-quiet'), null, `🔴 PUSH-GATE ${what}: no denied card`);
      assert.equal(f.calls.length + srv.calls.length, 0, `🔴 PUSH-GATE ${what}: no plugin / server call`);
    } finally { S.w.close(); }
  }
  // a guest: the SAME native boot as a member's (flag on, the signup runtime, the bridge) signed out — only the member gate stands
  // (the token is a member's); the slot-11-14 sweep showed the old guest boot (no signup runtime) could never draw the card at all
  const { S: G, f } = await pushBoot({ fbOpts: { persisted: null }, storage: memStorage({}) });
  try {
    await shellPlaceTolerant(G); await until(() => G.q('.mk-num'));
    assert.equal(G.q('.px-ask'), null, '🔴 PUSH-GATE: a guest ⇒ no card'); assert.equal(osAsks(f), 0, 'a guest ⇒ nothing asks the OS');
  } finally { G.w.close(); }
});
test('PUSH-SHELL-5 (rule 20): «Cerrar sesión» ⇒ 3a forgets THIS token under the still-valid session, the phone deletes it, THEN the SDK signs out', async () => {
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' } });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1);
    S.click('[data-act="notifs-back"]'); await flush();
    const order = []; const un = f.plugin.unregister; f.plugin.unregister = async () => { order.push('plugin'); return un(); };
    const outs = fb.calls.out;
    S.click('[data-act="signout"]'); await until(() => fb.calls.out > outs);
    assert.equal(srv.tokens(), 0, '🔴 PUSH-SHELL-5: 3a forgot the token');
    const unr = srv.calls.find((c) => c.name === 'unregisterCustomerPushToken'); assert.deepEqual(unr.body, { token: 'fcm_tok_test_0001' });
    assert.deepEqual(order, ['plugin'], '🔴 PUSH-SHELL-5: the phone deleted it');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-6: a tapped order push opens THAT order — the device\'s live one ⇒ its screen', async () => {
  const { S, f } = await pushBoot();
  try {
    await shellPlaceTolerant(S); await until(() => S.q('.mk-num'));
    S.click('[data-act="order-close"]'); await flush();
    assert.equal(S.q('.mk-title'), null, 'premise: off the order');
    const id = S.q('.ocard.active [data-act="go-order"]').dataset.oid;
    f.tap({ order_id: id }); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', '🔴 PUSH-SHELL-6: the tap opens its live screen');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-7 (3a e73a605a2): a STALE save re-reads and re-applies the person\'s own switch on what another device set — never a blind overwrite', async () => {
  const { S, srv } = await pushBoot({ fake: { permission: 'granted' } });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); await flush();
    assert.deepEqual(srv.prefs(), [true, false, 1], 'premise: rev 1');
    assert.equal((await srv.other('setCustomerPushPrefs', { pedidos: false, promociones: false, expected_rev: 1 })).ok, true, 'premise: another device turned «Mis pedidos» off (rev 2)');
    S.click('.switch[data-k="promociones"]'); await until(() => srv.prefs()[2] === 3); await flush(); await flush();
    assert.deepEqual(srv.prefs(), [false, true, 3], '🔴 PUSH-SHELL-7: the other device\'s «Mis pedidos» off is KEPT; the person\'s «Ofertas» on is applied');
    assert.deepEqual(srv.calls.filter((c) => c.name === 'setCustomerPushPrefs').map((c) => c.body.expected_rev), [1, 2], '🔴 PUSH-SHELL-7: stale ⇒ re-applied once on the current rev');
    assert.deepEqual(['pedidos', 'promociones'].map((k) => S.q(`.switch[data-k="${k}"]`).getAttribute('aria-checked')), ['false', 'true'], 'the switches show the server\'s truth');
    assert.notEqual(txt(S.q('#toast')), 'No se guardó el cambio. Intentá de nuevo.');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-8 (3a e73a605a2): GET prefs 503 (an unreadable policy) ⇒ the switches stay as last known and INERT, with no error copy', async () => {
  const { S, srv } = await pushBoot({ fake: { permission: 'granted' }, srv: pushServer3a({ policy: { v: 1, promo_daily_max: -5, promo_weekly_max: 1, quiet_from: 0, quiet_to: 0 } }) });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await until(() => srv.calls.some((c) => c.name === 'getCustomerPushPrefs')); await flush();
    assert.equal(S.qa('.switch[aria-disabled="true"]').length, 2, '🔴 PUSH-SHELL-8: both inert');
    S.click('.switch[data-k="pedidos"]'); await flush();
    assert.equal(srv.calls.filter((c) => c.name !== 'getCustomerPushPrefs').length, 0, '🔴 PUSH-SHELL-8: an inert switch sends nothing');
    assert.equal(S.q('.px-quiet'), null, 'no denied card'); assert.ok(!/No se guard|error/i.test(txt(S.q('.scroller'))), '🔴 PUSH-SHELL-8: no error copy');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-9 (3a e73a605a2): «Activar avisos» when the person\'s prefs already say «Mis pedidos» off (another device) ⇒ the register leaves them, the shell applies the person\'s choice — then the toast and the line', async () => {
  const srv = pushServer3a();
  await srv.other('registerCustomerPushToken', { token: 'fcm_other_device', platform: 'ios', app_build: '1', install_id: 'other-install-000001', pedidos: false, promociones: false });
  const { S } = await pushBoot({ srv });
  try {
    await shellPlaceTolerant(S); await until(() => S.q('.px-ask') && S.q('.mk-num'));
    S.click('.px-ask [data-act="push-on"]'); await until(() => !S.q('.px-ask')); await flush();
    assert.deepEqual(srv.prefs(), [true, false, 2], '🔴 PUSH-SHELL-9: the person\'s «Activar avisos» is applied (rev CAS)');
    assert.equal(txt(S.q('#toast')), 'Avisos activados'); assert.equal(pushTxt(S), '· Te avisamos con una notificación');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-10 (3a 472177443: a register never consents): «Ofertas de Sherpa» turned on BEFORE push is on ⇒ the opt-in, then setPrefs applies the person\'s switch — the push-offers consent recorded, «Mis pedidos» as they chose (off)', async () => {
  const { S, srv } = await pushBoot({ fake: { permission: 'granted' } });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="promociones"]'); await until(() => srv.calls.some((c) => c.name === 'setCustomerPushPrefs')); await flush(); await flush();
    assert.deepEqual(srv.calls.find((c) => c.name === 'registerCustomerPushToken').body.promociones, true, 'the register carries the choice (the server ignores it)');
    assert.deepEqual(srv.prefs(), [false, true, 2], '🔴 PUSH-SHELL-10: the person\'s «Ofertas» applied by setPrefs (rev 1 → 2)');
    const oc = (srv.db.get(`${PUSH_3A.CP.PREFS}/u_ana`) || {}).offers_consent;
    assert.deepEqual(oc && [oc.channel, oc.value], ['push', true], '🔴 PUSH-SHELL-10: the consent comes from the switch\'s setPrefs');
    assert.deepEqual(['pedidos', 'promociones'].map((k) => S.q(`.switch[data-k="${k}"]`).getAttribute('aria-checked')), ['false', 'true']);
    assert.equal(txt(S.q('#toast')), 'Avisos activados');
  } finally { S.w.close(); }
});

// ── Codex r1 (REVISE #1, 11-15) — the shell items; RED at 9ecfb0982 (proven in the slot) ──
const pushHeld = (st) => JSON.parse(st.getItem('capp:push:v1') || '{}');
const flushN = async (n = 8) => { for (let i = 0; i < n; i++) await flush(); };
const toNotifs = async (S) => { S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush(); await flush(); };
const optIn = async (S, srv) => { await toNotifs(S); S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); };
// ── Codex #492 (identity audit, 11-28): a member CAN change IN PLACE — a native switch REFUSED (its push invalidation owed: the device
// unregister fails) takes no restart, and the checkout's re-authentication «Listo» then admits the new person in this same mount
// (restarts 0, the stamp his). The favourites book of the previous person must not survive that admission, and her in-flight heart
// taps and late answers must never act in the later session. Real writers: the sheet the checkout's «Volver a entrar» opens (ctx
// 'reauth'), 3a's push handlers, the favourites server; the fault is the device's unregister failing ──
async function inPlaceBoot({ hold = null, oldReply = null, success = false, db = {}, orders = undefined, rgate = undefined } = {}) {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const fa = favServer({ favs: ['x_pizza'], recent: [{ rid: 'la_musa', last_at: T0 - DAY_MS }], refuse: success ? null : 'set_too_many', gate: (ep) => (ep === 'setFavorite' && oldReply ? oldReply.p : null) });
  const fbFav = favServer({ favs: success ? ['x_pizza'] : [], recent: [] });
  const f = createFakePushPlugin({ permission: 'granted', unregisterFails: () => true }), srv = pushServer3a(), g = g7Server();
  let sheet = null, W = null, target = 'u_bob';
  const mo = Object.keys(db).length ? myOrdersServer(db, { orders: orders || {}, rgate: rgate || null }) : null;   // Codex #518: her orders + the held receipt read
  const api = async (u, i) => {
    const ep = u.split('?')[0].split('/').pop();
    if (ep === 'getMyOrders' && mo) return mo.handler(u, i);
    if (ep === 'getMyFavorites' || ep === 'setFavorite') return (subOf(i.headers['x-firebase-id-token']) === 'u_ana' ? fa : fbFav).handler(u, i);
    if (/CustomerPush/.test(ep)) return srv.handler(u, i);
    if (['getSignupConfig', 'sendOtp', 'verifyOtp'].includes(ep)) return signupServer({ ...ANA, token: 'ct:' + target }).fetch(u, i);
    return g.fetch(u, i);
  };
  const { S, fb } = await pedidosBoot(db, { storage: st, runtime: { ...PUSH_RT, native: true },
    apiFetch: (u, i) => (u.startsWith('/x/q') ? quoteOk(u, i) : Promise.resolve({ status: 400, ok: false, json: async () => ({ ok: false, error: 'guest_cash_not_allowed' }) })),
    geolocation: GEO_OK2, fbOpts: { hold },
    preMount: (w) => { W = w; w.Capacitor = { getPlatform: () => 'android', Plugins: { PushNotifications: f.plugin } }; },
    mountExtra: { signupFetch: api, CappSignup: { createSignup: (o) => { sheet = W.CappSignup.createSignup(o); return sheet; } } } });
  await optIn(S, srv); await flush();
  // the re-authentication as `uid` through the real sheet ('reauth'), ending at «Listo»; viaUi: opened by the checkout's own button
  async function signAs(uid, { viaUi = false } = {}) {
    target = uid;
    if (viaUi) { S.ui.nav.tab({ name: 'home' }); await flush(); await shellPlaceTolerant(S); assert.ok(S.q('[data-act="reauth"]'), 'premise: the checkout offers «Volver a entrar»'); S.click('[data-act="reauth"]'); }
    else sheet.open({ ctx: 'reauth' });
    await flush();
    const h = suHost(S), ph = h.querySelector('#su-phone'); ph.value = '99990000'; ph.dispatchEvent(new S.w.Event('input', { bubbles: true }));
    S.click(h.querySelector('[data-su="phone-go"]')); await flush();
    const b = h.querySelector('[data-su-otp="0"]'); b.value = '482913'; b.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click(h.querySelector('[data-su="verify"]')); await flush(); await flush(4000);
    assert.ok(h.querySelector('[data-su="finish"]'), 'premise: the sheet waits on «Listo»');
    assert.equal(S.q('#swap'), null, 'premise: the native switch was refused (no restart overlay)');
    S.click(h.querySelector('[data-su="finish"]')); await flush(); await flush();
    assert.equal(S.ui.state.member && S.ui.state.member.uid, uid, 'premise: this same mount admitted ' + uid);
    assert.equal(S.replaced.length, 0, 'premise: no restart');
  }
  return { S, fb, st, fa, fbFav, signAs };
}
test('REFUSED-RELOAD (Codex #523, replaces the C-1b in-place / V3-XDEV-REFUSED cells): the checkout\'s «Volver a entrar» as Bob while Ana is applied ⇒ the refused native switch ends in the reload — the overlay, nothing of hers left, never an in-place admission', async () => {
  const { S, st } = await inPlaceBoot();
  try {
    assert.ok(st.getItem('capp:fav:u_ana'), 'premise: Ana\'s book is on the device');
    S.ui.nav.tab({ name: 'home' }); await flush(); await shellPlaceTolerant(S); assert.ok(S.q('[data-act="reauth"]'), 'premise: the checkout offers «Volver a entrar»'); S.click('[data-act="reauth"]'); await flush();
    const h = suHost(S), ph = h.querySelector('#su-phone'); ph.value = '99990000'; ph.dispatchEvent(new S.w.Event('input', { bubbles: true }));
    S.click(h.querySelector('[data-su="phone-go"]')); await flush();
    const b = h.querySelector('[data-su-otp="0"]'); b.value = '482913'; b.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click(h.querySelector('[data-su="verify"]')); await flush(); await flush(4000);
    const fin = h.querySelector('[data-su="finish"]'); if (fin) { S.click(fin); await flush(); await flush(); }   // «Listo», if still offered, admits nothing
    assert.ok(S.q('#swap'), '🔴 REFUSED-RELOAD: the refused switch shows the restart overlay');
    assert.equal(S.replaced.length, 1, '🔴 REFUSED-RELOAD: the page reloads at once');
    assert.notEqual(S.ui.state.member && S.ui.state.member.uid, 'u_bob', '🔴 REFUSED-RELOAD: never an in-place admission of Bob');
    assert.equal(st.getItem('capp:fav:u_ana'), null, '🔴 REFUSED-RELOAD: her book leaves the device');
    assert.notEqual(st.getItem(OWNER), 'u:u_ana', '🔴 REFUSED-RELOAD: her stamp leaves the device');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-11 (Codex r1 P1-1): the uid switches WHILE an opt-in waits on the OS ⇒ nothing is sent under the new person\'s token (no register, no consent, no prefs of theirs); the token minted for A meanwhile is invalidated', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ storage: st });
  try {
    await toNotifs(S);
    let release; const gate = new Promise((r) => { release = r; }); const asked = []; const rq = f.plugin.requestPermissions;
    f.plugin.requestPermissions = async () => { asked.push(1); await gate; return rq(); };
    S.click('.switch[data-k="promociones"]'); await until(() => asked.length === 1);
    st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));   // B is a COMPLETED member: admitted on the switch
    const sdk = await fb.loadSdk(); await sdk.authMod.signInWithCustomToken(null, 'ct:u_bob'); await flushN(4);
    release(); await until(() => f.of('register').length === 1); await flushN();
    const bob = srv.calls.filter((c) => /CustomerPush/.test(c.name) && subOf(c.headers['x-firebase-id-token']) === 'u_bob').map((c) => c.name);
    assert.deepEqual(bob, [], '🔴 PUSH-SHELL-11: nothing of A\'s action is sent under B\'s token');
    assert.equal(srv.db.get(`${PUSH_3A.CP.PREFS}/u_bob`) == null, true, 'B\'s prefs / consent untouched');
    assert.equal(f.of('unregister').length, 1, '🔴 PUSH-SHELL-11: the token minted for A while B is here is invalidated on the phone');
    const h = pushHeld(st); assert.equal(h.token == null, true, 'no live token'); assert.deepEqual((h.pending || []).map((p) => p.owner), ['u_ana'], 'held for A\'s own session');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-12a (Codex r1 P1-4): the SDK signs out by itself (guest) ⇒ the token is invalidated on the phone at once; the server step waits for A\'s own session, then runs', async () => {
  {
    const st = g7Store(G7_PROFILE({ promos: true }));
    const { S, f, srv, fb } = await pushBoot({ storage: st, fake: { permission: 'granted' } });
    try {
      await optIn(S, srv);
      const sdk = await fb.loadSdk(); await sdk.authMod.signOut(); await flushN();
      assert.equal(f.of('unregister').length, 1, '🔴 PUSH-SHELL-12 (guest): the SDK\'s own sign-out invalidates the token on the phone');
      assert.deepEqual((pushHeld(st).pending || []).map((p) => p.owner), ['u_ana'], 'the server step held for A');
      assert.equal(srv.calls.filter((c) => c.name === 'unregisterCustomerPushToken').length, 0, 'never without A\'s session');
      st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_ana' })); await sdk.authMod.signInWithCustomToken(null, 'ct:u_ana');
      await until(() => srv.tokens() === 0, 6000);
      const un = srv.calls.find((c) => c.name === 'unregisterCustomerPushToken'); assert.equal(subOf(un.headers['x-firebase-id-token']), 'u_ana', '🔴 PUSH-SHELL-12 (guest): retried under A\'s OWN session');
    } finally { S.w.close(); }
  }
});
test('PUSH-SHELL-12b (Codex r1 P1-4): a restored session WITHOUT its completion mark ⇒ the token is forgotten while that session is still valid, THEN signed out', async () => {
  {
    const st = g7Store(G7_PROFILE({ promos: true }));
    const { S, f, srv, fb } = await pushBoot({ storage: st, fake: { permission: 'granted' } });
    try {
      await optIn(S, srv);
      st.removeItem('capp:member_complete');
      const outs = fb.calls.out; const sdk = await fb.loadSdk(); await sdk.authMod.signInWithCustomToken(null, 'ct:u_ana'); await flushN();
      assert.equal(srv.tokens(), 0, '🔴 PUSH-SHELL-12 (marker): 3a forgot the token under the still-valid session');
      assert.equal(f.of('unregister').length, 1, 'and the phone');
      assert.ok(fb.calls.out > outs, 'then signed out');
    } finally { S.w.close(); }
  }
});
test('PUSH-SHELL-12c (Codex r1 P1-4): a COLD restore as another person (B\'s session; the device holds A\'s registered token) ⇒ A\'s token is invalidated, never under B\'s token', async () => {
  {
    const st = g7Store(G7_PROFILE({ uid: 'u_bob' })); st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));
    const srv = pushServer3a();
    assert.equal((await srv.other('registerCustomerPushToken', { token: 'fcm_tok_test_0001', platform: 'android', app_build: '1', install_id: 'BwcHBwcHBwcHBwcHBwcHBw', pedidos: true, promociones: false })).ok, true, 'premise: A registered it');
    st.setItem('capp:push:v1', JSON.stringify({ v: 1, state: 'granted', token: 'fcm_tok_test_0001', owner: 'u_ana', server: true, install_id: 'BwcHBwcHBwcHBwcHBwcHBw' }));
    const { S, f } = await pushBoot({ storage: st, srv, fake: { permission: 'granted' }, fbOpts: { persisted: 'u_bob' } });
    try {
      await flushN();
      assert.equal(f.of('unregister').length, 1, '🔴 PUSH-SHELL-12 (cold): A\'s token is invalidated when B\'s session is restored');
      assert.deepEqual(srv.calls.filter((c) => /CustomerPush/.test(c.name) && subOf(c.headers['x-firebase-id-token']) === 'u_bob').map((c) => c.name), [], 'never under B\'s token');
      assert.deepEqual((pushHeld(st).pending || []).map((p) => p.owner), ['u_ana'], 'the server step held for A');
    } finally { S.w.close(); }
  }
});
// r3 moved the ADMITTED sign-out into leave() (its pre forgets the token). On a COLD start, a mount that never admitted anyone,
// these two branches are the only guard: the device still holds a previous member's live token (her own opt-in, the real writer)
test('PUSH-SHELL-12d (cold, guest): the app opens as a GUEST (her session gone) with her live token on the device ⇒ the token is invalidated on the phone; the server step held for her', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })), srv = pushServer3a();
  { const { S, srv: s1 } = await pushBoot({ storage: st, srv, fake: { permission: 'granted' } }); try { await optIn(S, s1); } finally { S.w.close(); } }
  assert.equal(pushHeld(st).owner, 'u_ana', 'premise: her live token is on the device (her own opt-in)');
  const { S, f } = await pushBoot({ storage: st, srv, fake: { permission: 'granted' }, fbOpts: { persisted: null } });
  try {
    await flushN();
    assert.equal(f.of('unregister').length, 1, '🔴 PUSH-SHELL-12d: a cold guest start invalidates her token on the phone');
    assert.deepEqual((pushHeld(st).pending || []).map((p) => p.owner), ['u_ana'], 'the server step held for her');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-12e (cold, no mark): a RESTORED session without its completion mark, on a cold start with her live token ⇒ forgotten under that still-valid session, THEN signed out', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })), srv = pushServer3a();
  { const { S, srv: s1 } = await pushBoot({ storage: st, srv, fake: { permission: 'granted' } }); try { await optIn(S, s1); } finally { S.w.close(); } }
  assert.equal(srv.tokens(), 1, 'premise: her token is registered (her own opt-in)');
  st.removeItem('capp:member_complete');
  const { S, f, fb } = await pushBoot({ storage: st, srv, fake: { permission: 'granted' }, fbOpts: { persisted: 'u_ana' } });
  try {
    await flushN();
    assert.equal(srv.tokens(), 0, '🔴 PUSH-SHELL-12e: forgotten under the still-valid session on a cold start');
    assert.equal(f.of('unregister').length, 1, 'and the phone');
    assert.ok(fb.calls.out >= 1, 'then signed out');
  } finally { S.w.close(); }
});
const p26 = () => {   // 3a's REAL handlers; the prefs read can be HELD (its answer computed first — a late, older read) or answered prefs: null
  const srv = pushServer3a(), h0 = srv.handler, ctl = { hold: null, nullPrefs: false };
  srv.handler = async (u, i) => { const r = await h0(u, i); if (/getCustomerPushPrefs/.test(u)) { if (ctl.nullPrefs) { const b = await r.json(); return { status: r.status, json: async () => ({ ...b, prefs: null }) }; } if (ctl.hold) await ctl.hold; } return r; };
  return { srv, ctl };
};
test('PUSH-SHELL-13a (Codex r1 P2-6): the switches are INERT until this visit\'s permission and prefs reads succeed', async () => {
  const { srv, ctl } = p26(); const { S } = await pushBoot({ srv, fake: { permission: 'granted' } });
  try {
    const sw = (k) => S.q(`.switch[data-k="${k}"]`);
    let open; ctl.hold = new Promise((r) => { open = r; });
    await toNotifs(S);
    assert.equal(sw('pedidos').getAttribute('aria-disabled'), 'true', '🔴 PUSH-SHELL-13a: inert while the reads are out');
    ctl.hold = null; open(); await until(() => sw('pedidos').getAttribute('aria-disabled') !== 'true');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-13b (Codex r1 P2-6): a LATE, older prefs read never replaces newer prefs', async () => {
  const { srv, ctl } = p26(); const { S } = await pushBoot({ srv, fake: { permission: 'granted' } });
  try {
    const sw = (k) => S.q(`.switch[data-k="${k}"]`), live = (k) => sw(k) && sw(k).getAttribute('aria-disabled') !== 'true';
    await toNotifs(S); await until(() => live('pedidos'));
    S.click(sw('pedidos')); await until(() => srv.tokens() === 1); await until(() => sw('pedidos').getAttribute('aria-checked') === 'true' && live('pedidos'));
    // visit 2's read (rev 1) is held; another device commits rev 2; visit 3 reads rev 2; THEN visit 2's lands
    S.click('[data-act="notifs-back"]'); await flush();
    let open2; ctl.hold = new Promise((r) => { open2 = r; });
    S.click('[data-act="sub-notifs"]'); await flush();
    ctl.hold = null; assert.equal((await srv.other('setCustomerPushPrefs', { pedidos: true, promociones: true, expected_rev: 1 })).ok, true, 'premise: rev 2 elsewhere');
    S.click('[data-act="notifs-back"]'); await flush(); S.click('[data-act="sub-notifs"]'); await until(() => sw('promociones') && sw('promociones').getAttribute('aria-checked') === 'true');
    open2(); await flushN();
    assert.equal(sw('promociones').getAttribute('aria-checked'), 'true', '🔴 PUSH-SHELL-13b: a late older read never replaces the newer prefs');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-13c (Codex r1 P2-6): a registered device whose prefs are missing stays INERT (never a guess)', async () => {
  const { srv, ctl } = p26(); const { S } = await pushBoot({ srv, fake: { permission: 'granted' } });
  try {
    const sw = (k) => S.q(`.switch[data-k="${k}"]`), live = (k) => sw(k) && sw(k).getAttribute('aria-disabled') !== 'true';
    await toNotifs(S); await until(() => live('pedidos'));
    S.click(sw('pedidos')); await until(() => srv.tokens() === 1); await until(() => sw('pedidos').getAttribute('aria-checked') === 'true' && live('pedidos'));
    ctl.nullPrefs = true; S.click('[data-act="notifs-back"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flushN(4);
    assert.equal(sw('pedidos').getAttribute('aria-disabled'), 'true', '🔴 PUSH-SHELL-13c: registered with no prefs ⇒ inert (never a guess)');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-14 (Codex r1 P2-7; r2: auth held): the tap listener is up at STARTUP while auth is still unresolved; a tap before admission opens its order once the member is admitted', async () => {
  // Codex r2: the restored-member callback also installs the listener, so the cell holds auth UNRESOLVED — only startup can be listening
  const db = { u_ana: {} }, orders = {}, gate = { q: [] };
  placeReal(db, orders, 'u_ana', 'XP-T14', { display_number: 61 });
  const { S, f } = await pushBoot({ db, orders, fbOpts: { authGate: gate } });
  try {
    await flushN(4);
    assert.ok(gate.q.length >= 1, 'premise: auth is still unresolved');
    assert.equal(f.listenerCount('pushNotificationActionPerformed'), 1, '🔴 PUSH-SHELL-14: listening from startup, on Inicio, before any push screen');
    f.tap({ order_id: 'XP-T14' });   // the cold start's tap, before admission
    for (const go of gate.q.splice(0)) go();
    await until(() => S.q('.mk-title'), 6000).catch(() => {});
    assert.equal(S.q('.mk-title') ? txt(S.q('.mk-num')).startsWith('Orden #61') : null, true, '🔴 PUSH-SHELL-14: the queued tap opens ITS order once admitted');
  } finally { S.w.close(); }
});
test('PUSH-SHELL-13d (Codex r2 P2-6): only the CURRENT visit\'s reads count — visit 1\'s late read never frees visit 2\'s switches', async () => {
  const { srv, ctl } = p26(); const { S } = await pushBoot({ srv, fake: { permission: 'granted' } });
  try {
    const sw = (k) => S.q(`.switch[data-k="${k}"]`), inert = () => !!sw('pedidos') && sw('pedidos').getAttribute('aria-disabled') === 'true';
    let open1; ctl.hold = new Promise((r) => { open1 = r; });
    await toNotifs(S); await flushN(4);
    assert.ok(inert(), 'premise: visit 1 is reading');
    S.click('[data-act="notifs-back"]'); await flush();
    let open2; ctl.hold = new Promise((r) => { open2 = r; });
    S.click('[data-act="sub-notifs"]'); await flushN(4);
    assert.ok(inert(), 'premise: visit 2 is reading');
    open1(); await flushN();
    assert.ok(inert(), '🔴 PUSH-SHELL-13d: visit 1\'s late read never frees visit 2\'s switches');
    ctl.hold = null; open2(); await until(() => !inert());
  } finally { S.w.close(); }
});
test('V3-PUSH-PRELIVE (Codex #494 #3): a tapped push for a PRE-LIVE order (pending_payment / scheduled / releasing) reads its receipt but never opens it as done — «Pedidos»', async () => {
  for (const st of ['pending_payment', 'scheduled', 'releasing']) {
    const db = { u_ana: {} }, orders = {};
    placeReal(db, orders, 'u_ana', 'XP-PRE', { display_number: 53, status: st, ts: T0 - 10 * 60e3 });
    const { S, f } = await pushBoot({ db, orders });
    try {
      await flushN(4);
      f.tap({ order_id: 'XP-PRE' }); await until(() => S.q('.mk-title') || (S.q('.pagehead h1') && txt(S.q('.pagehead h1')) === 'Pedidos'), 6000).catch(() => {});
      assert.ok(!S.q('.mk-title') || !/¡Pedido (entregado|recogido)!/.test(txt(S.q('.mk-title'))), `🔴 V3-PUSH-PRELIVE: ${st} never opens a done receipt`);
      assert.equal(S.ui.state.tab, 'orders', `${st}: «Pedidos» instead`);
    } finally { S.w.close(); }
  }
});
test('PUSH-SHELL-15 (Codex r1 P2-8): a tapped push for a past order NOT in «Pedidos»\' cache opens ITS receipt by its own detail read; a refused read ⇒ «Pedidos»', async () => {
  const db = { u_ana: {} }, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-T9', { display_number: 52 });
  const { S, f } = await pushBoot({ db, orders });
  try {
    await flushN(4);
    // a tree without the fix ignores the tap: the wait ends quietly so the cell dies at ITS 🔴 (condition 2), never on the wait
    f.tap({ order_id: 'XP-T9' }); await until(() => S.q('.mk-title') || (S.q('.pagehead h1') && txt(S.q('.pagehead h1')) === 'Pedidos'), 6000).catch(() => {});
    assert.equal(S.q('.mk-title') ? txt(S.q('.mk-title')) : null, '¡Pedido entregado!', '🔴 PUSH-SHELL-15: the tapped order\'s own receipt');
    assert.ok(txt(S.q('.mk-num')).startsWith('Orden #52'), 'its number');
    S.click('[data-act="order-close"]'); await flush();
    f.tap({ order_id: 'XP-NONE1' }); await until(() => S.q('.pagehead h1') && txt(S.q('.pagehead h1')) === 'Pedidos', 6000);
  } finally { S.w.close(); }
});

// r3 helpers: the SDK's own sign-out (the 'guest' callback), and a pin draft on Casa
const signOutNow = async (fb) => { const { authMod } = await fb.loadSdk(); await authMod.signOut(); await flush(); await flush(); };
// ── direcciones r3 BATCH 2 — CONFIRM-FIRST (owner-APPROVED prototype; PLAN-3a-addr-rev @805a5015; Codex #153). A tap never switches
// anything: the tapped row carries the spinner in its right slot, every other address control is disabled until the server answers,
// and «en uso» moves ONLY on a 200. Every non-200 (offline, a timeout, a refusal, a 409) ends in the OWNED profile re-read: the pick is
// the re-read's selection ⇒ success; otherwise the calm sand line «No pudimos cambiar la dirección. Probá de nuevo.» and the book is the
// server's. A 409 body is trusted for NOTHING but «stale» (owner 11-18) ──
const SAND = 'No pudimos cambiar la dirección. Probá de nuevo.';
const held = () => { const q = []; return { q, gate: () => new Promise((r) => q.push(r)), release: () => { for (const r of q.splice(0)) r(); } }; };
const dirRow = (S, id) => S.q(`.addrlist [data-act="addr-use"][data-id="${id}"]`);
const sheetRow = (S, id) => S.q(`#layer [data-act="addr-use"][data-id="${id}"]`);
const off = (el) => !!el && el.getAttribute('aria-disabled') === 'true';
const sandOf = (S, root) => { const x = S.q(`${root} .sandline[role="status"]`); return x ? txt(x) : null; };
const enUso = (S) => dirRows(S).filter((r) => / · en uso$/.test(r[2])).map((r) => r[2].replace(/ · en uso$/, ''));
const noProblems = (addr) => assert.deepEqual(addr.problems, [], 'every write is a request the real handler was recorded answering');
test('r3 (a) Codex #153 DIR-CONFIRM: a tap in «Direcciones» keeps «Casa · en uso», spins in Trabajo\'s right slot, disables every other control; «en uso» moves only on the 200', async () => {
  const h = held();
  const { S, addr, st } = await dirBoot({ ugate: () => h.gate() });
  try {
    await toDirecciones(S);
    S.click(dirRow(S, AID.trabajo)); await flush();
    assert.ok(addrWrites(addr).length >= 1, '🔴 R3-CONFIRM: the tap sends the pick to the server');
    assert.deepEqual(enUso(S), ['Casa'], '🔴 R3-CONFIRM: nothing switches on the tap');
    const t = dirRow(S, AID.trabajo);
    assert.ok(t.querySelector('.addrspin') && t.getAttribute('aria-busy') === 'true', '🔴 R3-CONFIRM: the tapped row spins in its right slot');
    assert.equal(t.getAttribute('aria-disabled'), 'true', '🔴 R3-CONFIRM (SBS DIR3, the prototype :444): the tapped row is disabled too — never announced as tappable while its pick is in flight');
    assert.ok(off(dirRow(S, AID.casa)) && off(S.q('.addrlist [data-act="addr-new"]')), '🔴 R3-CONFIRM: every other control is disabled');
    S.click(dirRow(S, AID.casa)); S.click(S.q('.addrlist [data-act="addr-new"]')); await flush();
    assert.deepEqual(addrWrites(addr), [{ id: AID.trabajo, expected_rev: 0, expected_default: AID.casa }], '🔴 R3-CONFIRM: ONE write in flight, the exact CAS body');
    assert.ok(dirRow(S, AID.casa), 'a disabled tap navigates nowhere');
    h.release(); await flush(); await flush();
    assert.deepEqual(enUso(S), ['Trabajo'], '🔴 R3-CONFIRM: the 200 moves «en uso»');
    assert.ok(!S.q('.addrlist .addrspin') && !S.qa('.addrlist [aria-disabled="true"]').length, 'the rows are live again');
    assert.deepEqual([addrStored(st).default_address, addrStored(st).default_address_rev], [AID.trabajo, 1], 'the device copy follows the 200 (its new rev)');
    S.click('.tabbar [data-tab="home"]'); await flush();
    assert.equal(txt(S.q('.addr-btn .v > span')), 'Trabajo', 'the pill reads the confirmed label');
    noProblems(addr);
  } finally { S.w.close(); }
});
// cosheet SBS 11-23 (D2, advisor: restore the APPROVED confirm-first prototype :445): the tapped row keeps its address in the right
// slot and the spinner sits AFTER it — `label<span>line</span><spinner>`; never the spinner in the address's place
test('r3 (a) SHEET-ROW: the tapped row keeps its address, the spinner after it (the confirm-first prototype :445)', async () => {
  const h = held();
  const { S } = await seedCheckout({ ugate: () => h.gate() });
  try {
    S.click('[data-act="co-addr"]'); await flush();
    S.click(sheetRow(S, AID.trabajo)); await flush();
    const r = sheetRow(S, AID.trabajo), line = r.querySelector(':scope > span');
    assert.equal(line && txt(line), 'Blvd. Morazán, Tegucigalpa', '🔴 SHEET-ROW: the tapped row drops its address while it spins');
    assert.ok(line.nextElementSibling && line.nextElementSibling.classList.contains('addrspin') && !line.querySelector('.addrspin'), '🔴 SHEET-ROW: the spinner is not after the address');
    h.release(); await flush(); await flush();
  } finally { S.w.close(); }
});
test('r3 (a) SHEET-CONFIRM: the checkout\'s «Entregar en» spins on the tapped row (the rest disabled, «Cambiar» too once closed); the checkout keeps Casa until the 200', async () => {
  const h = held();
  const { S, ui, addr } = await seedCheckout({ ugate: () => h.gate() });
  try {
    S.click('[data-act="co-addr"]'); await flush();
    S.click(sheetRow(S, AID.trabajo)); await flush();
    assert.ok(S.q('#layer [data-act="addr-use"]'), '🔴 R3-SHEET: the sheet stays open while the server answers');
    assert.ok(sheetRow(S, AID.trabajo).querySelector('.addrspin'), '🔴 R3-SHEET: the tapped row spins');
    assert.ok(off(sheetRow(S, AID.casa)) && off(S.q('#layer [data-act="loc-use"]')) && off(S.q('#layer [data-act="addr-new"]')), '🔴 R3-SHEET: every other row is disabled');
    assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', '🔴 R3-SHEET: the checkout still names Casa');
    assert.deepEqual([ui.state.flow.pin.lat, ui.state.flow.pin.lng], [casaOf().lat, casaOf().lng], '🔴 R3-SHEET: and still prices / routes Casa');
    S.click('#layer [data-act="lclose"]'); await flush();
    assert.ok(off(S.q('[data-act="co-addr"]')), '🔴 R3-SHEET: «Cambiar» is disabled while the pick is in flight');
    S.click('[data-act="co-addr"]'); await flush();
    assert.equal(S.q('#layer [data-act="addr-use"]'), null, 'a disabled «Cambiar» opens nothing');
    h.release(); await flush(); await flush();
    assert.equal(addrBold(S), 'Trabajo · Blvd. Morazán, Tegucigalpa', '🔴 R3-SHEET: the 200 re-seeds the checkout (the sheet closed meanwhile)');
    assert.ok(!off(S.q('[data-act="co-addr"]')), '«Cambiar» is live again');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 (a) INICIO-LOCK: while a pick is in flight Inicio\'s «Entregar en» is disabled and opens nothing', async () => {
  const h = held();
  const { S, addr } = await dirBoot({ ugate: () => h.gate() });
  try {
    await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush();
    S.click('.tabbar [data-tab="home"]'); await flush();
    assert.ok(off(S.q('.addr-btn')), '🔴 R3-INICIO: the pill is disabled');
    S.click('.addr-btn'); await flush();
    assert.equal(S.q('#layer [data-act="addr-use"]'), null, '🔴 R3-INICIO: no sheet opens');
    h.release(); await flush(); await flush();
    assert.ok(!off(S.q('.addr-btn')) && txt(S.q('.addr-btn .v > span')) === 'Trabajo', 'live again, on the confirmed pick');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 (b) REFUSED: a 404 (the form deleted Casa meanwhile) ⇒ the sand line, «en uso» unchanged, the re-read book adopted, the rows live, no toast', async () => {
  const { S, addr, st } = await dirBoot({ reads: ['m3_profile_trabajo', 'm3_profile_nocasa'], uses: ['m3_use_casa_gone'] });
  try {
    await toDirecciones(S);
    assert.deepEqual(enUso(S), ['Trabajo'], 'premise: Trabajo in use (rev 3)');
    S.click(dirRow(S, AID.casa)); await flush(); await flush();
    assert.deepEqual(addrWrites(addr), [{ id: AID.casa, expected_rev: 3, expected_default: AID.trabajo }], 'premise: the CAS body');
    assert.equal(sandOf(S, '.flow'), SAND, '🔴 R3-REFUSED: the calm sand line');
    assert.deepEqual(enUso(S), ['Trabajo'], '🔴 R3-REFUSED: nothing switched');
    assert.equal(addrReads(addr).length, 2, '🔴 R3-REFUSED: ONE re-read after the refusal');
    assert.ok(!addrStored(st).addresses.some((a) => a.id === AID.casa), '🔴 R3-REFUSED: the book is the server\'s (Casa gone on the device)');
    assert.ok(!S.qa('.addrlist [aria-disabled="true"]').length && !S.q('.toast.show'), 'the rows are live; no toast');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 (b) OFFLINE: no answer ⇒ the sand line + ONE owned re-read; the rows live; the next pick (online) succeeds and clears the line', async () => {
  let net = 'OFFLINE';
  const { S, addr } = await dirBoot({ ugate: () => net, reads: ['profile_default_casa'], uses: ['use_trabajo'] });
  try {
    await toDirecciones(S);
    S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.equal(sandOf(S, '.flow'), SAND, '🔴 R3-OFFLINE: the sand line');
    assert.deepEqual(enUso(S), ['Casa'], '🔴 R3-OFFLINE: «en uso» never moved');
    assert.equal(addrReads(addr).length, 2, '🔴 R3-OFFLINE: the owned re-read');
    net = null; S.click(dirRow(S, AID.trabajo)); await flush();
    assert.equal(sandOf(S, '.flow'), null, '🔴 R3-OFFLINE: the line clears the moment the next pick starts');
    await flush();
    assert.deepEqual(enUso(S), ['Trabajo'], 'the next pick lands');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 (owner 409) SPECULATIVE: a 409 naming MY id at expected_rev + 1 while the server does NOT have it ⇒ the sand line and the server\'s state — the body is never trusted', async () => {
  const { S, addr, st } = await dirBoot({ reads: ['profile_default_casa', 'profile_after_back'], uses: ['use_trabajo_again'] });
  try {
    await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.equal(sandOf(S, '.flow'), SAND, '🔴 R3-409-BODY: a 409 is never success by its body');
    assert.deepEqual(enUso(S), ['Casa'], '🔴 R3-409-BODY: the re-read\'s selection');
    assert.deepEqual([addrStored(st).default_address, addrStored(st).default_address_rev], [AID.casa, 2], '🔴 R3-409-BODY: the re-read\'s pair (never the body\'s)');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 (owner 409) LANDED: a 409 when the server REALLY has my pick (the re-read shows it) ⇒ success, no sand line', async () => {
  const { S, addr, st } = await dirBoot({ reads: ['profile_default_casa', 'profile_after_use'], uses: ['use_trabajo_again'] });
  try {
    await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.equal(sandOf(S, '.flow'), null, '🔴 R3-409-LANDED: no sand line');
    assert.deepEqual(enUso(S), ['Trabajo'], '🔴 R3-409-LANDED: the pick holds');
    assert.deepEqual([addrStored(st).default_address, addrStored(st).default_address_rev], [AID.trabajo, 1], 'the re-read pair');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 FORM-CHANGE: the form moved the selection between the read and the pick ⇒ 409 ⇒ the sand line + the re-read (Mamá) ⇒ the next pick, sent with the re-read pair, succeeds', async () => {
  const { S, addr } = await dirBoot({ reads: ['m3_profile_casa', 'm3_profile_mama'], uses: ['m3_use_trabajo_stale', 'm3_use_trabajo_ok'] });
  try {
    await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.equal(sandOf(S, '.flow'), SAND, '🔴 R3-FORM: the sand line');
    assert.deepEqual(enUso(S), ['Mamá'], '🔴 R3-FORM: the server\'s selection now shows');
    S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.deepEqual(addrWrites(addr)[1], { id: AID.trabajo, expected_rev: 2, expected_default: AID.mama }, '🔴 R3-FORM: the retry carries the RE-READ pair');
    assert.deepEqual([sandOf(S, '.flow'), enUso(S)], [null, ['Trabajo']], 'it lands');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 (e) Codex #153 #7 TIMEOUT: the 12 s cap ⇒ UNKNOWN (sand line, re-read, rows live) ⇒ a new pick lands ⇒ the OLD write lands late, gets the 409 and changes nothing — final = the server\'s state', async () => {
  const h = held(); let n0 = true;
  const { S, addr, st } = await dirBoot({ ugate: () => (n0 ? (n0 = false, h.gate()) : null), reads: ['profile_default_casa'], uses: ['use_trabajo', 'use_trabajo_again'] });
  try {
    await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush();
    await flush(12500);
    assert.equal(sandOf(S, '.flow'), SAND, '🔴 C153-7: the cap ends the wait as UNKNOWN');
    assert.ok(!S.qa('.addrlist [aria-disabled="true"]').length, '🔴 C153-7: the rows are live again (never stuck on a hung socket)');
    S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.deepEqual(enUso(S), ['Trabajo'], 'the new pick lands (200, rev 1)');
    h.release(); await flush(); await flush();
    assert.equal(addrWrites(addr).length, 2, 'premise: the old write reached the server late');
    assert.deepEqual(enUso(S), ['Trabajo'], '🔴 C153-7: the late reply changes nothing');
    assert.equal(sandOf(S, '.flow'), null, '🔴 C153-7: and draws no sand line');
    assert.deepEqual([addrStored(st).default_address, addrStored(st).default_address_rev], [AID.trabajo, 1], '🔴 C153-7: client = server (Trabajo, rev 1)');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 Codex #153 #1 (P1): a switch landing while the pick waits on its token ⇒ nothing is sent or read with the next member\'s token; the proven switch leaves ONCE and removes her book (never another account\'s data)', async () => {
  const hold = { on: false, q: [] }, gate = { on: false, q: [] };
  const { S, fb, addr, st } = await dirBoot({ fbOpts: { hold, notifyGate: gate } });
  try {
    await toDirecciones(S);
    assert.ok(addrStored(st), 'premise: her book is on the device (the real read)');
    hold.on = true; S.click(dirRow(S, AID.trabajo)); await flush();
    assert.ok(hold.q.length >= 1, 'premise: the pick waits on its token');
    hold.on = false; gate.on = true;
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();   // the SDK is Bob's; the shell not told yet
    for (const r of hold.q.splice(0)) r(); await flush(); await flush(); await flush();
    assert.deepEqual(addrWrites(addr), [], '🔴 C153-1: the pick is never sent once the SDK is no longer hers (owned token)');
    assert.deepEqual(addr.calls.filter((c) => c.who === 'u_bob').map((c) => c.ep), [], '🔴 C153-1: no write and no read under Bob\'s token while the book is Ana\'s');
    assert.equal(addrStored(st), null, '🔴 C153-1: the proven switch (owned read, Codex #197) REMOVES her book with the leave — her copy never holds another account\'s data');
    gate.on = false; for (const e of gate.q.splice(0)) e(); await flush(); await flush();
    assert.deepEqual([S.replaced.length, txt(S.q('#swap p'))], [1, 'Cambiando de cuenta…'], '🔴 C153-1: ONE leave, reason switch — the shell told a moment later never leaves (or wipes) again');
  } finally { S.w.close(); }
});
test('r3 Codex #153 #1 (P1): a switch that landed in the SDK BEFORE the pick (the shell not told yet) ⇒ the token is the next member\'s, so nothing is sent with it', async () => {
  const gate = { on: false, q: [] };
  const { S, fb, addr, st } = await dirBoot({ fbOpts: { notifyGate: gate } });
  try {
    await toDirecciones(S);
    assert.ok(addrStored(st), 'premise: her book is on the device (the real read)');
    gate.on = true;
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();   // the SDK is Bob's; the shell still shows Ana's book
    assert.ok(dirRow(S, AID.trabajo), 'premise: Ana\'s «Direcciones» is still on screen');
    S.click(dirRow(S, AID.trabajo)); await flush(); await flush(); await flush();
    assert.deepEqual(addrWrites(addr), [], '🔴 C153-1: a token owned by another member never carries her pick');
    assert.deepEqual(addr.calls.filter((c) => c.who === 'u_bob').map((c) => c.ep), [], '🔴 C153-1: no write and no read under Bob\'s token while the book is Ana\'s');
    assert.equal(addrStored(st), null, '🔴 C153-1: the proven switch (owned read, Codex #197) REMOVES her book with the leave — her copy never holds another account\'s data');
    gate.on = false; for (const e of gate.q.splice(0)) e(); await flush(); await flush();
    assert.deepEqual([S.replaced.length, txt(S.q('#swap p'))], [1, 'Cambiando de cuenta…'], '🔴 C153-1: ONE leave, reason switch — the shell told a moment later never leaves (or wipes) again');
  } finally { S.w.close(); }
});
test('r3 Codex #197 (re-anchor r3-b-04): her pick FAILS after the SDK switched to Bob (the shell not told) ⇒ the book re-read is never made under Bob\'s token; her copy never holds his book; ONE leave, reason switch', async () => {
  const gate = { on: false, q: [] }, fail = [];
  const { S, fb, addr, st } = await dirBoot({ fbOpts: { notifyGate: gate }, ugate: () => new Promise((_, rej) => fail.push(() => rej(new Error('offline')))) });
  try {
    await toDirecciones(S);
    assert.ok(addrStored(st), 'premise: her book is on the device (the real read)');
    S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.equal(addrWrites(addr).length, 1, 'premise: her pick is in flight (her own token)');
    gate.on = true;
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();   // the SDK is Bob's; the shell not told yet
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: the shell still holds Ana');
    for (const f of fail.splice(0)) f(); await flush(); await flush(); await flush();   // the pick fails ⇒ the re-read
    assert.deepEqual(addr.calls.filter((c) => c.who === 'u_bob').map((c) => c.ep), [], '🔴 C197-BOOK: no profile re-read under Bob\'s token while the book is Ana\'s');
    assert.equal(addrStored(st), null, '🔴 C197-BOOK: the proven switch removes her book with the leave — her copy never holds his');
    gate.on = false; for (const e of gate.q.splice(0)) e(); await flush(); await flush();
    assert.deepEqual([S.replaced.length, txt(S.q('#swap p'))], [1, 'Cambiando de cuenta…'], '🔴 C197-BOOK: ONE leave, reason switch');
  } finally { S.w.close(); }
});
test('r3 Codex #153 #5 (P2): an UNKNOWN pick made in the checkout leaves the checkout exactly where the shell is (Casa) — row, pin and price', async () => {
  const { S, ui, addr } = await seedCheckout({ ugate: () => 'OFFLINE', reads: ['profile_default_casa'], uses: [] });
  try {
    S.click('[data-act="co-addr"]'); await flush(); S.click(sheetRow(S, AID.trabajo)); await flush(); await flush();
    assert.equal(sandOf(S, '#layer'), SAND, 'premise: the sheet shows the sand line');
    assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', '🔴 C153-5: the row is the shell\'s selection');
    assert.deepEqual([ui.state.flow.pin.lat, ui.state.flow.pin.lng], [casaOf().lat, casaOf().lng], '🔴 C153-5: and the pin that prices the order');
    assert.ok(sheetRow(S, AID.casa).classList.contains('on'), 'the sheet marks Casa in use');
  } finally { S.w.close(); }
});
test('r3 Codex #153 #6 (P2): a checkout entered while a Direcciones pick is in flight is seeded from the CONFIRMED address; the 200 re-seeds it, a failure leaves it', async () => {
  for (const ok of [true, false]) {
    const h = held();
    const { S, ui, addr } = await dirBoot({ ugate: () => (ok ? h.gate() : h.gate().then(() => { throw new Error('offline'); })), reads: ['profile_default_casa'], uses: ok ? ['use_trabajo'] : [] });
    try {
      await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush();
      S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
      const u = S.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
      S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
      assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', `🔴 C153-6: seeded from the CONFIRMED Casa (${ok ? 'ok' : 'fail'})`);
      h.release(); await flush(); await flush();
      assert.equal(addrBold(S), ok ? 'Trabajo · Blvd. Morazán, Tegucigalpa' : 'Casa · Col. Trejo, San Pedro Sula', `🔴 C153-6: ${ok ? 'the 200 re-seeds it' : 'a failure leaves it'}`);
      noProblems(addr);
    } finally { S.w.close(); }
  }
});
test('r3 Codex #153 #2 (P1): «Enviando» shows the address the order was SENT with — a pick landing during the send never changes it', async () => {
  const h = held(); let release = null; const co = [];
  const apiFetch = (u, i) => (u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? new Promise((r) => { co.push(JSON.parse(i.body)); release = () => r({ status: 200, ok: true, json: async () => ({ ok: true, order_id: JSON.parse(i.body).order_id, tracking_token: 'tok_abcdefgh12' }) }); }) : new Promise(() => {}));
  const { S, ui, addr } = await dirBoot({ ugate: () => h.gate(), apiFetch });
  try {
    await toDirecciones(S); S.click(dirRow(S, AID.trabajo)); await flush();
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const u = S.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
    S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
    if (S.q('[data-act="pay"][data-val="cash"]')) { S.click('[data-act="pay"][data-val="cash"]'); await flush(); }
    S.click('#cta'); await flush(); S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
    assert.equal(u.state.screen, 'sending', 'premise: «Enviando»');
    const sent = co[0] && co[0].delivery ? co[0].delivery : co[0];
    h.release(); await flush(); await flush();
    assert.ok(/Casa · Col\. Trejo/.test(txt(S.q('.sndcard'))), '🔴 C153-2: «Enviando» still names Casa — the address SENT');
    assert.ok(!/Trabajo/.test(txt(S.q('.sndcard'))), '🔴 C153-2: never the pick that landed after');
    assert.ok(JSON.stringify(co[0]).includes(String(casaOf().lat)), 'premise: the order body carried Casa');
    if (release) release();
  } finally { S.w.close(); }
});
test('r3 STALE-READ: a profile read that STARTED before a pick landed never overrides that pick (the device copy carries the revision)', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const first = await dirBoot({ storage: st }); first.S.w.close();
  assert.deepEqual([addrStored(st).default_address, addrStored(st).default_address_rev], [AID.casa, 0], 'premise: the v2 device copy (Casa, rev 0)');
  let open = null; const pgate = new Promise((r) => { open = r; });
  const { S, addr } = await dirBoot({ storage: st, pgate, uses: ['use_trabajo'] });
  try {
    await toDirecciones(S);
    assert.equal(addrReads(addr).length, 1, 'premise: the read after paint is in flight (held)');
    S.click(dirRow(S, AID.trabajo)); await flush(); await flush();
    assert.deepEqual(enUso(S), ['Trabajo'], 'premise: the pick landed (200, rev 1)');
    open(); await flush(); await flush();
    assert.deepEqual(enUso(S), ['Trabajo'], '🔴 R3-STALE-READ: the older read (Casa, rev 0) never overrides the newer pick');
    assert.deepEqual([addrStored(st).default_address, addrStored(st).default_address_rev], [AID.trabajo, 1], '🔴 R3-STALE-READ: nor the device copy');
    noProblems(addr);
  } finally { S.w.close(); }
});

// Ana's member CARD send on the real writers: her seeded checkout → card → tip 0 → «Hacer pedido»; createOrder answers, then the charge
// (/x/p) answers with the hosted checkout — or is HELD until the test releases it
async function memberCardSend({ holdCharge = false } = {}) {
  const sent = []; let releaseCharge = null;
  const pay = { checkout_url: 'https://pay.test/1', poll_token: 'pt_1', attempt_id: 'a1' };
  const apiFetch = (u, i) => { const body = i && i.body ? JSON.parse(i.body) : null; sent.push([u.split('?')[0], body]);
    if (u.startsWith('/x/q')) return quoteOk(u, i);
    if (u.startsWith('/x/c')) return Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true, order_id: body.order_id }) });
    if (u.startsWith('/x/p')) { const r = { status: 200, ok: true, json: async () => pay }; return holdCharge ? new Promise((res) => { releaseCharge = () => res(r); }) : Promise.resolve(r); }
    return new Promise(() => {}); };
  const b = await seedCheckout({ apiFetch });
  const { S } = b; await flush(); await flush();
  if (S.q('[data-act="pay"][data-val="online"]')) { S.click('[data-act="pay"][data-val="online"]'); await flush(); }
  S.click('#cta'); await flush();
  await until(() => S.q('[data-act="tipc"][data-val="0"]'), 4000).catch(() => {}); if (S.q('[data-act="tipc"][data-val="0"]')) { S.click('[data-act="tipc"][data-val="0"]'); await flush(); }
  if (S.q('[data-act="tip-place"]')) { S.click('[data-act="tip-place"]'); await flush(); }   // the tip step's own «Hacer pedido»
  if (S.q('#layer [data-act="placing-go"]')) { S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); }
  await flush(700);
  return { ...b, sent, release: () => releaseCharge && releaseCharge() };
}
// ── r3 WIPE + RESTART (owner 11-19, Codex #173 → rule 36; MOCKUP-capp-identity-restart): a member ADMITTED here who leaves — the
// «Cerrar sesión» row, the SDK's own sign-out, another account — gets the quiet overlay, the push exit, then EVERY record of hers
// leaves the device and the app starts again at its root (location.replace(origin + '/')). Nothing of hers survives in memory, so
// Codex #173 #1–#3 are proven on a FRESH boot over the same device. A boot whose unkeyed records are stamped to a member (or not
// stamped) holds them until its identity settles: a match restores them, a mismatch wipes them (no restart: nothing was read) ──
const OWNER = 'capp:member_owner';
const UNKEYED = /^capp:(?:active_order|rate_nudge|rate_done|return|guest_loc|recent|store_handoff|[^:]+:(?:pending_place|pending_pay|placed|cart|sent_order))$/;
const keysOf = (st) => [...st._m.keys()].sort();
const unkeyedOf = (st) => keysOf(st).filter((k) => UNKEYED.test(k));
const relaunch = (st, persisted, extra = {}) => pedidosBoot({}, { storage: st, fbOpts: { persisted }, ...extra });
const viaRow = async (fb, S) => { S.ui.nav.tab({ name: 'account' }); await flush(); S.click('[data-act="signout"]'); await flush(); await flush(); };
const LEAVES = [['the «Cerrar sesión» row', viaRow, null], ['the SDK signing her out', (fb) => signOutNow(fb), null], ['an ACCOUNT SWITCH', (fb, S, st) => switchTo(S, fb, st, 'u_bob'), 'u_bob']];
test('r3 RESTART-ROOT: the restart replaces the page with the app\'s ROOT — the origin + «/», no path, no search (a ?pay= never re-fires), no hash', async () => {
  const { S, fb } = await dirBoot({ url: 'https://app.test/r/x_pizza/pago?pay=complete&order=XP-1&t=pt_1#top' });
  try {
    await signOutNow(fb);
    assert.deepEqual(S.replaced, ['https://app.test/'], '🔴 R3-ROOT: ONE replace, to the origin root');
  } finally { S.w.close(); }
});
for (const [how, go, next] of LEAVES) {
  test(`r3 RESTART: ${how} ⇒ the overlay («${next ? 'Cambiando de cuenta…' : 'Cerrando sesión…'}», a status, the app inert), every record of hers off the device, the stamp gone, the restart`, async () => {
    const { S, fb, st } = await seedCheckout();
    try {
      for (const k of ['capp:recent', 'capp:guest_loc', 'capp:active_order', 'capp:rate_nudge', 'capp:rate_done', 'capp:return', 'capp:store_handoff', 'capp:la_musa:pending_place', 'capp:la_musa:pending_pay', 'capp:la_musa:placed', 'capp:la_musa:sent_order', 'capp:fav:u_ana']) st.setItem(k, '{"v":1}');
      S.w.sessionStorage.setItem('sherpa_reload_snapshot', '{"v":1}');
      S.click('[data-act="type"][data-val="delivery"]'); await flush();   // the store's own cart writer (a mode tap persists it)
      assert.ok(recOf(st.getItem('capp:x_pizza:cart')) && st.getItem('capp:addr:u_ana') && st.getItem('capp:member_profile'), 'premise: her cart, book and profile (the real writers)');
      await go(fb, S, st);
      const ov = S.q('#swap');
      assert.ok(ov && ov.getAttribute('role') === 'status', '🔴 R3-RESTART: the overlay, a status');
      assert.equal(txt(ov), next ? 'Cambiando de cuenta…' : 'Cerrando sesión…', '🔴 R3-RESTART: its one line');
      assert.ok(S.q('#app').hasAttribute('inert'), '🔴 R3-RESTART: the app behind it takes no input');
      assert.deepEqual(unkeyedOf(st), [], '🔴 R3-RESTART: no unkeyed record of hers (every class) is left');
      for (const k of ['capp:addr:u_ana', 'capp:fav:u_ana', 'capp:member_profile', OWNER]) assert.equal(st.getItem(k), null, `🔴 R3-RESTART: ${k} is gone`);
      assert.equal(S.w.sessionStorage.getItem('sherpa_reload_snapshot'), null, '🔴 R3-RESTART: no self-update snapshot can bring her checkout back');
      assert.deepEqual(S.replaced, ['https://app.test/'], '🔴 R3-RESTART: the app starts again at its root');
      if (next) assert.equal((JSON.parse(st.getItem('capp:member_complete') || 'null') || {}).uid, next, 'the next member\'s completion mark stays (he is restored after the restart)');
      else assert.equal(st.getItem('capp:member_complete'), null, '🔴 R3-RESTART: her completion mark is gone');
    } finally { S.w.close(); }
  });
}
test('r3 SWITCH-KEEP: A → B keeps ONLY the records whose uid IS B (exact) — B\'s mark, book and favourites; every record of A, and of a uid B merely prefixes, goes', async () => {
  const { S, fb, st } = await dirBoot();
  try {
    for (const k of ['capp:addr:u_bob', 'capp:fav:u_bob', 'capp:addr:u_bobby', 'capp:fav:u_bobby', 'capp:fav:u_ana']) st.setItem(k, '{"v":1}');
    await switchTo(S, fb, st, 'u_bob');
    for (const k of ['capp:addr:u_bob', 'capp:fav:u_bob']) assert.ok(st.getItem(k), `🔴 R3-SWITCH-KEEP: B's ${k} stays`);
    assert.equal((JSON.parse(st.getItem('capp:member_complete') || 'null') || {}).uid, 'u_bob', '🔴 R3-SWITCH-KEEP: B\'s completion mark stays');   // null-safe (Codex #178 #6)
    for (const k of ['capp:addr:u_ana', 'capp:fav:u_ana', 'capp:member_profile', 'capp:addr:u_bobby', 'capp:fav:u_bobby']) assert.equal(st.getItem(k), null, `🔴 R3-SWITCH-KEEP: ${k} is gone`);
  } finally { S.w.close(); }
});
test('r3 RESTART-REJECT: a REFUSED sign-out changes nothing — the overlay goes, she is still the member, every record stays, no restart', async () => {
  const { S, st } = await dirBoot({ fbOpts: { failSignOut: 1 } });
  try {
    const before = keysOf(st);
    await viaRow(null, S);
    assert.equal(S.q('#swap'), null, '🔴 R3-REJECT: no overlay left');
    assert.ok(!S.q('#app').hasAttribute('inert'), '🔴 R3-REJECT: the app takes input again');
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', '🔴 R3-REJECT: she is still the member');
    assert.deepEqual(keysOf(st), before, '🔴 R3-REJECT: nothing wiped');
    assert.deepEqual(S.replaced, [], '🔴 R3-REJECT: no restart');
  } finally { S.w.close(); }
});
test('r3 RESTART-ORDER: nothing is wiped (and no restart) while the push exit / sign-out is still in flight — the wipe comes after it', async () => {
  const { S, fb, st } = await dirBoot();
  try {
    const { authMod } = await fb.loadSdk(); const real = authMod.signOut; let go = null;
    authMod.signOut = (...a) => new Promise((r) => { go = () => r(real(...a)); });
    for (const k of ['capp:recent', 'capp:x_pizza:cart', 'capp:active_order']) st.setItem(k, '{"v":1}');
    const recs = () => keysOf(st).filter((k) => !k.startsWith('capp:addr:'));   // the device book copy goes with dropMember (C-DIR-1's own hook)
    const before = recs();
    await toAccount(S); S.click('[data-act="signout"]'); await flush(); await flush();
    assert.ok(S.q('#swap'), '🔴 R3-ORDER: the overlay is up at once');
    assert.ok(go, 'premise: the sign-out is in flight');
    assert.deepEqual(recs(), before, '🔴 R3-ORDER: nothing wiped before the sign-out completes');
    assert.deepEqual(S.replaced, [], '🔴 R3-ORDER: no restart before it');
    go(); await flush(); await flush();
    assert.equal(st.getItem('capp:addr:u_ana'), null, 'then the wipe'); assert.equal(S.replaced.length, 1, 'then the restart');
  } finally { S.w.close(); }
});
for (const [how, go, next] of LEAVES) {
  test(`r3 Codex #173 #1 (P1): ${how} with Inicio's pin editor open on Casa — «Listo» after it lands nothing; the fresh app has no pin of hers`, async () => {
    const { S, fb, st } = await dirBoot();
    try {
      S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush(); S.click('#layer [data-act="addr-new"]'); await flush();
      assert.ok(S.q('[data-act="pin-done"]'), 'premise: Inicio\'s pin editor is open');
      await go(fb, S, st);
      if (S.q('[data-act="pin-done"]')) { S.click('[data-act="pin-done"]'); await flush(); }   // a tap that slipped through (jsdom ignores inert)
      assert.equal(recOf(st.getItem('capp:guest_loc')), null, '🔴 C173-1: her coordinates never land on the device');
    } finally { S.w.close(); }
    const { S: F } = await relaunch(st, next);
    try {
      F.click('.tabbar [data-tab="home"]'); await flush();
      assert.equal(F.q('.addr-btn').getAttribute('aria-label'), 'Dirección de entrega: Agregá tu dirección', '🔴 C173-1: the fresh app holds no location of hers');
    } finally { F.w.close(); }
  });
  test(`r3 Codex #173 #2 (P1): ${how} from an open checkout — the fresh app's checkout has none of her name, phone or email`, async () => {
    const { S, ui, fb, st } = await seedCheckout();
    try {
      assert.ok(/Ana/.test(ui.state.flow.name || ''), `premise: her name in the checkout (${ui.state.flow.name})`);
      await go(fb, S, st);
      assert.equal(S.replaced.length, 1, '🔴 C173-2: the page holding her checkout is replaced — nothing of it survives in memory');
    } finally { S.w.close(); }
    const { S: F } = await relaunch(st, next);
    try {
      await until(() => F.q('.rlist .rcard[data-rid="x_pizza"]')); F.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
      const u = F.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
      F.click('#cart-bar'); F.click('[data-act="checkout"]'); await flush(); await flush();
      const f = u.state.flow || {};
      for (const t of ['Ana', '9612', '96123344', 'ana.perez']) {
        assert.ok(![f.name, f.phone, f.email].some((v) => String(v || '').includes(t)), `🔴 C173-2: «${t}» is in none of the fresh checkout's fields`);
        assert.ok(!F.qa('input').some((i) => String(i.value).includes(t)), `🔴 C173-2: no visible field reads «${t}»`);
      }
    } finally { F.w.close(); }
  });
  test(`r3 Codex #173 #3 (P1): ${how} after her cash order — no active order of hers on the device; the fresh app shows no card and no tracking token`, async () => {
    const apiFetch = (u, i) => (u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true, order_id: JSON.parse(i.body).order_id, tracking_token: 'tok_abcdefgh12' }) }) : new Promise(() => {}));
    const { S, fb, st } = await seedCheckout({ apiFetch });
    try {
      await flush(); await flush();
      if (S.q('[data-act="pay"][data-val="cash"]')) { S.click('[data-act="pay"][data-val="cash"]'); await flush(); }
      S.click('#cta'); await flush(); S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
      assert.ok(recOf(st.getItem('capp:active_order')), 'premise: the real writer kept her active order (token + snapshot)');
      await go(fb, S, st);
      assert.equal(recOf(st.getItem('capp:active_order')), null, '🔴 C173-3: her active order left the device');
    } finally { S.w.close(); }
    const { S: F } = await relaunch(st, next);
    try {
      await flush(); await flush();
      assert.equal(F.ui.state.order, null, '🔴 C173-3: the fresh app holds no order of hers');
      assert.ok(!F.w.document.body.innerHTML.includes('tok_abcdefgh12'), '🔴 C173-3: her tracking token is nowhere');
    } finally { F.w.close(); }
  });
}
// ── r3 the COLD gate (owner 11-19 rulings 1–4, A): a boot whose unkeyed records are a member's (or nobody's) reads none of them, and holds
// every control that would write one (a store tap: pressed; «Entregar en»: disabled), until the session settles ──
const gateQ = () => ({ q: [] }), release = async (g) => { for (const f of g.q.splice(0)) f(); await flush(); await flush(); };
const memberWithOrder = async () => {   // her cash order through the REAL writers (active order + stamp), then the app is simply closed
  const apiFetch = (u, i) => (u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true, order_id: JSON.parse(i.body).order_id, tracking_token: 'tok_abcdefgh12' }) }) : new Promise(() => {}));
  const { S, st } = await seedCheckout({ apiFetch });
  try {
    await flush(); await flush();
    if (S.q('[data-act="pay"][data-val="cash"]')) { S.click('[data-act="pay"][data-val="cash"]'); await flush(); }
    S.click('#cta'); await flush(); S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
    if (S.q('[data-act="order-close"]')) { S.click('[data-act="order-close"]'); await flush(); }
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush(); S.click('#layer [data-act="addr-new"]'); await flush(); S.click('[data-act="pin-done"]'); await flush(); await flush();
  } finally { S.w.close(); }
  assert.ok(recOf(st.getItem('capp:active_order')), 'premise: her active order (the real writer)');
  assert.ok(recOf(st.getItem('capp:guest_loc')), 'premise: her pin on the device (the real writer, Inicio\'s editor)');
  return st;
};
test('r3 GATE-GUEST: a GUEST\'s device (stamp «guest») boots exactly as today — its location and cart at once, nothing held, «Entregar en» live, a store tap enters', async () => {
  const st = memStorage({ [OWNER]: 'guest', ...tagAll({ 'capp:guest_loc': JSON.stringify({ lat: 15.52, lng: -88.04, confirmed: true, source: 'pin', v: 1 }), ...cartOf('x_pizza', anyDish().key) }, 'guest') });
  const g = gateQ(); const { S } = await relaunch(st, null, { fbOpts: { persisted: null, authGate: g } });
  try {
    assert.equal(S.ui.state.loc && S.ui.state.loc.lat, 15.52, '🔴 R3-GATE-GUEST: the guest\'s location at once (before auth)');
    assert.equal(S.q('.addr-btn').getAttribute('aria-disabled'), null, '🔴 R3-GATE-GUEST: «Entregar en» live');
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.equal(S.ui.store() && S.ui.store().rid, 'x_pizza', '🔴 R3-GATE-GUEST: a store tap enters at once (not held)');
    assert.equal(S.ui.store().ui.cart.count(), 1, '🔴 R3-GATE-GUEST: its cart restored at once');
  } finally { S.w.close(); }
});
test('r3 GATE-MATCH: her device, her session restoring — nothing of hers is read before it settles (no order, no location; the store tap HELD, «Entregar en» disabled); once it is hers: the order, and the held tap opens ONCE', async () => {
  const st = await memberWithOrder();
  const g = gateQ(); const { S } = await relaunch(st, 'u_ana', { fbOpts: { persisted: 'u_ana', authGate: g } });
  try {
    assert.equal(S.ui.state.order, null, '🔴 R3-GATE-MATCH: her active order is not read before the session settles');
    assert.equal(S.ui.state.loc, null, '🔴 R3-GATE-READ: her pin is not read before the session settles');
    assert.equal(S.q('.addr-btn').getAttribute('aria-disabled'), 'true', '🔴 R3-GATE-MATCH: «Entregar en» disabled while held');
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 R3-GATE-MATCH: the store tap is held (no store, no cart read)');
    assert.equal(S.ui.state.held && S.ui.state.held.rid, 'x_pizza', 'the tap is held (pressed)');
    await release(g);
    assert.ok(S.ui.state.order && S.ui.state.order.order_id, '🔴 R3-GATE-MATCH: her order once her session settled');
    assert.ok(S.ui.state.loc, '🔴 R3-GATE-MATCH: and her pin');
    assert.equal(S.ui.store() && S.ui.store().rid, 'x_pizza', '🔴 R3-GATE-MATCH: the held tap opened');
    assert.equal(st.getItem(OWNER), 'u:u_ana', 'still hers'); assert.deepEqual(S.replaced, [], 'no restart');
  } finally { S.w.close(); }
});
for (const who of [null, 'u_bob']) {
  test(`r3 GATE-MISMATCH: her device opened by ${who ? 'ANOTHER member' : 'a guest'} — her records are wiped before anything reads them (no restart), the held tap is DROPPED, the stamp ${who ? 'names him' : 'is «guest»'}${who ? ', his own mark kept' : ''}`, async () => {
    const st = await memberWithOrder();
    if (who) st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: who }));
    const g = gateQ(); const { S } = await relaunch(st, who, { fbOpts: { persisted: who, authGate: g } });
    try {
      await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
      assert.equal(S.ui.store(), null, '🔴 R3-GATE-MISMATCH: the tap is held until the session settles');
      await release(g);
      assert.deepEqual(unkeyedOf(st), [], '🔴 R3-GATE-MISMATCH: none of her unkeyed records is left');
      for (const k of ['capp:addr:u_ana', 'capp:member_profile']) assert.equal(st.getItem(k), null, `🔴 R3-GATE-MISMATCH: ${k} is gone`);
      assert.equal(S.ui.state.order, null, '🔴 R3-GATE-MISMATCH: her order never shown');
      assert.equal(S.ui.store(), null, '🔴 R3-GATE-MISMATCH: the held tap is dropped, never replayed');
      assert.equal(st.getItem(OWNER), who ? 'u:' + who : 'guest', '🔴 R3-GATE-MISMATCH: stamped to who settled — after the wipe');
      if (who) assert.equal(JSON.parse(st.getItem('capp:member_complete')).uid, who, 'his own mark stays');
      assert.deepEqual(S.replaced, [], '🔴 R3-GATE-MISMATCH: no restart (nothing of hers was read)');
    } finally { S.w.close(); }
  });
}
test('r3 GATE-UNSTAMPED (upgrade, delayed auth — Codex #494 #7): an unstamped cart while the session is still settling ⇒ a store tap is HELD, then DROPPED at the settle (a missing stamp is a mismatch), and the cart is wiped', async () => {
  const st = memStorage(cartOf('x_pizza', anyDish().key));
  const g = gateQ(); const { S } = await relaunch(st, null, { fbOpts: { persisted: null, authGate: g } });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.equal(S.ui.store(), null, 'premise: the tap is held until the session settles');
    await release(g);
    assert.equal(st.getItem('capp:x_pizza:cart'), null, 'the unstamped cart is wiped');
    assert.equal(S.ui.store(), null, '🔴 R3-GATE-UNSTAMPED: the held tap is dropped (never replayed into nobody\'s records)');
    assert.equal(st.getItem(OWNER), 'guest', 'then stamped');
  } finally { S.w.close(); }
});
test('r3 GATE-UNSTAMPED (upgrade): records with NO stamp are nobody\'s — the settling guest gets none of them', async () => {
  const st = memStorage(cartOf('x_pizza', anyDish().key));
  const { S } = await relaunch(st, null);
  try {
    await flush(); await flush();
    assert.equal(st.getItem('capp:x_pizza:cart'), null, '🔴 R3-GATE-UNSTAMPED: an unstamped record is wiped at settle (a missing stamp is a mismatch)');   // the RAW key (Codex #492: recOf reads null for any untagged record)
    assert.equal(st.getItem(OWNER), 'guest', 'then stamped');
  } finally { S.w.close(); }
});
test('r3 GATE-UNAVAILABLE: the session never settles (the SDK silent past its 10 s) ⇒ fail CLOSED — nothing of hers read, the tap still held, nothing wiped', async () => {
  const st = await memberWithOrder();
  const g = gateQ(); const { S } = await relaunch(st, 'u_ana', { fbOpts: { persisted: 'u_ana', authGate: g } });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    await flush(11000);
    assert.equal(S.ui.state.order, null, '🔴 R3-GATE-UNAVAILABLE: still nothing of hers');
    assert.equal(S.ui.store(), null, '🔴 R3-GATE-UNAVAILABLE: the tap still held');
    assert.ok(recOf(st.getItem('capp:active_order')), '🔴 R3-GATE-UNAVAILABLE: nothing wiped on a guess');
  } finally { S.w.close(); }
});
test('r3 GATE-ROUTE: a cold /r/x_pizza on her device mounts NO store before her session settles; then it mounts once, her cart in it', async () => {
  const { S: A, st } = await seedCheckout();
  try { A.click('[data-act="type"][data-val="delivery"]'); await flush(); } finally { A.w.close(); }   // the store's own cart writer
  assert.ok(recOf(st.getItem('capp:x_pizza:cart')), 'premise: her cart (the real writer)');
  const g = gateQ(); const { S } = await relaunch(st, 'u_ana', { fbOpts: { persisted: 'u_ana', authGate: g }, url: 'https://app.test/r/x_pizza', routing: true });
  try {
    await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 R3-GATE-ROUTE: no store mounted before the session settles');
    await release(g); await until(() => S.ui.store());
    assert.equal(S.ui.store().rid, 'x_pizza', '🔴 R3-GATE-ROUTE: then the route mounts it');
    assert.equal(S.ui.store().ui.cart.count(), 1, '🔴 R3-GATE-ROUTE: with her cart');
  } finally { S.w.close(); }
});
for (const who of [null, 'u_bob']) {
  test(`r3 Codex #173 #4 (P1): she left for the hosted payment; ${who ? 'another member' : 'a guest'} opens the payment return — no poll with her capability, nothing of hers shown, her records gone`, async () => {
    const { S, st, sent } = await memberCardSend();
    let oid = null;
    try { const ch = sent.find((x) => x[0] === '/x/p' && x[1] && x[1].order_id); assert.ok(ch, 'premise: her charge'); oid = ch[1].order_id; } finally { S.w.close(); }   // the page left for PixelPay: no sign-out ran
    if (who) st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: who }));
    const calls = [];
    const apiFetch = (u, i) => { calls.push(u.split('?')[0]); return u.startsWith('/x/q') ? quoteOk(u, i) : new Promise(() => {}); };
    const { S: B } = await relaunch(st, who, { apiFetch, search: `?pay=complete&order=${oid}&t=pt_1` });
    try {
      await flush(); await flush(700);
      assert.deepEqual(calls.filter((u) => u === '/x/s'), [], '🔴 C173-4: no payment poll for her order');
      assert.deepEqual(unkeyedOf(st), [], '🔴 C173-4: her order records are gone');
      const shown = B.w.document.body.textContent + JSON.stringify((B.ui.store() && B.ui.store().ui.state.flow) || {});
      for (const t of ['Casa azul', 'Col. Trejo', 'Ana']) assert.ok(!shown.includes(t), `🔴 C173-4: «${t}» (hers) is nowhere`);
    } finally { B.w.close(); }
  });
}
test('r3 GUEST-SIGNIN-KEEP: a guest who signs in keeps her own cart and location (the «guest» stamp is adopted, then names her) — no wipe, no restart', async () => {
  const fb = fakeFirebase(); const srv = signupServer(ANA);
  const st = memStorage({ [OWNER]: 'guest', ...tagAll({ 'capp:guest_loc': JSON.stringify({ lat: 15.52, lng: -88.04, confirmed: true, source: 'pin', v: 1 }), ...cartOf('x_pizza', anyDish().key) }, 'guest') });
  const S = bootShell({ auth: 'unresolved', storage: st, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } });
  try {
    await flush(); await flush();
    await signInViaSheet(S); S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); await flush();
    assert.ok(recOf(st.getItem('capp:x_pizza:cart')) && recOf(st.getItem('capp:guest_loc')), '🔴 R3-SIGNIN-KEEP: her guest cart and location stay');
    assert.equal(st.getItem(OWNER), 'u:u_ana', '🔴 R3-SIGNIN-KEEP: the stamp now names her');
    assert.deepEqual(S.replaced, [], 'no restart');
  } finally { S.w.close(); }
});
// ── r3 Codex #173 P2/P3 (the picker; not identity — the restart does not touch them) ──
test('r3 Codex #173 #7 (P2): the owned token held by the SDK never holds the picker — the pick settles at the transport\'s cap (UNKNOWN: sand line, rows live), and the late token sends nothing', async () => {
  const hold = { on: false, q: [] };
  const { S, addr } = await dirBoot({ fbOpts: { hold } });
  try {
    await toDirecciones(S); await flush();
    hold.on = true;
    S.click(dirRow(S, AID.trabajo)); await flush();
    assert.ok(S.ui.state.addrPick, 'premise: the pick waits on its owned token');
    await flush(25000);
    assert.equal(S.ui.state.addrPick, null, '🔴 C173-7: the pick settled (bounded by the cap)');
    assert.equal(sandOf(S, '.flow'), SAND, '🔴 C173-7: the calm sand line (UNKNOWN)');
    assert.ok(!S.qa('.addrlist [aria-disabled="true"]').length, '🔴 C173-7: the rows are live again');
    hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush();
    assert.deepEqual(addrWrites(addr), [], '🔴 C173-7: the late token sends nothing');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 Codex #173 #9 (P2): Inicio\'s open «Entregar en» sheet paints the pick — the spinner on the tapped row (the rest disabled) while it waits, the sand line on a refusal', async () => {
  const h = held();
  const { S, addr } = await dirBoot({ uses: ['use_trabajo_late'], ugate: () => h.gate() });
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush();
    S.click(sheetRow(S, AID.trabajo)); await flush();
    assert.equal(sheetRow(S, AID.trabajo).getAttribute('aria-busy'), 'true', '🔴 C173-9: the tapped row spins in the open sheet');
    assert.ok(off(sheetRow(S, AID.casa)), '🔴 C173-9: the other row is disabled');
    h.release(); await flush(); await flush(); await flush();
    assert.equal(sandOf(S, '#layer'), SAND, '🔴 C173-9: the refusal\'s sand line in the open sheet');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 Codex #173 #5 (P2): a refused pick whose re-read ADOPTS another selection (the form chose Mamá) re-seeds the editable checkout with it — row, pin and the open sheet\'s selection', async () => {
  const mama = ADX.scenarios.m3_profile_mama.body.addresses.find((a) => a.id === AID.mama);
  const { S, ui, addr } = await seedCheckout({ reads: ['m3_profile_casa', 'm3_profile_mama'], uses: ['m3_use_trabajo_stale'] });
  try {
    assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', 'premise: Casa seeds the checkout');
    S.click('[data-act="co-addr"]'); await flush();
    S.click(sheetRow(S, AID.trabajo)); await flush(); await flush(); await flush();
    assert.equal(sandOf(S, '#layer'), SAND, 'premise: the refusal\'s sand line (409 ⇒ the re-read adopted Mamá)');
    assert.deepEqual([ui.state.flow.pin.lat, ui.state.flow.pin.lng], [mama.lat, mama.lng], '🔴 C173-5: the checkout prices / routes the address now in use (Mamá)');
    assert.ok(/^Mamá · /.test(addrBold(S) || ''), `🔴 C173-5: its row names Mamá (${addrBold(S)})`);
    assert.ok(sheetRow(S, AID.mama) && sheetRow(S, AID.mama).classList.contains('on'), '🔴 C173-5: the open sheet marks Mamá in use');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 Codex #173 #6 (P2): a pick in flight holds EVERY pin / location control of the checkout — the map and its row are disabled and open no editor', async () => {
  const h = held();
  const { S, ui, addr } = await seedCheckout({ ugate: () => h.gate() });
  try {
    S.click('[data-act="co-addr"]'); await flush(); S.click(sheetRow(S, AID.trabajo)); await flush(); S.click('#layer [data-act="lclose"]'); await flush();
    const map = S.q('.map[data-act="pin"]'); assert.ok(map, 'premise: the checkout map');
    assert.ok(off(map), '🔴 C173-6: the map is disabled while the pick is in flight');
    S.click(map); await flush();
    assert.notEqual(ui.state.layerKind, 'pin', '🔴 C173-6: «Ajustar pin» opens no editor mid-pick');
    h.release(); await flush(); await flush();
    assert.ok(!off(S.q('.map[data-act="pin"]')), 'live again after the 200');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 Codex #173 #8 (P2): the address ALREADY in use, picked again after a device location, goes through the CAS (the real handler\'s 200) and puts the saved address back in use', async () => {
  const { S, addr } = await dirBoot({ uses: ['use_casa_same'] });
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush(); S.click('#layer [data-act="addr-new"]'); await flush(); S.click('[data-act="pin-done"]'); await flush(); await flush();
    assert.equal(S.ui.state.locPick, 'device', 'premise: a device location took over');
    S.click('.addr-btn'); await flush(); S.click(sheetRow(S, AID.casa)); await flush(); await flush(); await flush();
    assert.deepEqual(addrWrites(addr), [{ id: AID.casa, expected_rev: 0, expected_default: AID.casa }], '🔴 C173-8: the same id is written through the CAS (the fence)');
    assert.equal(S.ui.state.locPick, 'saved', '🔴 C173-8: the saved address is back in use');
    assert.equal(txt(S.q('.addr-btn .v > span')), 'Casa', '🔴 C173-8: the pill names it');
    noProblems(addr);
  } finally { S.w.close(); }
});
test('r3 Codex #173 #10 (P2): a confirmed pick landing while the card TIP step is open (not yet sent) re-seeds the flow — the tip step is editable, «Enviando» is not', async () => {
  const h = held();
  const { S, ui, addr } = await seedCheckout({ ugate: () => h.gate() });
  try {
    S.click('[data-act="co-addr"]'); await flush(); S.click(sheetRow(S, AID.trabajo)); await flush(); S.click('#layer [data-act="lclose"]'); await flush();
    if (S.q('[data-act="pay"][data-val="online"]')) { S.click('[data-act="pay"][data-val="online"]'); await flush(); }
    S.click('#cta'); await flush(); await until(() => ui.state.screen === 'tip', 4000).catch(() => {});
    assert.equal(ui.state.screen, 'tip', 'premise: the card tip step (nothing sent)');
    h.release(); await flush(); await flush();
    assert.equal(ui.state.flow.saved && ui.state.flow.saved.label, 'Trabajo', '🔴 C173-10: the undispatched flow takes the confirmed pick');
    noProblems(addr);
  } finally { S.w.close(); }
});

// ── r3 Codex #178 (HIGH, REVISE): the cross-tab stale writer, the SDK switch before the listener, a refused sign-out's caches, a member-
// stamped device with no records yet, a recovery at the same pin ──
test('r3 Codex #178 #1 (P1): another TAB of the device signs her out while this tab\'s charge is in flight — the late reply writes nothing back, this tab seals itself and restarts, and the guest\'s return shows nothing of hers', async () => {
  const { S: A, st, sent, release } = await memberCardSend({ holdCharge: true });
  let oid = null;
  try {
    const ch = sent.find((x) => x[0] === '/x/p' && x[1] && x[1].order_id); assert.ok(ch, 'premise: her charge is in flight (held)'); oid = ch[1].order_id;
    const { S: B, fb: fbB } = await relaunch(st, 'u_ana');   // tab B: the same device storage, its own SDK instance
    try { await flush(); await signOutNow(fbB); assert.equal(B.replaced.length, 1, 'premise: tab B wiped and restarted'); } finally { B.w.close(); }
    release(); await flush(); await flush(); await flush(700);   // tab A's late reply — A's SDK has not told A yet
    assert.equal(recOf(st.getItem('capp:x_pizza:pending_pay')), null, '🔴 C178-1: the stale tab writes no payment record back');
    assert.equal(recOf(st.getItem('capp:x_pizza:sent_order')), null, '🔴 C178-1: nor her sent order');
    assert.equal(A.replaced.length, 1, '🔴 C178-1: the stale tab sealed itself and restarted');
  } finally { A.w.close(); }
  const calls = [];
  const apiFetch = (u, i) => { calls.push(u.split('?')[0]); return u.startsWith('/x/q') ? quoteOk(u, i) : new Promise(() => {}); };
  const { S: G } = await relaunch(st, null, { apiFetch, search: `?pay=complete&order=${oid}&t=pt_1` });
  try {
    await flush(); await flush(700);
    assert.deepEqual(calls.filter((u) => u === '/x/s'), [], '🔴 C178-1: the guest\'s boot polls nothing of hers');
    for (const t of ['Casa azul', 'Col. Trejo']) assert.ok(!G.w.document.body.textContent.includes(t), `🔴 C178-1: «${t}» (hers) is nowhere`);
  } finally { G.w.close(); }
});
test('r3 Codex #178 #2 (P1): the SDK switched to Bob BEFORE the shell heard (the listener held) — Ana\'s order is never dispatched (never with Bob\'s token) and the app leaves', async () => {
  const notifyGate = { on: false, q: [] }, co = [];
  const apiFetch = (u, i) => { if (u.startsWith('/x/c')) co.push((i.headers || {})['x-firebase-id-token'] || null);
    return u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true, order_id: JSON.parse(i.body).order_id, tracking_token: 'tok_abcdefgh12' }) }) : new Promise(() => {}); };
  const { S, fb } = await seedCheckout({ apiFetch, fbOpts: { notifyGate } });
  try {
    await flush(); await flush();
    if (S.q('[data-act="pay"][data-val="cash"]')) { S.click('[data-act="pay"][data-val="cash"]'); await flush(); }
    notifyGate.on = true; const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob');
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: the SDK is Bob, the shell still holds Ana (the listener is held)');
    S.click('#cta'); await flush(); if (S.q('#layer [data-act="placing-go"]')) S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
    assert.ok(!co.some((t) => subOf(t) === 'u_bob'), '🔴 C178-2: Bob\'s token never carries her order');
    assert.deepEqual(co, [], '🔴 C178-2: her order is not dispatched at all');
    assert.ok(S.q('#swap'), '🔴 C178-2: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
// Codex #189 #1 (P1): the SDK's answer that its user CHANGED (switched, or signed out) is a refusal — never Ana's cached token; a token
// that merely failed (network / timeout) keeps today's path. Codex's two repros: the switch lands while her token is in flight, and the
// SDK signs out before the token is asked
for (const [how, flip, line] of [
  ['the SDK switches to Bob while her token is IN FLIGHT', async (authMod) => authMod.signInWithCustomToken(null, 'ct:u_bob'), 'Cambiando de cuenta…'],
  ['the SDK signs out BEFORE her token is asked', null, 'Cerrando sesión…'],
]) {
  test(`r3 Codex #189 #1 (P1): ${how} (the listener held) — her order is never dispatched with her cached token, and the app leaves`, async () => {
    const notifyGate = { on: false, q: [] }, hold = { on: false, q: [] }, co = [];
    const apiFetch = (u, i) => { if (u.startsWith('/x/c')) co.push((i.headers || {})['x-firebase-id-token'] || null);
      return u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true, order_id: JSON.parse(i.body).order_id, tracking_token: 'tok_abcdefgh12' }) }) : new Promise(() => {}); };
    const { S, fb } = await seedCheckout({ apiFetch, fbOpts: { notifyGate, hold } });
    try {
      await flush(); await flush();
      if (S.q('[data-act="pay"][data-val="cash"]')) { S.click('[data-act="pay"][data-val="cash"]'); await flush(); }
      assert.ok(S.ui.state.member && S.ui.state.member.idToken, 'premise: her token is cached (the fallback a transient failure keeps)');
      const { authMod } = await fb.loadSdk(); notifyGate.on = true;
      const held = () => assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: the SDK moved, the shell still holds Ana (the listener is held)');
      if (!flip) { await authMod.signOut(null); held(); }
      else hold.on = true;
      S.click('#cta'); await flush(); if (S.q('#layer [data-act="placing-go"]')) S.click('#layer [data-act="placing-go"]'); await flush();
      if (flip) { assert.ok(hold.q.length > 0, 'premise: her token read is in flight'); await flip(authMod); held(); hold.on = false; for (const r of hold.q.splice(0)) r(); }
      await flush(); await flush(); await flush();
      assert.deepEqual(co, [], '🔴 C189-1: her order is not dispatched (never with her cached token)');
      assert.equal(txt(S.q('#swap p')), line, '🔴 C189-1: the app leaves (the overlay)');
    } finally { S.w.close(); }
  });
}
// Codex #193 (P1): a token of ANOTHER user must never leave with her request — whatever path cached it. (a) Codex's repro: the SDK is
// Bob (listener held), her token reaches its refresh, the refresh runs, then every owned read fails and she submits; (b) the SINK: a
// foreign token sits in her cache through the transport's ONE setter (any path, today's or a future one) and the owned read fails
const c193 = () => {
  const clock = { t: T0 }, L = longTimers(), sent = [], net = { down: false, once: false }, notifyGate = { on: false, q: [] };
  const fb = fakeFirebase({ persisted: 'u_ana', tokExp: T0 + 120e3, rotate: true, notifyGate, failIf: () => (net.once ? (net.once = false) : net.down) });
  const apiFetch = (u, i) => { sent.push([u.split('?')[0], (i && i.headers && i.headers['x-firebase-id-token']) || null]);
    return u.startsWith('/x/q') ? quoteOk(u, i) : u.startsWith('/x/c') ? Promise.resolve({ status: 200, ok: true, json: async () => ({ ok: true, order_id: JSON.parse(i.body).order_id, tracking_token: 'tok_abcdefgh12' }) }) : new Promise(() => {}); };
  return { clock, L, sent, net, notifyGate, fb, S: memberBoot({ fb, apiFetch, now: clock, timers: L.T }) };
};
const c193Submit = async (S) => { S.click('#cta'); await flush(); if (S.q('#layer [data-act="placing-go"]')) S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(); };
test('r3 Codex #193 (P1) repro: the SDK is Bob (listener held) and her token\'s REFRESH runs, then the owned read fails — Bob\'s token never carries her request, and the app leaves', async () => {
  const { clock, L, sent, net, notifyGate, fb, S } = c193();
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
    await toShellCheckout(S); S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
    const { authMod } = await fb.loadSdk(); notifyGate.on = true; net.down = true; await authMod.signInWithCustomToken(null, 'ct:u_bob');
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: the SDK is Bob, the shell still holds Ana (the listener is held)');
    const exp = [...L.pend.keys()]; assert.equal(exp.length, 1, 'premise: only her token\'s expiry is armed');
    sent.length = 0; clock.t = T0 + exp[0].ms; L.fire(); await flush(); await flush();   // her token's refresh threshold: the expiry fires
    net.once = true; L.fire(); await flush(); await flush(); await flush();   // the refresh runs (one SDK read answers), then the network is down
    if (!S.q('#swap')) await c193Submit(S);
    assert.ok(!sent.some(([, t]) => subOf(t) === 'u_bob'), '🔴 C193: Bob\'s token never carries her request');
    assert.ok(S.q('#swap'), '🔴 C193: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
// #236 P2's void is scoped: a MOUNTED member's token timers stay hers until the exit is confirmed (#178 #3) — a refused sign-out leaves
// her refresh live
test('r3 Codex #236 P2 (scope): a REFUSED sign-out keeps her token refresh live — the expiry still re-reads her token', async () => {
  const clock = { t: T0 }, L = longTimers();
  const fb = fakeFirebase({ persisted: 'u_ana', tokExp: T0 + 120e3, rotate: true, failSignOut: 1 });
  const S = memberBoot({ fb, apiFetch: (u, i) => (u.startsWith('/x/q') ? quoteOk(u, i) : new Promise(() => {})), now: clock, timers: L.T });
  try {
    await until(() => S.ui.state.member); await flush();
    const exp = [...L.pend.keys()]; assert.equal(exp.length, 1, 'premise: her token\'s expiry is armed');
    await viaRow(null, S); await flush();
    assert.deepEqual(S.replaced, [], 'premise: the sign-out was refused (no restart)');
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: she is still the member');
    const r0 = fb.calls.reads; clock.t = T0 + exp[0].ms + 1;
    for (let i = 0; i < 3; i++) { L.fire(); await flush(); await flush(); }
    assert.ok(fb.calls.reads > r0, '🔴 C236-P2-SCOPE: after a refused sign-out her token refresh still runs');
  } finally { S.w.close(); }
});
// Codex #236 P2 (single tab, native too): an admission already waiting on its token when this tab LEAVES never lands — the SDK switched
// (its listener held, so the auth state still names her): the owned read inside the admission is the leave; S.member stays empty
test('r3 Codex #236 P2: her restored admission waits on its token; the SDK switches to Bob (listener held) ⇒ the owned read leaves, and the admission never lands — no member in the leaving tab', async () => {
  const hold = { on: true, q: [] }, gate = { on: false, q: [] };
  const { S, fb } = await pedidosBoot({}, { fbOpts: { hold, notifyGate: gate }, noFlush: true });
  try {
    await until(() => hold.q.length >= 1); await flush();
    assert.equal(S.ui.state.member || null, null, 'premise: her admission waits on its token');
    gate.on = true; hold.on = false;
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();   // the SDK is Bob's; the shell not told
    for (const r of hold.q.splice(0)) r(); await flush(); await flush(); await flush();   // her token read answers: another user ⇒ the leave
    assert.equal(S.replaced.length, 1, 'premise: the tab left (switch)');
    assert.equal(S.ui.state.member || null, null, '🔴 C236-P2: an admission that resumes after the leave never repopulates the member');
    gate.on = false; for (const e of gate.q.splice(0)) e(); await flush(); await flush();
    assert.equal(S.ui.state.member || null, null, 'and none after the listener is told');
  } finally { S.w.close(); }
});
test('r3 (re-anchor r3-rs-21) leave() ends her identity IN MEMORY before the restart (the checkout mounted): the shell holds no member, her token timers are void — a refresh due after the leave never reads the SDK', async () => {
  const { clock, L, fb, S } = c193();
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
    await toShellCheckout(S); await flush();
    assert.ok(S.ui.store(), 'premise: her checkout is mounted');
    const exp = [...L.pend.keys()]; assert.equal(exp.length, 1, 'premise: her token\'s expiry is armed');
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush();
    assert.equal(S.replaced.length, 1, 'premise: the switch left (the restart is recorded; the page is still alive)');
    assert.equal(S.ui.state.member, null, '🔴 C178-DROP: the shell holds no member after the leave');
    assert.ok(!L.pend.has(exp[0]), '🔴 C178-DROP: her token expiry is cancelled');
    const r0 = fb.calls.reads; clock.t = T0 + exp[0].ms + 60e3;
    for (let i = 0; i < 4; i++) { L.fire(); await flush(); await flush(); }
    assert.equal(fb.calls.reads, r0, '🔴 C178-DROP: a refresh due after the leave never reads the SDK');
  } finally { S.w.close(); }
});
test('r3 Codex #193 (P1) SINK: a foreign token in her cache (through the ONE setter) and a failed owned read — her request is never sent with it; she leaves', async () => {
  const { sent, net, S } = c193();
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]') && S.ui.state.member); await flush();
    await toShellCheckout(S); S.click('#app [data-act="type"][data-val="pickup"]'); await flush(); await flush();
    const A = require('./capp-api.js'); assert.ok(A.acceptToken(S.ui.state.member, TOK('u_bob'), T0), 'premise: the ONE setter took a usable token of another user');
    net.down = true; sent.length = 0;
    await c193Submit(S);
    assert.ok(!sent.some(([, t]) => subOf(t) === 'u_bob'), '🔴 C193-SINK: a token whose user is not hers never leaves with her request');
    assert.ok(S.q('#swap'), '🔴 C193-SINK: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
// Codex #197 (P1, the CLASS): EVERY member request outside the transport takes its token through the shell's ONE owned accessor — the SDK
// switched to Bob while the shell's listener is held, an action of Ana's never carries Bob's token and the app leaves. Codex's repro
// (togglePromos) + one representative per caller family: push (tokFor), the member reads (Pedidos), the favorite write, the pay
// adjustment (payHeaders), the signup's completeProfile (its expected user = the account the sheet just signed in)
const bobHeld = async (fb, gate) => { const { authMod } = await fb.loadSdk(); gate.on = true; await authMod.signInWithCustomToken(null, 'ct:u_bob'); };
const anaHeld = (S) => assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: the SDK is Bob, the shell still holds Ana (the listener is held)');
test('r3 Codex #197 (P1) repro: Notificaciones «Por correo y WhatsApp» after the SDK switched to Bob — setPromos never carries Bob\'s token (his consent untouched); the app leaves', async () => {
  const gate = { on: false, q: [] }; const ok = await g7Boot({ fbOpts: { notifyGate: gate } }); await toNotifsG7(ok.S);
  try {
    await bobHeld(ok.fb, gate); anaHeld(ok.S);
    ok.S.click('[data-act="promos"]'); await flush(); await flush(); await flush();
    assert.ok(!ok.srv.sent.some((x) => x[0] === 'setPromos' && subOf(x[2]) === 'u_bob'), '🔴 C197-promos: Ana\'s toggle never writes with Bob\'s token');
    assert.ok(ok.S.q('#swap'), '🔴 C197-promos: the app leaves (the overlay)');
  } finally { ok.S.w.close(); }
});
test('r3 Codex #197 (P1) push (tokFor): «Pedidos» notifications switched on after the SDK switched to Bob — no push call carries Bob\'s token; the app leaves', async () => {
  const gate = { on: false, q: [] }; const { S, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, fbOpts: { notifyGate: gate } });
  try {
    await toNotifs(S); await until(() => srv.calls.some((c) => c.name === 'getCustomerPushPrefs')); await flush(); await flush();
    const n0 = srv.calls.length; await bobHeld(fb, gate); anaHeld(S);
    S.click('.switch[data-k="pedidos"]'); await flush(); await flush(); await flush(); await flush();
    assert.ok(!srv.calls.slice(n0).some((c) => subOf(c.headers['x-firebase-id-token']) === 'u_bob'), '🔴 C197-push: no push call with Bob\'s token');
    assert.ok(S.q('#swap'), '🔴 C197-push: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
test('r3 Codex #197 (P1) member reads: «Pedidos» opened after the SDK switched to Bob — getMyOrders never carries Bob\'s token (his history never read for her); the app leaves', async () => {
  const gate = { on: false, q: [] }; const { S, mo, fb } = await pedidosBoot({ u_ana: {}, u_bob: {} }, { fbOpts: { notifyGate: gate } });
  try {
    await bobHeld(fb, gate); anaHeld(S); const n0 = mo.calls.length;
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); await flush();
    assert.ok(!mo.calls.slice(n0).some((c) => subOf(c.headers['x-firebase-id-token']) === 'u_bob'), '🔴 C197-reads: getMyOrders never with Bob\'s token');
    assert.ok(S.q('#swap'), '🔴 C197-reads: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
test('r3 Codex #197 (P1) favorite write: the store heart tapped after the SDK switched to Bob — setFavorite never carries Bob\'s token; the app leaves', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:fav:u_ana', JSON.stringify({ v: 1, favorites: ['x_pizza'], recent: [] }));
  const fav = favServer({ favs: ['x_pizza'] }), gate = { on: false, q: [] };
  const { S, fb } = await pedidosBoot({}, { fav, storage: st, fbOpts: { notifyGate: gate } });
  try {
    await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    await bobHeld(fb, gate); anaHeld(S); const n0 = fav.calls.length;
    S.click(S.q('.store-nav [data-act="fav"]')); await flush(); await flush(); await flush();
    assert.ok(!fav.calls.slice(n0).some((c) => subOf(c.tok) === 'u_bob'), '🔴 C197-fav: setFavorite never with Bob\'s token');
    assert.ok(S.q('#swap'), '🔴 C197-fav: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
test('r3 Codex #197 (P1) pay adjustment (payHeaders): a pending adjustment read after the SDK switched to Bob — getPayAdjust never carries Bob\'s Bearer; the app leaves', async () => {
  const exp = T0 + 10 * 60e3, gate = { on: false, q: [] };
  const { S, srv, made, TOKEN, fb } = payMember({ fbOpts: { notifyGate: gate }, reply: (e) => e.method === 'GET' ? { view: payInc(2, 'pending'), server_now: exp - 120000 } : { outcome: 'action_required', view: payInc(3, 'action_required'), server_now: exp - 100000 } });
  try {
    await until(() => S.ui.state.member && made.some((e) => e.url.includes('/order_pay_view/'))); await flush();
    await bobHeld(fb, gate); anaHeld(S);
    made.find((e) => e.url === `https://rtdb.test/order_pay_view/${TOKEN}.json`).emit('put', '/', payInc(2, 'pending')); await flush(); await flush(); await flush();
    assert.ok(!srv.log.some((e) => subOf(String(e.auth || '').replace(/^Bearer /, '')) === 'u_bob'), '🔴 C197-pay: no adjustment call with Bob\'s Bearer');
    assert.ok(S.q('#swap'), '🔴 C197-pay: the app leaves (the overlay)');
  } finally { S.w.close(); }
});
test('r3 Codex #197 (P1) signup: a NEW account\'s «Guardar» after the SDK switched to another user — completeProfile never carries that user\'s token (the sheet\'s own account is the expected one)', async () => {
  const gate = { on: false, q: [] }, fb = fakeFirebase({ notifyGate: gate }), srv = signupServer({ ...ANA, is_new: true, completion: 'needed', profile: null });
  const S = bootShell({ auth: 'unresolved', storage: memStorage(), runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } }); await flush(); await flush();
  try {
    await signInViaSheet(S); const h = suHost(S);
    const em = h.querySelector('#su-email'); em.value = 'ana@gmail.com'; em.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click(h.querySelector('[data-su="email-go"]')); await flush();
    const nm = h.querySelector('#su-name'); nm.value = 'Ana Pérez'; nm.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    const c = h.querySelector('#su-terms'); c.checked = true; c.dispatchEvent(new S.w.Event('change', { bubbles: true })); await flush();
    await bobHeld(fb, gate);
    S.click(h.querySelector('[data-su="save"]')); await flush(); await flush(); await flush();
    assert.ok(!srv.heads.some((x) => x[0] === 'completeProfile' && subOf(x[1]) === 'u_bob'), '🔴 C197-signup: completeProfile never with another user\'s token');
  } finally { S.w.close(); }
});
// Codex #189 P2-2 / P2-3 (owner 11-19: option A — two one-place checks). Codex #189's exact repros.
test('r3 Codex #189 P2-2: a STALE tab\'s delayed sign-out (tab B already left; a guest built a cart since) never wipes the device — the guest\'s cart and stamp stay; the stale tab restarts', async () => {
  const { S: A, fb: fbA, st } = await dirBoot();
  try {
    const { S: B, fb: fbB } = await relaunch(st, 'u_ana'); try { await signOutNow(fbB); assert.equal(B.replaced.length, 1, 'premise: tab B wiped and restarted'); } finally { B.w.close(); }
    const { S: G } = await relaunch(st, null);
    try {
      G.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); const u = G.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
      G.click('.seg [data-val="delivery"]'); await flush();   // the store's own cart writer
      const cart = recOf(st.getItem('capp:x_pizza:cart')); assert.ok(cart, 'premise: the guest\'s cart is on the device'); assert.equal(st.getItem(OWNER), 'guest', 'premise: the device is the guest\'s');
      await signOutNow(fbA); await flush();   // tab A's sign-out lands late (before any storage event reached it)
      assert.equal(recOf(st.getItem('capp:x_pizza:cart')), cart, '🔴 C189-P2-2: the guest\'s cart is never wiped by a stale tab');
      assert.equal(st.getItem(OWNER), 'guest', '🔴 C189-P2-2: the device\'s stamp stays the guest\'s');
      assert.deepEqual(A.replaced, ['https://app.test/'], 'the stale tab restarts at the root');
    } finally { G.w.close(); }
  } finally { A.w.close(); }
});
test('r3 Codex #189 P2-3: a device whose owner stamp cannot be PERSISTED (quota) — two fresh guest boots never restart on their own; member records fail closed', async () => {
  const base = memStorage(), storage = { ...base, setItem(k, v) { if (k === OWNER) throw new Error('QuotaExceededError'); base.setItem(k, v); }, get length() { return base.length; } };
  const rows = [];
  for (let i = 0; i < 2; i++) {
    const { S } = await relaunch(storage, null);
    try {
      await flush();
      S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); const u = S.ui.store() && S.ui.store().ui;
      if (u) { u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render(); S.click('.seg [data-val="delivery"]'); await flush(); }
      rows.push({ restarts: S.replaced.length, overlay: !!S.q('#swap'), cart: recOf(base.getItem('capp:x_pizza:cart')) !== null });
    } finally { S.w.close(); }
  }
  assert.deepEqual(rows.map((r) => [r.restarts, r.overlay]), [[0, false], [0, false]], '🔴 C189-P2-3: a failed stamp write is never an ownership change (no restart, no overlay)');
  assert.ok(rows.every((r) => !r.cart), 'fails closed: no member record is written on a device whose stamp could not be stored');
});
test('r3 Codex #178 #3 (P2): a REFUSED sign-out keeps her device book byte for byte and the address in use — even when her profile can no longer be re-read', async () => {
  const { S, st, addr } = await dirBoot({ fbOpts: { failSignOut: 1 } });
  try {
    const book0 = st.getItem('capp:addr:u_ana'); assert.ok(book0, 'premise: her book on the device (the real read)');
    addr.handler = async () => { throw new Error('offline'); };   // every later read fails
    await viaRow(null, S); await flush(); await flush();
    assert.deepEqual(S.replaced, [], 'premise: the sign-out was refused (no restart)');
    assert.equal(st.getItem('capp:addr:u_ana'), book0, '🔴 C178-3: her book is kept byte for byte');
    S.ui.nav.tab({ name: 'home' }); await flush();
    assert.equal(txt(S.q('.addr-btn .v > span')), 'Casa', '🔴 C178-3: the address in use is still Casa');
  } finally { S.w.close(); }
});
test('r3 Codex #178 #4 (P2): a device stamped to a member with NO records yet is gated too — a store tap before the (signed-out) session settles is HELD; after it opens, the cart built is kept', async () => {
  const st = owned({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }) }, 'u:u_ana');
  const g = gateQ(); const { S } = await relaunch(st, null, { fbOpts: { persisted: null, authGate: g } });
  try {
    await until(() => S.q('.rlist .rcard[data-rid="x_pizza"]')); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    assert.equal(S.ui.store(), null, '🔴 C178-4: the store tap is held before the session settles');
    await release(g); await until(() => S.ui.store());
    const u = S.ui.store().ui; u.cart.inc(u.menu.dishes.find((d) => !d.launcher && !d.variantOf && !u.menu.pickupOnlyCats.has(String(d.cat))).key); u.render();
    S.click('.seg [data-val="delivery"]'); await flush();   // the store's own cart writer
    assert.ok(recOf(st.getItem('capp:x_pizza:cart')), '🔴 C178-4: the cart built after the settle is kept on the device');
    assert.equal(st.getItem(OWNER), 'guest', 'stamped to who settled');
  } finally { S.w.close(); }
});
test('r3 Codex #178 #5 (P2): a recovery that adopts ANOTHER saved address at the SAME pin (Mamá at Casa\'s door) re-seeds the checkout by the address — never kept because the coordinates match', async () => {
  const m4 = ADX.scenarios.m4_profile_mama_samepin.body.addresses.find((a) => a.id === AID.mama_samepin);
  const { S, ui, addr } = await seedCheckout({ reads: ['profile_default_casa', 'm4_profile_mama_samepin'], uses: ['m4_use_trabajo_stale'] });
  try {
    assert.equal(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', 'premise: Casa seeds the checkout');
    assert.deepEqual([m4.lat, m4.lng], [casaOf().lat, casaOf().lng], 'premise: the real writer saved Mamá at Casa\'s pin');
    S.click('[data-act="co-addr"]'); await flush(); S.click(sheetRow(S, AID.trabajo)); await flush(); await flush(); await flush();
    assert.equal(sandOf(S, '#layer'), SAND, 'premise: the refusal (409 ⇒ the re-read adopted Mamá)');
    assert.equal(ui.state.flow.saved && ui.state.flow.saved.label, 'Mamá', '🔴 C178-5: the checkout names Mamá (same pin as Casa)');
    assert.equal(ui.state.flow.details, m4.details, '🔴 C178-5: and carries Mamá\'s instructions');
    noProblems(addr);
  } finally { S.w.close(); }
});

// ── BOOK-STATE (PLAN-capp-book-state r0, OWNER-APPROVED 11-23, MOCKUP-capp-book-state Q1–Q5 all (a)): the book is KNOWN, LOADING or
// UNREADABLE — never «empty» by default. ONE state on the shell's book (S.book.load) read by every renderer. Only a phone WITHOUT a
// usable copy (first sign-in here, a v1 copy) ever loads; the real getMyProfile fixture (3a's handler) answers, held or failed ──
const LOADLINE = 'Cargando tus direcciones…', FAILLINE = 'No pudimos cargar tus direcciones. Reintentar';
const offlineOnce = (held) => (n) => (n === 0 ? Promise.reject(new Error('offline')) : held ? held.p : undefined);
test('BOOK-LOAD-1 (Q1 a, Q2 a, Q5 a): a book still loading draws «Cargando tus direcciones…» with «Agregar dirección» disabled — never an empty book; it fills in place ONCE when the book lands', async () => {
  const held = deferred(), { S, addr } = await dirBoot({ pgate: held.p });
  try {
    await toDirecciones(S);
    assert.equal(txt(S.q('.addrlist .aload')), LOADLINE, '🔴 BOOK-LOAD-1: the loading line in the list\'s place');
    assert.equal(S.qa('.addrlist [data-act="addr-use"]').length, 0, 'no rows yet');
    assert.equal(S.q('.addrlist [data-act="addr-new"]').getAttribute('aria-disabled'), 'true', '🔴 BOOK-LOAD-1: «Agregar dirección» waits while the book loads (no duplicate add)');
    S.click('.addrlist [data-act="addr-new"]'); await flush();
    assert.ok(!S.q('[data-act="pin-done"]'), '🔴 BOOK-LOAD-1: a tap on the disabled «Agregar dirección» opens nothing');
    held.resolve(); await flush(); await flush(); await flush();
    assert.deepEqual(dirRows(S).map((r) => r[2]), ['Casa · en uso', 'Trabajo', 'Agregar dirección Poné el pin en tu puerta y describí la referencia'], '🔴 BOOK-LOAD-1 (Q5): the open list fills in place once');
    assert.equal(S.q('.addrlist .aload'), null, 'the loading line leaves');
    assert.equal(S.q('.addrlist [data-act="addr-new"]').getAttribute('aria-disabled'), null, '«Agregar dirección» is live again');
    assert.equal(addrReads(addr).length, 1, 'ONE read');
  } finally { S.w.close(); }
});
test('BOOK-LOAD-1b (Q1 a, Q2 a, owner: «Usar mi ubicación actual» stays live): Inicio\'s «Entregar en» sheet while loading — the line in the rows\' place, «Agregar dirección» disabled, the location row LIVE; it fills in place', async () => {
  const held = deferred(), { S } = await dirBoot({ pgate: held.p });
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush();
    assert.equal(txt(S.q('#layer nav .aload')), LOADLINE, '🔴 BOOK-LOAD-1b: the sheet\'s loading line');
    assert.equal(S.q('#layer [data-act="addr-new"]').getAttribute('aria-disabled'), 'true', '🔴 BOOK-LOAD-1b: «Agregar dirección» waits');
    assert.equal(S.q('#layer [data-act="loc-use"]').getAttribute('aria-disabled'), null, '🔴 BOOK-LOAD-1b: «Usar mi ubicación actual» never waits for the book');
    held.resolve(); await flush(); await flush(); await flush();
    assert.deepEqual(S.qa('#layer [data-act="addr-use"]').map((b) => b.dataset.id), [AID.casa, AID.trabajo], '🔴 BOOK-LOAD-1b (Q5): the open sheet fills in place');
    assert.equal(S.q('#layer nav .aload'), null, 'the line leaves');
  } finally { S.w.close(); }
});
test('BOOK-LOAD-2 (Q3 a): a read that FAILS draws «No pudimos cargar tus direcciones.» + «Reintentar» — never the empty book; ONE tap = ONE read, and the list appears', async () => {
  const held = deferred(), { S, addr } = await dirBoot({ pgate: offlineOnce(held) });
  try {
    await toDirecciones(S); await flush();
    assert.equal(txt(S.q('.sandline.act')), FAILLINE, '🔴 BOOK-LOAD-2: the calm line + «Reintentar»');
    assert.equal(S.q('.addrlist .aload'), null, 'not «loading» forever');
    assert.equal(S.q('.addrlist [data-act="addr-new"]').getAttribute('aria-disabled'), 'true', '🔴 BOOK-LOAD-2: «Agregar dirección» waits while the book is unreadable');
    assert.equal(addrReads(addr).length, 1, 'premise: the one failed read — no retry loop');
    S.click('[data-act="book-retry"]'); await flush();
    assert.equal(addrReads(addr).length, 2, '🔴 BOOK-LOAD-2: «Reintentar» = ONE read');
    assert.equal(txt(S.q('.addrlist .aload')), LOADLINE, 'loading again while it runs'); assert.equal(S.q('.sandline.act'), null);
    held.resolve(); await flush(); await flush(); await flush();
    assert.deepEqual(dirRows(S).map((r) => r[1]), [AID.casa, AID.trabajo, null], '🔴 BOOK-LOAD-2: the book, in place');
  } finally { S.w.close(); }
});
test('BOOK-LOAD-3: a v1 device copy (no revision) is LOADING — never drawn as an empty book', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })), body = ADX.scenarios.profile_default_casa.body;
  st.setItem('capp:addr:u_ana', JSON.stringify({ v: 1, addresses: body.addresses, default_address: body.default_address }));
  const held = deferred(), { S } = await dirBoot({ storage: st, pgate: held.p });
  try {
    await toDirecciones(S);
    assert.equal(txt(S.q('.addrlist .aload')), LOADLINE, '🔴 BOOK-LOAD-3: a v1 copy waits for the read');
  } finally { held.resolve(); S.w.close(); }
});
test('BOOK-LOAD-4: a KNOWN empty book (the server said zero addresses) is the REAL empty state — no loading line, no sand line, «Agregar dirección» live', async () => {
  const { S } = await dirBoot({ reads: ['profile_empty'] });
  try {
    await toDirecciones(S);
    assert.deepEqual(dirRows(S).map((r) => r[0]), ['addr-new'], 'premise: no saved address');
    assert.equal(S.q('.aload'), null, '🔴 BOOK-LOAD-4: not «loading»'); assert.equal(S.q('.sandline.act'), null, '🔴 BOOK-LOAD-4: not «unreadable»');
    assert.equal(S.q('.addrlist [data-act="addr-new"]').getAttribute('aria-disabled'), null, '🔴 BOOK-LOAD-4: «Agregar dirección» is live');
    await toAccount(S);
    assert.equal(txt(S.q('.rows [data-act="addresses"] .t')), 'Direcciones Agregá tu dirección', '🔴 BOOK-LOAD-4: a KNOWN empty book keeps Cuenta\'s approved line «Agregá tu dirección»');
  } finally { S.w.close(); }
});
test('BOOK-LOAD-5 (Q4 a): while the book loads, the Inicio pill SAYS so to a screen reader — never «Agregá tu dirección»; nothing changes on screen', async () => {
  const held = deferred(), { S } = await dirBoot({ pgate: held.p });
  try {
    S.click('.tabbar [data-tab="home"]'); await flush();
    const pill = S.q('.addr-btn');
    assert.equal(pill.getAttribute('aria-label'), 'Dirección de entrega: cargando tu dirección', '🔴 BOOK-LOAD-5: the spoken label');
    assert.equal(txt(pill), 'Entregar en Tu ubicación', 'the visible pill is unchanged (zero shift)');
    await toAccount(S);
    assert.equal(txt(S.q('.rows [data-act="addresses"] .t')), 'Direcciones', '🔴 BOOK-LOAD-5: Cuenta\'s «Direcciones» row has no sub-line while the book loads (never the spoken label as text)');
    S.click('.tabbar [data-tab="home"]'); await flush();
    held.resolve(); await flush(); await flush(); await flush();
    assert.equal(S.q('.addr-btn').getAttribute('aria-label'), 'Dirección de entrega: Casa · Col. Trejo, San Pedro Sula', 'the book landed: the address in use');
  } finally { S.w.close(); }
});
// why the checkout's own sheet carries no book state (6c): its «Cambiar» exists ONLY on a flow seeded from a SAVED address (capp-ui
// addrRow), i.e. from a KNOWN book, and a book never becomes unknown again under a mounted checkout (only an identity change resets it,
// and that leaves the checkout). This cell pins that premise: while the book is not known the checkout offers the pin step, no sheet
test('BOOK-LOAD-6 (premise): while the book is loading or unreadable the checkout offers NO «Cambiar» — its «Entregar en» sheet only ever opens on a KNOWN book', async () => {
  for (const pgate of [deferred().p, offlineOnce(null)]) {
    const { S } = await seedCheckout({ pgate });
    try {
      assert.equal(S.q('[data-act="co-addr"]'), null, '🔴 BOOK-LOAD-6: no «Cambiar» over a book that is not known');
      assert.ok(S.q('.urow[data-act="pin"]'), 'the pin step instead (the guest-shaped row)');
    } finally { S.w.close(); }
  }
});
test('BOOK-LOAD-7: a KNOWN book never turns «unreadable» — a pick whose write AND owned re-read both fail keeps the list (the pick\'s own sand line only)', async () => {
  const { S } = await dirBoot({ pgate: (n) => (n === 1 ? Promise.reject(new Error('offline')) : undefined), ugate: () => 'OFFLINE' });
  try {
    await toDirecciones(S);
    S.click(`.addrlist [data-act="addr-use"][data-id="${AID.trabajo}"]`); await flush(); await flush(); await flush(); await flush();
    assert.equal(txt(S.q('.sandline')), 'No pudimos cambiar la dirección. Probá de nuevo.', 'premise: the pick failed (its own sand line)');
    assert.equal(S.q('.sandline.act'), null, '🔴 BOOK-LOAD-7: a known book is never drawn «unreadable»');
    assert.equal(S.q('.addrlist [data-act="addr-new"]').getAttribute('aria-disabled'), null, '🔴 BOOK-LOAD-7: a known book is never drawn «unreadable» — «Agregar dirección» stays live');
    assert.deepEqual(dirRows(S).map((r) => r[1]), [AID.casa, AID.trabajo, null], 'the list stays');
  } finally { S.w.close(); }
});
test('BOOK-LOAD-1c (Codex #271 P2): the book landing under an OPEN «Entregar en» sheet patches it IN PLACE — the same sheet node (no replayed entrance), the focused control keeps focus; a failed read and its «Reintentar» too', async () => {
  const held = deferred(), { S } = await dirBoot({ pgate: offlineOnce(held) });
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.addr-btn'); await flush(); await flush();
    const sheet = S.q('#layer .sheet'), loc = S.q('#layer [data-act="loc-use"]');
    assert.ok(S.q('#layer .sandline.act'), 'premise: the read failed — the unreadable line');
    loc.focus(); assert.equal(S.w.document.activeElement, loc, 'premise: focus on «Usar mi ubicación actual»');
    const retry = S.q('#layer [data-act="book-retry"]'); retry.focus(); retry.click(); await flush();
    assert.equal(S.q('#layer .sheet'), sheet, '🔴 BOOK-LOAD-1c: «Reintentar» keeps the sheet node');
    assert.equal(S.w.document.activeElement, loc, '🔴 BOOK-LOAD-1c: the focus leaves with «Reintentar» to «Usar mi ubicación actual» (never lost to the page)');
    assert.ok(S.q('#layer nav .aload'), 'loading again');
    held.resolve(); await flush(); await flush(); await flush();
    assert.equal(S.q('#layer .sheet'), sheet, '🔴 BOOK-LOAD-1c: the landing book keeps the sheet node (no replayed entrance)');
    assert.equal(S.w.document.activeElement, loc, '🔴 BOOK-LOAD-1c: the focused control keeps focus');
    assert.deepEqual(S.qa('#layer nav .navrow').map((b) => [b.dataset.act, b.dataset.id || null]), [['addr-use', AID.casa], ['addr-use', AID.trabajo], ['loc-use', null], ['addr-new', null]], 'the rows in place, in v6\'s order');
    assert.equal(S.q('#layer [data-act="addr-new"]').getAttribute('aria-disabled'), null, '«Agregar dirección» live again');
  } finally { S.w.close(); }
});

// ── the COUNTERFACTUAL guard (advisor 11-17): runs LAST (node:test runs this file's top-level cells in order). A read outside a declared cell
// already threw IN that cell (the SC proxy); here: every declared cell really read its scenario (no vacuous claim cell), each counterfactual
// has a reader, complete_writer_raw has exactly ONE declared reader (the RULE 10 raw cell), and the generator still declares both ──
test('COUNTERFACTUAL guard: promo_free_counterfactual / complete_writer_raw are read only by their declared claim cells; every declared cell read its scenario; complete_writer_raw has ONE reader (RULE 10)', () => {
  assert.ok(CF_CELLS.length >= 18, `premise: the claim cells are declared (${CF_CELLS.length})`);
  const readBy = (name) => new Set(CF_READS.filter(([n]) => n === name).map(([, k]) => k));
  for (const c of CF_CELLS) assert.ok(c.keys.some((k) => readBy(c.name).has(k)), `🔴 COUNTERFACTUAL: «${c.name.slice(0, 80)}» is declared a claim cell but read no counterfactual (vacuous)`);
  for (const k of Object.keys(CF)) assert.ok(CF_READS.some(([, x]) => x === k), `🔴 COUNTERFACTUAL: nobody reads ${k} (${CF[k]})`);
  const raw = CF_CELLS.filter((c) => c.keys.includes('complete_writer_raw'));
  assert.deepEqual(raw.map((c) => c.name.slice(0, 8)), ['RULE 10:'], '🔴 COUNTERFACTUAL: complete_writer_raw is the RULE 10 raw cell\'s alone');
  const RAW = rawFixture().scenarios;   // the guard's own raw read
  for (const k of Object.keys(CF)) assert.ok(RAW[k] && RAW[k].status === 200, `premise: the generator wrote ${k}`);
  const me = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.equal((me.match(/rawFixture\(\)/g) || []).length, 3, '🔴 COUNTERFACTUAL: the raw fixture is read only by the FX closure, the contract cell and this guard');
  const gen = readFileSync(join(HERE, 'fixtures/s7a2/gen-directory.mjs'), 'utf8');
  assert.ok(gen.includes('⚠ COUNTERFACTUAL') && gen.includes('pricing-admin-core.js:4-5'), '🔴 COUNTERFACTUAL: the generator labels both scenarios and cites addendum A');
  assert.equal(Object.keys(RAW).filter((k) => /counterfactual/.test(k)).join(), 'promo_free_counterfactual', 'ONE counterfactual scenario by name (+ its declared RULE 10 twin)');
});

test('C2-RE: the suite\'s MEMBER_RE is the shell\'s own MEMBER_REC (one definition of «an unkeyed member record»)', () => {
  const src = readFileSync(join(HERE, 'capp-shell-ui.js'), 'utf8').match(/const MEMBER_REC = (\/.+\/);/);
  assert.ok(src, 'premise: the shell declares MEMBER_REC');
  assert.equal(MEMBER_RE.toString(), src[1], '🔴 C2-RE: the suite\'s member-record pattern drifted from the shell\'s');
});
// ── C2 (PLAN-capp-multitab-gate-r7 §2 C2; #240 P1-2's local residual): every unkeyed member record carries its WRITER ───────────────
// a raw store whose next write of `key` lets ANOTHER tab's admission land first — between the façade's stale check and its write (the
// interleave localStorage cannot exclude across tabs). `land` = the records that admission writes (her stamp AND her completion mark)
function racyStore(base, key, land) {
  let armed = true;
  return { getItem: (k) => base.getItem(k), removeItem: (k) => base.removeItem(k), key: (i) => base.key(i), get length() { return base.length; }, _m: base._m,
    setItem: (k, v) => { if (armed && k === key) { armed = false; for (const [lk, lv] of Object.entries(land)) base.setItem(lk, lv); } base.setItem(k, v); } };
}
// the store's own cart writer: a line, the checkout, a mode tap (it persists the frozen cart — R3-RESTART's real writer)
const cartWrite = async (B, rid = 'x_pizza') => { B.click(`.rlist .rcard[data-rid="${rid}"]`); await flush(); const ui = B.ui.store().ui; ui.cart.inc(plainDish(ui)); ui.render();
  B.click('#cart-bar'); B.click('[data-act="checkout"]'); await flush(); await flush(); B.click('[data-act="type"][data-val="delivery"]'); await flush(); };
const plainDish = (ui) => ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat))).key;
test('C2-INTERLEAVE: a guest tab\'s cart that lands AFTER Ana\'s stamp (between its check and its write) is never read by Ana, and her boot drops it', async () => {
  const base = g7Store(G7_PROFILE({ promos: true })); base.setItem('capp:member_owner', 'guest');
  const A = bootShell({ storage: racyStore(base, 'capp:x_pizza:cart', { 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }), 'capp:member_owner': 'u:u_ana' }) }); await flush();
  try { await cartWrite(A); } finally { A.w.close(); }
  assert.equal(base.getItem('capp:member_owner'), 'u:u_ana', 'premise: Ana\'s stamp landed first');
  assert.ok(base.getItem('capp:x_pizza:cart'), 'premise: the guest tab\'s cart write landed after it');
  const { S } = await pedidosBoot({}, { storage: base });
  try {
    assert.equal(base.getItem('capp:member_owner'), 'u:u_ana', 'premise: the boot is ANA\'s (her mark names her) — not a guest boot whose mismatch wipe would drop the cart for another reason');
    assert.equal(base.getItem('capp:x_pizza:cart'), null, '🔴 C2-DROP: Ana\'s boot kept a record another identity wrote');
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    assert.equal(S.ui.store().ui.cart.lines().length, 0, '🔴 C2-INTERLEAVE: Ana sees a cart the guest tab wrote after her stamp');
  } finally { S.w.close(); }
});
// Codex #427 #7: another tab's stamp can land BETWEEN two reads of it inside one write (no cross-tab lock) — the façade reads the device's
// stamp ONCE (its stale check) and tags with the stamp it just confirmed; a second read would tag the interleaved write as the newcomer's
test('C2-TAG-ONCE: Bob\'s stamp lands between the stale check and the tag of a guest tab\'s write — the record is tagged by its writer (guest), never as Bob\'s', async () => {
  const base = owned({}, 'guest');
  // the flip: the SECOND read of the stamp since the last write — i.e. a second read INSIDE one write — sees Bob's stamp land first
  let armed = false, reads = 0, flipped = false;
  const flip = { getItem: (k) => { if (armed && !flipped && k === 'capp:member_owner' && ++reads === 2) { flipped = true; base.setItem('capp:member_owner', 'u:u_bob'); } return base.getItem(k); },
    setItem: (k, v) => { reads = 0; return base.setItem(k, v); }, removeItem: (k) => { reads = 0; return base.removeItem(k); }, key: (i) => base.key(i), get length() { return base.length; }, _m: base._m };
  const G = bootShell({ storage: flip }); await flush();
  try {
    armed = true; reads = 0; await cartWrite(G); armed = false;   // the store's own cart writer (a line, the checkout, a mode tap) under the flip
    const rec = base.getItem('capp:x_pizza:cart'); assert.ok(rec, 'premise: the cart write landed');
    assert.equal(JSON.parse(rec).o, 'guest', '🔴 C2-TAG-ONCE: the interleaved write was tagged as the newcomer\'s');
  } finally { G.w.close(); }
});
test('C2-ADOPT: a guest who signs in keeps HER cart (re-tagged to her in the signing tab); a guest record a stale tab writes after that is not adopted', async () => {
  const fb = fakeFirebase(); const srv = signupServer(ANA);
  // a stale guest tab's La Musa cart, exactly as the RUNNING code's guest writer stores it (its own tab, its own device stamp 'guest')
  const gst = owned({}, 'guest'); { const G = bootShell({ storage: gst }); await flush(); try { await cartWrite(G, 'la_musa'); } finally { G.w.close(); } }
  const staleGuest = gst.getItem('capp:la_musa:cart'); assert.ok(staleGuest, 'premise: the guest tab\'s writer stored its cart');
  const storage = owned({ 'capp:member_complete': JSON.stringify({ v: 1, uid: 'u_ana' }) }, 'guest');
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } }); await flush(); await flush();
  try {
    await cartWrite(S);
    assert.ok(storage.getItem('capp:x_pizza:cart'), 'premise: the guest\'s cart persisted');
    for (let i = 0; i < 6 && !S.q('.tabbar [data-tab="account"]'); i++) { S.w.history.back(); await flush(); await flush(); }   // out of the store (device Back)
    storage.setItem('capp:la_musa:placed', tagRec('u:u_bob', JSON.stringify({ order_id: 'LM-B1', cart_gen: 'g_b', outcome: 'placed', at: T0 })));   // another identity's record, present at the adoption
    await signInViaSheet(S); S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); await flush();
    assert.equal(storage.getItem('capp:member_owner'), 'u:u_ana', 'premise: admitted, the device stamped hers');
    assert.equal(JSON.parse(storage.getItem('capp:la_musa:placed')).o, 'u:u_bob', '🔴 C2-ADOPT-FOREIGN: the adoption re-tagged another identity\'s record as hers');   // read at the adoption (opening La Musa below reconciles its records)
    storage.setItem('capp:la_musa:cart', staleGuest);   // the stale guest tab's write lands AFTER the adoption (the interleave)
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="la_musa"]'); await flush(); await flush();
    assert.equal(S.ui.store().ui.cart.lines().length, 0, '🔴 C2-ADOPT-STALE: Ana reads a guest cart that landed after her adoption');
    for (let i = 0; i < 6 && !S.q('.tabbar [data-tab="home"]'); i++) { S.w.history.back(); await flush(); await flush(); }   // out of the store (device Back)
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    assert.equal(S.ui.store().ui.cart.lines().length, 1, '🔴 C2-ADOPT: her adopted cart is not hers to read');
    assert.equal(JSON.parse(storage.getItem('capp:x_pizza:cart')).o, 'u:u_ana', '🔴 C2-ADOPT: the guest\'s own cart was not adopted at her sign-in');
  } finally { S.w.close(); }
  assert.equal(JSON.parse(storage.getItem('capp:la_musa:cart')).o, 'guest', '🔴 C2-ADOPT: a later guest record was re-tagged as hers');
});
// ── C3 (PLAN-capp-multitab-gate-r7 §2 C3; #347-1): the website's back/forward cache — a restored document never resumes ───────────
const pageEv = (w, type, persisted) => { const e = new w.Event(type); Object.defineProperty(e, 'persisted', { value: persisted }); return e; };
test('C3-BFCACHE: on the website a page RESTORED from the back/forward cache reloads (once per restore); a normal pageshow does not; the installed app registers nothing', async () => {
  let reloads = 0;
  const S = bootShell({ mountExtra: { reload: () => { reloads++; } } }); await flush();
  try {
    S.w.dispatchEvent(pageEv(S.w, 'pageshow', false)); await flush();
    assert.equal(reloads, 0, '🔴 C3-PERSISTED: a normal pageshow reloaded');
    S.w.dispatchEvent(pageEv(S.w, 'pageshow', true)); await flush();
    assert.equal(reloads, 1, '🔴 C3-RELOAD: a page restored from the bfcache resumed instead of reloading');
  } finally { S.w.close(); }
  let n = 0;
  const N = bootShell({ runtime: { ...RUNTIME, native: true }, mountExtra: { reload: () => { n++; } } }); await flush();
  try { N.w.dispatchEvent(pageEv(N.w, 'pageshow', true)); await flush(); assert.equal(n, 0, 'native: one webview, no bfcache listener'); } finally { N.w.close(); }
});
test('C3-SEAL: entering the bfcache (pagehide, persisted) seals the device store, drops the member and stops the shell\'s timers at once — nothing is written while frozen; a non-persisted pagehide changes nothing', async () => {
  const { S, st } = await dirBoot();
  try {
    const dump = () => JSON.stringify([...st._m.entries()].sort());
    await toAccount(S);
    assert.ok(S.q('.acct-hero b'), 'premise: Ana\'s Cuenta');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', false)); await flush();
    assert.ok(S.q('.acct-hero b'), 'a plain pagehide (a real unload) changes nothing here');
    const before = dump();
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush(); await flush(60_000);
    assert.equal(dump(), before, '🔴 C3-SEAL: the device store changed after the page entered the bfcache');
    // (a frozen document paints nothing, and a restored one reloads — C3-BFCACHE; what matters here is that nothing of hers is WRITTEN)
  } finally { S.w.close(); }
});
// Codex #427 #4: the seal voids an admission still WAITING on its token (no member yet) and stops the mounted store's polling too
test('C3-SEAL-ADMIT: an admission waiting on its token when the page enters the bfcache never lands — even with no member yet', async () => {
  const hold = { on: true, q: [] };
  const { S } = await pedidosBoot({}, { fbOpts: { hold }, noFlush: true });
  try {
    await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.member, 'premise: the admission is pending (its token held)');
    assert.ok(hold.q.length >= 1, 'premise: a held token read');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush();
    hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.member, '🔴 C3-SEAL-ADMIT: a pending admission landed in a sealed document');
  } finally { S.w.close(); }
});
// Codex #428 #2: a DELAYED first auth callback delivered after the seal starts a NEW admission (a fresh generation) — refused once sealed
test('C3-SEAL-LATE: the SDK\'s first auth callback arrives after the page entered the bfcache — no admission into the sealed document', async () => {
  const gate = { q: [] };
  const { S, fb } = await pedidosBoot({}, { fbOpts: { authGate: gate }, noFlush: true });
  try {
    await flush(); await flush();
    assert.ok(!S.ui.state.member, 'premise: no member yet (the first auth state is held)');
    assert.ok(gate.q.length >= 1, 'premise: the first auth callback is held');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush(); const reads0 = fb.calls.reads;
    for (const f of gate.q.splice(0)) f(); await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.member, '🔴 C3-SEAL-LATE: a callback delivered after the seal admitted a member into the sealed document');
    assert.equal(fb.calls.reads, reads0, '🔴 C3-SEAL-LATE-START: a sealed document started an admission (a token read)');
  } finally { S.w.close(); }
});
// Codex #429: EVERY seal bumps the generation (ruling (a)'s premise) — staleLeave() included: an admission still waiting on its token
// when another tab takes the device never lands in the tab that left
test('C3-SEAL-STALE: the initial admission waits on its token; another tab takes the device (storage event) — this tab leaves, and the late token admits no one', async () => {
  const hold = { on: true, q: [] }, st = g7Store(G7_PROFILE({ promos: true }));
  const { S } = await pedidosBoot({}, { storage: st, fbOpts: { hold }, noFlush: true });
  try {
    await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.member, 'premise: the admission is pending (its token held)');
    st.setItem('capp:member_owner', 'u:u_bob'); storageEv(S, 'capp:member_owner'); await flush();
    assert.equal(S.replaced.length, 1, 'premise: this tab left (another identity holds the device)');
    hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.member, '🔴 C3-SEAL-STALE: a pending admission landed in the tab that left (staleLeave sealed without voiding it)');
  } finally { S.w.close(); }
});
test('C3-SEAL-STORE: a mounted store stops polling availability when the page enters the bfcache', async () => {
  let reads = 0;
  const S = bootShell({ mountExtra: { readAvailability: async () => { reads++; return []; } } }); await flush();
  try {
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    assert.ok(S.ui.store(), 'premise: a mounted store');
    const r0 = reads; await flush(31_000); assert.ok(reads > r0, 'premise: the store polls availability');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush(); const r1 = reads; await flush(120_000);
    assert.equal(reads, r1, '🔴 C3-SEAL-STORE: the mounted store kept polling availability after the seal');
  } finally { S.w.close(); }
});
// ── C4 (PLAN-capp-multitab-gate-r7 §2 C4; #240-1): a follower tab never signs out another tab's UNFINISHED sign-in ───────────────────
// two tabs of ONE browser: one device store, one Firebase persistence (the same SDK double — its user is the browser's)
const PENDING = 'capp:signin_pending';
const pendingKeys = (st) => keysOf(st).filter((k) => k === PENDING || k.startsWith(PENDING + ':'));   // one key per attempt (Codex #428 #1)
async function twoTabs({ verify = { ...ANA, token: CT('u_ana') } } = {}) {
  const fb = fakeFirebase(), storage = owned({}, 'guest');
  const A = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(verify).fetch } });
  const B = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, now: A.clock, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(verify).fetch } });   // one device clock
  await flush(); await flush();
  const who = async () => { const { authMod } = await fb.loadSdk(); return authMod.getAuth().currentUser ? authMod.getAuth().currentUser.uid : null; };
  return { A, B, fb, storage, who, close: () => { A.w.close(); B.w.close(); } };
}
const storageEv = (S, key) => { const e = new S.w.Event('storage'); Object.defineProperty(e, 'key', { value: key }); S.w.dispatchEvent(e); };
test('C4-FOLLOWER: Bob signs in mid-sheet in tab B ⇒ tab A neither admits him nor signs him out; B «Listo» ⇒ A reloads into him', async () => {
  const T2 = await twoTabs();
  try {
    await signInViaSheet(T2.B); await flush(); await flush();
    assert.equal(await T2.who(), 'u_ana', '🔴 C4-FOLLOWER: tab A signed out the sign-in still in progress in tab B');
    assert.equal(pendingKeys(T2.storage).length, 1, 'the pending marker is on the device while the sheet is open');
    assert.equal(T2.A.q('.acct-hero'), null, 'tab A did not admit the unfinished sign-in');
    T2.B.click(suHost(T2.B).querySelector('[data-su="finish"]')); await flush(); await flush();
    assert.deepEqual(pendingKeys(T2.storage), [], '🔴 C4-CLEAR: «Listo» left the pending marker');
    storageEv(T2.A, 'capp:member_owner'); await flush();
    assert.deepEqual(T2.A.replaced, ['https://app.test/'], 'tab A reloads into the browser\'s new identity');
  } finally { T2.close(); }
});
// Codex #427 #3: OVERLAPPING sign-ins (Ana in tab A, Bob in tab B) while tab F follows — each attempt keeps its own marker and «Listo»
// clears only its own: Bob finishing first never erases Ana's, so F never signs out her still-unfinished sign-in
test('C4-MULTI: Ana and Bob sign in at once (A, B) while F follows; Bob finishes first; the SDK lands on Ana ⇒ F leaves her sign-in alone', async () => {
  const fb = fakeFirebase(), storage = owned({}, 'guest');
  const mkT = (verify, now) => bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, ...(now ? { now } : {}), mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(verify).fetch } });
  const A = mkT({ ...ANA, token: CT('u_ana') }), B = mkT({ ...ANA, name: 'Bob', token: CT('u_bob') }, A.clock), F = mkT(ANA, A.clock);
  try {
    await flush(); await flush();
    // both sheets open (the phone sent) BEFORE either verifies — the overlap
    const toCode = async (S) => { S.click('.tabbar [data-tab="account"]'); await flush(); S.click('.guestcard .primary'); await flush();
      const ph = suHost(S).querySelector('#su-phone'); ph.value = '99990000'; ph.dispatchEvent(new S.w.Event('input', { bubbles: true })); S.click(suHost(S).querySelector('[data-su="phone-go"]')); await flush(); };
    const verify = async (S) => { const b0 = suHost(S).querySelector('[data-su-otp="0"]'); b0.value = '482913'; b0.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
      S.click(suHost(S).querySelector('[data-su="verify"]')); await flush(); await flush(); };
    await toCode(A); await toCode(B);
    await verify(A); await flush();   // Ana: verified, her sheet at «Listo» (her marker)
    await verify(B); await flush();   // Bob: verified (his marker), the SDK is his now
    assert.ok(suHost(B).querySelector('[data-su="finish"]'), 'premise: Bob at «Listo»');
    B.click(suHost(B).querySelector('[data-su="finish"]')); await flush(); await flush();   // Bob finishes FIRST
    const outs = fb.calls.out;
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, CT('u_ana')); await flush(); await flush(); await flush();   // Ana's lands last
    assert.equal(fb.user, 'u_ana', '🔴 C4-MULTI: a follower signed out Ana\'s unfinished sign-in (her marker was lost to Bob\'s)');
    assert.equal(fb.calls.out, outs, '🔴 C4-MULTI: a sign-out ran against Ana\'s unfinished sign-in');
  } finally { A.w.close(); B.w.close(); F.w.close(); }
});
// Codex #428 #1: the markers are written by tabs that cannot lock each other — B reads the device's markers, A's marker lands, B writes.
// A's write is its REAL writer's output (captured from Ana's own sheet on a scratch device, format-agnostic), replayed at B's first
// marker WRITE (after B's read); whatever B writes must never erase it (no shared read-modify-write)
test('C4-INTERLEAVE: A\'s marker lands between B\'s read and B\'s write — Ana\'s marker survives, so a follower leaves her unfinished sign-in alone', async () => {
  const PRE = 'capp:signin_pending';
  const scratch = owned({}, 'guest'), rec = [], sset = scratch.setItem.bind(scratch);
  scratch.setItem = (k, v) => { if (k.startsWith(PRE)) rec.push([k, v]); return sset(k, v); };
  const fbS = fakeFirebase(); const SA = bootShell({ auth: 'unresolved', storage: scratch, runtime: SU_RUNTIME, mountExtra: { loadSdk: fbS.loadSdk, signupFetch: signupServer({ ...ANA, token: CT('u_ana') }).fetch } });
  try { await flush(); await flush(); await signInViaSheet(SA); await flush(); } finally { SA.w.close(); }
  assert.ok(rec.length >= 1, 'premise: Ana\'s sheet wrote her marker (captured)');
  const base = owned({}, 'guest'); let replayed = false;
  const replay = () => { if (!replayed) { replayed = true; for (const [k, v] of rec) base.setItem(k, v); } };
  const viewB = { getItem: (k) => base.getItem(k), setItem: (k, v) => { if (String(k).startsWith(PRE)) replay(); return base.setItem(k, v); },
    removeItem: (k) => base.removeItem(k), key: (i) => base.key(i), get length() { return base.length; }, _m: base._m };
  const fb = fakeFirebase();
  const F = bootShell({ auth: 'unresolved', storage: base, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  const B = bootShell({ auth: 'unresolved', storage: viewB, runtime: SU_RUNTIME, now: F.clock, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer({ ...ANA, name: 'Bob', token: CT('u_bob') }).fetch } });
  try {
    await flush(); await flush();
    await signInViaSheet(B); await flush();   // Bob's marker write — Ana's lands between its read and its write
    assert.equal(replayed, true, 'premise: Ana\'s marker landed inside Bob\'s marker write');
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, CT('u_ana')); await flush(); await flush(); await flush();
    assert.equal(fb.user, 'u_ana', '🔴 C4-INTERLEAVE: a follower signed out Ana\'s unfinished sign-in (Bob\'s marker write erased hers)');
  } finally { F.w.close(); B.w.close(); }
});
test('C4-CANCEL / C4-STALE: B cancels ⇒ only B undoes its own sign-in and the marker goes; a marker older than 10 min ⇒ the next tab signs that incomplete user out once', async () => {
  const T2 = await twoTabs({ verify: { ok: true, token: CT('u_new'), is_new: true, completion: 'needed' } });
  try {
    await signInViaSheet(T2.B); await flush();
    assert.equal(await T2.who(), 'u_new', 'premise: the new account is signed in, its completion owed');
    T2.B.click(suHost(T2.B).querySelector('[data-su="close"]')); await flush(); await flush();
    assert.equal(await T2.who(), null, 'B undid its own sign-in');
    assert.deepEqual(pendingKeys(T2.storage), [], '🔴 C4-CLEAR: a cancelled sign-in left the pending marker');
  } finally { T2.close(); }
  const fb = fakeFirebase({ persisted: 'u_ana' });
  const storage = owned({ [PENDING]: JSON.stringify({ uid: 'u_ana', attempt: 'a1', at: T0 - 11 * 60e3 }) }, 'guest');
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  try {
    await flush(); await flush();
    const { authMod } = await fb.loadSdk();
    assert.equal(authMod.getAuth().currentUser, null, '🔴 C4-TTL: an abandoned (> 10 min) incomplete sign-in was kept');
    assert.equal(storage.getItem(PENDING), null, 'its marker is cleaned');
  } finally { S.w.close(); }
});
// Codex #427 #6 → #523 (owner 11-29 «Reload right away»): after a REFUSED exit the debt is owed — a uid switch (the SDK became Bob)
// still RETRIES the owed invalidation first, and then reloads whatever its answer: the debt stays owed for the next boot
test('G5-SWITCH: a refused exit leaves the invalidation owed (no live token) — a uid switch retries it, then reloads; a failed retry stays owed', async () => {
  const storage = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1);
    S.click('[data-act="notifs-back"]'); await flush();
    const un = f.plugin.unregister; let calls = 0; f.plugin.unregister = async () => { calls++; throw new Error('fcm down'); };
    S.click('[data-act="signout"]'); await flush(); await flush(); await flush(4000); await flush();
    assert.equal(S.replaced.length, 0, 'premise: the exit was refused');
    assert.ok(JSON.parse(storage.getItem('capp:push:v1')).owed, 'premise: the invalidation is owed');
    const c0 = calls; const { authMod } = await fb.loadSdk();
    await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush(); await flush(4000); await flush();   // the SDK's user switched (another tab)
    assert.ok(calls > c0, '🔴 G5-SWITCH: the switch did not retry the owed invalidation');
    assert.equal(S.replaced.length, 1, '🔴 G5-SWITCH: the switch reloads (never a mixed identity)');
    assert.ok(JSON.parse(storage.getItem('capp:push:v1')).owed, '🔴 G5-SWITCH: the failed retry stays owed for the next boot');
    f.plugin.unregister = un;
  } finally { S.w.close(); }
});
// Codex #481 #1 → #523 (owner 11-29 «Reload right away»): another tab's «Listo» as Bob while Ana's restart would be refused (her
// invalidation owed) ⇒ the restart is NOT refused any more: the page reloads at once, the debt stays owed for the next boot
test('ID-MIX (Codex #481 #1 → #523): the SDK\'s user becomes Bob while Ana\'s invalidation is owed ⇒ the app reloads at once (never a screen with neither person), the invalidation still owed for the next boot', async () => {
  const storage = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1);
    S.click('[data-act="notifs-back"]'); await flush();
    f.plugin.unregister = async () => { throw new Error('fcm down'); };
    S.click('[data-act="signout"]'); await flush(); await flush(); await flush(4000); await flush();
    assert.ok(JSON.parse(storage.getItem('capp:push:v1')).owed, 'premise: the invalidation is owed');
    assert.equal(S.replaced.length, 0, 'premise: the sign-out was refused (the SDK is still hers)');
    storage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));
    DA.rememberProfile(storage, { uid: 'u_bob', name: 'Bob Ruiz', phone: '+50495551234', email: 'bob.ruiz@gmail.com', promos: false });
    const { authMod } = await fb.loadSdk();
    await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush(); await flush(4000); await flush();
    assert.equal(S.replaced.length, 1, '🔴 ID-MIX: the restart goes on — the page reloads');
    assert.ok(JSON.parse(storage.getItem('capp:push:v1')).owed, '🔴 ID-MIX: the invalidation stays owed for the next boot');
  } finally { S.w.close(); }
});
// G5 (PLAN-capp-multitab-gate-r7 §4 G5): the phone's invalidation GATES the exit — it fails ⇒ «Cerrar sesión» is refused (the SDK never
// signs out, the owed record stays); the next attempt — after a restart too — waits for the phone's success before the SDK signs out
test('G5-EXIT: the phone\'s invalidation fails ⇒ the sign-out is refused and the record stays; across a restart the retry waits for the phone\'s success, THEN the SDK signs out', async () => {
  const storage = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage });
  let fail = true;
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1);
    S.click('[data-act="notifs-back"]'); await flush();
    const un = f.plugin.unregister; f.plugin.unregister = async () => { if (fail) throw new Error('fcm down'); return un(); };
    const outs = fb.calls.out;
    S.click('[data-act="signout"]'); await flush(); await flush(); await flush(4000); await flush();
    assert.equal(fb.calls.out, outs, '🔴 G5-REFUSE: the SDK signed out while the phone still holds her token');
    assert.equal(S.replaced.length, 0, '🔴 G5-REFUSE: the app restarted after a refused exit');
    assert.ok(JSON.parse(storage.getItem('capp:push:v1')).owed, '🔴 G5-REFUSE: the owed record left without a phone invalidation');
  } finally { S.w.close(); }
  let failR = true;
  const R = await pushBoot({ fake: { permission: 'granted', unregisterFails: () => failR }, storage });   // a restart: the same device, the same owed record
  try {
    await flush(); await flush();
    assert.ok(JSON.parse(storage.getItem('capp:push:v1')).owed, 'premise: the boot\'s own retry failed too — the record is still owed after the restart');
    failR = false;
    const order = []; const un = R.f.plugin.unregister; R.f.plugin.unregister = async () => { order.push('plugin'); return un(); };
    const sdk = await R.fb.loadSdk(); const realOut = sdk.authMod.signOut; sdk.authMod.signOut = async (...a) => { order.push('sdk'); return realOut(...a); };
    R.S.click('.tabbar [data-tab="account"]'); await flush();
    R.S.click('[data-act="signout"]'); await until(() => order.includes('sdk'));
    assert.deepEqual(order, ['plugin', 'sdk'], '🔴 G5-RESTART: the exit did not wait for the phone\'s invalidation of the owed token before the SDK signed out');
    assert.equal(JSON.parse(storage.getItem('capp:push:v1') || '{}').owed || null, null, 'the owed record cleared by the success');
  } finally { R.S.w.close(); }
});

// ── C-3 «Tarjetas guardadas» (PLAN-capp-C3-card-removal-r2 §5; MOCKUP-capp-card-removal v2, owner-approved 11-24) ───────────────────
// The server is the REAL one (test/real-sdk-server.mjs: the HTTP wrappers + cores, cards written by the real completeVault); the runtime's
// card endpoints come from the boot's OWN runtimeFor with the cards + signup flags and NO sdkPay (C3-20: the website, SDK checkout off)
const CARDS_FN = createRequire(import.meta.url)('../xpizza-functions/payments/sdk/cards.js');
const C3_RT = require('./capp-boot.js').runtimeFor({ functions_base: 'https://fn.test', flags: { cards: true, signup: true } }, require('./capp-signup-api.js'));
const C3_RUNTIME = { ...G7_RUNTIME, cards: C3_RT.cards };
const VISA_D = { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030 }, MC_D = { brand: 'mastercard', last4: '8810', exp_month: 3, exp_year: 2031 }, AMEX_D = { brand: 'amex', last4: '1005', exp_month: 7, exp_year: 2032 };
// seed: the cards in the order the server LISTS them (newest last_used_at first) — saved oldest first on the server's clock
async function cardsBoot({ seed = [['u_ana', VISA_D, 'tok_v']], runtime = C3_RUNTIME, fbOpts = {}, storage } = {}) {
  const sclock = { t: T0 - 60e3 };
  const real = realSdkServer({ clock: sclock, members: { [TOK('u_ana')]: 'u_ana', [TOK('u_bea')]: 'u_bea' } });
  const ids = [];
  for (const [uid, d, tok] of [...seed].reverse()) { sclock.t += 1000; ids.unshift(await real.saveCard(uid, d, tok)); }
  const C = { real, ids, reqs: [], fault: null };
  const rf = real.fetchFor(C3_RT.cards.endpoints, async (u) => { throw new Error(`unscripted ${u}`); });
  const payFetch = async (u, i) => {
    C.reqs.push({ ep: String(u).split('/').pop(), method: (i && i.method) || 'GET', body: i && i.body ? JSON.parse(i.body) : null, auth: i && i.headers ? i.headers.Authorization || null : null });
    return C.fault ? C.fault(u, i, rf) : rf(u, i);
  };
  const b = await pedidosBoot({}, { runtime, fbOpts, ...(storage ? { storage } : {}), mountExtra: { payFetch } });
  return Object.assign(C, b, { of: (ep) => C.reqs.filter((r) => r.ep === ep) });
}
const toCuenta = async (S) => { S.click('.tabbar [data-tab="account"]'); await flush(); await flush(); };
const openCards = async (C) => { await toCuenta(C.S); C.S.click('.rowbtn[data-act="cards"]'); await flush(); await flush(); };
const cardLabels = (S) => S.qa('.saved-cards .urow .t b').map(txt);
const rmOf = (S, id) => S.q(`.saved-cards [data-act="card-rm"][data-card="${id}"]`);
const sheetOpen = (S) => !!S.q('#layer [aria-label="Quitar tarjeta"]');
const errLine = (S) => txt(S.q('#layer .errsheet .err'));
const toastTxt = (S) => { const t = S.q('#toast'); return t && t.classList.contains('on') ? t.textContent : null; };
const backKey = async (S) => { S.w.history.back(); await flush(); await flush(); };

test('C3-01 / C3-02: the member Cuenta row «Tarjetas guardadas» right after «Direcciones», no sub-line, ZERO card requests on the Cuenta paint; a guest, a runtime without cards, and sdkPay without cards show no row', async () => {
  const C = await cardsBoot();
  try {
    await toCuenta(C.S);
    const rows = C.S.qa('.rows .rowbtn').map((b) => b.querySelector('.t').firstChild.textContent);
    const i = rows.indexOf('Direcciones');
    assert.deepEqual(rows.slice(0, 4), ['Pedidos', 'Direcciones', 'Tarjetas guardadas', 'Notificaciones'], `🔴 C3-01: the row order (${rows.join(' · ')})`);
    assert.ok(i >= 0 && rows[i + 1] === 'Tarjetas guardadas', 'right after Direcciones');
    const row = C.S.q('.rowbtn[data-act="cards"]');
    assert.equal(row.querySelector('.t span'), null, '🔴 C3-01: the row carries no sub-line (owner Q2)');
    assert.equal(row.lastElementChild.outerHTML, C.S.q('.rowbtn[data-act="addresses"]').lastElementChild.outerHTML, 'the chevron, as its neighbours\' (frame 1)');
    assert.equal(C.reqs.length, 0, '🔴 C3-01: the Cuenta paint read the cards (no read until the step opens)');
  } finally { C.S.w.close(); }
  for (const [label, runtime] of [['no cards', G7_RUNTIME], ['sdkPay without cards', { ...G7_RUNTIME, sdkPay: { endpoints: { listCards: 'https://fn.test/listCards', removeCard: 'https://fn.test/removeCard' } } }]]) {
    const N = await cardsBoot({ runtime });
    try {
      await toCuenta(N.S); assert.equal(N.S.q('[data-act="cards"]'), null, `🔴 C3-02: ${label}: the row shows`); assert.equal(N.reqs.length, 0, `${label}: no card request`);
      // Codex #408 deviation #4: the dark route itself — a navigation to the step with the gate closed bounces to Cuenta, zero requests
      N.S.ui.nav.go({ name: 'cards' }); await flush(); await flush();
      assert.equal(N.S.q('.cards-step'), null, `🔴 C3-02: ${label}: the dark route opened the card step`);
      assert.ok(N.S.q('.rows .rowbtn[data-act="addresses"]'), `🔴 C3-02: ${label}: the dark route did not bounce to Cuenta`);
      assert.equal(N.reqs.length, 0, `🔴 C3-02: ${label}: the dark route sent a card request`);
    } finally { N.S.w.close(); }
  }
  const fb = fakeFirebase();
  const G = bootShell({ auth: 'guest', runtime: C3_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, payFetch: async () => { throw new Error('a guest read cards'); } } }); await flush();
  try { G.click('.tabbar [data-tab="account"]'); await flush(); assert.equal(G.q('[data-act="cards"]'), null, '🔴 C3-02: a guest sees the row'); } finally { G.w.close(); }
});

test('C3-03 / C3-04 / C3-05 / C3-20: the step reads ONCE (Bearer, the owned token), shows the loading line, then the rows in the server\'s order with their tiles; an expired card dims with «Quitar» live; a confirmed empty list is frame 5 — on the website runtime with the SDK checkout OFF', async () => {
  assert.equal('sdkPay' in C3_RUNTIME, false, 'premise (C3-20): the runtime carries no sdkPay');
  const C = await cardsBoot({ seed: [['u_ana', VISA_D, 'tok_v'], ['u_ana', MC_D, 'tok_m'], ['u_ana', AMEX_D, 'tok_a']] });
  try {
    await C.real.expire('u_ana', 'tok_m');
    const rel = C.real.holdNext('listCards');
    await openCards(C);
    assert.equal(txt(C.S.q('.topbar h1')), 'Tarjetas guardadas', 'the step');
    assert.equal(txt(C.S.q('.cards-step .note.aload')), 'Cargando tus tarjetas…', '🔴 C3-03: no loading line while the read is out');
    assert.equal(C.S.q('.cards-step .empty'), null, '🔴 C3-05: frame 5 while the read is pending');
    rel(); await flush(); await flush();
    assert.equal(C.of('listCards').length, 1, '🔴 C3-03: one GET per open');
    assert.deepEqual([C.of('listCards')[0].method, C.of('listCards')[0].auth], ['GET', `Bearer ${TOK('u_ana')}`], '🔴 C3-03: GET with the member\'s owned Bearer token');
    assert.deepEqual(cardLabels(C.S), ['Visa ···· 4242', 'Mastercard ···· 8810', 'Amex ···· 1005'], '🔴 C3-03: the rows, in the server\'s order');
    const rowsEl = C.S.qa('.saved-cards .urow');
    assert.ok(rowsEl[0].querySelector('svg.bb text') && rowsEl[1].querySelector('svg.bb circle'), 'the visa and mastercard tiles');
    assert.ok(rowsEl[2].querySelector('svg.i') && !rowsEl[2].querySelector('svg.bb'), 'amex ⇒ the plain glyph');
    assert.ok(rowsEl[1].classList.contains('dim'), '🔴 C3-04: the expired card is not dimmed');
    assert.equal(txt(rowsEl[1].querySelector('.t span')), 'Venció en 03/31', 'the expired wording');
    assert.equal(rmOf(C.S, C.ids[1]).disabled, false, '🔴 C3-04: «Quitar» on an expired card is disabled');
    assert.equal(C.S.q('.cards-step .empty'), null, 'rows ⇒ never frame 5');
  } finally { C.S.w.close(); }
  const E = await cardsBoot({ seed: [] });
  try {
    await openCards(E);
    assert.equal(txt(E.S.q('.cards-step .empty b')), 'Todavía no guardaste ninguna tarjeta', '🔴 C3-05: a confirmed empty list is not frame 5');
    assert.equal(E.S.q('.cards-step .retry'), null, 'frame 5 carries no button');
  } finally { E.S.w.close(); }
});

test('C3-06 / C3-16b: a read that fails (network, 500, a malformed {cards:{}}, the 12 s bound) is frame 6b — never frame 5 — and «Reintentar» reads again', async () => {
  for (const [label, fault] of [['network', async () => { throw new TypeError('Failed to fetch'); }], ['500', async () => ({ status: 500, ok: false, json: async () => ({ error: 'internal' }) })],
    ['{cards:{}} (C3-16b)', async () => ({ status: 200, ok: true, json: async () => ({ cards: {} }) })], ['12 s', () => new Promise(() => {})]]) {
    const C = await cardsBoot();
    try {
      C.fault = fault;
      await openCards(C);
      if (label === '12 s') {
        assert.ok(C.S.q('.cards-step .note.aload'), 'premise: still loading before the bound');
        await flush(12_000); await flush();
        assert.equal(C.S.q('.cards-step .note.aload'), null, '🔴 C3-06: 12 s: the read is not bounded (still loading after 12 s)');
      }
      assert.equal(C.S.q('.cards-step .empty'), null, `🔴 C3-06: ${label}: a failed read shows frame 5`);
      assert.equal(txt(C.S.q('.cards-step .sandline.act span')), 'No pudimos cargar tus tarjetas.', `🔴 C3-06: ${label}: not frame 6b`);
      C.fault = null; C.S.click('.cards-step [data-act="cards-retry"]'); await flush(); await flush();
      assert.deepEqual(cardLabels(C.S), ['Visa ···· 4242'], `🔴 C3-06: ${label}: «Reintentar» does not read again`);
      assert.equal(C.of('listCards').length, 2, 'two reads: the failed one and the retry');
    } finally { C.S.w.close(); }
  }
});

test('C3-07 / C3-08 / C3-09 / C3-20: «Quitar» opens the sheet; a double tap sends ONE POST (the busy markup meanwhile); the real 200 ⇒ the sheet closes, the row goes, one toast, a quiet re-read — the real node: gone, removed_ids, the token retained, tomb.gen +1', async () => {
  const C = await cardsBoot({ seed: [['u_ana', VISA_D, 'tok_v'], ['u_ana', MC_D, 'tok_m']] });
  try {
    await openCards(C);
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    assert.ok(sheetOpen(C.S), 'the sheet opens');
    assert.equal(txt(C.S.q('#layer #cardrm-h')), '¿Quitar la tarjeta ···· 4242?', '🔴 C3-07: the sheet title');
    assert.equal(C.S.w.getComputedStyle(C.S.q('#layer [data-act="card-rm-cancel"].btn2')).opacity, '1', 'an idle «Cancelar» is not dimmed');
    assert.equal(C.S.w.document.activeElement && C.S.w.document.activeElement.id, 'cardrm-h', '🔴 C3-07: opening the sheet left focus behind it (not on the sheet heading)');
    const rel = C.real.holdNext('removeCard');
    C.S.click('#layer [data-act="card-rm-confirm"]'); C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
    const pill = C.S.q('#layer [data-act="card-rm-confirm"]');
    assert.deepEqual([pill.disabled, pill.getAttribute('aria-busy'), txt(pill)], [true, 'true', 'Quitando…'], '🔴 C3-08: the busy pill (4a)');
    assert.equal(C.S.q('#layer [data-act="card-rm-cancel"].btn2').disabled, true, '4a: «Cancelar» disabled');
    assert.equal(C.S.w.getComputedStyle(C.S.q('#layer [data-act="card-rm-cancel"].btn2')).opacity, '0.45', '🔴 C3-08: «Cancelar» is not dimmed while busy (4a: the mockup\'s .btn2[disabled])');
    assert.ok(C.S.qa('.saved-cards [data-act="card-rm"]').every((b) => b.disabled), '4a: every row action disabled');
    C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
    rel(); await flush(); await flush();
    assert.equal(C.of('removeCard').length, 1, '🔴 C3-08: a tap burst sent more than one POST');
    assert.deepEqual([C.of('removeCard')[0].method, C.of('removeCard')[0].body, C.of('removeCard')[0].auth], ['POST', { card_id: C.ids[0] }, `Bearer ${TOK('u_ana')}`], 'one POST {card_id} with the owned Bearer');
    assert.equal(sheetOpen(C.S), false, '🔴 C3-09: the sheet stays open after the 200');
    assert.deepEqual(cardLabels(C.S), ['Mastercard ···· 8810'], '🔴 C3-09: the removed row is still listed');
    assert.equal(toastTxt(C.S), 'Tarjeta quitada.', '🔴 C3-09: no toast');
    assert.equal(C.of('listCards').length, 2, '🔴 C3-09: no quiet re-read after the removal');
    const n = await C.real.cardsNode('u_ana');
    assert.ok(!n.cards[C.ids[0]] && n.removed_ids[C.ids[0]] === true, 'the real node: gone, in removed_ids');
    assert.deepEqual(Object.values(n.removed_tokens), ['tok_v'], 'the token retained for S-2\'s provider delete');
    assert.deepEqual(Object.values(n.tomb).map((t) => t.gen), [1], 'tomb.gen bumped once');
  } finally { C.S.w.close(); }
});

test('C3-10 / C3-11: a 404 (the real fence: the card is already gone) is NOT an error — pruned, re-read; a 500 / network / 401 keeps the sheet with the inline error, the pill live, the card listed', async () => {
  const C = await cardsBoot();
  try {
    await openCards(C);
    await CARDS_FN.fenceCards(C.real.db, 'u_ana', T0);   // in-process: the account-deletion fence replaces the node (the real one)
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    C.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
    assert.equal(C.of('removeCard').length, 1, 'premise: one POST');
    assert.equal(sheetOpen(C.S), false, '🔴 C3-10: a 404 kept the sheet open');
    assert.equal(cardLabels(C.S).length, 0, '🔴 C3-10: a 404 did not prune the row');
    assert.equal(txt(C.S.q('.cards-step .empty b')), 'Todavía no guardaste ninguna tarjeta', 'the re-read: the fenced node lists nothing');
  } finally { C.S.w.close(); }
  for (const [label, fault] of [['500', async () => ({ status: 500, ok: false, json: async () => ({ error: 'internal' }) })], ['network', async () => { throw new TypeError('Failed to fetch'); }],
    ['401 (the real handler, a token it does not know)', (u, i, rf) => rf(u, { ...i, headers: { ...i.headers, Authorization: 'Bearer nope' } })]]) {
    const F = await cardsBoot();
    try {
      await openCards(F);
      F.S.click(rmOf(F.S, F.ids[0])); await flush();
      F.fault = (u, i, rf) => (String(u).endsWith('/removeCard') ? fault(u, i, rf) : rf(u, i));
      F.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
      assert.ok(sheetOpen(F.S), `🔴 C3-11: ${label}: the sheet closed`);
      assert.equal(errLine(F.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', `🔴 C3-11: ${label}: no inline error (frame 6)`);
      const pill = F.S.q('#layer [data-act="card-rm-confirm"]');
      assert.deepEqual([pill.disabled, txt(pill)], [false, 'Quitar tarjeta'], `🔴 C3-11: ${label}: the pill is not live again`);
      assert.deepEqual(cardLabels(F.S), ['Visa ···· 4242'], `${label}: the card still listed`);
      assert.equal(F.of('removeCard').length, 1, `${label}: no automatic retry`);
      assert.ok((await F.real.cardsNode('u_ana')).cards[F.ids[0]], `${label}: the real node still holds the card`);
    } finally { F.S.w.close(); }
  }
});

test('C3-14 / C3-15: an identity change AFTER dispatch drops the late answer (no toast, no prune, no paint), closes the sheet and leaves the step; no card data is ever written to storage', async () => {
  const storage = g7Store(G7_PROFILE({ promos: true }));
  const C = await cardsBoot({ seed: [['u_ana', VISA_D, 'tok_v'], ['u_ana', MC_D, 'tok_m']], storage });
  // the runner's own unhandledRejection listener would fail the test before the named assertion reads `thrown`: it is set aside for
  // this window and put back in finally
  const thrown = []; const onRej = (e) => thrown.push(String(e && e.stack || e));
  const runnerRej = process.listeners('unhandledRejection'); process.removeAllListeners('unhandledRejection'); process.on('unhandledRejection', onRej);
  try {
    await openCards(C);
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    const rel = C.real.holdNext('removeCard');
    C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
    assert.equal(C.of('removeCard').length, 1, 'premise: the POST is out');
    const sdk = await C.fb.loadSdk(); await sdk.authMod.signOut(); await flush(); await flush();
    rel(); await flush(); await flush();
    assert.equal(toastTxt(C.S), null, '🔴 C3-14: a late answer of a gone identity toasted');
    assert.equal(sheetOpen(C.S), false, '🔴 C3-14: the sheet stayed open after the identity change');
    assert.equal(C.S.q('.cards-step'), null, '🔴 C3-14: the step stayed after the identity change');
    assert.equal(C.of('listCards').length, 1, 'no re-read for a gone identity');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(thrown, [], '🔴 C3-14: the late answer was applied to the cleared list (it threw)');
    const dump = [...storage._m.entries()].map(([k, v]) => `${k}=${v}`).join('\n');
    for (const bad of [...C.ids, '4242', '8810', 'Visa ····', 'Mastercard ····']) assert.ok(!dump.includes(bad), `🔴 C3-15: storage holds card data («${bad}»)`);
  } finally { process.off('unhandledRejection', onRej); for (const f of runnerRej) process.on('unhandledRejection', f); C.S.w.close(); }
  const R = await cardsBoot();
  try {
    const rel = R.real.holdNext('listCards');
    await openCards(R);
    const sdk = await R.fb.loadSdk(); await sdk.authMod.signOut(); await flush(); await flush();
    rel(); await flush(); await flush();
    assert.equal(R.S.q('.saved-cards'), null, '🔴 C3-14: the read\'s late answer painted a gone identity\'s cards');
    assert.equal(R.S.q('.cards-step .sandline.act'), null, 'nor frame 6b');
  } finally { R.S.w.close(); }
});

test('C3-21 / C3-22: a token wait that outlives its identity sends NOTHING — read and remove (sign-out, destroy); a null token for the current member ⇒ frame 6, zero POSTs', async () => {
  for (const exit of ['signout', 'destroy']) {
    const hold = { on: false, q: [] };
    const C = await cardsBoot({ fbOpts: { hold } });
    try {
      hold.on = true;
      await openCards(C);
      assert.equal(C.of('listCards').length, 0, 'premise: the read waits on the token');
      if (exit === 'signout') { const sdk = await C.fb.loadSdk(); const p = sdk.authMod.signOut(); await flush(); await p; } else C.S.ui.destroy();
      hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush();
      assert.equal(C.of('listCards').length, 0, `🔴 C3-21: ${exit}: a GET went out after the identity ended`);
      assert.equal(C.S.q('.cards-step .sandline.act'), null, `${exit}: no 6b painted for the dead identity`);
    } finally { C.S.w.close(); }
  }
  for (const exit of ['signout', 'destroy']) {
    const hold = { on: false, q: [] };
    const C = await cardsBoot({ fbOpts: { hold } });
    try {
      await openCards(C);
      C.S.click(rmOf(C.S, C.ids[0])); await flush();
      hold.on = true;
      C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
      if (exit === 'signout') { const sdk = await C.fb.loadSdk(); const p = sdk.authMod.signOut(); await flush(); await p; } else C.S.ui.destroy();
      hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush();
      assert.equal(C.of('removeCard').length, 0, `🔴 C3-22: ${exit}: a POST went out after the identity ended`);
      assert.ok((await C.real.cardsNode('u_ana')).cards[C.ids[0]], `${exit}: the real node unchanged`);
    } finally { C.S.w.close(); }
  }
  let fail = false;
  const N = await cardsBoot({ fbOpts: { failIf: () => fail } });
  try {
    await openCards(N);
    N.S.click(rmOf(N.S, N.ids[0])); await flush();
    fail = true; N.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush(); fail = false;
    assert.equal(N.of('removeCard').length, 0, '🔴 C3-22: a POST without a token');
    assert.equal(errLine(N.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', '🔴 C3-22: no token (current member) is not frame 6');
  } finally { N.S.w.close(); }
});

test('C3-23 / C3-24 / C3-25: the device Back closes an idle sheet (the step stays), then pops to Cuenta; while busy every Back, the scrim and the grab are refused; after the answer one Back acts normally', async () => {
  const C = await cardsBoot({ seed: [['u_ana', VISA_D, 'tok_v'], ['u_ana', MC_D, 'tok_m']] });
  try {
    await openCards(C);
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    await backKey(C.S);
    assert.equal(sheetOpen(C.S), false, '🔴 C3-23: Back did not close the idle sheet');
    assert.equal(txt(C.S.q('.topbar h1')), 'Tarjetas guardadas', '🔴 C3-23: Back over the sheet left the step');
    assert.equal(C.S.w.history.state && C.S.w.history.state.capp_shell, 1, 'the sentinel is back');
    await backKey(C.S);
    assert.ok(C.S.q('.rowbtn[data-act="cards"]'), '🔴 C3-23: the second Back did not pop the step to Cuenta');
    C.S.click('.rowbtn[data-act="cards"]'); await flush(); await flush();
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    C.S.click('#layer .scrim'); await flush();
    assert.equal(sheetOpen(C.S), false, '🔴 C3-25: the scrim does not close an idle sheet');
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    C.S.click('#layer .grab'); await flush();
    assert.equal(sheetOpen(C.S), false, '🔴 C3-25: the grab does not close an idle sheet');
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    const rel = C.real.holdNext('removeCard');
    C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
    for (let k = 0; k < 3; k++) { await backKey(C.S); assert.ok(sheetOpen(C.S) && C.S.q('.cards-step'), `🔴 C3-24: Back #${k + 1} while busy was not refused`); }
    for (const part of ['.scrim', '.grab']) {   // one at a time: a closed sheet has no grab left to tap
      C.S.click(`#layer ${part}`); await flush();
      assert.ok(sheetOpen(C.S), `🔴 C3-25: the scrim / grab closed a busy sheet (${part})`);
    }
    rel(); await flush(); await flush();
    assert.equal(sheetOpen(C.S), false, 'the answer closed it');
    await backKey(C.S);
    assert.ok(C.S.q('.rowbtn[data-act="cards"]'), 'after the answer one Back pops normally');
  } finally { C.S.w.close(); }
});

test('C3-26 / C3-28: cancelling the SECOND card\'s sheet gives focus back to the second card\'s «Quitar»; while busy focus sits on the sheet heading and Tab stays inside the sheet', async () => {
  const C = await cardsBoot({ seed: [['u_ana', VISA_D, 'tok_v'], ['u_ana', MC_D, 'tok_m']] });
  try {
    await openCards(C);
    rmOf(C.S, C.ids[1]).focus(); C.S.click(rmOf(C.S, C.ids[1])); await flush();
    assert.equal(C.S.w.document.activeElement && C.S.w.document.activeElement.id, 'cardrm-h', '🔴 C3-26: keyboard focus stayed on the background «Quitar» after the sheet opened');
    C.S.click('#layer .btn2[data-act="card-rm-cancel"]'); await flush();
    assert.equal(C.S.w.document.activeElement && C.S.w.document.activeElement.dataset.card, C.ids[1], '🔴 C3-26: focus did not return to the second card\'s «Quitar»');
    C.S.click(rmOf(C.S, C.ids[1])); await flush();
    const rel = C.real.holdNext('removeCard');
    C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
    assert.equal(C.S.w.document.activeElement && C.S.w.document.activeElement.id, 'cardrm-h', '🔴 C3-28: busy focus is not on the sheet heading');
    for (const shiftKey of [false, true]) {
      C.S.w.document.dispatchEvent(new C.S.w.KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })); await flush();
      const ae = C.S.w.document.activeElement;
      assert.ok(ae && C.S.q('#layer').contains(ae), `🔴 C3-28: ${shiftKey ? 'Shift+' : ''}Tab let focus out of the busy sheet`);
    }
    C.S.w.document.dispatchEvent(new C.S.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flush();
    assert.ok(sheetOpen(C.S), '🔴 C3-28: Escape closed a busy sheet');
    rel(); await flush(); await flush();
    C.S.click(rmOf(C.S, C.ids[0])); await flush();
    C.S.w.document.dispatchEvent(new C.S.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flush();
    assert.equal(sheetOpen(C.S), false, 'Escape closes an idle sheet');
  } finally { C.S.w.close(); }
});

test('C3-27: removing the MIDDLE of three cards puts focus on the next card\'s «Quitar» — after the prune AND after the quiet re-read; a re-read without it ⇒ the previous card; the last card ⇒ «Volver»; a user who moved focus is not pulled back', async () => {
  const seed = [['u_ana', VISA_D, 'tok_v'], ['u_ana', MC_D, 'tok_m'], ['u_ana', AMEX_D, 'tok_a']];
  const ae = (S) => S.w.document.activeElement;
  const C = await cardsBoot({ seed });
  try {
    await openCards(C);
    C.S.click(rmOf(C.S, C.ids[1])); await flush();
    const relRead = () => C.real.holdNext('listCards');
    const r = relRead();
    C.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
    assert.equal(ae(C.S) && ae(C.S).dataset.card, C.ids[2], '🔴 C3-27: after the prune focus is not on the next card');
    r(); await flush(); await flush();
    assert.equal(ae(C.S) && ae(C.S).dataset.card, C.ids[2], '🔴 C3-27: the re-read lost the focus target');
  } finally { C.S.w.close(); }
  const D = await cardsBoot({ seed });
  try {
    await openCards(D);
    D.S.click(rmOf(D.S, D.ids[1])); await flush();
    const r = D.real.holdNext('listCards');
    D.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
    await D.real.callHandler('removeCard', 'POST', { Authorization: `Bearer ${TOK('u_ana')}` }, { card_id: D.ids[2] });   // gone elsewhere before the re-read lands
    r(); await flush(); await flush();
    assert.deepEqual(cardLabels(D.S), ['Visa ···· 4242'], 'premise: the re-read no longer lists it');
    assert.equal(ae(D.S) && ae(D.S).dataset.card, D.ids[0], '🔴 C3-27: the next card gone ⇒ focus is not on the previous card');
    D.S.click(rmOf(D.S, D.ids[0])); await flush();
    D.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
    assert.equal(ae(D.S) && ae(D.S).dataset.act, 'cards-back', '🔴 C3-27: the last card removed ⇒ focus is not on «Volver»');
  } finally { D.S.w.close(); }
  const U = await cardsBoot({ seed });
  try {
    await openCards(U);
    U.S.click(rmOf(U.S, U.ids[1])); await flush();
    const r = U.real.holdNext('listCards');
    U.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
    rmOf(U.S, U.ids[0]).focus();
    r(); await flush(); await flush();
    assert.equal(ae(U.S) && ae(U.S).dataset.card, U.ids[0], '🔴 C3-27: a user who moved focus was pulled back by the re-read');
  } finally { U.S.w.close(); }
});

test('C3-29 / C3-30 / C3-31 / C3-32: the remove is bounded at 12 s (a held token, a held request, a held body) with no automatic retry; a late 200 is ignored; a response lost AFTER the real handler committed ⇒ frame 6, and the re-tap answers 200 (removed_ids) — tomb.gen bumped once', async () => {
  { const C = await cardsBoot();   // no automatic retry, on its own: a fast failure, so no bound's timing stands in front of the count
    try {
      await openCards(C);
      C.S.click(rmOf(C.S, C.ids[0])); await flush();
      C.fault = (u, i, rf) => (String(u).endsWith('/removeCard') ? Promise.resolve({ status: 500, ok: false, json: async () => ({ error: 'internal' }) }) : rf(u, i));
      C.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush(); await flush(60_000);
      assert.equal(C.of('removeCard').length, 1, '🔴 C3-29: a failed remove was retried on its own');
      assert.equal(errLine(C.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', 'frame 6');
    } finally { C.S.w.close(); } }
  { const hold = { on: false, q: [] };
    const C = await cardsBoot({ fbOpts: { hold } });
    try {
      await openCards(C);
      C.S.click(rmOf(C.S, C.ids[0])); await flush();
      hold.on = true; C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
      await flush(12_000); await flush();
      assert.equal(errLine(C.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', '🔴 C3-29: a held token is not frame 6 at 12 s');
      assert.equal(C.S.q('#layer [data-act="card-rm-confirm"]').disabled, false, 'busy released');
      hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(60_000);
      assert.equal(C.of('removeCard').length, 0, '🔴 C3-29: zero POSTs — no automatic retry');
    } finally { C.S.w.close(); } }
  { const C = await cardsBoot();
    try {
      await openCards(C);
      C.S.click(rmOf(C.S, C.ids[0])); await flush();
      const rel = C.real.holdNext('removeCard');
      C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
      await flush(12_000); await flush();
      assert.equal(errLine(C.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', '🔴 C3-30: a held request is not frame 6 at 12 s');
      assert.equal(C.S.q('#layer [data-act="card-rm-confirm"]').disabled, false, '🔴 C3-30: the pill is not live after the bound');
      rel(); await flush(); await flush();
      assert.equal(toastTxt(C.S), null, '🔴 C3-30: the late 200 was applied (toast)');
      assert.deepEqual(cardLabels(C.S), ['Visa ···· 4242'], '🔴 C3-30: the late 200 was applied (pruned)');
      assert.equal(errLine(C.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', 'the error stays');
      await flush(60_000);
      assert.equal(C.of('removeCard').length, 1, '🔴 C3-30: still exactly one POST (no automatic retry)');
    } finally { C.S.w.close(); } }
  { const C = await cardsBoot();
    try {
      await openCards(C);
      C.S.click(rmOf(C.S, C.ids[0])); await flush();
      C.real.holdBody('removeCard');
      C.S.click('#layer [data-act="card-rm-confirm"]'); await flush();
      await flush(12_000); await flush();
      assert.equal(errLine(C.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', '🔴 C3-31: a held body is not bounded');
    } finally { C.S.w.close(); } }
  { const C = await cardsBoot();
    try {
      await openCards(C);
      C.S.click(rmOf(C.S, C.ids[0])); await flush();
      C.real.loseAfterCommit('removeCard');
      C.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
      assert.equal(errLine(C.S), 'No pudimos quitar la tarjeta. Probá de nuevo.', '🔴 C3-32: a lost response is not frame 6');
      assert.deepEqual(cardLabels(C.S), ['Visa ···· 4242'], 'the card still shown');
      C.S.click('#layer [data-act="card-rm-confirm"]'); await flush(); await flush();
      assert.equal(toastTxt(C.S), 'Tarjeta quitada.', '🔴 C3-32: the re-tap (the owner\'s idempotent 200) did not complete the removal');
      assert.deepEqual(cardLabels(C.S), [], 'pruned');
      const n = await C.real.cardsNode('u_ana');
      assert.deepEqual(Object.values(n.tomb).map((t) => t.gen), [1], '🔴 C3-32: tomb.gen bumped more than once');
      assert.equal(Object.keys(n.removed_tokens).length, 1, 'one retained token');
    } finally { C.S.w.close(); } }
});

// Codex #408 P2: the «before» is PINNED to C-3's base (e748526db, feat/capp-asm14's final tip) — never HEAD, which holds C-3's own CSS once
// committed, so a committed regression would compare equal to itself
const C3_CSS_BASE = 'e748526dbf2e7ed8acee3b671b54a6f9dad51447';
test('C3-34: the «La casa recomienda» carousel (.cards) and the other empty states compute the same styles as before C-3 (capp.css at C-3\'s base e748526db vs this tree)', () => {
  const { JSDOM: JD } = createRequire(new URL('../xpizza-functions/x.js', import.meta.url))('jsdom');
  const before = execFileSync('git', ['show', `${C3_CSS_BASE}:customer-app/capp.css`], { cwd: join(HERE, '..'), encoding: 'utf8', maxBuffer: 1 << 26 });
  const now = readFileSync(join(HERE, 'capp.css'), 'utf8');
  assert.ok(!before.includes('.saved-cards{') && now.includes('.saved-cards{'), 'premise: the baseline predates C-3\'s CSS (it is not this tree)');
  const probe = (css) => { const w = new JD(`<!doctype html><style>${css}</style><div class="app"><div class="cards"><div class="mcard">x</div></div><div class="empty"><b>t</b><span>un texto largo</span></div><div class="cards-step"><div class="empty"><span>y</span></div></div></div>`).window;
    const st = (sel, props) => Object.fromEntries(props.map((p) => [p, w.getComputedStyle(w.document.querySelector(sel)).getPropertyValue(p)]));
    const out = { carousel: st('.app > .cards', ['display', 'gap', 'overflow-x', 'padding-right', 'padding-left', 'padding-top', 'scroll-snap-type']), empty: st('.app > .empty span', ['max-width', 'text-wrap']), scoped: st('.cards-step .empty span', ['max-width']) };
    w.close(); return out; };
  const a = probe(before), b = probe(now);
  assert.deepEqual(b.carousel, a.carousel, '🔴 C3-34: the carousel (.cards) computes differently');
  assert.deepEqual(b.empty, a.empty, '🔴 C3-34: another screen\'s empty state computes differently');
  assert.ok(/^\d+(\.\d+)?px$/.test(b.scoped['max-width']) && b.scoped['max-width'] !== b.empty['max-width'], `premise: the step's own empty line is capped (${b.scoped['max-width']})`);
});

// ── C-1 «Eliminar mi cuenta» (PLAN-capp-C1-account-deletion r0 §1/§3 + r1 §3 + r3 §3; MOCKUP-capp-account-delete Bh3hojNd, owner-approved
// 11-24). DARK behind runtime.accountDelete (package-capp ACCOUNT_DELETE_GATE). These cells need no server answer: the row, the step and
// its strings, the dark route, the privacy link. The outcome cells (C1-ok / -409 / -unk / -403 / -401 / -pts) answer in S-3's REAL
// handler bodies (fixtures/c1del/capp-del-responses.json, generated by S-3's emulator cell) ──
const C1_RUNTIME = { ...G7_RUNTIME, accountDelete: true };
const PRIVACY = 'https://legal.test/privacidad';
// del: every deleteAccount request is recorded; none is answered here (a request in these cells is itself the failure)
const delRec = () => { const calls = []; return { calls, handler: async (u, i = {}) => { calls.push({ url: u, method: i.method || 'GET', body: i.body || null, tok: (i.headers || {})['x-firebase-id-token'] || null }); return new Promise(() => {}); } }; };
async function delBoot({ runtime = C1_RUNTIME, legal = true, storage, fbOpts, del: delIn, addr } = {}) {
  const st = storage || g7Store(G7_PROFILE({ promos: true }));
  if (legal) st.setItem('capp:legal', JSON.stringify({ terms: 'https://legal.test/terminos', privacy: PRIVACY }));
  const del = delIn || delRec(), b = await pedidosBoot({}, { runtime, storage: st, del, ...(addr ? { addr } : {}), ...(fbOpts ? { fbOpts } : {}) });
  return { ...b, del, st };
}
const openDel = async (S) => { await toCuenta(S); S.click('.rows.sess [data-act="del-acct"]'); await flush(); await flush(); };

test('C1-01 / C1-02: the member Cuenta row «Eliminar mi cuenta» is the LAST session row (.rowbtn.danger, the trash glyph, no sub-line, no chevron), zero requests on the paint; without the flag, for a guest, and on the dark route there is no row and no step', async () => {
  const D = await delBoot();
  try {
    await toCuenta(D.S);
    const sess = D.S.qa('.rows.sess .rowbtn');
    assert.deepEqual(sess.map((b) => b.dataset.act), ['signout', 'forget', 'del-acct'], `🔴 C1-01: the session rows (${sess.map((b) => b.dataset.act).join(' · ')})`);
    const row = sess[2];
    assert.ok(row.classList.contains('danger'), '🔴 C1-01: the row is not the shell\'s destructive row (.rowbtn.danger)');
    assert.equal(txt(row), 'Eliminar mi cuenta', '🔴 C1-01: the row\'s words');
    assert.equal(row.querySelector('.t span'), null, '🔴 C1-01: the row carries a sub-line');
    assert.deepEqual([...row.children].map((c) => c.tagName.toLowerCase()), ['svg', 'span'], '🔴 C1-01: the row is glyph + label only (no chevron)');
    assert.ok(/M6 7l1 13h10l1-13/.test(row.querySelector('svg').innerHTML), '🔴 C1-01: the glyph is not the mockup\'s trash');
    assert.equal(D.del.calls.length, 0, '🔴 C1-01: the Cuenta paint sent a deletion request');
  } finally { D.S.w.close(); }
  const N = await delBoot({ runtime: G7_RUNTIME });
  try {
    await toCuenta(N.S);
    assert.deepEqual(N.S.qa('.rows.sess .rowbtn').map((b) => b.dataset.act), ['signout', 'forget'], '🔴 C1-02: the row shows without runtime.accountDelete');
    assert.equal(N.S.q('[data-act="del-acct"]'), null, '🔴 C1-02: deletion markup without the flag');
    N.S.ui.nav.go({ name: 'delacct' }); await flush(); await flush();
    assert.equal(N.S.q('.del'), null, '🔴 C1-02: the dark route opened the deletion step');
    assert.ok(N.S.q('.rows .rowbtn[data-act="signout"]'), '🔴 C1-02: the dark route did not bounce to Cuenta');
    assert.equal(N.del.calls.length, 0, '🔴 C1-02: the dark route sent a deletion request');
  } finally { N.S.w.close(); }
  const fb = fakeFirebase();
  const G = bootShell({ auth: 'guest', runtime: C1_RUNTIME, mountExtra: { loadSdk: fb.loadSdk } }); await flush();
  try { G.click('.tabbar [data-tab="account"]'); await flush(); assert.equal(G.q('[data-act="del-acct"]'), null, '🔴 C1-02: a guest sees the row (members only)'); } finally { G.w.close(); }
});

test('C1-03: the confirm step (frame 2) — every string verbatim and in order, the fallback points line while rewards_held is unknown, the red pill + «Cancelar»; opening sends ZERO requests; the back arrow and «Cancelar» both return to Cuenta', async () => {
  const D = await delBoot();
  try {
    await openDel(D.S);
    assert.equal(txt(D.S.q('.del .topbar h1')), 'Eliminar mi cuenta', '🔴 C1-03: the top bar');
    assert.equal(txt(D.S.q('.del .lead h2')), '¿Eliminar tu cuenta?', '🔴 C1-03: the heading');
    assert.equal(txt(D.S.q('.del .lead p')), 'Es permanente: no se puede deshacer.', '🔴 C1-03: the lead line');
    assert.deepEqual(D.S.qa('.del .gh').map(txt), ['Se elimina', 'Se conserva'], '🔴 C1-03: the group headings');
    const lines = (i) => [...D.S.qa('.del .fl')[i].querySelectorAll('li')].map((li) => txt(li));
    assert.deepEqual(lines(0), ['Tu nombre, teléfono y correo', 'Tu historial de pedidos en la app', 'Tus favoritos y tarjetas guardadas', 'Tus notificaciones y preferencias', 'Perdés los puntos que tengas acumulados'], '🔴 C1-03: «Se elimina» (the fallback points line last)');
    assert.ok(D.S.qa('.del .fl')[0].lastElementChild.classList.contains('pts'), '🔴 C1-03: the points line is not the .pts line');
    assert.deepEqual(lines(1), ['El registro de tus pedidos en el restaurante Por sus obligaciones contables y legales', 'Que ya usaste el descuento de bienvenida', 'Tus calificaciones, ya sin tu nombre'], '🔴 C1-03: «Se conserva» (one sub-line)');
    assert.equal(D.S.qa('.del .fl li svg').length, 8, 'every line carries its goes / stays mark');
    assert.equal(txt(D.S.q('.del .lnk')), 'Más detalles en la Política de privacidad', '🔴 C1-03: the privacy link');
    const pill = D.S.q('.del .acts .primary.danger');
    assert.ok(pill && txt(pill) === 'Eliminar mi cuenta' && !pill.disabled, '🔴 C1-03: the live red pill «Eliminar mi cuenta»');
    assert.equal(txt(D.S.q('.del .acts .btn2')), 'Cancelar', '🔴 C1-03: «Cancelar»');
    assert.equal(D.S.q('.del .err'), null, 'no failure line'); assert.equal(D.S.q('.del .sandline'), null, 'no order-in-progress line');
    assert.equal(D.del.calls.length, 0, '🔴 C1-03: opening the step sent a deletion request');
    D.S.click('.del .topbar [aria-label="Volver"]'); await flush(); await flush();
    assert.equal(D.S.q('.del'), null, '🔴 C1-03: the back arrow did not leave the step'); assert.ok(D.S.q('.rows.sess [data-act="del-acct"]'), 'back on Cuenta');
    await openDel(D.S);
    D.S.click('.del .acts .btn2'); await flush(); await flush();
    assert.equal(D.S.q('.del'), null, '🔴 C1-03: «Cancelar» did not leave the step'); assert.ok(D.S.q('.rows.sess [data-act="del-acct"]'), 'back on Cuenta');
    assert.equal(D.del.calls.length, 0, 'no request either way');
  } finally { D.S.w.close(); }
});

test('C1-04: the privacy link opens the platform\'s privacy URL through the shell\'s ONE openDocument (web: a new tab, noopener) — and is never drawn dead: no known https privacy URL ⇒ no link', async () => {
  const D = await delBoot();
  try {
    const opened = []; D.S.w.open = (...a) => { opened.push(a); return null; };
    await openDel(D.S);
    D.S.click('.del .lnk'); await flush();
    assert.deepEqual(opened, [[PRIVACY, '_blank', 'noopener']], '🔴 C1-04: the link did not open the privacy URL in a new tab');
    assert.ok(D.S.q('.del'), 'the step stays');
  } finally { D.S.w.close(); }
  const N = await delBoot({ legal: false });
  try {
    await openDel(N.S);
    assert.ok(N.S.q('.del .lead'), 'premise: the step is open');
    assert.equal(N.S.q('.del .lnk'), null, '🔴 C1-04: a dead privacy link is drawn (no known URL)');
  } finally { N.S.w.close(); }
});

test('C1-05 (C1-busy): ONE request under a tap burst; frame 4a (the ring, «Eliminando…», back + «Cancelar» disabled, aria-busy); a device Back (real popstate), a tab tap, the back arrow and «Cancelar» change nothing while it is in flight', async () => {
  const D = await delBoot();
  try {
    await openDel(D.S);
    const pill = () => D.S.q('.del .acts .primary.danger');
    pill().click(); pill().click(); await flush(); await flush(); pill().click(); await flush(); await flush();
    assert.equal(D.del.calls.filter((c) => c.method === 'POST').length, 1, '🔴 C1-05: a tap burst sent more than one deletion');
    const c = D.del.calls[0];
    assert.deepEqual([c.method, c.body, c.url], ['POST', '{}', 'https://fn.test/deleteAccount'], '🔴 C1-05: POST, body {}, no query');
    assert.ok(c.tok && c.tok.split('.').length === 3 && !c.url.includes(c.tok.split('.')[1]), '🔴 C1-05: the owned ID token rides the header only (rule 20)');
    const p = pill();
    assert.ok(p.classList.contains('busy') && p.disabled && p.getAttribute('aria-busy') === 'true' && p.querySelector('.ring') && txt(p) === 'Eliminando…', '🔴 C1-05: not frame 4a');
    assert.ok(D.S.q('.del [data-act="del-back"]').disabled && D.S.q('.del [data-act="del-cancel"]').disabled, '🔴 C1-05: back / «Cancelar» live while busy');
    await backKey(D.S);
    assert.ok(D.S.q('.del .primary.busy'), '🔴 C1-05: a device Back left the step mid-call');
    D.S.click('.tabbar [data-tab="home"]'); await flush(); await flush();
    assert.ok(D.S.q('.del .primary.busy'), '🔴 C1-05: a tab tap left the step mid-call');
    for (const sel of ['.del [data-act="del-back"]', '.del [data-act="del-cancel"]']) { D.S.q(sel).dispatchEvent(new D.S.w.MouseEvent('click', { bubbles: true })); await flush(); }
    assert.ok(D.S.q('.del .primary.busy'), '🔴 C1-05: the back arrow / «Cancelar» left the step mid-call');
    assert.equal(D.del.calls.length, 1, 'still exactly one request');
  } finally { D.S.w.close(); }
});

test('C1-06 (C1-hang, no server answer needed): a token that never settles ⇒ frame 5 at 12 s and NOTHING sent (its late answer sends nothing); a POST that never settles ⇒ ONE status read at 25 s, which never settles ⇒ frame 5 at 12 s; the pill is live again, no automatic re-send', async () => {
  const hold = { on: false, q: [] };
  const H = await delBoot({ fbOpts: { hold } });
  try {
    await openDel(H.S);
    hold.on = true; H.S.click('.del .acts .primary.danger'); await flush();
    assert.ok(H.S.q('.del .primary.busy'), 'premise: busy while the token waits');
    await flush(12_000); await flush();
    assert.equal(txt(H.S.q('.del .err')), 'No pudimos eliminar tu cuenta. Probá de nuevo.', '🔴 C1-06: the token wait is not bounded at 12 s (no frame 5)');
    hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush();
    assert.equal(H.del.calls.length, 0, '🔴 C1-06: a token that outlived its bound sent a deletion');
    assert.ok(!H.S.q('.del .acts .primary.danger').disabled, 'frame 5: the pill is live again');
  } finally { H.S.w.close(); }
  const P = await delBoot();
  try {
    await openDel(P.S);
    P.S.click('.del .acts .primary.danger'); await flush(); await flush();
    await flush(24_000);
    assert.deepEqual(P.del.calls.map((c) => c.method), ['POST'], 'premise: no status read before the POST\'s 25 s bound');
    await flush(1_100); await flush(); await flush();
    assert.deepEqual(P.del.calls.map((c) => c.method), ['POST', 'GET'], '🔴 C1-06: the POST\'s 25 s bound did not lead to ONE status read');
    assert.ok(P.del.calls[1].tok && !P.del.calls[1].url.includes('?'), 'the status read: the token in its header, no query');
    assert.ok(P.S.q('.del .primary.busy'), 'still busy while the status read is out');
    await flush(12_000); await flush();
    assert.equal(txt(P.S.q('.del .err')), 'No pudimos eliminar tu cuenta. Probá de nuevo.', '🔴 C1-06: an unanswered status read is not frame 5 at 12 s');
    await flush(60_000);
    assert.equal(P.del.calls.length, 2, '🔴 C1-06: an automatic re-send');
  } finally { P.S.w.close(); }
});

test('C1-07 (C1-moved): the SDK turns another member\'s while the deletion waits on its token ⇒ ZERO deletion requests (never under Bob\'s token), and the proven switch leaves ONCE («Cambiando de cuenta…»), never the deletion\'s exit', async () => {
  const hold = { on: false, q: [] }, gate = { on: false, q: [] };
  const D = await delBoot({ fbOpts: { hold, notifyGate: gate } });
  try {
    await openDel(D.S);
    hold.on = true; D.S.click('.del .acts .primary.danger'); await flush();
    assert.ok(hold.q.length >= 1, 'premise: the deletion waits on its token');
    hold.on = false; gate.on = true;
    const { authMod } = await D.fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();   // the SDK is Bob's; the shell not told yet
    for (const r of hold.q.splice(0)) r(); await flush(); await flush(); await flush();
    assert.equal(D.del.calls.length, 0, '🔴 C1-07: a deletion was sent once the SDK was no longer hers (owned token)');
    gate.on = false; for (const e of gate.q.splice(0)) e(); await flush(); await flush();
    assert.deepEqual([D.S.replaced.length, txt(D.S.q('#swap p'))], [1, 'Cambiando de cuenta…'], '🔴 C1-07: not ONE switch leave');
    assert.equal(D.del.calls.length, 0, 'still no deletion request');
  } finally { D.S.w.close(); }
  // (b) the SDK is ALREADY Bob's when she taps (the shell not told yet): the owned accessor answers Bob ⇒ nothing is sent under his token
  const gate2 = { on: false, q: [] };
  const B = await delBoot({ fbOpts: { notifyGate: gate2 } });
  try {
    await openDel(B.S);
    gate2.on = true;
    const { authMod } = await B.fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();
    B.S.click('.del .acts .primary.danger'); await flush(); await flush(); await flush();
    assert.equal(B.del.calls.length, 0, '🔴 C1-07: a deletion was sent under another member\'s token');
    gate2.on = false; for (const e of gate2.q.splice(0)) e(); await flush(); await flush();
    assert.equal(B.del.calls.length, 0, 'still no deletion request');
  } finally { B.S.w.close(); }
  // (c) Codex #531 D: the tap passes as Ana (not mixed yet); the SDK turns Bob's before the token is SAMPLED (inside the adapter's await) ⇒
  // the owned accessor answers Bob: nothing is sent (a raw SDK read would send the deletion under his token)
  const C = await delBoot();
  try {
    await openDel(C.S);
    C.S.click('.del .acts .primary.danger'); C.fb.flip('u_bob'); await flush(); await flush(); await flush();
    assert.equal(C.del.calls.length, 0, '🔴 C1-07: the tap passed as Ana, the token read sampled Bob — nothing is sent');
  } finally { C.S.w.close(); }
});

// ── C-2 «Privacidad y términos», web part (BUILD-ORDER C-2; MOCKUP-capp-privacy-row EXxoPKA6 v2, owner decisions 11-24, nothing open). The
// URLs are the platform's (platform_config/legal) served by the REAL getSignupConfig handler (signup-endpoints makeSignup) over the
// suite's fakeRtdb — never a hand-made body; the native in-app browser sheet rides C-4 (@capacitor/browser) at the shell's ONE openDocument ──
const SIGNUP_EP = createRequire(import.meta.url)('../xpizza-functions/signup-endpoints.js');
const LEGAL_DOC = { terms_url: 'https://legal.test/terminos', privacy_url: 'https://legal.test/privacidad', terms_version: 't1', privacy_version: 'p1', promos_copy_version: 'c1' };
// legal: the platform node (null ⇒ not configured: legal_ready false); down: the handler's database throws (500); gate: the answer waits
function legalSrv({ legal = LEGAL_DOC, down = false, gate = null } = {}) {
  const world = { ...(legal ? { platform_config: { legal } } : {}) }, calls = [];
  const db = () => { if (C.down) throw new Error('database unavailable'); return fakeRtdb(world); };
  const h = SIGNUP_EP.makeSignup({ getDatabase: () => db(), getAuth: () => { throw new Error('getSignupConfig reads no auth'); }, resolveRid: () => null, checkRateLimit: async () => true, env: {} }).getSignupConfig;
  const C = { calls, down, world, gate, handler: async (u, i = {}) => {
    const url = new URL(u); calls.push(url.toString());
    if (C.gate) await C.gate;
    const out = { status: 0, body: null, headers: {} }, res = { set: (k, v) => { out.headers[k] = v; return res; }, status: (n) => { out.status = n; return res; }, json: (b) => { out.body = b; return res; } };
    await h({ method: i.method || 'GET', query: Object.fromEntries(url.searchParams), headers: {} }, res);
    return { status: out.status, json: async () => JSON.parse(JSON.stringify(out.body)) };
  } };
  return C;
}
async function legalBoot({ legal = LEGAL_DOC, down = false, gate = null, cached = false, runtime = C1_RUNTIME } = {}) {
  const st = g7Store(G7_PROFILE({ promos: true }));
  if (cached) st.setItem('capp:legal', JSON.stringify({ terms: LEGAL_DOC.terms_url, privacy: LEGAL_DOC.privacy_url }));
  const L = legalSrv({ legal, down, gate }), b = await pedidosBoot({}, { runtime, storage: st, legal: L, del: delRec() });
  return { ...b, L, st };
}
const legalRows = (S) => S.qa('.legal .rows .rowbtn');
const openLegal = async (S) => { await toCuenta(S); S.click('.rows [data-act="legal"]'); await flush(); await flush(); };

test('PRIV-01: «Privacidad y términos» closes the FIRST group of BOTH Cuentas (member: after Ayuda / the last row; guest: after «Ayuda») — the shield glyph, the chevron, no sub-line; the member\'s session group is unchanged (the red row stays last)', async () => {
  const M = await legalBoot({ cached: true });
  try {
    await toCuenta(M.S);
    const first = M.S.qa('.flow > .rows:not(.sess) .rowbtn');
    const row = first[first.length - 1];
    assert.equal(row.dataset.act, 'legal', `🔴 PRIV-01: the member's first group does not end with the legal row (${first.map((b) => b.dataset.act).join(' · ')})`);
    assert.equal(txt(row), 'Privacidad y términos', '🔴 PRIV-01: the row\'s words');
    assert.equal(row.querySelector('.t span'), null, 'no sub-line');
    assert.ok(/M12 3l8 3v6c0 4\.6/.test(row.firstElementChild.innerHTML), '🔴 PRIV-01: the shield glyph');
    assert.equal(row.lastElementChild.outerHTML, M.S.q('.rowbtn[data-act="addresses"]').lastElementChild.outerHTML, '🔴 PRIV-01: the chevron, as its neighbours\'');
    assert.deepEqual(M.S.qa('.rows.sess .rowbtn').map((b) => b.dataset.act), ['signout', 'forget', 'del-acct'], 'the session group unchanged, the red row last');
  } finally { M.S.w.close(); }
  const fb = fakeFirebase();
  const G = bootShell({ auth: 'guest', runtime: { ...C1_RUNTIME, support_whatsapp: undefined }, mountExtra: { loadSdk: fb.loadSdk } }); await flush();
  try {
    G.click('.tabbar [data-tab="account"]'); await flush(); await flush();
    const rows = G.qa('.flow > .rows .rowbtn');
    assert.equal(rows[rows.length - 1].dataset.act, 'legal', `🔴 PRIV-01: the guest Cuenta does not end with the legal row (${rows.map((b) => b.dataset.act).join(' · ')})`);
    assert.equal(txt(rows[rows.length - 1]), 'Privacidad y términos', 'the guest row\'s words');
  } finally { G.w.close(); }
});

test('PRIV-02: the legal step (frame 3) — the top bar «Privacidad y términos», TWO rows «Política de privacidad» / «Términos y condiciones» (chevrons, live), each opening its platform URL through openDocument (web: a new tab); the title stays «Cuenta · Sherpa»; back returns to Cuenta', async () => {
  const D = await legalBoot({ cached: true });
  try {
    const opened = []; D.S.w.open = (...a) => { opened.push(a); return null; };
    await openLegal(D.S);
    assert.equal(txt(D.S.q('.legal .topbar h1')), 'Privacidad y términos', '🔴 PRIV-02: the top bar');
    assert.deepEqual(legalRows(D.S).map(txt), ['Política de privacidad', 'Términos y condiciones'], '🔴 PRIV-02: the two rows');
    assert.ok(legalRows(D.S).every((r) => r.getAttribute('aria-disabled') === null && /M9 6l6 6-6 6/.test(r.lastElementChild.innerHTML)), '🔴 PRIV-02: the rows are live, with the chevron');
    assert.equal(D.S.q('.legal .sandline'), null, 'no failure line');
    assert.equal(D.S.w.document.title, 'Cuenta · Sherpa', 'a Cuenta step: no title of its own');
    legalRows(D.S)[0].click(); await flush(); legalRows(D.S)[1].click(); await flush();
    assert.deepEqual(opened, [[LEGAL_DOC.privacy_url, '_blank', 'noopener'], [LEGAL_DOC.terms_url, '_blank', 'noopener']], '🔴 PRIV-02: the rows did not open their documents in a new tab');
    D.S.click('.legal .topbar [aria-label="Volver"]'); await flush(); await flush();
    assert.equal(D.S.q('.legal'), null, '🔴 PRIV-02: back did not leave the step'); assert.ok(D.S.q('.rows [data-act="legal"]'), 'back on Cuenta');
  } finally { D.S.w.close(); }
});

// ── C-4 (C-2's native part): the shell's ONE openDocument opens the in-app browser sheet (@capacitor/browser 8.0.5) in the native app.
// The fake is pinned to the plugin's vendored definitions (rule 29: never laxer than the real plugin); the web stays a new tab ──
const BROWSER_DTS = join(dirname(fileURLToPath(import.meta.url)), 'test/vendor/capacitor-browser-8.0.5/definitions.d.ts');
function fakeBrowser({ reject = false } = {}) {
  const calls = [];
  const plugin = {
    open: async (options) => { if (!options || typeof options.url !== 'string') throw new Error('OpenOptions.url is required'); calls.push(options); if (reject) throw new Error('browser_unavailable'); },
    close: async () => {}, addListener: async () => ({ remove: async () => {} }), removeAllListeners: async () => {},
  };
  return { plugin, calls };
}
test('BROWSER-PIN: the fake is @capacitor/browser 8.0.5 EXACTLY — the vendored definitions (sha-pinned), the same methods, OpenOptions.url required', () => {
  const dts = readFileSync(BROWSER_DTS, 'utf8');
  assert.equal(createHash('sha256').update(dts).digest('hex'), '8458573d860dc9e1089fa2ceefbc21220d9464955eabb812c928a1d7facd69ea', '🔴 BROWSER-PIN: the vendored definitions');
  const iface = dts.slice(dts.indexOf('export interface BrowserPlugin'), dts.indexOf('\n}', dts.indexOf('export interface BrowserPlugin')));
  const methods = [...new Set([...iface.matchAll(/^\s{4}([a-zA-Z]+)\(/gm)].map((m) => m[1]))].sort();
  assert.deepEqual(Object.keys(fakeBrowser().plugin).sort(), methods, '🔴 BROWSER-PIN: the fake has exactly the plugin\'s methods');
  assert.match(iface, /open\(options: OpenOptions\): Promise<void>;/, 'open takes OpenOptions');
  assert.match(dts.slice(dts.indexOf('export interface OpenOptions')), /^\s{4}url: string;/m, 'OpenOptions.url is required (not optional)');
  assert.match(readFileSync(join(dirname(BROWSER_DTS), 'LICENSE'), 'utf8'), /MIT License/, 'the licence travels with it');
});
test('PRIV-NATIVE (C-4): in the native app the legal rows open the in-app browser sheet (Browser.open {url}) — never window.open; the plugin absent or refusing ⇒ the system opener (never a dead link); the web keeps its new tab', async () => {
  const NATIVE = { ...C1_RUNTIME, native: true };
  for (const [what, rt, fake, wantSheet, wantWin] of [
    ['native + the plugin', NATIVE, fakeBrowser(), [LEGAL_DOC.privacy_url, LEGAL_DOC.terms_url], []],
    ['native, the plugin refuses', NATIVE, fakeBrowser({ reject: true }), [LEGAL_DOC.privacy_url, LEGAL_DOC.terms_url], [LEGAL_DOC.privacy_url, LEGAL_DOC.terms_url]],
    ['native, no plugin', NATIVE, null, [], [LEGAL_DOC.privacy_url, LEGAL_DOC.terms_url]],
    ['the web (a plugin object present)', C1_RUNTIME, fakeBrowser(), [], [LEGAL_DOC.privacy_url, LEGAL_DOC.terms_url]],
  ]) {
    const D = await legalBoot({ cached: true, runtime: rt });
    try {
      const opened = []; D.S.w.open = (...a) => { opened.push(a); return null; };
      D.S.w.Capacitor = { Plugins: fake ? { Browser: fake.plugin } : {} };
      await openLegal(D.S);
      legalRows(D.S)[0].click(); await flush(); await flush(); legalRows(D.S)[1].click(); await flush(); await flush();
      assert.deepEqual(JSON.parse(JSON.stringify(fake ? fake.calls : [])), wantSheet.map((url) => ({ url })), `🔴 PRIV-NATIVE (${what}): the in-app sheet (exactly {url})`);   // the page realm's objects: compared by value
      assert.deepEqual(opened.map((a) => a[0]), wantWin, `🔴 PRIV-NATIVE (${what}): window.open`);
    } finally { D.S.w.close(); }
  }
});

test('PRIV-03: the phone Cuenta asks the platform\'s legal config ONCE (askLegal widened to «Cuenta showing»), never awaited by the paint; the answer is cached (capp:legal) and the step\'s rows are live from it', async () => {
  const gate = { release: null }, g = new Promise((r) => { gate.release = r; });
  const D = await legalBoot({ gate: g });
  try {
    assert.equal(D.L.calls.length, 0, 'premise: Inicio on the phone asks nothing');
    await toCuenta(D.S);
    assert.ok(D.S.q('.rows [data-act="legal"]'), 'the row is painted while the read is out (never awaited)');
    await flush(2_500);
    assert.equal(D.L.calls.length, 1, '🔴 PRIV-03: the phone Cuenta did not ask the legal config');
    assert.equal(new URL(D.L.calls[0]).searchParams.get('context'), 'platform', 'the platform scope');
    gate.release(); await flush(); await flush();
    assert.deepEqual(JSON.parse(D.st.getItem('capp:legal')), { terms: LEGAL_DOC.terms_url, privacy: LEGAL_DOC.privacy_url }, '🔴 PRIV-03: the answer is not cached');
    D.S.click('.rows [data-act="legal"]'); await flush(); await flush();
    assert.ok(legalRows(D.S).every((r) => r.getAttribute('aria-disabled') === null), '🔴 PRIV-03: the rows are not live from the answer');
    D.S.click('.legal .topbar [aria-label="Volver"]'); await flush(); await toCuenta(D.S); await flush(2_500);
    assert.equal(D.L.calls.length, 1, '🔴 PRIV-03: asked again in the same session');
  } finally { D.S.w.close(); }
});

test('PRIV-04: documents NOT loaded (frame 3b) — legal not configured (legal_ready:false) and a failed read (500) keep both rows but INERT (aria-disabled; a tap opens nothing) under the sand line «No pudimos cargar los documentos.» + «Reintentar», which asks again and brings the rows live', async () => {
  for (const [label, o] of [['legal_ready:false', { legal: null }], ['500', { down: true }]]) {
    const D = await legalBoot(o);
    try {
      const opened = []; D.S.w.open = (...a) => { opened.push(a); return null; };
      await toCuenta(D.S); await flush(2_500); await flush();
      await openLegal(D.S);
      assert.equal(txt(D.S.q('.legal .sandline.act span')), 'No pudimos cargar los documentos.', `🔴 PRIV-04: ${label}: not frame 3b`);
      assert.deepEqual(legalRows(D.S).map(txt), ['Política de privacidad', 'Términos y condiciones'], `${label}: the rows stay`);
      assert.ok(legalRows(D.S).every((r) => r.getAttribute('aria-disabled') === 'true'), `🔴 PRIV-04: ${label}: the rows are not inert`);
      legalRows(D.S)[0].click(); await flush();
      assert.deepEqual(opened, [], `🔴 PRIV-04: ${label}: an inert row opened something`);
      if (o.legal === null) D.L.world.platform_config = { legal: LEGAL_DOC }; else D.L.down = false;
      D.S.click('.legal [data-act="legal-retry"]'); await flush(2_500); await flush(); await flush();
      assert.equal(D.L.calls.length, 2, `🔴 PRIV-04: ${label}: «Reintentar» did not ask again`);
      assert.equal(D.S.q('.legal .sandline'), null, `${label}: the line leaves`);
      assert.ok(legalRows(D.S).every((r) => r.getAttribute('aria-disabled') === null), `🔴 PRIV-04: ${label}: the rows are not live after the retry`);
    } finally { D.S.w.close(); }
  }
});

test('PRIV-05: while the first read is out (nothing cached) the step\'s rows are inert under the one quiet line «Cargando…»; the answer brings them live in place', async () => {
  const gate = { release: null }, g = new Promise((r) => { gate.release = r; });
  const D = await legalBoot({ gate: g });
  try {
    await openLegal(D.S); await flush(2_500);
    assert.equal(txt(D.S.q('.legal .note.aload')), 'Cargando…', '🔴 PRIV-05: no loading line while the read is out');
    assert.ok(legalRows(D.S).every((r) => r.getAttribute('aria-disabled') === 'true'), '🔴 PRIV-05: the rows are live before the URLs are known');
    gate.release(); await flush(); await flush();
    assert.equal(D.S.q('.legal .note.aload'), null, 'the line leaves');
    assert.ok(legalRows(D.S).every((r) => r.getAttribute('aria-disabled') === null), '🔴 PRIV-05: the answer did not bring the rows live');
  } finally { D.S.w.close(); }
});

test('PRIV-06: a legal answer landing AFTER the page entered the bfcache (pagehide, persisted) writes nothing — the sealed page stays frozen (C-7 C3); an ask not yet sent is never sent', async () => {
  const gate = { release: null }, g = new Promise((r) => { gate.release = r; });
  const D = await legalBoot({ gate: g });
  try {
    await toCuenta(D.S); await flush(2_500);
    assert.equal(D.L.calls.length, 1, 'premise: the ask is out');
    const before = D.st.getItem('capp:legal');
    D.S.w.dispatchEvent(pageEv(D.S.w, 'pagehide', true)); await flush();
    gate.release(); await flush(); await flush(); await flush(60_000);
    assert.equal(D.st.getItem('capp:legal'), before, '🔴 PRIV-06: a legal answer was written into the sealed page');
  } finally { D.S.w.close(); }
  const N = await legalBoot();
  try {
    await toCuenta(N.S);
    N.S.w.dispatchEvent(pageEv(N.S.w, 'pagehide', true)); await flush(); await flush(60_000);
    assert.equal(N.L.calls.length, 0, '🔴 PRIV-06: the legal ask was sent from the sealed page');
  } finally { N.S.w.close(); }
});

test('C1-CSS (Codex #430 #2 / #3): with the flag OFF the deletion CSS changes nothing else — a menu badge (.marks .mark) computes the same as at the C-1 base, light AND dark; the step itself reserves the mockup\'s 104 px above the floating bar', () => {
  const { JSDOM: JD } = createRequire(new URL('../xpizza-functions/x.js', import.meta.url))('jsdom');
  const before = execFileSync('git', ['show', 'e5dda6bde:customer-app/capp.css'], { cwd: join(HERE, '..'), encoding: 'utf8', maxBuffer: 1 << 26 });
  const now = readFileSync(join(HERE, 'capp.css'), 'utf8');
  assert.ok(!before.includes('.del .fl{') && now.includes('.del .fl{'), 'premise: the baseline predates C-1\'s CSS');
  const probe = (css, dark) => { const w = new JD(`<!doctype html><style>${css}</style><div class="app${dark ? ' dark' : ''}"><div class="screen"><div class="flow del"><div class="acts"></div></div><nav class="tabbar"></nav><div class="icard"><span class="marks"><span class="mark" style="color:#123456">Nuevo</span></span></div></div></div>`).window;
    const cs = (sel) => w.getComputedStyle(w.document.querySelector(sel));
    const out = { mark: Object.fromEntries(['width', 'height', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'display'].map((p) => [p, cs('.marks .mark').getPropertyValue(p)])), pad: cs('.flow.del').getPropertyValue('padding-bottom') };
    w.close(); return out; };
  for (const dark of [false, true]) assert.deepEqual(probe(now, dark).mark, probe(before, dark).mark, `🔴 C1-CSS: a menu badge computes differently (${dark ? 'dark' : 'light'})`);
  assert.equal(probe(now, false).pad, '104px', '🔴 C1-CSS: the deletion step reserves no 104 px above the floating bar');
});

test('PRIV-07 (Codex #430 #4): the sign-up sheet\'s «Términos» / «Política de privacidad» go through the shell\'s ONE openDocument — the anchor\'s own navigation is prevented, the document opens once (web: a new tab, noopener)', async () => {
  const fb = fakeFirebase(); const srv = signupServer({ ok: true, token: 'ct:u_new', is_new: true, name: null, completion: 'needed', profile: null });
  const S = bootShell({ auth: 'unresolved', storage: memStorage(), runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch } }); await flush(); await flush();
  try {
    const opened = []; S.w.open = (...a) => { opened.push(a); return null; };
    await signInViaSheet(S);
    const h = suHost(S);
    const em = h.querySelector('#su-email'); em.value = 'ana@gmail.com'; em.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    S.click(h.querySelector('[data-su="email-go"]')); await flush();
    const links = [...h.querySelectorAll('.checks a')];
    assert.deepEqual(links.map((a) => a.getAttribute('href')), ['https://legal.test/t', 'https://legal.test/p'], 'premise: the name pane\'s two legal links');
    const prevented = links.map((a) => { const e = new S.w.MouseEvent('click', { bubbles: true, cancelable: true }); a.dispatchEvent(e); return e.defaultPrevented; });
    await flush();
    assert.deepEqual(prevented, [true, true], '🔴 PRIV-07: a sign-up legal link navigated on its own (not through openDocument)');
    assert.deepEqual(opened, [['https://legal.test/t', '_blank', 'noopener'], ['https://legal.test/p', '_blank', 'noopener']], '🔴 PRIV-07: the sign-up documents did not open through openDocument');
    assert.equal(h.querySelector('#su-terms').checked, false, 'opening a document never ticks the consent');
  } finally { S.w.close(); }
});

// V-5 (PLAN-capp-v6-gaps-r4; owner 11-27): NO general «recompensas» promise anywhere — the guest Cuenta card, the desktop promo card and the
// sign-in welcome speak for no restaurant, so they never promise rewards, in ANY configuration (every listed restaurant on included)
test('V5-GENERAL: the guest Cuenta card and the desktop promo card never promise rewards — even when every listed restaurant has them on', async () => {
  const H = require('./capp-home.js');
  for (const allOn of [false, true]) {
    const vm = { tab: 'account', auth: 'guest', signupOn: true, desk: true, helpOk: true, rows: allOn ? [{ entry: { rewards: true } }] : [] };
    const guest = H.accountGuestHtml(vm);
    assert.ok(guest.includes('Opción de pago en efectivo y tarjeta') && guest.includes('Programá pedidos y guardá tu dirección'), 'premise: the guest card\'s benefits');
    assert.ok(!/ecompensa/.test(guest), `🔴 V5-GENERAL: the guest Cuenta card promises rewards (allOn=${allOn})`);
  }
  const fb = fakeFirebase();
  const G = bootShell({ auth: 'guest', runtime: { ...SU_RUNTIME }, media: fakeMedia(true), mountExtra: { loadSdk: fb.loadSdk } }); await flush(); await flush(DESK_SETTLE); await flush();
  try {
    const promo = G.q('.promo');
    assert.ok(promo, 'premise: the desktop Inicio draws the guest promo card');
    { assert.equal(txt(promo.querySelector('.t b')), 'Creá tu cuenta y pagá en efectivo', 'the title stays'); assert.ok(!/ecompensa/.test(txt(promo)), '🔴 V5-GENERAL: the desktop promo card promises rewards'); }
    assert.ok(!/ecompensa/.test(G.q('.app').textContent), '🔴 V5-GENERAL: a general screen promises rewards');
  } finally { G.w.close(); }
});

// V-9 (PLAN-capp-v6-gaps-r4): the order screen's store coordinates are THAT store's directory row's hub_lat / hub_lng (the shell is the
// only reader of the directory) — the pickup card's «Cómo llegar · Maps · Waze» (capp-order.js, V9-LNK) draws from them
test('V9-WIRE: a placed order carries its store\'s directory hub coordinates', async () => {
  const S = bootShell({ apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try {
    await flush(); await placeShellCash(S);
    const row = SC.complete.body.restaurants.find((r) => r.restaurant_id === S.ui.state.order.rid);
    assert.ok(row && Number.isFinite(row.hub_lat) && Number.isFinite(row.hub_lng), 'premise: the directory row (the real writer\'s) carries hub coordinates');
    assert.deepEqual([S.ui.state.order.hubLat, S.ui.state.order.hubLng], [row.hub_lat, row.hub_lng], '🔴 V9-WIRE: the order does not carry its store\'s hub coordinates');
  } finally { S.w.close(); }
});

// V-11 (PLAN-capp-v6-gaps-r4; v6 P:1491-1500, P:2104, P:2117, decision «Crédito Enviado por Sherpa» 2026-10-21): a customer who ARRIVES on a
// restaurant's direct link (/r/{rid}) stays in that store's world for the tab — no tab bar / desktop nav, the credit «Enviado por Sherpa»
// once at the foot of the order screen (never on the store), «Hacer otro pedido» returns to THAT store. Every restaurant the same (rule 1)
const LINK_FETCH = () => ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' }));
async function linkBoot(path = '/r/x_pizza', x = {}) {
  const S = routeShell(path, { apiFetch: LINK_FETCH(), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) }, ...x });
  for (let i = 0; i < 6 && !S.ui.store(); i++) await flush();
  return S;
}
async function placeInStore(S) {
  const ui = S.ui.store().ui; const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat)));
  ui.cart.inc(plain.key); ui.render(); S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
  const type = (sel, v) => { const el = S.q(sel); assert.ok(el, `premise: ${sel}`); el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
  S.click('[data-act="pin"]'); await flush(); S.click('[data-act="pin-done"]'); await flush();
  type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); await flush();
  S.click('[data-act="pay"][data-val="cash"]'); await flush();
  S.click('#cta'); await flush(); S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
}
test('V11-TABS: arriving on /r/{rid} ⇒ no tab bar and no desktop nav on the store AND on the order screen; an app-entry order keeps them', async () => {
  const S = await linkBoot();
  try {
    assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', 'premise: the link opened its store');
    assert.equal(S.q('.tabbar'), null, '🔴 V11-TABS: the link entry shows the tab bar on the store');
    await placeInStore(S);
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', 'premise: the order screen');
    assert.equal(S.q('.tabbar'), null, '🔴 V11-TABS: the link entry shows the tab bar on the order screen');
    assert.equal(S.q('.desknav'), null, '🔴 V11-TABS: the link entry shows the desktop nav');
  } finally { S.w.close(); }
  const A = bootShell({ apiFetch: LINK_FETCH(), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try { await flush(); await placeShellCash(A); assert.ok(A.q('.tabbar'), '🔴 V11-TABS: an app-entry order lost its tab bar'); } finally { A.w.close(); }
});
test('V11-CREDIT: the link world\'s order screen carries «Enviado por Sherpa» ONCE at its foot; the store never does; an app-entry order never does', async () => {
  const S = await linkBoot();
  try {
    assert.equal(S.qa('.credit').filter((c) => /Enviado por/.test(c.textContent)).length, 0, '🔴 V11-CREDIT: the credit on the store');
    await placeInStore(S);
    const c = S.qa('.credit').filter((x) => /Enviado por/.test(x.textContent));
    assert.deepEqual(c.map(txt), ['Enviado por Sherpa'], '🔴 V11-CREDIT: the link world\'s order screen does not carry the credit once');
    assert.equal(c[0].querySelector('b') && c[0].querySelector('b').textContent, 'Sherpa', 'v6: «Sherpa» in bold');
  } finally { S.w.close(); }
  const A = bootShell({ apiFetch: LINK_FETCH(), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  try { await flush(); await placeShellCash(A); assert.equal(A.qa('.credit').filter((x) => /Enviado por/.test(x.textContent)).length, 0, '🔴 V11-CREDIT: an app-entry order carries the credit'); } finally { A.w.close(); }
});
test('V11-AGAIN: «Hacer otro pedido» in the link world returns to THAT store (still no tab bar; v6 draws no close there); leaving the store (a device Back ⇒ Inicio) brings the app chrome back', async () => {
  const S = await linkBoot();
  try {
    await placeInStore(S);
    S.click('[data-act="order-again"]'); await flush(); await flush();
    assert.ok(S.ui.store() && S.ui.store().rid === 'x_pizza', '🔴 V11-AGAIN: «Hacer otro pedido» did not return to the link\'s store');
    assert.equal(S.q('.tabbar'), null, 'still the link world');
  } finally { S.w.close(); }
  const L = await linkBoot();
  try {
    assert.equal(L.q('[data-act="order-close"]'), null, 'premise: no close in the link world (v6)');
    L.w.history.back(); await flush(); await flush(); await flush();
    assert.equal(L.ui.store(), null, 'premise: the device Back left the store');
    assert.ok(L.q('.tabbar'), '🔴 V11-AGAIN: leaving the link world (Back to Inicio) did not bring the tab bar back');
  } finally { L.w.close(); }
});
test('V11-GONE: a direct link to a store the directory does not list lands on Inicio WITH the app chrome (never a chrome-less dead end)', async () => {
  const S = routeShell('/r/tb_nolisted');
  try {
    for (let i = 0; i < 8; i++) await flush();
    assert.equal(S.ui.store(), null, 'premise: no store opened');
    assert.equal(where(S), '/', 'premise: back on Inicio');
    assert.ok(S.q('.tabbar'), '🔴 V11-GONE: the gone link left Inicio without the tab bar');
  } finally { S.w.close(); }
});

// ── C-1 outcomes: every server answer is S-3's REAL handler's (fixtures/c1del/capp-del-responses.json, recorded by 5f's S-3 emulator suite
// @58550c64f from account-delete.makeDeleteAccountHandler + signup-platform.makeSignupPlatform; the file's own sha256 is checked). The
// stub answers the scripted scenarios IN ORDER and refuses a request whose method is not the scenario's (never laxer than the handler) ──
const DELFX = JSON.parse(readFileSync(join(HERE, 'fixtures/c1del/capp-del-responses.json'), 'utf8'));
const DELF = DELFX.scenarios;
function delScript(...names) {
  const calls = [], q = [...names];
  return { calls, handler: async (u, i = {}) => {
    const method = i.method || 'GET'; calls.push({ url: u, method, body: i.body || null, tok: (i.headers || {})['x-firebase-id-token'] || null });
    const n = q.shift(); if (!n) return new Promise(() => {});   // nothing scripted ⇒ never answers
    if ((n.startsWith('post_') ? 'POST' : 'GET') !== method) throw new Error(`delScript: ${method} for scenario ${n}`);
    return { status: DELF[n].status, json: async () => JSON.parse(JSON.stringify(DELF[n].body)) };
  } };
}
// the profile read (getMyProfile) answered in S-3's bodies — the points flag (rewards_held) rides it
const profileSrv = (name) => ({ handler: async (u) => (u.split('?')[0].endsWith('/getMyProfile') ? { status: DELF[name].status, json: async () => JSON.parse(JSON.stringify(DELF[name].body)) } : new Promise(() => {})) });
const tapDelete = async (S) => { S.click('.del .acts .primary.danger'); await flush(); await flush(); await flush(); };
const leftFlag = (S) => { try { return S.w.sessionStorage.getItem('capp:left'); } catch (_) { return null; } };
// the next boot on the same storage, in the same tab: the one-shot flag carried as the browser carries sessionStorage across location.replace
async function nextBoot(st, left) {
  const fb = fakeFirebase();
  const N = bootShell({ auth: 'guest', storage: st, runtime: C1_RUNTIME, preMount: (w) => { if (left !== null) w.sessionStorage.setItem('capp:left', left); }, mountExtra: { loadSdk: fb.loadSdk } });
  await flush(); await flush(); await flush();
  return N;
}

test('C1-DELFX: the fixture is S-3\'s recorded file, intact (its sha256 over the scenarios) and complete (the 15 scenarios C-1 reads)', () => {
  assert.equal(createHash('sha256').update(JSON.stringify(DELF, null, 1)).digest('hex'), DELFX.sha256, '🔴 C1-DELFX: the fixture was edited after S-3 recorded it');
  assert.deepEqual(Object.keys(DELF).sort(), ['get_active', 'get_deleted', 'get_pending', 'get_requested', 'post_401', 'post_403', 'post_405', 'post_409', 'post_500', 'post_503', 'post_deleted', 'post_requested', 'profile_held_false', 'profile_held_null', 'profile_held_true'], 'the scenarios');
  for (const v of Object.values(DELF)) assert.ok(typeof v.producer === 'string' && v.producer.length > 0, 'every scenario names its producer');
});

test('C1-OK: 200 deleted ⇒ the overlay «Eliminando tu cuenta…», the device marker forgotten, ONE restart, the one-shot flag «deleted»; the next boot toasts «Tu cuenta fue eliminada.» ONCE, a second boot never', async () => {
  const del = delScript('post_deleted'), D = await delBoot({ del });
  try {
    assert.ok(DA.read(D.st), 'premise: the device remembers her number');
    await openDel(D.S); await tapDelete(D.S); await flush(3_100); await flush();
    assert.deepEqual(del.calls.map((c) => c.method), ['POST'], 'ONE deletion, no status read');
    assert.equal(txt(D.S.q('#swap p')), 'Eliminando tu cuenta…', '🔴 C1-OK: not the deletion overlay');
    assert.equal(D.S.replaced.length, 1, '🔴 C1-OK: not ONE restart');
    assert.equal(DA.read(D.st), null, '🔴 C1-OK: the device marker survived the deletion');
    assert.equal(leftFlag(D.S), 'deleted', '🔴 C1-OK: no one-shot «deleted» flag');
  } finally { D.S.w.close(); }
  const N = await nextBoot(D.st, 'deleted');
  try {
    await flush(50);
    assert.equal(txt(N.q('#toast')), 'Tu cuenta fue eliminada.', '🔴 C1-OK: the next boot did not toast the deletion');
    assert.equal(leftFlag(N), null, 'the flag is consumed');
  } finally { N.w.close(); }
  const M = await nextBoot(D.st, null);
  try { await flush(50); assert.notEqual(txt(M.q('#toast')), 'Tu cuenta fue eliminada.', '🔴 C1-OK: a second boot toasted again'); } finally { M.w.close(); }
});

test('C1-REQ: 200 requested ⇒ the SAME teardown, and the next boot toasts «Estamos eliminando tu cuenta.» (never the deleted line)', async () => {
  const del = delScript('post_requested'), D = await delBoot({ del });
  try {
    await openDel(D.S); await tapDelete(D.S); await flush(3_100); await flush();
    assert.equal(txt(D.S.q('#swap p')), 'Eliminando tu cuenta…', 'the overlay');
    assert.equal(D.S.replaced.length, 1, 'ONE restart'); assert.equal(DA.read(D.st), null, 'the device marker forgotten');
    assert.equal(leftFlag(D.S), 'requested', '🔴 C1-REQ: the flag does not carry «requested»');
  } finally { D.S.w.close(); }
  const N = await nextBoot(D.st, 'requested');
  try { await flush(50); assert.equal(txt(N.q('#toast')), 'Estamos eliminando tu cuenta.', '🔴 C1-REQ: a requested deletion toasted as deleted (or not at all)'); } finally { N.w.close(); }
});

test('C1-409: order_in_progress ⇒ frame 3 (the sand line, the pill disabled for this open), nothing else changes; re-opening asks the server again', async () => {
  const del = delScript('post_409', 'post_409'), D = await delBoot({ del });
  try {
    await openDel(D.S); await tapDelete(D.S);
    assert.equal(txt(D.S.q('.del .sandline')), 'Podés eliminar tu cuenta cuando termine tu pedido en curso.', '🔴 C1-409: not frame 3');
    assert.ok(D.S.q('.del .acts .primary.danger').disabled, '🔴 C1-409: the pill is live after the refusal');
    assert.equal(D.S.replaced.length, 0, 'no restart'); assert.ok(DA.read(D.st), 'the device marker kept');
    D.S.click('.del [data-act="del-back"]'); await flush(); await openDel(D.S);
    assert.ok(!D.S.q('.del .acts .primary.danger').disabled && !D.S.q('.del .sandline'), 'a re-open asks again (no client pre-check)');
    await tapDelete(D.S); assert.equal(del.calls.length, 2, 'the second tap asked the server again');
  } finally { D.S.w.close(); }
});

test('C1-401: unauthenticated ⇒ the identity ended: the sign-out leave («Cerrando sesión…»), NO deletion flag', async () => {
  const del = delScript('post_401'), D = await delBoot({ del });
  try {
    await openDel(D.S); await tapDelete(D.S); await flush(3_100); await flush();
    assert.equal(txt(D.S.q('#swap p')), 'Cerrando sesión…', '🔴 C1-401: not the sign-out leave');
    assert.equal(leftFlag(D.S), null, '🔴 C1-401: a deletion flag after a 401');
  } finally { D.S.w.close(); }
});

test('C1-403 / C1-UNK: an unclear answer is resolved by ONE status read — deleted / requested ⇒ their teardown; active / pending ⇒ frame 5 (no toast, nothing changed); a 403 is NEVER «deleted» by itself; a retry after a pending status that answers deleted ⇒ the teardown', async () => {
  const run = async (names, expect) => {
    const del = delScript(...names), D = await delBoot({ del });
    try {
      await openDel(D.S); await tapDelete(D.S); await flush(3_100); await flush();
      return { del, D, swap: D.S.q('#swap p') ? txt(D.S.q('#swap p')) : null, err: D.S.q('.del .err') ? txt(D.S.q('.del .err')) : null, left: leftFlag(D.S), marker: !!DA.read(D.st) };
    } finally { if (!expect || !expect.keep) D.S.w.close(); }
  };
  const a = await run(['post_403', 'get_active']);
  assert.deepEqual([a.swap, a.err, a.left, a.marker], [null, 'No pudimos eliminar tu cuenta. Probá de nuevo.', null, true], '🔴 C1-403: a 403 + an active account is not frame 5 (or deleted something)');
  assert.deepEqual(a.del.calls.map((c) => c.method), ['POST', 'GET'], 'ONE status read after the 403');
  const b = await run(['post_500', 'get_deleted']);
  assert.deepEqual([b.swap, b.left, b.marker], ['Eliminando tu cuenta…', 'deleted', false], '🔴 C1-UNK(a): a 500 then status deleted is not the teardown');
  const c = await run(['post_503', 'get_requested']);
  assert.deepEqual([c.swap, c.left], ['Eliminando tu cuenta…', 'requested'], '🔴 C1-UNK: a 503 then status requested is not the requested teardown');
  const d = await run(['post_500', 'get_pending']);
  assert.deepEqual([d.swap, d.err, d.left], [null, 'No pudimos eliminar tu cuenta. Probá de nuevo.', null], '🔴 C1-UNK(c): a pending status is not frame 5');
  const e = await run(['post_405', 'get_active']);
  assert.deepEqual([e.swap, e.err], [null, 'No pudimos eliminar tu cuenta. Probá de nuevo.'], 'C1-UNK: a 405 ⇒ frame 5');
  // (e) the delayed commit: POST 500, status pending ⇒ frame 5; the customer taps again ⇒ 200 deleted ⇒ the teardown
  const del = delScript('post_500', 'get_pending', 'post_deleted'), D = await delBoot({ del });
  try {
    await openDel(D.S); await tapDelete(D.S); await flush();
    assert.ok(D.S.q('.del .err'), 'premise: frame 5 after the pending status');
    await tapDelete(D.S); await flush(3_100); await flush();
    assert.deepEqual([txt(D.S.q('#swap p')), leftFlag(D.S)], ['Eliminando tu cuenta…', 'deleted'], '🔴 C1-UNK(e): the retry did not reach the teardown');
    assert.deepEqual(del.calls.map((c) => c.method), ['POST', 'GET', 'POST'], 'no automatic re-send: the second POST is the customer\'s tap');
  } finally { D.S.w.close(); }
});

test('C1-PTS: rewards_held (the owned profile read) is frozen into the step at open — true ⇒ the fallback points line, false ⇒ no line, unknown ⇒ the fallback; a read landing while the step is open leaves the DOM byte-identical', async () => {
  const ptsLine = (S) => { const l = S.q('.del .fl li.pts'); return l ? txt(l) : null; };
  for (const [name, want] of [['profile_held_true', 'Perdés los puntos que tengas acumulados'], ['profile_held_false', null], ['profile_held_null', 'Perdés los puntos que tengas acumulados']]) {
    const D = await delBoot({ addr: profileSrv(name) });
    try {
      await toCuenta(D.S); await flush(); await flush();
      await openDel(D.S);
      assert.equal(ptsLine(D.S), want, `🔴 C1-PTS: ${name} draws the wrong points line`);
    } finally { D.S.w.close(); }
  }
  // the reflow: the step opened before the read answered (unknown ⇒ the fallback); the answer (false) lands — the step is unchanged
  const gate = { r: null }, g = new Promise((r) => { gate.r = r; });
  const D = await delBoot({ addr: { handler: async (u) => { if (!u.split('?')[0].endsWith('/getMyProfile')) return new Promise(() => {}); await g; return { status: DELF.profile_held_false.status, json: async () => JSON.parse(JSON.stringify(DELF.profile_held_false.body)) }; } } });
  try {
    await openDel(D.S);
    const before = D.S.q('.del').outerHTML;
    assert.equal(ptsLine(D.S), 'Perdés los puntos que tengas acumulados', 'premise: unknown at open ⇒ the fallback');
    gate.r(); await flush(); await flush(); await flush();
    assert.equal(D.S.q('.del').outerHTML, before, '🔴 C1-PTS: a read landing while the step is open reflowed it');
  } finally { D.S.w.close(); }
});

test('C1-SIGNOUT-HANG: a sign-out that never settles never holds the teardown — the restart happens on its 3 s bound', async () => {
  const del = delScript('post_deleted'), D = await delBoot({ del });
  try {
    const { authMod } = await D.fb.loadSdk(); authMod.signOut = () => new Promise(() => {});
    await openDel(D.S); await tapDelete(D.S);
    assert.equal(D.S.replaced.length, 0, 'premise: the teardown waits on the sign-out');
    await flush(3_100); await flush();
    assert.equal(D.S.replaced.length, 1, '🔴 C1-SIGNOUT-HANG: an unsettled sign-out held the deletion\'s restart');
  } finally { D.S.w.close(); }
});
test('V11-RELOAD (Codex #442 #2): a reload of the link world\'s /r/{rid}/pago onto the member\'s order — the DEFERRED path (her identity resolving) — keeps the link world: no tab bar, the credit once', async () => {
  const db = { u_ana: {} }; const st = g7Store(G7_PROFILE({ promos: true }));
  const { S } = await pedidosBoot(db, { storage: st, runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2 });
  try { await shellPlaceTolerant(S); assert.equal(JSON.parse(recOf(st.getItem('capp:active_order'))).order.owner, 'u:u_ana', 'premise: Ana owns it'); } finally { S.w.close(); }
  const hold = { on: true, q: [] };
  const { S: R } = await pedidosBoot(db, { storage: st, url: 'https://app.test/r/x_pizza/pago', routing: true, noFlush: true, fbOpts: { hold }, preMount: (w) => w.sessionStorage.setItem('capp:entry', 'link') });
  try {
    await flush(); await flush(); await flush();
    assert.equal(R.q('.mk-title'), null, 'premise: the admission is held (the DEFERRED intent)');
    hold.on = false; for (const f of hold.q.splice(0)) f(); await flush(); await flush(); await flush();
    assert.equal(R.q('.mk-title') && txt(R.q('.mk-title')), 'Pedido recibido', 'premise: the deferred intent landed on her order');
    assert.equal(R.q('.tabbar'), null, '🔴 V11-RELOAD: the deferred reload lost the link world (the tab bar is back)');
    assert.deepEqual(R.qa('.credit').filter((c) => /Enviado por/.test(c.textContent)).map(txt), ['Enviado por Sherpa'], '🔴 V11-RELOAD: the credit is not drawn once after the deferred reload');
  } finally { R.w.close(); }
});

// ── V-3 (PLAN-capp-v6-gaps-r4; MOCKUP-capp-pedidos-states WuMnBqtR, owner-approved 11-27): the Pedidos history read — 1a loading (the quiet
// line in the rows' place), 1b failed with nothing else (the approved Inicio error block + «Reintentar»), 1c failed while this phone's
// active card shows (the card stays; the sand line + «Reintentar» under it). Today «loading» / «error» drew an empty list ──
test('V3-LOAD (frame 1a): while the member\'s history read is out, Pedidos shows the one line «Cargando tus pedidos…» in the rows\' place', async () => {
  const g = { r: null }, gate = new Promise((r) => { g.r = r; });
  const db = { u_ana: { 'XP-OLD1': userOrderEntry('u_ana', 'XP-OLD1', { ts: Date.UTC(2026, 9, 12, 1, 42), total: 370, status: 'delivered' }) } };
  const { S } = await pedidosBoot(db, { gate });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(txt(S.q('.olist .note.oload')), 'Cargando tus pedidos…', '🔴 V3-LOAD: no loading line while the read is out');
    assert.equal(S.q('.oempty'), null, 'never the empty state while loading');
    g.r(); await flush(); await flush(); await flush();
    assert.equal(S.q('.oload'), null, 'the line leaves with the answer');
  } finally { S.w.close(); }
});
test('V3-ERR (frame 1b): a failed history read with nothing else to show ⇒ the approved error block «No pudimos cargar tus pedidos» + «Revisá tu conexión e intentá de nuevo.» + «Reintentar», which reads again', async () => {
  const down = { on: true };
  const db = { u_ana: { 'XP-OLD1': userOrderEntry('u_ana', 'XP-OLD1', { ts: Date.UTC(2026, 9, 12, 1, 42), total: 370, status: 'delivered' }) } };
  const { S, mo } = await pedidosBoot(db, { down });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); await flush();
    const e = S.q('.scroller .empty');
    assert.ok(e, '🔴 V3-ERR: a failed read draws no error state (a blank Pedidos)');
    assert.equal(txt(e.querySelector('b')), 'No pudimos cargar tus pedidos', '🔴 V3-ERR: the heading');
    assert.equal(txt(e.querySelector('span')), 'Revisá tu conexión e intentá de nuevo.', '🔴 V3-ERR: the line');
    assert.ok(e.querySelector('svg'), 'the alert glyph');
    assert.equal(S.q('.oempty'), null, '🔴 V3-ERR: a failure shown as «Todavía no tenés pedidos»');
    down.on = false; S.click('.scroller .empty [data-act="orders-retry"]'); await flush(); await flush(); await flush();
    assert.equal(S.qa('.orows .orow').length, 1, '🔴 V3-ERR: «Reintentar» did not read again');
    assert.equal(mo.calls.filter((c) => c.down).length, 1, 'ONE failed read, then the retry');
  } finally { S.w.close(); }
});
test('V3-ERR-ACTIVE (frame 1c): the history read fails while this phone has a live order of its own ⇒ the active card STAYS, the sand line «No cargaron tus pedidos anteriores.» + «Reintentar» under it', async () => {
  const down = { on: false };
  const { S, mo } = await pedidosBoot({ u_ana: {} }, { down, runtime: { ...G7_RUNTIME, guestCardOnly: undefined }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2 });
  try {
    await shellPlaceTolerant(S);
    down.on = true;
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); await flush();
    assert.equal(S.qa('.olist .ocard.active').length, 1, '🔴 V3-ERR-ACTIVE: the phone\'s own active card is gone on a failed read');
    assert.equal(txt(S.q('.sandline.act span')), 'No cargaron tus pedidos anteriores.', '🔴 V3-ERR-ACTIVE: not the sand line under the card');
    assert.equal(S.q('.scroller .empty'), null, 'not the full error block (the card is there)');
    down.on = false; S.click('.sandline.act [data-act="orders-retry"]'); await flush(); await flush(); await flush();
    assert.equal(S.q('.sandline.act'), null, '🔴 V3-ERR-ACTIVE: «Reintentar» did not read again');
    assert.ok(mo.calls.some((c) => c.down) && mo.calls.some((c) => !c.down), 'the failed read, then the retry');
  } finally { S.w.close(); }
});

// ── V-3 (c) (MOCKUP-capp-pedidos-states frames 3 / 4 / 5, owner-approved 11-27): the GUEST's «Los de este teléfono» — this phone's snapshot of
// the orders it placed as a guest, written only by the real placement and the live tracker's OBSERVED values; never a token, PIN or phone ──
const guestRows = (st) => { const r = recOf(st.getItem('capp:guest_orders')); return r ? JSON.parse(r).rows : []; };
async function guestPlaced(storage, after) {   // a REAL guest cash placement, then the tracker stream says what `after` emits
  const { ES, made } = fakeES(); const TOKEN = 'tok_abcdefgh12';
  let numGo; const numHeld = new Promise((r) => { numGo = r; });   // the number answers only AFTER the placement's own write is read
  const readPublic = async (u) => { if (u.includes('/display_number')) await numHeld; return { ok: true, json: async () => (u.includes('/display_number') ? 47 : null) }; };
  const S = bootShell({ storage, now: { t: T0 }, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic, mountExtra: { EventSource: ES }, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: TOKEN })), geolocation: GEO_OK2 });
  let atPlace = null;
  try { await flush(); await placeShellCash(S); await flush(900); atPlace = guestRows(storage); numGo(); await flush(); made[0].emit('put', '/', trackingRecordOf(TOKEN)); await flush(); await after(made[0]); await flush(); } finally { S.w.close(); }
  return atPlace;   // the snapshot as the PLACEMENT left it — before any tracker event
}
test('V3-GUEST (frames 3 / 4): an order the guest placed finished while the app was closed ⇒ after a reload it is listed under «Los de este teléfono» (no tabs, no pill, the closing fact); its receipt is the phone\'s snapshot — the delivered copy, the placement date on the order line, «Cuándo» / «Entrega», no address card', async () => {
  const storage = memStorage();
  const atPlace = await guestPlaced(storage, async () => {});   // the app is CLOSED while the order still says «recibido»
  assert.deepEqual(atPlace.map((r) => r.last_status), ['new'], '🔴 V3-GUEST: the placement wrote the phone\'s snapshot (no tracker event needed)');
  const rows = guestRows(storage);
  assert.deepEqual([rows[0].last_status, rows[0].display_number, rows[0].type], ['new', 47, 'delivery'], 'premise: the phone last saw «recibido» (and the number)');
  assert.ok(!JSON.stringify(rows[0]).includes('tok_abcdefgh12') && !/pin|phone/i.test(Object.keys(rows[0]).join()), '🔴 V3-GUEST: no token, PIN or phone in the snapshot');
  // Codex #494 #6: it is delivered WHILE CLOSED; reopened 25 h after placement (the local record has expired, the tracking node has not)
  const reads = []; const readPublic = async (u) => { reads.push(u); return { ok: true, json: async () => (u.includes('/order_tracking/') ? { ...trackingRecordOf('tok_abcdefgh12'), status: 'delivered' } : null) }; };
  const R = bootShell({ storage, now: { t: T0 + 25 * 3600e3 }, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic });
  try {
    await flush(); R.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.deepEqual(reads.filter((u) => u.includes('/order_tracking/')), ['https://rtdb.test/order_tracking/tok_abcdefgh12.json'], '🔴 V3-GUEST: ONE bounded read of its tracking (the tracking token in the path only — no auth parameter)');
    assert.equal(guestRows(storage)[0].last_status, 'delivered', '🔴 V3-GUEST: the completion it OBSERVED while closed is the row\'s status');
    assert.equal(txt(R.q('.olist h2.gh')), 'Los de este teléfono', '🔴 V3-GUEST: the guest list (frame 3)');
    assert.equal(R.qa('.orows .orow').length, 1, '🔴 V3-GUEST: the finished order is listed after a reload');
    assert.equal(R.q('.orows .orow .x'), null, 'a plain delivered row has no exception line');
    assert.deepEqual([R.q('.otabs'), R.q('[data-act="reorder"]')], [null, null], 'no tabs, no «Volver a pedir» (member-only)');
    assert.equal(txt(R.q('.olist .onote')), 'Se guardan solo en este teléfono.', 'the closing fact (Q1)');
    R.click('.orows .orow [data-act="go-receipt"]'); await flush();
    assert.equal(txt(R.q('.mk-title')), '¡Pedido entregado!', '🔴 V3-GUEST: the receipt (frame 4)');
    assert.match(txt(R.q('.mk-num')), /^Orden #47 · \S+ \d{1,2} \S+, \d{1,2}:\d{2} [ap]\.m\.$/, '🔴 V3-GUEST: Q3 — the order line ends with the placement date');
    assert.deepEqual(R.qa('.receipt .rrow .k').map(txt).filter((k) => k === 'Cuándo' || k === 'Entrega'), ['Cuándo', 'Entrega'], '🔴 V3-GUEST: «Pago y entrega» = when + how (Q4)');
    assert.equal(R.q('.mk-card'), null, 'no address card (the snapshot holds none)');
  } finally { R.w.close(); }
});
test('V3-GUEST-HOLD (Codex #494 #6, rule 7): while the ONE bounded read is out, the row draws no «Sin seguimiento» it may have to take back; the observed completion then lands', async () => {
  const storage = memStorage();
  await guestPlaced(storage, async () => {});
  let go; const held = new Promise((r) => { go = r; });
  const readPublic = async (u) => { if (u.includes('/order_tracking/')) await held; return { ok: true, json: async () => (u.includes('/order_tracking/') ? { ...trackingRecordOf('tok_abcdefgh12'), status: 'delivered' } : null) }; };
  const R = bootShell({ storage, now: { t: T0 + 25 * 3600e3 }, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic });
  try {
    await flush(); R.click('.tabbar [data-tab="orders"]'); await flush();
    assert.equal(R.qa('.orows .orow').length, 1, 'premise: her row is listed');
    assert.equal(R.q('.orows .orow .x'), null, '🔴 V3-GUEST-HOLD: no «Sin seguimiento» while its read is out');
    go(); await flush(); await flush();
    assert.equal(guestRows(storage)[0].last_status, 'delivered', 'the observed completion');
    assert.equal(R.q('.orows .orow .x'), null, 'a plain delivered row');
  } finally { R.w.close(); }
});
test('V3-GUEST-ABORT (Codex #495 #3): its tracking read never answers ⇒ the REQUEST is aborted at 4 s, the row says «Sin seguimiento», and reopening «Pedidos» starts no second read (one attempt)', async () => {
  const storage = memStorage();
  await guestPlaced(storage, async () => {});
  // the transport: a fetch-like read that never answers on its own and REJECTS when its signal aborts (as fetch does) — it records what it saw
  const reads = [], sawAbort = []; const readPublic = (u, init) => { if (u.includes('/order_tracking/')) { const sig = init && init.signal; reads.push(sig);
    return new Promise((_, rej) => { if (sig) sig.addEventListener('abort', () => { sawAbort.push(u); const e = new Error('aborted'); e.name = 'AbortError'; rej(e); }); }); } return Promise.resolve({ ok: true, json: async () => null }); };
  const R = bootShell({ storage, now: { t: T0 + 25 * 3600e3 }, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic });
  try {
    await flush(); R.click('.tabbar [data-tab="orders"]'); await flush();
    assert.equal(reads.length, 1, 'premise: its one read is out'); assert.ok(reads[0] && reads[0].aborted === false, 'premise: with an abort signal');
    await flush(4100); await flush();
    assert.equal(reads[0].aborted, true, '🔴 V3-GUEST-ABORT: the request itself is aborted at 4 s');
    assert.deepEqual(sawAbort, ['https://rtdb.test/order_tracking/tok_abcdefgh12.json'], '🔴 V3-GUEST-ABORT: the TRANSPORT saw the abort (its request rejected)');
    assert.deepEqual(R.qa('.orows .orow .x > *').map(txt).slice(0, 1), ['Sin seguimiento'], 'unanswered ⇒ «Sin seguimiento»');
    R.click('.tabbar [data-tab="home"]'); await flush(); R.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(reads.length, 1, '🔴 V3-GUEST-ABORT: one attempt — reopening «Pedidos» starts no second read');
  } finally { R.w.close(); }
});
test('V3-GUEST-EXPIRED (frame 5, Q2): the phone last saw «en camino», then could no longer follow the order ⇒ the row says «Sin seguimiento · Iba en camino» and the receipt «Sin seguimiento» with the segbar still and the last status — never «Entregado»', async () => {
  const storage = memStorage();
  await guestPlaced(storage, async (es) => { es.emit('put', '/status', 'out_for_delivery'); });
  assert.equal(guestRows(storage)[0].last_status, 'out', 'premise: the phone OBSERVED «en camino»');
  // Codex #494 #6: the ONE bounded read finds the tracking node GONE (24 h after its terminal state) — only then «Sin seguimiento»
  const reads = []; const readPublic = async (u) => { reads.push(u); return { ok: true, json: async () => null }; };
  const R = bootShell({ storage, now: { t: T0 + 25 * 3600e3 }, runtime: { ...RUNTIME, rtdbBase: 'https://rtdb.test' }, readPublic });   // the 24 h active record is gone
  try {
    await flush(); R.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(R.q('.ocard.active'), null, 'premise: no live card');
    assert.equal(reads.filter((u) => u.includes('/order_tracking/')).length, 1, 'premise: its tracking was read once (and is gone)');
    assert.equal(guestRows(storage)[0].last_status, 'out', '🔴 V3-GUEST-EXPIRED: a gone node writes nothing (never «entregado» from an expiry)');
    assert.deepEqual(R.qa('.orows .orow .x > *').map(txt), ['Sin seguimiento', 'Iba en camino'], '🔴 V3-GUEST-EXPIRED: the exception line (Q2)');
    assert.ok(!/Entregad/.test(txt(R.q('.orows'))), '🔴 V3-GUEST-EXPIRED: never «Entregado» from an expiry');
    R.click('.orows .orow [data-act="go-receipt"]'); await flush();
    assert.equal(txt(R.q('.mk-title')), 'Sin seguimiento', '🔴 V3-GUEST-EXPIRED: the plain-ink title (frame 5)');
    assert.ok(R.q('.segbar.frozen') && !R.q('.mk-title.success') && !R.q('.mk-title.danger'), '🔴 V3-GUEST-EXPIRED: the segbar still, neither success nor danger');
    assert.match(txt(R.q('.statusrow .ssub')), /^Último estado: iba en camino · \d{1,2}:\d{2} [ap]\.m\.$/, '🔴 V3-GUEST-EXPIRED: the last observed status + when');
  } finally { R.w.close(); }
});
test('V3-GUEST-WIPE: a member signing in on the phone never sees the guest\'s list — the guest-tagged snapshot is dropped by the new stamp', async () => {
  const RT_SU = { ...RUNTIME, signup: SU_RUNTIME.signup }, st = memStorage(), fb = fakeFirebase();   // guest cash allowed, the shell's own sign-in
  const G = bootShell({ storage: st, runtime: RT_SU, apiFetch: ORDER_FETCH((b) => ({ ok: true, order_id: b.order_id, tracking_token: 'tok_abcdefgh12' })), geolocation: GEO_OK2, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } });
  try {
    await flush(); await shellPlaceTolerant(G);
    assert.equal(guestRows(st).length, 1, 'premise: the guest\'s list');
    G.click('[data-act="order-close"]'); await flush();
    await signInViaSheet(G); G.click(suHost(G).querySelector('[data-su="finish"]')); await flush(); await flush(); await flush();
    assert.ok(st.getItem('capp:member_complete'), 'premise: Ana is now the member');
    G.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(G.q('.olist h2.gh'), null, '🔴 V3-GUEST-WIPE: the member sees no guest list');
    assert.equal(guestRows(st).length, 0, '🔴 V3-GUEST-WIPE: the snapshot is gone from the device');
  } finally { G.w.close(); }
});

// ── V-3 (b) (design (A), advisor 11-28; 3a fb308456f): a member's order placed on ANOTHER device — its server card's «Ver seguimiento»
// reads the receipt ONCE (3a's REAL projector at MO3A_REF adds track_token only for her own live order); a token ⇒ a MEMORY-ONLY tracker ──
async function xdevBoot(o = {}) {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-LIVE', { ts: T0 - 10 * 60e3, status: o.status || 'preparing', ...(o.pay ? { pay: o.pay } : {}), ...(o.rid ? { rid: o.rid } : {}) });   // placed on her OTHER phone
  if (o.listStatus) db.u_ana['XP-LIVE'].status = o.listStatus;   // the list row lags the canonical order
  const { ES, made } = fakeES(), storage = g7Store(G7_PROFILE({ promos: true }));
  // o.native: Ana opted in to push on a native device whose unregister FAILS ⇒ a switch to another account is REFUSED (no restart; the
  // SDK holds the new person while S.member stays Ana — Codex #494 #1's state)
  const f = o.native ? createFakePushPlugin({ permission: 'granted', unregisterFails: () => true }) : null, srv = o.native ? pushServer3a() : null;
  const b = await pedidosBoot(db, { orders, storage, runtime: { ...(o.native ? { ...PUSH_RT, native: true } : G7_RUNTIME), rtdbBase: 'https://rtdb.test', ...(o.support ? { supportWhatsapp: '50497952893' } : {}), ...(o.rt || {}) }, mountExtra: { EventSource: ES, ...(o.extra || {}) }, ...(o.rgate ? { rgate: o.rgate } : {}), ...(o.fbOpts ? { fbOpts: o.fbOpts } : {}),
    ...(o.native ? { push: srv, preMount: (w) => { w.Capacitor = { getPlatform: () => 'android', Plugins: { PushNotifications: f.plugin } }; } } : {}) });
  if (o.native) { await optIn(b.S, srv); await flush(); }
  return { ...b, made, db, orders, storage };
}
test('V3-XDEV: her live order from another device — «Ver seguimiento» reads the receipt ONCE, opens its tracker from order_tracking/{token} through the same screen, streams its status; nothing of it is saved on this phone', async () => {
  const { S, mo, made, storage } = await xdevBoot();
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const btn = S.q('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]');
    assert.ok(btn, '🔴 V3-XDEV: the server card offers «Ver seguimiento»');
    const before = mo.calls.filter((c) => c.url.includes('order_id=')).length;
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    assert.equal(mo.calls.filter((c) => c.url.includes('order_id=')).length, before + 1, 'ONE receipt read');
    assert.equal(txt(S.q('.mk-title')), 'Tu pedido se está preparando', '🔴 V3-XDEV: its live status');
    assert.equal(S.q('[data-act="order-receipt"]').getAttribute('aria-expanded'), 'false', '🔴 V3-XDEV: its live tracker opens (the summary folded — never the past receipt)');
    const es = made.at(-1); assert.ok(es && es.url.endsWith('/order_tracking/tk_XP-LIVE.json'), `🔴 V3-XDEV: streamed from ITS token (${es && es.url})`);
    es.emit('put', '/', trackingRecordOf('tk_XP-LIVE')); es.emit('put', '/status', 'delivered'); await flush();
    assert.equal(txt(S.q('.mk-title')), '¡Pedido entregado!', '🔴 V3-XDEV: the stream drives it');
    const vals = []; for (let i = 0; i < storage.length; i++) vals.push(String(storage.getItem(storage.key(i))));
    assert.ok(!vals.some((v) => v.includes('tk_XP-LIVE')), '🔴 V3-XDEV: the token is never stored (memory-only)');
  } finally { S.w.close(); }
});
test('V3-XDEV-FINAL: the list still says «preparando» but the order went final ⇒ no token in the receipt ⇒ the RECEIPT opens (never a tracker) and the list refreshes', async () => {
  const { S, mo, made } = await xdevBoot({ status: 'delivered', listStatus: 'preparing' });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const lists = mo.calls.filter((c) => !c.url.includes('order_id=')).length;
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    assert.equal(made.length, 0, '🔴 V3-XDEV-FINAL: no tracker stream without a live token');
    assert.equal(S.q('[data-act="order-receipt"]').getAttribute('aria-expanded'), 'true', '🔴 V3-XDEV-FINAL: the receipt opens instead (its summary open)');
    assert.equal(txt(S.q('.mk-title')), '¡Pedido entregado!', '🔴 V3-XDEV-FINAL: its final status');
    assert.ok(mo.calls.filter((c) => !c.url.includes('order_id=')).length > lists, '🔴 V3-XDEV-FINAL: the list re-read');
  } finally { S.w.close(); }
});
test('V3-XDEV-SWITCH: a sign-out while the receipt read is out ⇒ its answer is dropped — no tracker, no stream, Pedidos is not left for her order', async () => {
  let go; const held = new Promise((r) => { go = r; });
  const { S, fb, made } = await xdevBoot({ rgate: () => held });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush();
    await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
    go(); await flush(); await flush(); await flush();
    assert.equal(made.length, 0, '🔴 V3-XDEV-SWITCH: a late answer opens no stream');
    assert.equal(S.q('.mk-title'), null, '🔴 V3-XDEV-SWITCH: no tracker for the next person');
  } finally { S.w.close(); }
});
// ── Codex #494 (V-3 round 1) ──
test('V3-XDEV-WITHHELD (Codex #495 #1, P1): the SDK switches to Bob but its callback is WITHHELD (the shell still thinks Ana) ⇒ her receipt answer opens nothing, and an open tracker ends at its next update', async () => {
  { let go; const held = new Promise((r) => { go = r; }); const gate = { on: false, q: [] };
    const { S, fb, made } = await xdevBoot({ rgate: () => held, fbOpts: { notifyGate: gate } });
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush();
      gate.on = true; await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob')); await flush();
      assert.deepEqual([S.ui.state.member && S.ui.state.member.uid, fb.user], ['u_ana', 'u_bob'], 'premise: the shell has not heard (the SDK holds Bob)');
      go(); await flush(); await flush(); await flush();
      assert.equal(made.length, 0, '🔴 V3-XDEV-WITHHELD: her answer opens no stream while the SDK holds Bob');
      assert.notEqual(S.ui.state.tab, 'xorder', '🔴 V3-XDEV-WITHHELD: no tracker of hers');
    } finally { S.w.close(); } }
  { const gate = { on: false, q: [] }; const { S, fb, made } = await xdevBoot({ fbOpts: { notifyGate: gate } });
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
      const es = made.at(-1); assert.ok(es && !es.closed && S.ui.state.tab === 'xorder', 'premise: her tracker streams');
      gate.on = true; await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob')); await flush();
      es.emit('put', '/', trackingRecordOf('tk_XP-LIVE')); await flush();
      assert.ok(es.closed, '🔴 V3-XDEV-WITHHELD: the stream checks the SDK\'s user at its update ⇒ closed');
      assert.notEqual(S.ui.state.tab, 'xorder', '🔴 V3-XDEV-WITHHELD: her tracker is gone');
    } finally { S.w.close(); } }
  // Codex #531 A: an update that draws nothing (put / null) reaches neither a render nor the device store — the stream's own test closes it
  { const gate = { on: false, q: [] }; const { S, fb, made } = await xdevBoot({ fbOpts: { notifyGate: gate } });
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
      const es = made.at(-1); assert.ok(es && !es.closed && S.ui.state.tab === 'xorder', 'premise: her tracker streams');
      gate.on = true; await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob')); await flush();
      es.emit('put', '/', null); await flush();
      assert.ok(es.closed, '🔴 V3-XDEV-WITHHELD: an update that draws nothing still closes her stream');
    } finally { S.w.close(); } }
});
test('V3-XDEV-CARD (Codex #494 #2): a CARD order from another device — the tracker says «Tarjeta», never «Efectivo al entregar»', async () => {
  const { S } = await xdevBoot({ pay: 'online' });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    assert.equal(S.ui.state.tab, 'xorder', 'premise: its tracker');
    const rows = S.qa('.rrow').map((r) => [txt(r.querySelector('.k')), txt(r.lastElementChild)]), pay = rows.find((r) => r[0] === 'Pago');
    assert.deepEqual(pay, ['Pago', 'Tarjeta'], `🔴 V3-XDEV-CARD: the tender is the receipt's (${JSON.stringify(rows)})`);
    assert.ok(!rows.some((r) => /Efectivo|Se cobra/.test(r[1])), `🔴 V3-XDEV-CARD: no cash line and no payment status it cannot know (${JSON.stringify(rows)})`);
  } finally { S.w.close(); }
});
test('V3-XDEV-PRELIVE (Codex #494 #3 + MOCKUP-capp-payment-pending): every server PRE-LIVE state — never a done receipt; scheduled and releasing read «Pedido programado» with no tracker; pending_payment reads «Confirmando tu pago» + «No hace falta pagar de nuevo.» with «Ver detalle»', async () => {
  for (const st of ['pending_payment', 'scheduled', 'releasing']) {
    const { S } = await xdevBoot({ status: st });
    try {
      S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
      const card = S.q('.ocard.active'); assert.ok(card, `premise: ${st} is an active row`);
      const btn = S.q('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]');
      if (st === 'pending_payment') {
        assert.deepEqual([txt(card.querySelector('.st')), txt(card.querySelector('.note.under')), btn && txt(btn)], ['Confirmando tu pago', 'No hace falta pagar de nuevo.', 'Ver detalle'], '🔴 PAYPEND-ROW: the approved line, note and «Ver detalle»');
        assert.ok(!/preparando|pagado|entregad|recogid/i.test(txt(card)), '🔴 PAYPEND-ROW: never «preparando», «pagado» or done');
      } else {
        assert.equal(btn, null, `🔴 V3-XDEV-PRELIVE: ${st} has no tracker to open`);
        assert.ok(/Pedido programado/.test(txt(card)), `🔴 V3-XDEV-PRELIVE: ${st}'s status line`);
      }
      assert.ok(!/entregad|recogid/i.test(txt(card)), `🔴 V3-XDEV-PRELIVE: ${st} is never shown as done`);
      S.ui.nav.go({ name: 'receipt', oid: 'XP-LIVE' }); await flush(); await flush();
      assert.ok(!/¡Pedido entregado!|¡Pedido recogido!/.test(txt(S.q('#app'))), `🔴 V3-XDEV-PRELIVE: ${st} never opens a done receipt`);
    } finally { S.w.close(); }
  }
});
test('PAYPEND-DETAIL (MOCKUP-capp-payment-pending, owner Q1 B): «Ver detalle» reads its receipt ONCE and opens the order screen in its WAITING state — «Confirmando tu pago», the bar unlit, the bank sentence, «Tarjeta · en confirmación», no «Hacer otro pedido», no stream, never a done claim', async () => {
  const { S, mo, made } = await xdevBoot({ status: 'pending_payment', pay: 'online' });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const before = mo.calls.filter((c) => c.url.includes('order_id=')).length;
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    assert.equal(mo.calls.filter((c) => c.url.includes('order_id=')).length, before + 1, 'ONE receipt read');
    assert.equal(S.ui.state.tab, 'xorder', '🔴 PAYPEND-DETAIL: «Ver detalle» opens the order screen (its waiting state)');
    assert.equal(txt(S.q('.mk-title')), 'Confirmando tu pago', '🔴 PAYPEND-DETAIL: the waiting title');
    assert.equal(S.qa('.segbar .sg.done, .segbar .sg.active').length, 0, '🔴 PAYPEND-DETAIL: nothing lit on the bar');
    assert.ok(/Estamos confirmando tu pago con tu banco\. No hace falta pagar de nuevo\./.test(txt(S.q('.mk-sheet'))), '🔴 PAYPEND-DETAIL: the approved sentence');
    const rows = S.qa('.rrow').map((r) => [txt(r.querySelector('.k')), txt(r.lastElementChild)]);
    assert.deepEqual(rows.find((r) => r[0] === 'Pago'), ['Pago', 'Tarjeta · en confirmación'], '🔴 PAYPEND-DETAIL: the card, unconfirmed');
    assert.equal(S.q('[data-act="order-again"]'), null, '🔴 PAYPEND-DETAIL: no «Hacer otro pedido» while the first is unresolved');
    assert.ok(!/preparando|Pagado|entregad|recogid|Confirmado/i.test(txt(S.q('.mk-sheet'))), '🔴 PAYPEND-DETAIL: never preparing, paid or done');
    assert.equal(made.length, 0, '🔴 PAYPEND-DETAIL: no tracking stream (there is no tracking yet)');
    S.click('[data-act="order-close"]'); await flush();
    assert.equal(S.ui.state.tab, 'orders', 'its close ⇒ «Pedidos»');
  } finally { S.w.close(); }
});
// Codex #505 P1 / #506: the waiting view has no stream ⇒ the identity test runs at RENDER and at every ACTION — two fresh scenarios so each
// guard is proven on its own (an action first would drop the view before any render)
async function paypendWithheld() {
  const gate = { on: false, q: [] };
  const b = await xdevBoot({ status: 'pending_payment', pay: 'online', support: true, fbOpts: { notifyGate: gate } });
  const { S, fb } = b;
  S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
  S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
  assert.equal(txt(S.q('.mk-title')), 'Confirmando tu pago', 'premise: her waiting view');
  assert.ok(S.q('[data-act="order-help"]'), 'premise: «Ayuda» is offered (the runtime carries the support number)');
  gate.on = true; await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob'));
  assert.deepEqual([S.ui.state.member && S.ui.state.member.uid, fb.user], ['u_ana', 'u_bob'], 'premise: the shell has not heard (the SDK holds Bob)');
  return b;
}
test('PAYPEND-WITHHELD render (Codex #505 P1): a withheld switch to Bob, then a RENDER (no action) ⇒ the waiting view is dropped and nothing of hers is drawn', async () => {
  const { S } = await paypendWithheld();
  try {
    S.ui.render(); await flush(); await flush();
    assert.notEqual(S.ui.state.tab, 'xorder', '🔴 PAYPEND-WITHHELD: the waiting view is gone');
    assert.ok(!/Col\. Palmira|casa azul|Margherita|Confirmando tu pago/.test(txt(S.q('#app'))), '🔴 PAYPEND-WITHHELD: nothing of hers is drawn under Bob\'s session');
  } finally { S.w.close(); }
});
test('PAYPEND-WITHHELD action (Codex #505 P1): a withheld switch to Bob, then her «Ayuda» BEFORE any render ⇒ refused — no help sheet of her order', async () => {
  const { S } = await paypendWithheld();
  try {
    S.click('[data-act="order-help"]'); await flush();
    assert.equal(S.q('.helpsheet'), null, '🔴 PAYPEND-WITHHELD: an action of hers is refused (no help sheet of her order)');
    assert.notEqual(S.ui.state.tab, 'xorder', 'and the view is dropped');
  } finally { S.w.close(); }
});
test('PAYPEND-UNPRICED (Codex #505 P2): a receipt with no priced lines ⇒ the waiting view leaves unknown amounts blank — never «L 0»', async () => {
  const { S } = await xdevBoot({ status: 'pending_payment', pay: 'online', rid: 'la_musa' });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const b = S.q('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); assert.ok(b, 'premise: her pending card');
    S.click(b); await flush(); await flush(); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Confirmando tu pago', 'premise: the waiting view');
    const amounts = S.qa('.mk-sheet .rrow > span:last-child').map(txt);
    assert.ok(!amounts.includes('L 0'), `🔴 PAYPEND-UNPRICED: an unknown amount is blank, never «L 0» (${JSON.stringify(amounts)})`);
  } finally { S.w.close(); }
});
test('V3-XDEV-AUTH-INTERLEAVE (Codex #518, v3x-r2-02): her tracker is open; Ana→Bob (refused) and Bob→Ana land back to back BEFORE any render ⇒ the auth change ended her view at the Bob moment (stream closed) — the return to Ana never revives it', async () => {
  const { S, fb, made } = await xdevBoot({ native: true });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    const es = made.at(-1); assert.ok(es && !es.closed && S.ui.state.tab === 'xorder', 'premise: her tracker streams');
    const { authMod } = await fb.loadSdk();
    authMod.signInWithCustomToken(null, 'ct:u_bob'); authMod.signInWithCustomToken(null, 'ct:u_ana');   // both before any render
    await flush(); await flush(4000);
    assert.equal(fb.user, 'u_ana', 'premise: the SDK is Ana again');
    assert.ok(es.closed, '🔴 V3-XDEV-AUTH-INTERLEAVE: the auth change closed her stream at the Bob moment');
    assert.notEqual(S.ui.state.tab, 'xorder', '🔴 V3-XDEV-AUTH-INTERLEAVE: her view is not revived');
  } finally { S.w.close(); }
});
test('V3-XDEV-NULLPUT (Codex #518, v3x-r2-09): her tracker is open, the SDK switches to Bob (callback withheld), then the stream puts null ⇒ the update itself ends her view (an update that draws nothing still checks the identity)', async () => {
  const gate = { on: false, q: [] }; const { S, fb, made } = await xdevBoot({ fbOpts: { notifyGate: gate } });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    const es = made.at(-1); assert.ok(es && !es.closed, 'premise: her tracker streams');
    gate.on = true; await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob'));
    es.emit('put', '/', null); await flush(); await flush();
    assert.ok(es.closed, '🔴 V3-XDEV-NULLPUT: the update closed her stream');
    assert.notEqual(S.ui.state.tab, 'xorder', '🔴 V3-XDEV-NULLPUT: her view is gone');
  } finally { S.w.close(); }
});
// Codex #518: an OPEN help sheet of her cross-device order is bound to that view — two fresh scenarios (render-only / action-only)
async function xdevHelpOpen() {
  const gate = { on: false, q: [] }, opened = [];
  const b = await xdevBoot({ support: true, fbOpts: { notifyGate: gate } }); const { S, fb } = b;
  S.w.open = (u) => { opened.push(u); return null; };
  S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
  S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
  S.click('[data-act="order-help"]'); await flush();
  assert.ok(S.q('#layer .helpsheet'), 'premise: her help sheet is open');
  gate.on = true; await fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob'));
  return { ...b, opened };
}
test('V3-XDEV-HELP action (Codex #518): her help sheet is open, a withheld switch to Bob, then «Escribinos por WhatsApp» BEFORE any render ⇒ refused — nothing of her order is opened', async () => {
  const { S, opened } = await xdevHelpOpen();
  try {
    S.click('#layer [data-act="help-wa"]'); await flush();
    assert.deepEqual(opened, [], '🔴 V3-XDEV-HELP: her help link is never opened under Bob\'s session');
  } finally { S.w.close(); }
});
// ── Codex #519 / #523 → OWNER 11-29 «Reload right away» (his 11-24 rule: one browser = one person): the moment ANY check sees a MIXED
// identity (the SDK's user NOW ≠ the applied member) the page ends — sealed (no member record lands), her memory gone, her records wiped,
// a hard reload at the root; a pending push invalidation stays OWED for the next boot. One rig: Ana's real orders, the switch to Bob with
// its callback WITHHELD (the shell has not heard), every member write after that moment recorded on the device itself ──
const armWrites = (st) => { const log = []; let on = false; const set = st.setItem; st.setItem = (k, v) => { if (on) log.push(String(k)); return set(k, v); };
  return { arm: () => { on = true; }, wrote: (rx) => log.filter((k) => rx.test(k)) }; };
async function mixWithhold(b, gate) { gate.on = true; await b.fb.loadSdk().then(({ authMod }) => authMod.signInWithCustomToken(null, 'ct:u_bob'));
  assert.deepEqual([b.S.ui.state.member && b.S.ui.state.member.uid, b.fb.user], ['u_ana', 'u_bob'], 'premise: the shell has not heard (the SDK holds Bob)'); }
async function mixBoot() {
  const db = {}, orders = {}, rate = ratingServer(), gate = { on: false, q: [] }, opened = [], st = g7Store(G7_PROFILE({ promos: true }));
  placeReal(db, orders, 'u_ana', 'XP-V1', { ts: T0 - 3600e3, display_number: 61 });
  placeReal(db, orders, 'u_ana', 'XP-ACT', { ts: T0 - 10 * 60e3, status: 'preparing', display_number: 62 });
  const marg = String(PROV.x_pizza.envelope.menu.dishes.find((d) => d.name === 'Margherita').dish_id);
  rate.own('XP-V1', 'u_ana', [marg]); rate.fulfil('XP-V1', T0 - 3600e3);
  const w = armWrites(st);
  const b = await pedidosBoot(db, { orders, rate, storage: st, contextFor: AGAIN_CTX, runtime: RATE_RT({ supportWhatsapp: '50497952893' }), fbOpts: { notifyGate: gate } });
  b.S.w.open = (u) => { opened.push(u); return null; };
  const withhold = async () => { w.arm(); await mixWithhold(b, gate); };
  const toOrders = async () => { b.S.click('.tabbar [data-tab="orders"]'); await flush(); await flush(); await until(() => b.S.q('.orow [data-oid="XP-V1"]'), 6000); await flush(300); };
  return { ...b, st, rate, opened, w, withhold, toOrders };
}
const hersShown = (S) => /Orden #6[12]|Margherita|Col\. (?:Palmira|Trejo)|Trabajo|Casa ·|Ana /.test(txt(S.q('#app')) + txt(S.q('#layer')));
const reloadedOnce = (S, m) => assert.equal(S.replaced.length, 1, `🔴 MIX-RELOAD: ${m} — the page reloads at once`);
test('MIX-RELOAD render (Codex #519 / #523 #2): Pedidos shows her orders; a withheld switch to Bob, then a RENDER ⇒ the page reloads — nothing of hers drawn, no neutral Cuenta built from her view', async () => {
  const { S, toOrders, withhold } = await mixBoot();
  try {
    await toOrders(); assert.ok(hersShown(S), 'premise: her orders are on screen');
    await withhold(); S.ui.render(); await flush(); await flush();
    reloadedOnce(S, 'the render saw the mixed identity');
    assert.ok(!hersShown(S), '🔴 MIX-RELOAD: nothing of hers is drawn');
  } finally { S.w.close(); }
});
test('MIX-RELOAD store (Codex #523 #1): a store is mounted; a withheld switch, then «+» in the store ⇒ her cart is never written, the page reloads', async () => {
  const { S, w, withhold } = await mixBoot();
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    await until(() => S.qa('.qty-add-btn[data-act="inc"]').some((x) => !x.disabled), 6000);
    await withhold(); S.click(S.qa('.qty-add-btn[data-act="inc"]').find((x) => !x.disabled)); await flush(); await flush();
    assert.deepEqual(w.wrote(/:cart$/), [], '🔴 MIX-RELOAD: her cart is never written under another identity');
    reloadedOnce(S, 'the store\'s write saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD rating pending (Codex #523 #3): the next open\'s «Valorar» nudge has its read out; a withheld switch, then the read lands (no render between) ⇒ no sheet of hers, the page reloads', async () => {
  // the in-flight window is the nudge's (a Pedidos «Valorar» is drawn only once its read has landed)
  const st = g7Store(G7_PROFILE({ promos: true })), rate = ratingServer(), gate = { on: false, q: [] };
  const A = await memberDelivered({ storage: st, rate }); A.S.w.close();
  const rel = rate.holdNext(), before = rate.calls.filter((c) => c.path === 'getMyRating').length;
  const b = await pedidosBoot({}, { runtime: RATE_RT(), rate, storage: st, fbOpts: { notifyGate: gate } }), { S } = b;
  try {
    await until(() => rate.calls.filter((c) => c.path === 'getMyRating').length > before, 6000);
    assert.equal(S.q('#layer .rate'), null, 'premise: the nudge waits on its read');
    await mixWithhold(b, gate); rel(); await flush(); await flush(); await flush(400);
    assert.equal(S.q('#layer .rate'), null, '🔴 MIX-RELOAD: her rating sheet never opens under another identity');
    reloadedOnce(S, 'the late sheet saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD typing (Codex #523 #6 / #531 B; mx-04): her rating sheet is open; a withheld switch, then typing and nothing else ⇒ her comment unchanged, the page reloads', async () => {
  const { S, toOrders, withhold } = await mixBoot();
  try {
    await toOrders(); S.click('.orow [data-act="rate-open"][data-oid="XP-V1"]'); await until(() => S.q('#rate-comment'), 6000);
    await withhold(); S.w.requestAnimationFrame = () => 0;   // no frame (a later render would clean up and mask the typing)
    const ta = S.q('#rate-comment'); ta.value = 'Muy rica'; ta.dispatchEvent(new S.w.Event('input', { bubbles: true })); await flush();
    assert.ok(!S.ui.state.rate || S.ui.state.rate.value.comment !== 'Muy rica', '🔴 MIX-RELOAD: her comment is not changed under another identity');
    reloadedOnce(S, 'the typing saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD Escape (Codex #523 #6 / #531 B; mx-05): her help sheet is open; a withheld switch, then Escape and nothing else ⇒ the page reloads (the key never acts for her)', async () => {
  const { S, toOrders, withhold } = await mixBoot();
  try {
    await toOrders(); S.click('.ocard.active [data-act="orders-help"]'); await flush(); assert.ok(S.q('#layer .helpsheet'), 'premise: her help sheet');
    await withhold(); S.w.requestAnimationFrame = () => 0;
    S.w.document.dispatchEvent(new S.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await flush();
    reloadedOnce(S, 'the key saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD store mount (Codex #531 B; mx-06): a withheld switch, then a navigation to a store ⇒ no store mounts with her applied, the page reloads', async () => {
  const { S, withhold } = await mixBoot();
  try {
    S.click('.tabbar [data-tab="home"]'); await flush(); await withhold();
    S.ui.nav.go({ name: 'store', rid: 'x_pizza', dish: null }); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 MIX-RELOAD: no store mounts under a mixed identity');
    reloadedOnce(S, 'the navigation saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD card help (Codex #519 surface 1): her active card\'s «Ayuda» sheet; a withheld switch, then «Escribinos por WhatsApp» ⇒ never opened, the page reloads', async () => {
  const { S, opened, toOrders, withhold } = await mixBoot();
  try {
    await toOrders(); S.click('.ocard.active [data-act="orders-help"]'); await flush(); assert.ok(S.q('#layer .helpsheet'), 'premise: her help sheet');
    await withhold(); S.click('#layer [data-act="help-wa"]'); await flush();
    assert.deepEqual(opened, [], '🔴 MIX-RELOAD: no action of hers under another identity');
    reloadedOnce(S, 'the tap saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD receipt link (Codex #519 surface 2): a withheld switch, then a link / push tap to her receipt ⇒ never opened, the page reloads', async () => {
  const { S, toOrders, withhold } = await mixBoot();
  try {
    await toOrders(); await withhold();
    S.ui.nav.go({ name: 'receipt', oid: 'XP-V1' }); await flush(); await flush();
    assert.notEqual(S.ui.state.tab, 'receipt', '🔴 MIX-RELOAD: her receipt never opens under another identity'); assert.ok(!hersShown(S), 'nothing of hers');
    reloadedOnce(S, 'the navigation saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD reorder (Codex #519 surface 4): a withheld switch, then «Volver a pedir» on her order ⇒ nothing loaded, no store, the page reloads', async () => {
  const { S, toOrders, withhold } = await mixBoot();
  try {
    await toOrders(); await withhold(); S.click('.orow [data-act="reorder"][data-oid="XP-V1"]'); await flush(); await flush(); await flush();
    assert.equal(S.ui.store(), null, '🔴 MIX-RELOAD: her order is never loaded under another identity');
    reloadedOnce(S, 'the tap saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD push late (Codex #523 #4): her Pedidos opt-in answer is out; a withheld switch, a render, then the answer lands ⇒ no live token of hers acknowledged, the phone\'s unregister ran, the invalidation owed for the next boot, the page reloaded', async () => {
  const gate = { on: false, q: [] }, st = g7Store(G7_PROFILE({ promos: true }));
  const b = await pushBoot({ fake: { permission: 'granted' }, storage: st, fbOpts: { notifyGate: gate } }), { S, f, srv } = b;
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    const rel = srv.holdNext('registerCustomerPushToken');
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.calls.some((c) => c.name === 'registerCustomerPushToken'), 6000); await flush();
    await mixWithhold(b, gate); S.ui.render(); await flush();
    rel(); await flush(); await flush(); await flush(4000); await flush();
    const rec = JSON.parse(st.getItem('capp:push:v1') || '{}');
    assert.ok(!(rec.token && rec.owner === 'u_ana'), '🔴 MIX-RELOAD: no live token of hers survives the switch');
    assert.ok(f.of('unregister').length >= 1, '🔴 MIX-RELOAD: the phone\'s invalidation was started');
    assert.ok((rec.pending || []).some((x) => x.owner === 'u_ana'), 'her token is held for the next boot\'s server step');
    reloadedOnce(S, 'the render saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD store pick (Codex #523 / #531 E; r3-b-05 / r3-rs-29): the store\'s «Entregar en» sheet is open over its checkout; the SDK turns Bob\'s AFTER the tap passed as Ana, before the token is sampled ⇒ no useMyAddress under Bob\'s token, the page leaves', async () => {
  // the tap's checks pass (not mixed yet); the switch lands in the adapter's await, before it reads the SDK's user: only the owned accessor stands between the pick and Bob's token
  const b = await seedCheckout(), { S, addr, ui, fb } = b;
  try {
    S.click('[data-act="co-addr"]'); await flush();
    assert.equal(ui.state.layerKind, 'addrpick', 'premise: the store\'s «Entregar en» sheet is open');
    const n0 = addr.calls.length;
    S.w.requestAnimationFrame = () => 0;   // no frame between the tap and the token read (the adapter answers within microtasks; a frame is 16 ms)
    S.click(`#layer [data-act="addr-use"][data-id="${AID.trabajo}"]`); fb.flip('u_bob'); await flush(); await flush(); await flush(400);
    assert.ok(!addr.calls.slice(n0).some((c) => c.ep === 'useMyAddress' && c.who === 'u_bob'), '🔴 MIX-RELOAD: her pick never writes under Bob\'s token');
    reloadedOnce(S, 'the pick\'s token read named Bob');
  } finally { S.w.close(); }
});
test('MIX-RELOAD push live (Codex #523 #4; mx-09): her Pedidos opt-in is registered and live; a withheld switch, then a render ⇒ the reload hands her token to forget — the phone\'s unregister ran, no live token of hers left', async () => {
  // the in-flight case is «push late»; this is the live one: only the mixed exit's forget can start the phone's invalidation (the auth hook is withheld)
  const gate = { on: false, q: [] }, st = g7Store(G7_PROFILE({ promos: true }));
  const b = await pushBoot({ fake: { permission: 'granted' }, storage: st, fbOpts: { notifyGate: gate } }), { S, f, srv } = b;
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); S.click('[data-act="notifs-back"]'); await flush();
    const r0 = JSON.parse(st.getItem('capp:push:v1') || '{}');
    assert.ok(r0.token && r0.owner === 'u_ana', 'premise: her token is registered and live');
    const u0 = f.of('unregister').length;
    await mixWithhold(b, gate); S.ui.render(); await flush(); await flush(); await flush(400);
    assert.ok(f.of('unregister').length > u0, '🔴 MIX-RELOAD: the live token\'s phone invalidation was started');
    const rec = JSON.parse(st.getItem('capp:push:v1') || '{}');
    assert.ok(!(rec.token && rec.owner === 'u_ana'), '🔴 MIX-RELOAD: no live token of hers is left on the device');
    reloadedOnce(S, 'the render saw the mixed identity');
  } finally { S.w.close(); }
});
test('MIX-RELOAD supersedes (Codex #531 P1-1): the auth callback\'s switch waits on a HUNG phone unregister; a render sees Bob ⇒ the page reloads at once (never after the 3 s bound), and the superseded leave does nothing more', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage: st });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); S.click('[data-act="notifs-back"]'); await flush();
    f.plugin.unregister = () => new Promise(() => {});   // the phone's invalidation hangs
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();
    assert.ok(S.q('#swap'), 'premise: her switch leave is under way (the cover)');
    S.ui.render(); await flush();
    assert.equal(S.replaced.length, 1, '🔴 MIX-RELOAD: the mixed exit supersedes the pending leave — the page reloads at once');
    assert.equal(S.ui.state.member, null, '🔴 MIX-RELOAD: her memory goes at once');
    await flush(3500); await flush();
    assert.equal(S.replaced.length, 1, '🔴 MIX-RELOAD: the superseded leave never reloads again');
    assert.ok(S.q('#swap'), '🔴 MIX-RELOAD: the superseded leave never lifts the cover');
  } finally { S.w.close(); }
});
test('MIX-RELOAD refused switch (Codex #531 C; mx-08): the switch\'s phone unregister FAILS while the SDK holds Bob, and no frame is drawn ⇒ the refusal itself reloads at once (never her screen without the cover)', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage: st });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); S.click('[data-act="notifs-back"]'); await flush();
    await flush(400);   // Cuenta's idle legal read settles first (its answer renders directly — that render alone would reload)
    f.plugin.unregister = async () => { throw new Error('fcm down'); };
    S.w.requestAnimationFrame = () => 0;   // no frame is drawn from here (a busy or hidden page)
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush(); await flush(400);
    assert.ok(S.q('#swap'), '🔴 MIX-RELOAD: the refused switch keeps the cover');
    reloadedOnce(S, 'the refused switch left the SDK on Bob');
  } finally { S.w.close(); }
});
test('REFUSED-NOT-MIXED (Codex #531 C): the switch\'s phone unregister fails, but the SDK is back on HER before the refusal lands ⇒ not mixed: no reload, she stays, the cover lifts', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage: st });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); S.click('[data-act="notifs-back"]'); await flush();
    let fail = null; f.plugin.unregister = () => new Promise((_, rej) => { fail = () => rej(new Error('fcm down')); });
    const frames = []; S.w.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };   // nothing drawn while the SDK is Bob's
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush();
    assert.ok(fail && S.q('#swap'), 'premise: her switch leave waits on the phone');
    fb.flip('u_ana'); fail(); await flush(); await flush();
    for (const fn of frames.splice(0)) fn(0); await flush(400);
    assert.equal(S.replaced.length, 0, '🔴 REFUSED-NOT-MIXED: a refusal with the SDK back on her never reloads');
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'she stays the member');
    assert.equal(S.q('#swap'), null, 'the cover lifts');
  } finally { S.w.close(); }
});
// Codex #531 P1-2: ONE rule at admission — a DIFFERENT member is never admitted while a previous member's phone invalidation is owed
async function owedAna(st) {   // session 1: Ana opts in; the phone's AND the server's unregister fail, so her sign-out is refused ⇒ owed { owner: u_ana }, her registration live
  const { S, f, srv } = await pushBoot({ fake: { permission: 'granted' }, storage: st, srv: pushServer3a({ failUnreg: () => true }) });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); S.click('[data-act="notifs-back"]'); await flush();
    f.plugin.unregister = async () => { throw new Error('fcm down'); };
    S.click('[data-act="signout"]'); await flush(); await flush(); await flush(4000); await flush();
    const rec = JSON.parse(st.getItem('capp:push:v1'));
    assert.ok(rec.owed && rec.owed.owner === 'u_ana' && S.replaced.length === 0, 'premise: her sign-out was refused, her invalidation owed');
    assert.ok(rec.pending.some((p) => p.owner === 'u_ana' && p.server !== true), 'premise: her server registration is still owed');
  } finally { S.w.close(); }
}
// Codex #549 (idm-03): the refused switch's push exit cleared her Notificaciones state (pushPrefs / pushReady) under the cover ⇒ the refusal repaints
test('REFUSED-REPAINT (Codex #549; idm-03): Notificaciones open, her Pedidos on; the switch\'s phone unregister waits, the SDK is back on her when it fails ⇒ the cover lifts AND the screen is redrawn (the switch is no longer shown on and enabled)', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' }, storage: st });
  try {
    S.click('.tabbar [data-tab="account"]'); await flush(); S.click('[data-act="sub-notifs"]'); await flush();
    S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); await flush(400);
    const sw = () => S.q('.switch[data-k="pedidos"]');
    assert.ok(sw() && sw().getAttribute('aria-checked') === 'true' && sw().getAttribute('aria-disabled') === null, 'premise: Notificaciones shows her Pedidos on and enabled');
    let fail = null; f.plugin.unregister = () => new Promise((_, rej) => { fail = () => rej(new Error('fcm down')); });
    const frames = []; S.w.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };   // a frame drawn while the SDK is Bob's would reload (#531 P1-1)
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush(); await flush();
    assert.ok(fail && S.q('#swap'), 'premise: her switch leave waits on the phone');
    frames.splice(0); fb.flip('u_ana'); fail(); await flush(); await flush();
    assert.equal(S.q('#swap'), null, 'premise: the refusal lifted the cover (the SDK is hers: not mixed)');
    for (const fn of frames.splice(0)) fn(0); await flush();
    assert.ok(!(sw() && sw().getAttribute('aria-checked') === 'true' && sw().getAttribute('aria-disabled') === null), '🔴 REFUSED-REPAINT: the refusal never redrew her Notificaciones (still shown on and enabled)');
    assert.equal(S.replaced.length, 0, 'no reload (not mixed)');
  } finally { S.w.close(); }
});
test('BOOT-OWED other (Codex #531 P1-2): her phone invalidation is owed; the next boot restores BOB ⇒ he is not admitted (the restart cover) until the phone\'s unregister succeeds — then admitted, nothing owed', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); await owedAna(st);
  st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));
  DA.rememberProfile(st, { uid: 'u_bob', name: 'Bob Ruiz', phone: '+50495551234', email: 'bob.ruiz@gmail.com', promos: false });
  let fail = true;
  const b = await pushBoot({ fake: { permission: 'granted', unregisterFails: () => fail }, storage: st, fbOpts: { persisted: 'u_bob' }, db: { u_bob: {} } })
    .catch((e) => { if (/not quiet/.test(e && e.message)) return null; throw e; });   // the boot's own drain: a timer re-arming at the same instant
  assert.ok(b, '🔴 BOOT-OWED: the held boot retries on its backoff (never a hot retry loop on the phone)');
  const { S, f } = b;
  try {
    await flush(); await flush(400);
    assert.ok(f.of('unregister').length >= 1, 'premise: the boot retried her phone invalidation (it failed)');
    assert.ok(!S.ui.state.member, '🔴 BOOT-OWED: Bob is never admitted while her phone invalidation is owed');
    assert.ok(S.q('#swap'), '🔴 BOOT-OWED: the restart cover stays while it is owed');
    fail = false; await flush(2500); await flush(); await flush();
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_bob', '🔴 BOOT-OWED: admitted once the phone\'s step succeeded');
    assert.equal(S.q('#swap'), null, 'the cover lifts');
    assert.ok(!JSON.parse(st.getItem('capp:push:v1')).owed, 'nothing owed');
  } finally { S.w.close(); }
});
test('BOOT-OWED same (Codex #531 P1-2): her phone invalidation is owed; the next boot restores HER ⇒ she resumes at once (the debt retried in the background)', async () => {
  const st = g7Store(G7_PROFILE({ promos: true })); await owedAna(st);
  const { S } = await pushBoot({ fake: { permission: 'granted', unregisterFails: () => true }, storage: st, srv: pushServer3a({ failUnreg: () => true }) });   // both halves still owed: only HER debt
  try {
    await flush(); await flush(400);
    assert.ok(JSON.parse(st.getItem('capp:push:v1')).pending.some((p) => p.owner === 'u_ana' && p.server !== true), 'premise: her server half is still owed');
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', '🔴 BOOT-OWED: the same member is never held');
    assert.equal(S.q('#swap'), null, 'no cover');
  } finally { S.w.close(); }
});
// Codex #534 #1: a sign-out's SDK step is scoped to the member who asked — an exit superseded meanwhile never signs the NEXT user out
const optInPedidos = async (S, srv) => {
  await toCuenta(S); S.click('[data-act="sub-notifs"]'); await flush();
  S.click('.switch[data-k="pedidos"]'); await until(() => srv.tokens() === 1); S.click('[data-act="notifs-back"]'); await flush(); await flush(400);
};
test('SIGNOUT-SCOPED (Codex #534 #1): her sign-out waits on the phone; the SDK turns Bob\'s and a render reloads (the mixed exit); then the phone answers ⇒ the obsolete sign-out never signs BOB out', async () => {
  const { S, f, srv, fb } = await pushBoot({ fake: { permission: 'granted' } });
  try {
    await optInPedidos(S, srv);
    const waits = []; f.plugin.unregister = () => new Promise((r) => { waits.push(r); });   // every unregister (hers, then the reload's forget) waits
    S.click('[data-act="signout"]'); await flush(); await flush();
    assert.ok(waits.length === 1 && S.q('#swap'), 'premise: her sign-out waits on the phone');
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();
    S.ui.render(); await flush();
    assert.equal(S.replaced.length, 1, 'premise: the mixed exit reloaded');
    for (const r of waits.splice(0)) r(); await flush(); await flush(); await flush(4000); await flush();
    assert.equal(fb.user, 'u_bob', '🔴 SIGNOUT-SCOPED: her obsolete sign-out signed Bob out');
    assert.equal(S.replaced.length, 1, 'still ONE reload');
  } finally { S.w.close(); }
});
// the same for the deletion's exit: its bounded phone step, then the SDK sign-out — scoped to the deleted account
const DEL_PUSH_RT = { ...PUSH_RT, accountDelete: true };
const delPushBoot = (o = {}) => { const st = o.storage || g7Store(G7_PROFILE({ promos: true })); st.setItem('capp:legal', JSON.stringify({ terms: 'https://legal.test/terminos', privacy: PRIVACY }));
  return pushBoot({ fake: { permission: 'granted' }, runtime: DEL_PUSH_RT, del: delScript('post_deleted'), ...o, storage: st }); };
test('DEL-SIGNOUT-SCOPED (Codex #534 #1, the class): her deletion is done and its exit waits on the phone; the SDK turns Bob\'s meanwhile ⇒ the deletion\'s SDK step never signs BOB out', async () => {
  const { S, f, srv, fb } = await delPushBoot();
  try {
    await optInPedidos(S, srv);
    f.plugin.unregister = () => new Promise(() => {});   // the phone never answers (the exit bounds it at 3 s)
    await openDel(S); await tapDelete(S);
    assert.equal(txt(S.q('#swap p')), 'Eliminando tu cuenta…', 'premise: the deletion\'s exit is under way');
    const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_bob'); await flush();
    await flush(3_100); await flush(3_100); await flush();
    assert.equal(fb.user, 'u_bob', '🔴 DEL-SIGNOUT-SCOPED: the deletion\'s exit signed Bob out');
    assert.equal(S.replaced.length, 1, 'ONE reload');
  } finally { S.w.close(); }
});
// Codex #534 #2: a deleted account's debt (owner gone, its server half DONE — the deletion removed her registrations) owes only the phone's
// step: it can deliver nothing of hers, so it never holds the next member; the phone step is still retried
test('BOOT-OWED deleted (Codex #534 #2): her account was deleted while the phone\'s unregister failed (the real forgetDeleted: ownerless, server done); the next boot restores BOB ⇒ he is admitted at once, the phone step still retried', async () => {
  const st = g7Store(G7_PROFILE({ promos: true }));
  const A = await delPushBoot({ storage: st });
  try {
    await optInPedidos(A.S, A.srv);
    A.f.plugin.unregister = async () => { throw new Error('fcm down'); };
    await openDel(A.S); await tapDelete(A.S); await flush(3_100); await flush(3_100); await flush();
    const rec = JSON.parse(st.getItem('capp:push:v1'));
    assert.ok(A.S.replaced.length === 1 && rec.owed && rec.owed.owner === null, 'premise: her account is gone, the phone\'s step owed (ownerless)');
    assert.ok(rec.pending.length >= 1 && rec.pending.every((p) => p.owner === null && p.server === true), 'premise: the real forgetDeleted marked every record server-done');
  } finally { A.S.w.close(); }
  st.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_bob' }));
  DA.rememberProfile(st, { uid: 'u_bob', name: 'Bob Ruiz', phone: '+50495551234', email: 'bob.ruiz@gmail.com', promos: false });
  const { S, f } = await pushBoot({ fake: { permission: 'granted', unregisterFails: () => true }, storage: st, fbOpts: { persisted: 'u_bob' }, db: { u_bob: {} } });
  try {
    await flush(); await flush(400);
    assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_bob', '🔴 BOOT-OWED: a deleted account\'s phone debt held the next member');
    assert.equal(S.q('#swap'), null, 'no cover');
    assert.ok(f.of('unregister').length >= 1 && JSON.parse(st.getItem('capp:push:v1')).owed, 'the phone step is still retried (still owed)');
  } finally { S.w.close(); }
});
test('SWAP-OPAQUE (Codex #531 P2-3): the restart cover is opaque from its first frame — the cover never fades in (only its line may)', () => {
  const css = readFileSync(join(HERE, 'capp.css'), 'utf8'), rule = css.match(/(?:^|\})\.swap\{([^}]*)\}/m);
  assert.ok(rule && /background:var\(--bg\)/.test(rule[1]), 'premise: the cover\'s rule, its opaque background');
  assert.doesNotMatch(rule[1], /animation|transition|opacity/, '🔴 SWAP-OPAQUE: the cover never fades in (her screen would show through)');
});
test('MIX-RELOAD order stream (Codex #523 #5): this device\'s own order is followed; a withheld switch, then a tracking event ⇒ active_order never rewritten, the page reloads', async () => {
  const gate = { on: false, q: [] }, st = g7Store(G7_PROFILE({ promos: true })), w = armWrites(st);
  const b = await pushBoot({ storage: st, fbOpts: { notifyGate: gate } }), { S, made } = b;
  try {
    await shellPlaceTolerant(S); await until(() => S.q('.mk-num') && made.length >= 1, 8000); await flush();
    w.arm(); await mixWithhold(b, gate);
    made.at(-1).emit('put', '/status', 'preparing'); await flush(); await flush();
    assert.deepEqual(w.wrote(/^capp:active_order$/), [], '🔴 MIX-RELOAD: her active order is never rewritten under another identity');
    reloadedOnce(S, 'the stream\'s write saw the mixed identity');
  } finally { S.w.close(); }
});
test('PAYPEND-LAG: the list still says pending_payment but the payment was confirmed meanwhile ⇒ «Ver detalle» opens the LIVE tracker from the fresh receipt (never the waiting screen)', async () => {
  const { S, made } = await xdevBoot({ status: 'preparing', listStatus: 'pending_payment', pay: 'online' });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.equal(txt(S.q('.ocard.active [data-act="go-order"]')), 'Ver detalle', 'premise: the list lags (pending)');
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    assert.equal(txt(S.q('.mk-title')), 'Tu pedido se está preparando', '🔴 PAYPEND-LAG: the fresh receipt decides — its live tracker');
    assert.ok(made.length === 1 && made[0].url.endsWith('/order_tracking/tk_XP-LIVE.json'), '🔴 PAYPEND-LAG: streamed from its token');
  } finally { S.w.close(); }
});
test('V3-XDEV-NAV (Codex #494 #4): «Ver seguimiento», then Cuenta while the receipt read is out ⇒ its answer never pulls her back into the tracker; back on Pedidos the list is there', async () => {
  let go; const held = new Promise((r) => { go = r; });
  const { S, made } = await xdevBoot({ rgate: () => held });
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush();
    S.click('.tabbar [data-tab="account"]'); await flush();
    go(); await flush(); await flush(); await flush();
    assert.equal(S.ui.state.tab, 'account', '🔴 V3-XDEV-NAV: she stays where she went');
    assert.equal(made.length, 0, '🔴 V3-XDEV-NAV: no stream for a request she left');
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    assert.ok(S.q('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'), 'back on Pedidos: her order, trackable again');
  } finally { S.w.close(); }
});
test('V3-XDEV-DESTROY (Codex #494 #5): the shell torn down while her tracker streams ⇒ the stream is closed', async () => {
  const { S, made } = await xdevBoot();
  try {
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    const es = made.at(-1); assert.ok(es && !es.closed, 'premise: her tracker streams');
    S.ui.destroy(); await flush();
    assert.ok(es.closed, '🔴 V3-XDEV-DESTROY: destroy() closes the tracker stream');
  } finally { S.w.close(); }
});
test('V3-NOSECRET (GREEN guard): 3a\'s real receipt for her order out for delivery carries NO pin and NO phone key (premise: the same body DOES carry track_token)', () => {
  const db = {}, orders = {};
  placeReal(db, orders, 'u_ana', 'XP-OUT', { ts: T0 - 10 * 60e3, status: 'out_for_delivery' });
  const r = J(projectReceipt('XP-OUT', db.u_ana['XP-OUT'], orders['XP-OUT']));
  assert.equal(r.track_token, 'tk_XP-OUT', 'premise: the live order\'s receipt carries its token');
  assert.deepEqual(Object.keys(r).filter((k) => /pin|phone/i.test(k)), [], '🔴 V3-NOSECRET: never the PIN or a phone beside the token');
});

// ── V-10 (PLAN-capp-v6-gaps-r4; MOCKUP-capp-address-edit C9wiJNfW, owner-approved 11-27; 3a editMyAddress / deleteMyAddress @ ADDR_REF):
// edit / delete ONE saved address. Every served body is 3a's REAL handler's (fixtures/addr), answered only for the exact recorded request ──
const aeOpen = async (S, id) => { await toDirecciones(S); S.click(`.addrlist [data-act="addr-edit"][data-id="${id}"]`); await flush(); };
const typeIn = (S, sel, v) => { const el = S.q(sel); el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
const dirLabels = (S) => S.qa('.addrlist [data-act="addr-use"] .t b').map(txt);
test('V10-PENCIL (frame 2): the pencil opens «Editar dirección» for THAT address — the detected line, «Nombre» / «Referencia» filled, «Guardar» disabled until a change (Q2), «Eliminar dirección» last', async () => {
  const { S, addr } = await dirBoot();
  try {
    await aeOpen(S, AID.trabajo);
    assert.equal(txt(S.q('.edaddr .topbar h1')), 'Editar dirección', '🔴 V10-PENCIL: the edit step');
    assert.deepEqual([S.q('#aedit-label').value, S.q('#aedit-ref').value, txt(S.q('.edaddr .where'))], ['Trabajo', 'Torre 2, piso 5', 'Blvd. Morazán, Tegucigalpa'], '🔴 V10-PENCIL: this address\'s own fields');
    assert.ok(S.q('[data-act="aedit-save"]').disabled, '🔴 V10-PENCIL: «Guardar» disabled while nothing changed');
    typeIn(S, '#aedit-label', 'Oficina'); assert.equal(S.q('[data-act="aedit-save"]').disabled, false, '🔴 V10-PENCIL: a change enables «Guardar»');
    typeIn(S, '#aedit-label', ''); assert.ok(S.q('[data-act="aedit-save"]').disabled, 'an empty name is no valid change (the server\'s 1–40)');
    assert.equal(txt(S.q('.edaddr .rowbtn.danger')), 'Eliminar dirección', 'the destructive row last');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-EDIT (frames 4a / 4b): a changed name + reference ⇒ ONE editMyAddress with ONLY the changed fields and the pair last SEEN; on the 200 back on «Direcciones», the row renamed in place, ONE toast «Dirección guardada.», the device copy updated', async () => {
  const { S, addr, st } = await dirBoot({ edits: ['v10_edit_trabajo'] });
  try {
    await aeOpen(S, AID.trabajo);
    typeIn(S, '#aedit-label', 'Oficina'); typeIn(S, '#aedit-ref', 'Torre 2, piso 6');
    S.click('[data-act="aedit-save"]'); await flush(); await flush(); await flush();
    const w = addr.calls.filter((c) => c.ep === 'editMyAddress');
    assert.equal(w.length, 1, '🔴 V10-EDIT: ONE edit sent'); assert.deepEqual(w[0].body, ADX.scenarios.v10_edit_trabajo.req, '🔴 V10-EDIT: exactly the recorded request');
    assert.equal(txt(S.q('.topbar h1')), 'Direcciones', '🔴 V10-EDIT: back on the list');
    assert.deepEqual(dirLabels(S), ['Casa · en uso', 'Oficina'], '🔴 V10-EDIT: the row renamed in place');
    assert.equal(txt(S.q('#toast')), 'Dirección guardada.', '🔴 V10-EDIT: one toast');
    const c = addrStored(st); assert.equal(c.addresses.find((a) => a.id === AID.trabajo).details, 'Torre 2, piso 6', 'the device copy follows'); assert.deepEqual([c.default_address, c.default_address_rev], [AID.casa, 0], 'not the selection ⇒ the pair unchanged');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-EDIT-STALE (frame 6, Q6): a 409 ⇒ ONE owned re-read, the RE-READ pair adopted (never the 409 body), the sand line, the typed value KEPT and «Guardar» live', async () => {
  const { S, addr, st } = await dirBoot({ reads: ['v10_profile_edited_trabajo', 'v10_profile_edited_casa'], edits: ['v10_edit_stale'] });
  try {
    await aeOpen(S, AID.trabajo);
    assert.equal(S.q('#aedit-label').value, 'Oficina', 'premise: the device saw «Oficina» (Casa, rev 0)');
    typeIn(S, '#aedit-label', 'Trabajo');
    S.click('[data-act="aedit-save"]'); await flush(); await flush(); await flush(); await flush();
    assert.deepEqual(addr.calls.filter((c) => c.ep === 'editMyAddress').map((c) => c.body), [ADX.scenarios.v10_edit_stale.req], '🔴 V10-EDIT-STALE: ONLY the changed field is sent, with the pair last SEEN');
    assert.equal(addrReads(addr).length, 2, '🔴 V10-EDIT-STALE: ONE re-read after the 409');
    assert.match(txt(S.q('.edaddr .sandline')), /^Esta dirección cambió en otro dispositivo\./, '🔴 V10-EDIT-STALE: the sand line');
    assert.equal(S.q('#aedit-label').value, 'Trabajo', '🔴 V10-EDIT-STALE: the typed value kept');
    assert.equal(S.q('[data-act="aedit-save"]').disabled, false, 'one more tap saves');
    const c = addrStored(st); assert.deepEqual([c.default_address, c.default_address_rev], [AID.casa, 1], '🔴 V10-REREAD: the re-read pair (rev 1), never the 409 body\'s');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-DEL (frame 7 → 8b-like): «Eliminar dirección» ⇒ the confirm sheet (no in-use caution for Trabajo); confirm ⇒ ONE deleteMyAddress with the pair last SEEN; back on the list without it, Casa still in use, ONE toast «Dirección eliminada.»', async () => {
  const { S, addr, st } = await dirBoot({ dels: ['v10_del_trabajo'] });
  try {
    await aeOpen(S, AID.trabajo);
    S.click('[data-act="aedit-del"]'); await flush();
    assert.equal(txt(S.q('#layer .errsheet h2')), '¿Eliminar esta dirección?', '🔴 V10-DEL: the confirm sheet');
    assert.equal(S.q('#layer .errsheet .sandline'), null, 'not the address in use: no caution');
    assert.equal(addr.calls.filter((c) => c.ep === 'deleteMyAddress').length, 0, 'nothing sent before the confirm');
    S.click('#layer [data-act="adel-confirm"]'); await flush(); await flush(); await flush();
    assert.deepEqual(addr.calls.filter((c) => c.ep === 'deleteMyAddress').map((c) => c.body), [ADX.scenarios.v10_del_trabajo.req], '🔴 V10-DEL: ONE delete, the recorded request');
    assert.deepEqual(dirLabels(S), ['Casa · en uso'], '🔴 V10-DEL: the row left the list');
    assert.equal(txt(S.q('#toast')), 'Dirección eliminada.', '🔴 V10-DEL: one toast');
    const c = addrStored(st); assert.deepEqual([c.addresses.map((a) => a.id), c.default_address, c.default_address_rev], [[AID.casa], AID.casa, 0], 'the device copy: Casa alone, the pair unchanged');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-DEL-DEFAULT (frames 8a / 8b / 8c, Q3): the address IN USE — the sheet adds the caution; on the 200 no row says «en uso», nothing is picked for the person, the pair is the server\'s (null, rev 1), Inicio reads «Tu ubicación»', async () => {
  const { S, addr, st } = await dirBoot({ dels: ['v10_del_casa'] });
  try {
    await aeOpen(S, AID.casa);
    S.click('[data-act="aedit-del"]'); await flush();
    assert.match(txt(S.q('#layer .errsheet .sandline')), /^Es tu dirección en uso\./, '🔴 V10-DEL-DEFAULT: the in-use caution (8a)');
    S.click('#layer [data-act="adel-confirm"]'); await flush(); await flush(); await flush();
    assert.deepEqual(addr.calls.filter((c) => c.ep === 'deleteMyAddress').map((c) => c.body), [ADX.scenarios.v10_del_casa.req], 'the recorded request');
    assert.deepEqual(dirLabels(S), ['Trabajo'], '🔴 V10-DEL-DEFAULT: no row says «en uso» (8b)');
    const c = addrStored(st); assert.deepEqual([c.default_address, c.default_address_rev], [null, 1], '🔴 V10-DEL-DEFAULT: the server\'s pair — the selection cleared, the rev bumped');
    S.click('.tabbar [data-tab="home"]'); await flush();
    assert.doesNotMatch(txt(S.q('.addr-btn')), /Casa|Trabajo/, '🔴 V10-DEL-DEFAULT: Inicio never names a deleted or auto-picked address (8c)');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-STALE-FORMS: a forms-side selection change with NO rev bump (Mamá) ⇒ the delete is refused 409, ONE re-read, the sand line in the sheet; one more tap sends the RE-READ pair and lands (premise: the fresh pair succeeds)', async () => {
  const { S, addr } = await dirBoot({ reads: ['profile_default_casa', 'v10_profile_mama'], dels: ['v10_del_stale_forms', 'v10_del_after_reread'] });
  try {
    await aeOpen(S, AID.trabajo);
    S.click('[data-act="aedit-del"]'); await flush();
    S.click('#layer [data-act="adel-confirm"]'); await flush(); await flush(); await flush(); await flush();
    assert.match(txt(S.q('#layer .errsheet .sandline')), /^Esta dirección cambió en otro dispositivo\./, '🔴 V10-STALE-FORMS: the 409 is said calmly in the sheet');
    assert.equal(addrReads(addr).length, 2, 'ONE re-read');
    S.click('#layer [data-act="adel-confirm"]'); await flush(); await flush(); await flush();
    assert.deepEqual(addr.calls.filter((c) => c.ep === 'deleteMyAddress').map((c) => c.body), [ADX.scenarios.v10_del_stale_forms.req, ADX.scenarios.v10_del_after_reread.req], '🔴 V10-STALE-FORMS: the second send carries the re-read pair (Mamá)');
    assert.equal(txt(S.q('#toast')), 'Dirección eliminada.', 'premise: the fresh pair succeeds');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-QUOTE: after deleting the address IN USE, a store\'s checkout is never seeded from it — the device location (or nothing) seeds, never the deleted pin', async () => {
  const { S } = await dirBoot({ dels: ['v10_del_casa'] });
  try {
    await aeOpen(S, AID.casa);
    S.click('[data-act="aedit-del"]'); await flush(); S.click('#layer [data-act="adel-confirm"]'); await flush(); await flush(); await flush();
    S.click('.tabbar [data-tab="home"]'); await flush();
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush();
    const ui = S.ui.store().ui; ui.cart.inc(ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat))).key); ui.render();
    S.click('#cart-bar'); S.click('[data-act="checkout"]'); await flush(); await flush();
    const c = casaOf(), p = ui.state.flow.pin;
    assert.ok(!(p && p.lat === c.lat && p.lng === c.lng && p.confirmed), '🔴 V10-QUOTE: the deleted address still seeds the checkout');
    assert.notEqual(addrBold(S), 'Casa · Col. Trejo, San Pedro Sula', '🔴 V10-QUOTE: the checkout row names the deleted address');
  } finally { S.w.close(); }
});
test('V10-EMPTY (frame 9): the last address deleted ⇒ «Direcciones» draws the empty block «Sin direcciones guardadas» above «Agregar dirección»', async () => {
  const { S } = await dirBoot({ reads: ['v10_profile_no_casa'], dels: ['v10_del_last'] });
  try {
    await aeOpen(S, AID.trabajo);
    S.click('[data-act="aedit-del"]'); await flush(); S.click('#layer [data-act="adel-confirm"]'); await flush(); await flush(); await flush();
    assert.equal(txt(S.q('.empty.book b')), 'Sin direcciones guardadas', '🔴 V10-EMPTY: the empty book');
    assert.ok(S.q('.addrlist [data-act="addr-new"]'), '«Agregar dirección» stays');
  } finally { S.w.close(); }
});
test('V10-FIELDS parity: the client\'s editFieldsOk (a malformed edit never leaves the device) answers EXACTLY as 3a\'s REAL fieldsOk at ADDR_REF over every boundary', () => {
  const { editFieldsOk } = require('./capp-signup-api.js');
  const cases = [null, [], 'x', {}, { label: 'A' }, { label: '' }, { label: 'x'.repeat(40) }, { label: 'x'.repeat(41) }, { label: 7 }, { details: 'abc' }, { details: 'ab' }, { details: 'x'.repeat(200) }, { details: 'x'.repeat(201) },
    { detected: 'D', lat: 0, lng: 0 }, { detected: '', lat: 0, lng: 0 }, { detected: 'D', lat: 90, lng: 180 }, { detected: 'D', lat: 90.1, lng: 0 }, { detected: 'D', lat: 0, lng: -180.1 }, { detected: 'D', lat: NaN, lng: 0 },
    { lat: 1, lng: 1 }, { detected: 'D' }, { detected: 'D', lat: '1', lng: 1 }, { label: 'A', details: 'abc', detected: 'D', lat: 1, lng: 1 }, { label: 'A', other: 1 }, { id: 'a_abcdef' }];
  const drift = cases.filter((f) => editFieldsOk(f) !== MYA.fieldsOk(f));
  assert.ok(cases.some((f) => MYA.fieldsOk(f)) && cases.some((f) => !MYA.fieldsOk(f)), 'premise: the table has both answers');
  assert.deepEqual(drift, [], '🔴 V10-FIELDS: the client\'s rule drifted from the handler\'s');
});
test('V10-PIN (frame 3, Q4): «Mover el pin» opens the existing pin editor ON the stored pin; «Listo» hands the new centre back to the step («Guardar» live); the save sends the pin unit WHOLE with the stored detected text — the address IN USE, so the rev bumps', async () => {
  const { S, addr, st } = await dirBoot({ runtime: { ...G7_RUNTIME, mapsKey: 'k_test' }, edits: ['v10_edit_casa_pin'] });
  try {
    const made = [], to = ADX.scenarios.v10_edit_casa_pin.req.fields;
    S.w.google = { maps: { Map: class { constructor(el, o) { this.c = o.center; made.push(this); } addListener() {} getCenter() { const c = this.c; return { lat: () => c.lat, lng: () => c.lng }; } setOptions() {} } } };
    await aeOpen(S, AID.trabajo);   // NOT the address in use: the editor must open on ITS pin, never the location in use (Casa)
    S.click('[data-act="aedit-pin"]'); await flush(); await flush();
    assert.deepEqual([made.at(-1).c.lat, made.at(-1).c.lng], [trabajoOf().lat, trabajoOf().lng], '🔴 V10-PIN: the editor opens on the STORED pin');
    S.click('#layer [data-act="lclose"]'); await flush(); S.click('[data-act="aedit-back"]'); await flush();
    assert.equal(S.q('[data-act="aedit-save"]'), null, 'premise: «Cancelar» changed nothing and back left the step');
    await aeOpen(S, AID.casa);
    S.click('[data-act="aedit-pin"]'); await flush(); await flush();
    const m = made.at(-1); assert.ok(m, 'premise: the pin editor\'s map');
    assert.deepEqual([m.c.lat, m.c.lng], [casaOf().lat, casaOf().lng], 'and on Casa\'s own pin');
    m.c = { lat: to.lat, lng: to.lng };   // the person drags the map
    S.click('#layer [data-act="pin-done"]'); await flush();
    assert.equal(txt(S.q('.edaddr .topbar h1')), 'Editar dirección', '🔴 V10-PIN: «Listo» returns to the step');
    assert.equal(S.q('[data-act="aedit-save"]').disabled, false, '🔴 V10-PIN: «Guardar» live after a move');
    S.click('[data-act="aedit-save"]'); await flush(); await flush(); await flush();
    assert.deepEqual(addr.calls.filter((c) => c.ep === 'editMyAddress').map((c) => c.body), [ADX.scenarios.v10_edit_casa_pin.req], '🔴 V10-PIN: the pin unit whole, the stored detected text (Q4), nothing else');
    const c = addrStored(st), casa = c.addresses.find((a) => a.id === AID.casa);
    assert.deepEqual([casa.lat, casa.lng, c.default_address_rev], [to.lat, to.lng, 1], '🔴 V10-PIN: the device copy moved; the address in use ⇒ the server\'s bumped rev');
    assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
test('V10-SAVE (frames 4a / 5): while the save is out every control is inert («Guardando…», the back arrow disabled, the delete row inert); a failed save ⇒ ONE re-read, the calm line «No pudimos guardar los cambios. Probá de nuevo.», the typed value kept, «Guardar» live again', async () => {
  let fail; const held = new Promise((_, rej) => { fail = rej; }); held.catch(() => {});
  const { S, addr } = await dirBoot({ ugate: () => held });
  try {
    await aeOpen(S, AID.trabajo);
    typeIn(S, '#aedit-label', 'Oficina');
    S.click('[data-act="aedit-save"]'); await flush(); await flush();
    const pill = S.q('[data-act="aedit-save"]');
    assert.deepEqual([txt(pill), pill.disabled, S.q('[data-act="aedit-back"]').disabled, S.q('[data-act="aedit-del"]').getAttribute('aria-disabled'), S.q('#aedit-label').disabled], ['Guardando…', true, true, 'true', true], '🔴 V10-SAVE: 4a — every control inert while the save is out');
    const before = addrReads(addr).length;
    fail(new Error('offline')); await flush(); await flush(); await flush(); await flush();
    assert.equal(addrReads(addr).length, before + 1, '🔴 V10-SAVE: ONE re-read after the failure');
    assert.equal(txt(S.q('.edaddr .err span')), 'No pudimos guardar los cambios. Probá de nuevo.', '🔴 V10-SAVE: 5 — the calm line');
    assert.deepEqual([S.q('#aedit-label').value, S.q('[data-act="aedit-save"]').disabled], ['Oficina', false], '🔴 V10-SAVE: the typed value kept, «Guardar» live');
  } finally { S.w.close(); }
});
// Codex #481 #2: EVERY exit waits for the save — the device Back and a tab too (the shell's own arrow already did, 4a)
// Codex #505 (B): jsdom may report grid-column-start «auto» and keep the declared value only on the shorthand — ONE reader for both views
const gridCol = (w, el) => { const cs = w.getComputedStyle(el), st = cs.getPropertyValue('grid-column-start').trim(); return st && st !== 'auto' ? st : cs.getPropertyValue('grid-column').trim(); };
test('V10-DESK (owner 11-29, option (b), mockup 9BYv8T4V): on desktop the edit step keeps only the back arrow + title in the left column — the map, the fields, «Guardar» and «Eliminar dirección» read top to bottom in the right column; the phone layout is untouched', async () => {
  const { S } = await dirBoot({ media: fakeMedia(true) });
  try {
    assert.ok(S.q('.app.desk') || S.w.document.querySelector('.app.desk'), 'premise: the desktop view');
    S.ui.nav.tab({ name: 'account' }); await flush(); S.click('[data-act="addresses"]'); await flush();
    S.click(`.addrlist [data-act="addr-edit"][data-id="${AID.trabajo}"]`); await flush(); await flush();
    assert.equal(txt(S.q('.edaddr .topbar h1')), 'Editar dirección', 'premise: the edit step');
    assert.match(gridCol(S.w, S.q('.edaddr > .topbar')), /^1\b/, 'the title column holds the back arrow + title');
    for (const sel of ['.edaddr > .body', '.edaddr > .acts', '.edaddr > .rows.sess']) assert.match(gridCol(S.w, S.q(sel)), /^2\b/, `🔴 V10-DESK: ${sel} sits in the right column with the form`);
  } finally { S.w.close(); }
  const { S: P } = await dirBoot({ media: fakeMedia(false) });
  try {
    await aeOpen(P, AID.trabajo);
    assert.equal(P.q('.app.desk'), null, 'premise: the phone view');
    assert.ok(!/^[12]\b/.test(gridCol(P.w, P.q('.edaddr > .acts'))), 'the phone layout places nothing in a grid column');
  } finally { P.w.close(); }
});
test('V10-LOCK (Codex #481 #2): while the save is out a device Back and a tab tap change nothing; the save lands on ITS address and leaves with «Dirección guardada.»', async () => {
  let go; const held = new Promise((r) => { go = r; });
  const { S, addr, st } = await dirBoot({ edits: ['v10_edit_trabajo'], ugate: () => held });
  try {
    await aeOpen(S, AID.trabajo);
    typeIn(S, '#aedit-label', 'Oficina'); typeIn(S, '#aedit-ref', 'Torre 2, piso 6');
    S.click('[data-act="aedit-save"]'); await flush(); await flush();
    assert.equal(txt(S.q('[data-act="aedit-save"]')), 'Guardando…', 'premise: the save is out');
    { const b = S.q('[data-act="aedit-back"]'); assert.ok(b && b.disabled, 'premise: the back arrow is locked');   // frame 4a draws it dimmed (MOCKUP .iconbtn[disabled])
      assert.equal(S.w.getComputedStyle(b).opacity, '0.45', '🔴 V10-BACK-DIM: frame 4a — the locked back arrow is drawn dimmed, as the mockup'); }
    S.w.history.back(); await flush(); await flush();
    assert.equal(txt(S.q('.edaddr .topbar h1')), 'Editar dirección', '🔴 V10-LOCK: a device Back waits for the save');
    S.click('.tabbar [data-tab="home"]'); await flush();
    assert.equal(txt(S.q('.edaddr .topbar h1')), 'Editar dirección', '🔴 V10-LOCK: a tab waits for the save');
    go(); await flush(); await flush(); await flush(); await flush();
    assert.match(txt(S.q('#toast')), /Dirección guardada\./, '🔴 V10-LOCK: the save landed and left');
    const t = addrStored(st).addresses.find((a) => a.id === AID.trabajo);
    assert.deepEqual([t.label, t.details], ['Oficina', 'Torre 2, piso 6'], '🔴 V10-LOCK: the device keeps what the server saved');
    assert.equal(addr.calls.filter((c) => c.ep === 'editMyAddress').length, 1); assert.deepEqual(addr.problems, []);
  } finally { S.w.close(); }
});
// Codex #481 #3: the edit map is the step's own sheet — a device Back closes it (back on the step), and its «Listo» never becomes the
// device's delivery location
test('V10-PIN-BACK (Codex #481 #3): a device Back on the edit map closes it and returns to the step — nothing moved, the delivery location untouched; the next Back leaves the step', async () => {
  const { S, st } = await dirBoot({ runtime: { ...G7_RUNTIME, mapsKey: 'k_test' } });
  try {
    S.w.google = { maps: { Map: class { constructor(el, o) { this.c = o.center; } addListener() {} getCenter() { const c = this.c; return { lat: () => c.lat, lng: () => c.lng }; } setOptions() {} } } };
    await aeOpen(S, AID.trabajo);
    const loc0 = st.getItem('capp:guest_loc');
    S.click('[data-act="aedit-pin"]'); await flush(); await flush();
    assert.ok(S.q('#layer [data-act="pin-done"]'), 'premise: the edit map is up');
    S.w.history.back(); await flush(); await flush();
    assert.equal(S.q('#layer [data-act="pin-done"]'), null, '🔴 V10-PIN-BACK: the device Back closes the edit map');
    assert.equal(txt(S.q('.edaddr .topbar h1')), 'Editar dirección', '🔴 V10-PIN-BACK: back on its step');
    assert.equal(S.q('[data-act="aedit-save"]').disabled, true, 'nothing moved');
    assert.equal(st.getItem('capp:guest_loc'), loc0, '🔴 V10-PIN-BACK: the delivery location untouched');
    S.w.history.back(); await flush(); await flush();
    assert.equal(S.q('.edaddr'), null, 'the next Back leaves the step'); assert.ok(S.q('.addrlist'), 'on «Direcciones»');
    assert.equal(st.getItem('capp:guest_loc'), loc0, 'still untouched');
  } finally { S.w.close(); }
});
// Codex #481 #4: a 409 keeps what the person CHANGED and refreshes what they did not from the re-read — the retry never re-sends an
// untouched field (it would revert another device's edit)
test('V10-409-UNTOUCHED (Codex #481 #4): after a 409 the untouched reference shows the re-read «Torre 2, piso 6» (another device\'s), the typed label stays; the retry sends ONLY the label with the re-read pair', async () => {
  const { S, addr, st } = await dirBoot({ reads: ['profile_default_casa', 'v10_profile_edited_casa'], edits: ['v10_edit_stale_label', 'v10_edit_retry_label'] });
  try {
    await aeOpen(S, AID.trabajo);
    assert.equal(S.q('#aedit-ref').value, 'Torre 2, piso 5', 'premise: this device saw «piso 5» (rev 0)');
    typeIn(S, '#aedit-label', 'Mi trabajo');
    S.click('[data-act="aedit-save"]'); await flush(); await flush(); await flush(); await flush();
    assert.match(txt(S.q('.edaddr .sandline')), /^Esta dirección cambió en otro dispositivo\./, 'premise: the 409');
    assert.deepEqual([S.q('#aedit-label').value, S.q('#aedit-ref').value], ['Mi trabajo', 'Torre 2, piso 6'], '🔴 V10-409: the typed label kept, the untouched reference refreshed from the re-read');
    S.click('[data-act="aedit-save"]'); await flush(); await flush(); await flush(); await flush();
    assert.deepEqual(addr.calls.filter((c) => c.ep === 'editMyAddress').map((c) => c.body), [ADX.scenarios.v10_edit_stale_label.req, ADX.scenarios.v10_edit_retry_label.req], '🔴 V10-409: the retry sends ONLY the changed field');
    assert.deepEqual(addr.problems, []);
    const t = addrStored(st).addresses.find((a) => a.id === AID.trabajo);
    assert.deepEqual([t.label, t.details], ['Mi trabajo', 'Torre 2, piso 6'], '🔴 V10-409: the other device\'s reference survives');
  } finally { S.w.close(); }
});
// Codex #481 #5 (MOCKUP-capp-address-edit B3): the shell's field-error idiom on the reference
test('V10-REF (Codex #481 #5, B3): a reference under 3 letters marks its field (.fld.bad) with «Escribí una referencia de al menos 3 letras.» and «Guardar» waits — drawn again after a re-render; 3 letters clear both', async () => {
  const { S } = await dirBoot({ runtime: { ...G7_RUNTIME, mapsKey: 'k_test' } });
  try {
    S.w.google = { maps: { Map: class { constructor(el, o) { this.c = o.center; } addListener() {} getCenter() { const c = this.c; return { lat: () => c.lat, lng: () => c.lng }; } setOptions() {} } } };
    await aeOpen(S, AID.trabajo);
    const fld = () => S.q('#aedit-ref').closest('.fld');
    assert.equal(fld().classList.contains('bad'), false, 'premise: the stored reference is valid');
    typeIn(S, '#aedit-ref', 'ab');
    assert.ok(fld().classList.contains('bad'), '🔴 V10-REF: the field marked');
    assert.equal(txt(fld().querySelector('.err')), 'Escribí una referencia de al menos 3 letras.', '🔴 V10-REF: the inline line');
    assert.equal(S.q('[data-act="aedit-save"]').disabled, true, '«Guardar» waits');
    S.click('[data-act="aedit-pin"]'); await flush(); await flush(); S.click('#layer [data-act="pin-done"]'); await flush();
    assert.deepEqual([S.q('#aedit-ref').value, fld().classList.contains('bad'), txt(fld().querySelector('.err'))], ['ab', true, 'Escribí una referencia de al menos 3 letras.'], '🔴 V10-REF: drawn again after a re-render');
    typeIn(S, '#aedit-ref', 'abc');
    assert.deepEqual([fld().classList.contains('bad'), fld().querySelector('.err')], [false, null], '🔴 V10-REF: cleared at 3 letters');
    assert.equal(S.q('[data-act="aedit-save"]').disabled, false, '«Guardar» live');
  } finally { S.w.close(); }
});

// ── §P read + guest key + V-6 PIN (BUILD-capp-V678-client-r0 slices 2–3; PLAN-capp-v6-gaps-r4 §P / V-6; server asm15 0bccdef54). Every
// server half is 5f's REAL code at asm15 (rule 29): the placement answer = createOrder's own fields + order-private.js placementFields over
// the order the real createOrder build writes (place-real over asm15's tree) — the guest's key minted for the REAL ticket phone hash; the
// private read = the REAL getOrderPrivate handler (makeOrderPrivate) over the SAME honest RTDB. PIN threshold = DATA (L 500 food: place-
// real's order needs a PIN; null = the built-in L 1,500 — the PIN never issued, the deploy state while it is OFF).
process.env.OTP_SALT = process.env.OTP_SALT || 'test-salt-'.padEnd(40, 'x');   // the server tests' convention (checkout-guest-gate.test.js:7), before otp-lib loads
const SP15 = refLoader(ROOT, '0bccdef54199463c9858eea4d8cf3a4a47becf5c'), sq15 = (m) => SP15.require(`xpizza-functions/${m}.js`);
const SOP15 = sq15('order-private'), SLA15 = sq15('ledger/alloc-snapshot'), SCF15 = sq15('client-floor'), SOTP15 = sq15('otp-lib'), SWA15 = sq15('whatsapp');
const SRC15 = { P: sq15('delivery/delivery-pricing'), DW: sq15('delivery/delivery-wire'), FP: sq15('factura/pricing'), MP: sq15('menu-pricing'), CB: sq15('create-order-build'), MZ: sq15('materialize') };
const { makeHonestDb: makeHonestDbP } = require(join(ROOT, 'xpizza-functions/_honest-rtdb-model.js'));
const PRIV_EP = '/x/priv';
function privWorld({ minFood = 50000, token = 'tok_abcdefgh12', uid = null } = {}) {
  const w = { S: null, reads: [], answers: [], down: false, fail: 0 };
  const now = () => (w.S ? w.S.clock.t : T0);
  w.db = makeHonestDbP(minFood == null ? {} : { platform_config: { delivery_pin: { min_food_cents: minFood } } }, { now });
  const hdrOf = (h) => ({ get: (k) => { const e = Object.entries(h || {}).find(([x]) => x.toLowerCase() === k.toLowerCase()); return e ? e[1] : undefined; } });
  // createOrder's 200 for THIS body: the real order written, then placementFields as index.js calls it (a guest: the ticket's phone hash)
  w.reply = async (b) => {
    const { o } = placeRealWith(SRC15, now(), {}, {}, uid, b.order_id, { pay: 'cash', ts: now(), status: 'new' });
    o.tracking_token = token; await w.db.ref(`orders/${b.order_id}`).set(o);
    const guest = uid ? null : { phone: '+50499990000', phone_hash: SOTP15.phoneHash(SWA15.normalizePhone('+50499990000')) };   // a member order: no guest key
    const f = await SOP15.placementFields(w.db, { orderId: b.order_id, record: o, mode: SLA15.modeOf({ body: b, clientHdr: SCF15.readClientHeaders(hdrOf({})) }), guest, now: now() });
    w.oid = b.order_id; w.fields = f;
    return { ok: true, order_id: b.order_id, tracking_token: token, ...f };
  };
  // the Firebase Admin double: the ID token's own payload, every claim kept (TOK: sub + customer:true) — the real member-auth predicate runs over it
  const sub = (t) => { try { return JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8')); } catch (_) { return null; } };
  const H = SOP15.makeOrderPrivate({ getDatabase: () => w.db, verifyIdToken: async (t) => { const c = sub(t); if (!c || !c.sub) throw new Error('bad token'); return { ...c, uid: c.sub }; }, now });   // #557-9: EVERY decoded claim (handheld, customer…) reaches member-auth, as Admin's verifyIdToken returns them
  // the shell's platform fetch for getOrderPrivate → the REAL handler (req/res as Express hands them)
  w.payFetch = async (u, init) => {
    const url = new URL(String(u), 'https://fn.test'), headers = (init && init.headers) || {};
    w.reads.push({ url: String(u), headers: { ...headers } });
    if (!String(u).startsWith(PRIV_EP)) return new Promise(() => {});
    if (w.down) throw new TypeError('Failed to fetch');
    if (w.hold) await w.hold;   // a cell parks the read (its answer arrives late)
    if (w.fail) { w.answers.push({ code: w.fail, body: { ok: false } }); return { status: w.fail, ok: false, json: async () => ({ ok: false }) }; }   // a server error (5xx)
    const hr = w.holdRes;   // #558-1: a response hold — computed now, delivered later
    const res = { code: 0, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    await H.getOrderPrivate({ method: (init && init.method) || 'GET', query: Object.fromEntries(url.searchParams), get: hdrOf(headers).get }, res);
    if (hr) await hr;
    w.answers.push({ code: res.code, body: res.body });
    return { status: res.code, ok: res.code === 200, json: async () => res.body };
  };
  w.setStatus = (s) => w.db.ref(`orders/${w.oid}/status`).set(s);
  // chargeOnlineOrder's hosted answer for a GUEST: the pending record (the real build, online) + placementFields with the ticket's phone hash
  w.chargeFields = async (b) => {
    const { o } = placeRealWith(SRC15, now(), {}, {}, null, b.order_id, { pay: 'online', ts: now(), status: 'pending_payment' });
    o.tracking_token = token; await w.db.ref(`orders/${b.order_id}`).set(o);
    const f = await SOP15.placementFields(w.db, { orderId: b.order_id, record: o, mode: SLA15.modeOf({ body: b, clientHdr: SCF15.readClientHeaders(hdrOf({})) }), guest: { phone: '+50499990000', phone_hash: SOTP15.phoneHash(SWA15.normalizePhone('+50499990000')) }, now: now() });
    w.oid = b.order_id; w.fields = f; return f;
  };
  return w;
}
const PRIV_RT = { ...RUNTIME, rtdbBase: 'https://rtdb.test', orderPrivate: PRIV_EP };
async function privBoot(w, { storage = memStorage(), place = true, runtime = PRIV_RT, auth = 'guest', extra = {}, before = null } = {}) {
  const { ES, made } = fakeES();
  const S = bootShell({ storage, auth, runtime, readPublic: async () => ({ ok: false }), mountExtra: { EventSource: ES, payFetch: w.payFetch, ...extra }, apiFetch: ORDER_FETCH(w.reply), geolocation: { getCurrentPosition: (ok) => ok({ coords: { latitude: 15.52, longitude: -88.04 } }) } });
  w.S = S; await flush();
  if (before) await before(S);
  if (place) { await placePriv(S); await flush(); }
  return { S, made, storage };
}
// placeShellCash for either identity: a member's checkout prefills (no name / phone fields), a guest's asks
async function placePriv(S) {
  await toShellCheckout(S);
  const type = (sel, v) => { const el = S.q(sel); if (!el) return; el.value = v; el.dispatchEvent(new S.w.Event('input', { bubbles: true })); };
  S.click('[data-act="pin"]'); await flush(); S.click('[data-act="pin-done"]'); await flush();
  type('#f-details', 'Portón negro'); type('#f-name', 'Ana'); type('#f-phone', '9999 0000'); await flush();
  S.click('[data-act="pay"][data-val="cash"]'); await flush();
  S.click('#cta'); await flush(); S.click('#layer [data-act="placing-go"]'); await flush(); await flush(); await flush(700);
}
const goOut = async (w, es, TOKEN = 'tok_abcdefgh12') => { await w.setStatus('out_for_delivery'); es.emit('put', '/', trackingRecordOf(TOKEN)); es.emit('put', '/driver_name', 'Carlos'); es.emit('put', '/status', 'out_for_delivery'); await flush(); await flush(); };
const pinRaw = (storage, oid) => storage.getItem(`capp:pin:${oid}`);
test('V6-PIN (asm15 §P): a guest\'s delivery above the threshold — the PIN the placement returns ONCE shows on «En camino» (v6 P:2087), from the device record', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    assert.ok(/^\d{4}$/.test(String(w.fields.pin)) && typeof w.fields.order_key === 'string', 'premise: the real server returned a PIN and a guest key');
    assert.equal(txt(S.q('.mk-title')), 'Pedido recibido', 'premise: right after placement');
    assert.equal(txt(S.q('.pincard .pin')), w.fields.pin.split('').join(' '), '🔴 #557-3 V6-PIN: the PIN shows from ORDER TIME (no driver yet)');
    w.down = true;   // the private read offline: what shows is the PLACEMENT's copy alone (offline paint)
    await goOut(w, made[0]);
    assert.equal(txt(S.q('.pincard .pin')), w.fields.pin.split('').join(' '), '🔴 V6-PIN: «En camino» shows the order\'s PIN');
    assert.ok(pinRaw(storage, w.oid), '🔴 V6-PIN: kept on the device (capp:pin:{oid})');
    assert.equal(JSON.stringify(JSON.parse(storage.getItem('capp:active_order') || 'null')).includes(w.fields.pin), false, '🔴 P3-PIN-NOTINORDER: the order record never holds the PIN');
  } finally { S.w.close(); }
});
test('P2-RETURN (asm15 §P): the guest\'s order KEY survives a reload on the device record and is the ONLY credential of the private read — x-capp-order-key, never the tracking token, nothing in the URL', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  S.w.close();
  storage.removeItem(`capp:pin:${w.oid}`);   // the device's copy gone: only the read can bring the PIN back
  const R = await privBoot(w, { storage, place: false });
  try {
    R.S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    const es = R.made[R.made.length - 1]; assert.ok(es, 'premise: the restored order streams again');
    await goOut(w, es);
    const priv = w.reads.filter((r) => r.url.startsWith(PRIV_EP));
    assert.ok(priv.length >= 1, '🔴 P2-RETURN: the private read was asked on entering «En camino»');
    assert.equal(priv[0].headers['x-capp-order-key'], w.fields.order_key, '🔴 P2-RETURN: with the placement\'s key, restored from the device record');
    assert.ok(priv.every((r) => !r.url.includes('tok_abcdefgh12') && !r.url.includes(w.fields.order_key) && !Object.values(r.headers).includes('tok_abcdefgh12')), '🔴 P2-TOKEN-ONLY: never the tracking token, never the key in the URL');
    assert.ok(pinRaw(storage, w.oid), '🔴 P2-RETURN: the read\'s PIN is back on the device');
  } finally { R.S.w.close(); }
});
test('P3-404-LIVE (asm15 §P): the private read answers 404 on a LIVE order (the key revoked) ⇒ the device\'s PIN stays and shows; at FINAL it leaves the device', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    await SOP15.revokeGuestKeys(w.db, w.oid);   // a lost / revoked key ⇒ the real handler's 404
    await goOut(w, made[0]);
    const priv = w.reads.filter((r) => r.url.startsWith(PRIV_EP));
    assert.ok(priv.length >= 1, 'premise: the read was asked (and refused)');
    assert.ok(pinRaw(storage, w.oid) && S.q('.pincard .pin'), '🔴 P3-404-LIVE: a 404 on a live order deletes nothing');
    await w.setStatus('delivered'); made[0].emit('put', '/status', 'delivered'); made[0].emit('put', '/delivered_at', S.clock.t); await flush();
    assert.equal(pinRaw(storage, w.oid), null, '🔴 P3-FINAL: the PIN leaves the device at FINAL');
  } finally { S.w.close(); }
});
test('P3-INERT (asm15 §P, the PIN OFF at deploy): below the threshold the server sends no PIN ⇒ nothing written, no PIN card, the read changes nothing', async () => {
  const w = privWorld({ minFood: null }); const { S, made, storage } = await privBoot(w);
  try {
    assert.equal(w.fields.pin, undefined, 'premise: no PIN issued');
    await goOut(w, made[0]);
    assert.equal(S.q('.pincard'), null, '🔴 P3-INERT: no PIN card');
    assert.deepEqual([...storage._m.keys()].filter((k) => k.startsWith('capp:pin:')), [], '🔴 P3-INERT: nothing written');
  } finally { S.w.close(); }
});
test('P3-LATE-TERMINAL (#433-1): the private read is out when the order goes FINAL ⇒ its late PIN never lands on the device', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    storage.removeItem(`capp:pin:${w.oid}`);   // only the late read could write it now
    const d = deferred(); w.hold = d.p;
    await goOut(w, made[0]);
    assert.ok(w.reads.some((r) => r.url.startsWith(PRIV_EP)), 'premise: the read is out');
    await w.setStatus('out_for_delivery');   // (the server still answers its PIN: the order was live when it read)
    made[0].emit('put', '/status', 'delivered'); made[0].emit('put', '/delivered_at', S.clock.t); await flush();
    d.resolve(); await flush(); await flush();
    assert.equal(pinRaw(storage, w.oid), null, '🔴 P3-LATE-TERMINAL: a PIN answered after FINAL was written');
  } finally { S.w.close(); }
});
test('P3-SEAL (#433-1): the private read is out when the page enters the bfcache (sealed) ⇒ its late PIN never lands', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    storage.removeItem(`capp:pin:${w.oid}`);
    const d = deferred(); w.hold = d.p;
    await goOut(w, made[0]);
    assert.ok(w.reads.some((r) => r.url.startsWith(PRIV_EP)), 'premise: the read is out');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush();
    d.resolve(); await flush(); await flush();
    assert.equal(pinRaw(storage, w.oid), null, '🔴 P3-SEAL: a PIN answered into a sealed page was written');
  } finally { S.w.close(); }
});
test('P3-SWITCH (#433-1): a MEMBER\'s private read is out when she signs out ⇒ its late PIN never lands (the order is hers, hidden — not the guest\'s)', async () => {
  const w = privWorld({ uid: 'u_ana' }); const fb = fakeFirebase(); const srv = signupServer(ANA);
  const { S, made, storage } = await privBoot(w, { auth: 'unresolved', runtime: { ...SU_RUNTIME, rtdbBase: 'https://rtdb.test', orderPrivate: PRIV_EP }, extra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch },
    before: async (S) => { await flush(); await signInViaSheet(S); S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: Ana is the member'); S.click('.tabbar [data-tab="home"]'); await flush(); await flush(); } });
  try {
    assert.ok(/^\d{4}$/.test(String(w.fields.pin)) && w.fields.order_key === undefined, 'premise: her order\'s PIN, no guest key');
    storage.removeItem(`capp:pin:${w.oid}`);
    const d = deferred(); w.hold = d.p;
    await goOut(w, made[0]);
    const priv = w.reads.filter((r) => r.url.startsWith(PRIV_EP));
    assert.ok(priv.length >= 1 && /\./.test(String(priv[0].headers['x-firebase-id-token'] || '')) && !('x-capp-order-key' in priv[0].headers), 'premise: her read is out, by her own token');
    await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush();
    assert.equal(S.ui.state.member, null, 'premise: signed out');
    d.resolve(); await flush(); await flush();
    assert.equal(pinRaw(storage, w.oid), null, '🔴 P3-SWITCH: a PIN answered after her sign-out was written');
  } finally { S.w.close(); }
});
test('P3-FRESH (#433-1): order A\'s read is out, A goes FINAL and a NEW order B is placed ⇒ A\'s late PIN never lands on B (the fence is the order OBJECT)', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    const a = w.oid, d = deferred(); w.hold = d.p;
    await goOut(w, made[0]);
    assert.ok(w.reads.some((r) => r.url.startsWith(PRIV_EP) && r.url.includes(a)), 'premise: A\'s read is out');
    made[0].emit('put', '/status', 'delivered'); made[0].emit('put', '/delivered_at', S.clock.t); await flush();
    S.click('[data-act="order-close"]'); await flush(); S.click('.tabbar [data-tab="home"]'); await flush(); await flush();
    w.hold = null; w.down = true;   // B's own read never answers (only A's late answer can write)
    await placePriv(S); await flush();
    const b = w.oid; assert.ok(b !== a && S.ui.state && true, 'premise: a new order B');
    storage.removeItem(`capp:pin:${b}`);   // B's placement PIN gone: only a wrong write could put one back
    d.resolve(); await flush(); await flush();
    assert.deepEqual([...storage._m.keys()].filter((k) => k.startsWith('capp:pin:')), [], '🔴 P3-FRESH: A\'s late PIN landed on another order');
  } finally { S.w.close(); }
});

// ── V-7 driver contact (BUILD-capp-V678-client-r0 slice 4; advisor ruling A 11-30: Llamar + WhatsApp ONLY for a valid E.164 phone, nothing
// otherwise). The server half is asm15's REAL getOrderPrivate driverOf (the current task owner, consent, the tracker's owner_tag agrees,
// WITH mx.epoch) over the SAME honest RTDB; the tracker node is 5f's REAL mx-txn node updater (owner_tag = tagOf(MAKE_SECRET, uid), the
// epoch), the very node the stream delivers. The phone lives in memory only (S.priv), bound to the epoch it was served with.
process.env.MAKE_SECRET = process.env.MAKE_SECRET || 'test-make-secret-'.padEnd(40, 'm');
const SMX15 = sq15('tracking/mx-txn'), STAG15 = sq15('tracking/tag');
async function v7Assign(w, es, { uid, name = 'Carlos', phone, s = 1, prev = null, TOKEN = 'tok_abcdefgh12' }) {
  await w.db.ref(`drivers/${uid}`).set({ name, phone, contact_consent: true });
  await w.db.ref(`tasks/${w.oid}_delivery`).set({ assigned_driver_id: uid, status: 'accepted' });
  await w.setStatus('out_for_delivery');
  const tag = STAG15.tagOf(process.env.MAKE_SECRET, uid);
  const node = SMX15.makeNodeUpdater({ s, derived: { mode: 'live', owner_tag: tag, shift_id: 'sh1' }, smp: { owner_tag: tag, shift_id: 'sh1' }, name,
    order: { status: 'out_for_delivery', hub_lat: 15.5, hub_lng: -88.0, lat: 15.52, lng: -88.04 } })(prev || { ...trackingRecordOf(TOKEN), status: 'out_for_delivery', driver_name: name });
  await w.db.ref(`order_tracking/${TOKEN}`).set(node);
  const n0 = w.answers.length;
  es.emit('put', '/', node); es.emit('put', '/driver_name', name); await flush(); await flush();   // driver_name: the status writer's field, not mx-txn's
  for (let i = 0; i < 20 && !w.hold && w.answers.length === n0; i++) await flush();   // the real handler's answer (its RTDB reads are async)
  await flush();
  return node;
}
const opened = (S) => { const o = []; S.w.open = (u) => { o.push(String(u)); return null; }; return o; };
test('V7-ACTS (V-7, ruling A): a consenting driver with an E.164 phone ⇒ v6\'s two actions (P:2086) — «Llamar a Carlos» opens tel:, «Escribir por WhatsApp a Carlos» opens wa.me; the phone is never stored on the device', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    const out = opened(S);
    await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    const call = S.q('.drivercard .acts [data-act="order-call"]'), wa = S.q('.drivercard .acts [data-act="order-wa-driver"]');
    assert.ok(call && wa, `🔴 V7-ACTS: both actions on the driver card (answers: ${JSON.stringify(w.answers.map((x) => [x.code, x.body && x.body.driver ? 'driver' : 'no-driver', x.body && x.body.driver && x.body.driver.epoch]))} card: ${S.q('.drivercard') ? S.q('.drivercard').outerHTML.replace(/<svg.*?<\/svg>/g, '·').slice(0, 600) : 'none'})`);
    assert.equal(call.getAttribute('aria-label'), 'Llamar a Carlos'); assert.equal(wa.getAttribute('aria-label'), 'Escribir por WhatsApp a Carlos');
    S.click(call); S.click(wa); await flush();
    assert.deepEqual(out, ['tel:+50496001122', 'https://wa.me/50496001122'], '🔴 V7-ACTS: tel: and wa.me with the served phone');
    assert.equal([...storage._m.values()].some((v) => String(v).includes('96001122')), false, '🔴 V7-ACTS: the driver\'s phone is never on the device');
  } finally { S.w.close(); }
});
test('V7-E164 (ruling A): the served phone is not E.164 ⇒ NO action at all (no half card, no +504 guess)', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    await v7Assign(w, made[0], { uid: 'u_carlos', phone: '9600-1122' });
    assert.ok(w.reads.some((r) => r.url.startsWith(PRIV_EP)), 'premise: the read was asked');
    assert.equal(S.q('.drivercard [data-act="order-call"], .drivercard [data-act="order-wa-driver"]'), null, '🔴 V7-E164: an action for a non-E.164 phone');
  } finally { S.w.close(); }
});
test('V7-REASSIGN-SAMENAME (r4 §P.3): reassigned to ANOTHER driver also named Carlos ⇒ the first phone is never offered under the new epoch; the new read brings his', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    const out = opened(S);
    const n1 = await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    assert.ok(S.q('[data-act="order-call"]'), 'premise: the first driver\'s actions');
    const d = deferred(); w.hold = d.p;
    const n2 = await v7Assign(w, made[0], { uid: 'u_carlos2', phone: '+50497773344', s: 2, prev: n1 });
    assert.equal(n2.mx.epoch, n1.mx.epoch + 1, 'premise: the real node updater bumped the epoch');
    assert.equal(S.q('[data-act="order-call"]'), null, '🔴 V7-REASSIGN: the previous driver\'s phone offered under the new assignment');
    const n0 = w.answers.length; w.hold = null; d.resolve();
    for (let i = 0; i < 20 && w.answers.length === n0; i++) await flush();
    await flush();
    S.click('[data-act="order-call"]'); await flush();
    assert.deepEqual(out, ['tel:+50497773344'], '🔴 V7-REASSIGN: the new read\'s phone, bound to the new epoch');
  } finally { S.w.close(); }
});

// ── Codex #557 (FULL, REVISE) repros — RED-first, one per finding ──
const waitAnswer = async (w, n0) => { for (let i = 0; i < 30 && w.answers.length === n0; i++) await flush(); await flush(); };
const visible = async (S) => { S.w.document.dispatchEvent(new S.w.Event('visibilitychange')); await flush(); };
test('#557-1 P1-CONSENT: the driver withdraws consent ⇒ the next fenced answer (no driver) REPLACES the contact — the old phone is gone; the PIN is independent', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    assert.ok(S.q('[data-act="order-call"]'), 'premise: the contact is shown');
    await w.db.ref('drivers/u_carlos/contact_consent').set(false);
    const n0 = w.answers.length; await visible(S); await waitAnswer(w, n0);
    assert.ok(w.answers.length > n0 && w.answers[w.answers.length - 1].code === 200 && !w.answers[w.answers.length - 1].body.driver, 'premise: a fresh 200 answer with NO driver');
    assert.equal(S.q('[data-act="order-call"]'), null, '🔴 #557-1: a withdrawn contact is still offered');
    assert.ok(pinRaw(storage, w.oid), 'the device PIN is untouched (independent of the contact)');
  } finally { S.w.close(); }
});
test('#557-2 P1-SEAL-CONTACT: a guest\'s read is out when the page enters the bfcache ⇒ its late contact never lands in memory, and no private retry runs', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    const d = deferred(); w.hold = d.p;
    await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    assert.equal(w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, 1, 'premise: the read is out');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush();
    w.hold = null; d.resolve(); await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.priv, '🔴 #557-2: a contact answered into a sealed page landed in memory');
  } finally { S.w.close(); }
  const w2 = privWorld(); const B = await privBoot(w2);
  try {
    const d = deferred(); w2.hold = d.p;
    await goOut(w2, B.made[0]);
    B.S.w.dispatchEvent(pageEv(B.S.w, 'pagehide', true)); await flush();
    w2.fail = 503; w2.hold = null; d.resolve(); await flush(); await flush(60_000);
    assert.equal(w2.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, 1, '🔴 #557-2: a private retry ran after the seal');
  } finally { B.S.w.close(); }
});
test('#557-5 P3-RESTORE-EXPIRED: the active record expired (24 h) ⇒ the restore drops it AND its PIN (no orphan on the device)', async () => {
  const w = privWorld(); const { S, storage } = await privBoot(w);
  const oid = w.oid; S.w.close();
  assert.ok(pinRaw(storage, oid), 'premise: the placement PIN on the device');
  S.clock.t += 25 * 3600e3;
  const R = await privBoot(w, { storage, place: false });
  try {
    assert.equal(storage.getItem('capp:active_order'), null, 'premise: the expired record is dropped');
    assert.equal(pinRaw(storage, oid), null, '🔴 #557-5: the expired order\'s PIN is left on the device');
  } finally { R.S.w.close(); }
});
test('#557-7 P7-COALESCE: the tracker\'s epoch changes while a read is out ⇒ a refresh follows that read (never lost), and the old completion never clears the new flight', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    const out = opened(S);
    const d = deferred(); w.hold = d.p;
    const n1 = await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    await v7Assign(w, made[0], { uid: 'u_carlos2', phone: '+50497773344', s: 2, prev: n1 });
    assert.equal(w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, 1, 'premise: the epoch-2 trigger arrived while epoch 1\'s read was out');
    const n0 = w.answers.length; w.hold = null; d.resolve(); await waitAnswer(w, n0); await waitAnswer(w, n0 + 1);
    assert.equal(w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, 2, '🔴 #557-7: the epoch-2 refresh was lost');
    S.click('[data-act="order-call"]'); await flush();
    assert.deepEqual(out, ['tel:+50497773344'], 'the new driver\'s phone, under the new epoch');
  } finally { S.w.close(); }
});
test('#557-8 P8-VISIBLE: the app comes back to the foreground (hidden → visible) ⇒ the bounded private refresh runs', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    await goOut(w, made[0]);
    const n = w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length;
    await visible(S); await flush();
    assert.equal(w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, n + 1, '🔴 #557-8: no private read on a foreground resume');
  } finally { S.w.close(); }
});
test('#557-5/owner P3-CLAIM: a guest\'s read is out, she claims the order through the offer (the SAME order object, re-owned, the tab not sealed) ⇒ the guest PIN record is purged, the key gone, and the late answer writes nothing', async () => {
  const w = privWorld();
  const { storage, id, RT } = await guestPaidOrder({ charge: (b) => w.chargeFields(b) });
  assert.ok(/^\d{4}$/.test(String(w.fields.pin)) && typeof w.fields.order_key === 'string', 'premise: the hosted answer carried a PIN and a guest key');
  const fb = fakeFirebase(); const CT = await adminCt('u_new');
  const suFetch = async (u, i) => { const ep = u.split('?')[0].split('/').pop();
    const j = ep === 'getSignupConfig' ? { ok: true, terms_url: 'https://legal.test/t', privacy_url: 'https://legal.test/p', legal_ready: true, google_enabled: false }
      : ep === 'redeemSignupGrant' ? { ok: true, token: CT, is_new: true, name: 'Ana', completion: 'complete' } : { ok: true };
    return { status: 200, json: async () => j }; };
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid', tracking_token: 'tok_abcdefgh12' } : { ok: false }) });
  const { ES, made } = fakeES();
  const B = bootShell({ storage, auth: 'guest', runtime: { ...RT, rtdbBase: 'https://rtdb.test', orderPrivate: PRIV_EP }, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, readPublic: async () => ({ ok: false }),
    mountExtra: { loadSdk: fb.loadSdk, signupFetch: suFetch, EventSource: ES, payFetch: w.payFetch } });
  w.S = B;
  try {
    await flush(); await flush(); await flush(800);
    assert.ok(pinRaw(storage, id) && B.q('.mk-sheet .guestcard.offer'), 'premise: the paid return kept the PIN; the offer is shown');
    const d = deferred(); w.hold = d.p;
    await goOut(w, made[0]);
    assert.ok(w.reads.some((r) => r.url.startsWith(PRIV_EP) && r.headers['x-capp-order-key'] === w.fields.order_key), 'premise: the guest\'s read is out, by her key');
    B.click('[data-act="offer-create"]'); await flush(); await flush(); await flush();
    assert.ok(B.ui.state.member && B.ui.state.order && B.ui.state.order.owner === `u:${B.ui.state.member.uid}`, 'premise: the order was claimed (re-owned, same object)');
    assert.equal(pinRaw(storage, id), null, '🔴 #557-5: the guest-owned PIN record survives the claim');
    assert.equal(B.ui.state.order.key, null, 'the guest key leaves with the claim');
    w.hold = null; d.resolve(); await flush(); await flush(); await flush();
    assert.equal(pinRaw(storage, id), null, '🔴 #557 owner: the guest\'s late PIN landed after the claim');
  } finally { B.w.close(); }
});
test('#557-9 P2-AUTHZ: the Firebase Admin double keeps the authorization claims — a HANDHELD token (customer + handheld) is refused by the real member-auth (404, no PIN); the customer token reads', async () => {
  const w = privWorld({ uid: 'u_ana' });
  await w.reply({ order_id: 'XPH1', entry_mode: 'app', restaurant_id: 'x_pizza', mode: 'delivery' });
  const tok = (claims) => `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({ sub: 'u_ana', user_id: 'u_ana', exp: Math.floor((T0 + 3600e3) / 1000), ...claims })}.sig`;
  const ask = async (t) => { const r = await w.payFetch(`${PRIV_EP}?order_id=XPH1`, { method: 'GET', headers: { 'x-firebase-id-token': t } }); return [r.status, (await r.json()).pin]; };
  const [okSt, okPin] = await ask(tok({ customer: true }));
  assert.ok(okSt === 200 && /^\d{4}$/.test(String(okPin)), `premise: her customer token reads her PIN (${okSt})`);
  assert.deepEqual(await ask(tok({ customer: true, handheld: true })), [404, undefined], '🔴 #557-9: a handheld token read a customer\'s PIN');
});
test('#557-4 X-PRIV: her live order from ANOTHER device — the cross-device tracker gets V-6/V-7 through its own identity test (her token): the PIN from order time, the driver\'s actions; nothing private stored on this phone', async () => {
  const w = privWorld({ uid: 'u_ana', token: 'tk_XP-LIVE' });
  await w.reply({ order_id: 'XP-LIVE', entry_mode: 'app', restaurant_id: 'x_pizza', mode: 'delivery' }); await w.setStatus('preparing');
  assert.ok(/^\d{4}$/.test(String(w.fields.pin)), 'premise: her order (placed on her other phone) has a PIN on the server');
  const { S, made, storage } = await xdevBoot({ extra: { payFetch: w.payFetch }, rt: { orderPrivate: PRIV_EP } }); w.S = S;
  try {
    const out = opened(S);
    S.click('.tabbar [data-tab="orders"]'); await flush(); await flush();
    // the FIXTURE (advisor 12-06, the 1-in-18 flake on main: PIN 8321 inside the cached menu's etag): the PIN — 4 random digits from the REAL
    // writer — and the driver's phone appear in NO value stored before the private read; a colliding PIN is re-issued by the same writer
    // (its record removed, the order placed again). The strict scan of EVERY stored value below is unchanged
    const storedNow = () => { const v = []; for (let i = 0; i < storage.length; i++) v.push(String(storage.getItem(storage.key(i)))); return v; };
    assert.equal(w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, 0, 'fixture premise: no private read yet');
    for (let n = 0; storedNow().some((v) => v.includes(w.fields.pin)); n++) {
      assert.ok(n < 50, 'fixture: a PIN that collides with no stored value');
      await w.db.ref('delivery_pins/XP-LIVE').remove();
      await w.reply({ order_id: 'XP-LIVE', entry_mode: 'app', restaurant_id: 'x_pizza', mode: 'delivery' });
      assert.ok(/^\d{4}$/.test(String(w.fields.pin)), 'fixture: the writer re-issued a PIN');
    }
    assert.ok(!storedNow().some((v) => v.includes('96001122')), 'fixture: the driver\'s phone collides with no stored value');
    S.click('.ocard.active [data-act="go-order"][data-oid="XP-LIVE"]'); await flush(); await flush(); await flush();
    const n0 = w.answers.length; await waitAnswer(w, n0 - 1);
    const priv = w.reads.filter((r) => r.url.startsWith(PRIV_EP) && r.url.includes('XP-LIVE'));
    assert.ok(priv.length >= 1 && /\./.test(String(priv[0].headers['x-firebase-id-token'] || '')), '🔴 #557-4: the cross-device tracker never asks the private read (by her token)');
    assert.equal(txt(S.q('.pincard .pin')), w.fields.pin.split('').join(' '), '🔴 #557-4: her PIN on the cross-device tracker, from order time');
    await v7Assign(w, made.at(-1), { uid: 'u_carlos', phone: '+50496001122', TOKEN: 'tk_XP-LIVE' });
    S.click('[data-act="order-call"]'); await flush();
    assert.deepEqual(out, ['tel:+50496001122'], '🔴 #557-4: the driver\'s actions on the cross-device tracker');
    const vals = []; for (let i = 0; i < storage.length; i++) vals.push(String(storage.getItem(storage.key(i))));
    assert.ok(!vals.some((v) => v.includes(w.fields.pin) || v.includes('96001122')), '🔴 #557-4: nothing private of the cross-device order stored on this phone');
  } finally { S.w.close(); }
});
test('#557-7 P7-OWN-FLIGHT: read A is out, the screen is closed and reopened (read B starts); A completes FIRST ⇒ it never clears B\'s flight — a foreground trigger then waits for B (no parallel third read)', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    const d1 = deferred(); w.hold = d1.p;
    await goOut(w, made[0]);
    const n = () => w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length;
    assert.equal(n(), 1, 'premise: read A is out');
    const d2 = deferred(); w.hold = d2.p;
    S.click('[data-act="order-close"]'); await flush(); await flush();
    assert.equal(n(), 2, 'premise: the reopened list resumed the order — read B is out');
    d1.resolve(); await flush(); await flush(); await flush();
    await visible(S); await flush();
    assert.equal(n(), 2, '🔴 #557-7: A\'s completion cleared B\'s flight — a parallel read started');
    w.hold = null; d2.resolve(); await flush(); await flush(); await flush();
  } finally { S.w.close(); }
});
test('P3-WIPE (MEMBER_REC): a member\'s PIN record is one of her unkeyed member records — her sign-out\'s identity wipe takes it off the device', async () => {
  const w = privWorld({ uid: 'u_ana' }); const fb = fakeFirebase(); const srv = signupServer(ANA);
  const { S, storage } = await privBoot(w, { auth: 'unresolved', runtime: { ...SU_RUNTIME, rtdbBase: 'https://rtdb.test', orderPrivate: PRIV_EP }, extra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch },
    before: async (S) => { await flush(); await signInViaSheet(S); S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); S.click('.tabbar [data-tab="home"]'); await flush(); await flush(); } });
  try {
    assert.ok(pinRaw(storage, w.oid), 'premise: her placement PIN on the device');
    await fb.loadSdk().then(({ authMod }) => authMod.signOut()); await flush(); await flush(); await flush();
    assert.equal(pinRaw(storage, w.oid), null, '🔴 P3-WIPE: her PIN outlives her sign-out');
  } finally { S.w.close(); }
});

// ── Codex #558 (r2, REVISE, converging) repros ──
test('#558-1 P1-STOPPED: read A (with the contact) is held, the screen closes, the resumed read B answers NO driver (consent withdrawn), then A lands ⇒ A never restores the withdrawn phone', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    assert.ok(S.q('[data-act="order-call"]'), 'premise: the contact is shown');
    const d = deferred(); w.holdRes = d.p;
    await visible(S);
    assert.equal(w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, 2, 'premise: read A is out (its answer, with the contact, held)');
    w.holdRes = null; await w.db.ref('drivers/u_carlos/contact_consent').set(false);
    const n0 = w.answers.length;
    S.click('[data-act="order-close"]'); await flush(); await waitAnswer(w, n0);
    assert.ok(w.answers.length > n0 && !w.answers.at(-1).body.driver, 'premise: the resumed read B answered with NO driver');
    d.resolve(); await flush(); await flush(); await flush();
    assert.ok(!S.ui.state.priv, '🔴 #558-1: the stopped read A restored the withdrawn contact');
    S.click('.ocard.active [data-act="go-order"]'); await flush(); await flush();
    assert.equal(S.q('[data-act="order-call"]'), null, '🔴 #558-1: the withdrawn phone is offered again');
  } finally { S.w.close(); }
});
test('#558-2 P2-REPLACE: «Hacer otro pedido» and a NEW order B placed while A is live ⇒ A\'s PIN leaves the device with its record', async () => {
  const w = privWorld(); const { S, storage } = await privBoot(w);
  try {
    const a = w.oid; assert.ok(pinRaw(storage, a), 'premise: A\'s placement PIN');
    S.click('[data-act="order-again"]'); await flush(); await flush();
    await placePriv(S); await flush();
    assert.ok(w.oid !== a && S.ui.state.order && S.ui.state.order.order_id === w.oid, 'premise: B replaced A');
    assert.equal(pinRaw(storage, a), null, '🔴 #558-2: the displaced order\'s PIN is orphaned on the device');
  } finally { S.w.close(); }
});
test('#558-3 P2-TOKEN-SEAL: a member\'s read waits on her SDK token when the page enters the bfcache ⇒ no private request is dispatched after the seal', async () => {
  const w = privWorld({ uid: 'u_ana' }); const hold = { on: false, q: [] }; const fb = fakeFirebase({ hold }); const srv = signupServer(ANA);
  const { S, made } = await privBoot(w, { auth: 'unresolved', runtime: { ...SU_RUNTIME, rtdbBase: 'https://rtdb.test', orderPrivate: PRIV_EP }, extra: { loadSdk: fb.loadSdk, signupFetch: srv.fetch },
    before: async (S) => { await flush(); await signInViaSheet(S); S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); S.click('.tabbar [data-tab="home"]'); await flush(); await flush(); } });
  try {
    const n = () => w.reads.filter((r) => r.url.startsWith(PRIV_EP)).length, n0 = n();
    hold.on = true;
    await goOut(w, made[0]);
    assert.ok(hold.q.length >= 1 && n() === n0, 'premise: her read waits on the SDK token (nothing sent yet)');
    S.w.dispatchEvent(pageEv(S.w, 'pagehide', true)); await flush();
    hold.on = false; for (const r of hold.q.splice(0)) r(); await flush(); await flush(); await flush();
    assert.equal(n(), n0, '🔴 #558-3: a private request was dispatched after the seal');
  } finally { S.w.close(); }
});
test('#558-4 P2-KEY-TERMINAL: the order goes FINAL ⇒ the guest key leaves memory too (not only the device record)', async () => {
  const w = privWorld(); const { S, made } = await privBoot(w);
  try {
    assert.ok(typeof S.ui.state.order.key === 'string', 'premise: the guest key in memory');
    await goOut(w, made[0]);
    made[0].emit('put', '/status', 'delivered'); made[0].emit('put', '/delivered_at', S.clock.t); await flush();
    assert.ok(S.ui.state.order && S.ui.state.order.status === 'delivered', 'premise: the final screen stays');
    assert.equal(S.ui.state.order.key, null, '🔴 #558-4: the guest key survives the terminal state in memory');
  } finally { S.w.close(); }
});
// ── Codex #559: the two fence conditions the request identity does NOT subsume — Codex's killing cells ──
test('R3-STALE-ACCEPT (#559 → f557-02): the device\'s owner stamp moves under this guest tab with NO storage event, then a held §P answer (PIN + contact) lands ⇒ the PIN write discovers the stale stamp and seals the tab, and the contact is refused at the fence', async () => {
  const w = privWorld(); const { S, made, storage } = await privBoot(w);
  try {
    const d = deferred(); w.holdRes = d.p;
    await v7Assign(w, made[0], { uid: 'u_carlos', phone: '+50496001122' });
    assert.ok(w.reads.some((r) => r.url.startsWith(PRIV_EP)), 'premise: the read is out, its answer (PIN + contact) held');
    storage.setItem(OWNER, 'u:u_bob');   // another tab's stamp — the storage event never delivered to this tab
    w.holdRes = null; d.resolve(); await flush(); await flush(); await flush();
    assert.ok(S.replaced.length >= 1, 'premise: the PIN write found the stale stamp ⇒ the tab left (restart)');
    assert.ok(!S.ui.state.priv, '🔴 R3-STALE-ACCEPT: the contact landed in a tab that had just sealed');
  } finally { S.w.close(); }
});
test('R3-UNRESOLVED-PLACEMENT (#559 → f557-10): a hosted guest return while the SDK\'s auth is still UNRESOLVED ⇒ the placement\'s PIN is refused (the asking owner is unknown), never written ownerless', async () => {
  const w = privWorld();
  const { storage, id, RT } = await guestPaidOrder({ charge: (b) => w.chargeFields(b) });
  assert.ok(/^\d{4}$/.test(String(w.fields.pin)), 'premise: the hosted answer carried a PIN');
  const fb = fakeFirebase({ authGate: { q: [] } });
  const pay2 = async (u) => ({ status: 200, ok: true, json: async () => (u.startsWith('/x/s') ? { ok: true, state: 'paid', tracking_token: 'tok_abcdefgh12' } : { ok: false }) });
  const B = bootShell({ storage, auth: 'guest', runtime: { ...RT, orderPrivate: PRIV_EP }, apiFetch: pay2, search: `?pay=complete&order=${id}&t=pt_1`, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch, payFetch: w.payFetch } });
  w.S = B;
  try {
    await flush(); await flush(); await flush(800);
    assert.ok(B.ui.state.order && B.ui.state.order.order_id === id, 'premise: the paid return placed the order (auth still unresolved)');
    assert.equal(pinRaw(storage, id), null, '🔴 R3-UNRESOLVED-PLACEMENT: the PIN was written with no resolved owner');
  } finally { B.w.close(); }
});

// ── C-9a (BUILD-capp-C9 r3 §3.2–3.3, advisor split 12-05): the card path's cached availability (`capp:{rid}:sdk_pay:{stamp}`) is purged on
// the shell's REAL identity transitions — wipeIdentity (sign-out, switch) and stampAs (guest → member) — across EVERY restaurant, mounted
// or not, synchronously; and the shell hands each store's transport ITS generation (memberGen). Entries come from the REAL writer: capp-api's
// sdkPayStatus answered by the real sdkPayStatusCore over the honest RTDB model
const C9A = require('./capp-api.js');
const { makeHonestDb: c9Db } = require('../xpizza-functions/_honest-rtdb-model.js');
const { sdkPayStatusCore: c9Core } = require('../xpizza-functions/payments/sdk/sdk-pay-flag.js');
// C-9b (rule 29): the seed is the REAL writer as the identity it names — a member's read carries HER Bearer (a member with no readable token
// is C-9b's public-fallback case, which never stores a «true»), answered by the REAL sdkPayStatus wrapper routed by the headers SENT
async function c9Seed(storage, rid, uid, available) {
  const real = realSdkServer({ clock: { t: T0 }, members: uid ? { [TOK(uid)]: uid } : {}, rids: [rid] });
  await real.db.ref(`platform_config/sdk_pay/restaurants/${rid}`).set(available);
  const sent = [], who = uid ? { uid, idToken: TOK(uid) } : null;   // ONE member object (capp-api checks the member it asked for is still the one)
  const fetch = async (url, init) => { const headers = (init && init.headers) || {}; sent.push(headers); const r = await real.callHandler('sdkPayStatus', 'GET', headers, null, { restaurant_id: new URL(url).searchParams.get('restaurant_id') }); return { status: r.status, ok: true, json: async () => r.json }; };
  const api = C9A.createApi({ config: { restaurantId: rid, orderIdPrefix: 'TA', endpoints: { sdkPayStatus: 'https://fn.test/sdkPayStatus' } }, fetch, storage, now: () => T0, member: () => who });
  const a = await api.sdkPayStatus(); assert.ok(a && a.available === available, 'premise: the real writer stored the answer');
  assert.equal(Object.keys(sent[0]).some((h) => /^authorization$/i.test(h)), !!uid, 'premise: a member\'s seed is her authenticated read; a guest\'s carries none');
}
const c9Keys = (st) => [...st._m.keys()].filter((k) => /^capp:[^:]+:sdk_pay(?::|$)/.test(k)).sort();   // the test's own reading (C9-15 pins the module's pattern)

test('C9-4: a sign-out removes EVERY sdk_pay key (every restaurant, the pre-C-9 key too) before the reload; the next guest seeds nothing', async () => {
  const { S, fb, store } = await g7Boot();
  await c9Seed(store, 'x_pizza', 'u_ana', true); await c9Seed(store, 'rid_far', 'u_ana', true);
  store.setItem('capp:x_pizza:sdk_pay', JSON.stringify({ available: true, retry_after_s: 120, at: 1 }));   // a pre-C-9 entry (unstamped)
  assert.deepEqual(c9Keys(store), ['capp:rid_far:sdk_pay:u:u_ana', 'capp:x_pizza:sdk_pay', 'capp:x_pizza:sdk_pay:u:u_ana'], 'premise');
  S.click('[data-act="signout"]'); await flush(); await flush();
  assert.equal(fb.calls.out, 1, 'premise: the sign-out was confirmed');
  assert.deepEqual(c9Keys(store), [], '🔴 C9-4: sign-out removes every sdk_pay key, all restaurants');
  S.w.close();
  const g = C9A.createApi({ config: { restaurantId: 'x_pizza', endpoints: {} }, storage: store, member: () => null });
  assert.equal(g.sdkPayCached(), null, '🔴 C9-4: the guest after the sign-out seeds unknown — never the operator\'s «true»');
});

test('C9-5: member A → member B — A\'s entries are gone AT the switch, a restaurant never mounted included', async () => {
  const { S, fb, store } = await g7Boot();
  await c9Seed(store, 'x_pizza', 'u_ana', true); await c9Seed(store, 'rid_far', 'u_ana', true);
  assert.deepEqual(c9Keys(store), ['capp:rid_far:sdk_pay:u:u_ana', 'capp:x_pizza:sdk_pay:u:u_ana'], 'premise (C-9b: no longer vacuous): A\'s entries, two restaurants');
  store.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_b' }));
  const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_b'); await flush(); await flush();
  assert.equal(S.replaced.length, 1, 'premise: the switch restarted the app');
  assert.deepEqual(c9Keys(store), [], '🔴 C9-5: unmounted restaurants purged');
  S.w.close();
});

test('C9-6 (shell): guest → member — the guest-stamped entries are gone at the stamp change; the member never reads them', async () => {
  const fb = fakeFirebase(); const storage = memStorage();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  await c9Seed(storage, 'x_pizza', null, false); await c9Seed(storage, 'rid_far', null, false);
  assert.deepEqual(c9Keys(storage), ['capp:rid_far:sdk_pay:guest', 'capp:x_pizza:sdk_pay:guest'], 'premise: the guest\'s answers');
  await signInViaSheet(S); S.click(suHost(S).querySelector('[data-su="finish"]')); await flush(); await flush();
  assert.equal(storage.getItem('capp:member_owner'), 'u:u_ana', 'premise: the device is now hers');
  assert.deepEqual(c9Keys(storage), [], '🔴 C9-6: the guest\'s entries are gone at the stamp change, every restaurant');
  S.w.close();
});

test('C9-8 (shell): every store transport gets the shell\'s identity GENERATION — it moves at a sign-in', async () => {
  const fb = fakeFirebase(); const storage = memStorage();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  // the store's transport is built by whichever capp-api the page resolved (the window's, or the module a required capp-ui loads): both watched
  const seen = [], undo = [];
  for (const mod of [S.w.CappApi, C9A]) { if (!mod) continue; const orig = mod.createApi; mod.createApi = (x) => { seen.push(x); return orig(x); }; undo.push(() => { mod.createApi = orig; }); }
  try {
  S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
  { const ui = S.ui.store().ui; const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat))); S.click(`.qty-add-btn[data-id="${plain.key}"]`); await flush(); }   // the store resolves its transport (lazily) at its first cart action
  const o = seen[seen.length - 1];
  assert.ok(o && typeof o.identityGen === 'function', '🔴 C9-8: the mounted store\'s transport is handed the shell\'s generation');
  const g0 = o.identityGen();
  assert.ok(Number.isInteger(g0), 'a number');
  storage.setItem('capp:member_complete', JSON.stringify({ v: 1, uid: 'u_ana' }));   // an account on record: the SDK's sign-in admits her (no sheet: the store stays mounted)
  { const { authMod } = await fb.loadSdk(); await authMod.signInWithCustomToken(null, 'ct:u_ana'); } await flush(); await flush();
  assert.equal(S.ui.state.member && S.ui.state.member.uid, 'u_ana', 'premise: admitted');
  assert.notEqual(o.identityGen(), g0, '🔴 C9-8: the generation moves at an admission (an answer asked before it is dropped)');
  } finally { for (const u of undo) u(); S.w.close(); }
});

// Codex #687 P2-1: the cached availability sits inside the shell's ownership fence (memberKey) — another tab makes the device B's (no storage
// event here yet); this guest tab's delayed answer, through the REAL shell storage wrapper, is refused and the tab restarts, like every member record
test('C9-16 (shell, Codex #687 P2-1): a stale tab\'s late guest answer never recreates `sdk_pay:guest` on a device another identity owns — it restarts', async () => {
  const fb = fakeFirebase(); const storage = memStorage();
  const S = bootShell({ auth: 'unresolved', storage, runtime: SU_RUNTIME, mountExtra: { loadSdk: fb.loadSdk, signupFetch: signupServer(ANA).fetch } }); await flush(); await flush();
  const seen = [], undo = [];
  for (const mod of [S.w.CappApi, C9A]) { if (!mod) continue; const orig = mod.createApi; mod.createApi = (x) => { seen.push(x); return orig(x); }; undo.push(() => { mod.createApi = orig; }); }
  try {
    S.click('.rlist .rcard[data-rid="x_pizza"]'); await flush(); await flush();
    { const ui = S.ui.store().ui; const plain = ui.menu.dishes.find((d) => !d.launcher && !d.variantOf && !ui.menu.pickupOnlyCats.has(String(d.cat))); S.click(`.qty-add-btn[data-id="${plain.key}"]`); await flush(); }
    const o = seen[seen.length - 1];
    assert.ok(o && o.storage && o.storage !== storage && typeof o.identityGen === 'function', 'premise: the store\'s transport has the shell\'s storage WRAPPER and generation');
    assert.equal(storage.getItem(OWNER), 'guest', 'premise: the device is the guest\'s');
    const db = c9Db({ platform_config: { sdk_pay: { available: true, retry_after_s: 120, restaurants: { x_pizza: false } } } });
    let hold = null;
    const fetch = async (url) => { if (hold) await hold; const q = new URL(url).searchParams.get('restaurant_id'); const json = await c9Core(db, q === null ? undefined : q); return { status: 200, ok: true, json: async () => json }; };
    const api = C9A.createApi({ config: { restaurantId: 'x_pizza', orderIdPrefix: 'TA', endpoints: { sdkPayStatus: 'https://fn.test/sdkPayStatus' } }, fetch, storage: o.storage, member: () => null, identityGen: o.identityGen });
    assert.equal((await api.sdkPayStatus()).available, false, 'premise (control): the real core answers «false»');
    assert.deepEqual(c9Keys(storage), ['capp:x_pizza:sdk_pay:guest'], 'control: while the device is hers, the guest\'s answer IS stored through the wrapper');
    storage.removeItem('capp:x_pizza:sdk_pay:guest');
    let release = null; hold = new Promise((r) => { release = r; });
    const pending = api.sdkPayStatus(); await flush();
    storage.setItem(OWNER, 'u:u_bea');   // another tab: the device is B's now (raw store — no storage event reaches this tab yet)
    assert.equal(S.replaced.length, 0, 'premise: this tab has NOT heard of the change');
    release(); await pending.catch(() => null); await flush(); await flush();
    assert.deepEqual(c9Keys(storage), [], '🔴 C9-16: the stale guest answer recreated `sdk_pay:guest` on B\'s device');
    assert.equal(S.replaced.length, 1, '🔴 C9-16: the stale writer restarts (the ownership fence), as for every member record');
    assert.equal(storage.getItem(OWNER), 'u:u_bea', 'B\'s stamp is untouched');
  } finally { for (const u of undo) u(); S.w.close(); }
});
