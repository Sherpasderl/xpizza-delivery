// ═══ Payment pending (MOCKUP-capp-payment-pending, owner-APPROVED 11-29: Q1 B «Ver detalle», Q2 A «Confirmando tu pago») ═══
// Rule 15: both frames are NEW. Frame 2 (the Pedidos card with «Ver detalle») and frame 3 (the order screen's waiting state) at 390 vs
// the mockup's own frame of THIS theme; at 1280 the probe + 16b only (no desktop frame drawn). The member's world is the harness's
// getMyOrders / receipt contract (fixtures.mjs memberExtra) with ONE active row in pending_payment and the card tender.
import { MEMBER_SEED, memberExtra, dishId, sbsNow } from './fixtures.mjs';
import { homeReady, GEO } from './scenes-s2.mjs';
import { tab } from './scenes.mjs';
import { FIT, fit16b } from './scenes-owed2.mjs';
import { addrFx } from './scenes-owed.mjs';

const MK = 'MOCKUP-capp-payment-pending.html';
const OID = 'XPZ261107-PEND05';
const pendingRow = () => ({ order_id: OID, ts: sbsNow() - 6 * 60e3, total: 615, order_type: 'delivery', restaurant: 'x_pizza', status: 'pending_payment',
  items_text: '1x Margherita (L250) | 1x Crispy Bacon (L320)', items: [{ dish_id: dishId('x_pizza', 'Margherita'), qty: 1, options: [] }, { dish_id: dishId('x_pizza', 'Crispy Bacon'), qty: 1, options: [] }],
  tender: { method: 'card' } });
const fx = () => { const inner = addrFx(), m = memberExtra({ activeRow: pendingRow() });
  return { ...inner, extra: (req, u) => m(req, u) || inner.extra(req, u) }; };

const vclick = (sel) => ({ run: `(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length); if (!b) throw new Error('no visible ' + ${JSON.stringify(sel)}); b.click(); })()` });
const toCard = [homeReady, ...tab('orders'), { until: `document.querySelector('.ocard.active [data-act="go-order"][data-oid="${OID}"]')`, ms: 20000 }, { wait: 400 }];
const toWait = [...toCard, vclick(`.ocard.active [data-act="go-order"][data-oid="${OID}"]`), { until: 'document.querySelector(".mk-title")', ms: 15000 }, { wait: 500 }];

const PROBE = (root) => `(() => { const R = document.querySelector(${JSON.stringify(root)}); if (!R) throw new Error('no ${root}'); const q = (s) => document.querySelector(s), t = (s) => { const e = q(s); return e ? e.textContent.trim() : null; };
  const card = q('.ocard.active'), rows = [...document.querySelectorAll('.mk-sheet .rrow')].map((r) => [r.querySelector('.k') ? r.querySelector('.k').textContent.trim() : '', (r.lastElementChild || r).textContent.trim()]);
  return { st: card && card.querySelector('.st') ? card.querySelector('.st').textContent.trim() : null, note: card && card.querySelector('.note.under') ? card.querySelector('.note.under').textContent.trim() : null,
    btn: card && card.querySelector('[data-act="go-order"]') ? card.querySelector('[data-act="go-order"]').textContent.trim() : null,
    title: t('.mk-title'), lit: document.querySelectorAll('.segbar .sg.done, .segbar .sg.active').length, again: !!q('[data-act="order-again"]'), rows,
    sheet: t('.mk-sheet'), fit: ${FIT(root)} }; })()`;
const need = (c, m) => { if (!c) throw new Error('paypend: ' + m); };
const V = {
  card: (p) => { need(p.st === 'Confirmando tu pago', `the card's line «${p.st}»`); need(p.note === 'No hace falta pagar de nuevo.', `the note «${p.note}»`); need(p.btn === 'Ver detalle', `the button «${p.btn}»`); },
  wait: (p) => { need(p.title === 'Confirmando tu pago', `the title «${p.title}»`); need(p.lit === 0, `${p.lit} lit bar steps`); need(!p.again, '«Hacer otro pedido» is offered');
    const pay = p.rows.find((r) => r[0] === 'Pago'); need(pay && pay[1] === 'Tarjeta · en confirmación', `the payment row ${JSON.stringify(pay)}`);
    need(!/preparando|Pagado|entregad|Confirmado/i.test(p.sheet || ''), 'a preparing / paid / done claim'); },
};
const verify = (k) => (row) => { V[k](row.probe); fit16b(row); };
const mock = (frameId) => (theme) => ({ file: MK, label: `MOCKUP-capp-payment-pending · frame ${frameId.slice(1)} · ${theme}`, vw: 1500, vh: 1100,
  clip: `(() => { const fr = document.querySelectorAll('#${frameId} .pair .mk')[${JSON.stringify(theme)} === 'dark' ? 1 : 0]; if (!fr) throw new Error('no frame ${frameId}');
  const d = fr.querySelector('.device'), f = fr.querySelector('.device .frame'); d.style.padding = '0'; d.style.borderRadius = '0'; d.style.boxShadow = 'none'; d.style.width = '390px'; d.style.height = '844px'; f.style.borderRadius = '0';
  const r = f.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })()` });
const sc = (name, w, steps, root, k, mk) => ({ name, width: w, height: w === 390 ? 844 : 800, seed: MEMBER_SEED(), geo: GEO, fixtures: fx, steps, probe: PROBE(root), verify: verify(k),
  themes: ['light', 'dark'], mock: w === 390 ? mk : null, note: w === 390 ? '' : 'desk: no mockup frame — the probe + 16b' });
export const PAYPEND_SCENES = [390, 1280].flatMap((w) => [sc(`PP-card-${w}`, w, toCard, '.ocard.active', 'card', mock('f2'))   /* 16b over the new card; the past rows' v6 one-line ellipsis is already checked (rule 15) */, sc(`PP-wait-${w}`, w, toWait, '#app', 'wait', mock('f3'))]);
