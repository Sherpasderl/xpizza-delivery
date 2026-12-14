// The checkout arrival window (`--set arrival`; owner 12-13, mockup GgaCRCbiV2bBRx6VDczuGe approved with its 4 recs; never checked ⇒ rule 15
// SBS): the real app at 390 (beside the mockup's own frame) and 360 (fit), light + dark, rule 16b FAILS any clipped / orphaned / split /
// overflowing text on the whole screen. The bundle is packaged WITH promiseWindow by pack-arrival.cjs (the packager's test seam: the
// tree's PROMISE_GATE stays null — this run proves the SCREENS, never the release gate, which is package-capp.test's ARR-G1).
// INJECTIONS (every scene): quotePromise / createOrder / order_tracking answered from customer-app/fixtures/arrival/arrival.json — 2f's REAL
// pure writers (handlePromiseQuote / resolvePromisedWindow / computeWindow at the pinned SHA) — moved by WHOLE DAYS onto the run's pinned day
// (a pure translation: the formula is translation-invariant on the 5-min grid), a scheduled window moved onto the slot the run books;
// the tracking record = the REAL create-order-build writer's node + the fixture's window fields (PROVISIONAL until 2f's slice-1a FINAL).
// Frame 4 (pickup received; advisor 12-13: every frame): an app pickup is card only (owner 11-16), so the scene takes the REAL hosted path —
// chargeOnlineOrder's checkout_url sends the browser back to the app with ?pay=complete (the bank page itself is the provider's, not shot),
// paymentStatus answers paid + the saved promised_ready_window, and «Pedido recibido» paints from that reply. Frame 8 is v6's approved slot card.
// Expected diff (frames 2 / 4): the mockup draws an example 10-min ready window (7:30 – 7:40); the real writer's ASAP window is 15 min (7:20 – 7:35).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, chainExtra, sbsNow } from './fixtures.mjs';
import { pinSet, homeReady, GEO } from './scenes-s2.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';
import { tab } from './scenes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const AFX = JSON.parse(readFileSync(path.join(ROOT, 'customer-app/fixtures/arrival/arrival.json'), 'utf8'));
// the member boot reads the book: the real profile writer's EMPTY book (fixtures/addr profile_empty) — no saved address, so the device pin flow
const PROFILE = JSON.parse(readFileSync(path.join(ROOT, 'customer-app/fixtures/addr/addr.json'), 'utf8')).scenarios.profile_empty;
const FN_REQ = createRequire(path.join(ROOT, 'xpizza-functions', 'x.js'));
const MK = 'MOCKUP-capp-arrival-window.html', TOKEN = 'tok_sbsArrival01';
const DAY = 86400000, MIN = 60000;
// the whole-day move onto the pinned day (in the served zone, UTC−6)
const dayOf = (ms) => Math.floor((ms + AFX.tz_offset_min * MIN) / DAY);
const SHIFT = (dayOf(sbsNow()) - dayOf(AFX.now)) * DAY;
const mv = (w, d = SHIFT) => (w && Number.isFinite(w.lo) ? { lo: w.lo + d, hi: w.hi + d } : w);
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const sse = (data) => ({ status: 200, body: `event: put\ndata: ${JSON.stringify({ path: '/', data })}\n\n`, type: 'text/event-stream', headers: [{ name: 'Cache-Control', value: 'no-cache' }] });
const quoteBody = (k, d) => { const b = AFX.quote[k].body; return { ...b, display_window: { ...b.display_window, ...(b.display_window.lo != null ? mv(b.display_window, d) : {}) } }; };
const placedBody = (k, d) => { const b = { ...AFX.placement[k].body }; for (const f of ['promised_window', 'promised_ready_window']) if (b[f]) b[f] = mv(b[f], d); return b; };
function trackingRec(status, win, mode = 'delivery') {   // the REAL writer's public node + the fixture's window fields (PROVISIONAL)
  const { buildCreateOrderUpdates } = FN_REQ('./create-order-build'), { orderBreakdownCents } = FN_REQ('./order-money');
  const fields = { customer_name: 'Ana', customer_phone: '96123344', customer_email: 'ana.perez@gmail.com', notes: '', pickup_time: 'standard', items_text: '1x Plato',
    payment_method: mode === 'pickup' ? 'online' : 'cash', address_detected: 'Col. Jardines del Valle, SPS', address_details: 'Portón negro', maps_link: 'm', waze_link: 'w', items: [{ name: 'Plato', qty: 1 }] };
  const u = buildCreateOrderUpdates({ orderId: 'XP-SBS-1', orderType: mode, now: sbsNow(), trackingToken: TOKEN, total: 486, lat: 15.52, lng: -88.04, fields,
    hubSnap: { hub_lat: 15.5, hub_lng: -88.0, restaurant_name: 'X. Pizza', restaurant_phone: '+504' }, restaurantId: 'x_pizza', priceBreakdown: orderBreakdownCents(486, 'x_pizza'),
    facturaPriced: { items: [] }, cashTenderedCents: mode === 'pickup' ? null : 48600, freeOrder: false, rewardStamp: {} });
  const rec = u[`order_tracking/${TOKEN}`]; if (!rec || rec.status !== 'new') throw new Error('arrival SBS: the writer wrote no tracking node');
  return { ...rec, status, ...(status === 'out_for_delivery' ? { driver_name: 'Pedro', is_active_drop: true } : {}), ...win };
}
// o: { q: quote scenario (delivery) | qPick, pwDelay, place: placement scenario, track: { status, rec } }
// the en-camino private read (§P: driver contact) → the REAL getOrderPrivate handler over an EMPTY honest RTDB: its own 404 not_found (the
// order's private node is not in this SBS world), so the screen draws en camino without a contact — the mockup's frame 6 draws none either
const PRIV = (() => { const { makeOrderPrivate } = FN_REQ('./order-private'), { makeHonestDb } = FN_REQ('./_honest-rtdb-model'); const db = makeHonestDb({});
  return makeOrderPrivate({ getDatabase: () => db, verifyIdToken: async () => { throw new Error('not reached: no order'); }, now: () => sbsNow() }); })();
async function privAnswer(req, u) {
  const res = { code: 0, body: null, set() { return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  const h = req.headers || {}; await PRIV.getOrderPrivate({ method: req.method, query: Object.fromEntries(u.searchParams), get: (k) => h[String(k).toLowerCase()] }, res);
  return json(res.body, res.code);
}
const pwExtra = (o) => (req, u) => {
  if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getOrderPrivate')) return privAnswer(req, u);
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'POST') {
    let b = null; try { b = JSON.parse(req.postData || 'null'); } catch (_) { b = null; }
    if (u.pathname.endsWith('/quotePromise') && b) {
      const sched = Number.isFinite(b.slot), k = sched ? (b.mode === 'pickup' ? 'pickup_scheduled' : 'delivery_scheduled') : b.mode === 'pickup' ? (o.qPick || 'pickup_asap') : (o.q || 'delivery_asap');
      const r = o.qFail ? json({ error: 'unavailable' }, 503) : json(quoteBody(k, sched ? b.slot - AFX.slot : SHIFT)); return o.pwDelay ? { ...r, delay: o.pwDelay } : r;   // qFail: every try 503 ⇒ final no-time (Codex #865 P2-7)
    }
    if (u.pathname.endsWith('/chargeOnlineOrder') && b && typeof b.order_id === 'string') {   // the hosted checkout «returns» at once (frame 4)
      const h = req.headers || {}, origin = h.Origin || h.origin || new URL(h.Referer || h.referer).origin;   // the app's own page (the harness's local server)
      return json({ checkout_url: `${origin}/?pay=complete&order=${encodeURIComponent(b.order_id)}&t=pt_sbsArrival`, poll_token: 'pt_sbsArrival' });
    }
    if (u.pathname.endsWith('/createOrder') && b && typeof b.order_id === 'string') {
      const sched = Number.isFinite(b.scheduled_for), k = o.place || (sched ? 'delivery_scheduled' : 'delivery_asap');
      return json({ ok: true, order_id: b.order_id, tracking_token: TOKEN, ...(sched ? { scheduled: true, scheduled_for: b.scheduled_for } : {}), ...placedBody(k, sched ? b.scheduled_for - AFX.slot : SHIFT) });
    }
  }
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/paymentStatus') && u.searchParams.get('t') === 'pt_sbsArrival') {
    return json({ state: 'paid', order_id: u.searchParams.get('order'), tracking_token: TOKEN, ...placedBody('pickup_asap', SHIFT) });
  }
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/getMyProfile')) return json(PROFILE.body, PROFILE.status);
  if (u.host.endsWith('firebaseio.com') && u.pathname === `/order_tracking/${TOKEN}/display_number.json`) {   // the number read: the real writer's node
    const t = o.track || { status: 'new', rec: AFX.tracking.delivery_placed.rec }; const n = trackingRec(t.status, t.rec, t.mode || 'delivery').display_number; return json(n == null ? null : n);
  }
  if (u.host.endsWith('firebaseio.com') && u.pathname === `/order_tracking/${TOKEN}.json`) {
    const t = o.track || { status: 'new', rec: AFX.tracking.delivery_placed.rec };
    const win = { ...t.rec }; for (const f of ['promised_window', 'promised_ready_window', 'display_window']) if (win[f]) win[f] = mv(win[f]);
    return sse(trackingRec(t.status, win, t.mode || 'delivery'));
  }
  return null;
};

// ── the app's steps (x_pizza, a member: cash delivery is a member's tender) ──
const click = (sel) => ({ run: `(() => { const b = document.querySelector(${JSON.stringify(sel)}); if (!b) throw new Error('no ' + ${JSON.stringify(sel)}); b.click(); })()` });
const openStore = [homeReady, { run: `(document.querySelector('.hsec[aria-label="Todos los restaurantes"] .rcard[data-rid="x_pizza"]') || document.querySelector('.rlist .rcard[data-rid="x_pizza"]')).click()` },
  { until: 'document.querySelector(".sinfo, #top .info")', ms: 20000 }, { wait: 500 }];
const addTwo = [{ run: `(() => { const b = [...document.querySelectorAll('.icards .qty-add-btn, .content .row .qty-add-btn')].filter((x) => !x.disabled).slice(0, 2); b.forEach((x) => x.click()); return b.length; })()` }, { wait: 400 }];
// the pin confirmed + details, then the PRICE quote landed (scenes-fx's pinQuoted): the CTA itself waits on a tender, chosen per scene
const pinQuoted = [...pinSet.filter((st) => !(st.until && st.until.includes('#cta'))), { until: '/Total\\s*L\\s*[1-9]/.test(document.querySelector(".flow").innerText)', ms: 15000 }, { wait: 400 }];
const toCheckout = [...openStore, ...addTwo, { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'),
  { until: 'document.querySelector(".flow")', ms: 15000 }, ...pinQuoted];
const asapLanded = { until: `(() => { const s = document.querySelector('.opts .opt[data-val="asap"] .pw'); return s && !s.classList.contains('pw-wait'); })()`, ms: 15000 };
const topOfFlow = { run: `(() => { const s = document.querySelector('.opts'); if (!s) throw new Error('no .opts'); s.scrollIntoView({ block: 'center' }); })()` };
const cash = [click('[data-act="pay"][data-val="cash"]'), { wait: 300 }];
const placeCash = [...cash, { until: 'document.querySelector("#cta:not([disabled])")', ms: 15000 }, click('#cta'), { wait: 800 },
  { run: `(() => { const g = document.querySelector('#layer [data-act="placing-go"]'); if (g) g.click(); })()` }, { until: 'document.querySelector(".mk-sheet .mk-title")', ms: 20000 }];
const windowShown = { until: 'document.querySelector(".mk-window")', ms: 15000 };

// ── the probes: 16b over the checkout's Entrega section (the ASAP card + the frame-7 note) and the WHOLE order sheet + the arrival copy.
// ONE named exclusion: v6's status title (.mk-title), whose «Tu pedido se está preparando» orphans at 360 — pre-existing, untouched here,
// fixed in the follow-up 16b slice (advisor 12-14) with the unopened Pago picker's «Recomendado» chip (outside the Entrega section) ──
const SCOPES = ['[aria-label="Entrega"]', '.mk-sheet'];
const FIT_ALL = `[${SCOPES.map((s) => `...(document.querySelector(${JSON.stringify(s)}) ? ${FIT(s)} : [])`).join(', ')}].filter((x) => !/(^|\\s)mk-title(\\s|$)/.test(x.cls || ''))`;
const PROBE = `(() => { const t = (s) => { const e = document.querySelector(s); return e ? e.textContent.replace(/\\s+/g, ' ').trim() : null; };
  const asap = document.querySelector('.opts .opt[data-val="asap"]');
  return { fit: ${FIT_ALL}, hs: document.scrollingElement.scrollWidth - document.documentElement.clientWidth,
    asap: asap ? t('.opts .opt[data-val="asap"] .pw') : null, asapB: t('.opts .opt[data-val="asap"] .pw b'), asapH: asap ? Math.round(asap.getBoundingClientRect().height) : null,
    bLines: (() => { const b = document.querySelector('.opts .opt[data-val="asap"] .pw b, .mk-window b'); if (!b) return null; const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; })(),
    note: t('.pw-note'), win: t('.mk-window'), late: t('.late'), title: t('.mk-title'), h0: window.__pwH0 || null }; })()`;
const need = (c, m) => { if (!c) throw new Error(`arrival: ${m}`); };
const V = (fn) => (row) => { const p = row.probe; need(p.hs <= 0, `the page scrolls sideways by ${p.hs}px`); fn(p); need(p.bLines == null || p.bLines === 1, `16b: the window splits across ${p.bLines} lines`); fit16b(row); };
const RANGE = /^\d{1,2}:\d{2} – \d{1,2}:\d{2} [ap]\.m\.$/;

// the mockup's own frame (light = #frames figure n; dark = #dark figure for frames 1 / 3 / 6)
const DARK_IDX = { 1: 1, 3: 2, 6: 3 };
const mock = (n) => (theme) => (theme === 'dark' && !DARK_IDX[n] ? null : { file: MK, label: `arrival frame ${n} · ${theme}`, vw: 1400, vh: 1100,
  clip: `(() => { const f = document.querySelector(${JSON.stringify(theme === 'dark' ? `#dark figure:nth-child(${DARK_IDX[n]}) .ph` : `#frames figure:nth-child(${n}) .ph`)}); if (!f) throw new Error('no mockup frame ${n}');
  f.scrollIntoView(); const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });

const sc = (name, width, o, steps, verify, n) => ({ name, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), geo: GEO, themes: ['light', 'dark'],
  fixtures: { extra: chainExtra(pwExtra(o), memberExtra({ favorites: 'read_empty' })) }, steps, probe: PROBE, verify: V(verify), ...(width === 390 && n ? { mock: mock(n) } : {}),
  injections: 'QUOTE/PLACEMENT/TRACKING: 2f real pure writers (fixtures/arrival @' + AFX.source_sha.slice(0, 9) + ') moved onto the pinned day · tracking shape PROVISIONAL', note: n ? `mockup frame ${n}${width === 390 ? '' : ' · 360: fit only'}` : 'fit / behaviour (no mockup frame)' });

const f1 = (p) => { need(p.asap === 'Llega hoy 7:40 – 7:55 p.m.', `frame 1: «${p.asap}»`); need(p.asapB === '7:40 – 7:55 p.m.', `frame 1: the bold window «${p.asapB}»`); need(!p.note, 'frame 1: no note'); };
const f2 = (p) => { need(/^Listo hoy /.test(p.asap || '') && RANGE.test(p.asapB || ''), `frame 2: «${p.asap}»`); };
const f7 = (p) => { need(p.asap === 'Hora por confirmar', `frame 7: «${p.asap}»`); need(p.note === 'Te confirmamos la hora de llegada por WhatsApp cuando salga tu pedido.', `frame 7: the note «${p.note}»`); };
const f3 = (p) => { need(p.title === 'Pedido recibido', `frame 3: the title «${p.title}»`); need(p.win === 'Llega 7:40 – 7:55 p.m.', `frame 3: «${p.win}»`); need(!p.late, 'frame 3: no late line'); };
const f6 = (p) => { need(p.win === 'Llega 7:55 – 8:10 p.m.', `frame 6: «${p.win}»`); need(p.late === 'Va un poco tarde. Antes: 7:40 – 7:55 p.m.', `frame 6: «${p.late}»`); };
const f6c = (p) => { f6(p); need(/está en camino$/.test(p.title || ''), `frame 6: en camino «${p.title}»`); };
const f4 = (p) => { need(p.title === 'Pedido recibido', `frame 4: the title «${p.title}»`); need(/^Listo \d{1,2}:\d{2} – \d{1,2}:\d{2} [ap]\.m\.$/.test(p.win || ''), `frame 4: «${p.win}»`); need(!p.late, 'frame 4: no late line'); };
const fNo = (p) => { need(p.win === 'Hora por confirmar', `no-time received: «${p.win}»`); };
const f9 = (p) => { need(/^Llega mañana 5:00 – 5:30 p\.m\.$/.test(p.win || ''), `frame 9: «${p.win}»`); };
const fFar = (p) => { need(/^Llega (dom|lun|mar|mié|jue|vie|sáb) \d{1,2} (ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic) · \d{1,2}:\d{2} – \d{1,2}:\d{2} [ap]\.m\.$/.test(p.win || ''), `far day (advisor 12-13, v6's date token): «${p.win}»`); };
// advisor D: the cold line keeps the card's height — measured while the read is in flight, then once it lands (no reflow)
const fCold = (p) => { need(Number.isFinite(p.h0) && p.h0 === p.asapH, `cold → landed: the ASAP card moved ${p.h0} → ${p.asapH} px (rule 7: no pop-in)`); f1(p); };
const coldSteps = [...openStore, ...addTwo, { run: `document.getElementById('cart-bar').click()` }, { wait: 300 }, click('#layer [data-act="checkout"]'), { until: 'document.querySelector(".flow")', ms: 15000 },
  { until: `document.querySelector('.opts .opt[data-val="asap"] .pw-wait')`, ms: 15000 },
  { run: `window.__pwH0 = Math.round(document.querySelector('.opts .opt[data-val="asap"]').getBoundingClientRect().height); if (document.querySelector('.opts .opt[data-val="asap"] .pw').textContent.trim()) throw new Error('cold line not empty')` },
  asapLanded, { wait: 300 }, topOfFlow];
// scheduled: «Programar» → the 2nd day chip (tomorrow) / the 5th (far) → its first slot, then cash
const schedule = (dayIdx) => [click('[data-act="time"][data-val="schedule"]'), { wait: 400 }, { run: `(() => { const d = [...document.querySelectorAll('[data-act="slotday"]')].filter((x) => !x.disabled)[${dayIdx}]; if (!d) throw new Error('no day chip ${dayIdx}'); d.click(); })()` }, { wait: 300 },
  { run: `(() => { const s = [...document.querySelectorAll('[data-act="slot"]')].find((x) => !x.disabled && /^5:00/.test(x.textContent.trim())) || [...document.querySelectorAll('[data-act="slot"]')].find((x) => !x.disabled); if (!s) throw new Error('no slot'); s.click(); })()` }, { wait: 400 }];

// Codex #865 round 2 — the touched screens:
//   P2-7 cold → no-time / cold → the read failing for good: the ASAP card keeps the cold height (two line boxes), measured in px
const coldOf = (o) => (p) => { need(Number.isFinite(p.h0) && p.h0 === p.asapH, `cold → ${o}: the ASAP card moved ${p.h0} → ${p.asapH} px (rule 7)`); f7(p); };
//   P2-6 a slot picked: «Lo antes posible» still reads the ASAP window (frame 1's line), never the slot's «mañana»
const fAsapSlot = (p) => { need(p.asap === 'Llega hoy 7:40 – 7:55 p.m.', `the ASAP card with a slot picked: «${p.asap}»`); };
//   P2-4 placed with no time, then a live estimate lands (RTDB stores only the reason; display_window later)
const fEst = (p) => { need(/^Llega 7:35 – 7:50 p\.m\.$/.test(p.win || ''), `no-time → estimate: «${p.win}»`); need(!p.late, 'no promise ⇒ never «tarde»'); };
//   P2-5 «Ver seguimiento» for another device's order: the same window + late line as frame 6 (the receipt carries its own track token)
const XOID = 'XPZ261107-LIVE04';
const xdevFx = () => { const m = memberExtra({ favorites: 'read_empty', active: true }), pw = pwExtra({ track: { status: 'out_for_delivery', rec: AFX.tracking.delivery_late.rec } });
  const withTok = (req, u) => { const r = m(req, u); if (r && u.pathname.endsWith('/getMyOrders') && u.searchParams.get('order_id') === XOID && r.body && r.body.receipt) return { ...r, body: { ...r.body, receipt: { ...r.body.receipt, track_token: TOKEN } } }; return r; };
  return { extra: chainExtra(pw, withTok) }; };
const xdevSteps = [homeReady, ...tab('orders'), { until: `document.querySelector('.ocard.active [data-act="go-order"][data-oid="${XOID}"]')`, ms: 20000 }, { wait: 300 },
  { run: `(() => { const b = [...document.querySelectorAll('.ocard.active [data-act="go-order"][data-oid="${XOID}"]')].find((x) => x.getClientRects().length); if (!b) throw new Error('no Ver seguimiento'); b.click(); })()` },
  { until: 'document.querySelector(".late")', ms: 20000 }, { wait: 600 }];
const SCENES = [];
for (const w of [390, 360]) SCENES.push(
  sc(`AW-1-checkout-delivery-${w}`, w, {}, [...toCheckout, asapLanded, topOfFlow], f1, 1),
  sc(`AW-2-checkout-pickup-${w}`, w, {}, [...toCheckout, click('[data-act="type"][data-val="pickup"]'), { wait: 300 }, asapLanded, topOfFlow], f2, 2),
  sc(`AW-7-checkout-notime-${w}`, w, { q: 'notime_prep' }, [...toCheckout, asapLanded, topOfFlow], f7, 7),
  sc(`AW-cold-height-${w}`, w, { pwDelay: 2500 }, coldSteps, fCold, null),
  sc(`AW-3-received-${w}`, w, {}, [...toCheckout, asapLanded, ...placeCash, windowShown, { wait: 600 }], f3, 3),
  sc(`AW-4-received-pickup-${w}`, w, { track: { status: 'new', mode: 'pickup', rec: AFX.tracking.pickup_placed.rec } }, [...toCheckout, click('[data-act="type"][data-val="pickup"]'), { wait: 300 }, asapLanded,
    { run: `(() => { const b = document.querySelector('[data-act="pay"][data-val="online"]'); if (b) b.click(); })()` }, { wait: 300 }, { until: 'document.querySelector("#cta:not([disabled])")', ms: 15000 }, click('#cta'), { wait: 800 },
    { run: `(() => { const g = document.querySelector('#layer [data-act="placing-go"]'); if (g) g.click(); })()` }, { until: 'document.querySelector(".mk-sheet .mk-title") && document.querySelector(".mk-window")', ms: 30000 }, { wait: 600 }], f4, 4),
  // frame 6 as drawn: en camino (the driver picked it up late); and the same late display at kitchen-ready (where the fixture re-writes it)
  sc(`AW-6-late-${w}`, w, { track: { status: 'out_for_delivery', rec: AFX.tracking.delivery_late.rec } }, [...toCheckout, asapLanded, ...placeCash, { until: 'document.querySelector(".late")', ms: 15000 }, { wait: 600 }], f6c, 6),
  sc(`AW-6-late-ready-${w}`, w, { track: { status: 'ready', rec: AFX.tracking.delivery_late.rec } }, [...toCheckout, asapLanded, ...placeCash, { until: 'document.querySelector(".late")', ms: 15000 }, { wait: 600 }], f6, null),
  sc(`AW-received-notime-${w}`, w, { q: 'notime_prep', place: 'notime_prep', track: { status: 'new', rec: AFX.tracking.delivery_notime.rec } }, [...toCheckout, asapLanded, ...placeCash, windowShown, { wait: 600 }], fNo, null),
  sc(`AW-9-received-scheduled-${w}`, w, {}, [...toCheckout, ...schedule(1), ...placeCash, windowShown, { wait: 600 }], f9, 9),
  sc(`AW-far-received-scheduled-${w}`, w, {}, [...toCheckout, ...schedule(4), ...placeCash, windowShown, { wait: 600 }], fFar, null),
  sc(`AW-cold-notime-${w}`, w, { pwDelay: 2500, q: 'notime_prep' }, coldSteps.map((x) => (x === asapLanded ? { ...asapLanded, ms: 30000 } : x)), coldOf('no-time'), null),
  sc(`AW-cold-offline-${w}`, w, { pwDelay: 800, qFail: true }, coldSteps.map((x) => (x === asapLanded ? { ...asapLanded, ms: 45000 } : x)), coldOf('offline'), null),
  sc(`AW-asap-with-slot-${w}`, w, {}, [...toCheckout, asapLanded, ...schedule(1), asapLanded, topOfFlow], fAsapSlot, null),
  sc(`AW-received-notime-estimate-${w}`, w, { q: 'notime_prep', place: 'notime_prep', track: { status: 'out_for_delivery', rec: AFX.tracking.delivery_notime_estimate.rec } },
    [...toCheckout, asapLanded, ...placeCash, { until: 'document.querySelector(".mk-window") && /\\d/.test(document.querySelector(".mk-window").textContent)', ms: 20000 }, { wait: 600 }], fEst, null),
  { ...sc(`AW-xdev-late-${w}`, w, {}, xdevSteps, f6c, null), fixtures: xdevFx(), injections: 'MEMBER (memberExtra active row; its receipt + track_token) + TRACKING (2f fixture delivery_late, PROVISIONAL)' },
);
export const ARRIVAL_SCENES = SCENES;
