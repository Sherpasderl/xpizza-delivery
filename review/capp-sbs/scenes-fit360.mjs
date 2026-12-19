// `--set fit360` (advisor 12-14, found by the arrival slot's SBS): two 16b checks at phone widths, light + dark.
//   · TRACKER TITLES — the order screen at every delivery status the tracker draws, at 360 (and 390): v6's .mk-title never leaves its last
//     word alone on a line (it goes through capp-text.js noOrphan; «Tu pedido se está preparando» orphaned «preparando» at 360)
//   · PAGO PICKER, UNOPENED — the checkout's «Forma de pago» rows before a tender is chosen, at 360 and 390: «Recomendado» sits on the
//     «Pagar en línea» label's line (v6 draws it inline). Measured TWO ways: the shared 16b probe, and the geometry itself (the chip's box
//     overlaps the label's line box vertically and starts after the label's last glyph) — so a probe artifact can never decide it
// INJECTIONS (the arrival set's proven path, scenes-arrival.mjs: a MEMBER cash delivery — no sdkPay flag needed): createOrder ⇒ ok + the
// scene's tracking token; order_tracking/{token} = the REAL create-order-build node at the scene's status (served as the REST stream does);
// the §P private read = the REAL getOrderPrivate handler over an EMPTY honest RTDB (its own 404: no contact); getMyProfile = the real addr
// fixture's empty book. (r1 reused s2's card placement, which needs an sdkPay bundle: every scene stalled at its first wait — slot A 12-14.)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, chainExtra, sbsNow } from './fixtures.mjs';
import { pinSet, homeReady, GEO } from './scenes-s2.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FN_REQ = createRequire(path.join(ROOT, 'xpizza-functions', 'x.js'));
const PROFILE = JSON.parse(readFileSync(path.join(ROOT, 'customer-app/fixtures/addr/addr.json'), 'utf8')).scenarios.profile_empty;
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const PRIV = (() => { const { makeOrderPrivate } = FN_REQ('./order-private'), { makeHonestDb } = FN_REQ('./_honest-rtdb-model'); const db = makeHonestDb({});
  return makeOrderPrivate({ getDatabase: () => db, verifyIdToken: async () => { throw new Error('not reached: no order'); }, now: () => sbsNow() }); })();
async function privAnswer(req, u) {
  const res = { code: 0, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  const h = req.headers || {}; await PRIV.getOrderPrivate({ method: req.method, query: Object.fromEntries(u.searchParams), get: (k) => h[String(k).toLowerCase()] }, res);
  return json(res.body, res.code);
}
const TOKEN = 'tok_sbsFit360t01';
const sse = (data) => ({ status: 200, body: `event: put\ndata: ${JSON.stringify({ path: '/', data })}\n\n`, type: 'text/event-stream', headers: [{ name: 'Cache-Control', value: 'no-cache' }] });
function trackingRec(status) {   // the REAL writer's public node, on the status path index.js writes
  const { buildCreateOrderUpdates } = FN_REQ('./create-order-build'), { orderBreakdownCents } = FN_REQ('./order-money');
  const fields = { customer_name: 'Ana', customer_phone: '96123344', customer_email: 'ana.perez@gmail.com', notes: '', pickup_time: 'standard', items_text: '1x Plato',
    payment_method: 'cash', address_detected: 'Col. Jardines del Valle, SPS', address_details: 'Portón negro', maps_link: 'm', waze_link: 'w', items: [{ name: 'Plato', qty: 1 }] };
  const u = buildCreateOrderUpdates({ orderId: 'XP-SBS-F360', orderType: 'delivery', now: sbsNow(), trackingToken: TOKEN, total: 486, lat: 15.52, lng: -88.04, fields,
    hubSnap: { hub_lat: 15.5, hub_lng: -88.0, restaurant_name: 'X. Pizza', restaurant_phone: '+504' }, restaurantId: 'x_pizza', priceBreakdown: orderBreakdownCents(486, 'x_pizza'),
    facturaPriced: { items: [] }, cashTenderedCents: 48600, freeOrder: false, rewardStamp: {} });
  const rec = u[`order_tracking/${TOKEN}`]; if (!rec || rec.status !== 'new') throw new Error('fit360 SBS: the writer wrote no tracking node');
  return { ...rec, status, ...(status === 'out_for_delivery' ? { driver_name: 'Pedro', is_active_drop: true } : {}) };
}
const base = (status) => (req, u) => {
  if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getOrderPrivate')) return privAnswer(req, u);
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/getMyProfile')) return json(PROFILE.body, PROFILE.status);
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'POST' && u.pathname.endsWith('/createOrder')) {
    let b = null; try { b = JSON.parse(req.postData || 'null'); } catch (_) { b = null; }
    if (b && typeof b.order_id === 'string') return json({ ok: true, order_id: b.order_id, tracking_token: TOKEN });
  }
  if (u.host.endsWith('firebaseio.com') && u.pathname === `/order_tracking/${TOKEN}/display_number.json`) { const n = trackingRec(status).display_number; return json(n == null ? null : n); }
  if (u.host.endsWith('firebaseio.com') && u.pathname === `/order_tracking/${TOKEN}.json`) return sse(trackingRec(status));
  // the order screen's prep read (capp-shell-ui readPublic): no prep_stats written for the store — a real production state, as fixtures.mjs
  // s2Extra serves it (the window then comes from the fallback)
  if (u.host.endsWith('firebaseio.com') && /^\/restaurants\/[a-z0-9_-]+\/public\.json$/.test(u.pathname)) return json(null);
  return null;
};
const fx = (status) => () => ({ extra: chainExtra(base(status), memberExtra({ favorites: 'read_empty' })) });
// the arrival set's steps (x_pizza, a member: cash delivery is a member's tender)
const click = (sel) => ({ run: `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('no ' + ${JSON.stringify(sel)}); b.click(); })()` });
const openStore = [homeReady, { run: `(document.querySelector('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"]') || document.querySelector('.rlist .rcard[data-rid="x_pizza"]')).click()` },
  { until: 'document.querySelector(".sinfo, #top .info")', ms: 20000 }, { wait: 500 }];
const addTwo = [{ run: `(() => { const b = [...document.querySelectorAll('.icards .qty-add-btn, .content .row .qty-add-btn')].filter((x) => !x.disabled).slice(0, 2); b.forEach((x) => x.click()); return b.length; })()` }, { wait: 400 }];
const pinQuoted = [...pinSet.filter((st) => !(st.until && st.until.includes('#cta'))), { until: '/Total\\s*L\\s*[1-9]/.test(document.querySelector(".flow").innerText)', ms: 15000 }, { wait: 400 }];
const toCheckout = [...openStore, ...addTwo, { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'),
  { until: 'document.querySelector(".flow")', ms: 15000 }, ...pinQuoted];
const placeCash = [click('[data-act="pay"][data-val="cash"]'), { wait: 300 }, { until: 'document.querySelector("#cta:not([disabled])")', ms: 15000 }, click('#cta'), { wait: 800 },
  { run: `(() => { const g = document.querySelector('#layer [data-act="placing-go"]'); if (g) g.click(); })()` }, { until: 'document.querySelector(".mk-sheet .mk-title")', ms: 20000 }];

// ── tracker titles ──
// the delivery statuses the tracker draws (order_tracking.status) and the title v6 gives each (capp-order.js cc.t; nameless «en camino»
// is status-view's calm copy, so it is matched loosely)
const TITLES = [['new', /^Pedido recibido$/], ['preparing', /^Tu pedido se está preparando$/], ['ready', /^Tu pedido se está preparando$/],
  ['out_for_delivery', /en camino$/], ['delivered', /^¡Pedido entregado!$/], ['cancelled', /^Pedido cancelado$/]];
const TITLE_PROBE = `(() => { const t = document.querySelector('.mk-sheet .mk-title'); if (!t) return { title: null };
  const r = document.createRange(); r.selectNodeContents(t); const tops = []; for (const b of r.getClientRects()) if (b.width >= 1 && !tops.some((y) => Math.abs(y - b.top) < 4)) tops.push(b.top);
  return { title: t.textContent.replace(/\\u00a0/g, ' '), glued: /\\S\\u00a0\\S+$/.test(t.textContent), lines: tops.length, fit: ${FIT('.mk-sheet')}.filter((x) => /(^|\\s)mk-title(\\s|$)/.test(x.cls || '')) }; })()`;
const titleScene = (status, want, width) => ({ name: `FT-title-${status}-${width}`, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), themes: ['light', 'dark'], geo: GEO,
  fixtures: fx(status), probe: TITLE_PROBE, note: `tracker title at ${width} (16b; v6 copy, no mockup frame)`,
  injections: 'MEMBER cash + SERVER (the real create-order-build node at status ' + status + ') + the real getOrderPrivate (404) + the empty book',
  steps: [...toCheckout, ...placeCash, { until: `(() => { const t = document.querySelector('.mk-sheet .mk-title'); return !!t && ${want}.test(t.textContent.replace(/\\u00a0/g, ' ')); })()`, ms: 20000 }, { wait: 600 }],
  verify: (row) => { const p = row.probe; if (!p.title || !want.test(p.title)) throw new Error(`title: «${p.title}»`);
    if (p.title.includes(' ') && !p.glued) throw new Error(`16b: «${p.title}» — the last two words are not glued`);
    if (!p.fit.length) throw new Error('16b: the title was not measured'); fit16b({ ...row, probe: { fit: p.fit } }, []); } });

// ── the unopened Pago picker ──
const PAGO_PROBE = `(() => { const sec = document.querySelector('[aria-label="Pago"]'); if (!sec) return { sec: false };
  const o = sec.querySelector('.opt[data-val="online"]'), b = o && o.querySelector('.txt b'), rec = b && b.querySelector('.rec');
  if (!b || !rec) return { sec: true, rec: false };
  const lab = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()); const r = document.createRange(); r.selectNodeContents(lab);
  const L = [...r.getClientRects()].filter((x) => x.width >= 1), last = L[L.length - 1], c = rec.getBoundingClientRect();
  const overlap = Math.min(last.bottom, c.bottom) - Math.max(last.top, c.top);
  return { sec: true, rec: true, labelLines: new Set(L.map((x) => Math.round(x.top))).size, sameLine: overlap > Math.min(last.height, c.height) * 0.5 && c.left >= last.right - 0.5,
    gap: Math.round((c.left - last.right) * 10) / 10, topDiff: Math.round((c.top - last.top) * 10) / 10, fit: ${FIT('[aria-label="Pago"]')} }; })()`;
const pagoScene = (width) => ({ name: `FT-pago-unopened-${width}`, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), themes: ['light', 'dark'], geo: GEO,
  fixtures: fx('new'), probe: PAGO_PROBE, note: `unopened «Forma de pago» at ${width} (16b; v6 draws the chip inline)`,
  injections: 'the member boot (memberExtra) + the empty book',
  steps: [...toCheckout, { until: 'document.querySelector(\'[aria-label="Pago"] .opt[data-val="online"] .rec\')', ms: 15000 },
    // scroll the checkout's OWN scroller only (scrollIntoView also scrolled the layer and exposed what sits under the sheet — slot A 12-14)
    { run: `(() => { const p = document.querySelector('[aria-label="Pago"]'), fl = document.querySelector('.flow'); if (!p || !fl) throw new Error('no Pago / .flow');
      fl.scrollTop += p.getBoundingClientRect().top - fl.getBoundingClientRect().top - fl.clientHeight / 3; return true; })()` }, { wait: 400 }],
  verify: (row) => { const p = row.probe; if (!p.sec || !p.rec) throw new Error('premise: the unopened picker with «Recomendado»');
    if (p.labelLines !== 1) throw new Error(`16b: «Pagar en línea» runs over ${p.labelLines} lines`);
    if (!p.sameLine) throw new Error(`16b: «Recomendado» is not on the label's line (gap ${p.gap}px, top ${p.topDiff}px)`);
    fit16b({ ...row, probe: { fit: p.fit } }, []); } });

export const FIT360_SCENES = [...TITLES.flatMap(([s, w]) => [titleScene(s, w, 360), titleScene(s, w, 390)]), pagoScene(360), pagoScene(390)];

// ── `--set dot` (advisor 12-14, 16b; its own slice): the past receipt toggle «Resumen del pedido · {tienda}» at 360 / 390, light + dark.
// fit360's FT-title-delivered-360 showed «· X Pizza» floated mid-row (a space-between flex row). Measured from the geometry: the store
// span starts on the title's last line, one word-space after its last glyph, on ONE line; the chevron is vertically centred, 16 px in,
// clear of the text. Plus the shared 16b probe over the toggle. Same path as the tracker titles (delivered + cancelled = past receipts).
const DOT_PROBE = `(() => { const tg = document.querySelector('.mk-sheet .receipt .toggle'); if (!tg) return { tg: false };
  const tn = [...tg.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()), sp = tg.querySelector('span'), ic = tg.querySelector('svg.i');
  if (!tn || !sp || !ic) return { tg: true, parts: false };
  const rr = (n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()].filter((x) => x.width >= 1); };
  const lines = (L) => { const t = []; for (const b of L) if (!t.some((y) => Math.abs(y - b.top) < 4)) t.push(b.top); return t.length; };
  // the gap is measured from the title's LAST GLYPH: the text node ends with the word-space before the span («Resumen del pedido »), and
  // a range over the whole node includes that space, so it read 0 px with the space visibly there (slot A 12-14)
  const glyphs = (n) => { const r = document.createRange(), k = n.textContent.replace(/\\s+$/, '').length; r.setStart(n, 0); r.setEnd(n, k); return [...r.getClientRects()].filter((x) => x.width >= 1); };
  const T = rr(tn), G = glyphs(tn), S = rr(sp), last = G[G.length - 1], s0 = S[0], b = tg.getBoundingClientRect(), c = ic.getBoundingClientRect(), cs = getComputedStyle(tg);
  const textRight = Math.max(...T.map((x) => x.right), ...S.map((x) => x.right));
  return { tg: true, parts: true, title: tn.textContent.trim(), store: sp.textContent, titleLines: lines(T), storeLines: lines(S),
    sameLine: Math.abs(s0.top - last.top) < 4, gap: Math.round((s0.left - last.right) * 10) / 10,
    icCentre: Math.round(((c.top + c.bottom) / 2 - (b.top + b.bottom) / 2) * 10) / 10, icRight: Math.round((b.right - c.right) * 10) / 10,
    clear: Math.round((c.left - textRight) * 10) / 10, inView: b.top >= 0 && b.bottom <= innerHeight, padL: cs.paddingLeft,
    fit: [...${FIT('.mk-sheet .receipt .toggle')}] }; })()`;
const dotScene = (status, want, width) => ({ name: `DOT-receipt-${status}-${width}`, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), themes: ['light', 'dark'], geo: GEO,
  fixtures: fx(status), probe: DOT_PROBE, note: `past receipt toggle at ${width} (16b: «· {tienda}» detached; v6 markup, CSS fix)`,
  injections: 'MEMBER cash + SERVER (the real create-order-build node at status ' + status + ') + the real getOrderPrivate (404) + the empty book',
  steps: [...toCheckout, ...placeCash, { until: `(() => { const t = document.querySelector('.mk-sheet .mk-title'); return !!t && ${want}.test(t.textContent.replace(/\\u00a0/g, ' ')) && !!document.querySelector('.mk-sheet .receipt .toggle'); })()`, ms: 20000 },
    { run: `(() => { const tg = document.querySelector('.mk-sheet .receipt .toggle'), r = tg.getBoundingClientRect(); if (r.bottom > innerHeight - 110) { let el = tg.parentElement; while (el && el.scrollHeight <= el.clientHeight) el = el.parentElement; if (el) el.scrollTop += r.bottom - (innerHeight - 160); } return true; })()` }, { wait: 500 }],
  verify: (row) => { const p = row.probe;
    if (!p.tg || !p.parts) throw new Error('premise: the past receipt toggle with its title, store span and chevron');
    if (p.title !== 'Resumen del pedido' || !/^· \S/.test(p.store)) throw new Error(`premise: «${p.title}» «${p.store}»`);
    if (!p.inView) throw new Error('premise: the toggle is in view');
    if (p.titleLines !== 1 || p.storeLines !== 1) throw new Error(`16b: title ${p.titleLines} / store ${p.storeLines} lines`);
    if (!p.sameLine || p.gap < 2 || p.gap > 8) throw new Error(`16b: «${p.store}» is detached from its title (same line ${p.sameLine}, gap ${p.gap} px)`);
    if (Math.abs(p.icCentre) > 1.5 || Math.abs(p.icRight - 16) > 1 || p.clear < 8) throw new Error(`the chevron: centre ${p.icCentre}, right ${p.icRight}, clear ${p.clear}`);
    fit16b({ ...row, probe: { fit: p.fit } }, []); } });
export const DOT_SCENES = TITLES.filter(([s]) => s === 'delivered' || s === 'cancelled').flatMap(([s, w]) => [dotScene(s, w, 360), dotScene(s, w, 390)]);
