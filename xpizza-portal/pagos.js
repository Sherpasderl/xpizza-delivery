// «Pagos» (U1) — PAY-MK-5 frames 1–6 + the undrawn-states sheet 1kd8ZMRh (frames 5–7) + the documents crop Sezq8Zm8 (owner Q pending).
// DARK (advisor 12-03, rule 6d): the nav item is never shown until every MK-5 frame renders from REAL data (S7 / S8b / S10 ship) —
// PAGOS_LIVE (pagos-flag.js) is the one switch, shared with Equipos, flipped by the release that ships them, never by a flag a user can reach.
// Data: 3a's REAL reads PINNED at S10 FINAL 61f0e8c7b (S11 + S7 + S8b + S8b-L + S10); null ⇒ draw nothing. Frame 2's payment state and
// dates come from the WEEK ROW (getPagos weeks[].payment); getStatement's `payment` is the Conciliación block only.
// Rules: the server decides access on EVERY read (visible() is a display hint); an outage is never «sin acceso»; no figure is guessed
// (skeleton first; a session cache keyed uid + payee is painted only after pagosAccess says yes, and wiped on deny / sign-out);
// every async continuation is dropped unless (gen, uid) still match. No innerHTML: every value is a text node (ops-dom el()).
import { registerView } from './shell.js';
import { token } from './auth.js';
import { el, svg, button } from './ops-dom.js';
import { pagosAccessRaw, getPagosRaw, getStatementRaw, getStatementOrdersRaw, getFiscalDocRaw, getPagosOrderRaw, getDisputeMineRaw, openDisputeRaw,
  disputePhotoStartRaw, putSigned } from './api.js';
import * as P from './pagos-logic.js';
import * as D from './disputa-logic.js';

import { PAGOS_LIVE } from './pagos-flag.js';
export { PAGOS_LIVE };
const NAV_ICON = 'M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM12 9.4a2.6 2.6 0 1 0 0 5.2a2.6 2.6 0 1 0 0-5.2M7 12h.01M17 12h.01';
const I = Object.freeze({
  check: ['M5 12l5 5 9-10'], chev: ['M9 6l6 6-6 6'], back: ['M15 5l-7 7 7 7'], down: ['M6 9l6 6 6-6'],
  doc: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5M9 13h6M9 17h6'],
  lock: [{ tag: 'rect', x: 5, y: 11, width: 14, height: 10, rx: 2 }, 'M8 11V7a4 4 0 0 1 8 0v4'],
  cloud: ['M7 18a4 4 0 0 1-.6-7.95A6 6 0 0 1 17.7 9.3 4 4 0 0 1 17 18H7z', 'M4 4l16 16'],
  refresh: ['M20 12a8 8 0 1 1-2.6-5.9', 'M20 4v5h-5'],
  bank: ['M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18'],
  inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.5 5h13l3.5 7v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-7z'],
  search: [{ tag: 'circle', cx: 11, cy: 11, r: 7 }, 'M20 20l-3.5-3.5'],
});
const ico = (k) => svg(...I[k]);
const LEDE = P.LIST_LEDE;

const S = {
  gen: 0, uid: null, host: null, root: null,
  access: null,          // { kind:'ok', payees } | { kind:'denied', razon_social } | { kind:'error' } | null (checking)
  brandId: null,         // the shell's selected brand: set at mount, and by reselect when the shell applies another brand in place (#758)
  payee: null,           // Codex #753 P2-2: the ONE payee whose brand_ids hold brandId (owner 12-08); 0 or 2+ ⇒ the no-access screen
  list: null, listAt: null, stale: false, listErr: false, more: false, older: [],
  page: 'list', week: null, stmt: null, stmtDirty: false, stmtErr: null, adjMore: [], carMore: [], ncMore: [], branch: null, orderFrom: 'branch', orders: null, ordersErr: null, doc: null, docView: null, docErr: null,
  order: null,           // U2 frame 6: { o (the frame-3 row), body (getPagosOrder) | null, err }
  dsp: null,             // U2 frames 2–4: { ctx (the charge), mine (getDisputeMine) | null, err, form }
  took: new Map(),       // #753 P2-4: page key ⇒ the ONE request that owns it (a double click never asks or appends twice)
};
const now = () => Date.now();
const alive = () => { const g = { gen: S.gen, uid: S.uid }; return () => g.gen === S.gen && g.uid === S.uid && !!S.host; };

// ── the session cache (plan r0 §2: painted only after access says yes; keyed uid + payee) ─────────────────────────────────
function cacheGet(uid, payee) { const k = P.cacheKey(uid, payee); if (!k) return null; try { const v = JSON.parse(sessionStorage.getItem(k) || 'null'); return v && v.body && Number.isSafeInteger(v.at) ? v : null; } catch (_) { return null; } }
function cachePut(uid, payee, body) { const k = P.cacheKey(uid, payee); if (!k) return; try { sessionStorage.setItem(k, JSON.stringify({ at: now(), body })); } catch (_) { /* a full or blocked store: no cache */ } }
function cacheWipe(uid) { if (!uid) return; try { for (let i = sessionStorage.length - 1; i >= 0; i--) { const k = sessionStorage.key(i); if (k && k.startsWith(`pagos:${uid}:`)) sessionStorage.removeItem(k); } } catch (_) { /* nothing to wipe */ } }

// #753 P1: every in-memory figure, in ONE place — a denial, a sign-out and a new user all clear it (sessionStorage is cacheWipe's)
function wipeMoney() {
  Object.assign(S, { payee: null, list: null, listAt: null, stale: false, listErr: false, more: false, older: [], page: 'list', week: null, stmt: null, stmtDirty: false, stmtErr: null,
    adjMore: [], carMore: [], ncMore: [], branch: null, orderFrom: 'branch', orders: null, ordersErr: null, doc: null, docView: null, docErr: null, order: null, dsp: null, took: new Map() });
}
function reset() { S.gen += 1; S.access = null; wipeMoney(); }
// Codex #758: every money field belongs to the BOUND payee (the brand's one payee). Money is painted only after this mount's access said
// yes (paint), and binding a payee other than the one the kept money belongs to is the existing wipe — a new generation (every
// in-flight answer dropped), zero money — so a list from another brand's payee is never drawn, whatever path changed the brand.
function bindPayee(payeeId) { if (S.payee && S.payee.payee_id !== payeeId) reset(); }
const brandOf = (sel) => (sel && typeof sel.brandId === 'string' ? sel.brandId : null);
document.addEventListener('portal:auth', (e) => {
  const uid = e && e.detail ? e.detail.uid : null;
  if (uid !== S.uid) { cacheWipe(S.uid); reset(); }
  S.uid = uid;
});

// #753 P2-5: a rejected call — rawCall awaits the token BEFORE its transport catch, so a refresh failing offline throws — is a transport
// error: the caller's existing error state (with its retry) draws, never an endless skeleton
const safe = (f) => Promise.resolve().then(f).catch(() => ({ transport: true }));
// ── loading ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function loadAccess() {
  const ok = alive();
  S.access = null; paint();
  let a = P.accessState(await safe(() => pagosAccessRaw({ token })));
  if (!ok()) return;
  if (a.kind === 'ok') {   // P2-2: no payee of this brand, or more than one (fail-closed, never a pick) ⇒ the SAME denial path below
    const pick = P.payeeFor(a, S.brandId);
    a = pick.kind === 'one' ? { ...a, payee: pick.payee } : { kind: 'denied', razon_social: null };
  }
  if (a.kind === 'ok') bindPayee(a.payee.payee_id);   // #758: money kept from another payee is wiped before this one binds
  S.access = a;
  if (a.kind === 'denied') { S.gen += 1; cacheWipe(S.uid); wipeMoney(); paint(); return; }   // #754: a new generation drops every in-flight answer
  if (a.kind === 'ok') {
    S.payee = a.payee;
    const c = cacheGet(S.uid, S.payee.payee_id);
    if (c && !S.list) { S.list = c.body; S.listAt = c.at; }
    paint();
    return loadList();
  }
  paint();
}
async function loadList() {
  const ok = alive();
  const r = P.readState(await safe(() => getPagosRaw({ payeeId: S.payee.payee_id, token })));
  if (!ok()) return;
  if (r.kind === 'ok' && Array.isArray(r.body.weeks)) { S.list = r.body; S.listAt = now(); S.stale = false; S.listErr = false; S.older = []; untake('older|'); S.more = typeof r.body.next_before_week === 'string'; cachePut(S.uid, S.payee.payee_id, r.body); }
  else if (r.kind === 'denied') { cacheWipe(S.uid); S.list = null; return loadAccess(); }
  else if (S.list) S.stale = true;   // 7b: keep what we showed, say so
  else S.listErr = true;             // 7a
  paint();
}
// #753 P2-4: ONE request per page key; its answer is accepted once, and only while that request still owns the key (a reload of the list,
// the week or the branch clears its keys, so a late answer for a page no longer shown is dropped). A failed page frees its key: the button retries.
async function pageOnce(page, fetch, accept) {
  const key = `${S.gen}|${page}`;   // #754: per generation — a lock from before an unmount or a denial never blocks a new request
  if (S.took.has(key)) return;
  const mine = {}; S.took.set(key, mine);
  const ok = alive();
  const r = P.readState(await safe(fetch));
  if (!ok() || S.took.get(key) !== mine) return;
  if (r.kind === 'ok' && accept(r.body)) { paint(); return; }
  S.took.delete(key);
  if (r.kind === 'denied') return loadAccess();
  paint();
}
const untake = (prefix) => { for (const k of [...S.took.keys()]) if (k.startsWith(`${S.gen}|${prefix}`)) S.took.delete(k); };
async function loadOlder() {
  const all = [...(S.list.weeks || []), ...S.older];
  const last = all[all.length - 1];
  if (!last) return;
  return pageOnce(`older|${last.week_id}`, () => getPagosRaw({ payeeId: S.payee.payee_id, beforeWeek: last.week_id, token }), (b) => {
    if (!Array.isArray(b.weeks)) return false;
    S.older.push(...b.weeks); S.more = typeof b.next_before_week === 'string'; return true;
  });
}
async function openWeek(w) {
  S.page = w.held ? 'held' : 'week'; S.week = w; S.stmtDirty = false; S.stmt = null; S.stmtErr = null; S.adjMore = []; S.carMore = []; S.ncMore = []; untake('part|');
  paint();
  if (w.held) return;   // O-2: a held week never calls getStatement
  const ok = alive();
  const r = P.statementState(await safe(() => getStatementRaw({ payeeId: S.payee.payee_id, weekId: w.week_id, token })));   // #764: the split shape only
  if (!ok() || S.week !== w) return;
  if (r.kind === 'ok') S.stmt = r.body; else if (r.kind === 'denied') return loadAccess(); else S.stmtErr = r.kind;
  paint();
}
function morePart(part, cursor, into) {
  const w = S.week;
  return pageOnce(`part|${w.week_id}|${part}|${cursor}`, () => getStatementRaw({ payeeId: S.payee.payee_id, weekId: w.week_id, part, cursor, token }), (b) => {
    if (S.week !== w || !Array.isArray(b.rows)) return false;
    S[into].push({ rows: b.rows, next: typeof b.next_cursor === 'string' ? b.next_cursor : null }); return true;
  });
}
async function openBranch(b, cursor = null) {
  const w = S.week;
  if (cursor) {
    return pageOnce(`orders|${w.week_id}|${b.rid}|${cursor}`, () => getStatementOrdersRaw({ payeeId: S.payee.payee_id, weekId: w.week_id, rid: b.rid, cursor, token }), (body) => {
      if (S.week !== w || S.branch !== b || !S.orders || !Array.isArray(body.rows)) return false;
      S.orders = { ...body, rows: [...S.orders.rows, ...body.rows] }; return true;
    });
  }
  S.page = 'orders'; S.orderFrom = 'branch'; S.branch = b; S.orders = null; S.ordersErr = null; untake('orders|'); paint();
  const ok = alive();
  const r = P.readState(await safe(() => getStatementOrdersRaw({ payeeId: S.payee.payee_id, weekId: w.week_id, rid: b.rid, token })));
  if (!ok() || S.week !== w || S.branch !== b) return;
  if (r.kind === 'ok' && Array.isArray(r.body.rows)) S.orders = r.body;
  else if (r.kind === 'denied') return loadAccess(); else S.ordersErr = r.kind;
  paint();
}
async function openDoc(d) {
  S.page = 'factura'; S.doc = d; S.docView = null; S.docErr = null; paint();
  const ok = alive(); const w = S.week;
  const r = P.readState(await safe(() => getFiscalDocRaw({ payeeId: S.payee.payee_id, weekId: w.week_id, docRef: d.doc_ref, token })));
  if (!ok() || S.doc !== d) return;
  if (r.kind === 'ok') { S.docView = P.fiscalDocView(r.body); if (!S.docView) S.docErr = 'error'; } else if (r.kind === 'denied') return loadAccess(); else S.docErr = r.kind;
  paint();
}
// ── U2 «Disputar cargo» (MK-6 GRkz4aKa + crop Y6s2oRht): frame 6 (the Pagos order), 2 (the form), 3/4a–c (the dispute) ──────────────
// ctx: ONE charge — { weekId (the week it was charged in), chargeId, reviewBound, label, value, amount, orderNo, branch, range, origin }
const branchName = (rid) => { const b = S.stmt && Array.isArray(S.stmt.branches) ? S.stmt.branches.find((x) => x && x.rid === rid) : null; return b && typeof b.name === 'string' ? b.name : ''; };
function chargeCtx(a, origin, branch) {
  const ar = P.adjustmentRow({ ...a, order_no: null }, now());
  const weekId = typeof a.week_id === 'string' ? a.week_id : S.week.week_id;
  const orderRef = typeof a.order_ref === 'string' && a.order_ref ? a.order_ref : origin === 'order' && S.order && S.order.o ? S.order.o.order_ref : null;
  return { weekId, orderRef, chargeId: a.charge.charge_id, reviewBound: a.charge.review_bound === true, label: ar.label, value: ar.value, amount: a.amount_cents,
    orderNo: Number.isSafeInteger(a.order_no) ? a.order_no : S.order && S.order.body ? S.order.body.order_no : null, branch, range: rangeOfWeek(weekId), origin };
}
// frame 6 from the statement (option A): the branch is the row's, the order's time unknown here (only the branch shows), back = the week
function openOrderFromWeek(raw) {
  S.orderFrom = 'week'; S.branch = { rid: raw.rid, name: branchName(raw.rid) };
  return openOrder({ order_ref: raw.order_ref, order_no: raw.order_no, at: null });
}
async function openOrder(o) {
  S.page = 'order'; S.order = { o, body: null, err: null }; paint();
  const ok = alive(); const mine = S.order; const w = S.week;
  const r = P.readState(await safe(() => getPagosOrderRaw({ payeeId: S.payee.payee_id, weekId: w.week_id, orderRef: o.order_ref, token })));
  if (!ok() || S.order !== mine) return;
  if (r.kind === 'ok') mine.body = r.body; else if (r.kind === 'denied') return loadAccess(); else mine.err = r.kind;
  paint();
}
// «El pedido» (U2 fields, 3a 3039876c4): the facts come from ONE getPagosOrder body — frame 6's own when the charge was opened from it,
// else ONE read (the row's order_ref, the charge's week). A failed or missing read draws only what is known (never a placeholder).
const factsNow = (ctx) => (ctx.origin === 'order' && S.order && S.order.body ? S.order.body : null);   // frame 6's own read, before the first paint
async function loadFacts(d) {
  const { ctx } = d;
  if (d.order || !ctx.orderRef) return;
  const ok = alive();
  const r = P.readState(await safe(() => getPagosOrderRaw({ payeeId: S.payee.payee_id, weekId: ctx.weekId, orderRef: ctx.orderRef, token })));
  if (!ok() || S.dsp !== d) return;
  if (r.kind === 'denied') return loadAccess();   // #771 P1: a denied card read is THE denial path (the U1 mechanism, one place)
  if (r.kind !== 'ok') return;
  d.order = r.body;
  // #771 P2: ONLY the card's node is replaced — the form (its note, focus, selection) is never repainted
  if (d.card && d.card.isConnected) { const n = orderCard(ctx); d.card.replaceWith(n); d.card = n; }
}
function openForm(ctx) {
  S.page = 'dform'; S.dsp = { ctx, mine: null, err: null, order: factsNow(ctx), form: { reason: null, note: '', photo: null, photoName: null, photoErr: null, err: null, busy: false } }; paint();
  loadFacts(S.dsp);
}
async function openView(ctx) {
  S.page = 'dview'; S.dsp = { ctx, mine: null, err: null, order: factsNow(ctx), form: null }; paint();
  loadFacts(S.dsp);
  const ok = alive(); const mine = S.dsp;
  const r = P.readState(await safe(() => getDisputeMineRaw({ payeeId: S.payee.payee_id, weekId: ctx.weekId, chargeId: ctx.chargeId, token })));
  if (!ok() || S.dsp !== mine) return;
  if (r.kind === 'ok') mine.mine = r.body; else if (r.kind === 'denied') return loadAccess(); else mine.err = r.kind;
  paint();
}
// back to where the charge was opened, re-read (its row now carries the dispute's chip)
// #761-2: leaving is a NEW generation — every continuation of the form's attempt (alive()) is dropped, in this one place
// #769: the week origin goes through toWeek (#768) — a re-read only when a dispute was sent since the week was read
const backTo = (ctx) => { S.gen += 1; return ctx.origin === 'order' ? openOrder(S.order.o) : toWeek(); };
const opId = () => { const a = new Uint8Array(12); globalThis.crypto.getRandomValues(a); return Array.from(a, (b) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]).join(''); };
const SEND_FAIL = ['No pudimos enviar tu disputa', 'Revisá tu conexión e intentá de nuevo.'];
const PHOTO_FAIL = ['No pudimos subir la foto', 'Intentá de nuevo o enviá la disputa sin foto.'];
const RATE_LIMITED = ['Hiciste muchos intentos seguidos. Probá de nuevo en unos minutos.', null];   // NEW COPY 4 (the start and the open share one bucket)
// ONE submit at a time; the photo (if chosen) is uploaded first and nothing is opened without it
async function submitDispute() {
  const d = S.dsp; const f = d && d.form;
  if (!f || f.busy || f.photoErr) return;
  const file = f.photo;   // #761-1: THE file of this attempt (the picker and «Quitar» are off while busy)
  const c = D.formCheck({ reason: f.reason, note: f.note, photo: file });
  if (!c.ok) return;
  f.busy = true; f.err = null; paint();
  const ok = alive(); const ctx = d.ctx; const payeeId = S.payee.payee_id;
  const live = () => ok() && S.dsp === d;
  // #761-2: checked right BEFORE each dispatch (after the token await; api.js rawCall) as well as after each answer
  const assertLive = () => { if (!live()) throw new Error('abandoned'); };
  const fail = (msg) => { f.busy = false; f.err = msg; paint(); };
  let photoUploadId = null;
  if (file) {
    const raw = await safe(() => disputePhotoStartRaw({ payeeId, weekId: ctx.weekId, chargeId: ctx.chargeId, opId: opId(), contentType: file.type, bytes: file.size, token, assertLive }));
    if (!live()) return;
    if (raw && raw.status === 429) return fail(RATE_LIMITED);   // #761-4: the shared bucket — never the upload advice
    const st = P.readState(raw);
    if (st.kind === 'denied') return loadAccess();
    if (st.kind !== 'ok' || typeof st.body.upload_id !== 'string') return fail(PHOTO_FAIL);
    try { await putSigned(st.body, file, { prefix: 'disputes/' }); } catch (_) { if (live()) fail(PHOTO_FAIL); return; }
    if (!live()) return;
    photoUploadId = st.body.upload_id;
  }
  const r = await safe(() => openDisputeRaw({ payeeId, weekId: ctx.weekId, chargeId: ctx.chargeId, reasonCode: c.body.reason_code, note: c.body.note || null, photoUploadId, token, assertLive }));
  if (!live()) return;
  const err = r && r.body && typeof r.body.error === 'string' ? r.body.error : null;
  if (r && r.status === 200) { S.stmtDirty = true; return openView(ctx); }   // #768: the cached week is now obsolete
  if (r && r.status === 403) return loadAccess();
  if (r && r.status === 409 && err === 'already_disputed') { S.stmtDirty = true; return openView(ctx); }   // NEW COPY 3: no message, that dispute's detail
  if (r && r.status === 409 && err === 'window_closed') return fail(['El plazo para disputar este cargo venció.', null]);
  if (r && r.status === 429) return fail(RATE_LIMITED);
  return fail(SEND_FAIL);
}
const go = (page) => { S.page = page; paint(); };
// #768 (6c): back to the week is the cached statement, unless a dispute was sent since it was read ⇒ the existing load path re-reads it
const toWeek = () => (S.stmtDirty ? openWeek(S.week) : go('week'));

// ── drawing helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────
const chip = (tone, text, big = false) => el('span', `chip ${tone}${big ? ' big' : ''}`, text);
function top(title, lede, right) {
  const t = el('div', 'top'); const l = el('div');
  l.append(el('h1', null, title)); if (lede) l.append(el('p', 'lede', lede));
  t.append(l);
  if (right && right.length) { const r = el('div', 'tr'); r.append(...right); t.append(r); }
  return t;
}
function back(label, onClick) { const b = button('back', null, onClick); b.append(ico('back'), document.createTextNode(label)); return b; }
function act(label, onClick, withChev = true) { const b = button('act', label, onClick); if (withChev) b.append(ico('chev')); return b; }
// cls: 'total' and/or 'neg' / 'pos' (drawn as .lneg / .lpos: Pagos-own classes, ALLOWLIST GRAMMAR (d)); subCls: 'ils' on the factura's paper
function ln(label, sub, value, cls = '', extra = null, subCls = 'ls') {
  const r = el('div', `ln${cls.includes('total') ? ' total' : ''}`);
  const k = el('div', 'lk', label); if (sub) k.append(el('span', subCls, sub)); if (extra) k.append(extra);
  const tone = cls.replace('total', '').trim();
  r.append(k, el('div', `lv${tone ? ` l${tone}` : ''}`, value));
  return r;
}
function card(title, hint, ...kids) { const c = el('div', 'pgcard'); const h = el('h3', null, title); if (hint) h.append(el('span', 'pghint', hint)); c.append(h, ...kids); return c; }
function notice(icon, title, text, actions) {
  const n = el('div', 'notice'); const ic = el('span', 'ic'); ic.append(ico(icon));
  const d = el('div'); d.append(el('b', null, title), el('p', null, text));
  if (actions && actions.length) { const a = el('div', 'nacts'); a.append(...actions); d.append(a); }
  n.append(ic, d); return n;
}
const retryBtn = (fn) => { const b = button('btn', 'Reintentar', fn); b.prepend(ico('refresh')); return b; };
const rangeOfWeek = (id) => { const m = /^[W](\d{4})-(\d{2})-(\d{2})$/.exec(id || ''); if (!m) return ''; const s = Date.UTC(+m[1], +m[2] - 1, +m[3]) + 6 * 3600000; return P.weekRange(s, s + 7 * 86400000); };

// ── frames ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function frameChecking() {   // MK-5 frame 5: layout-stable skeleton, no figures
  const f = el('div', 'figs');
  for (let i = 0; i < 3; i++) { const g = el('div', 'fig'); for (const [c, w, h] of [['fl', 92, 12], ['fn', 150, 22], ['fs', 120, 11]]) { const x = el('div', c); const s = el('span', 'sk'); s.style.width = `${w}px`; s.style.height = `${h}px`; x.append(s); g.append(x); } f.append(g); }
  const sect = el('div', 'sect'); sect.append(el('h2', null, 'Semanas'));
  const rows = [];
  for (let i = 0; i < 6; i++) { const r = el('div', 'skrow'); for (const w of [110, 150 + ((i * 37) % 70), 92]) { const s = el('span', 'sk'); s.style.width = `${w}px`; r.append(s); } r.append(el('span')); rows.push(r); }
  const box = el('div'); box.setAttribute('aria-busy', 'true'); box.append(top('Pagos', LEDE), f, sect, ...rows);
  return box;
}
function frameDenied() {   // MK-5 frame 6
  const who = S.access && S.access.razon_social ? `Solo el dueño de ${S.access.razon_social} y quienes autorice pueden ver los pagos.` : 'Solo el dueño y quienes autorice pueden ver los pagos.';
  const box = el('div'); box.append(top('Pagos'), notice('lock', 'No tenés acceso a Pagos', `${who} Si lo necesitás para tu trabajo, pedile que te dé acceso desde Equipos.`));
  return box;
}
function frameLoadError(retry) {   // sheet 7a
  const box = el('div');
  box.append(top('Pagos', LEDE), notice('cloud', 'No pudimos cargar tus pagos', 'Revisá tu conexión e intentá de nuevo. No mostramos cifras hasta tener las de verdad.', [retryBtn(retry)]));
  return box;
}
function staleNote() {   // sheet 7b: beside the title at desktop; pinned over the content at phone width (never in the flow)
  const d = el('div', 'stale'); const l = el('span', 'sl'); l.append(ico('cloud'), el('span', null, P.staleText(S.listAt)));
  d.append(l, act('Reintentar', () => loadList(), false));
  const p = el('div', 'pinned'); p.append(ico('cloud')); const pt = el('div'); pt.append(document.createTextNode(P.staleText(S.listAt)), act('Reintentar', () => loadList(), false)); p.append(pt);
  return { d, p };
}
function frameList() {   // MK-5 frame 1 (+ sheet 6 empty, 7b stale)
  const box = el('div');
  const note = S.stale ? staleNote() : null;
  box.append(top('Pagos', LEDE, note ? [note.d] : []));
  if (S.payee.razon_social) { const py = el('div', 'pyline'); py.append(document.createTextNode('Pagos de '), el('b', null, S.payee.razon_social)); box.append(py); }   // P2-2 (owner 12-08, frame A)
  const figs = P.headerFigures(S.list, now());
  const weeks = [...(S.list.weeks || []), ...S.older].map((w) => P.weekRow(w, now())).filter(Boolean);
  if (!weeks.length) {   // sheet frame 6: the payee panel (when the bank is known) + the honest empty state
    const bank = figs.find((f) => f.key === 'cuenta');
    if (bank) { const p = el('div', 'payee'); const b = el('span', 'bic'); b.append(ico('bank')); const t = el('div'); t.append(el('div', 'pyl', 'Cuenta para tus pagos'), el('div', 'fn', bank.value), el('div', 'pys', bank.sub)); p.append(b, t); box.append(p); }
    const e = el('div', 'pgempty'); e.append(ico('inbox'), el('b', null, 'Todavía no hay estados de cuenta'), el('p', null, 'El primero se publica el lunes siguiente a tu primera semana completa con pedidos, de lunes a domingo. Después hay uno cada semana.'));
    box.append(e);
  } else {
    if (figs.length) { const f = el('div', `figs n${Math.min(figs.length, 3)}`); for (const x of figs) { const g = el('div', 'fig'); g.dataset.k = x.key; g.append(el('div', 'fl', x.label), el('div', 'fn', x.value), el('div', 'fs', x.sub)); f.append(g); } box.append(f); }
    // 16b: the count only from two weeks (never «Últimas 1»)
    const sect = el('div', 'sect'); sect.append(el('h2', null, 'Semanas')); if (weeks.length > 1) sect.append(el('span', 'cnt', `Últimas ${weeks.length}`)); box.append(sect);
    for (const w of weeks) {
      const raw = [...(S.list.weeks || []), ...S.older].find((x) => x && x.week_id === w.week_id);
      const b = button('wk', null, () => openWeek(raw));
      const ws = el('span', 'ws'); if (w.chip) { ws.append(chip(w.chip.tone, w.chip.text)); if (w.chip.note) ws.append(el('span', 'wn', w.chip.note)); }
      const c = el('span', 'wc'); c.append(ico('chev'));
      b.append(el('span', 'wr', w.range), ws, el('span', `wa${w.neg ? ' wneg' : ''}`, w.amount), c);
      box.append(b);
    }
    if (S.more) box.append(button('btn ghost more', 'Ver semanas anteriores', () => loadOlder()));
  }
  if (note) box.append(note.p);
  return box;
}
function frameHeld() {   // sheet frame 5
  const w = P.weekRow(S.week, now());
  const bank = P.bankLine(S.list && S.list.header ? S.list.header.bank : null);
  const box = el('div');
  box.append(back('Pagos', () => go('list')), top(`Semana ${w.range}`, 'Esta semana todavía no tiene estado de cuenta: se publica cuando termine la revisión.', [chip('lav', 'Semana en revisión', true)]));
  const one = el('div', 'one');
  const st = el('div', 'stat'); const si = el('span', 'sico'); si.append(ico('search')); const t = el('div');
  t.append(el('b', null, 'Estamos confirmando los cobros de la semana'), el('span', null, 'Antes de publicar, Sherpa confirma los pagos con tarjeta y el efectivo entregado de cada pedido. Mientras tanto no mostramos cifras: preferimos no adelantar números que puedan cambiar.'));
  st.append(si, t);
  const calm = el('div', 'calm');
  const step = (n, b, rest) => { const p = el('p'); const s = el('span'); s.append(el('b', null, b), document.createTextNode(rest)); p.append(el('i', null, String(n)), s); return p; };
  calm.append(step(1, 'Sherpa termina la revisión.', ' No tenés que hacer nada.'), step(2, 'Se publica el estado de cuenta', ' con cada pedido y cada ajuste explicado, y te avisamos.'),
    step(3, 'El pago sale el viernes siguiente a la publicación', bank ? ` a ${bank}.` : '.'));
  one.append(st, calm); box.append(one);
  return box;
}
function frameWeek() {   // MK-5 frame 2
  const w = P.weekRow(S.week, now());
  const box = el('div');
  box.append(back('Pagos', () => go('list')));
  if (!S.stmt) {
    if (S.stmtErr === 'gone') { box.append(top(`Semana ${w.range}`), notice('cloud', 'Este estado de cuenta ya no está disponible', 'Volvé a la lista de pagos para ver las semanas publicadas.', [button('btn', 'Volver a Pagos', () => go('list'))])); return box; }
    if (S.stmtErr) { box.append(top(`Semana ${w.range}`), notice('cloud', 'No pudimos cargar esta semana', 'Revisá tu conexión e intentá de nuevo. No mostramos cifras hasta tener las de verdad.', [retryBtn(() => openWeek(S.week))])); return box; }
    box.append(top(`Semana ${w.range}`));   // no figure before the verified statement answers
    const sk = el('div', 'cols'); sk.setAttribute('aria-busy', 'true'); const c = el('div', 'col');
    for (const h of [200, 120, 90]) { const k = el('div', 'card'); const s = el('span', 'sk'); s.style.width = '60%'; s.style.height = `${h / 10}px`; k.append(s); k.style.minHeight = `${h}px`; c.append(k); }
    sk.append(c); box.append(sk);
    return box;
  }
  const st = S.stmt;
  const bank = S.list && S.list.header ? S.list.header.bank : null;
  const wp = S.week && S.week.payment;   // the week row's S7 payment (getPagos)
  const sc = P.statementChip(wp, now());
  box.append(top(`Semana ${w.range}`, P.statementLede(st, wp, bank, now()), sc ? [chip(sc.tone, sc.text, true)] : []));
  const cols = el('div', 'cols'); const L = el('div', 'col'); const R = el('div', 'col');
  // Resumen
  const sm = P.summaryLines(st.summary);
  if (sm) { const c = card('Resumen'); for (const l of sm.lines) c.append(ln(l.label, l.sub, l.value, l.neg ? 'neg' : l.pos ? 'pos' : '')); c.append(ln(sm.total.label, '', sm.total.value, 'total')); L.append(c); }
  // Por sucursal (refund split: a branch with no sale that week has no orders list to open)
  const br = P.branchRows(st.branches);
  if (br.length) { const c = card('Por sucursal'); for (const b of br) { const r = el('div', 'br'); const n = el('div'); n.append(el('span', 'bn', b.name), el('span', 'bs', b.sub)); r.append(n, el('span', 'ba', b.amount)); if (b.orders > 0) r.append(act('Ver pedidos', () => openBranch(b))); c.append(r); } L.append(c); }
  // Ajustes
  const adjRaw = [...(st.adjustments || []), ...S.adjMore.flatMap((p) => p.rows)];
  if (adjRaw.some((a) => P.adjustmentRow(a, now()))) {
    const c = card('Ajustes', P.signed2(st.summary ? st.summary.adjustments_cents : null));
    for (const raw of adjRaw) {
      const a = P.adjustmentRow(raw, now());
      if (!a) continue;
      // MK-6 frame 1: a charged row carries its dispute state (chip alone) or, while open, «Disputar cargo»
      const dr = raw.charge ? D.statementRow(raw.charge, { branch: branchName(raw.rid), deliveredAt: raw.delivered_at, now: now() }) : null;
      // OWNER 12-08 (option A): a refund-only order is in no orders list (refund split) — its refund row opens frame 6 in this week
      const onOrder = a.kind === 'refund_charge' && a.order_ref ? () => openOrderFromWeek(raw) : null;
      if (!dr) { const x = document.createDocumentFragment(); if (onOrder) { const acts = el('div', 'acts'); acts.append(act('Ver pedido', onOrder)); x.append(acts); } c.append(ln(a.label, a.sub, a.value, a.neg ? 'neg' : a.pos ? 'pos' : '', x)); continue; }
      c.append(disputeLn(a, dr, () => openForm(chargeCtx(raw, 'week', branchName(raw.rid))), null, onOrder));
    }
    const next = S.adjMore.length ? S.adjMore[S.adjMore.length - 1].next : st.adjustments_next_cursor;
    if (typeof next === 'string') c.append(button('btn ghost more', 'Ver más ajustes', () => morePart('adjustments', next, 'adjMore')));
    L.append(c);
  }
  // Pasan a la próxima semana
  const cb = st.carried ? P.carriedBlock({ ...st.carried, orders: [...(st.carried.orders || []), ...S.carMore.flatMap((p) => p.rows)], next_cursor: S.carMore.length ? S.carMore[S.carMore.length - 1].next : st.carried.next_cursor }, rangeOfWeek(st.carried.to_week_id)) : null;
  if (cb) {
    const c = card(cb.title); c.append(el('p', 'pghelp', cb.help));
    const d = el('details'); const s = el('summary', null, 'Ver por qué'); s.append(ico('down')); const why = el('div', 'why');
    for (const o of cb.rows) why.append(ln(o.label, o.reason, ''));
    d.append(s, why);
    if (cb.more) why.append(button('btn ghost more', 'Ver más pedidos', () => morePart('carried', S.carMore.length ? S.carMore[S.carMore.length - 1].next : st.carried.next_cursor, 'carMore')));
    c.append(d); L.append(c);
  }
  // Cronograma de pago (crop v4 frame 4) + Conciliación (S7) + Documentos (S8b): null ⇒ the card is absent
  const tl = P.paymentTimeline(S.week && S.week.payment, w.range, bank, now());
  if (tl) {
    const ol = el('ol', 'tl');
    for (const s of tl) { const li = el('li', s.done ? 'done' : 'wait'); const dot = el('span', `pgdot ${s.done ? 'done' : 'wait'}`); if (s.done) dot.append(ico('check')); else dot.append(el('i', 'tdi')); const t = el('div'); t.append(el('div', 'tt', s.title), el('span', 'ts', s.sub)); li.append(el('span', `tlr${s.done ? ' done' : ''}`), dot, t); ol.append(li); }
    R.append(card('Cronograma de pago', null, ol));
  }
  const rc = P.reconciliation(st.payment, S.week && S.week.payment, rangeOfWeek, now());
  if (rc) { const c = card('Conciliación'); for (const l of rc.lines) c.append(ln(l.label, l.sub, l.value, l.neg ? 'neg' : l.pos ? 'pos' : '')); c.append(ln(rc.total.label, rc.total.sub, rc.total.value, 'total')); R.append(c); }
  const docs = st.documents ? P.documentRows({ ...st.documents, ncs: [...(st.documents.ncs || []), ...S.ncMore.flatMap((p) => p.rows)], ncs_next_cursor: S.ncMore.length ? S.ncMore[S.ncMore.length - 1].next : st.documents.ncs_next_cursor }) : null;
  if (docs && docs.rows.length) {
    const c = card('Documentos');
    for (const g of docs.groups) {   // O-6: «Pendientes» then «Emitidos»; a pending row shows «En emisión» where the number goes
      c.append(el('div', 'dgrp', g.label));
      for (const d of g.rows) {
        const r = el('div', 'doc'); const di = el('span', 'di'); di.append(ico('doc'));
        const k = el('div', 'dk', d.title); if (d.pending) k.append(chip('lav', 'En emisión')); k.append(el('span', 'ds', d.sub));
        r.append(di, k);
        if (d.viewable) { const a = el('div', 'da'); a.append(act('Ver', () => openDoc(d), false)); r.append(a); }
        c.append(r);
      }
    }
    if (docs.next_cursor) c.append(button('btn ghost more', 'Ver más documentos', () => morePart('ncs', docs.next_cursor, 'ncMore')));
    R.append(c);
  }
  if (R.childNodes.length) cols.append(L, R); else { cols.classList.add('one'); cols.append(L); }
  box.append(cols);
  return box;
}
function frameOrders() {   // MK-5 frame 3
  const w = P.weekRow(S.week, now()); const b = S.branch;
  const box = el('div');
  box.append(back(`Semana ${w.range}`, toWeek));
  if (!S.orders) {
    box.append(top(`Pedidos · ${b.name}`));
    if (S.ordersErr) box.append(notice('cloud', 'No pudimos cargar los pedidos', 'Revisá tu conexión e intentá de nuevo.', [retryBtn(() => openBranch(b))]));
    else { const s = el('div'); s.setAttribute('aria-busy', 'true'); for (let i = 0; i < 6; i++) { const r = el('div', 'skrow'); const k = el('span', 'sk'); k.style.width = '220px'; r.append(k); s.append(r); } box.append(s); }
    return box;
  }
  box.append(top(`Pedidos · ${b.name}`, P.ordersLede(w.range, S.orders)));
  const rows = P.sortOrders(S.orders.rows.map(P.orderRow));
  // U2: a row opens the Pagos order detail (MK-6 frame 6, Q-A)
  const rawOf = (o) => S.orders.rows.find((x) => x && x.order_ref === o.order_ref);   // frame 6 reads the server's row (order_no, at)
  const row = (o) => { const r = button('od', null, () => openOrder(rawOf(o))); r.append(el('span', 'on', o.no)); if (o.method) r.append(chip(o.method.tone, o.method.text)); r.append(el('span', 'oa', o.amount)); return r; };
  const groups = P.dayGroups(S.orders.days, rows);
  if (groups) for (const g of groups) { const d = el('div', 'day', g.label); if (g.sub) d.append(el('span', null, g.sub)); box.append(d, ...g.rows.map(row)); }
  else box.append(...rows.map(row));
  const f = el('div', 'foot'); f.append(el('span', 'fcnt', P.shownOf(rows.length, S.orders.total_orders)));
  if (typeof S.orders.next_cursor === 'string') f.append(button('btn ghost', 'Ver más pedidos', () => openBranch(b, S.orders.next_cursor)));
  box.append(f);
  return box;
}
function frameFactura() {   // MK-5 frame 4 (+ crop Sezq8Zm8: per-branch lines, no «Son:», no PDF until S8c)
  const w = P.weekRow(S.week, now());
  const box = el('div');
  box.append(back(`Semana ${w.range}`, toWeek));
  const v = S.docView;
  if (!v) { box.append(top(S.doc && S.doc.doc_type === 'nc' ? 'Nota de crédito Sherpa' : 'Factura Sherpa'), S.docErr ? notice('cloud', 'No pudimos cargar el documento', 'Revisá tu conexión e intentá de nuevo.', [retryBtn(() => openDoc(S.doc))]) : el('div', 'skrow')); return box; }
  box.append(top(v.title, `La comisión de la semana ${w.range} y su ISV. Ya está descontada del pago: no tenés que pagarla aparte.`));
  const inv = el('div', 'inv');
  const ih = el('div', 'ih'); const a = el('div'); a.append(el('div', 'ib', 'Sherpa'));
  if (v.issuer) { const b = el('div', 'il'); b.append(el('b', null, v.issuer.razon_social || '')); a.append(b); if (v.issuer.rtn) a.append(el('div', 'il', `RTN ${v.issuer.rtn}`)); if (v.issuer.address) a.append(el('div', 'il', v.issuer.address)); }
  const n = el('div', 'in'); n.append(el('div', 'numl', v.kind)); if (v.number) n.append(el('div', 'num', v.number)); if (v.issued) n.append(el('div', 'il', v.issued));
  ih.append(a, n); inv.append(ih);
  if (v.fiscal) { const g = el('div', 'ig'); for (const [lab, val] of [['CAI', v.fiscal.cai], ['Rango autorizado', v.fiscal.range], ['Fecha límite de emisión', v.fiscal.fecha_limite]]) if (val) { const d = el('div'); d.append(el('span', 'ilab', lab), document.createTextNode(val)); g.append(d); } if (g.childNodes.length) inv.append(g); }
  const ic = el('div', 'ic'); ic.append(el('span', 'ilab', 'Cliente'), el('b', null, v.recipient.razon_social || '')); if (v.recipient.rtn) ic.append(el('span', 'r', `RTN ${v.recipient.rtn}`)); inv.append(ic);
  if (v.corrects) inv.append(el('div', 'words', v.corrects));
  const it = el('div', 'it'); for (const l of v.lines) it.append(ln(l.label, l.sub, l.value, '', null, 'ils')); it.append(ln('Subtotal', '', v.subtotal), ln('ISV 15 %', '', v.isv), ln('Total', '', v.total, 'total')); inv.append(it);
  const wd = el('div', 'words'); wd.append(el('b', null, 'Forma de pago:'), document.createTextNode(` ${v.payment}`)); inv.append(wd);
  const lg = el('div', 'ileg'); lg.append(el('b', null, 'Original: cliente · Copia: obligado tributario emisor'), document.createTextNode('La factura es beneficio de todos. Exíjala.')); inv.append(lg);
  box.append(inv);
  return box;
}

// a charged «Ajustes» row (frames 1 and 6): the sub-line, MK-6's accent deadline, the chip, the action, or the muted «Plazo … vencido»
function disputeLn(a, dr, onDispute, onView, onOrder = null) {
  const extra = document.createDocumentFragment();
  if (dr.sub || dr.due) { const s = el('span', 'ls', dr.sub); if (dr.due) { if (dr.sub) s.append(document.createTextNode(' · ')); s.append(el('span', 'due', dr.due)); } extra.append(s); }
  if (dr.closed) extra.append(el('span', 'ls', dr.closed));
  if (dr.chip || dr.action || onOrder) {
    const acts = el('div', 'acts');
    if (dr.chip) acts.append(chip(dr.chip.tone, dr.chip.text));
    if (dr.action === 'dispute' && onDispute) acts.append(act('Disputar cargo', onDispute));
    if (dr.action === 'view' && onView) acts.append(act('Ver disputa', onView));
    if (onOrder) acts.append(act('Ver pedido', onOrder));
    extra.append(acts);
  }
  return ln(a.label, '', a.value, a.neg ? 'neg' : a.pos ? 'pos' : '', extra);
}
function frameOrder() {   // MK-6 frame 6 — the Pagos order detail (Q-A): food (sale week only), «Ajustes», «Detalle» = Pago (+ Entregado: G2)
  const o = S.order.o; const b = S.branch; const body = S.order.body;
  const box = el('div');
  box.append(S.orderFrom === 'week' ? back(`Semana ${P.weekRow(S.week, now()).range}`, toWeek) : back(`Pedidos · ${b.name}`, () => go('orders')));
  const title = P.orderLabel(o.order_no) || 'Pedido';
  if (!body) {
    box.append(top(title));
    if (S.order.err) box.append(notice('cloud', 'No pudimos cargar el pedido', 'Revisá tu conexión e intentá de nuevo.', [retryBtn(() => openOrder(o))]));
    else { const s = el('div'); s.setAttribute('aria-busy', 'true'); for (let i = 0; i < 4; i++) { const r = el('div', 'skrow'); const k = el('span', 'sk'); k.style.width = '220px'; r.append(k); s.append(r); } box.append(s); }
    return box;
  }
  box.append(top(title, [b.name, Number.isSafeInteger(o.at) ? P.dayDate(o.at) : null].filter(Boolean).join(' · ')));
  const cols = el('div', 'cols'); const L = el('div', 'col'); const R = el('div', 'col');
  // advisor 12-08: a label is true — «Total de comida» only for the order's own sale; a refund week's negative food is the refund (in «Ajustes»)
  if (Number.isSafeInteger(body.food_cents) && body.food_cents > 0) L.append(card('Productos', null, ln('Total de comida', '', P.lempiras2(body.food_cents), 'total')));
  const adj = (Array.isArray(body.adjustments) ? body.adjustments : []).filter((a) => P.adjustmentRow(a, now()));
  if (adj.length) {
    const c = card('Ajustes');
    for (const raw of adj) {
      const a = P.adjustmentRow({ ...raw, order_no: null }, now());
      const range = rangeOfWeek(raw.week_id);
      const dr = raw.charge ? D.orderRow(raw.charge, { range, now: now() }) : null;
      if (!dr) { c.append(ln(a.label, range ? `Cargado en tu semana ${range}` : '', a.value, a.neg ? 'neg' : a.pos ? 'pos' : '')); continue; }
      const ctx = () => chargeCtx({ ...raw, order_no: body.order_no }, 'order', b.name);
      c.append(disputeLn(a, dr, () => openForm(ctx()), () => openView(ctx())));
    }
    L.append(c);
  }
  const pay = P.orderRow({ order_ref: o.order_ref, food_cents: 0, method: body.method });
  const det = [];
  if (pay && pay.method) det.push(ln('Pago', '', pay.method.text));
  if (Number.isSafeInteger(body.delivered_at)) det.push(ln('Entregado', '', `${P.dayDate(body.delivered_at)}, ${P.at12(body.delivered_at)}`));   // G2 (Q-A)
  if (det.length) R.append(card('Detalle', null, ...det));
  if (R.childNodes.length) cols.append(L, R); else { cols.classList.add('one'); cols.append(L); }
  box.append(cols);
  return box;
}
// «El pedido» (frames 2–4, MK-6): Pedido, Sucursal, Entregado (G2), Total del pedido (G4), Reembolsado, then the customer's reason (G1); a null fact draws nothing
function orderCard(ctx) {
  const f = D.orderFacts(S.dsp && S.dsp.order, ctx.chargeId);
  const c = card('El pedido');
  if (ctx.orderNo !== null) c.append(ln('Pedido', '', `#${ctx.orderNo}`));
  if (ctx.branch) c.append(ln('Sucursal', '', ctx.branch));
  if (f.delivered !== null) c.append(ln('Entregado', '', `${P.dayDate(f.delivered)}, ${P.at12(f.delivered)}`));
  if (f.total !== null) c.append(ln('Total del pedido', '', P.lempiras2(f.total)));
  c.append(ln('Reembolsado al cliente', '', P.lempiras2(Math.abs(ctx.amount))));
  const nophoto = el('p', 'pghelp dnophoto', D.NO_DELIVERY_PHOTO);
  if (f.reason === null) { c.append(nophoto); return c; }
  const r = el('div', 'dcust'); const q = el('p', 'dquote', f.reason); q.append(nophoto);
  r.append(el('span', 'dcap', 'Motivo del cliente, según lo registró Sherpa'), q); c.append(r);
  return c;
}
const backLabel = (ctx) => (ctx.origin === 'order' ? P.orderLabel(ctx.orderNo) || 'Pedido' : `Semana ${ctx.range}`);
const ordLbl = (ctx) => P.orderLabel(ctx.orderNo);
function frameForm() {   // MK-6 frame 2 (crop)
  const { ctx, form: f } = S.dsp;
  const box = el('div');
  box.append(back(backLabel(ctx), () => backTo(ctx)));
  box.append(top('Disputar cargo', [ctx.label, ordLbl(ctx), ctx.value].filter(Boolean).join(' · ')));
  const cols = el('div', 'cols'); const L = el('div', 'col'); const R = el('div', 'col');
  const fm = el('div', 'pgcard dform');
  const send = button('btn accent', 'Enviar disputa', () => submitDispute());
  const noteLbl = el('label', 'lbl note');
  const sync = () => {
    noteLbl.replaceChildren(document.createTextNode('Nota'));
    if (f.reason !== 'other') noteLbl.append(el('span', 'dopt', ' opcional'));
    send.disabled = f.busy || !!f.photoErr || !D.formCheck({ reason: f.reason, note: f.note, photo: f.photo }).ok;
  };
  // the choices sit in their own box: a label straight under .fld is the base's uppercase field caption
  const rs = el('div', 'fld'); const opts = el('div', 'dchoices'); rs.append(el('span', 'lbl', 'Tu motivo'), opts);
  for (const r of D.FORM_REASONS) {
    const lb = el('label', `optrow choice${f.reason === r.code ? ' sel' : ''}`);
    const i = el('input'); i.type = 'radio'; i.name = 'dreason'; i.value = r.code; i.checked = f.reason === r.code;
    i.addEventListener('change', () => { if (!i.checked) return; f.reason = r.code; for (const x of opts.querySelectorAll('label.choice')) x.classList.toggle('sel', x === lb); sync(); });
    lb.append(i, el('span', 'ogname', r.text)); opts.append(lb);
  }
  const nt = el('div', 'fld'); const ta = el('textarea'); ta.maxLength = D.NOTE_MAX; ta.rows = 4; ta.value = f.note; ta.id = 'dnote'; noteLbl.htmlFor = 'dnote';
  ta.placeholder = 'Contanos qué pasó. Por ejemplo, quién armó el pedido y cómo se revisó antes de salir.';
  ta.addEventListener('input', () => { f.note = ta.value; sync(); });
  nt.append(noteLbl, ta);
  const ph = el('div', 'fld'); const pl = el('span', 'lbl', 'Foto'); pl.append(el('span', 'dopt', ' opcional, una')); ph.append(pl);
  if (f.photo || f.photoErr) {   // #761-5: a refused pick keeps its row, so «Quitar» clears it (the note stays)
    const quitar = button('act', 'Quitar', () => { f.photo = null; f.photoErr = null; f.photoName = null; paint(); });
    quitar.disabled = f.busy;   // #761-1: the attempt's photo cannot change under it
    const row = el('div', 'phrow'); row.append(el('span', 'phname', f.photoName || 'Foto'), quitar);
    ph.append(row);
  } else {
    const add = el('label', 'btn addph'); const inp = el('input'); inp.type = 'file'; inp.accept = D.PHOTO_TYPES.join(',');
    inp.disabled = f.busy;   // #761-1
    inp.addEventListener('change', () => {
      const file = inp.files && inp.files[0]; if (!file) return;
      const bad = !D.PHOTO_TYPES.includes(file.type) ? 'La foto tiene que ser JPG o PNG.' : !(file.size >= 1 && file.size <= D.PHOTO_MAX) ? 'La foto puede pesar hasta 10 MB.' : null;
      f.photoErr = bad; f.photo = bad ? null : file; f.photoName = file.name || null; paint();
    });
    add.append(inp, document.createTextNode('Agregar una foto'));
    const hint = el('div', 'phrow'); hint.append(add, el('span', 'dhint', 'JPG o PNG')); ph.append(hint);
  }
  if (f.photoErr) ph.append(el('p', 'ferr', f.photoErr));
  const ex = el('ol', 'dexp'); for (const l of D.explanation(ctx.reviewBound)) ex.append(el('li', null, l));
  const err = f.err ? el('div', 'ferr', null) : null;
  if (err) { err.setAttribute('role', 'alert'); err.append(el('b', null, f.err[0])); if (f.err[1]) err.append(el('span', null, ` ${f.err[1]}`)); }
  const btns = el('div', 'dbtns'); btns.append(send, button('btn ghost', 'Cancelar', () => backTo(ctx)));
  fm.append(rs, nt, ph, ex); if (err) fm.append(err); fm.append(btns);
  sync();
  L.append(fm); S.dsp.card = orderCard(ctx); R.append(S.dsp.card);
  cols.append(L, R); box.append(cols);
  return box;
}
function frameDispute() {   // MK-6 frames 3, 4a–c (crop)
  const { ctx, mine, err } = S.dsp;
  const box = el('div');
  box.append(back(backLabel(ctx), () => backTo(ctx)));
  const title = `Disputa${ordLbl(ctx) ? ` · ${ordLbl(ctx)}` : ''}`;
  const lede = [ctx.label, ctx.value, ctx.range ? `Semana ${ctx.range}` : null].filter(Boolean).join(' · ');
  const sc = mine ? D.statusCard(mine, ctx.amount) : null;
  if (!sc) {
    box.append(top(title, lede));
    if (err || mine) box.append(notice('cloud', 'No pudimos cargar la disputa', 'Revisá tu conexión e intentá de nuevo.', [retryBtn(() => openView(ctx))]));
    else { const s = el('div'); s.setAttribute('aria-busy', 'true'); for (let i = 0; i < 4; i++) { const r = el('div', 'skrow'); const k = el('span', 'sk'); k.style.width = '220px'; r.append(k); s.append(r); } box.append(s); }
    return box;
  }
  box.append(top(title, lede, [chip(sc.chip.tone, sc.chip.text, true)]));
  const cols = el('div', 'cols'); const L = el('div', 'col'); const R = el('div', 'col');
  const st = el('div', 'pgcard dstat'); if (sc.title) st.append(el('b', 'dst', sc.title)); st.append(el('p', null, sc.body)); L.append(st);
  if (sc.decision) {
    const c = card(sc.decision.head); c.append(el('span', 'ls dby', sc.decision.by)); if (sc.decision.text) c.append(el('p', 'dtext', sc.decision.text)); L.append(c);
    if (sc.decision.head === 'Decisión de Sherpa') {   // the evidence Sherpa reviewed (a Sherpa decision only, never Vencida)
      const ul = el('ul', 'dev');
      const yours = `Tu motivo${mine.note ? ', nota' : ''}${mine.photo ? ' y foto' : ''}`;
      for (const t of ['Línea de tiempo del pedido', 'Mensajes del pedido', 'Motivo del cliente registrado por Sherpa', yours, D.NO_DELIVERY_PHOTO]) ul.append(el('li', null, t));
      L.append(card('Evidencia revisada', null, ul));
    }
  }
  const sent = card('Lo que enviaste');
  const thumb = mine.photo && typeof mine.photo.url === 'string' ? mine.photo.url : null;   // #761-3: getDisputeMine's signed thumb (CSP: disputes/ only)
  const sv = el('div', `dsent${thumb ? ' wph' : ''}`); const tx = el('div');
  if (sc.sent.reason) tx.append(el('p', 'dreason', sc.sent.reason));
  if (sc.sent.note) tx.append(el('p', 'dnote', sc.sent.note));
  if (sc.sent.line) tx.append(el('span', 'ls', sc.sent.line));
  sv.append(tx);
  if (thumb) { const im = el('img', 'dthumb'); im.src = thumb; im.alt = 'Foto adjunta'; sv.append(im); }
  sent.append(sv);
  L.append(sent);
  S.dsp.card = orderCard(ctx); R.append(S.dsp.card);
  cols.append(L, R); box.append(cols);
  return box;
}
function paint() {
  if (!S.host) return;
  if (!S.root) { S.root = el('div', 'pg'); }
  let f;
  if (S.access === null) f = frameChecking();
  else if (S.access.kind === 'denied') f = frameDenied();
  else if (S.access.kind !== 'ok') f = frameLoadError(() => loadAccess());   // #753 P1: a figure only after THIS mount's access said yes
  else if (!S.list) f = S.listErr ? frameLoadError(() => loadList()) : frameChecking();
  else if (S.page === 'held') f = frameHeld();
  else if (S.page === 'week') f = frameWeek();
  else if (S.page === 'orders') f = frameOrders();
  else if (S.page === 'factura') f = frameFactura();
  else if (S.page === 'order') f = frameOrder();
  else if (S.page === 'dform') f = frameForm();
  else if (S.page === 'dview') f = frameDispute();
  else f = frameList();
  S.root.replaceChildren(f);
  if (S.root.parentNode !== S.host) S.host.replaceChildren(S.root);
}

registerView({
  id: 'pagos',
  group: 'Negocio',
  label: 'Pagos',
  icon: NAV_ICON,
  // a display hint only (the server decides every read); a manager without the key still sees the item and gets frame 6 inside
  visible: (sel) => PAGOS_LIVE && !!sel && (sel.role === 'owner' || sel.role === 'manager'),
  mount(host, sel) { S.host = host; S.brandId = brandOf(sel); S.gen += 1; S.page = 'list'; paint(); loadAccess(); },
  // Codex #758: the shell applied another brand IN PLACE (no reload, no remount) ⇒ the access check again for it: the page shows the
  // check at once (no money), then binds that brand's payee through bindPayee
  reselect(sel) { const b = brandOf(sel); if (b === S.brandId) return; S.brandId = b; S.page = 'list'; loadAccess(); },
  unmount() { S.gen += 1; S.host = null; S.root = null; },
  canLeave: () => true,
});

export const _pagosState = S;   // test-only
