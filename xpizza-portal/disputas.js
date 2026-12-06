// «Disputas» (U3, Sherpa-admin) — PAY-MK-7 v4 (artifact 8mjfawbu v1796500486-0438, owner-approved 12-05), drawn exactly:
// three queues (frames 1–3, 14), one case with its evidence (4, 7), the two-step decision (5, 6), the reader who cannot decide (8),
// the refusals at submit (9, 10) and the three outcomes (11–13). Every value is a text node.
// Wire = 3a S10 PROVISIONAL (BRIEF-disputes-u3-shapes-r3); parse/classify live in disputas-wire.js, copy decisions in disputas-logic.js.
// Ships DARK (DISPUTAS_LIVE = false) until S10 is FINAL and re-pinned.
// Rulings in force (advisor 12-05): clock12, not the drawing's 24 h samples; «Subida el …» for the restaurant's photo; the order
// number is the platform «#N» (null ⇒ no number); G9 unverified money ⇒ the same notice as G10, «Fecha del cargo: Sin registro».
// COPY PENDING OWNER (one crop batch): the G10 notice; the copy for states MK-7 does not draw (marked «NOT DRAWN» below).
import { registerView, setNavDot } from './shell.js';
import { token } from './auth.js';
import { getDisputesRaw, getDisputeEvidenceRaw, decideDisputeRaw } from './api.js';
import { el, svg, button, skeleton } from './ops-dom.js';
import * as D from './disputas-logic.js';
import * as W from './disputas-wire.js';

export const DISPUTAS_LIVE = false;

const NB = ' ';
const nb = (s) => String(s).replace(/ /g, NB);
// the drawing's sidebar icon (the scales), as ONE path for registerView
const NAV_ICON = 'M12 3v18M5 21h14M4 7h16M7 7l-3.5 7a3.5 3.5 0 0 0 7 0L7 7zM17 7l-3.5 7a3.5 3.5 0 0 0 7 0L17 7z';
const ICONS = {
  chev: ['M9 6l6 6-6 6'], back: ['M15 5l-7 7 7 7'], check: ['M20 6L9 17l-5-5'],
  lock: [{ tag: 'rect', x: 5, y: 11, width: 14, height: 10, rx: 2 }, 'M8 11V7a4 4 0 0 1 8 0v4'],
  info: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'M12 11v5M12 8h.01'],
  clock: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'M12 6v6l4 2'],
  cam: ['M3 8a2 2 0 0 1 2-2h2l1.5-2h7L17 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', { tag: 'circle', cx: 12, cy: 13, r: 3.5 }],
  camoff: ['M3 8a2 2 0 0 1 2-2h2l1.5-2h7L17 6h2a2 2 0 0 1 2 2v10', 'M5 20h12', { tag: 'circle', cx: 12, cy: 13, r: 3.5 }, 'M3 3l18 18'],
  inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.5 5h13l3.5 7v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7z'],
  alert: ['M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4M12 17h.01'],
};
const ic = (k) => svg(...ICONS[k]);

const COPY = {
  pill: 'Área de Sherpa',
  lede: 'Cargos de reembolso que los restaurantes disputaron. Sherpa decide cada una: «Ganada» o «No aprobada».',
  tabs: [['pending', 'Pendientes'], ['review', 'En revisión'], ['resolved', 'Resueltas']],
  sect: { pending: ['Pendientes', 'Por vencimiento'], review: ['En revisión', 'La más antigua primero'], resolved: ['Resueltas', 'Últimos 30 días'] },
  head: { pending: 'Vence en', review: 'En revisión desde', resolved: 'Resuelta' },
  foot: {
    pending: `Si una disputa llega a las 48${NB}h sin decisión, el restaurante gana automáticamente.`,
    review: 'A estas disputas les falta la constancia de entrega. No tienen plazo ni resultado automático: las decide una persona de Sherpa.',
    resolved: 'Se guardan acá 30 días; después quedan en el estado de cuenta del restaurante.',
  },
  more: { resolved: 'Ver más resueltas', pending: 'Ver más pendientes', review: 'Ver más en revisión' },   // NOT DRAWN: pending / review
  empty: {
    pending: ['No hay disputas pendientes.', `Cuando un restaurante dispute un cargo, aparece acá con su plazo de 48${NB}h.`],
    review: ['No hay disputas en revisión.', 'Cuando a una disputa le falte la constancia de entrega, aparece acá.'],   // NOT DRAWN
    resolved: ['No hay disputas resueltas en los últimos 30 días.', 'Cuando Sherpa decida una disputa, aparece acá.'],   // NOT DRAWN
  },
  loadErr: ['No pudimos cargar las disputas', 'Revisá tu internet y volvé a intentar.'],   // NOT DRAWN: the portal's list-error pattern
  caseErr: ['No pudimos cargar la disputa', 'Revisá tu internet y volvé a intentar.'],   // NOT DRAWN
  evi: ['Evidencia del caso', 'Cargo · línea de tiempo · tickets · entrega · restaurante'],
  pick: 'Elegí un resultado. En el paso siguiente elegís el motivo.',
  driver: ['Podés ver la evidencia, pero no decidir', 'Tu cuenta también tiene un registro de repartidor, y las disputas las decide alguien de Sherpa que no reparte. Pedile a otra persona del equipo que la decida.'],
  preparing: ['Esta disputa todavía se está preparando.', 'Probá de nuevo en unos minutos.'],   // G10 — COPY PENDING OWNER
  motivoSub: 'El restaurante va a leer la frase que elijas, tal cual.',
  noteNever: 'El restaurante nunca ve esta nota.',
  notIndep: ['No se registró tu decisión', 'Sherpa no pudo confirmar que sos un revisor independiente, es decir, una cuenta sin registro de repartidor. Pedile a otra persona del equipo que decida esta disputa.'],
  unknown: ['No pudimos confirmar tu decisión', 'Revisá tu internet y volvé a intentar.'],   // NOT DRAWN: an uncertain decide, read back and still pending
  refused: ['No se registró tu decisión', 'Sherpa no aceptó estos datos. Volvé a la disputa y probá de nuevo.'],   // NOT DRAWN: 400
  review: ['Falta la constancia de entrega', `Este pedido no tiene registro de quién lo entregó. Por eso no corre el plazo de 48${NB}h ni hay resultado automático: decidís cuando la evidencia esté clara.`],
  deliveryNote: 'Sin foto de entrega' + ' (aún no disponible)',   // split at «(»: portal-wiring reads «word (» in a string as a call
  noTickets: 'El cliente no abrió tickets en este pedido.',   // NOT DRAWN
  moreTickets: 'Se muestran los 5 más recientes.',   // NOT DRAWN
};
const MAX_NOTE = 500;

// ── state ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const S = { gen: 0, uid: null, host: null, root: null, tab: 'pending', lists: {}, page: 'list', case: null, tick: null, dotUid: null };
const emptyLists = () => ({ pending: blank(), review: blank(), resolved: blank() });
const blank = () => ({ status: 'idle', rows: null, next: null, busy: false });
S.lists = emptyLists();
function bump() { S.gen += 1; for (const k of Object.keys(S.lists)) S.lists[k].busy = false; }
function snap() {
  const g = { gen: S.gen, uid: S.uid };
  g.alive = () => g.gen === S.gen && g.uid === S.uid && !!S.root;
  g.assertLive = () => { if (!g.alive()) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); };
  return g;
}
const call = async (fn, args, g) => { try { return await fn({ ...args, token, assertLive: g.assertLive }); } catch (e) { return e && e.kind === 'obsolete' ? { obsolete: true } : { transport: true }; } };

// ── the menu dot (frames 1, 2, 14): getDisputes?view=nav — never a number ──────────────────────────────────────────────────
async function refreshDot() {
  const uid = S.dotUid; if (!uid) return;
  let raw; try { raw = await getDisputesRaw({ view: 'nav', token }); } catch (_) { return; }
  if (uid !== S.dotUid || !raw || raw.status !== 200) return;   // a failed read leaves the dot as it was (never invents one)
  const dot = W.navDot(raw.body);
  if (dot !== null || (raw.body && raw.body.has_pending === false)) setNavDot('disputas', dot);
}

// ── small builders (the drawing's .dp idiom) ───────────────────────────────────────────────────────────────────────────────
const P = (cls) => cls.split(' ').filter(Boolean).map((c) => `ds-${c}`).join(' ');
const E = (tag, cls, text) => el(tag, cls ? P(cls) : null, text);
function chip(c, big) { return c ? E('span', `chip ${c[0]}${big ? ' big' : ''}`, c[1]) : null; }
function pill() { const p = E('span', 'pill'); p.append(ic('lock'), document.createTextNode(COPY.pill)); return p; }
function act(label, onClick, iconKey = 'chev') { const b = button(P('act'), null, onClick); b.append(document.createTextNode(label), ic(iconKey)); return b; }
function btn(cls, label, onClick, iconKey) { const b = button(`btn ${cls}`.trim(), null, onClick); if (iconKey) b.append(ic(iconKey)); b.append(document.createTextNode(label)); return b; }
function card(title, hint, ...kids) {
  const c = E('div', 'card'); const h = el('h3', null, title); if (hint) h.append(E('span', 'hint', hint)); c.append(h);
  for (const k of kids) if (k) c.append(k);
  return c;
}
function textBox(cls, iconKey, title, detail) {
  const b = E('div', cls); b.append(ic(iconKey)); const s = el('span'); s.append(el('b', null, title), document.createTextNode(detail || '')); b.append(s); return b;
}
const money = (c) => D.money(c);
function whoOf(d) {
  const w = E('span', 'who');
  if (d.brand && d.branch) w.append(document.createTextNode(`${nb(d.brand)} `), el('span', null, `· ${nb(d.branch)}`));
  else w.append(document.createTextNode(nb(d.brand || d.branch || '')));
  return w;
}
// a sentence ends with ONE period: clock12 already ends in «a. m.» / «p. m.»
const endDot = (s) => (s.endsWith('.') ? s : `${s}.`);
const placeText = (d) => [d.brand, d.branch].filter(Boolean).map(nb).join(`${NB}·${NB}`);

// ── page shell ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
function render() {
  if (!S.root) return;
  const page = E('div', '');
  page.className = 'ds';
  if (S.page === 'case' && S.case) drawCase(page); else drawQueue(page);
  S.root.replaceChildren(page);
}

// ── the queues (frames 1–3, 14) ─────────────────────────────────────────────────────────────────────────────────────────────
function queueHead(page) {
  const top = E('div', 'top'); const t = el('div');
  const h = el('h1', null, 'Disputas '); h.append(pill()); t.append(h, E('p', 'lede', COPY.lede)); top.append(t); page.append(top);
  const seg = E('div', 'seg'); seg.setAttribute('role', 'tablist');
  for (const [k, label] of COPY.tabs) {
    const b = button(S.tab === k ? P('segon') : '', label, () => { if (S.tab === k) return; S.tab = k; render(); if (!S.lists[k].rows) loadList(k); });
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(S.tab === k)); seg.append(b);
  }
  page.append(seg);
}
function drawQueue(page) {
  queueHead(page);
  const v = S.tab, st = S.lists[v];
  const sect = E('div', 'sect'); sect.append(el('h2', null, COPY.sect[v][0]), E('span', 'cnt', COPY.sect[v][1])); page.append(sect);
  if (!st.rows) {
    if (st.status === 'error') { page.append(errorBox(COPY.loadErr, () => loadList(v))); return; }
    page.append(skeleton()); return;
  }
  if (!st.rows.length) {
    const e = E('div', 'empty'); e.append(ic('inbox'), el('b', null, COPY.empty[v][0]), document.createTextNode(COPY.empty[v][1])); page.append(e); return;
  }
  const qh = E('div', 'qh'); qh.append(el('span', null, 'Pedido'), el('span', null, 'Restaurante · sucursal'), el('span', null, COPY.head[v]), E('span', 'r', 'Cargo'), E('span', 'r', 'Estado'), el('span'));
  page.append(qh);
  const now = Date.now();
  for (const d of st.rows) page.append(qrow(d, v, now));
  if (st.status === 'error') page.append(errorBox(COPY.loadErr, () => loadList(v, true)));   // a failed NEXT page: the rows stay
  const foot = E('div', 'foot'); foot.append(E('span', 'n', COPY.foot[v]));
  if (st.next && st.status !== 'error') { const m = act(COPY.more[v], () => loadList(v, true)); m.disabled = st.busy; foot.append(m); }
  page.append(foot);
}
function rowMid(d, v, now) {
  if (v === 'pending') {
    const c = D.countdown(d.decideBy, now);
    if (c) return { text: c.text, soon: c.soon, meta: 'Vence en ' };
    const t = D.time(d.decideBy); return { text: t ? `Venció a las ${t}` : '', soon: true, meta: '' };   // frame 10's words: past the deadline, the SLA owns it
  }
  if (v === 'review') { const t = D.day(d.reviewSince); return { text: t || '', soon: false, meta: t ? 'Desde ' : '' }; }
  const t = D.day(d.decidedAt); return { text: t ? `${d.expired ? 'Venció' : 'Decidida'} ${t}` : '', soon: false, meta: '' };
}
function qrow(d, v, now) {
  const b = button(P('q'), null, () => openCase(d));
  const m = rowMid(d, v, now);
  const id = d.orderNo;   // already «#N» | null (parseRows)
  const meta = E('span', 'meta');
  if (id) meta.append(el('b', null, id), document.createTextNode(' · '));
  meta.append(document.createTextNode(m.meta)); if (m.soon && v === 'pending') meta.append(E('span', 'metasoon', m.text)); else meta.append(document.createTextNode(m.text));
  const st = E('span', 'st'); st.append(chip(D.chipOf(d)));
  const cv = E('span', 'cv'); cv.append(ic('chev'));
  b.append(E('span', 'id', id || ''), whoOf(d), E('span', `left${m.soon ? ' leftsoon' : ''}`, m.text), meta, E('span', 'amt', money(d.amount)), st, cv);
  return b;
}
function errorBox([title, detail], retry) {
  const b = textBox('refuse', 'alert', title, detail);
  if (retry) { const a = E('div', 'acts'); a.append(btn('', 'Reintentar', retry)); b.lastChild.append(a); }
  return b;
}

async function loadList(v, more = false) {
  const st = S.lists[v];
  if (st.busy) return;
  const g = snap();
  st.busy = true;
  if (!more) { st.status = 'loading'; if (!st.rows) render(); } else render();
  const raw = await call(getDisputesRaw, { view: v, cursor: more ? st.next : undefined }, g);
  if (!g.alive() || raw.obsolete) return;
  st.busy = false;
  if (raw.status === 403) { forbid(); return; }
  const parsed = raw.status === 200 ? W.parseRows(raw.body) : null;
  if (!parsed) { st.status = 'error'; render(); return; }
  st.rows = more && st.rows ? st.rows.concat(parsed.rows) : parsed.rows; st.next = parsed.next; st.status = 'ready';
  render();
  if (v === 'pending' || v === 'review') refreshDot();
}

// ── one case (frames 4–13) ──────────────────────────────────────────────────────────────────────────────────────────────────
function openCase(row) {
  bump();
  S.page = 'case';
  S.case = { row, ev: null, status: 'loading', step: 'start', outcome: null, code: null, note: '', evOpen: false, phase: null, refusal: null, sent: null };
  render(); loadCase();
  try { window.scrollTo(0, 0); } catch (_) { /* not in a browser */ }
}
function backToList() { bump(); S.page = 'list'; S.case = null; render(); loadList(S.tab); }

async function loadCase() {
  const c = S.case; if (!c) return;
  const g = snap();
  c.status = 'loading';
  const raw = await call(getDisputeEvidenceRaw, { disputeId: c.row.id }, g);
  if (!g.alive() || raw.obsolete || S.case !== c) return null;
  if (raw.status === 403) { forbid(); return null; }
  if (raw.status === 404) { backToList(); return null; }
  const ev = raw.status === 200 ? W.parseEvidence(raw.body) : null;
  if (!ev || ev.id !== c.row.id) { c.status = 'error'; render(); return null; }
  c.ev = ev; c.status = 'ready';
  render();
  return ev;
}

function dueOf(ev, row, now) {
  const opened = D.day(ev.openedAt);
  const disputed = opened ? `disputada el ${opened}` : '';
  const out = W.outcomeOf(ev);
  if (out) {
    const at = D.dayTime(out.at);
    return { b: at ? `${out.kind === 'expired' ? 'Venció' : 'Decidida'} el ${at}` : '', s: D.dayTime(ev.openedAt) ? `disputada el ${D.dayTime(ev.openedAt)}` : '', soon: false };
  }
  if (ev.review) { const since = D.dayTime(row.reviewSince); return { b: 'Sin plazo', s: since ? `en revisión desde el ${since}` : '', soon: false }; }
  const cd = D.countdown(ev.decideBy, now);
  if (cd) return { b: `Vence en ${cd.text}`, s: [D.dayTime(ev.decideBy), disputed].filter(Boolean).join(' · '), soon: true };
  const t = D.time(ev.decideBy);
  return { b: t ? `Venció a las ${t}` : '', s: [D.day(ev.decideBy), disputed].filter(Boolean).join(' · '), soon: false };
}
function caseHead(page, ev, row) {
  const back = button(P('back'), null, backToList); back.append(ic('back'), document.createTextNode('Disputas')); page.append(back);
  const d = ev || row;
  const top = E('div', 'top'); const t = el('div');
  const h = el('h1'); const no = d.orderNo;
  h.append(E('span', 'id', no ? `Disputa ${no}` : 'Disputa'), chip(D.chipOf(d), true));
  const subParts = [placeText(d)]; const od = ev ? D.day(ev.orderAt) : null; if (od) subParts.push(`pedido${NB}del${NB}${od}`);
  t.append(h, E('p', 'lede', subParts.filter(Boolean).join(' · '))); top.append(t);
  if (ev) {
    const due = dueOf(ev, row, Date.now()); const dv = E('div', 'due');
    dv.append(E('b', due.soon ? 'duesoon' : '', due.b)); if (due.s) dv.append(el('span', null, due.s)); top.append(dv);
  }
  page.append(top);
}

function drawCase(page) {
  const c = S.case, ev = c.ev;
  caseHead(page, ev, c.row);
  const cards = E('div', 'cards'); page.append(cards);
  if (!ev) {
    if (c.status === 'error') cards.append(errorBox(COPY.caseErr, () => { render(); loadCase(); }));
    else cards.append(skeleton());
    return;
  }
  const out = W.outcomeOf(ev);
  if (out) { drawOutcome(cards, ev, out); return; }
  const mode = W.decideMode(ev, Date.now());
  const deciding = !!c.refusal || (mode === 'decide' && c.step === 'code');   // a refusal stays on the step even once the deadline has passed (frame 10)
  if (ev.review && !deciding) cards.append(banner('rev', 'info', COPY.review[0], COPY.review[1]));
  if (deciding) { cards.append(eviToggle()); if (c.evOpen) evidence(cards, ev); cards.append(decideCard(ev)); return; }
  evidence(cards, ev);
  if (mode === 'none') return;
  cards.append(startCard(ev, mode));
}

// the evidence (frames 4, 7): two(charge, restaurant) · timeline · two(tickets, delivery)
function evidence(cards, ev) {
  const two1 = E('div', 'two'); two1.append(chargeCard(ev), restaurantCard(ev)); cards.append(two1, timelineCard(ev));
  const two2 = E('div', 'two'); two2.append(ticketsCard(ev), deliveryCard(ev)); cards.append(two2);
}
function kv(...pairs) {
  const k = E('div', 'kv');
  for (const [label, value, cls] of pairs) k.append(el('s', null, label), E('span', cls || '', value));
  return k;
}
function chargeCard(ev) {
  const date = ev.charge.verified ? D.day(ev.charge.chargedAt) : null;
  return card('El cargo', null, kv(['Reembolso al cliente', money(ev.charge.amount), 'big'], ['Semana', D.week(ev.charge.weekFrom, ev.charge.weekTo) || ''],
    ['Fecha del cargo', date || 'Sin registro', date ? '' : 'none']));
}
function quote(lab, text) { const q = E('div', 'quote'); q.append(E('span', 'lab', lab), document.createTextNode(text)); return q; }
function restaurantCard(ev) {
  const c = card('Lo que dice el restaurante', D.dayTime(ev.openedAt));
  c.append(quote('Motivo', D.merchantReason(ev.reason)));
  if (ev.merchantNote) c.append(quote('Nota', ev.merchantNote));
  if (ev.photo) {
    const p = E('div', 'photo'); const th = E('div', 'thumb'); th.append(ic('cam'));
    const pt = E('div', 'pt'); pt.append(el('b', null, 'Foto del restaurante'));
    const up = D.dayTime(ev.photo.uploadedAt); if (up) pt.append(el('s', null, `Subida el ${up}`));
    const a = el('a', P('act'));
    a.href = ev.photo.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.append(document.createTextNode('Ver foto '), ic('chev'));
    pt.append(a); p.append(th, pt); c.append(p);
  } else c.append(noPhoto(ev.photoMissing ? 'La foto del restaurante no se pudo adjuntar' : 'El restaurante no adjuntó foto'));
  return c;
}
// the drawn radio: its filled centre is a real element (the drawing's ::after), lavender for «Ganada», rose for «No aprobada»
function radio(on, rej) { const r = E('span', 'rd'); if (on) r.append(E('i', `rdin ${rej ? 'rdrose' : 'rdlav'}`)); return r; }
function noPhoto(text) { const n = E('div', 'nophoto'); n.append(ic('camoff'), el('span', null, text)); return n; }
function timelineCard(ev) {
  const steps = D.timelineSteps(ev.timeline);
  const tl = E('div', `tl${steps.length === 7 ? ' tl7' : ''}`);   // six flow steps, a seventh only for «Cancelado»
  steps.forEach((s, i) => {   // the connector is a real element (the drawing's ::before), absent after the last step
    const r = E('div', `s${s.time ? '' : ' none'}`); if (i < steps.length - 1) r.append(E('span', 'ln'));
    r.append(E('span', `dot${s.time ? '' : ' dotnone'}`), el('b', null, s.label), el('i', null, s.time || 'Sin registro')); tl.append(r);
  });
  return card('Línea de tiempo del pedido', D.day(ev.orderAt), tl);
}
function ticketsCard(ev) {
  const c = card('Tickets de soporte', 'del cliente, en este pedido');
  if (!ev.tickets.length) { c.append(E('p', 'kvnote', COPY.noTickets)); return c; }
  const list = E('div', 'tks');
  for (const t of ev.tickets) {
    const q = quote(D.ticketReason(t.reason), t.text || ''); const at = D.time(t.at);
    if (at) q.firstChild.append(document.createTextNode(' · '), E('span', 'labt', at));   // «FALTÓ ALGO · 8:31 p. m.»
    list.append(q);
  }
  c.append(list);
  if (ev.truncated) c.append(E('p', 'kvnote', COPY.moreTickets));
  return c;
}
function deliveryCard(ev) {
  const by = ev.delivery.by;
  const before = ev.delivery.before.length ? ev.delivery.before.join(', ') + (ev.delivery.moreBefore ? '…' : '') : null;
  return card('Entrega', 'solo como evidencia', kv(['Entregó', by || 'Sin registro', by ? '' : 'none'], ['Asignado antes', before || 'Nadie más', before ? '' : 'none']),
    noPhoto(COPY.deliveryNote));
}
function eviToggle() {
  const c = S.case;
  const b = button(P('evi'), null, () => { c.evOpen = !c.evOpen; render(); });
  b.setAttribute('aria-expanded', String(c.evOpen));
  b.append(ic('chev'), el('b', null, COPY.evi[0]), el('s', null, COPY.evi[1]));
  return b;
}

// step 1 (frames 4, 7, 8, G9/G10): pick the outcome
function choice(ev, disabled) {
  const c = S.case; const ch = E('div', 'choice');
  const opt = (k, title, sub) => {
    const b = button(P(`opt${k === 'lost' ? ' rej' : ''}${c.outcome === k ? ' opton' : ''}`), null, () => { if (c.outcome === k) return; c.outcome = k; c.code = null; render(); });
    b.disabled = disabled; b.setAttribute('aria-pressed', String(c.outcome === k));
    const t = el('span', null, title); t.append(el('small', null, sub)); b.append(radio(c.outcome === k, k === 'lost'), t); return b;
  };
  const amt = money(ev.charge.amount);
  ch.append(opt('won', 'Ganada', `El restaurante recupera ${amt}. Se acredita en su próximo estado de cuenta.`),
    opt('lost', 'No aprobada', `El cargo de ${amt} se mantiene. Es definitiva.`));
  return ch;
}
function startCard(ev, mode) {
  const c = S.case; const cd = card('Decisión');
  if (mode === 'driver') cd.append(textBox('notice', 'lock', COPY.driver[0], COPY.driver[1]));
  if (mode === 'preparing') cd.append(textBox('notice', 'clock', COPY.preparing[0], COPY.preparing[1]));
  const can = mode === 'decide';
  if (!can) c.outcome = null;
  cd.append(choice(ev, !can));
  const f = E('div', 'dfoot'); f.append(E('span', 'help', can ? COPY.pick : ''));
  const go = btn('accent', 'Continuar', () => { if (c.outcome) { c.step = 'code'; c.refusal = null; render(); } });
  go.disabled = !can || !c.outcome; f.append(go); cd.append(f);
  return cd;
}

// step 2 (frames 5, 6, 9, 10): the sentence, the private note, then confirm in the page
function decideCard(ev) {
  const c = S.case; const won = c.outcome === 'won';
  const locked = !!c.refusal || c.phase === 'sending';
  const cd = E('div', 'card'); const h = el('h3', null, `Decisión: ${won ? 'Ganada' : 'No aprobada'}`);
  if (!c.refusal) { const hint = E('span', 'hint'); const ch = button(P('act'), 'Cambiar', () => { c.step = 'start'; c.code = null; render(); }); ch.disabled = c.phase === 'sending'; hint.append(ch); h.append(hint); }
  cd.append(h);
  const f1 = E('div', 'fld'); f1.append(E('span', 'lb', 'Motivo'), E('span', 'sub', COPY.motivoSub));
  const codes = E('div', 'codes');
  for (const code of D.CODES[c.outcome]) {
    const b = button(P(`opt${won ? '' : ' rej'}${c.code === code ? ' opton' : ''}`), null, () => { c.code = code; render(); });
    b.disabled = locked; b.setAttribute('aria-pressed', String(c.code === code)); b.append(radio(c.code === code, !won), el('span', null, D.sentence(code))); codes.append(b);
  }
  f1.append(codes); cd.append(f1);
  const f2 = E('div', 'fld'); const lb = E('span', 'lb', 'Nota interna '); lb.append(E('span', 'req', '(opcional)'));
  const only = chip(['lav', '']); only.textContent = ''; only.append(ic('lock'), document.createTextNode('Solo Sherpa')); lb.append(only);
  const ta = el('textarea', P(`ta${locked ? ' dis' : ''}`)); ta.value = c.note; ta.maxLength = MAX_NOTE; ta.disabled = locked; ta.setAttribute('aria-label', 'Nota interna');
  const count = el('i', null, `${c.note.length} / ${MAX_NOTE}`);
  ta.addEventListener('input', () => { c.note = ta.value.slice(0, MAX_NOTE); count.textContent = `${c.note.length} / ${MAX_NOTE}`; });
  const under = E('span', 'under'); under.append(el('span', null, COPY.noteNever), count);
  f2.append(lb, ta, under); cd.append(f2);
  cd.append(...tail(ev));
  return cd;
}
function tail(ev) {
  const c = S.case;
  if (c.refusal === 'not_independent') return [textBox('refuse', 'alert', COPY.notIndep[0], COPY.notIndep[1])];
  if (c.refusal === 'expired') {
    const day = D.day(ev.decideBy), t = D.time(ev.decideBy);
    const b = textBox('refuse', 'alert', 'No se registró tu decisión', `Vencida: ganada por el restaurante. El plazo de 48${NB}h terminó el ${day} a las ${endDot(t)}`);
    const f = E('div', 'dfoot'); f.append(E('span', 'help', ''), btn('', 'Ver la disputa', () => { c.step = 'start'; c.refusal = null; render(); loadCase(); }));
    return [b, f];
  }
  if (c.refusal === 'unknown' || c.refusal === 'refused') {
    const [t, d] = c.refusal === 'unknown' ? COPY.unknown : COPY.refused;
    const b = textBox('refuse', 'alert', t, d);
    const f = E('div', 'dfoot'); f.append(E('span', 'help', ''), btn('', 'Ver la disputa', () => { c.step = 'start'; c.refusal = null; render(); loadCase(); }));
    return [b, f];
  }
  const won = c.outcome === 'won'; const amt = money(ev.charge.amount); const place = placeText(ev);
  const box = E('div', `confirm${won ? '' : ' rej'}`); const p = el('p');
  if (won) p.append(el('b', null, 'Vas a marcar la disputa como ganada.'), document.createTextNode(` ${place} recupera `), el('b', null, amt),
    document.createTextNode('. Se acredita en su próximo estado de cuenta. Queda registrado a tu nombre y no se puede deshacer.'));
  else p.append(el('b', null, 'Vas a marcar la disputa como no aprobada.'), document.createTextNode(' El cargo de '), el('b', null, amt),
    document.createTextNode(` a ${place} se mantiene. Es definitiva: el restaurante no puede volver a disputar este cargo.`));
  const acts = E('div', 'acts');
  const back = btn('ghost', 'Volver', () => { c.step = 'start'; render(); }); back.disabled = c.phase === 'sending';
  const go = btn(won ? 'accent' : 'rose', `Confirmar: ${won ? 'Ganada' : 'No aprobada'}`, decide, won ? 'check' : null);
  go.disabled = !c.code || c.phase === 'sending';
  acts.append(back, go); box.append(p, acts);
  return [box];
}

async function decide() {
  const c = S.case; if (!c || !c.ev || !c.code || c.phase === 'sending') return;
  const g = snap();
  const sent = { outcome: c.outcome, code: c.code, note: c.note.trim() };
  c.phase = 'sending'; c.sent = sent; render();
  const raw = await call(decideDisputeRaw, { disputeId: c.ev.id, outcome: sent.outcome, code: sent.code, note: sent.note }, g);
  if (!g.alive() || raw.obsolete || S.case !== c) return;
  let r = W.classifyDecide(raw);
  if (r.kind === 'unknown') {   // rule 17: an uncertain answer is read back, never assumed either way; a stored decision
    // (ours or another admin's) is what the page then draws, so only «is one stored?» matters
    const ev = await loadCase(); if (!g.alive() || S.case !== c) return;
    r = { kind: ev && ev.decision ? 'read_back' : 'unknown' };
  }
  c.phase = null;
  if (r.kind === 'forbidden') { forbid(); return; }
  if (r.kind === 'not_found') { backToList(); return; }
  if (r.kind === 'committed' || r.kind === 'already_decided' || r.kind === 'read_back') {
    c.step = 'start'; c.refusal = null; invalidateLists(); refreshDot();   // the queues and the menu dot no longer hold this dispute
    if (r.kind === 'read_back') render(); else await loadCase();
    return;
  }
  if (r.kind === 'preparing') { c.step = 'start'; c.refusal = null; await loadCase(); return; }
  c.refusal = r.kind === 'not_independent' || r.kind === 'expired' || r.kind === 'refused' ? r.kind : 'unknown';
  render();
}
function invalidateLists() { for (const k of Object.keys(S.lists)) S.lists[k] = blank(); }

// the outcome (frames 11–13)
function banner(kind, iconKey, title, detail, credit) {
  const b = E('div', `result${kind ? ` ${kind}` : ''}`); b.append(ic(iconKey));
  const rb = E('div', 'rb'); rb.append(el('b', null, title));
  if (detail) rb.append(detail instanceof Node ? detail : el('s', null, detail));
  if (credit) { const cr = E('span', 'credit'); const s = el('span'); s.append(el('i', null, credit), document.createTextNode(' · Se acredita en su próximo estado de cuenta')); cr.append(ic('check'), s); rb.append(cr); }
  b.append(rb); return b;
}
function drawOutcome(cards, ev, out) {
  const amt = money(ev.charge.amount);
  if (out.kind === 'expired') {
    cards.append(banner('', 'clock', 'Vencida: ganada por el restaurante', `Nadie decidió dentro de las 48${NB}h, así que el restaurante gana automáticamente.`, amt));
    const two = E('div', 'two'); two.append(chargeCard(ev), restaurantCard(ev)); cards.append(two);
  } else {
    const won = out.kind === 'won';
    const s = el('s'); s.append(document.createTextNode('Decidida por '), el('i', null, nb(out.by)), document.createTextNode(` el ${endDot(D.dayTime(out.at) || '')}`));
    if (!won) s.append(document.createTextNode(' Es definitiva: este cargo no se puede volver a disputar.'));
    cards.append(banner(won ? '' : 'rej', won ? 'check' : 'info', won ? 'Ganada: el restaurante recupera el cargo' : 'No aprobada: el cargo se mantiene', s, won ? amt : null));
    const why = card('Motivo de la decisión', null, quote('Lo que ve el restaurante', out.sentence || ''));
    if (out.note) { const pv = E('div', 'priv'); const lab = E('span', 'plab'); lab.append(ic('lock'), document.createTextNode('Nota interna · solo Sherpa')); pv.append(lab, document.createTextNode(out.note)); why.append(pv); }
    const two = E('div', 'two'); two.append(chargeCard(ev), why); cards.append(two);
  }
  cards.append(eviToggle());
  if (S.case.evOpen) evidence(cards, ev);
}

// ── lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function reset() { S.tab = 'pending'; S.lists = emptyLists(); S.page = 'list'; S.case = null; }
function revoke() { bump(); if (S.tick) globalThis.clearInterval(S.tick); S.tick = null; reset(); S.dotUid = null; setNavDot('disputas', null); if (S.host) S.host.replaceChildren(); }
function forbid() { revoke(); }

registerView({
  id: 'disputas',
  group: 'Sherpa',
  admin: true,
  label: 'Disputas',
  icon: NAV_ICON,
  visible: (sel) => {
    const on = DISPUTAS_LIVE === true && !!sel && sel.platform_admin === true;
    // the menu dot is read once per signed-in admin when the entry first shows, then on every queue load and decision
    if (on && sel.uid && S.dotUid !== sel.uid) { S.dotUid = sel.uid; setNavDot('disputas', null); Promise.resolve().then(refreshDot); }
    return on;
  },
  revoke,
  mount(host, sel) {
    bump();
    if (sel.uid !== S.uid) reset();
    S.uid = sel.uid; S.host = host; S.root = el('div'); host.replaceChildren(S.root);
    render();
    if (S.page === 'case' && S.case) loadCase(); else loadList(S.tab);
    // the countdowns move; never while the admin is on the decision step (the note field keeps its focus) or a decide is out
    S.tick = globalThis.setInterval(() => { if (S.root && !(S.case && (S.case.step === 'code' || S.case.phase === 'sending'))) render(); }, 30e3);
  },
  unmount() { bump(); if (S.tick) globalThis.clearInterval(S.tick); S.tick = null; S.root = null; S.host = null; },
  canLeave() { return !(S.case && S.case.phase === 'sending'); },
});
