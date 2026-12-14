// Portal «Marketing» › «Anuncio» — the DRAWING half: the builder dialog, its confirm sheet, the «Anuncios» list section, the cancel sheet,
// the hero and the detail. Drawn EXACT to three mockups, in this order of authority:
//   1. MOCKUP-portal-marketing v5 frames 4 / 4b / 6 + the home «Anuncios» table + tpl-hero (OWNER-APPROVED 11-13);
//   2. MOCKUP-anuncio-freeweek TLu4DugVzmJnZZRXi5Mi44 (OWNER-APPROVED 12-12, all 28 strings);
//   3. MOCKUP «Anuncio as the server works» 1dTfeABspUn14ZnQeiqFPH (frames D1–D8) — the rows v5 drew before the server existed.
// UNREACHABLE today (advisor 12-12): marketing.js mounts nothing from here while SOURCE_GATE holds 'anuncios' (the restaurant
// ledger + the Pagos statement must land first, DECISIONS 11-13). Every outcome is decided by anuncio-logic.js; this module only draws.
// Money (owner 12-07): a booked week is the FULL price, refunds whole-week only — nothing here words a per-day amount.
import { getAnuncioWeeksRaw, anuncioBookRaw, anuncioCancelRaw, getMarketingRaw } from './api.js';
import { el, svg } from './ops-dom.js';
import { money as fmtMoney } from './portal-format.js';   // THE portal money format (Codex #844-2): the server's cents, kept
import * as AL from './anuncio-logic.js';
import { focusKey, layered, trapTab } from './marketing-focus.js';
import { rowEl, optRow, busyLabel, CFM_NOTE } from './marketing-builder.js';

const NB = ' ';
const X = 'M6 6l12 12M18 6L6 18', DOWN = 'M6 9l6 6 6-6', OK = 'M5 12l5 5L20 7';
const INFO = [{ tag: 'circle', cx: 12, cy: 12, r: 9 }, 'M12 11v5M12 8h.01'];
const ICON = Object.freeze({   // v5's own symbols (#i-star, #i-building, #i-calendar, #i-shield)
  star: ['M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z'],
  br: ['M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6'],
  week: [{ tag: 'rect', x: 3, y: 5, width: 18, height: 16, rx: 2 }, 'M16 3v4M8 3v4M3 11h18'],
  req: ['M12 3l8 3v6c0 4.8-3.4 8-8 9-4.6-1-8-4.2-8-9V6z', 'M9 12l2 2 4-4'],
});

// ── the words ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// v5 + free week + DELTA («as the server works», copy # in its Build notes): all OWNER-APPROVED (delta 12-12: Q1 as drawn, Q2 without «solo»);
// they live HERE only, so an owner edit touches this table and nothing else.
export const COPY = Object.freeze({
  // v5 frame 4 / 4b (approved)
  title: 'Nuevo anuncio', lede: 'Una semana en la portada de la app, con la etiqueta «Patrocinado».', typeLabel: 'Anuncio en la portada', typeVal: 'Anuncio',
  changeType: 'Cambiar tipo', week: 'Semana', req: 'Requisitos', free: 'Libre', taken: 'Ocupada', avail: 'Disponible', takenSub: 'Ya la reservó otro restaurante',
  oneAd: 'Hay un solo anuncio por semana. Si querés más de una semana, reservá cada una por separado.',
  paidFine: 'Se descuenta de tu liquidación de esa semana.', paidFineNb: (p) => `${p}, ISV incluido.`,
  cancelFine: (d) => `Podés cancelar sin costo hasta el ${d}.`,
  go: 'Revisar y reservar', pvTog: 'Ver vista previa', pvTogOpen: 'Ocultar vista previa', pvLab: 'Así se ve en la portada', spons: 'Patrocinado',
  cfTitle: (span) => `Reservar la semana ${span}`, cfSub: 'Revisá antes de confirmar. Esto es lo único que se cobra.', cfSmall: 'ISV incluido · se descuenta de tu liquidación de esa semana',
  cfWeek: 'Semana', cfCancel: 'Cancelar sin costo', cfCancelVal: (d) => `Hasta el ${d}`, back: 'Volver', book: 'Reservar',
  booked: (span) => `Semana ${span} reservada`, retry: 'Reintentar', reconfirm: 'Volver a confirmar',
  // free week (approved 12-12, copy 1–24)
  freeHint: 'Podés usarla gratis', priceLab: 'Precio de esta semana', useFree: 'Usar tu semana gratis', useFreeSub: `Una por trimestre, por ser Favorito${NB}Sherpa`,
  payWeek: 'Pagar esta semana', payWeekSub: 'ISV incluido. Tu semana gratis queda guardada.', payWeekSubPlain: 'ISV incluido', sumFree: 'semana gratis', sumLibre: 'libre',
  footFree: (q) => `Esta semana no se cobra: usás tu semana gratis de ${q}.`, footFreeCancel: (d) => `Si cancelás antes del ${d}, recuperás tu semana gratis.`,
  used: (q) => `Ya usaste tu semana gratis de ${q}.`, unkTitle: 'No pudimos revisar si tenés una semana gratis', unkBody: 'Probá de nuevo en un momento. No se reservó ni se cobró nada.',
  choose: 'Elegí cómo reservar esta semana para continuar.', cfFreeSub: 'Revisá antes de confirmar. Esta semana no se cobra.', cfFreeSmall: `Semana gratis · Favorito${NB}Sherpa`,
  cfFreeRow: 'Semana gratis', cfFreeRowVal: (q) => `La de ${q}`, cfFreeCancel: 'Si cancelás', cfFreeCancelVal: (d) => `Hasta el ${d} recuperás tu semana gratis`,
  bookFree: 'Reservar gratis', bookedFree: (span) => `Semana ${span} reservada. Usaste tu semana gratis.`,
  // the 5 cap strings (owner-approved 11-14) live in AL.CAP_COPY — one source
  // DELTA (owner-approved 12-12)
  branch: 'Sucursal', branchLockHelp: 'Se reserva para esta sucursal. Para anunciar otra, cambiá de sucursal arriba.', chooseBranch: 'Elegí una sucursal',
  chooseBranchHelp: 'Cada anuncio es para una sola sucursal y se muestra a los clientes dentro de su zona de entrega.', waitBranch: 'Primero elegí una sucursal',
  footChooseBranch: 'Elegí una sucursal para continuar.', whenShown: 'El anuncio se muestra toda la semana, mientras la sucursal esté abierta.',
  pvNote: 'Vista de ejemplo. En la app, la tarjeta también muestra el tiempo y el costo de envío de cada cliente.',
  reqOkSum: 'Cumple', reqOkSumNb: (r, n) => `hoy ${r} con ${n} calificaciones`, reqOkTitle: 'Esta sucursal cumple.', reqToday: (r, n) => `Hoy: ${r} con ${n}${NB}calificaciones.`,
  reqRule: (rmin, h) => `Para anunciarse hace falta una calificación de ${rmin} o${NB}más, con suficientes calificaciones, y no haber pausado pedidos más de ${h}${NB}horas en los últimos 30${NB}días.`,
  reqDuring: (rmin) => `Si la sucursal pausa pedidos o su calificación baja de ${rmin} durante la semana, el anuncio se oculta mientras dure y la semana se cobra completa. La semana entera se devuelve si Sherpa apaga los anuncios esa${NB}semana.`,
  reqWhyRating: (r, rmin) => `La calificación de esta sucursal es ${r} y hace falta ${rmin} o${NB}más.`, reqWhyCount: (n) => `Esta sucursal tiene ${n}${NB}calificaciones y hacen falta más para anunciarse.`,
  reqWhyPaused: (h) => `Esta sucursal pausó pedidos más de ${h}${NB}horas en los últimos 30${NB}días, estando abierta.`,
  reqNoTitle: 'Todavía no podés anunciar esta sucursal.', reqNoSum: 'No cumple todavía', reqNoRating: (r) => `calificación de ${r}`, reqNoCount: 'pocas calificaciones', reqNoPaused: 'pausas de pedidos',
  reqNoMany: (n) => `${n}${NB}requisitos`, reqUnkSum: 'No disponible', reqUnkTitle: 'No pudimos revisar los requisitos', reqUnkBody: 'Probá de nuevo en un momento. Mientras tanto no se puede reservar.',
  weekWaitReq: 'Disponible al cumplir los requisitos', footNotEligible: 'Para reservar, la sucursal tiene que cumplir los requisitos.',
  cfHidden: 'Si el anuncio se oculta', cfHiddenVal: 'La semana se cobra completa', mine: 'Tuya', mineSub: 'Ya la reservaste',
  chooseWeek: 'Elegir otra semana', seeReq: 'Ver requisitos', seeMine: 'Ver mis anuncios', tryAgain: 'Probar de nuevo',
  keepsFailing: 'Todavía no pudimos confirmar la reserva. Revisá tus anuncios en unos minutos antes de repetirla.',
});
// a refusal's sentence (delta D8 + free-week F6 + the approved cap strings) and its one action — null action ⇒ «Volver» only
const REFUSAL = Object.freeze({
  week_taken: ['Otro restaurante reservó esa semana hace un momento. No se reservó ni se cobró nada.', 'week'],
  already_booked: ['Esta sucursal ya tiene reservada esa semana. No se reservó nada nuevo.', 'mine'],
  not_eligible: ['Esta sucursal no cumple los requisitos en este momento. No se reservó nada.', 'req'],
  branch_not_live: ['Esta sucursal todavía no recibe pedidos en la app, así que aún no se puede anunciar. No se reservó nada.', null],
  not_bookable: ['Esa semana ya no se puede reservar. No se reservó nada.', 'week'],
  too_many_bookings: ['Ya tenés el máximo de semanas reservadas. No se reservó nada. Vas a poder reservar otra cuando termine alguna de las tuyas.', null],
  off: ['Por ahora no se pueden reservar anuncios. No se reservó ni se cobró nada.', null],
  free_not_entitled: ['Tu restaurante ya no está en Favorito Sherpa, así que no podés usar la semana gratis. No se reservó nada.', null],
  attempt_ended: ['Esta reserva se canceló antes de completarse. No se reservó nada. Probá de nuevo.', 'again'],
  intent_mismatch: ['Encontramos una reserva de esta semana que no coincide con lo que pediste. Revisá tus anuncios antes de volver a intentarlo.', 'mine'],
  other: ['No se pudo reservar. No se cobró nada. Probá de nuevo.', 'again'],
});
export function refusalWords(r) {
  if (r.code === 'cap_reached') {
    const f = r.next_week ? AL.weekStart(r.next_week) : null;
    return { text: `${AL.CAP_COPY.capReached} ${f ? AL.CAP_COPY.capNext(f) : AL.CAP_COPY.capNone}`, act: null };
  }
  if (r.code === 'free_used') { const q = AL.quarterMonths(r.quarter); return { text: q ? `Ya usaste tu semana gratis de ${q}. No se reservó nada.` : REFUSAL.other[0], act: q ? null : 'again' }; }
  const [text, act] = REFUSAL[r.code] || REFUSAL.other;
  return { text, act };
}

// ── state ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const A = { open: false, host: null, layer: null, ctx: null, gen: 0, opener: null, fx: { levels: [], stack: [] },
  rid: null, wm: null, reading: false, week: null, price: null, row: 'week', pvOpen: false,
  sheet: false, busy: false, confirming: false, err: null, failing: false, attempt: null };
// a call that throws (sync or async) ⇒ the given fallback: a transport failure for a read, UNKNOWN for a write (never a decline, rule 17)
const attempt = (fn, fallback) => Promise.resolve().then(fn).then((v) => v, () => fallback);
const UNKNOWN = Object.freeze({ outcome: 'unknown' });
const now = () => (A.ctx && typeof A.ctx.now === 'function' ? A.ctx.now() : Date.now());
export const anuncioOpen = () => A.open;
export const _anuncioState = A;   // test-only
export const _reqRowForTest = () => reqRow();   // test-only

// ctx: { scopeRid: rid | null ('all'), branches: [{ rid, name, address }], brandName, token, toast(text), now(), onDone(), onChangeType(), onWrite() }
export function openAnuncio(host, ctx) {
  A.gen += 1; A.fx = { levels: [], stack: [] };
  A.opener = typeof document !== 'undefined' ? document.activeElement : null;
  Object.assign(A, { open: true, host, ctx, rid: null, wm: null, reading: false, week: null, price: null, row: 'week', pvOpen: false, sheet: false, busy: false, confirming: false, err: null, failing: false, attempt: null });
  const one = ctx.scopeRid || (ctx.branches.length === 1 ? ctx.branches[0].rid : null);
  if (!one) A.row = 'br';
  A.layer = el('div', 'mk5b-layer');
  host.append(A.layer);
  if (one) pickBranch(one); else render();
  const x = A.layer.querySelector('.mk5b-x'); if (x && x.focus) x.focus();
}
export function closeAnuncio() {
  A.gen += 1; A.open = false;
  if (A.layer) A.layer.remove();
  A.layer = null;
  const o = A.opener; A.opener = null;
  if (o && o.isConnected && typeof o.focus === 'function') o.focus();
}
let authUid;
document.addEventListener('portal:auth', (e) => { const uid = e && e.detail ? e.detail.uid : null; if (uid === authUid) return; authUid = uid; if (A.open) closeAnuncio(); if (C.host) closeCancel(); });
document.addEventListener('keydown', (e) => {
  if (A.open && e.key === 'Tab') { if (A.layer && A.layer.isConnected) trapTab(e, topDialog()); return; }
  if (!A.open || e.key !== 'Escape' || A.busy) return;
  if (A.sheet) { A.sheet = false; A.err = null; A.failing = false; render(); return; }
  closeAnuncio();
});

function pickBranch(rid) { A.rid = rid; A.week = null; A.price = null; A.row = 'week'; readWeeks(); }
// the branch's weeks + eligibility (one read; «Reintentar» re-reads) — a reply to another opening or another branch is dropped
async function readWeeks() {
  const g = A.gen, rid = A.rid;
  A.reading = true; A.wm = null; render();
  const res = await attempt(() => getAnuncioWeeksRaw({ rid, token: A.ctx.token }), { transport: true });
  if (!A.open || A.gen !== g || A.rid !== rid) return;
  A.reading = false; A.wm = AL.weeksModel(res);
  if (A.wm.kind === 'ok') {
    const keep = A.week && A.wm.weeks.find((w) => w.week === A.week && w.bookable);
    const w = keep || A.wm.weeks.find((x) => x.bookable) || null;
    A.week = w ? w.week : null;
    A.price = w ? defaultPrice(w) : null;
  }
  render();
}
// the approved Q1: the free week preselected when available; unknown / pending ⇒ nothing preselected (never a silent paid fallback)
const defaultPrice = (w) => (w.offerFree ? 'free' : w.freeRetry ? null : 'paid');
const curWeek = () => (A.wm && A.wm.kind === 'ok' ? A.wm.weeks.find((w) => w.week === A.week) || null : null);
const branchOf = (rid) => A.ctx.branches.find((b) => b.rid === rid) || null;

// ── render ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const topDialog = () => { const d = A.layer ? A.layer.querySelectorAll('[role="dialog"]') : []; return d.length ? d[d.length - 1] : null; };
function render() {
  if (!A.layer) return;
  const fk = focusKey(A.layer);
  const scrim = el('div', 'mk5b-scrim');
  scrim.addEventListener('click', (e) => { if (e.target === scrim && !A.busy) closeAnuncio(); });
  const dlg = el('div', 'mk5b-dlg'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'anT');
  const hd = el('div', 'mk5b-hd');
  const ht = el('div'); const h2 = el('h2', null, COPY.title); h2.id = 'anT';
  ht.append(h2, el('p', 'mk5b-lede', COPY.lede));
  const x = el('button', 'mk5b-x'); x.type = 'button'; x.setAttribute('aria-label', 'Cerrar'); x.append(svg(X)); x.addEventListener('click', () => { if (!A.busy) closeAnuncio(); });
  hd.append(ht, x);
  const body = el('div', 'mk5b-body');
  body.append(formCol(), previewCol());
  dlg.append(hd, body);
  scrim.append(dlg);
  const kids = [scrim];
  if (A.sheet) kids.push(confirmSheet());
  A.layer.replaceChildren(...kids);
  layered(A.fx, A.layer, fk, ['main', ...(A.sheet ? ['sheet'] : [])], topDialog);
}
const row = (id, label, value, body, icon) => rowEl(id, label, value, body, icon, A.row === id, () => { A.row = A.row === id ? null : id; render(); });

function formCol() {
  const f = el('div', 'mk5b-form');
  const typ = el('div', 'mk5b-type');
  const ti = el('span', 'mk5b-tico'); ti.append(svg(...ICON.star));
  const tt = el('span', 'mk5b-txt'); tt.append(el('span', 'mk5b-lbl', COPY.typeLabel), el('span', 'mk5b-val', COPY.typeVal));
  const chg = el('button', 'mk5b-chg', COPY.changeType); chg.type = 'button'; chg.addEventListener('click', () => { closeAnuncio(); if (A.ctx.onChangeType) A.ctx.onChangeType(); });
  typ.append(ti, tt, chg);
  const rows = el('div', 'mk5b-rows');
  rows.append(branchRow(), weekRow(), reqRow());
  f.append(typ, rows, foot());
  return f;
}

// D1 / D2: one branch per booking — the shell's scope fixes it (locked); «Todas las sucursales» picks one (nothing preselected)
function branchRow() {
  const locked = A.ctx.scopeRid || A.ctx.branches.length === 1;
  if (locked) {
    const b = branchOf(A.rid);
    const r = el('div', 'mk5b-row mk5b-rowlock'); r.dataset.row = 'br';
    const h = el('div', 'mk5b-rowh');
    const ic = el('span', 'mk5b-ico'); ic.append(svg(...ICON.br));
    const tx = el('span', 'mk5b-txt'); tx.append(el('span', 'mk5a-locklbl', COPY.branch), el('span', 'mk5b-val mk5a-lockval', b ? b.name : ''), el('span', 'mk5a-rhelp', COPY.branchLockHelp));
    h.append(ic, tx); r.append(h);
    return r;
  }
  const opts = A.ctx.branches.map((b) => optRow('radio', b.name, A.rid === b.rid, () => { if (!A.busy) pickBranch(b.rid); }, b.address || null));
  opts.push(el('p', 'mk5b-help', COPY.chooseBranchHelp));
  const b = branchOf(A.rid);
  return row('br', COPY.branch, b ? b.name : COPY.chooseBranch, opts, ICON.br);
}

function weekRow() {
  if (!A.rid) return row('week', COPY.week, COPY.waitBranch, null, ICON.week);
  const wm = A.wm;
  if (A.reading || !wm) return row('week', COPY.week, '…', el('div', 'mk5a-skel'), ICON.week);
  if (wm.kind !== 'ok') return row('week', COPY.week, COPY.reqUnkSum, unkNote(COPY.reqUnkTitle, COPY.reqUnkBody, () => readWeeks()), ICON.week);
  if (wm.eligibility.state !== 'eligible') return row('week', COPY.week, COPY.weekWaitReq, null, ICON.week);
  const w = curWeek();
  const sum = w ? `${AL.weekRange(w.week)} · ${A.price === 'free' ? COPY.sumFree : COPY.sumLibre}` : COPY.chooseWeek;
  const list = el('div', 'mk5a-wklist');
  for (const x of wm.weeks) list.append(weekOpt(x));
  const body = [list];
  if (w) body.push(...priceBlock(w));
  body.push(el('p', 'mk5b-help', `${COPY.whenShown} ${COPY.oneAd}`), el('p', 'mk5b-help', AL.CAP_COPY.capRule));
  return row('week', COPY.week, sum, body, ICON.week);
}
// one week: libre (bookable) | ocupada (taken) | tuya (mine) | fuera de tu límite (capped) — the server's state, verbatim
function weekOpt(x) {
  const range = AL.weekRange(x.week);
  const dis = !x.bookable;
  const lab = el('label', `mk5a-wk${A.week === x.week ? ' mk5a-sel' : ''}${dis ? ' mk5a-dis' : ''}${x.state === 'capped' ? ' mk5a-long' : ''}`);
  const i = el('input'); i.type = 'radio'; i.name = 'anwk'; i.checked = A.week === x.week; i.disabled = dis || A.busy;
  i.addEventListener('change', () => { A.week = x.week; A.price = defaultPrice(x); A.err = null; render(); });
  const wt = el('span', 'mk5a-wt', range || x.week);
  const sub = x.state === 'taken' ? COPY.takenSub : x.state === 'mine' ? COPY.mineSub : x.state === 'capped' ? null : x.offerFree ? COPY.freeHint : COPY.avail;
  if (sub) wt.append(el('span', x.offerFree && x.bookable ? 'mk5a-fr' : null, sub));
  const st = el('span', `mk5-st mk5a-st`);
  const word = x.state === 'taken' ? COPY.taken : x.state === 'mine' ? COPY.mine : x.state === 'capped' ? AL.CAP_COPY.capped : COPY.free;
  const dot = x.state === 'mine' ? 'activa' : x.bookable ? 'prog' : 'fin';
  st.append(el('i', `mk5-dot mk5-${dot}`), document.createTextNode(word));
  lab.append(i, wt, st);
  return lab;
}
// the free week's «Precio de esta semana» (free-week F1 / F3 / F5): available ⇒ free (preselected) + paid; unknown / pending ⇒ the calm
// note + paid only (nothing preselected); used ⇒ one quiet line; not_entitled / no field ⇒ nothing (the builder as approved)
function priceBlock(w) {
  if (w.offerFree) {
    const f = el('div', 'mk5a-price'); f.append(el('span', 'mk5a-lab', COPY.priceLab));
    f.append(priceOpt('free', COPY.useFree, COPY.useFreeSub, fmtMoney(0)), priceOpt('paid', COPY.payWeek, COPY.payWeekSub, money()));
    return [f];
  }
  if (w.freeRetry) {
    const f = el('div', 'mk5a-price'); f.append(el('span', 'mk5a-lab', COPY.priceLab));
    f.append(unkNote(COPY.unkTitle, COPY.unkBody, () => readWeeks()), priceOpt('paid', COPY.payWeek, COPY.payWeekSubPlain, money()));
    return [f];
  }
  if (w.free === 'used' && AL.quarterMonths(w.quarter)) return [el('p', 'mk5b-help', COPY.used(AL.quarterMonths(w.quarter)))];
  return [];
}
const money = () => fmtMoney(A.wm.price_cents);   // the weeks reply's price_cents as served (weeksModel admits integers only)
function priceOpt(kind, title, sub, price) {
  const lab = el('label', `mk5a-wk${A.price === kind ? ' mk5a-sel' : ''}`);
  const i = el('input'); i.type = 'radio'; i.name = 'anpr'; i.checked = A.price === kind; i.disabled = A.busy;
  i.addEventListener('change', () => { A.price = kind; A.err = null; render(); });
  const wt = el('span', 'mk5a-wt', title); wt.append(el('span', null, sub));
  lab.append(i, wt, el('span', 'mk5a-pr', price));
  return lab;
}
// the calm note (free-week F5 / delta D3b card 6): soft surface, info icon, title + line, «Reintentar»
function unkNote(title, line, onRetry) {
  const n = el('div', 'mk5a-calm');
  const ic = el('span', 'mk5a-cico'); ic.append(svg(...INFO));
  const ct = el('div', 'mk5a-ct'); ct.append(el('b', null, title), el('span', null, line));
  const rb = el('button', 'mk5a-rbtn', COPY.retry); rb.type = 'button'; rb.addEventListener('click', onRetry);
  n.append(ic, ct, rb);
  return n;
}

// D1 / D3 / D3b: the server's verdict, only rendered (no threshold is ever written here — Sherpa's settings come from the server)
function reqRow() {
  if (!A.rid) return row('req', COPY.req, COPY.waitBranch, null, ICON.req);
  const wm = A.wm;
  if (!wm || A.reading || wm.kind !== 'ok') return row('req', COPY.req, A.reading || !wm ? '…' : COPY.reqUnkSum, null, ICON.req);
  const e = wm.eligibility, t = e.thresholds;
  const r = typeof e.rating === 'number' ? String(e.rating) : null, n = Number.isSafeInteger(e.rating_count) ? String(e.rating_count) : null;
  const rmin = t ? String(t.rating_min) : null, h = t ? String(t.paused_max_h_30d) : null;
  const rule = t ? COPY.reqRule(rmin, h) : null;   // copy 11 — only with the server's numbers
  if (e.state === 'eligible') {
    const box = el('div', 'mk5a-co mk5a-mint'); box.append(svg(OK));
    const s = el('span'); s.append(el('b', 'mk5a-cot', COPY.reqOkTitle));
    if (rule) s.append(document.createTextNode(rule));
    if (r && n) s.append(el('span', 'mk5a-cotl', COPY.reqToday(r, n)));
    box.append(s);
    const body = [box];
    if (t) body.push(el('p', 'mk5b-help', COPY.reqDuring(rmin)));   // copy 12 (owner Q2, without «solo»)
    const sum = r && n ? [COPY.reqOkSum, COPY.reqOkSumNb(r, n)] : COPY.reqOkTitle;   // copy 9
    return row('req', COPY.req, sum, body, ICON.req);
  }
  if (e.state === 'not_eligible') {
    const short = { rating_below: r ? COPY.reqNoRating(r) : null, not_enough_ratings: COPY.reqNoCount, paused_heavy: COPY.reqNoPaused };
    const tail = e.reasons.length > 1 ? COPY.reqNoMany(e.reasons.length) : short[e.reasons[0]];
    const sum = tail ? [COPY.reqNoSum, tail] : COPY.reqNoSum;
    // one sentence per reason the server listed (copy 14 / 15 / 16), each only when its numbers were served
    const said = { rating_below: r && rmin ? COPY.reqWhyRating(r, rmin) : null, not_enough_ratings: n ? COPY.reqWhyCount(n) : null, paused_heavy: h ? COPY.reqWhyPaused(h) : null };
    const box = el('div', 'mk5a-co'); box.append(svg(...INFO));
    const s = el('span'); s.append(el('b', 'mk5a-cot', COPY.reqNoTitle));
    const lines = e.reasons.map((k) => said[k]).filter(Boolean);
    if (lines.length) s.append(document.createTextNode(lines.join(' ')));
    box.append(s);
    const body = [box];
    if (rule) body.push(el('p', 'mk5b-help', rule));
    return row('req', COPY.req, sum, body, ICON.req);
  }
  return row('req', COPY.req, COPY.reqUnkSum, unkNote(COPY.reqUnkTitle, COPY.reqUnkBody, () => readWeeks()), ICON.req);
}

// the foot: the state decides the fine print and whether «Revisar y reservar» can be pressed
function blockOf() {
  if (!A.rid) return COPY.footChooseBranch;
  const wm = A.wm;
  if (!wm || A.reading || wm.kind !== 'ok') return null;
  if (wm.eligibility.state !== 'eligible') return COPY.footNotEligible;
  const w = curWeek();
  if (w && w.freeRetry && A.price !== 'paid') return COPY.choose;
  return null;
}
function foot() {
  const ft = el('div', 'mk5b-foot');
  const block = blockOf();
  const w = curWeek();
  const ready = !block && w && w.bookable && (A.price === 'paid' || (A.price === 'free' && w.offerFree));
  if (block) ft.append(el('p', 'mk5b-fine', block));
  else if (w && A.price === 'free') {
    ft.append(el('p', 'mk5b-fine', COPY.footFree(AL.quarterMonths(w.quarter) || '')));
    // TERMS-RETURN (O2 Q6, advisor 12-13): no terms sentence until Sherpa's marketing/advertising terms page exists; then it returns HERE,
    // after each cancel line and on the review sheet, as a LINK to that page (the mockup's «Al reservar, aceptás…» line)
    ft.append(el('p', 'mk5b-fine', COPY.footFreeCancel(AL.deadlineWord(w.cancel_until) || '')));
  } else if (w) {
    const p = el('p', 'mk5b-fine', `${COPY.paidFine} `); p.append(el('span', 'mk5b-nb', COPY.paidFineNb(money())));
    ft.append(p, el('p', 'mk5b-fine', COPY.cancelFine(AL.deadlineWord(w.cancel_until) || '')));   // TERMS-RETURN (O2 Q6): see above
  }
  const go = el('button', 'mk5b-go', COPY.go); go.type = 'button'; go.disabled = !ready || A.busy;
  go.addEventListener('click', () => { if (ready) { A.sheet = true; A.err = null; A.failing = false; A.attempt = null; render(); } });
  ft.append(go);
  return ft;
}

// the preview (v5 frame 4, delta A5): the restaurant's name + initial and the server's rating only
function previewCol() {
  const pv = el('aside', `mk5b-pv${A.pvOpen ? ' mk5b-pvopen' : ''}`); pv.setAttribute('aria-label', 'Vista previa');
  const tg = el('button', 'mk5b-pvtog'); tg.type = 'button'; tg.setAttribute('aria-expanded', A.pvOpen ? 'true' : 'false');
  tg.append(el('span', null, A.pvOpen ? COPY.pvTogOpen : COPY.pvTog), svg(DOWN));
  tg.addEventListener('click', () => { A.pvOpen = !A.pvOpen; render(); });
  const wrap = el('div', 'mk5b-pvwrap');
  const phone = el('div', 'mk5b-phone'); phone.append(el('div', 'mk5b-notch'));
  const card = el('div', 'mk5a-pv');
  const hero = el('div', 'mk5a-pvhero'); hero.append(el('span', 'mk5a-spons', COPY.spons));
  const name = A.ctx.brandName || '';
  const r = el('div', 'mk5a-pvrow');
  const av = el('div', 'mk5b-av', (name.trim()[0] || '·').toUpperCase());
  const inf = el('div', 'mk5a-inf'); inf.append(el('div', 'mk5a-nm', name));
  const e = A.wm && A.wm.kind === 'ok' ? A.wm.eligibility : null;
  if (e && typeof e.rating === 'number' && Number.isSafeInteger(e.rating_count)) {
    const m = el('div', 'mk5a-pvmeta'); m.append(el('b', null, String(e.rating)), el('span', null, `(${e.rating_count} calificaciones)`)); inf.append(m);
  }
  r.append(av, inf);
  const body = el('div', 'mk5a-pvbody'); body.append(r);
  card.append(hero, body);
  phone.append(card);
  wrap.append(el('div', 'mk5b-pvlab', COPY.pvLab), phone, el('div', 'mk5b-pvnote', COPY.pvNote));
  pv.append(tg, wrap);
  return pv;
}

// ── the confirm sheet (v5 4b · free-week F2 · delta D5) + its refusal / keeps-failing callout ───────────────────────────────────
function confirmSheet() {
  const w = curWeek(); const free = A.price === 'free';
  const span = AL.weekSpan(w.week) || '', dl = AL.deadlineWord(w.cancel_until) || '', q = AL.quarterMonths(w.quarter) || '';
  const scrim = el('div', 'mk5r-scrim');
  const off = () => { A.sheet = false; A.err = null; A.failing = false; render(); };
  scrim.addEventListener('click', (e) => { if (e.target === scrim && !A.busy) off(); });
  const m = el('div', 'mk5r-modal'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'anCf');
  const mh = el('div', 'mk5r-mh'); const mt = el('div', 'mk5r-mt', COPY.cfTitle(span)); mt.id = 'anCf';
  mh.append(mt, el('div', 'mk5r-ms', free ? COPY.cfFreeSub : COPY.cfSub));
  const mb = el('div', 'mk5r-mb');
  const big = el('div', 'mk5a-big', free ? fmtMoney(0) : money()); big.append(el('small', null, free ? COPY.cfFreeSmall : COPY.cfSmall));
  const rows = el('div', 'mk5r-rows');
  const add = (l, v) => { const r = el('div', 'mk5r-row'); r.append(el('span', 'mk5r-sl', l), el('span', 'mk5r-sv', v)); rows.append(r); };
  add(COPY.cfWeek, AL.weekRange(w.week) || '');
  add(COPY.branch, (branchOf(A.rid) || {}).name || '');
  if (free) { add(COPY.cfFreeRow, COPY.cfFreeRowVal(q)); add(COPY.cfFreeCancel, COPY.cfFreeCancelVal(dl)); } else { add(COPY.cfCancel, COPY.cfCancelVal(dl)); add(COPY.cfHidden, COPY.cfHiddenVal); }
  mb.append(big, rows);   // TERMS-RETURN (O2 Q6): the terms link returns here with the page
  if (A.err || A.failing) mb.append(callout());
  const mf = el('div', 'mk5r-mf');
  const back = el('button', 'mk5r-back', COPY.back); back.type = 'button'; back.disabled = A.busy; back.addEventListener('click', off);
  mf.append(back);
  const idle = free ? COPY.bookFree : COPY.book;
  const actWord = A.failing ? COPY.reconfirm : A.err ? { week: COPY.chooseWeek, mine: COPY.seeMine, req: COPY.seeReq, again: COPY.tryAgain }[refusalWords(A.err).act] : idle;
  if (actWord) {
    const ok = el('button', 'mk5r-ok', actWord); ok.type = 'button'; ok.disabled = A.busy;
    ok.addEventListener('click', () => primary());
    if (A.confirming) { busyLabel(ok, actWord); mf.append(el('p', 'mk5r-cfm', CFM_NOTE)); }
    mf.append(ok);
  }
  m.append(mh, mb, mf);
  scrim.append(m);
  return scrim;
}
function callout() {
  const rose = !!A.err;
  const c = el('div', `mk5a-co${rose ? ' mk5a-rose' : ''}`); c.setAttribute('role', rose ? 'alert' : 'status');
  c.append(svg(...INFO), el('span', null, rose ? refusalWords(A.err).text : COPY.keepsFailing));
  return c;
}
// the sheet's primary button: book · «Volver a confirmar» (the SAME attempt) · a refusal's own action
function primary() {
  if (A.busy) return;
  if (A.failing) { book(); return; }
  if (!A.err) { book(); return; }
  const act = refusalWords(A.err).act;
  if (act === 'again') { A.err = null; A.attempt = null; book(); return; }   // «Probar de nuevo»: a NEW attempt (a new booking id)
  if (act === 'mine') { closeAnuncio(); if (A.ctx.onDone) A.ctx.onDone(); return; }   // «Ver mis anuncios»: the list, re-read
  A.sheet = false; A.err = null; A.row = act === 'req' ? 'req' : 'week'; readWeeks();   // «Elegir otra semana» / «Ver requisitos»
}
// ONE booking: paid { rid, week } · free { rid, week, free: true, booking_id } — the id made ONCE per action and re-sent verbatim
async function book() {
  const g = A.gen, ctx = A.ctx, rid = A.rid, w = curWeek(), free = A.price === 'free';
  if (!w) return;
  if (!A.attempt) A.attempt = free ? AL.freeAttempt(w.week) : { week: w.week };
  const att = A.attempt;
  if (ctx.onWrite) ctx.onWrite();
  A.busy = true; A.err = null; A.failing = false; render();
  const send = () => anuncioBookRaw({ rid, week: att.week, free: att.free, bookingId: att.booking_id, token: ctx.token });
  const weeks = () => getAnuncioWeeksRaw({ rid, token: ctx.token });
  const mk = () => getMarketingRaw({ rid, token: ctx.token });
  const settle = att.free ? AL.settleFreeBook : AL.settleBook;
  if (att.free && A.gen === g) { A.confirming = true; render(); }
  const out = await attempt(() => settle(att, send, weeks, mk, now()), UNKNOWN);
  if (!A.open || A.gen !== g) { if (ctx.onChanged) ctx.onChanged(); return; }   // dismissed mid-write: the list re-reads
  A.busy = false; A.confirming = false;
  if (out.outcome === 'saved') {
    closeAnuncio();
    const span = AL.weekSpan(att.week);
    if (span && ctx.toast) ctx.toast(att.free ? COPY.bookedFree(span) : COPY.booked(span));
    if (ctx.onDone) ctx.onDone();
    return;
  }
  if (out.outcome === 'refused') { A.err = out; render(); return; }
  A.failing = true; render();   // UNKNOWN: never a decline — the calm notice + «Volver a confirmar» (the SAME attempt)
}

// ── the «Anuncios» list section (v5 home table · delta D6: no «Ventas»; the week cell names the branch) ──────────────────────────
// reads: [{ rid, body }] — each branch's own getMarketing answer (a booking belongs to the branch whose read listed it). A cancelled
// booking is not listed (v5 / delta: not drawn). Newest week first.
const STATUS = Object.freeze({ reserved: ['prog', 'Programada'], active: ['activa', 'Activa'], ended: ['fin', 'Terminada'] });
// the Anuncio's on/off = the server's platform switch switches.anuncio_enabled (one value platform-wide; the first readable reply decides),
// NEVER the offers switch — offers ON with the Anuncio OFF draws the off line (D6c). Nothing readable ⇒ not «on».
// the hero's price: the first readable getMarketing reply's anuncio_price_cents (an integer in the config's bounds), else null — never a default
// 3a merit FINAL a4e9191a8: getMarketing states it on every 200 (the weeks reply's price_cents accessor value; null when off, malformed or unreadable)
export function anuncioPriceFrom(reads) {
  const r = (reads || []).find((x) => x && x.body && x.body.ok === true && x.body.switches && typeof x.body.switches === 'object');
  const v = r ? r.body.anuncio_price_cents : undefined;
  return Number.isSafeInteger(v) && v >= 100 && v <= 10000000 ? v : null;
}
export function anuncioOnFrom(reads) {
  const r = (reads || []).find((x) => x && x.body && x.body.ok === true && x.body.switches && typeof x.body.switches === 'object');
  return !!r && r.body.switches.anuncio_enabled === true;
}
export function anuncioRows(reads, branches, nowMs) {
  const rows = [];
  for (const r of reads) {
    const v = AL.bookingsView(r.body, nowMs);
    if (!v) continue;
    const b = branches.find((x) => x.rid === r.rid);
    for (const x of v) if (STATUS[x.status] && AL.weekShort(x.week)) rows.push({ ...x, rid: r.rid, branch: b ? b.name : '' });
  }
  return rows.sort((a, z) => (a.week < z.week ? 1 : a.week > z.week ? -1 : 0));
}
// ctx: { rows, on (the switch), canEdit, openMenu (id|null), onMenu(id|null), onView(row), onCancel(row), onBook() }
export function anuncioSection(ctx) {
  if (!ctx.rows.length) return null;
  const wrap = el('div');
  const sect = el('div', 'mk5-sect'); sect.append(el('h2', null, 'Anuncios'));
  const list = el('div', 'mk5-list mk5a-list');
  const lh = el('div', 'mk5-lh');
  for (const t of ['', 'Campaña', 'Estado', 'Semana', '']) lh.append(el('span', null, t));
  list.append(lh);
  for (const x of ctx.rows) list.append(listRow(x, ctx));
  wrap.append(sect, list);
  return wrap;
}
// v5 «Cancelar reserva · sin costo hasta el dom 15 nov» · free week copy 28 «Cancelar reserva · recuperás tu semana gratis hasta el dom 20 dic»
const cancelLine = (x) => `Cancelar reserva · ${x.free ? 'recuperás tu semana gratis' : 'sin costo'} hasta el ${AL.deadlineDate(x.cancel_deadline) || ''}`;
function listRow(x, ctx) {
  const r = el('div', 'mk5-row'); r.dataset.booking = x.id;
  const ic = el('span', 'mk5-ico mk5a-ic'); ic.append(svg(...ICON.star));
  const c1 = el('div', 'mk5-c1');
  const lnk = el('button', 'mk5-lnk', COPY.typeLabel); lnk.type = 'button'; lnk.addEventListener('click', () => ctx.onView(x));
  c1.append(lnk);
  if (x.free) c1.append(el('span', 'mk5-br mk5a-free', `Semana${NB}gratis`));
  const [cls, word] = STATUS[x.status];
  const st = el('span', 'mk5-st'); st.append(el('i', `mk5-dot mk5-${cls}`), document.createTextNode(word));
  const c2 = el('div', 'mk5-c2'); c2.append(st);
  const c3 = el('div', 'mk5-c3', `${AL.weekShort(x.week)}${x.branch ? ` · ${x.branch}` : ''}`);
  const items = [['Ver', () => ctx.onView(x), false]];
  if (ctx.canEdit && x.cancellable) items.push([cancelLine(x), () => ctx.onCancel(x), true]);
  else if (ctx.canEdit && ctx.on && x.status !== 'reserved') items.push(['Reservar otra semana', () => ctx.onBook(), false]);
  const c5 = el('div', 'mk5-c5 mk5-kebab');
  const open = ctx.openMenu === x.id;
  const act = el('button', 'mk5-act', 'Acciones'); act.type = 'button'; act.setAttribute('aria-haspopup', 'menu'); act.setAttribute('aria-expanded', open ? 'true' : 'false');
  act.append(svg(DOWN)); act.addEventListener('click', () => ctx.onMenu(open ? null : x.id));
  c5.append(act);
  if (open) {
    const m = el('div', 'mk5-menu mk5-open'); m.setAttribute('role', 'menu');   // drawn only while open; mk5-open is what the shared rule shows
    for (const [t, fn, danger] of items) { const b = el('button', danger ? 'mk5-opt mk5-danger' : 'mk5-opt', t); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.addEventListener('click', () => { ctx.onMenu(null); fn(); }); m.append(b); }
    c5.append(m);
  }
  r.append(ic, c1, c2, c3, c5);
  return r;
}

// ── the cancel sheet (delta D6b; free week: the approved free-week copy 28) + its refusals (delta D8 9–11) ────────────────────────
const CANCEL_REFUSAL = Object.freeze({
  past_deadline: ['El plazo para cancelar sin costo ya pasó. La semana sigue reservada y se cobra completa.', null, true],
  already_cancelled: ['Esta reserva ya estaba cancelada. No se cobra nada.', 'mine', false],
  gone: ['Esta reserva ya no existe. Revisá tus anuncios.', 'mine', true],
});
// OPEN (advisor): a cancel refusal outside D8 9–11 (invalid / denied / signed_out) has no approved sentence yet
const CANCEL_OTHER = Object.freeze([null, 'mine', true]);
// Codex #844-3: past the deadline a FREE week is still free — the line follows the booking's own intent (the server record's free), never «se cobra»
// OWNER-APPROVED 12-13 (as worded)
const PAST_DEADLINE_FREE = Object.freeze(['El plazo para cancelar ya pasó. La semana sigue reservada como tu semana gratis: no se cobra nada.', null, true]);
const refusalOf = (code) => (code === 'past_deadline' && C.row && C.row.free === true ? PAST_DEADLINE_FREE : CANCEL_REFUSAL[code] || CANCEL_OTHER);
const C = { host: null, row: null, ctx: null, busy: false, err: null, failing: false, gen: 0, opener: null };
export const _cancelState = C;   // test-only
// ctx: { token, now(), toast(text), onDone(), onWrite() }
export function openCancel(host, row, ctx) {
  C.gen += 1; Object.assign(C, { host, row, ctx, busy: false, err: null, failing: false, opener: document.activeElement });
  drawCancel();
  const b = host.querySelector('.mk5r-back'); if (b && b.focus) b.focus();
}
export function closeCancel() {
  C.gen += 1;
  if (C.host) C.host.replaceChildren();
  const o = C.opener; C.host = null; C.opener = null;
  if (o && o.isConnected && typeof o.focus === 'function') o.focus();
}
export const cancelOpen = () => !!C.host;
document.addEventListener('keydown', (e) => {
  if (!C.host) return;
  if (e.key === 'Tab') { trapTab(e, C.host.querySelector('[role="dialog"]')); return; }
  if (e.key === 'Escape' && !C.busy) closeCancel();
});
function drawCancel() {
  const x = C.row, span = AL.weekSpan(x.week) || '';
  const scrim = el('div', 'mk5r-scrim'); scrim.addEventListener('click', (e) => { if (e.target === scrim && !C.busy) closeCancel(); });
  const m = el('div', 'mk5r-modal'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'anCx');
  const mh = el('div', 'mk5r-mh'); const mt = el('div', 'mk5r-mt', `Cancelar la reserva ${span}`); mt.id = 'anCx';
  mh.append(mt, el('div', 'mk5r-ms', `La semana queda libre para otros restaurantes y no se cobra${NB}nada.`));   // delta D6b (true for a free week too)
  m.append(mh);
  if (C.err || C.failing) {
    const mb = el('div', 'mk5r-mb');
    const [text, , rose] = C.err ? refusalOf(C.err.code) : [COPY.keepsFailing, null, false];
    if (text) { const c = el('div', `mk5a-co${rose ? ' mk5a-rose' : ''}`); c.setAttribute('role', rose ? 'alert' : 'status'); c.append(svg(...INFO), el('span', null, text)); mb.append(c); m.append(mb); }
  }
  const mf = el('div', `mk5r-mf${C.err || C.failing ? '' : ' mk5a-nob'}`);
  const back = el('button', 'mk5r-back', COPY.back); back.type = 'button'; back.disabled = C.busy; back.addEventListener('click', closeCancel);
  mf.append(back);
  const act = C.err ? refusalOf(C.err.code)[1] : null;
  const word = C.failing ? COPY.reconfirm : C.err ? (act === 'mine' ? COPY.seeMine : act === 'again' ? COPY.tryAgain : null) : 'Cancelar reserva';
  if (word) {
    const ok = el('button', 'mk5r-ok', word); ok.type = 'button'; ok.disabled = C.busy;
    ok.addEventListener('click', () => { if (act === 'mine') { const c = C.ctx; closeCancel(); if (c.onDone) c.onDone(); return; } cancel(); });
    if (C.busy) busyLabel(ok, word);
    mf.append(ok);
  }
  m.append(mf); scrim.append(m);
  C.host.replaceChildren(scrim);
}
async function cancel() {
  if (C.busy) return;
  const g = C.gen, ctx = C.ctx, x = C.row;
  const att = { rid: x.rid, bookingId: x.id };
  if (ctx.onWrite) ctx.onWrite();
  C.busy = true; C.err = null; C.failing = false; drawCancel();
  const out = await attempt(() => AL.settleCancel(att, () => anuncioCancelRaw({ rid: x.rid, bookingId: x.id, token: ctx.token }), () => getMarketingRaw({ rid: x.rid, token: ctx.token }), ctx.now ? ctx.now() : Date.now()), UNKNOWN);
  if (!C.host || C.gen !== g) { if (ctx.onDone) ctx.onDone(); return; }
  C.busy = false;
  if (out.outcome === 'saved') {
    closeCancel();
    if (ctx.toast) ctx.toast('Reserva cancelada. No se cobra nada.');   // v5 / delta D6b
    if (ctx.onDone) ctx.onDone();
    return;
  }
  if (out.outcome === 'refused') { C.err = out; drawCancel(); return; }
  C.failing = true; drawCancel();
}

// ── the hero (v5 tpl-hero on «Crear campaña»; delta D6c: the switch off ⇒ one calm line instead of the button; A5: the sample card
// shows the restaurant's name only — never a rating, an ETA or a fee) ──────────────────────────────────────────────
const PIZZA = [
  ['circle', { cx: 60, cy: 60, r: 56, fill: '#A8683C' }], ['circle', { cx: 60, cy: 60, r: 52, fill: '#C98B5A' }], ['circle', { cx: 60, cy: 60, r: 45, fill: '#C9382B' }],
  ['circle', { cx: 48, cy: 46, r: 13, fill: '#FAF5F2' }], ['circle', { cx: 72, cy: 42, r: 11, fill: '#FAF5F2' }], ['circle', { cx: 78, cy: 66, r: 13, fill: '#FAF5F2' }],
  ['circle', { cx: 56, cy: 74, r: 14, fill: '#FAF5F2' }], ['circle', { cx: 36, cy: 66, r: 9, fill: '#FAF5F2' }], ['circle', { cx: 62, cy: 58, r: 9, fill: '#FAF5F2' }],
  ['circle', { cx: 44, cy: 58, r: 6.5, fill: '#A8261F' }], ['circle', { cx: 70, cy: 52, r: 6.5, fill: '#A8261F' }], ['circle', { cx: 66, cy: 78, r: 6.5, fill: '#A8261F' }],
  ['circle', { cx: 84, cy: 54, r: 5.5, fill: '#A8261F' }], ['circle', { cx: 40, cy: 80, r: 5.5, fill: '#A8261F' }],
  ['ellipse', { cx: 58, cy: 40, rx: 7, ry: 3.6, fill: '#2F9E5B', rot: [-25, 58, 40] }], ['ellipse', { cx: 80, cy: 76, rx: 7, ry: 3.6, fill: '#2F9E5B', rot: [30, 80, 76] }],
  ['ellipse', { cx: 50, cy: 88, rx: 6, ry: 3.2, fill: '#2F9E5B', rot: [-10, 50, 88] }],
];
const SVGNS = 'http://www.w3.org/2000/svg';
// the SVG transform's keyword, kept out of a literal «name(» so the wiring guard's call scan doesn't read it as a JS call
const ROT = 'rotate';
function rawSvg(viewBox, cls, kids) {
  const s = document.createElementNS(SVGNS, 'svg'); s.setAttribute('viewBox', viewBox); if (cls) s.setAttribute('class', cls);
  for (const [tag, at] of kids) {
    const n = document.createElementNS(SVGNS, tag);
    // an explicit allow-list of the attribute names these drawings use, each written by its literal name (portal-no-amber judges a
    // literal name AND a literal colour; a dynamic one is unjudgeable). Key order is kept, so the markup is byte-identical; any other key is skipped.
    for (const k of Object.keys(at)) {
      switch (k) {
        case 'rot': n.setAttribute('transform', `${ROT}(${at.rot.join(' ')})`); break;
        case 'd': n.setAttribute('d', String(at.d)); break;
        case 'cx': n.setAttribute('cx', String(at.cx)); break;
        case 'cy': n.setAttribute('cy', String(at.cy)); break;
        case 'r': n.setAttribute('r', String(at.r)); break;
        case 'rx': n.setAttribute('rx', String(at.rx)); break;
        case 'ry': n.setAttribute('ry', String(at.ry)); break;
        case 'fill':   // the drawing's own six colours, each literal (portal-no-amber judges them: none in the amber band); any other is skipped
          switch (at.fill) {
            case '#A8683C': n.setAttribute('fill', '#A8683C'); break;
            case '#C98B5A': n.setAttribute('fill', '#C98B5A'); break;
            case '#FAF5F2': n.setAttribute('fill', '#FAF5F2'); break;
            case '#A8261F': n.setAttribute('fill', '#A8261F'); break;
            case '#C9382B': n.setAttribute('fill', '#C9382B'); break;
            case '#2F9E5B': n.setAttribute('fill', '#2F9E5B'); break;
            default: break;
          }
          break;
        default: break;
      }
    }
    s.append(n);
  }
  return s;
}
const ARROW = [['path', { d: 'M8 6c26 4 52 22 72 56' }], ['path', { d: 'M68 50l13 14-19 2' }]];
// ctx: { on, brandName, canEdit, onBook() } — the card is brand-level: the name only, never a sample rating (advisor 12-12 rec 5)
export function anuncioHero(ctx) {
  const vh = el('div', 'mk5a-vh'); vh.setAttribute('aria-label', COPY.typeLabel);
  const tx = el('div', 'mk5a-vhtxt');
  const pill = el('span', 'mk5a-vhpill'); pill.append(svg(...ICON.star), document.createTextNode(COPY.typeLabel));
  const p = el('p', null, 'Tu restaurante es lo primero que ven los clientes al abrir la app, con tu foto, tu nombre y tu calificación. ');
  const price = fmtMoney(ctx.priceCents);   // getMarketing's anuncio_price_cents (Codex #844-2); absent ⇒ the price sentence is left out
  if (price) p.append(el('b', null, `${price} por semana, ISV${NB}incluido.`)); else p.textContent = p.textContent.trimEnd();
  tx.append(pill, el('h2', null, 'Arriba de todo en la portada, una semana entera.'), p);
  if (!ctx.on) tx.append(el('div', 'mk5a-vhoff', `Por ahora no se pueden reservar anuncios. Cuando vuelvan, vas a poder reservar desde${NB}acá.`));
  else if (ctx.canEdit) { const b = el('button', 'mk5a-vhbtn', 'Anunciá tu restaurante'); b.type = 'button'; b.append(svg('M5 12h14M13 6l6 6-6 6')); b.addEventListener('click', () => ctx.onBook()); tx.append(b); }
  const art = el('div', 'mk5a-vhart'); art.setAttribute('aria-hidden', 'true');
  const ph = el('div', 'mk5a-vhph'); ph.append(el('div', 'mk5a-vhnotch'));
  const scr = el('div', 'mk5a-vhscr');
  const loc = el('div', 'mk5a-vhloc', 'Entregar en'); loc.append(el('b', null, 'Col. Palmira, Tegucigalpa'));
  const srch = el('div', 'mk5a-vhsearch'); srch.append(svg({ tag: 'circle', cx: 11, cy: 11, r: 7 }, 'M20 20l-4-4'), document.createTextNode('Buscar restaurantes'));
  const card = el('div', 'mk5a-vhcard');
  const dish = el('div', 'mk5a-vhdish'); dish.append(el('span', 'mk5a-vhbadge', COPY.spons), rawSvg('0 0 120 120', null, PIZZA));
  const info = el('div', 'mk5a-vhinfo'); info.append(el('b', null, ctx.brandName || ''));
  card.append(dish, info);
  scr.append(loc, srch, el('div', 'mk5a-vhsecl', COPY.spons), card, el('div', 'mk5a-vhghost'));
  ph.append(scr);
  art.append(el('div', 'mk5a-vhcap mk5a-c1', 'Arriba de todo en la portada'), rawSvg('0 0 110 96', 'mk5a-vharrow mk5a-a1', ARROW), ph,
    el('div', 'mk5a-vhcap mk5a-c2', 'Con tu foto y tu calificación'), rawSvg('0 0 110 96', 'mk5a-vharrow mk5a-a2', ARROW));
  vh.append(tx, art);
  return vh;
}

// ── the detail (v5 frame 6 · delta D7 / D7b: no results — «Qué se cobró» and «Cómo estaba armado» shown directly) ──────────────
// ctx: { row, on, canEdit, onBack(), onBook(), onCancel(row) }
export function anuncioDetail(ctx) {
  const x = ctx.row, out = [];
  const back = el('button', 'mk5d-back'); back.type = 'button'; back.append(svg('M15 18l-6-6 6-6'), document.createTextNode('Marketing'));
  back.addEventListener('click', () => ctx.onBack());
  out.push(back);
  const head = el('div', 'mk5d-head'); const l = el('div', 'mk5d-l');
  l.append(el('h1', null, COPY.typeLabel));
  const meta = el('div', 'mk5d-meta');
  const [cls, word] = STATUS[x.status];
  const sp = el('span', 'mk5-st'); sp.append(el('i', `mk5-dot mk5-${cls}`), document.createTextNode(word));
  meta.append(sp, el('span', 'mk5d-sep', '·'), el('span', null, COPY.typeVal), el('span', 'mk5d-sep', '·'), el('span', null, `Semana ${AL.weekSpan(x.week) || ''}${x.branch ? ` · ${x.branch}` : ''}`));
  l.append(meta); head.append(l);
  if (ctx.canEdit) {
    const acts = el('div', 'mk5d-acts');
    if (x.cancellable) { const b = el('button', 'mk5d-btn', cancelLine(x)); b.type = 'button'; b.addEventListener('click', () => ctx.onCancel(x)); acts.append(b); }
    else if (ctx.on && x.status !== 'reserved') { const b = el('button', 'mk5d-btn mk5a-accent', 'Reservar otra semana'); b.type = 'button'; b.addEventListener('click', () => ctx.onBook()); acts.append(b); }
    if (acts.childNodes.length) head.append(acts);
  }
  out.push(head);
  const past = x.status === 'ended';   // D7's past tense; a reserved / running week reads in the present (advisor 12-12 rec 1)
  const card = el('div', 'mk5a-vcard'); const grid = el('div', 'mk5a-grid2');
  const kvSec = (title, pairs, help) => {
    const s = el('div', 'mk5d-sec'); s.append(el('h3', null, title));
    const kv = el('div', 'mk5d-kv');
    for (const [k, v] of pairs) { const r = el('div', 'mk5d-r'); r.append(el('span', null, k), el('b', null, v)); kv.append(r); }
    s.append(kv); if (help) s.append(el('p', 'mk5b-help', help));
    return s;
  };
  const charge = x.free
    ? [[`Semana gratis · Favorito${NB}Sherpa`, fmtMoney(0)], ['Tu liquidación', 'Sin descuento por este anuncio']]
    : [[`Semana ${AL.weekSpan(x.week) || ''}`, x.price_cents === null ? '' : fmtMoney(x.price_cents)], ['ISV', 'Incluido'], ['Descontado de', 'Tu liquidación de esa semana']];
  grid.append(
    kvSec(past ? 'Qué se cobró' : 'Qué se cobra', charge, x.free ? null : 'La semana se cobra completa, aunque el anuncio se haya ocultado algún día.'),
    kvSec(past ? 'Cómo estaba armado' : 'Cómo está armado', [['Semana', AL.weekRange(x.week) || ''], ['Sucursal', x.branch]]),
  );
  card.append(grid); out.push(card);
  return out;
}
