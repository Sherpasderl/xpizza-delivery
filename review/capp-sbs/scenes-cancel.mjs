// `--set cancel` (advisor 12-14, 16b): two order-screen fixes on a member's PAST receipt (Pedidos → the row → its receipt), at 360 and 390,
// light + dark. Never checked before (rule 15), so measured, plus the shared 16b probe over the whole sheet:
//   · CANCELLED (a charged card): the v6 refund line keeps «el reembolso» together (U+00A0) — «reembolso» never sits alone on a line
//   · COLLECTED with no pickup time (Ana's pickup row LMS261030-DONE02 — its receipt carries no time): no empty status row; the sheet's own
//     12 px rhythm runs straight from the segbar to the next block (an empty row added 12 px of gap plus its 2 px padding)
// The cancelled row is ADDED in this file over the harness's member world (fixtures.mjs untouched): Ana's list gains one past row, and its
// receipt is her delivered RATE01 receipt re-keyed (id, number, status) with a CARD tender — the shape memberExtra's RECEIPT writes.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MEMBER_SEED, memberExtra, sbsNow } from './fixtures.mjs';
import { homeReady } from './scenes-s2.mjs';
import { tab } from './scenes.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';

// slot B 12-14: the member shell also reads her profile + favorites — the real addr fixture's empty book and memberExtra's empty favorites
// (the fit360 scenes' answers), so no request goes unmapped
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROFILE = JSON.parse(readFileSync(path.join(ROOT, 'customer-app/fixtures/addr/addr.json'), 'utf8')).scenarios.profile_empty;
const json = (body, status = 200) => ({ status, body, type: 'application/json', headers: [] });
const TPL = 'XPZ261102-RATE01', CXL = 'XPZ261101-CXL005', DONE = 'LMS261030-DONE02';
function cancelExtra() {
  const inner = memberExtra({ favorites: 'read_empty' });
  return (req, u) => {
    if (u.host.endsWith('cloudfunctions.net') && req.method === 'GET' && u.pathname.endsWith('/getMyProfile')) return json(PROFILE.body, PROFILE.status);
    if (u.host.endsWith('cloudfunctions.net') && u.pathname.endsWith('/getMyOrders') && req.method === 'GET') {
      const oid = u.searchParams.get('order_id');
      if (oid === CXL) {   // the delivered template's receipt, re-keyed: a cancelled CARD order
        const t = new URL(u.href); t.searchParams.set('order_id', TPL); const r = inner(req, t);
        return { ...r, body: { ...r.body, receipt: { ...r.body.receipt, order_id: CXL, display_number: 4815, status: 'cancelled', tender: { method: 'card' } } } };
      }
      if (!oid) {   // the list: Ana's past rows + the cancelled one (newest first)
        const r = inner(req, u), tpl = r.body.past.find((x) => x.order_id === TPL);
        const row = { ...tpl, order_id: CXL, display_number: 4815, status: 'cancelled', ts: sbsNow() - 5 * 3600e3 };
        return { ...r, body: { ...r.body, past: [...r.body.past, row].sort((a, b) => b.ts - a.ts) } };
      }
    }
    return inner(req, u);
  };
}
const click = (sel) => ({ run: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible ' + ${JSON.stringify(sel)}); b.click(); })()` });
const open = (oid) => [homeReady, ...tab('orders'), { until: `document.querySelector('[data-act="go-receipt"][data-oid="${oid}"]')`, ms: 20000 }, { wait: 400 },
  click(`[data-act="go-receipt"][data-oid="${oid}"]`), { until: 'document.querySelector(".mk-sheet .receipt .rbody, .mk-sheet .receipt2")', ms: 15000 }, { wait: 700 }];

const PROBE = `(() => { const sh = document.querySelector('.mk-sheet'); if (!sh) return { sheet: false };
  const kids = [...sh.children].filter((e) => e.getClientRects().length), sg = sh.querySelector(':scope > .segbar'), i = kids.indexOf(sg);
  const box = (e) => e.getBoundingClientRect(), gaps = kids.slice(1).map((e, k) => Math.round((box(e).top - box(kids[k]).bottom) * 10) / 10);
  const ss = sh.querySelector('.statusrow .ssub'), lines = (el) => { const r = document.createRange(); r.selectNodeContents(el); const t = []; for (const b of r.getClientRects()) if (b.width >= 1 && !t.some((y) => Math.abs(y - b.top) < 4)) t.push(b.top); return t.length; };
  return { sheet: true, title: (sh.querySelector('.mk-title') || {}).textContent || null, statusrow: !!sh.querySelector('.statusrow'), sub: ss ? ss.textContent : null, subLines: ss ? lines(ss) : 0,
    segIdx: i, afterSeg: i >= 0 && kids[i + 1] ? Math.round((box(kids[i + 1]).top - box(sg).bottom) * 10) / 10 : null, next: i >= 0 && kids[i + 1] ? kids[i + 1].className : null, gaps,
    fit: [...${FIT('.mk-sheet')}] }; })()`;

const base = (name, width, oid, verify) => ({ name: `${name}-${width}`, width, height: width === 390 ? 844 : 780, seed: MEMBER_SEED(), themes: ['light', 'dark'],
  fixtures: { extra: cancelExtra() }, steps: open(oid), probe: PROBE, mock: null, note: `${name} on the past receipt at ${width} (16b; never checked — probe + 16b)`, verify });

const cancelled = (w) => base('CX-cancelled-card', w, CXL, (row) => { const p = row.probe;
  if (!p.sheet || p.title !== 'Pedido cancelado') throw new Error(`premise: the cancelled receipt («${p.title}»)`);
  if (!p.statusrow || !p.sub || !p.sub.endsWith('sobre el reembolso')) throw new Error(`16b: the refund line is not glued («${p.sub}»)`);
  fit16b(row, []); });
const collected = (w) => base('CX-collected-notime', w, DONE, (row) => { const p = row.probe;
  if (!p.sheet || p.title !== '¡Gracias por tu compra!') throw new Error(`premise: the collected receipt («${p.title}»)`);
  if (p.statusrow) throw new Error('16b: an empty status row is drawn');
  if (p.afterSeg === null || Math.abs(p.afterSeg - 12) > 1) throw new Error(`16b: segbar → «${p.next}» is ${p.afterSeg} px (the sheet's rhythm is 12)`);
  fit16b(row, []); });

export const CANCEL_SCENES = [cancelled(360), cancelled(390), collected(360), collected(390)];
