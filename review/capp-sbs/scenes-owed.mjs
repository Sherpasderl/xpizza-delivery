// THE OWED SLOT (advisor 11-14, `--set owed`): the scenes no earlier set draws — D-3 r3 9.1 pills («Más pedido» + «N %», dish-stats),
// 9.5 «Suelen pedirse juntos» (dish-stats), «Direcciones» (C-DIR-1: v6 :2170, the sheet, the seeded checkout row) and the C-2 rider
// name's 24-char fit (rule 16b at 390, light + dark). Overlaid by the slot script onto an extraction of EACH target tip: a scene's
// fixtures live on ITS branch and are read only when that scene runs (importing this file on another tree reads nothing).
// Fixtures are the real writers' outputs: fixtures/dish-stats (3a's producer + serve path), fixtures/addr (3a's profile writers), and
// the rider row = 3a's REAL getMyOrders list handler over 3a's REAL writeDeliveryAttribution (feat/my-orders-3a, ref-loaded through
// customer-app/test/ref-require.mjs — git runs in SBS_REPO, the real worktree, since an extraction is not a repository).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { MEMBER_SEED, memberExtra, sbsNow, s2Extra } from './fixtures.mjs';
import { frame, v6, pairPhone } from './scenes.mjs';
import { homeReady, click, toCheckout, pinSet, scrollEnd, GEO } from './scenes-s2.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..', '..');
const readFx = (rel) => { const f = path.join(process.env.SBS_REPO || ROOT, rel);   /* --set launch: SBS_REPO = the tip under test (its fixtures) */ if (!fs.existsSync(f)) throw new Error(`owed: ${rel} is not on this tip (run the scene on its branch)`); return JSON.parse(fs.readFileSync(f, 'utf8')); };
const lightOnly = (m) => (theme) => (theme === 'light' ? m : null);
const both = (m) => () => m;
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const openStore = (rid) => [homeReady, { run: `(document.querySelector('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="${rid}"]') || document.querySelector('.rlist .rcard[data-rid="${rid}"]')).click()` },
  { until: 'document.querySelector(".sinfo, #top .info")', ms: 20000 }, { wait: 500 }];
// rule 16b, measured in the page: every visible text box under `root` — clipped (scrollWidth > clientWidth), its rendered line count
// (merged client rects), and any two sibling boxes that overlap. Reported on the row for the classification; the functional checks are in verify
const FIT = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}');
  const lines = (el) => { const r = document.createRange(); r.selectNodeContents(el); const tops = [], box = el.getBoundingClientRect(); for (const b of r.getClientRects()) { if (b.width < 1 || b.top >= box.bottom - 1) continue;   /* a line a clamp hides is not drawn */ if (!tops.some((t) => Math.abs(t - b.top) < 4)) tops.push(b.top); } return tops.length; };
  const out = []; for (const el of R.querySelectorAll('*')) { if (!el.childNodes.length || [...el.childNodes].every((n) => n.nodeType !== 3 || !n.textContent.trim())) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || !el.getClientRects().length) continue;
    out.push({ text: el.textContent.trim().slice(0, 60), cls: el.className && String(el.className).slice(0, 40), clipped: el.scrollWidth > el.clientWidth + 1 && cs.overflow !== 'visible', lines: lines(el) }); }
  return out; })()`;

// ── 9.1 pills (feat/capp-dish-stats): x_pizza on the generated xp_orders envelope (3a's real producer: top_rank 1–3 + one dish ≥ 80 %) ──
const PILLS_PROBE = `(() => { const rows = [...document.querySelectorAll('[id^="dish-"]')].map((r) => ({ name: (r.querySelector('.nm') || {}).textContent, pills: [...r.querySelectorAll('.pills .pill')].filter((p) => getComputedStyle(p).visibility !== 'hidden').map((p) => p.textContent), h: r.offsetHeight })).filter((r) => r.pills.length);
  return { rows, fit: ${FIT('.content, .scroller')} }; })()`;
const pillsVerify = (row) => {
  const r = row.probe && row.probe.rows; if (!r || !r.length) throw new Error('9.1: no pills drawn');
  if (!r.some((x) => x.pills[0] === 'Más pedido' && /^\d+ % lo recomienda$/.test(x.pills[1] || ''))) throw new Error('9.1: «Más pedido» then «N %» not found on one row');
  if (r.filter((x) => x.pills.includes('Más pedido')).length !== 3) throw new Error('9.1: «Más pedido» on exactly the store\'s top 3');
};
const pillsFx = () => ({ menuOverride: (rid) => (rid === 'x_pizza' ? readFx('customer-app/fixtures/dish-stats/dish-stats.json').scenarios.xp_orders : null) });

// ── 9.5 upsell (feat/capp-dish-stats): la_musa on lm_pairs; the main (dimsum_01) added through its own «+» ──
const addMain = { run: `(() => { const r = [...document.querySelectorAll('[id^="dish-"]')].find((x) => (x.querySelector('.nm') || {}).textContent === 'Sichuan Spicy Wonton'); if (!r) throw new Error('premise: the main on the menu'); const b = r.querySelector('[data-act="inc"]'); if (!b) throw new Error('premise: its «+»'); b.click(); })()` };
const UPS_PROBE = (scope) => `(() => { const u = document.querySelector('${scope} .upsell'); if (!u) return { cards: [] };
  const kids = [...u.parentElement.children].map((e) => e.className.split(' ')[0]);
  return { h3: u.querySelector('h3').textContent, cards: [...u.querySelectorAll('.ucard')].map((c) => [c.querySelector('.nm').textContent, c.querySelector('.pr').textContent]), next: kids[kids.indexOf('upsell') + 1], fit: ${FIT('.upsell')} }; })()`;
// owed SBS 11-14 (advisor 16b ruling): the LONG-NAME card — lm_pairs_long (3a's real publish with soft_04 renamed, fixture at 2759d0f4c);
// main2 «Pork Belly Buns» pairs Sprite + «Limonada de hierbabuena con jengibre»: the name is a 2-line clamp, the row stays even
const upsLongFx = () => ({ menuOverride: (rid) => (rid === 'la_musa' ? readFx('customer-app/fixtures/dish-stats/dish-stats.json').scenarios.lm_pairs_long : null) });
const addMain2 = { run: `(() => { const r = [...document.querySelectorAll('[id^="dish-"]')].find((x) => (x.querySelector('.nm') || {}).textContent === 'Pork Belly Buns'); if (!r) throw new Error('premise: main2 on the menu'); const b = r.querySelector('[data-act="inc"]'); if (!b) throw new Error('premise: its «+»'); b.click(); })()` };
const LONG_PAIR = 'Limonada de hierbabuena con jengibre';
const upsLongVerify = (row) => {
  const p = row.probe; if (!p || p.h3 !== 'Suelen pedirse juntos') throw new Error('9.5 long: no section');
  if (!p.cards.some((c) => c[0] === LONG_PAIR)) throw new Error(`9.5 long: the long-named pair is not a card (${JSON.stringify(p.cards)})`);
  const f = (p.fit || []).find((x) => x.text === LONG_PAIR);
  if (f && f.lines > 2) throw new Error(`16b: the long name runs ${f.lines} lines (the clamp is 2)`);
};
const upsVerify = (row) => {
  const p = row.probe; if (!p || p.h3 !== 'Suelen pedirse juntos') throw new Error('9.5: no section');
  if (p.cards.length !== 3) throw new Error(`9.5: ${p.cards.length} cards (want the 3 pairs)`);
  if (p.next !== 'ctot') throw new Error('9.5: not right before the totals');
};
const upsFx = () => ({ menuOverride: (rid) => (rid === 'la_musa' ? readFx('customer-app/fixtures/dish-stats/dish-stats.json').scenarios.lm_pairs : null) });

// ── «Direcciones» (feat/capp-direcciones): the member's book from fixtures/addr (3a's real writers), Casa the default ──
// slot 11-14 (harness fix): the member checkout's last-tip leaf (rule 20's read on this branch) answered by the S2 fixture's own
// owner-read route (u_ana's path + the run's member token; null = no preference) — the read was unmapped, never a product change
const addrFx = () => { const A = readFx('customer-app/fixtures/addr/addr.json').scenarios, base = memberExtra({ favorites: 'read_empty' }), s2 = s2Extra({});
  return { quote: true, extra: (req, u) => {
    if (u.host.endsWith('firebaseio.com') && /^\/user_private\/[^/]+\/last_tip\.json$/.test(u.pathname)) return s2(req, u);
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyProfile') && req.method === 'GET') return json(A.profile_default_casa.body, A.profile_default_casa.status);
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/useMyAddress') && req.method === 'POST') { let id = null; try { id = JSON.parse(req.postData || '{}').id; } catch (_) {} const s = Object.values(A).find((x) => x.body && x.body.default_address === id) || A.use_unknown; return json(s.body, s.status); }
    return base(req, u); } }; };
// slot 11-22 (advisor c, traced): the pill alone can come from the profile cache before the BOOK lands — a list opened then is frozen empty
// (rule 7). Ready = the real writer's device copy (bookSave writes capp:addr:<uid> once readBook lands), never a longer wait
const bookReady = { until: 'document.querySelector("[data-act=addr]") && !/Agregá tu dirección/.test(document.body.innerText) && Object.keys(localStorage).some((k) => k.startsWith("capp:addr:"))', ms: 15000 };
// slot 11-14 (harness fix): with the book's default (Casa) the checkout carries its pin AND its details («Detalles adicionales» is the
// saved row, no #f-details field) — so no pin / details steps; the frame waits for the priced Total
const toCheckoutBook = [...toCheckout.slice(0, toCheckout.length - pinSet.length), { until: 'document.querySelector("[data-act=editdetails]") || document.getElementById("f-details")', ms: 10000 },
  { until: '/Total\\s*L\\s*[1-9]/.test(document.querySelector(".flow").innerText)', ms: 15000 }, { wait: 400 }];
const v6Member = (label, after = '') => ({ ...v6(label), run: `${v6(label).run}; S.client = 'member'; render(); ${after}` });

// ── C-2 rider name (feat/capp-rider-name): a 24-character first name through the real writer + list handler ──
const NAME24 = 'María Fernanda Guadalupe';   // 24 characters: the server's normFirstName maximum (driver-first-name.js MAX)
const MO_REF = '544732baa6ab200cd70892d4f3ffe0dc6948278a', RIDER_ID = 'XPZ261113-RIDR01';
let RIDER = null;
const riderBody = () => RIDER || (RIDER = (async () => {
  const repo = process.env.SBS_REPO || path.join(os.homedir(), 'Downloads/xpizza-capp-d4');
  const { refLoader } = await import(path.join(ROOT, 'customer-app/test/ref-require.mjs'));
  const { fakeRtdb } = await import(path.join(ROOT, 'customer-app/test/fake-rtdb.mjs'));
  const { placeRealWith } = await import(path.join(ROOT, 'customer-app/test/place-real.mjs'));
  const fr = createRequire(path.join(ROOT, 'xpizza-functions/x.js'));
  const RC = { P: fr('./delivery/delivery-pricing'), DW: fr('./delivery/delivery-wire'), FP: fr('./factura/pricing'), MP: fr('./menu-pricing'), CB: fr('./create-order-build'), MZ: fr('./materialize') };
  const L = refLoader(repo, MO_REF), MO = L.require('xpizza-functions/my-orders.js'), DA = L.require('xpizza-functions/driver-attribution.js');
  const db = {}, orders = {}, T0 = sbsNow();
  placeRealWith(RC, T0, db, orders, 'u_ana', RIDER_ID, { ts: T0 - 2 * 3600e3 });
  const w = await DA.writeDeliveryAttribution(fakeRtdb({ orders, driver_accounts: { drv_sbs: { first_name: NAME24 } } }), RIDER_ID, 'drv_sbs');
  if (!w.written || w.first !== NAME24) throw new Error('owed C-2: the writer did not stamp the 24-char name');
  const r = { status: null, body: null }, res = { set() { return res; }, status(c) { r.status = c; return res; }, json(b) { r.body = JSON.parse(JSON.stringify(b)); return res; } };
  const { getMyOrders } = MO.makeMyOrders({ getDatabase: () => fakeRtdb({ user_orders: db, orders }), getAuth: () => ({ verifyIdToken: async () => ({ uid: 'u_ana', customer: true }) }),
    checkRateLimit: async () => ({ allowed: true }), resolveContext: async () => null });
  await getMyOrders({ method: 'GET', query: { context: 'platform' }, body: {}, get: () => 'tok' }, res);
  const row = r.body && r.body.past && r.body.past.find((x) => x.order_id === RIDER_ID);
  if (r.status !== 200 || !row || row.driver_first_name !== NAME24) throw new Error('owed C-2: the real list handler did not serve the name');
  return r.body;
})());
const riderFx = () => { const base = memberExtra({ favorites: 'read_empty' });   // slot 11-18: the signed-in app reads favorites (was unmapped)
  return { extra: (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyOrders') && req.method === 'GET' && !u.searchParams.get('order_id')) return riderBody().then((b) => json(b));
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyRating') && req.method === 'GET' && u.searchParams.get('order_id') === RIDER_ID) return json({ ok: true, rating: null, can_rate: true, editable_until: sbsNow() + 5 * 86400e3 });
    return base(req, u); } }; };
const RIDER_PROBE = `(() => { const b = document.querySelector('#layer [data-act="rate-del"]'); if (!b) throw new Error('no delivery row'); const row = b.closest('.rrow2'), t = row.querySelector('.t');
  const a = t.getBoundingClientRect(), th = [...row.querySelectorAll('[data-act="rate-del"]')].map((x) => x.getBoundingClientRect());
  /* Codex #143 / #144 (slot 11-18): the NAME box itself — every line box of .who inside the text column, none under a thumb */
  const who = t.querySelector('.who'), wr = who ? [...who.getClientRects()].filter((x) => x.width >= 1) : [], hit = (x, y) => x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top;
  return { text: t.textContent, clipped: t.scrollWidth > t.clientWidth + 1, overlap: th.some((x) => hit(x, a)), who: !!who, whoLines: wr.length,
    whoOut: wr.filter((x) => x.left < a.left - 0.5 || x.right > a.right + 0.5).map((x) => [Math.round(x.left), Math.round(x.right), Math.round(a.left), Math.round(a.right)]),
    whoUnderThumb: wr.some((x) => th.some((y) => hit(x, y))), fit: ${FIT('#layer .rate')} }; })()`;
const riderVerify = (row) => {
  const p = row.probe; if (!p) throw new Error('C-2: no probe');
  if (p.text !== `Tu repartidor, ${NAME24}`) throw new Error(`C-2: the row reads «${p.text}»`);
  if (p.clipped) throw new Error('C-2 (16b): the name is clipped');
  if (p.overlap) throw new Error('C-2 (16b): the name runs under the thumbs');
  if (!p.who || !p.whoLines) throw new Error('C-2: no .who name box drawn');
  if (p.whoOut.length) throw new Error(`C-2 (Codex #143): the name box leaves the text column — ${JSON.stringify(p.whoOut)}`);
  if (p.whoUnderThumb) throw new Error('C-2 (Codex #143): the name box overlaps a thumb');
};

export const OWED_SCENES = [
  // 9.1 pills — vs D-3 r3 frame r1 (MOCKUP-capp-desktop-D3-r3.html:1231): the phone pair + the desk window
  { name: 'OW-pills-phone-390', branch: 'feat/capp-dish-stats', pkg: 'A', width: 390, height: 844, fixtures: pillsFx, steps: openStore('x_pizza'), probe: PILLS_PROBE, verify: pillsVerify, themes: ['light', 'dark'], mock: lightOnly(pairPhone('r1')) },
  { name: 'OW-pills-desk-1440', branch: 'feat/capp-dish-stats', pkg: 'A', width: 1440, height: 900, fixtures: pillsFx, steps: openStore('x_pizza'), probe: PILLS_PROBE, verify: pillsVerify, themes: ['light', 'dark'], mock: lightOnly(frame('r1')) },
  // 9.5 upsell — vs frame r5 (D3-r3:1241; cartSheetPhone :1217 / storeUpsell :1216)
  { name: 'OW-upsell-sheet-390', branch: 'feat/capp-dish-stats', pkg: 'A', width: 390, height: 844, fixtures: upsFx, steps: [...openStore('la_musa'), addMain, { wait: 400 }, click('#cart-bar'), { until: 'document.querySelector("#layer .upsell")', ms: 8000 }], probe: UPS_PROBE('#layer'), verify: upsVerify, themes: ['light', 'dark'], mock: lightOnly(pairPhone('r5')) },
  { name: 'OW-upsell-desk-1440', branch: 'feat/capp-dish-stats', pkg: 'A', width: 1440, height: 900, fixtures: upsFx, steps: [...openStore('la_musa'), addMain, { until: 'document.querySelector(".deskcart .upsell")', ms: 8000 }], probe: UPS_PROBE('.deskcart'), verify: upsVerify, themes: ['light', 'dark'], mock: lightOnly(frame('r5')) },
  { name: 'OW-upsell-long-390', branch: 'feat/capp-dish-stats', pkg: 'A', width: 390, height: 844, fixtures: upsLongFx, steps: [...openStore('la_musa'), addMain2, { wait: 400 }, click('#cart-bar'), { until: 'document.querySelector("#layer .upsell")', ms: 8000 }], probe: UPS_PROBE('#layer'), verify: upsLongVerify, themes: ['light', 'dark'], mock: null, note: 'owed SBS 11-14: the long-name card (16b: a 2-line clamp, the row even) — a fit probe, no mockup frame draws it' },
  { name: 'OW-upsell-long-1440', branch: 'feat/capp-dish-stats', pkg: 'A', width: 1440, height: 900, fixtures: upsLongFx, steps: [...openStore('la_musa'), addMain2, { until: 'document.querySelector(".deskcart .upsell")', ms: 8000 }], probe: UPS_PROBE('.deskcart'), verify: upsLongVerify, themes: ['light', 'dark'], mock: null, note: 'owed SBS 11-14: the long-name card in the desk aside (16b fit probe)' },
  // «Direcciones» — vs v6 :2170 (the page), :2181-2183 (the sheet, opened from :1555), :1845 (the checkout's saved row)
  { name: 'OW-dir-page-390', branch: 'feat/capp-direcciones', pkg: 'A', width: 390, height: 844, seed: MEMBER_SEED(), fixtures: addrFx, steps: [homeReady, bookReady, click('.tabbar [data-tab="account"]'), { until: 'document.querySelector("[data-act=addresses]")', ms: 8000 }, click('[data-act="addresses"]'), { until: 'document.querySelector("[data-act=addresses-back]")', ms: 8000 }], probe: FIT('#app'), themes: ['light', 'dark'], mock: both(v6Member('Direcciones')) },
  { name: 'OW-dir-sheet-390', branch: 'feat/capp-direcciones', pkg: 'A', width: 390, height: 844, seed: MEMBER_SEED(), fixtures: addrFx, steps: [homeReady, bookReady, { wait: 400 }, click('[data-act="addr"]'), { until: 'document.querySelector("#layer [data-act=addr-use]")', ms: 15000 }], probe: FIT('#layer'), themes: ['light', 'dark'], mock: both(v6Member('Inicio', 'document.querySelector(\'[data-act="addr"]\').click();')) },
  { name: 'OW-dir-checkout-390', branch: 'feat/capp-direcciones', pkg: 'A', width: 390, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: addrFx, steps: [bookReady, ...toCheckoutBook], probe: FIT('.flow'), themes: ['light', 'dark'], mock: both(v6Member('Checkout con cuenta (La Musa, premio)')) },
  // slot 11-14 harness fix: the priced rows (Envío, Total) sit below the fold at 390 — the same checkout scrolled to its end, the mock too
  { name: 'OW-dir-checkout-end-390', branch: 'feat/capp-direcciones', pkg: 'A', width: 390, height: 844, seed: MEMBER_SEED(), geo: GEO, fixtures: addrFx, steps: [bookReady, ...toCheckoutBook, ...scrollEnd], probe: FIT('.flow'), themes: ['light', 'dark'], mock: both(v6Member('Checkout con cuenta (La Musa, premio)', 'for (const e of document.querySelectorAll(".flow, .scroller")) e.scrollTop = e.scrollHeight;')) },
  // C-2 rider name, 24 characters — vs frame r2 (D3-r3:1233), the phone; 16b at 390, light AND dark (the fit is judged on both)
  { name: 'OW-rider24-390', branch: 'feat/capp-rider-name', pkg: 'A', width: 390, height: 844, seed: MEMBER_SEED(), fixtures: riderFx, steps: [homeReady, click('.tabbar [data-tab="orders"]'), { until: `document.querySelector('.orow .rate-go[data-oid="${RIDER_ID}"]')`, ms: 15000 }, click(`.orow .rate-go[data-oid="${RIDER_ID}"]`), { until: 'document.querySelector("#layer .rate")', ms: 8000 }], probe: RIDER_PROBE, verify: riderVerify, themes: ['light', 'dark'], mock: lightOnly(pairPhone('r2', 1)) },   /* slot 11-14 harness fix: r2's phone 2 = the rating sheet (phone 1 is «Entregado») */
  { name: 'OW-rider24-320', branch: 'feat/capp-rider-name', pkg: 'A', width: 320, height: 844, seed: MEMBER_SEED(), fixtures: riderFx, steps: [homeReady, click('.tabbar [data-tab="orders"]'), { until: `document.querySelector('.orow .rate-go[data-oid="${RIDER_ID}"]')`, ms: 15000 }, click(`.orow .rate-go[data-oid="${RIDER_ID}"]`), { until: 'document.querySelector("#layer .rate")', ms: 8000 }], probe: RIDER_PROBE, verify: riderVerify, themes: ['light', 'dark'], mock: null, note: 'Codex #143/#144 gate: the name box inside the column, clear of the thumbs at 320 px' },   /* slot 11-14 harness fix: r2's phone 2 = the rating sheet (phone 1 is «Entregado») */
  { name: 'OW-rider24-360', branch: 'feat/capp-rider-name', pkg: 'A', width: 360, height: 844, seed: MEMBER_SEED(), fixtures: riderFx, steps: [homeReady, click('.tabbar [data-tab="orders"]'), { until: `document.querySelector('.orow .rate-go[data-oid="${RIDER_ID}"]')`, ms: 15000 }, click(`.orow .rate-go[data-oid="${RIDER_ID}"]`), { until: 'document.querySelector("#layer .rate")', ms: 8000 }], probe: RIDER_PROBE, verify: riderVerify, themes: ['light', 'dark'], mock: null, note: 'Codex #143/#144 gate: the name box inside the column, clear of the thumbs at 360 px' },   /* slot 11-14 harness fix: r2's phone 2 = the rating sheet (phone 1 is «Entregado») */
];
export { addrFx, bookReady, toCheckoutBook, v6Member };   // + scenes-owed2.mjs («Direcciones» (b): the member row + «Cambiar»)
