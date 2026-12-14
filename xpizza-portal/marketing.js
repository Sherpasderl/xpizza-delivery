// Portal «Marketing» — «Ofertas», the DRAWING half (MOCKUP-portal-marketing v5, OWNER-APPROVED 11-14), slice O1: the page, the text
// tabs «Campañas» | «Crear campaña», the Campañas list (Ofertas), the honest empty state and the «Crear campaña» offer cards. The
// builder dialog (O2) and the detail / state moves (O3) follow. Every v5 block whose DATA the server does not have is ABSENT — never
// «—» or 0 — and named in SOURCE_GATE with its reason (advisor 11-14, rule 8); marketing.test.mjs enforces the list.
//
// NAV (advisor 11-14): shown only with marketing.read AND the last-known offers switch ON (session cache, default hidden: offers stay
// off in prod until the go-live gate, so no merchant finds an empty page). A background read after load refreshes the cache; a flip
// is applied on the NEXT navigation (shell requestNavRefresh), never under the user. A direct visit with the switch off draws the
// title + lede only (NOT-DRAWN state, logged in NOT_DRAWN).
// A MANAGER (marketing.read without marketing.edit) reads the same list; no «Crear campaña», no «Acciones» (the server refuses).
import { registerView, requestNavRefresh, toast } from './shell.js';
import { token } from './auth.js';
import { getMyBranches, getMarketingRaw } from './api.js';
import { el, svg, button, topBlock, errBox, skeleton, OFFLINE } from './ops-dom.js';
import * as ML from './marketing-logic.js';
import { openBuilder, openEditor, openRepeater, closeBuilder, builderOpen } from './marketing-builder.js';
import { mountDetail, unmountDetail, refreshDetail } from './marketing-detail.js';
import { openAnuncio, closeAnuncio, openCancel, closeCancel, anuncioRows, anuncioSection, anuncioHero, anuncioDetail, anuncioOnFrom, anuncioPriceFrom } from './marketing-anuncio.js';

// ── what v5 draws that this build does NOT (advisor 11-14) ─────────────────────────────────────────────────────────────────────
export const SOURCE_GATE = Object.freeze([
  ['summary', 'the summary sentence + the three figures: pedidos · costo · vendido por L 1 — no per-offer results read yet — 5f, planned'],
  ['fresh', '«Actualizado hace N h» — it states the freshness of the results read, which does not exist yet'],
  ['period', 'the period pill «Últimos 30 días» — it only drives the results figures'],
  ['ventas', 'the «Ventas» column — no per-offer attributed sales'],
  ['repeat-live', '«Repetir» on Activa / Pausada rows — the server repeats ENDED offers only — not_ended otherwise'],
  ['delete', '«Eliminar» on a draft / Programada — the server has no delete'],
  ['anuncios', 'the «Anuncios» section, the Anuncio hero and the eligibility line — the Anuncio stays dark — the ledger is unbuilt'],
  ['how-anuncios', 'the «Anuncios.» paragraph of «¿Cómo funcionan?» — the Anuncio stays dark'],
  ['sherpa-collections', '«Campañas de Sherpa» — no server for the collections yet'],
  ['detail-results', 'the detail\'s headline, the three figures, the weekly chart, «Resultados», the per-branch sales, the «not yet» reorder line and the end sheet\'s «Lleva» row — the per-offer results read, 5f'],
  ['empty-results', 'the empty state\'s «acá vas a ver cuánto vendiste… cuántos pedidos trajo…» — it promises results the page cannot show until the per-offer results read lands, 5f'],
]);
// the Anuncio's drawing (marketing-anuncio.js) mounts ONLY once 'anuncios' leaves SOURCE_GATE (advisor 12-12: built, unreachable until
// the restaurant ledger + the Pagos statement land) — every Anuncio path below is behind this one flag
export const ANUNCIO_DRAWN = !SOURCE_GATE.some(([id]) => id === 'anuncios');
// what v5 draws that offers v1 does NOT have at all (owner 11-15) — v2 brings them on the payout ledger
export const NOT_IN_V1 = Object.freeze([
  ['caps', 'every cap: the builder\'s and the editor\'s «Límites» row, the review line, «Pausada · tope», «Subir tope», the cap banners and the detail\'s Límites progress — a write never carries `caps`'],
  ['envio', 'the «Envío gratis» offer type: its card is not shown — 3a refuses it with type_not_supported — until the payout ledger can charge the restaurant'],
]);
// states the server produces that v5 does not draw (advisor 11-14: render nothing until a frame is approved)
export const NOT_DRAWN = Object.freeze([
  ['switch-off', 'offers_enabled off, and once drawn anuncio_enabled off too: the nav is hidden; a direct visit draws the title + lede only'],
  ['live-drift', 'an offer whose price-path mirror disagrees, marketing-logic driftOf — wired, not rendered; design delta commissioned'],
]);

const LEDE = 'Ofertas y anuncios para vender más en la app.';
const LEDE_EMPTY = 'Ofertas y anuncios para vender más en la app. Vos elegís qué, cuándo y hasta cuánto.';
const ICONS = Object.freeze({
  'i-percent': ['M19 5 5 19', { tag: 'circle', cx: 6.5, cy: 6.5, r: 2.5 }, { tag: 'circle', cx: 17.5, cy: 17.5, r: 2.5 }],
  'i-coin': [{ tag: 'circle', cx: 12, cy: 12, r: 9 }, 'M9.5 7.5v9h5'],
  'i-gift': ['M20 12v9H4v-9M2 7h20v5H2zM12 21V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z'],
  'i-truck': ['M1 4h14v12H1zM15 9h5l3 3v4h-8z', { tag: 'circle', cx: 5.5, cy: 18.5, r: 1.8 }, { tag: 'circle', cx: 18.5, cy: 18.5, r: 1.8 }],
  'i-userplus': ['M15 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', { tag: 'circle', cx: 8, cy: 7, r: 4 }, 'M20 8v6M23 11h-6'],
});
const DOWN = 'M6 9l6 6 6-6', CHECK = 'M5 12l5 5L20 7';
const MEGAPHONE = 'M3 10v4h3l6 4V6L6 10H3zM15.5 9.5a3.6 3.6 0 0 1 0 5';   // v5's own nav icon (its two paths as one d)
const ico = (k) => svg(...ICONS[k]);

// the offer cards (v5 tpl-ofertas, verbatim) — offers v1 (owner 11-15): the four V1_TYPES, a 2×2 grid; «Envío gratis» is held (NOT_IN_V1)
const CARDS = Object.freeze([
  { type: 'pct', tone: 'mint', cat: 'Descuento', title: 'Porcentaje en todo el menú', line: 'Ej.: 15 % en cada pedido, hasta L 100 de descuento.', ben: 'Aparecés en la sección Ofertas de la app' },
  { type: 'lps', tone: 'sky', cat: 'Lempiras', title: 'Lempiras de descuento con mínimo', line: 'Ej.: L 50 en pedidos desde L 300.', ben: 'Sube el ticket: el cliente completa el mínimo' },
  { type: 'bogo', tone: 'rose', cat: '2 × 1', title: 'Comprá 1 y llevate otro gratis', line: 'El cliente paga un producto y se lleva otro de igual o menor valor.', ben: 'Se muestra con una etiqueta en tu menú' },
  { type: 'nuevos', tone: 'lav', cat: 'Clientes nuevos', title: 'Para clientes nuevos', line: 'Un descuento solo en el primer pedido con tu restaurante.', ben: 'Solo la ven clientes que nunca te pidieron' },
]);
const MENU_WORD = Object.freeze({ view: 'Ver', pause: 'Pausar', resume: 'Reanudar', edit: 'Editar', end: 'Terminar', repeat: 'Repetir', continue: 'Seguir editando' });
const ESTADO_WORD = Object.freeze({ all: 'Todas', live: 'Activas', scheduled: 'Programadas', paused_owner: 'Pausadas', ended: 'Terminadas', draft: 'Borradores' });

// ── the switch, cached per session (advisor 11-14: cached-first, default hidden) ───────────────────────────────────────────────
const SW_KEY = (uid, brandId) => `sherpa.portal.mkt.${uid}|${brandId}`;
const swGet = (uid, brandId) => { try { return sessionStorage.getItem(SW_KEY(uid, brandId)) === '1'; } catch (_) { return false; } };
const swSet = (uid, brandId, on) => { try { sessionStorage.setItem(SW_KEY(uid, brandId), on ? '1' : '0'); } catch (_) { /* no storage: stays hidden */ } };

// the page's clock (tests align it with the server's; the builder's «hoy» and the default start read it)
export const clock = { now: () => Date.now() };
const S = {
  gen: 0, uid: null, sel: null, navSel: null, host: null, body: null,
  status: 'idle', tab: 'home', branches: [], reads: null, offers: [], off: false,
  filter: { rid: 'all', estado: 'all' }, howOpen: false, menu: null,
  detail: null, dhost: null, ohost: null, adetail: null, aopen: null, ahost: null,   // the Anuncio: the open booking (detail); its row menu; the cancel sheet's host   // O3: the open offer's id; the detail's host; the list's row-move host
  loadSeq: 0, notice: null,   // r6.1: the newest list request wins; the UNKNOWN banner over the list
  wgen: 0,   // owner 11-17 / Codex #129 P1-2: the page's write generation (newWrite)
};
const can = (cap) => !!(S.sel && S.sel.caps.includes(cap));
function snap() {
  const g = { gen: S.gen, uid: S.uid, brandId: S.sel ? S.sel.brandId : null };
  g.alive = () => g.gen === S.gen && g.uid === S.uid && !!S.sel && g.brandId === S.sel.brandId;
  g.assertLive = () => { if (!g.alive()) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); };
  return g;
}
document.addEventListener('portal:auth', (e) => {
  const uid = e && e.detail ? e.detail.uid : null;
  S.gen += 1;
  dropConfirm();   // owner 11-17: another account (or a re-auth) cancels the list's confirmations
  if (uid !== S.uid) { S.offers = []; S.reads = null; S.branches = []; S.status = 'idle'; S.menu = null; closeDetail(); if (S.body) S.body.replaceChildren(); }
  S.uid = uid;
});

// the brand's member branches the caller may read marketing for (getMyBranches), in the server's order
async function branchesOf(g) {
  const e1 = await getMyBranches({ token, assertLive: g.assertLive });
  const br = (e1 && Array.isArray(e1.brands) ? e1.brands : []).find((x) => x && x.brand_id === g.brandId);
  if (br && typeof br.name === 'string') S.brandName = br.name;
  return (e1 && Array.isArray(e1.branches) ? e1.branches : [])
    .filter((b) => b && b.brand_id === g.brandId && b.state === 'member' && !b.degraded && Array.isArray(b.caps) && b.caps.includes('marketing.read'));
}
// ONE branch read → { kind } (readModel) | { kind: 'error' } (transport / non-200 / unreadable: the OFFLINE box)
async function readOne(rid) {
  let res;
  try { res = await getMarketingRaw({ rid, token }); } catch (_) { return { kind: 'error' }; }
  if (!res || res.transport || res.status !== 200) return { kind: 'error' };
  const m = ML.readModel(res.body);
  if (m.kind === 'unreadable') return { kind: 'error' };
  m.rid = rid; m.body = res.body;   // the Anuncio list reads each branch's bookings from its own answer (marketing-anuncio.js anuncioRows)
  return m;
}

// the background revalidation of the cached switch: after the session opens (never awaited by a paint)
document.addEventListener('portal:ready', () => { revalidateSwitch().catch(() => {}); });
async function revalidateSwitch() {
  const sel = S.navSel;   // the shell's brand-level selection, as last handed to visible() (the item may be hidden: never mounted)
  if (!S.uid || !sel || !sel.caps.includes('marketing.read')) return;
  const g = { gen: S.gen, uid: S.uid, brandId: sel.brandId };
  g.alive = () => g.gen === S.gen && g.uid === S.uid && !!S.navSel && S.navSel.brandId === g.brandId;
  g.assertLive = () => { if (!g.alive()) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); };
  const bs = await branchesOf(g);
  if (!g.alive() || !bs.length) return;
  const r = await readOne(bs[0].rid);
  if (!g.alive() || r.kind === 'error') return;
  const on = r.kind === 'ok' || (ANUNCIO_DRAWN && anuncioOnFrom([{ rid: bs[0].rid, body: r.body }]));   // Codex #844-1: either switch shows Marketing
  if (on !== swGet(S.uid, g.brandId)) { swSet(S.uid, g.brandId, on); requestNavRefresh(); }
}

// r6.1 P1-3: the NEWEST request wins — every load takes a request id; an answer older than the newest issued request is dropped
async function load() {
  const g = snap(), id = ++S.loadSeq;
  const live = () => g.alive() && id === S.loadSeq;
  if (!S.reads) { S.status = 'loading'; render(); }
  try {
    const bs = await branchesOf(g);
    if (!live()) return;
    S.branches = bs;
    const rids = S.filter.rid === 'all' ? bs.map((b) => b.rid) : bs.filter((b) => b.rid === S.filter.rid).map((b) => b.rid);
    const reads = await Promise.all(rids.map(readOne));
    if (!live()) return;
    if (reads.some((r) => r.kind === 'error') || !reads.length) { S.status = 'error'; S.reads = null; S.offers = []; render(); return; }   // never the old rows under it
    S.off = reads.some((r) => r.kind === 'off');   // the OFFERS switch
    S.reads = reads;
    swSet(S.uid, g.brandId, pageOn());
    S.offers = S.off ? [] : ML.unionOffers(reads.map((r) => r.offers));
    S.status = 'ready';
    if (S.detail) { const o = S.offers.find((x) => x.id === S.detail); if (o) refreshDetail(o); else closeDetail(); }   // the page follows the fresh read
  } catch (err) {
    if (!live() || (err && err.kind === 'obsolete')) return;
    S.status = 'error'; S.reads = null; S.offers = [];
  }
  render();
}

// ── render ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function render() {
  if (!S.body) return;
  const empty = S.status === 'ready' && pageOn() && S.offers.length === 0 && !(ANUNCIO_DRAWN && adRows().length);
  const { top } = topBlock('Marketing', empty && S.tab === 'home' ? LEDE_EMPTY : LEDE, []);
  if (S.detail && S.status === 'ready' && !S.off) { S.body.replaceChildren(S.dhost); return; }   // O3: the detail replaces the list
  if (ANUNCIO_DRAWN && S.adetail && S.status === 'ready' && pageOn()) { const x = adRows().find((r) => r.id === S.adetail); if (x) { S.body.replaceChildren(...anuncioDetail(adDetailCtx(x)), S.ahost); return; } S.adetail = null; }
  const out = [top];
  // the fallback (owner 11-15, v5b 1c): between the filters and «Ofertas» once the list is in; above whatever stands in for it before
  if (S.notice && (S.status !== 'ready' || !pageOn() || S.tab !== 'home' || empty)) out.push(noticeEl());
  if (S.status === 'loading') out.push(skeleton());
  else if (S.status === 'error') out.push(errBox(OFFLINE[0], OFFLINE[1], () => load()));
  else if (S.status === 'ready' && pageOn()) {   // offers OFF with the Anuncio ON: the page is the Anuncio's (Codex #844-1)
    out.push(tabs());
    if (S.tab === 'create' && can('marketing.edit')) out.push(createTab());
    else if (empty) out.push(emptyState());
    else out.push(...homeTab());
    if (S.ohost) out.push(S.ohost);   // a row move's sheet / refusal
  }
  S.body.replaceChildren(...out);
}

function tabs() {
  const nav = el('nav', 'mk5-tabs'); nav.setAttribute('aria-label', 'Secciones de Marketing');
  const items = [['home', 'Campañas'], ...(can('marketing.edit') ? [['create', 'Crear campaña']] : [])];
  for (const [id, word] of items) {
    const on = S.tab === id;
    const b = button(`mk5-tab${on ? ' mk5-on' : ''}`, word, () => { if (S.tab !== id) { S.tab = id; S.menu = null; S.notice = null; render(); } });
    if (on) b.setAttribute('aria-current', 'page');
    nav.append(b);
  }
  return nav;
}

// a pill dropdown (the v5 .vpre.dd + .menu idiom): one open at a time, closed by a pick or a second click
function pill(id, label, options, onPick, { on = false } = {}) {
  const k = el('div', 'mk5-kebab');
  const b = button(`mk5-pill${on ? ' mk5-chosen' : ''}`, label, () => { S.menu = S.menu === id ? null : id; render(); });
  b.setAttribute('aria-haspopup', 'listbox'); b.setAttribute('aria-expanded', S.menu === id ? 'true' : 'false');
  b.append(svg(DOWN));
  k.append(b);
  const m = el('div', `mk5-menu mk5-list${S.menu === id ? ' mk5-open' : ''}`); m.setAttribute('role', 'listbox');
  for (const o of options) {
    const ob = button('mk5-opt', o.word, () => { S.menu = null; onPick(o.value); });
    ob.setAttribute('role', 'option'); ob.setAttribute('aria-selected', o.selected ? 'true' : 'false');
    if (o.count !== undefined) ob.append(el('span', 'mk5-count', String(o.count)));
    m.append(ob);
  }
  k.append(m);
  return k;
}

function homeTab() {
  const out = [];
  const bar = el('div', 'mk5-bar');
  const filt = el('div', 'mk5-filt'); filt.setAttribute('role', 'group'); filt.setAttribute('aria-label', 'Filtros');
  if (S.branches.length > 1) {
    const cur = filterRid() ? S.branches.find((b) => b.rid === S.filter.rid) : null;
    filt.append(pill('fbr', cur ? cur.name : 'Todas las sucursales',
      [{ value: 'all', word: 'Todas las sucursales', selected: !cur }, ...S.branches.map((b) => ({ value: b.rid, word: b.name, selected: !!cur && cur.rid === b.rid }))],
      (v) => { S.filter.rid = v; S.reads = null; S.notice = null; load(); }, { on: !!cur }));
  }
  const counts = ML.estadoCounts(S.offers);
  filt.append(pill('fst', S.filter.estado === 'all' ? 'Estado' : ESTADO_WORD[S.filter.estado],
    ML.ESTADOS.map((e) => ({ value: e, word: ESTADO_WORD[e], count: counts[e], selected: S.filter.estado === e })),
    (v) => { S.filter.estado = v; render(); }, { on: S.filter.estado !== 'all' }));
  bar.append(filt);
  if (S.offers.length) out.push(bar);   // the filters are the offers' (D6: an Anuncio-only list draws none)
  if (S.notice) out.push(noticeEl());
  if (S.offers.length) { const sect = el('div', 'mk5-sect'); sect.append(el('h2', null, 'Ofertas')); out.push(sect, list(ML.byEstado(S.offers, S.filter.estado))); }
  if (ANUNCIO_DRAWN) { const a = anuncioSection(adListCtx()); if (a) out.push(a); if (S.ahost) out.push(S.ahost); }
  return out;
}

// the calm, NEUTRAL fallback notice (v5b 1c: surface-2, hairline, ink text, the info icon) — never the error style
// owner 11-17: the sentence, and under it — only in U4 while the page still holds the attempt — the «Volver a confirmar» text button
function noticeEl() {
  const n = el('div', 'mk5-notice'); n.dataset.notice = 'unknown'; n.setAttribute('role', 'status');
  const col = el('div', 'mk5-ncol'); col.append(el('span', null, S.notice));
  const p = C.pend;
  if (S.notice === ML.UNKNOWN_WORD && p && p.done && !p.busy && p.g.alive()) col.append(button('mk5-reconf', ML.RECONFIRM_WORD, () => confirmOnce(p, false)));
  n.append(svg({ tag: 'circle', cx: 12, cy: 12, r: 9 }, 'M12 11v5M12 8h.01'), col);
  return n;
}

function list(offers) {
  const wrap = el('div', 'mk5-list');
  const lh = el('div', 'mk5-lh');
  for (const h of ['', 'Campaña', 'Estado', 'Horario', '']) lh.append(el('span', null, h));
  wrap.append(lh);
  const rows = ML.listRows(offers, { nBranches: S.branches.length, canEdit: can('marketing.edit') });
  for (const r of rows) {
    const row = el('div', 'mk5-row'); row.dataset.offer = r.id;
    const ic = el('span', 'mk5-ico'); ic.append(ico(r.icon));
    const c1 = el('div', 'mk5-c1');
    c1.append(button('mk5-lnk', r.name, () => openDetail(r.id)));   // O3: the name opens the detail
    if (r.branchNote) c1.append(el('span', 'mk5-br', r.branchNote));
    const c2 = el('div', 'mk5-c2');
    const st = el('span', 'mk5-st'); st.append(el('i', `mk5-dot mk5-${r.status.key}`), document.createTextNode(r.status.word));
    if (r.status.key === 'pausa') { st.append(el('span', 'mk5-why', '· vos')); st.title = ML.pausedWord(r.pausedAt, clock.now()); }   // v5: the owner's pause (the only pause the server has), dated by 3a's paused_at
    c2.append(st);
    const c3 = el('div', 'mk5-c3');
    if (r.horario) c3.textContent = r.horario; else c3.append(el('span', 'mk5-faint', 'Sin programar'));
    const c5 = el('div', 'mk5-c5 mk5-kebab');
    if (r.menu.length) {
      const mid = `rm-${r.id}`;
      const b = button('mk5-act', 'Acciones', () => { S.menu = S.menu === mid ? null : mid; render(); });
      b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', S.menu === mid ? 'true' : 'false');
      b.append(svg(DOWN));
      const m = el('div', `mk5-menu${S.menu === mid ? ' mk5-open' : ''}`); m.setAttribute('role', 'menu');
      for (const a of r.menu) {
        const ob = button(a === 'end' ? 'mk5-opt mk5-danger' : 'mk5-opt', MENU_WORD[a], () => { S.menu = null; render(); onRowAction(a, r.id); });
        ob.setAttribute('role', 'menuitem'); ob.dataset.act = a;
        m.append(ob);
      }
      c5.append(b, m);
    }
    row.append(ic, c1, c2, c3, c5);
    wrap.append(row);
  }
  return wrap;
}

function offerCards() {
  const sect = el('div', 'mk5-osect');
  sect.append(el('h2', null, 'Creá tu propia oferta'),
    el('p', 'mk5-olede', 'Elegí un tipo. Todo viene con valores sugeridos que podés cambiar, y el descuento lo cubre tu restaurante.'));
  const grid = el('div', 'mk5-ogrid');
  for (const c of CARDS.filter((x) => ML.offerTypesShown().includes(x.type))) {   // the audience flag (owner 11-16) holds the nuevos card
    const t = c.tone;
    const card = el('div', `mk5-card mk5-bg-${t}`); card.setAttribute('role', 'button'); card.tabIndex = 0; card.dataset.otype = c.type; card.dataset.tone = t;
    const i = el('span', `mk5-cico mk5-vv-${t}`); i.append(ico(ML.TYPE_ICON[c.type]));
    const ben = el('div', `mk5-ben mk5-ink-${t}`); ben.append(svg(CHECK), el('span', null, c.ben));
    card.append(el('i', `mk5-glow mk5-vv-${t}`), i, el('div', `mk5-ccat mk5-ink-${t}`, c.cat), el('h3', null, c.title), el('p', 'mk5-cline', c.line), ben, el('span', `mk5-cbtn mk5-vv-${t}`, 'Comenzar'));
    const go = () => startBuilder({ type: c.type });
    card.addEventListener('click', go);
    card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    grid.append(card);
  }
  sect.append(grid);
  return sect;
}

function createTab() {
  const v = el('div', 'mk5-v5');
  if (ANUNCIO_DRAWN) v.append(anuncioHero(adHeroCtx()));   // v5 tpl-hero, above «Creá tu propia oferta»
  if (S.off) return v;   // offers OFF: no offer cards, no «¿Cómo funcionan?» about them (the Anuncio's hero stands alone)
  v.append(offerCards());
  const how = button('mk5-how', '¿Cómo funcionan?', () => { S.howOpen = !S.howOpen; render(); });
  how.setAttribute('aria-expanded', S.howOpen ? 'true' : 'false');
  v.append(how);
  if (S.howOpen) {
    const box = el('div', 'mk5-howbox');
    const p = el('p', 'mk5-howp');
    p.append(el('b', null, 'Ofertas.'), document.createTextNode(' Un descuento que cubre tu restaurante. Aparece en la sección «Ofertas» de la app y con una etiqueta en tu menú, solo en los días y horas que elijás. Sherpa no te cobra.'));
    box.append(p);
    v.append(box);
  }
  return v;
}

function emptyState() {
  const v = el('div', 'mk5-v5');
  const e = el('div', 'mk5-empty');
  e.append(el('h2', null, 'Todavía no tenés campañas'));
  if (can('marketing.edit')) e.append(el('p', null, 'Empezá por acá:'));   // the results sentence before it: SOURCE_GATE empty-results
  v.append(e);
  if (ANUNCIO_DRAWN) v.append(anuncioHero(adHeroCtx()));   // v5: the hero is cloned into the empty state too
  if (can('marketing.edit') && !S.off) v.append(offerCards());
  return v;
}

// ── the Anuncio (marketing-anuncio.js; reached ONLY when ANUNCIO_DRAWN) ───────────────────────────────────────────────────────
const filterRid = () => (S.filter.rid === 'all' ? null : S.filter.rid);   // the branch filter's rid, or null for «Todas» (ONE scope test)
const adRows = () => (S.reads ? anuncioRows(S.reads.filter((r) => r.rid).map((r) => ({ rid: r.rid, body: r.body })), S.branches, clock.now()) : []);
const adOn = () => !!S.reads && anuncioOnFrom(S.reads.filter((r) => r.rid).map((r) => ({ rid: r.rid, body: r.body })));   // the Anuncio switch (D6c)
const adCtx = () => ({ ...builderCtx(), scopeRid: filterRid() });
// the page is drawn when EITHER switch is on (Codex #844-1): the offers switch, or — once drawn — the Anuncio's own switch
function pageOn() { return !S.off || (ANUNCIO_DRAWN && adOn()); }
function adBook() { closeCancel(); openAnuncio(S.host, adCtx()); }
function adCancel(x) { if (!S.ahost) return; const c = builderCtx(); openCancel(S.ahost, x, { token, toast, now: c.now, onWrite: c.onWrite, onDone: () => { S.adetail = null; S.aopen = null; S.reads = null; load(); } }); }   // Codex #844-4: the cached view goes first ⇒ loading, never the stale row
const adListCtx = () => ({ rows: adRows(), on: adOn(), canEdit: can('marketing.edit'), openMenu: S.aopen,
  onMenu: (id) => { S.aopen = id; S.menu = null; render(); }, onView: (x) => { S.adetail = x.id; S.aopen = null; render(); }, onCancel: adCancel, onBook: adBook });
const adHeroCtx = () => ({ on: adOn(), priceCents: anuncioPriceFrom(S.reads ? S.reads.filter((r) => r.rid).map((r) => ({ rid: r.rid, body: r.body })) : []), brandName: S.brandName || '', canEdit: can('marketing.edit'), onBook: adBook });
const adDetailCtx = (x) => ({ row: x, on: adOn(), canEdit: can('marketing.edit'), onBack: () => { S.adetail = null; render(); }, onBook: adBook, onCancel: adCancel });

// ── the builder (marketing-builder.js, O2) ───────────────────────────────────────────────────────────────────────────────────
function builderCtx() {
  const origin = { uid: S.uid, brandId: S.sel ? S.sel.brandId : null };   // the account + brand every write of this context started in
  return { branches: S.branches.map((b) => ({ rid: b.rid, name: b.name, address: b.location && typeof b.location.address_line === 'string' ? b.location.address_line : null })),
    brandId: S.sel ? S.sel.brandId : null, onDuplicate: (id) => showExisting(id), brandName: S.brandName || '', token, toast, now: () => clock.now(), onDone: () => { S.tab = 'home'; S.reads = null; load(); }, onChanged: () => load(), onUnknown: (o) => afterUnknown(origin, o), onWrite: newWrite, onChangeType: () => { S.tab = 'create'; render(); } };
}
// r6.1 (owner 11-15): a write whose outcome is UNKNOWN — every dialog / sheet / detail closes, «Campañas» RE-READS (no cached row paints
// meanwhile, nor after a failed read) and the banner says so. The list is the truth. A write whose dialog was DISMISSED first still
// lands here (Codex r6.1-build P1-1) — the dialog now open (another opening) stays; only another account / brand (or no page) drops it.
function afterUnknown(origin, { dismissed = false, retry = null, wg = null } = {}) {
  if (!origin || origin.uid !== S.uid || !S.sel || origin.brandId !== S.sel.brandId || !S.body) return;
  // Codex #129 P1-2 / #130: a handoff from a write that a NEWER one superseded changes NOTHING — checked FIRST: no drop of the newer
  // write's held attempt, no notice, no re-read (it could only strand «Confirmando» or revive the old write beside the new one)
  if (wg !== null && wg !== S.wgen) return;
  if (!dismissed) closeBuilder();
  closeDetail();
  dropConfirm();
  S.tab = 'home'; S.menu = null; S.reads = null; S.offers = []; S.status = 'loading'; S.notice = retry ? ML.CONFIRMING_WORD : ML.UNKNOWN_WORD;
  render();
  load();
  if (retry) { C.pend = { g: snap(), retry, step: 0, t0: _confirmTimers.now(), timer: null, busy: false, done: false }; nextConfirm(C.pend); }
}
// ── owner 11-17 (MOCKUP-portal-marketing-unknown, APPROVED as recommended): the list keeps confirming the SAME op_id ───────────────
// C.pend: the ONE attempt the page still holds — in memory only, never stored. `retry` (from the dialog that sent it) re-sends the very
// same request; ONLY its answer under that op_id (ML.classifyConfirmation) settles anything — never the list's content (a row present or
// missing, its rev or state). The schedule: ML.CONFIRM_DELAYS (+3 s, +10 s, +30 s), then U4 + «Volver a confirmar» (one more try each
// press). Cancelled (dropConfirm) by leaving the page, another account / brand, a NEW write, or a newer UNKNOWN.
// Cancelling only stops OUR asking: the server may still land the held request (its op_id claim lives 7 days), so no notice ever
// says it was dropped — the last word is U4's «check the list», which stays true either way.
const C = { pend: null };
export const _confirmTimers = { now: () => Date.now(), set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t) };   // the tests' fake timers replace these
// a NEW write from this page (the builder's / detail's ctx.onWrite, BEFORE it sends): drops the held attempt and moves the write
// generation — an UNKNOWN handed over later by an older write carries an older generation and is never held (Codex #129 P1-2)
function newWrite() { dropConfirm(); S.wgen += 1; return S.wgen; }
function dropConfirm() {
  const p = C.pend;
  if (!p) return;
  if (p.timer) _confirmTimers.clear(p.timer);
  C.pend = null;
  if (S.notice === ML.CONFIRMING_WORD) S.notice = ML.UNKNOWN_WORD;   // the last word stands, without the button (nothing is held now)
}
function nextConfirm(p) {
  if (p.step >= ML.CONFIRM_DELAYS.length) { p.done = true; S.notice = ML.UNKNOWN_WORD; render(); return; }   // U4 (+ U4b while held)
  // Codex #129 P2-4: each try is DUE at its offset from the handoff (+3 / +10 / +30 s) — a slow re-send never pushes the next one later
  const wait = Math.max(0, p.t0 + ML.CONFIRM_DELAYS[p.step] - _confirmTimers.now());
  p.timer = _confirmTimers.set(() => { p.timer = null; confirmOnce(p, true); }, wait);
}
async function confirmOnce(p, scheduled) {
  if (C.pend !== p || p.busy || !p.g.alive()) return;
  p.busy = true;
  if (!scheduled) { S.notice = ML.CONFIRMING_WORD; render(); }   // the button's one try: «Confirmando» while it is out
  // Codex #129 P1-1: the attempt's liveness rides into the API's post-token check (rawCall assertLive) — a re-send whose token refresh
  // outlived the page (left, another account, a new write) throws there and never reaches fetch
  const live = () => { if (C.pend !== p || !p.g.alive()) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); };
  let s;
  try { s = await p.retry.resend(live); } catch (_) { s = { outcome: 'unknown' }; }
  p.busy = false;
  if (C.pend !== p || !p.g.alive()) return;   // cancelled meanwhile: nothing of it is shown
  if (s.outcome === 'saved') {   // U2: landed — the dialog's own success toast (it words it: the builder / detail own their toasts)
    C.pend = null; S.notice = null;
    p.retry.onLanded(s);
    load();
    return;
  }
  if (s.outcome === 'refused') {   // U3 / U3b: not landed (judged under our op_id); a duplicate opens the existing offer, as the dialog does
    C.pend = null;
    if (s.code === 'duplicate' && p.retry.onDuplicate) { S.notice = null; p.retry.onDuplicate(s.offer_id); return; }
    S.notice = ML.notSavedWord(p.retry.op, p.retry.reason(s));
    load();
    return;
  }
  if (s.conflict) { C.pend = null; S.notice = ML.UNKNOWN_WORD; render(); return; }   // our bug: never re-sent
  if (scheduled) { p.step += 1; nextConfirm(p); return; }
  S.notice = ML.UNKNOWN_WORD; render();   // the button's try settled nothing: U4b again (the schedule never restarts)
}
function startBuilder(opts) { if (can('marketing.edit') && S.host && !builderOpen()) { S.notice = null; openBuilder(S.host, builderCtx(), opts); } }
function onRowAction(a, id) {
  const o = S.offers.find((x) => x.id === id);
  if (!o) return;
  if (a === 'continue') startBuilder({ offer: o });
  if (a === 'edit') editOffer(o);   // O2c: the running offer's dialog
  if (a === 'view') openDetail(id);
  if (a === 'repeat') repeatOffer(o);
  if ((a === 'pause' || a === 'resume' || a === 'end') && can('marketing.edit') && S.ohost) mountDetail(S.ohost, detailCtx(o), { act: a });
}
function editOffer(o) { if (can('marketing.edit') && S.host && !builderOpen()) openEditor(S.host, { ...builderCtx(), onDone: () => load() }, o); }
function repeatOffer(o) { if (can('marketing.edit') && S.host && !builderOpen()) openRepeater(S.host, { ...builderCtx(), onDone: () => load() }, o); }

// ── O3 · the offer detail (marketing-detail.js) ────────────────────────────────────────────────────────────────────────────────
function detailCtx(o) {
  const origin = { uid: S.uid, brandId: S.sel ? S.sel.brandId : null };
  return { offer: o, canEdit: can('marketing.edit'), token, rid: o.branches[0], branches: builderCtx().branches,
    toast, now: () => clock.now(), onBack: () => { closeDetail(); render(); }, onChanged: () => load(), onUnknown: (x) => afterUnknown(origin, x), onWrite: newWrite, onDuplicate: (id) => showExisting(id), onEdit: editOffer, onRepeat: repeatOffer, onClose: () => {} };
}
// 409 duplicate (3a e3c5f7366): an identical offer is already programmed — never an error: the list re-reads and THAT offer opens
async function showExisting(id) {
  S.tab = 'home';
  await load();
  if (S.offers.some((o) => o.id === id)) openDetail(id);
}
function openDetail(id) {
  const o = S.offers.find((x) => x.id === id);
  if (!o || !S.dhost) return;
  unmountDetail();
  S.detail = id; S.menu = null; S.notice = null;
  mountDetail(S.dhost, detailCtx(o));
  render();
  if (typeof window.scrollTo === 'function') try { window.scrollTo(0, 0); } catch (_) { /* jsdom */ }
}
function closeDetail() { if (S.detail || S.ohost) unmountDetail(); S.detail = null; }

document.addEventListener('click', (e) => {   // a click outside an open pill / Acciones menu (an offer's or the Anuncio's: Codex #844-5) closes it
  if ((!S.menu && !S.aopen) || !S.body || !S.body.isConnected) return;
  if (e.target && e.target.closest && e.target.closest('.mk5-kebab')) return;
  S.menu = null; S.aopen = null; render();
});

registerView({
  id: 'marketing',
  group: 'Negocio',
  label: 'Marketing',
  icon: MEGAPHONE,
  visible: (sel) => { S.navSel = sel; return !!sel && sel.caps.includes('marketing.read') && !!sel.uid && swGet(sel.uid, sel.brandId); },
  mount(host, sel) {
    dropConfirm();
    S.sel = sel;
    S.host = host;
    const wrap = el('div', 'mktv');
    S.body = el('div');
    S.dhost = el('div', 'mk5d'); S.ohost = el('div'); S.ahost = el('div');
    wrap.append(S.body);
    host.replaceChildren(wrap);
    S.status = 'idle'; S.reads = null; S.offers = []; S.tab = 'home'; S.menu = null; S.howOpen = false; S.filter = { rid: 'all', estado: 'all' }; S.detail = null; S.notice = null; S.adetail = null; S.aopen = null;
    render();
    load();
  },
  unmount() {
    S.gen += 1;
    dropConfirm();   // owner 11-17: leaving the page cancels the list's confirmations
    closeBuilder();
    closeAnuncio(); closeCancel();
    closeDetail();
    if (S.body) S.body.replaceChildren();
    S.host = null; S.body = null; S.dhost = null; S.ohost = null; S.ahost = null; S.reads = null; S.offers = []; S.menu = null; S.adetail = null; S.aopen = null;
  },
  canLeave: () => true,
});

export const _mktState = S;   // test-only view of the module state (never read by the page)
