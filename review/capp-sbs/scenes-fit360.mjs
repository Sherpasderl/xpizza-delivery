// `--set fit360` (advisor 12-14, found by the arrival slot's SBS): two 16b checks at phone widths, light + dark.
//   · TRACKER TITLES — the order screen at every delivery status the tracker draws, at 360 (and 390): v6's .mk-title never leaves its last
//     word alone on a line (it goes through capp-text.js noOrphan; «Tu pedido se está preparando» orphaned «preparando» at 360)
//   · PAGO PICKER, UNOPENED — the checkout's «Forma de pago» rows before a tender is chosen, at 360 and 390: «Recomendado» sits on the
//     «Pagar en línea» label's line (v6 draws it inline). Measured TWO ways: the shared 16b probe, and the geometry itself (the chip's box
//     overlaps the label's line box vertically and starts after the label's last glyph) — so a probe artifact can never decide it
// INJECTIONS: NATIVE (runtime mode) for the placement (s2's place, as the push scenes); SERVER = fixtures.mjs s2Extra (the REAL
// create-order-build node for order_tracking at the scene's status); the §P private read = the REAL getOrderPrivate handler over an EMPTY
// honest RTDB (its own 404: no contact); getMyProfile = the real addr fixture's empty book.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, s2Extra, chainExtra, sbsNow } from './fixtures.mjs';
import { toCheckout, place, GEO } from './scenes-s2.mjs';
import { toCheckoutPhone } from './scenes.mjs';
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
const base = (req, u) => {
  if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getOrderPrivate')) return privAnswer(req, u);
  if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/getMyProfile')) return json(PROFILE.body, PROFILE.status);
  return null;
};
const fx = (status) => () => ({ extra: chainExtra(base, memberExtra({ favorites: 'read_empty' }), s2Extra({ place: 'placed', view: 'plain', status })) });

// ── tracker titles ──
// the delivery statuses the tracker draws (order_tracking.status) and the title v6 gives each (capp-order.js cc.t; nameless «en camino»
// is status-view's calm copy, so it is matched loosely)
const TITLES = [['new', /^Pedido recibido$/], ['preparing', /^Tu pedido se está preparando$/], ['ready', /^Tu pedido se está preparando$/],
  ['out_for_delivery', /en camino$/], ['delivered', /^¡Pedido entregado!$/], ['cancelled', /^Pedido cancelado$/]];
const TITLE_PROBE = `(() => { const t = document.querySelector('.mk-sheet .mk-title'); if (!t) return { title: null };
  const r = document.createRange(); r.selectNodeContents(t); const tops = []; for (const b of r.getClientRects()) if (b.width >= 1 && !tops.some((y) => Math.abs(y - b.top) < 4)) tops.push(b.top);
  return { title: t.textContent.replace(/\\u00a0/g, ' '), glued: /\\S\\u00a0\\S+$/.test(t.textContent), lines: tops.length, fit: ${FIT('.mk-sheet')}.filter((x) => /(^|\\s)mk-title(\\s|$)/.test(x.cls || '')) }; })()`;
const titleScene = (status, want, width) => ({ name: `FT-title-${status}-${width}`, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), native: true, themes: ['light', 'dark'], geo: GEO,
  fixtures: fx(status), probe: TITLE_PROBE, note: `tracker title at ${width} (16b; v6 copy, no mockup frame)`,
  injections: 'NATIVE + SERVER (s2Extra: the real create-order-build node at status ' + status + ') + the real getOrderPrivate (404) + the empty book',
  steps: [...toCheckout, ...place, { wait: 2600 }, { until: `(() => { const t = document.querySelector('.mk-sheet .mk-title'); return !!t && ${want}.test(t.textContent.replace(/\\u00a0/g, ' ')); })()`, ms: 20000 }, { wait: 600 }],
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
  fixtures: () => ({ extra: chainExtra(base, memberExtra({ favorites: 'read_empty' })) }), probe: PAGO_PROBE, note: `unopened «Forma de pago» at ${width} (16b; v6 draws the chip inline)`,
  injections: 'the member boot (memberExtra) + the empty book',
  steps: [...toCheckoutPhone, { until: 'document.querySelector(\'[aria-label="Pago"] .opt[data-val="online"] .rec\')', ms: 15000 },
    { run: `(() => { const p = document.querySelector('[aria-label="Pago"]'); p.scrollIntoView({ block: 'center' }); return true; })()` }, { wait: 400 }],
  verify: (row) => { const p = row.probe; if (!p.sec || !p.rec) throw new Error('premise: the unopened picker with «Recomendado»');
    if (p.labelLines !== 1) throw new Error(`16b: «Pagar en línea» runs over ${p.labelLines} lines`);
    if (!p.sameLine) throw new Error(`16b: «Recomendado» is not on the label's line (gap ${p.gap}px, top ${p.topDiff}px)`);
    fit16b({ ...row, probe: { fit: p.fit } }, []); } });

export const FIT360_SCENES = [...TITLES.flatMap(([s, w]) => [titleScene(s, w, 360), titleScene(s, w, 390)]), pagoScene(360), pagoScene(390)];
