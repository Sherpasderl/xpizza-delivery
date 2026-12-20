// «Restaurantes» (G6-a; PLAN-portal-g6-sherpa-admin r1 §2.1–2.3 / 2.7 + r2 §4 + r3; mockup G6-a v5 QQRBFoS9, owner-approved 11-29) — the
// Sherpa-admin brand area: the list (frames 1–2), the stepped create (3–7), the brand detail (8), the activation card (9–12) and
// «Eliminar borrador» (13). Registered FIRST in the shell's admin-only 'Sherpa' group (before «Envío»), shown only to a platform
// admin — a DISPLAY hint: the server decides every request (5f's admin cores behind the shared platform_admins admit()).
//
// ⚠ DARK: RESTAURANTES_LIVE is false. 5f's admin cores (S1 reads, S4 create + invite, S5 activation + delete) are not deployed yet, so
// the nav entry never shows. ⛔ It stays false until 5f's S5b (adminDeleteDraftBrand) is FINAL (advisor 12-16): a create interrupted for good
// leaves a brand with no owner invite and no resend, and «Eliminar borrador» + create again is its only recovery. It is flipped in its own commit after every cell is re-pinned to 5f's REAL writers (advisor 12-02).
//
//   • Every decision is restaurantes-logic.js's (chips, hints, steps, bodies, outcomes, checklist, who · when). This file is the DOM.
//   • One write per user action. Create and delete carry ONE op_id each (minted when the builder / the confirm opens) and every
//     retry reuses it (create: a definitive refusal spends it and the next send gets a new one, restaurantes-logic.js createRefusal); a lost create answer re-sends the SAME request («No sabemos si se creó»), so a second brand can never appear.
//     Activation / deactivation bind to the generation the admin reviewed and are never re-sent blind: an unknown answer re-reads.
//   • The owner invite: the server sends no mail (r3 §2). The portal sends the sign-in link through invite-mail.js (the team-invite
//     path) and reports it with adminMarkOwnerInviteSent. A resend's `email` is used ONCE for that link and dropped (advisor 12-02):
//     never stored in S, the session cache or the DOM — the page shows email_masked only.
//   • The portal never computes readiness: it renders the server's checklist and the server re-checks at «Activar».
//   • «Nombre», «Configuración de plataforma», «Ubicación», «Agregar sucursal» and «Equipos» open G6-b / G6-c / G6-f screens that land
//     in the next commits (each its own Codex round); until then those entries are drawn and inert (the whole area is dark).
import { registerView, goto, requestNavRefresh } from './shell.js';
import { token } from './auth.js';
import { adminRaw } from './api.js';
import { sendInviteLink } from './invite-mail.js';
import { el, svg, button, skeleton } from './ops-dom.js';
import * as L from './restaurantes-logic.js';
import * as CL from './restaurantes-config-logic.js';
import { DAYS } from './branch-logic.js';
import { normalizeTime, HOUR_KEYS } from './branch-1b-logic.js';
// a DYNAMIC class value (a chip's tone, a button's variant): the token plus its page-prefixed twin. The G6 CSS styles only the
// prefixed names (portal-look grammar (d): a colour rule's last class is never shared with another page); literal class strings
// are written out in full instead, so portal-wiring's «applied ⇒ styled» scan still reads them
// a G6 element carries a bare class only from the shared-shell allowlist (advisor 12-04): every other style rides the rs-/rn- twin,
// so no other page's CSS can restyle G6. Pinned by the view test's leak guard.
const SHARED_OK = new Set(['btn', 'accent', 'ghost', 'danger', 'solid', 'sm', 'rbar', 'rb-dot', 'rb-sp', 'rb-t', 'show', 'toast', 'scrim', 'modal',
  'pill', 'open', 'closed', 'off', 'paused', 'step', 'stepb', 'val', 'skel']);
const pfx = (pages, cls) => (cls ? String(cls).split(/\s+/).filter(Boolean).flatMap((t) => [...(SHARED_OK.has(t) ? [t] : []), ...pages.map((p) => `${p}-${t}`)]).join(' ') : cls);

export const RESTAURANTES_LIVE = false;   // ⚠ dark until 5f's admin cores land and every cell is re-pinned to them

const CACHE = (uid) => `sherpa.portal.restaurantes.${uid}`;
const NAV_ICON = 'M3 9l1.5-5h15L21 9M3 9v11h18V9M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M9 20v-6h6v6';
const I = Object.freeze({
  chev: ['M9 6l6 6-6 6'], back: ['M15 5l-7 7 7 7'], lock: [{ tag: 'rect', x: 5, y: 11, width: 14, height: 10, rx: 2 }, 'M8 11V7a4 4 0 0 1 8 0v4'],
  check: ['M20 6L9 17l-5-5'], x: ['M6 6l12 12M18 6L6 18'], info: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'M12 11v5M12 8h.01'],
  plus: ['M12 5v14M5 12h14'], store: [NAV_ICON], mail: [{ tag: 'rect', x: 3, y: 5, width: 18, height: 14, rx: 2 }, 'M3 7l9 6 9-6'],
  tag: ['M20 12l-8 8-9-9V4h7l10 8z', { tag: 'circle', cx: 7.5, cy: 7.5, r: 1.5 }],
  cog: [{ tag: 'circle', cx: 12, cy: 12, r: 3 }, 'M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1'],
  alert: ['M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4M12 17h.01'],
  alertc: [{ tag: 'circle', cx: 12, cy: 12, r: 9 }, 'M12 8v5M12 16h.01'],
  clock: [{ tag: 'circle', cx: 12, cy: 12, r: 10 }, 'M12 6v6l4 2'],
  phone: [{ tag: 'rect', x: 7, y: 2, width: 10, height: 20, rx: 2 }, 'M12 18h.01'],
  link: ['M10 14a4 4 0 0 1 0-5.6l2.4-2.4a4 4 0 0 1 5.6 5.6L17 12.6', 'M14 10a4 4 0 0 1 0 5.6l-2.4 2.4a4 4 0 0 1-5.6-5.6L7 11.4'],
  bike: [{ tag: 'circle', cx: 6, cy: 17, r: 3 }, { tag: 'circle', cx: 18, cy: 17, r: 3 }, 'M6 17l4-8h5l3 8M10 9l-2-4h3'],
  tower: [{ tag: 'rect', x: 3, y: 4, width: 18, height: 12, rx: 2 }, 'M8 20h8M12 16v4'], power: ['M12 3v9', 'M6.3 6.3a8 8 0 1 0 11.4 0'], refresh: ['M21 12a9 9 0 1 1-3-6.7', 'M21 3v6h-6'],
});
const ic = (k) => svg(...I[k]);
const NB = ' ';
const COPY = Object.freeze({
  h1: 'Restaurantes', pill: 'Área de Sherpa', create: 'Crear restaurante', marcas: 'Marcas',
  lede: 'Cada marca de la plataforma, con sus sucursales y su estado. Desde acá creás un restaurante nuevo, invitás a su dueño y lo activás cuando esté listo.',
  cols: ['Restaurante', 'Estado', 'Sucursales', 'Siguiente paso'],
  emptyB: 'Todavía no hay restaurantes.', emptyS: 'Creá el primero: nombre de la marca, su primera sucursal y el dueño. Queda en borrador hasta que lo activés.',
  cLede: 'Cuatro pasos y una revisión. El restaurante se crea en borrador: no recibe pedidos hasta que lo activés.',
  unavailB: 'No pudimos cargar los restaurantes', unavailS: 'Revisá tu internet y volvé a intentar.', retry: 'Reintentar',
  partialB: 'No pudimos cargar todos los restaurantes',
  forbidden: 'No tenés acceso a esta sección.',
});

const S = {
  gen: 0, uid: null, host: null, root: null,
  page: 'list',                 // list | create | detail | correct | rename | config
  config: null,                 // { brandId, brandName, branches, at, mode: overview|wa|rt|init, draft, step, confirm, phase, refusal, fieldErr, toast }
  list: { status: 'idle', rows: null, foot: null },   // foot: { toast, who } after a delete (frame 13 phone)
  rename: null,                 // { brandId, targets, at, value, opId, phase, confirm, refusal, taken, status, staleNote }
  correct: null,                // «Corregir correo»: { brandId, brandName, ownerName, masked, rev, value, phase: null|sending, fieldErr, refusal, unsure }   (unsure: one had no answer ⇒ read before the next)
  create: null,                 // { draft, shownErr: Set(step), fieldErr: { field: code }, phase: null|sending|unknown|offline|held|conflict, refusal }
  detail: null,                 // { brandId, status, data, ready, ticked: Set, confirm, phase, refusal, banner, delRefusal, prevRows, inviteToast, inviteErr }
  dels: {},                     // brand_id → { body, name, inflight, held }: the delete request still waiting for its final answer — a cache of this tab's sessionStorage (restoreDels)
};
// a new generation makes every request in flight obsolete: a list page that was out dies with it, so its cursor is released here —
// the ONE place, for every path (remount, a restaurant, «Crear restaurante», leaving the list; codex #641/#646)
function bump() { S.gen += 1; if (S.list && S.list.more) S.list.more.busy = false; }
function snap() {
  const g = { gen: S.gen, uid: S.uid };
  g.alive = () => g.gen === S.gen && g.uid === S.uid && !!S.root;
  g.assertLive = () => { if (!g.alive()) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); };
  return g;
}
const store = {
  get(k) { try { const v = sessionStorage.getItem(k); return v === null ? null : JSON.parse(v); } catch (_) { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* not worth failing over */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch (_) { /* nothing to do */ } },
};
const opId = () => (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function' ? globalThis.crypto.randomUUID() : `op-${Date.now()}-${Math.random().toString(36).slice(2)}`);
async function call(fn, g, { params, body } = {}) {
  try { return await adminRaw(fn, { params, body, token, assertLive: g.assertLive }); } catch (e) { if (e && e.kind === 'obsolete') throw e; return { transport: true }; }
}
function revoke() {
  bump();
  if (S.uid) store.del(CACHE(S.uid));
  Object.assign(S, { page: 'list', list: { status: 'idle', rows: null, foot: null }, create: null, detail: null, correct: null, rename: null, config: null, dels: {} }); forgetDels(null);
  if (S.host) S.host.replaceChildren();
}
function forbid() {
  bump();
  if (S.uid) store.del(CACHE(S.uid));
  Object.assign(S, { page: 'list', list: { status: 'forbidden', rows: null, foot: null }, create: null, detail: null, correct: null, rename: null, config: null, dels: {} }); forgetDels(null);
  render();
}

// ── small builders (the mockup's .rs idiom; every value is a text node) ────────────────────────────────────────────────────────
function chip(c, big) { if (!c) return null; return el('span', `rs-chip ${pfx(['rs'], c.cls)}${big ? ' rs-big' : ''}`, c.label); }
function pillAdm() { const p = el('span', 'pill rs-pill rn-pill'); p.append(ic('lock'), document.createTextNode(COPY.pill)); return p; }
function who(text) { if (!text) return null; const w = el('span', 'rs-aud'); w.append(ic('clock'), el('span', null, text)); return w; }
function act(label, onClick, cls = 'act', iconKey = null) { const b = button(pfx(['rs'], cls), null, onClick); b.append(document.createTextNode(label)); if (iconKey) b.append(ic(iconKey)); return b; }
function btn(cls, label, onClick, iconKey) { const b = button(`btn rs-btn rn-btn ${pfx(['rs','rn'], cls)}`.trim(), null, onClick); if (iconKey) b.append(ic(iconKey)); b.append(document.createTextNode(label)); return b; }
function box(cls, iconKey, title, detail, actions) {
  const b = el('div', pfx(['rs'], cls)); b.append(iconKey === 'spin' ? el('span', 'rs-spin') : ic(iconKey));
  const t = el('div', 'rs-rb'); t.append(el('b', null, title)); if (detail) t.append(el('s', null, detail));
  if (actions && actions.length) { const a = el('div', 'rs-acts'); a.append(...actions); t.append(a); }
  b.append(t); return b;
}
// crop W4W2U8Jd draws two forms: frames B/C (lists) — the triangle, the actions BELOW the text; frame A (publish failed, `beside`) —
// alert-circle, the actions BESIDE the text (right at desktop, indented at their natural width on a phone). D2, advisor 12-06.
function refuseBox(title, detail, actions, beside = false) {
  const b = el('div', `rs-refuse${beside ? ' rs-beside' : ''}`); b.append(ic(beside ? 'alertc' : 'alert'));
  const s = el('span'); s.append(el('b', null, title), document.createTextNode(detail || '')); b.append(s);
  if (actions && actions.length) { const a = el('div', 'rs-acts'); a.append(...actions); (beside ? b : s).append(a); }
  return b;
}
function backLink(onClick, label = 'Restaurantes') { const b = button('rs-back', null, onClick); b.append(ic('back'), document.createTextNode(label)); return b; }
function card(title, hint, ...kids) {
  const c = el('div', 'rs-card'); const h = el('h3', null, title); if (hint !== null && hint !== undefined) h.append(el('span', 'rs-h3hint', hint));
  c.append(h, ...kids.filter(Boolean)); return c;
}

// ── render ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function render() {
  if (!S.root) return;
  const rs = el('div', 'rs');
  if (S.list.status === 'forbidden') rs.append(el('p', 'rs-lede', COPY.forbidden));
  else if (S.page === 'create') renderCreate(rs);
  else if (S.page === 'detail') renderDetail(rs);
  else if (S.page === 'correct') renderCorrect(rs);
  else if (S.page === 'config') renderConfig(rs);
  else if (S.page === 'rename') { const rn = el('div', 'rn'); renderRename(rn); S.root.replaceChildren(rn); return; }
  else renderList(rs);
  S.root.replaceChildren(rs);
}

// frames 1–2: the list
function headList(noAct) {
  const top = el('div', 'rs-top'); const left = el('div'); const h1 = el('h1', null, COPY.h1); h1.append(pillAdm());
  left.append(h1, el('p', 'rs-lede', COPY.lede)); top.append(left);
  if (!noAct) { const a = el('div', 'rs-topact'); a.append(btn('accent', COPY.create, openCreate, 'plus')); top.append(a); }
  return top;
}
function renderList(rs) {
  const st = S.list;
  if (st.status === 'loading' && !st.rows) { rs.append(headList(true), skeleton()); return; }
  if (!st.rows) { rs.append(headList(true), refuseBox(COPY.unavailB, COPY.unavailS, [btn('', COPY.retry, loadList, 'refresh')])); return; }
  const rows = st.rows;
  rs.append(headList(rows.length === 0));   // the empty card's button is the screen's ONE primary action (owner 11-29)
  const sect = el('div', 'rs-sect'); sect.append(el('h2', null, COPY.marcas), el('span', 'rs-cnt', st.complete === false ? '' : L.brandsCount(rows.length))); rs.append(sect);
  if (!rows.length) {
    const e = el('div', 'rs-empty'); e.append(ic('store'), el('b', null, COPY.emptyB), el('span', null, COPY.emptyS), btn('accent', COPY.create, openCreate, 'plus'));
    rs.append(e);
  } else {
    const qh = el('div', 'rs-qh'); for (const c of [...COPY.cols, '']) qh.append(el('span', null, c)); rs.append(qh);
    for (const r of rows) rs.append(rowEl(r));
    if (st.more && !st.more.busy) rs.append(refuseBox(COPY.partialB, COPY.unavailS, [btn('', COPY.retry, loadList, 'refresh')]));   // codex #637-3: below the rows
    const lg = el('p', 'rs-legend', 'Estados: ');
    L.LEGEND.forEach(([name, what], i) => lg.append(...(i ? [document.createTextNode(' · ')] : []), el('b', null, name), document.createTextNode(` ${what}`)));
    rs.append(lg);
  }
  if (st.foot) { const f = el('div', 'rs-listfoot'); const t = el('div', 'toast rs-toast'); t.append(ic('check'), document.createTextNode(st.foot.toast)); f.append(t); const w = who(st.foot.who); if (w) f.append(w); rs.append(f); }
}
function rowEl(r) {
  if (r.invalid) {   // undrawn; advisor-ruled 12-02: a plain row, the brand id, no chip, never clickable
    const q = el('div', 'rs-q invalid'); q.append(el('span', 'rs-who rs-mono', r.brand_id), el('span', 'rs-st'), el('span', 'rs-n', ''), el('span', 'rs-hint', L.INVALID_HINT), el('span', 'rs-meta', L.INVALID_HINT), el('span', 'rs-cv'));
    return q;
  }
  const q = button('rs-q', null, () => openDetail(r.brand_id));
  const n = L.listCount(r); const hint = L.listHint(r);
  const stc = el('span', 'rs-st'); const c = chip(L.chipOf(r.chip)); if (c) stc.append(c);
  const cv = el('span', 'rs-cv'); cv.append(ic('chev'));
  q.append(el('span', 'rs-who', r.name), stc, el('span', 'rs-n', n), el('span', `rs-hint ${hint.ok ? ' rs-ok' : ''}`, hint.text), el('span', `rs-meta ${hint.ok ? ' rs-ok' : ''}`, `${n} · ${hint.text}`), cv);
  return q;
}
// codex #637-4: later rows go INTO the drawn list (before the legend) — the rows already there are never rebuilt, so focus stays.
// false ⇒ the list is not on screen as drawn (another page, or no row yet): the caller renders instead.
function appendRows(rows, done) {
  const rs = S.root && S.page === 'list' ? S.root.querySelector('.rs') : null;   // a forbid() bumps the generation: loadList never gets here
  const lg = rs && rs.querySelector(':scope > .rs-legend'); if (!lg || rs.querySelector(':scope > .rs-refuse')) return false;
  for (const r of rows) lg.before(rowEl(r));
  if (done) { const cnt = rs.querySelector('.rs-sect .rs-cnt'); if (cnt) cnt.textContent = L.brandsCount(S.list.rows.length); }
  return true;
}
const sameRows = (a, b) => a.length <= b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
// S1 answers ≤ 50 brands a page plus `next` (codex #635-4): every page is read in order. A first load shows page 1 at once and
// appends the rest in place; a cached list is replaced once the last page is in (appended in place when the cache is a prefix of it).
// S1 sends no brand total, so the header count is drawn only for a complete list — never a partial number. A failed continuation
// keeps its cursor: the box under the rows, and «Reintentar» resumes there (codex #637-3). An incomplete list ALWAYS carries its cursor
// (`more`, busy while a page is out) until the last page is applied — a page left mid-read resumes there on return (codex #641).
async function loadList() {
  const st = S.list;
  if (st.more && st.more.busy) return;   // a page is already out for this list
  const g = snap();
  const resume = st.more ? st.more.after : null;
  const live = !st.rows || resume !== null;   // the rows on screen are this read's own pages, not a cached copy
  if (!st.rows) { st.status = 'loading'; render(); } else if (resume !== null) { st.more.busy = true; render(); }   // the box steps aside; the cursor stays
  const acc = resume !== null ? st.rows.slice() : []; let after = resume;
  for (let n = 0; n < 1000; n++) {
    let res; try { res = await call('adminListBrands', g, { body: after === null ? {} : { after } }); } catch (_) { return; }
    if (!g.alive()) return;
    const k = L.classify(res);
    if (k.kind === 'forbidden') { forbid(); return; }
    const page = k.kind === 'committed' ? L.parseListPage(k.body) : null;
    if (!page) {
      if (!S.list.rows) S.list.status = 'unavailable';
      else if (live && after !== null) { S.list.more = { after, busy: false }; S.list.complete = false; }   // the cursor is kept
      render(); return;   // a failed revalidation of a cached list keeps what was shown
    }
    const was = S.list.rows; acc.push(...page.rows);
    const done = !(page.next && page.next !== after);
    if (!done) after = page.next;
    if (!live && !done) continue;   // a cached list stays as it is until the last page is in
    const add = live && was ? page.rows : (!live && sameRows(was, acc) ? acc.slice(was.length) : null);
    S.list.rows = acc.slice(); S.list.status = 'ready'; S.list.complete = done; S.list.more = done ? null : { after, busy: true };
    if (done && S.uid) store.set(CACHE(S.uid), { rows: acc });
    if (!(add && appendRows(add, done))) render();
    if (done) return;
  }
}

// frames 3–7: the stepped create
function openCreate() {
  bump();
  S.create = { draft: L.newCreateDraft(opId()), shownErr: new Set(), fieldErr: {}, phase: null, refusal: null };
  S.page = 'create'; S.list.foot = null; render();
}
function headCreate() {
  const top = el('div', 'rs-top'); const left = el('div'); const h1 = el('h1', null, COPY.create); h1.append(pillAdm());
  left.append(h1, el('p', 'rs-lede', COPY.cLede)); top.append(left);
  return [backLink(leaveCreate), top];
}
// codex #917: the ONE rule for a create with no definitive answer yet. Its request and op_id are the only way to finish it (the brand may
// exist without its owner invite), so every way out asks this: «Restaurantes», canLeave / pending (brand switch, self-update), the tab's close
const UNRESOLVED = new Set(['sending', 'unknown', 'held', 'offline']);
const unresolvedCreate = () => !!S.create && UNRESOLVED.has(S.create.phase);
function leaveCreate() {
  if (unresolvedCreate()) { S.root.querySelector('.rs-cards').lastElementChild.scrollIntoView({ block: 'center' }); return; }   // to the unfinished create: nothing is sent
  bump(); S.create = null; S.page = 'list'; render(); loadList();
}
function steps(cur) {
  const d = el('div', 'rs-steps');
  L.STEPS.forEach((s, i) => { const k = i + 1; const st = el('div', `rs-step ${k < cur ? 'rs-done' : k === cur ? 'rs-on' : ''}`.trim()); const num = el('span', k < cur ? 'rs-num rs-numdone' : k === cur ? 'rs-num rs-numon' : 'rs-num'); if (k < cur) num.append(ic('check')); else num.textContent = String(k); st.append(num, el('span', null, s)); d.append(st); });
  const c = el('div', 'rs-stepc'); const sl = el('div', 'rs-sl'); const p = el('span'); p.append(document.createTextNode('Paso '), el('b', null, `${cur} de 4`)); sl.append(p, el('b', null, L.STEPS[cur - 1]));
  const bar = el('div', 'rs-bar'); const fill = el('i'); fill.style.width = `${cur * 25}%`; bar.append(fill); c.append(sl, bar);
  return [d, c];
}
function field(label, input, note, err, opts = {}) {
  const f = el('div', 'rs-fld'); const lab = el('label', null, label); if (opts.req) lab.append(document.createTextNode(' '), el('span', 'rs-req', opts.req));
  const inner = input.tagName === 'INPUT' ? input : input.querySelector && input.querySelector('input'); if (inner && inner.id) lab.htmlFor = inner.id;
  f.append(lab, input);
  if (err) { const e = el('span', 'rs-ferr'); e.append(ic('alert'), el('span', null, err)); f.append(e); }
  else if (note) f.append(el('span', 'rs-fnote', note));
  return f;
}
function textInput(id, value, onInput, { bad, pre, type = 'text', autocomplete = 'off' } = {}) {
  const wrap = el('div', `rs-inp ${bad ? ' rs-bad' : ''}`);
  if (pre) wrap.append(el('span', 'rs-pre', pre));
  const i = el('input'); i.id = id; i.type = type; i.value = value; i.autocomplete = autocomplete; i.spellcheck = false;
  i.addEventListener('input', () => onInput(i.value));
  wrap.append(i); wrap.id = `${id}-w`; return wrap;
}
function errOf(step, key) {
  const c = S.create; const fe = c.fieldErr[key];
  if (fe) return typeof L.FIELD_COPY[fe] === 'string' ? L.FIELD_COPY[fe] : null;
  if (!c.shownErr.has(step)) return null;
  const e = L.stepErrors(c.draft, step)[key];
  return e && typeof L.FIELD_COPY[e] === 'string' ? L.FIELD_COPY[e] : null;
}
function edit(patch, clearField) { const c = S.create; c.draft = L.editCreate(c.draft, patch); if (clearField) delete c.fieldErr[clearField]; }
function ffoot(help, isFirst, nextLabel, onNext) {
  const f = el('div', 'rs-ffoot'); f.append(el('span', 'rs-help', help));
  const a = el('div', 'rs-acts'); a.append(btn('ghost', isFirst ? 'Cancelar' : 'Volver', isFirst ? leaveCreate : () => goStep(S.create.draft.step - 1)), btn('accent', nextLabel, onNext));
  f.append(a); return f;
}
function goStep(n) { const c = S.create; c.draft = L.editCreate(c.draft, { step: n }); render(); }
function next() {
  const c = S.create; const s = c.draft.step;
  if (!L.stepOk(c.draft, s)) { c.shownErr.add(s); render(); const bad = S.root && S.root.querySelector('.rs-inp.rs-bad input'); if (bad) bad.focus(); return; }
  goStep(s + 1);
}
function renderCreate(rs) {
  const c = S.create; const d = c.draft;
  rs.append(...headCreate(), ...steps(d.step));
  const cards = el('div', 'rs-cards');
  if (d.step === 1) {
    const form = el('div', 'rs-form');
    const ro = el('div', 'rs-inp rs-ro'); ro.append(ic('lock'), el('span', 'rs-ph', 'Se asigna al crear, a partir del nombre'));
    form.append(field('Nombre del restaurante', textInput('rs-name', d.name, (v) => edit({ name: v }, 'name'), { bad: !!errOf(1, 'name') }),
      'Así lo ven los clientes en la app, el repartidor y la Central. Lo podés cambiar después desde «Nombre».', errOf(1, 'name')),
    field('Identificador', ro, null, null, { req: '(lo asigna Sherpa)' }),
    ffoot('Si el nombre ya existe en la plataforma, te lo decimos al crear.', true, 'Continuar', next));
    cards.append(card('Marca', null, form));
  } else if (d.step === 2) {
    const two = el('div', 'rs-two');
    const form = el('div', 'rs-form');
    const stepper = el('div', 'rs-stepper');
    stepper.append(button(null, '−', () => { edit({ branch: { prep: L.stepPrep(d.branch.prep, -1) } }); render(); }, { aria: 'Menos minutos' }),
      el('b', null, `${d.branch.prep}${NB}min`), button(null, '+', () => { edit({ branch: { prep: L.stepPrep(d.branch.prep, 1) } }); render(); }, { aria: 'Más minutos' }));
    form.append(field('Nombre de la sucursal', textInput('rs-bname', d.branch.name, (v) => edit({ branch: { name: v } }), { bad: !!errOf(2, 'branchName') }), 'Corto, como lo dice la gente: «Centro», «Col. Trejo».', errOf(2, 'branchName')),
      field('Teléfono de la sucursal', textInput('rs-phone', d.branch.phone, (v) => edit({ branch: { phone: v } }, 'phone'), { bad: !!errOf(2, 'phone'), pre: '+504', type: 'tel' }), '8 dígitos de Honduras. Lo ve la Central y el repartidor si necesita llamar.', errOf(2, 'phone')),
      field('Tiempo de preparación', stepper, 'El tiempo normal desde que entra el pedido hasta que está listo. El restaurante lo ajusta después en Sucursales.'));
    two.append(card('Primera sucursal', null, form), card('Horario', 'hora local', hoursEditor(d), el('span', 'rs-fnote', 'La ubicación y la zona de entrega las definís vos después, desde «Ubicación» en la sucursal.')));
    cards.append(two, (() => { const k = el('div', 'rs-card'); k.append(ffoot('Todo esto lo puede cambiar el restaurante después en Sucursales, salvo la ubicación y la zona.', false, 'Continuar', next)); return k; })());
  } else if (d.step === 3) {
    const form = el('div', 'rs-form');
    form.append(field('Nombre', textInput('rs-oname', d.owner.name, (v) => edit({ owner: { name: v } }), { bad: !!errOf(3, 'ownerName'), autocomplete: 'off' }), null, errOf(3, 'ownerName')),
      field('Correo', textInput('rs-email', d.owner.email, (v) => edit({ owner: { email: v } }, 'email'), { bad: !!errOf(3, 'email'), type: 'email' }),
        'Sherpa le envía una invitación a este correo. Será dueño del restaurante cuando la acepte con ese mismo correo verificado; hasta entonces el restaurante no tiene equipo.', errOf(3, 'email')),
      ffoot('Podés reenviar la invitación después desde la página del restaurante.', false, 'Continuar', next));
    cards.append(card('Dueño', null, form));
  } else {
    cards.append(...reviewCards(d), confirmCreate(d));
  }
  rs.append(cards);
}
function hoursEditor(d) {
  const h = el('div', 'rs-hours');
  const hours = d.branch.hours || {};
  const err = S.create.shownErr.has(2) ? L.stepErrors(d, 2).hours : null;
  for (const [key, label] of DAYS) {
    const v = hours[key]; const closed = v && v.open === false; const open = v && v.open === true;
    const bad = !!(err && err.days.includes(key));
    const row = el('div', `rs-hr ${closed ? ' closed rs-closed' : ''}`);
    const t = (k) => { const w = el('span', `rs-inp ${bad ? ' rs-bad' : ''}`); const i = el('input'); i.type = 'text'; i.inputMode = 'numeric'; i.placeholder = 'HH:MM'; i.value = open ? v[k] : ''; i.disabled = closed; i.setAttribute('aria-label', `${label} ${k === 'start' ? 'abre' : 'cierra'}`);
      i.addEventListener('change', () => { const cur = (S.create.draft.branch.hours || {})[key]; const base = cur && cur.open === true ? cur : { open: true, start: '', end: '' }; edit({ branch: { hours: { ...S.create.draft.branch.hours, [key]: { ...base, [k]: normalizeTime(i.value) } } } }); render(); });
      w.append(i); return w; };
    const cb = button(`rs-cb ${closed ? ' rs-on' : ''}`, null, () => { const hs = { ...S.create.draft.branch.hours }; hs[key] = closed ? { open: true, start: '', end: '' } : { open: false }; edit({ branch: { hours: hs } }); render(); });
    const box2 = el('i'); if (closed) box2.append(ic('check')); cb.append(box2, document.createTextNode('Cerrado')); cb.setAttribute('aria-pressed', String(!!closed));
    row.append(el('span', 'rs-d', L.DAY_SHORT[key]), t('start'), el('span', 'rs-to', '–'), t('end'), cb);
    h.append(row);
    if (bad && err.kind === 'order' && open && v.start && v.end && v.start >= v.end) { const e = el('span', 'rs-ferr'); e.append(ic('alert'), el('span', null, L.FIELD_COPY.hours_order(L.DAY_SHORT[key]))); h.append(e); }
  }
  if (err && err.kind === 'missing') { const e = el('span', 'rs-ferr'); e.append(ic('alert'), el('span', null, L.FIELD_COPY.hours_missing)); h.append(e); }
  else if (S.create.fieldErr.hours) { const e = el('span', 'rs-ferr'); e.append(ic('alert'), el('span', null, L.FIELD_COPY.hours_missing)); h.append(e); }
  return h;
}
// the schedule: each run («vie–sáb 11:00 a. m. – 11:00 p. m.») moves to the next line whole (16b); the text reads exactly as hoursSummary
function runsOf(text) { const f = document.createDocumentFragment(); const runs = text.split(' · '); runs.forEach((r, i) => { if (i) f.append(document.createTextNode(' ')); f.append(el('span', 'rs-run', i < runs.length - 1 ? `${r} ·` : r)); }); return f; }
function drow(k, v, mono) { const r = el('div', 'rs-drow'); r.append(el('span', 'rs-k', k), el('span', `rs-v ${mono ? 'rs-mono' : ''}`, v)); return r; }
function hoursRow(text) { const r = drow('Horario', ''); r.lastChild.append(runsOf(text)); return r; }
function reviewCards(d) {
  const editBtn = (step) => act('Editar', () => goStep(step), 'act q2');
  const mk = (title, step, rows) => { const c = el('div', 'rs-card'); const h = el('h3', null, title); const hint = el('span', 'rs-h3hint'); if (!S.create.phase) hint.append(editBtn(step)); h.append(hint);   // a send with no result yet freezes its request: an edited one must never go out under its op_id
    const dr = el('div', 'rs-drows'); dr.append(...rows); c.append(h, dr); return c; };
  const two = el('div', 'rs-two');
  two.append(mk('Marca', 1, [drow('Nombre', d.name.trim()), drow('Identificador', 'Lo asigna Sherpa al crear', true)]),
    mk('Dueño', 3, [drow('Nombre', d.owner.name.trim()), drow('Correo', d.owner.email.trim()), drow('Invitación', 'Se envía al crear')]));
  const body = L.createBody(d);
  return [two, mk('Primera sucursal', 2, [drow('Nombre', body.first_branch.location_name), drow('Teléfono', body.first_branch.phone.replace(/^\+504(\d{4})(\d{4})$/, `+504${NB}$1-$2`)),
    drow('Preparación', `${body.first_branch.prep_default_min}${NB}min`), hoursRow(L.hoursSummary(body.first_branch.hours)), drow('Ubicación y zona', 'Las definís después, desde «Ubicación»')])];
}
function confirmCreate(d) {
  const c = S.create; const k = el('div', 'rs-card');
  if (c.phase === 'unknown') { k.append(box('result sky', 'spin', 'No sabemos si se creó. Revisando…', `Se perdió la conexión justo al crear. Estamos comprobando con Sherpa si ${d.name.trim()} quedó creado. No vamos a crear otro.`)); return k; }
  if (c.phase === 'offline') { k.append(box('result neu', 'info', 'Seguimos sin conexión', 'Tus datos siguen acá. Volvé a intentar cuando tengás internet: usamos la misma solicitud, así que no se crea dos veces.', [btn('', 'Reintentar', () => submitCreate(true), 'refresh')])); return k; }
  // the server answered but the create has no result yet (a 503, audit_voided, brand_busy…): the same request again (advisor 12-15)
  if (c.phase === 'held') { k.append(box('result neu', 'info', 'No se pudo completar.', 'Tus datos siguen acá. Volvé a intentar en un momento; no se va a crear dos veces.', [btn('', 'Reintentar', () => submitCreate(true), 'refresh')])); return k; }
  if (c.phase === 'conflict') { k.append(box('result neu', 'info', 'Esta solicitud ya se había enviado con otros datos.', 'Puede que el restaurante ya se haya creado. Buscalo en la lista antes de crear otro.', [btn('', 'Volver a la lista', leaveCreate)])); return k; }
  if (c.refusal) { const [t, s] = L.refusalCopy(c.refusal); k.append(refuseBox(t, s)); }
  const conf = el('div', 'rs-confirm'); const p = el('p'); p.append(el('b', null, `Vas a crear ${d.name.trim()}`), document.createTextNode(` con la sucursal ${d.branch.name.trim()} en borrador y a invitar a ${d.owner.name.trim()} como dueño por correo. No recibe pedidos hasta que lo activés.`));
  const a = el('div', 'rs-acts'); const go = btn('accent', COPY.create, () => submitCreate(false), 'check'); go.disabled = c.phase === 'sending';
  const back = btn('ghost', 'Volver', () => goStep(3)); back.disabled = c.phase === 'sending';
  a.append(back, go); conf.append(p, a); k.append(conf);
  return k;
}
// One create = one request under one op_id. `isRetry` re-sends it: «Reintentar», or the page coming back to a create it left mid-send.
async function submitCreate(isRetry) {
  const c = S.create; if (!c || (c.phase === 'sending' && !isRetry)) return;
  const lost = c.phase === 'unknown' || c.phase === 'offline';   // an answer was lost on the way: «ya estaba creado» is the honest success
  c.phase = lost ? 'unknown' : 'sending'; c.refusal = null; render();
  const g = snap(); let answered = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res; try { res = await call('adminCreateBrand', g, { body: L.createBody(c.draft) }); } catch (_) { return; }
    if (!g.alive()) return;
    const k = L.classify(res); answered = Number.isInteger(res && res.status);
    if (k.kind === 'retry') continue;                               // audit_voided: this attempt wrote nothing; the same request again
    if (k.kind === 'forbidden') { forbid(); return; }
    if (k.kind === 'committed' || k.kind === 'deferred') {
      const r = L.createResult(k.body);
      if (!r) continue;                                             // a 200 without the ids proves nothing: the same request again
      await afterCreate(r, c.draft, g, c.phase === 'unknown');
      return;
    }
    if (k.kind === 'refused') {
      const what = L.createRefusal(k.code, res.status);
      if (L.SPENT.includes(k.code)) c.draft = L.renewOp(c.draft, opId());   // nothing was created and that op_id is used up
      if (what === 'renew' && attempt < 2) { c.phase = 'sending'; continue; }
      if (what === 'held' || what === 'conflict') { c.phase = what; render(); return; }
      c.phase = null;
      const f = L.refusalField(k.code);
      if (f) { c.fieldErr = { [f.field]: k.code === 'bad_hours' ? 'hours_missing' : k.code }; c.draft = L.editCreate(c.draft, { step: f.step }); }
      else c.refusal = k.code;
      render(); return;
    }
    // no result: the server may have created it — the SAME request again (its op_id answers the same brand), never a new one
    if (!answered) { c.phase = 'unknown'; render(); }
  }
  c.phase = answered ? 'held' : 'offline'; render();
}
// the invite link (r3 §2): sent from the admin's session with the create's invite id, then reported. A failed send is a created brand
// whose invite status is «failed» (frame 6 crop C), never a failed create.
// The one place a link is mailed (create, resend, correction), so the one place it is checked (Codex #923 P2-2): the invite is read again
// first — a superseded link is never mailed, an unreadable one neither — and a stale mark means it moved while the mail was leaving.
// → 'sent' | 'failed' | 'changed' | null (the page is gone)
async function sendAndMark(brandId, invite, email, g) {
  let res; try { res = await call('adminGetBrand', g, { body: { brand_id: brandId } }); } catch (_) { return null; }
  if (!g.alive()) return null;   // left or signed out during the read: an obsolete page never mails (Codex #924); every later call asserts it itself
  const k = L.classify(res); const now = k.kind === 'committed' ? L.parseDetail(k.body) : null;
  if (now && (!L.canResend(now.ownerInvite) || now.ownerInvite.invite_rev !== invite.inviteRev)) return 'changed';
  let sent = false;
  if (now) try { await sendInviteLink(email, invite.inviteId); sent = true; } catch (_) { sent = false; }
  let mark = null; try { mark = L.classify(await call('adminMarkOwnerInviteSent', g, { body: { brand_id: brandId, invite_rev: invite.inviteRev, ok: sent } })); } catch (_) { /* the detail read shows the server's status */ }
  if (mark && mark.kind === 'refused' && (mark.code === 'stale' || mark.code === 'already_accepted')) return 'changed';
  return sent ? 'sent' : 'failed';
}
const CHANGED = { kind: 'inviteRefused', code: 'stale' };   // «Algo cambió mientras revisabas.» on the detail, which shows the invite as it is
async function afterCreate(r, draft, g, wasUnknown) {
  // the create's own invite is revision 1: a replay answering a later one is an invite already reported, resent or re-addressed — not ours to mail
  const out = !r.invite ? null : r.invite.inviteRev !== 1 ? 'changed' : await sendAndMark(r.brandId, r.invite, draft.owner.email.trim(), g);
  if (!g.alive()) return;
  // no invite in the answer ⇒ the owner already accepted it (a late replay): there was nothing to send, and nothing failed
  const banner = out === 'changed' ? CHANGED : { kind: out === 'failed' ? 'inviteFailed' : wasUnknown ? 'resolved' : 'created', name: draft.name.trim(), branch: draft.branch.name.trim(), owner: draft.owner.name.trim() };
  S.create = null;
  openDetail(r.brandId, banner);
}

// frames 7–13: the brand detail
function openDetail(brandId, banner = null) {
  bump();
  S.detail = { brandId, status: 'loading', data: null, ready: null, ticked: new Set(), confirm: null, phase: null, refusal: null, banner, delRefusal: null, changed: new Set(), inviteToast: null, inviteErr: false };
  S.page = 'detail'; S.list.foot = null; render(); loadDetail();
}
function leaveDetail() { bump(); S.detail = null; S.page = 'list'; render(); loadList(); }
async function loadDetail({ keepRefusal = false, prevRows = null } = {}) {   // prevRows: the list as reviewed, to mark what turned
  const d = S.detail; if (!d) return;
  const g = snap();
  let res; try { res = await call('adminGetBrand', g, { body: { brand_id: d.brandId } }); } catch (_) { return; }
  if (!g.alive() || S.detail !== d) return;
  const k = L.classify(res);
  if (k.kind === 'forbidden') { forbid(); return; }
  if (k.kind === 'refused' && k.code === 'not_found') { dropDel(S.uid, d.brandId); leaveDetail(); return; }   // gone: a kept delete of it is over (Codex #939-1)
  // any other definitive refusal of the read (5f #610 fold: 409 brand_too_large, a >100-branch brand) ⇒ the family copy, no retry
  // (advisor 12-03: no new copy, 6c — practically unreachable)
  if (k.kind === 'refused' && !d.data) { d.status = 'refused'; d.readRefusal = k.code; render(); return; }
  const data = k.kind === 'committed' ? L.parseDetail(k.body) : null;
  if (!data) { if (!d.data) d.status = 'unavailable'; render(); return; }
  d.data = data; d.status = 'ready'; if (!keepRefusal) d.refusal = null;
  for (const b of data.branches) if (founding(b)) d.ticked.add(b.rid);   // «Primera sucursal · siempre incluida»: always in the open set
  if (!d.ticked.size) { const o = data.branches.filter(openable); if (o.length === 1) d.ticked.add(o[0].rid); }
  render();
  if (data.brand.chip !== 'active') loadReadiness(prevRows);
}
// codex #635-5: S1 sorts branches by rid, so array order says nothing about which branch came first. The founding branch is the
// server's is_founding (5f S2: the brand record's founding_rid, until the first activation) — locked and ticked (frames 9/10/12) once
// it can open; a brand with exactly ONE openable branch has it pre-ticked (nothing to choose).
const openable = (b) => b.lifecycle === 'staged' || b.lifecycle === 'inactive' || b.lifecycle === 'active';
const founding = (b) => b.is_founding === true && openable(b);
async function loadReadiness(prevRows = null) {
  const d = S.detail; if (!d || !d.data) return;
  const g = snap();
  const open = L.openSet([...d.ticked]);
  if (!open.length) { d.ready = null; d.readyFailed = false; d.changed = new Set(); render(); return; }   // nothing chosen yet: nothing to check
  let res; try { res = await call('adminGetReadiness', g, { body: { brand_id: d.brandId, open, expected_generation: d.data.brand.generation } }); } catch (_) { return; }
  if (!g.alive() || S.detail !== d) return;
  const k = L.classify(res);
  if (k.kind === 'forbidden') { forbid(); return; }
  if (k.kind === 'refused' && (k.code === 'stale' || k.code === 'brand_already_on')) { loadDetail(); return; }
  const parsed = k.kind === 'committed' ? L.parseReadiness(k.body) : null;
  d.ready = parsed ? { ...parsed, open } : null; d.readyFailed = !parsed;
  d.changed = prevRows ? changedKeys(prevRows, parsed) : new Set();
  render();
}
function changedKeys(prev, parsed) {   // frame 12: the item that turned since the admin reviewed is marked
  const out = new Set(); if (!parsed) return out;
  for (const [k, ok] of rowsMap(parsed)) if (prev.get(k) === true && !ok) out.add(k);
  return out;
}
function rowsMap(ready) {
  const m = new Map(); if (!ready) return m;
  for (const b of ready.branches) for (const it of b.items) m.set(`${b.rid}/${it.key}`, it.ok === true);
  for (const c of ready.closing) m.set(`${c.rid}/closing`, c.ok === true);
  return m;
}
function headDetail(data) {
  const top = el('div', 'rs-top'); const left = el('div'); const h1 = el('h1', null, data.brand.name); const c = chip(L.chipOf(data.brand.chip), true); if (c) h1.append(c);
  const lede = el('p', 'rs-lede'); lede.append(document.createTextNode('Identificador '), el('span', 'rs-mono', data.brand.brand_id || S.detail.brandId), document.createTextNode(' · asignado por Sherpa al crear.'));
  left.append(h1, lede); top.append(left);
  return [backLink(leaveDetail), top];
}
function renderDetail(rs) {
  const d = S.detail;
  if (!d.data) {
    rs.append(backLink(leaveDetail));
    if (d.status === 'loading') rs.append(skeleton());
    else if (d.status === 'refused') { const [t, x] = L.refusalCopy(d.readRefusal); rs.append(refuseBox(t, x)); }
    else rs.append(refuseBox(COPY.unavailB, COPY.unavailS, [btn('', COPY.retry, () => loadDetail(), 'refresh')]));
    return;
  }
  const data = d.data;
  rs.append(...headDetail(data));
  const cards = el('div', 'rs-cards');
  if (d.banner && d.banner.kind === 'corrected') { const t = el('div', 'toast rs-toast'); t.append(ic('check'), document.createTextNode(`Invitación enviada a ${d.banner.to}`)); rs.append(t); }
  else if (d.banner) cards.append(bannerOf(d.banner));
  const active = data.brand.chip === 'active';
  const two = el('div', 'rs-two'); two.append(cardBranches(data), cardOwner(data));
  const entries = el('div', 'rs-two');
  entries.append(entry('tag', 'Nombre', `${data.brand.name} · cambiar el nombre de la marca o de una sucursal`, openRename), entry('cog', 'Configuración de plataforma', 'Recompensas, copia de WhatsApp, tiempo de listo', openConfig));
  if (active) cards.append(cardState(data), two, entries);
  else cards.append(two, entries, data.brand.chip === 'off' ? cardOff(data) : cardActivate(data));
  rs.append(cards);
  if (L.canDeleteDraft(data.brand)) rs.append(pfootDelete(data));
}
const inviteActs = () => [btn('accent', 'Reenviar invitación', resend, 'mail'), btn('ghost', 'Corregir correo', openCorrect)];   // crop C
function bannerOf(b) {
  const whoTxt = S.detail && S.detail.data ? L.whoLine(S.detail.data.lastChange) : null;
  if (b.kind === 'inviteFailed') {
    const n = box('result neu', 'info', 'Restaurante creado, pero la invitación no salió', `${b.name} ya existe en borrador. No pudimos enviar el correo de invitación. Revisá la dirección y reenviá; no se creó nada dos veces.`, inviteActs());
    const w = who(whoTxt); if (w) n.querySelector('.rs-rb').append(w); return n;
  }
  if (b.kind === 'correctedFailed') return box('result neu', 'info', 'Correo corregido, pero la invitación no salió', 'Ya guardamos el correo nuevo. Volvé a enviar la invitación.', inviteActs());
  if (b.kind === 'inviteRefused') { const [t, x] = L.refusalCopy(b.code); return refuseBox(t, x); }
  if (b.kind === 'resolved') return box('result', 'check', `Listo: ${b.name} ya estaba creado`, `La invitación a ${b.owner} salió con la creación.`);
  const n = box('result', 'check', 'Restaurante creado', `${b.name} está en borrador con la sucursal ${b.branch}. Le enviamos la invitación a ${b.owner}. Siguiente: definí la ubicación de ${b.branch} y esperá que el dueño acepte.`);
  const w = who(whoTxt); if (w) n.querySelector('.rs-rb').append(w); return n;
}
function entry(iconKey, title, sub, onClick = null) {
  const b = button('rs-entry', null, onClick);
  const i = el('span', 'rs-ico'); i.append(ic(iconKey)); const t = el('span', 'rs-t'); t.append(el('b', null, title), el('s', null, sub));
  b.append(i, t, ic('chev')); return b;
}
function cardBranches(data) {
  const rows = el('div', 'rs-rows');
  for (const b of data.branches) {
    const shown = L.shownLifecycle(b, data.brand);
    const r = el('div', 'rs-row'); const t = el('span', 'rs-t'); t.append(el('b', null, b.name), el('s', null, L.branchSub({ lifecycle: shown })));
    r.append(t); const c = chip(L.branchChipOf(shown)); if (c) r.append(c); r.append(act('Ubicación', null, 'act', 'chev'));
    rows.append(r);
  }
  const add = button('rs-dash', null, null); add.append(ic('plus'), document.createTextNode('Agregar sucursal'));
  return card('Sucursales', String(data.branches.length), rows, add);
}
function cardOwner(data) {
  const d = S.detail; const inv = data.ownerInvite; const rows = el('div', 'rs-rows');
  if (inv) {
    const r = el('div', 'rs-row rs-own'); const t = el('span', 'rs-t'); t.append(el('b', null, inv.name || ''), el('s', null, inv.email_masked || ''));
    r.append(t); const ch = L.INVITE_CHIP[inv.status]; if (ch) r.append(el('span', `rs-chip ${pfx(['rs'], ch[0])}`, ch[1]));
    rows.append(r);
    if (L.canResend(inv)) {   // both actions on their own line, until the owner accepts
      const a = el('div', 'rs-ownacts'); a.append(act('Reenviar invitación', resend), act('Corregir correo', openCorrect));
      for (const b of a.children) b.disabled = d.phase === 'resending';
      rows.append(a);
    }
    const note = L.inviteNote(inv); if (note) rows.append(el('span', 'rs-fnote', note));
  }
  const tr = el('div', 'rs-row'); const tt = el('span', 'rs-t'); tt.append(el('b', null, 'Equipo'), el('s', null, L.teamLine(data.team))); tr.append(tt, act('Equipos', null, 'act', 'chev')); rows.append(tr);
  const c = card('Dueño y equipo', null, rows);
  if (d.inviteToast) { const t = el('div', 'toast rs-toast'); t.append(ic('check'), document.createTextNode(d.inviteToast)); c.append(t); }
  if (d.inviteErr) c.append(refuseBox('No se pudo reenviar la invitación', 'Revisá tu internet y volvé a intentar. Si el correo está mal, corregilo primero desde «Dueño y equipo».'));
  return c;
}
async function resend() {
  const d = S.detail; if (!d || !d.data || !L.canResend(d.data.ownerInvite) || d.phase === 'resending') return;
  d.phase = 'resending'; d.inviteToast = null; d.inviteErr = false; if (d.banner && (d.banner.kind === 'corrected' || d.banner.kind === 'inviteRefused')) d.banner = null; render();
  const g = snap();
  let res; try { res = await call('adminResendOwnerInvite', g, { body: { brand_id: d.brandId, invite_rev: d.data.ownerInvite.invite_rev } }); } catch (_) { return; }
  if (!g.alive() || S.detail !== d) return;
  const k = L.classify(res);
  if (k.kind === 'forbidden') { forbid(); return; }
  d.phase = null;
  if (k.kind === 'refused' && k.code === 'brand_closing') { d.banner = { kind: 'inviteRefused', code: 'brand_closing' }; render(); return; }   // 5f S5b: it is being deleted — said, never a silent re-read
  if (k.kind === 'refused') { d.refusal = null; loadDetail(); return; }   // stale / already_accepted: the page re-reads
  const r = k.kind === 'committed' ? L.resendResult(k.body) : null;
  if (!r) { d.inviteErr = true; render(); return; }
  const out = await sendAndMark(d.brandId, r, r.email, g);   // the email lives only in this call
  if (!g.alive() || S.detail !== d) return;
  if (out === 'changed') d.banner = CHANGED;
  else if (out === 'sent') { d.inviteToast = `Invitación reenviada a ${L.maskEmail(r.email)}`; d.banner = d.banner && (d.banner.kind === 'inviteFailed' || d.banner.kind === 'correctedFailed') ? null : d.banner; }
  else d.inviteErr = true;
  loadDetail();
}

// ── «Corregir correo» (mockup owner-approved 12-17): one field, sent at once. Server = S5a's resend with `email`: the old link and the old
// address die in the same write. The typed address lives in S.correct only, until the correction settles.
function openCorrect() {
  const d = S.detail; if (!d || !d.data || !L.canResend(d.data.ownerInvite) || d.phase) return;
  bump();
  S.correct = { brandId: d.brandId, brandName: d.data.brand.name, ...L.inviteBasis(d.data), value: '', phase: null, fieldErr: false, refusal: null, unsure: false };
  S.page = 'correct'; render();
}
function leaveCorrect() { if (!S.correct || S.correct.phase !== 'sending') endCorrect(null); }
function endCorrect(banner) { const id = S.correct.brandId; S.correct = null; openDetail(id, banner); }
function renderCorrect(rs) {
  const c = S.correct; const sending = c.phase === 'sending';
  const top = el('div', 'rs-top'); const left = el('div'); const h1 = el('h1', null, 'Corregir correo'); h1.append(pillAdm());
  left.append(h1, el('p', 'rs-lede', 'Cambiá el correo del dueño y le enviamos la invitación de nuevo.')); top.append(left);
  const cards = el('div', 'rs-cards');
  if (c.refusal === 'lost') cards.append(refuseBox('No pudimos confirmar el cambio', 'Revisá tu internet y volvé a intentar. El correo que escribiste sigue acá.'));
  else if (c.refusal) { const [t, x] = L.refusalCopy(c.refusal); cards.append(refuseBox(t, x)); }
  const cur = el('div', 'rs-cur'); cur.append(el('b', null, c.ownerName), el('s', null, `Invitación actual: ${c.masked}`));
  const go = btn('accent', 'Enviar invitación', sendCorrect, 'mail'); const back = btn('ghost', 'Volver', leaveCorrect); back.disabled = sending;
  // the field's error and the button follow the typing in place: the input is never rebuilt under the cursor
  const sync = () => { go.disabled = sending || !L.validEmail(c.value); const f = mk(); fld.replaceChildren(f.firstChild, wrap, f.lastChild); wrap.classList.toggle('rs-bad', c.fieldErr); };
  const wrap = textInput('rs-cemail', c.value, (v) => { c.value = v; c.fieldErr = false; sync(); }, { type: 'email' });
  const input = wrap.querySelector('input'); input.disabled = sending;
  input.addEventListener('change', () => { c.fieldErr = !!c.value.trim() && !L.validEmail(c.value); sync(); });
  const mk = () => field('Correo nuevo', el('span'), 'Le enviamos una invitación nueva a este correo. La anterior deja de funcionar.', c.fieldErr ? L.FIELD_COPY.bad_email : null);
  const fld = el('div', 'rs-fld'); sync(); fld.firstChild.htmlFor = input.id;
  const acts = el('div', 'rs-acts'); acts.append(back, go); const foot = el('div', 'rs-ffoot'); foot.append(el('span', 'rs-help'), acts);
  const form = el('div', 'rs-form'); form.append(cur, fld, foot); const k = card('Dueño', null, form); k.classList.add('rs-narrow'); cards.append(k);
  rs.append(backLink(leaveCorrect, c.brandName), top, cards);
}
async function sendCorrect() {
  const c = S.correct; if (!c || c.phase === 'sending' || !L.validEmail(c.value)) return;
  c.phase = 'sending'; c.refusal = null; c.fieldErr = false; render();
  const g = snap();
  if (c.unsure && !(await settleCorrect(g, c))) return;   // an earlier one had no answer: read before anything is sent again
  let res; try { res = await call('adminResendOwnerInvite', g, { body: { brand_id: c.brandId, invite_rev: c.rev, email: c.value.trim() } }); } catch (_) { return; }
  if (!g.alive() || S.correct !== c) return;
  const k = L.classify(res); const stop = (refusal) => { c.phase = null; c.refusal = refusal; render(); };
  if (k.kind === 'forbidden') { forbid(); return; }
  if (k.kind === 'refused') {
    if (k.body.field === 'email') { c.fieldErr = true; stop(null); return; }
    if (k.code === 'not_found') { endCorrect(null); return; }   // the detail's read answers it (the list, when the restaurant is gone)
    if (k.code !== 'stale' && k.code !== 'already_accepted') { stop(k.code); return; }
    if (await settleCorrect(g, c)) stop(k.code);
    return;
  }
  const r = k.kind === 'committed' ? L.resendResult(k.body) : null;
  if (!r) { c.unsure = true; if (await settleCorrect(g, c)) stop('lost'); return; }
  const out = await sendAndMark(c.brandId, r, r.email, g);
  if (!g.alive() || S.correct !== c) return;
  if (out === 'changed') { if (await settleCorrect(g, c)) stop('lost'); return; }
  endCorrect(out === 'sent' ? { kind: 'corrected', to: L.maskEmail(r.email) } : { kind: 'correctedFailed' });
}
// the fresh read decides → true: the invite is as this correction found it. Anything else is already on screen when it returns false
async function settleCorrect(g, c) {
  let res; try { res = await call('adminGetBrand', g, { body: { brand_id: c.brandId } }); } catch (_) { return false; }
  if (!g.alive() || S.correct !== c) return false;
  const k = L.classify(res);
  if (k.kind === 'forbidden') { forbid(); return false; }
  if (k.kind === 'refused' && k.code === 'not_found') { endCorrect(null); return false; }
  const data = k.kind === 'committed' ? L.parseDetail(k.body) : null;
  if (!data) { c.phase = null; c.refusal = 'lost'; render(); return false; }
  const o = L.correctionOutcome(c.rev, data);
  if (o === 'open') return true;
  if (o === 'accepted') { endCorrect({ kind: 'inviteRefused', code: 'already_accepted' }); return false; }
  Object.assign(c, L.inviteBasis(data), { phase: null, refusal: 'stale', unsure: false }); render(); return false;
}
// left mid-send (or signed out and back): never sent again by itself
async function resumeCorrect() { const c = S.correct; const g = snap(); c.unsure = true; if (await settleCorrect(g, c)) { c.phase = null; c.refusal = 'lost'; render(); } }
function ticks(data) {
  const d = S.detail; const w = el('div', 'rs-ticks');
  data.branches.forEach((b, i) => {
    const can = openable(b); const lock = founding(b);
    const on = can && (lock || d.ticked.has(b.rid));
    const row = el('div', 'rs-tick');
    const cb = button(`rs-cb${on ? ' rs-on' : ''}${lock ? ' rs-lock' : ''}`, null, !can || lock ? null : () => { if (d.ticked.has(b.rid)) d.ticked.delete(b.rid); else d.ticked.add(b.rid); d.confirm = null; d.ready = null; render(); loadReadiness(); });
    const box2 = el('i'); if (on) box2.append(ic('check')); cb.append(box2); cb.setAttribute('aria-pressed', String(on)); cb.setAttribute('aria-label', b.name);
    if (!can || lock) cb.disabled = true;
    const t = el('span', 'rs-t'); t.append(el('b', null, b.name), el('s', null, lock ? 'Primera sucursal · siempre incluida' : on ? 'Se abre con la marca' : can ? 'Se puede abrir con la marca' : 'Sin ubicación · se puede abrir después'));
    row.append(cb, t); w.append(row);
  });
  return w;
}
function checkList(name, rid, rowsArr) {
  const d = S.detail; const ck = el('div', 'rs-ck');
  const unmet = L.unmetCount(rowsArr);
  const h = el('div', 'rs-ckh'); h.append(el('b', null, name), el('span', unmet ? 'rs-ckbad' : 'rs-ckok', unmet ? L.missingText(unmet) : 'Todo listo')); ck.append(h);
  for (const r of rowsArr) {
    const chg = d.changed.has(`${rid}/${r.key}`);
    const cls = r.state === 'ok' ? 'ok' : r.state === 'pending' ? 'pend' : 'bad';
    const ci = el('div', `rs-ci ${pfx(['rs'], cls)}${chg ? ' rs-chg' : ''}`);
    const i = el('span', cls === 'ok' ? 'rs-ic rs-icok' : cls === 'pend' ? 'rs-ic rs-icpend' : 'rs-ic rs-icbad'); i.append(ic(r.state === 'ok' ? 'check' : r.state === 'pending' ? 'clock' : 'x'));
    const l = el('span', 'rs-l', r.label); if (r.reason) l.append(el('s', null, r.reason));
    ci.append(i, l, r.state !== 'ok' && r.fix ? act(r.fix, null, 'act fix', 'chev') : el('span', 'rs-fix'));
    ck.append(ci);
  }
  return ck;
}
function cardActivate(data) {
  const d = S.detail; const c = el('div', 'rs-card'); c.append(el('h3', null, 'Activar restaurante'));
  if (d.refusal) { const [t, s] = L.refusalCopy(d.refusal); c.append(refuseBox(t, s)); }
  c.append(el('p', 'rs-help', 'Elegí qué sucursales abren. Cada una tiene su propia lista; «Activar» se habilita cuando todas las elegidas están completas.'), ticks(data));
  const ready = d.ready; let allOk = false; let help = L.openSet([...d.ticked]).length ? 'Revisando la lista…' : '';   // nothing chosen: nothing is being checked
  if (ready) {
    const names = new Map(data.branches.map((b) => [b.rid, b.name])); const nameOf = (rid) => names.get(rid) || rid;
    let totalUnmet = 0; let worst = null;
    const lists = [...ready.branches.map((b) => [b.rid, L.checklist(b.items)]), ...ready.closing.map((x) => [x.rid, L.closingRows(x, nameOf(x.rid))]).filter(([, rowsArr]) => rowsArr.length)];
    for (const [rid, rowsArr] of lists) { const u = L.unmetCount(rowsArr); totalUnmet += u; if (u && !worst) worst = [u, nameOf(rid)]; c.append(checkList(nameOf(rid), rid, rowsArr)); }
    if (ready.closing.length) { const cl = el('div', 'rs-closes'); cl.append(ic('info'), el('span', null, `${ready.closing.map((x) => nameOf(x.rid)).join(', ')} ${ready.closing.length === 1 ? 'queda cerrada' : 'quedan cerradas'}.`)); c.append(cl); }
    allOk = totalUnmet === 0;
    help = allOk ? `Todo listo en ${ready.open.map((r) => names.get(r) || r).join(' y ')}. Al activar, el restaurante aparece en la app y empieza a recibir pedidos.`
      : `${L.missingText(worst[0])} en ${worst[1]}. Cuando ${worst[0] === 1 ? 'esté' : 'estén'}, volvé acá: la lista se revisa de nuevo.`;
  } else if (d.readyFailed) help = 'No pudimos revisar la lista. Volvé a intentar.';
  if (d.confirm === 'activate' && allOk) {
    const names = new Map(data.branches.map((b) => [b.rid, b.name]));
    const openNames = ready.open.map((r) => names.get(r) || r);
    const left = data.branches.filter((b) => !ready.open.includes(b.rid) && b.lifecycle !== 'active').map((b) => b.name);
    const conf = el('div', 'rs-confirm'); const p = el('p');
    p.append(el('b', null, `Vas a activar ${data.brand.name}:`), document.createTextNode(` empieza a recibir pedidos en ${openNames.join(' y ')}.${left.length ? ` ${left.join(' y ')} ${left.length === 1 ? 'queda' : 'quedan'} en borrador hasta que la abrás.` : ''} Sherpa vuelve a revisar la lista antes de activar.`));
    const a = el('div', 'rs-acts'); const go = btn('accent', 'Activar', doActivate, 'check'); go.disabled = d.phase === 'sending';
    a.append(btn('ghost', 'Volver', () => { d.confirm = null; render(); }), go); conf.append(p, a); c.append(conf);
  } else {
    const f = el('div', 'rs-afoot'); const b = btn('accent', 'Activar restaurante', () => { d.confirm = 'activate'; d.refusal = null; render(); }); b.disabled = !allOk;
    f.append(el('span', 'rs-help', help), b); c.append(f);
  }
  const w = who(L.whoLine(data.lastChange)); if (w) c.append(w);
  return c;
}
async function doActivate() {
  const d = S.detail; if (!d || !d.ready || d.phase === 'sending') return;
  const prev = rowsMap(d.ready);
  d.phase = 'sending'; render();
  const g = snap();
  let res; try { res = await call('adminActivateBrand', g, { body: { brand_id: d.brandId, open: d.ready.open, expected_generation: d.data.brand.generation } }); } catch (_) { return; }
  if (!g.alive() || S.detail !== d) return;
  const k = L.classify(res);
  d.phase = null; d.confirm = null;
  if (k.kind === 'forbidden') { forbid(); return; }
  if (k.kind === 'committed' || k.kind === 'deferred') { d.ticked = new Set(); d.ready = null; loadDetail(); return; }
  if (k.kind === 'refused') {   // frame 12: the refusal inline, then the list exactly as the server now sees it
    d.refusal = k.code;
    // not_ready has no generation and needs none: the server refuses `stale` first, so its list is of the generation this page sent. Its
    // whole list is drawn as it came; one that is not whole (only the closing branch) or any other refusal ⇒ the page reads again, once
    const parsed = k.code === 'not_ready' ? L.parseReadiness(k.body) : null;
    if (parsed) { d.changed = changedKeys(prev, parsed); d.ready = { ...parsed, open: d.ready.open }; render(); return; }
    render(); loadDetail({ keepRefusal: true, prevRows: prev }); return;
  }
  loadDetail();   // unknown / retry: never re-sent blind — the fresh read shows whether it activated
}
function cardState(data) {
  const d = S.detail; const c = el('div', 'rs-card'); c.append(el('h3', null, 'Estado'));
  const openNames = data.branches.filter((b) => b.lifecycle === 'active').map((b) => b.name);
  const s = el('div', 'rs-state'); s.append(ic('check'), el('span', null, `Activo: recibe pedidos en ${openNames.join(' y ') || 'sus sucursales'}.`)); c.append(s);
  const w = who(L.whoLine(data.lastChange)); if (w) c.append(w);
  if (d.refusal) { const [t, x] = L.refusalCopy(d.refusal); c.append(refuseBox(t, x)); }
  if (d.confirm === 'deactivate') {
    const conf = el('div', 'rs-confirm rs-rej'); const p = el('p');
    p.append(el('b', null, `Vas a desactivar ${data.brand.name}:`), document.createTextNode(` deja de recibir pedidos en ${openNames.join(' y ')} y desaparece de la app. Los pedidos ya en curso se terminan con normalidad. Lo podés activar de nuevo cuando querás.`));
    const a = el('div', 'rs-acts'); const go = btn('rose', 'Desactivar', doDeactivate); go.disabled = d.phase === 'sending';
    a.append(btn('ghost', 'Volver', () => { d.confirm = null; render(); }), go); conf.append(p, a); c.append(conf);
  } else {
    const f = el('div', 'rs-afoot'); f.append(el('span', 'rs-help', 'Desactivar detiene los pedidos nuevos en todas sus sucursales. Es reversible.'), btn('', 'Desactivar', () => { d.confirm = 'deactivate'; d.refusal = null; render(); }, 'power')); c.append(f);
  }
  return c;
}
function cardOff(data) {
  const d = S.detail; const c = el('div', 'rs-card'); c.append(el('h3', null, 'Estado'));
  const s = el('div', 'rs-state off rs-off'); s.append(ic('power'), el('span', null, 'Desactivado: no recibe pedidos en ninguna sucursal. Sigue en la plataforma y lo podés activar de nuevo.')); c.append(s);
  const w = who(L.whoLine(data.lastChange)); if (w) c.append(w);
  // re-activation runs the same gate: the activation card's ticks + checklist (G6-e E2 names the branches it closes)
  const act2 = cardActivate(data); act2.querySelector('h3').remove(); const dup = act2.querySelector(':scope > .rs-aud'); if (dup) dup.remove(); c.append(...act2.childNodes);
  return c;
}
async function doDeactivate() {
  const d = S.detail; if (!d || d.phase === 'sending') return;
  d.phase = 'sending'; render();
  const g = snap();
  let res; try { res = await call('adminDeactivateBrand', g, { body: { brand_id: d.brandId, expected_generation: d.data.brand.generation } }); } catch (_) { return; }
  if (!g.alive() || S.detail !== d) return;
  const k = L.classify(res);
  d.phase = null; d.confirm = null;
  if (k.kind === 'forbidden') { forbid(); return; }
  if (k.kind === 'refused') { d.refusal = k.code; render(); loadDetail({ keepRefusal: true }); return; }
  loadDetail();   // committed or unknown: the fresh read decides what is shown
}
// The delete has ONE request: { brand_id, op_id, expected_generation }, made when «Eliminar» is pressed. Until the server gives it a
// final answer it is kept, because a delete the server left half-way is finished ONLY by that same request (5f S5b: any other op_id
// meets brand_busy until then). Codex #939 (advisor design): it is kept in this tab's sessionStorage, one key per admin and restaurant,
// holding only the ids, the version and the restaurant's name (no token, no email); S.dels is a cache of it, restored on mount, so a
// reload or a self-update loses nothing — only a closed tab needs the CLI resume. The answer ALWAYS settles it (Codex #937), on the
// page or off it; once sent it cannot be cancelled or replaced. It is forgotten on a final answer, on not_found (a read's too), and on
// every change of account, a sign-out included.
const DEL_KEY = 'sherpa.portal.restaurantes.del.';
const delKey = (uid, brandId) => `${DEL_KEY}${uid}.${brandId}`;
function delKeys() { const out = []; try { for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); if (k && k.startsWith(DEL_KEY)) out.push(k); } } catch (_) { /* no storage: memory only */ } return out; }
function keepDel(uid, kept) {   // true only once the tab holds it (read back): a request the tab cannot keep is never sent (Codex #940-2)
  const b = kept.body; const k = delKey(uid, b.brand_id); store.set(k, { brand_id: b.brand_id, op_id: b.op_id, expected_generation: b.expected_generation, name: kept.name });
  const v = store.get(k); return !!v && v.op_id === b.op_id && v.expected_generation === b.expected_generation;
}
function dropDel(uid, brandId) { delete S.dels[brandId]; if (uid) store.del(delKey(uid, brandId)); }
function forgetDels(keepUid) { for (const k of delKeys()) if (!keepUid || !k.startsWith(`${DEL_KEY}${keepUid}.`)) store.del(k); }   // keepUid null ⇒ every one
function restoreDels(uid) {
  if (!uid) return;
  for (const k of delKeys()) {
    if (!k.startsWith(`${DEL_KEY}${uid}.`)) continue;   // this admin's keys (another admin's were removed at sign-in: the portal:auth listener)
    const v = store.get(k);
    const ok = v && typeof v.brand_id === 'string' && typeof v.op_id === 'string' && v.op_id && Number.isInteger(v.expected_generation) && typeof v.name === 'string';
    if (!ok) { store.del(k); continue; }
    if (!S.dels[v.brand_id]) S.dels[v.brand_id] = { body: { brand_id: v.brand_id, op_id: v.op_id, expected_generation: v.expected_generation }, name: v.name, inflight: false, held: 'held' };
  }
}
const DEL_WAIT = Object.freeze({
  held: ['No se pudo completar.', 'Volvé a intentar en un momento.'],                                             // the server answered: busy, or it stopped half-way
  offline: ['Seguimos sin conexión', 'Volvé a intentar cuando tengás internet: usamos la misma solicitud.'],      // no answer at all
});
function confirmText(data) {
  const draftNames = data.branches.filter((b) => b.lifecycle === 'draft').map((b) => b.name);
  const invName = data.ownerInvite && data.ownerInvite.status !== 'accepted' ? data.ownerInvite.name : null;
  const p = el('p');
  p.append(el('b', null, `Vas a eliminar ${data.brand.name}:`), document.createTextNode(` se borran ${draftNames.length === 1 ? `su sucursal en borrador ${'('}${draftNames[0]})` : `sus sucursales en borrador ${'('}${draftNames.join(', ')})`}${invName ? ` y la invitación pendiente a ${invName}` : ''}. No se puede deshacer.`));
  return p;
}
function pfootDelete(data) {
  const d = S.detail; const f = el('div', 'rs-pfoot'); const kept = S.dels[d.brandId];
  if (kept && kept.inflight && !kept.held) {   // the first send is out: the confirm stays as it was, nothing on it can be pressed
    const conf = el('div', 'rs-confirm rs-rej'); const a = el('div', 'rs-acts'); const back = btn('ghost', 'Volver', null); const go = btn('rose', 'Eliminar', null);
    back.disabled = true; go.disabled = true; a.append(back, go); conf.append(confirmText(data), a); f.append(conf);
  } else if (kept) {   // sent, no final answer yet: the SAME request again
    const [t, s] = DEL_WAIT[kept.held || 'held']; const again = btn('', 'Reintentar', doDelete, 'refresh'); again.disabled = kept.inflight;
    f.append(box('result neu', 'info', t, s, [again]));
  } else if (d.delUnsaved) {   // the tab could not keep a request: none was sent (the held box's copy, the approved family)
    f.append(box('result neu', 'info', DEL_WAIT.held[0], DEL_WAIT.held[1], [btn('', 'Reintentar', doDelete, 'refresh')]));
  } else if (d.delRefusal) {   // crop H, where the confirm was. Nothing was deleted; every refusal but ever_activated ends in a fresh read
    const [t, s] = L.refusalCopy(d.delRefusal);
    f.append(refuseBox(t, s, d.delRefusal === 'ever_activated' ? [] : [btn('', 'Volver a revisar', () => { d.delRefusal = null; loadDetail(); }, 'refresh')]));
  } else if (d.confirm === 'delete') {
    const conf = el('div', 'rs-confirm rs-rej'); const a = el('div', 'rs-acts');
    a.append(btn('ghost', 'Volver', () => { d.confirm = null; render(); }), btn('rose', 'Eliminar', doDelete)); conf.append(confirmText(data), a); f.append(conf);
  } else {
    const b = btn('ghost del', 'Eliminar borrador', () => { d.confirm = 'delete'; d.delRefusal = null; render(); });
    f.append(el('span', 'rs-help', 'Solo mientras esté en borrador y nunca haya estado activo. Se borran la sucursal en borrador y la invitación pendiente.'), b);
  }
  return f;
}
async function doDelete() {
  const d = S.detail; if (!d || !d.data) return;
  const brandId = d.brandId; const uid = S.uid;
  let kept = S.dels[brandId];
  if (kept && kept.inflight) return;
  d.delUnsaved = false;
  if (!kept) {   // stored BEFORE it is sent
    kept = { body: { brand_id: brandId, op_id: opId(), expected_generation: d.data.brand.generation }, name: d.data.brand.name, inflight: false, held: null };
    if (!keepDel(uid, kept)) { store.del(delKey(uid, brandId)); d.confirm = null; d.delUnsaved = true; render(); return; }   // nothing sent: the family box, «Reintentar» makes a new one
    S.dels[brandId] = kept;
  }
  kept.inflight = true; render();
  const own = () => S.dels[brandId] === kept && S.uid === uid;   // false only once the account changed: then nothing of it is kept
  const g = { assertLive: () => { if (!own()) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); } };
  const shown = () => !!S.root && S.page === 'detail' && !!S.detail && S.detail.brandId === brandId;
  let answered = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    let res; try { res = await call('adminDeleteDraftBrand', g, { body: kept.body }); } catch (_) { return; }
    if (!own()) return;
    const k = L.classify(res); answered = Number.isInteger(res && res.status);
    if (k.kind === 'refused' && k.code === 'brand_busy') break;   // another request holds the restaurant: pending, and not asked again at once
    if (k.kind === 'committed' || k.kind === 'refused' || k.kind === 'forbidden') { dropDel(uid, brandId); settledDelete(k, kept, shown); return; }
    // audit_voided, a 503, no answer: op-keyed — the SAME request again is safe (a replay answers the outcome)
  }
  kept.inflight = false; kept.held = answered ? 'held' : 'offline';
  if (shown()) { S.detail.confirm = null; render(); }
}
// a FINAL answer, already settled: what is drawn depends on what is on screen now
function settledDelete(k, kept, shown) {
  if (k.kind === 'forbidden') { forbid(); return; }
  if (k.kind === 'committed') {
    const foot = { toast: 'Borrador eliminado', who: `${kept.name} (borrador) eliminado por Sherpa · ${L.dateText(Date.now())}` };
    const onList = !!S.root && S.page === 'list';
    if (!shown() && !onList) return;   // not on screen: the next read shows it gone
    if (shown()) { bump(); S.detail = null; S.page = 'list'; }
    S.list.foot = foot; S.list.rows = S.list.rows ? S.list.rows.filter((r) => r.brand_id !== kept.body.brand_id) : null;
    render(); loadList(); return;
  }
  if (!shown()) return;   // a refusal: nothing was deleted, and the next visit starts from a fresh read
  if (k.code === 'not_found') { leaveDetail(); return; }   // it no longer exists: the list
  S.detail.confirm = null; S.detail.delRefusal = k.code === 'not_a_draft' ? 'stale' : k.code; render();
}

// ── «Nombre» (G6-b frames 3–3d; advisor 12-02 option A: the target choice at the top — rule 13 crop owed before the commit) ──────────
function targetsOf(data) {
  const out = [{ kind: 'brand', id: data.brand.brand_id || S.detail.brandId, name: data.brand.name, expected: data.brand.generation }];
  for (const b of data.branches) out.push({ kind: 'branch', id: b.rid, name: b.name, expected: b.lifecycle === 'draft' ? b.draft_token : b.identity_version });
  return out;
}
function openRename() {
  const d = S.detail; if (!d || !d.data) return;
  const targets = targetsOf(d.data);
  S.rename = { brandId: d.brandId, brandName: d.data.brand.name, targets, at: 0, value: targets[0].name, opId: opId(), phase: null, confirm: false, refusal: null, taken: null, status: null, staleNote: null };
  bump(); S.page = 'rename'; render();
}
function leaveRename() {
  if (S.rename && S.rename.phase === 'sending') return;
  const id = S.rename ? S.rename.brandId : null; S.rename = null;
  if (id) openDetail(id); else { S.page = 'list'; render(); }
}
function pickTarget(i) {
  const r = S.rename; if (!r || r.phase === 'sending' || i === r.at) return;
  r.at = i; r.value = r.targets[i].name; r.opId = opId(); r.confirm = false; r.toast = null; r.refusal = null; r.taken = null; r.status = null; r.staleNote = null; render();
}
function renderRename(rn) {
  const r = S.rename; const t = r.targets[r.at];
  const crumbB = button('rn-crumb', null, leaveRename); crumbB.append(ic('back'));
  const full = el('span', 'rn-cfull'); full.append(document.createTextNode('Restaurantes'), el('i', null, '›'), document.createTextNode(r.brandName));
  if (t.kind === 'branch') full.append(el('i', null, '›'), document.createTextNode(t.name));
  crumbB.append(full, el('span', 'rn-cshort', r.brandName));
  const top = el('div', 'rn-top'); const left = el('div'); const h1 = el('h1', null, `Nombre · ${t.name}`); h1.append(pillAdm());
  left.append(h1, el('p', 'rn-lede', 'Un solo campo. El cambio se aplica a todo lo que muestra el nombre; los pedidos anteriores no se tocan.'));
  if (r.status) { const st = el('div', `rn-status ${pfx(['rn'], r.status.cls)}`); st.append(r.status.cls === 'lav' ? el('span', 'rn-spin') : ic('check')); const x = el('div'); x.append(el('b', null, r.status.title), el('span', 'rn-sub', r.status.sub)); st.append(x); left.append(st); }
  top.append(left); rn.append(crumbB, top);
  const pick = el('div', 'rn-pick'); pick.setAttribute('role', 'group'); pick.setAttribute('aria-label', 'Qué nombre cambiar');
  r.targets.forEach((x, i) => { const b = button(i === r.at ? 'rn-picked' : null, x.kind === 'brand' ? 'Restaurante' : x.name, () => pickTarget(i)); b.setAttribute('aria-pressed', String(i === r.at)); pick.append(b); });
  rn.append(pick);
  if (r.refusal === 'stale') rn.append(errbox('Alguien más cambió el nombre mientras revisabas.', `No se guardó nada. Ahora se llama «${t.name}».${r.staleNote ? ` Tu propuesta era «${r.staleNote}».` : ''} Si todavía querés cambiarlo, editá sobre ese nombre y volvé a revisar.`, 'Entendido', () => { r.refusal = null; r.staleNote = null; render(); }));
  else if (r.refusal === 'brand_closing') { const [a, b] = L.refusalCopy('brand_closing'); rn.append(errbox(a, b, 'Volver a la lista', () => { S.rename = null; leaveDetail(); })); }
  else if (r.refusal) { const [a, b] = L.refusalCopy(r.refusal); rn.append(errbox(a, b)); }
  const grid = el('div', 'rn-grid2'); const c1 = el('div', 'rn-dcol'); const c2 = el('div', 'rn-dcol');
  const sec = el('div', 'rn-sec'); sec.append(el('h3', null, t.kind === 'brand' ? 'Nombre del restaurante' : 'Nombre de la sucursal'));
  const err = r.taken ? (t.kind === 'branch' ? L.RENAME_COPY.taken_branch(r.brandName, r.taken) : L.RENAME_COPY.taken_brand(r.taken)) : null;
  const max = L.renameMax(t.kind);
  const fld = el('div', 'rn-fld'); const lab = el('label', 'rn-lab'); lab.htmlFor = 'rn-name'; lab.append(document.createTextNode('Nombre'), el('span', 'rn-cnt', `${r.value.trim().length} / ${max}`));
  const box2 = el('div', `rn-inval ${err ? ' rn-bad' : r.refusal === 'stale' ? ' rn-chg' : ''}`); const inp = el('input'); inp.id = 'rn-name'; inp.value = r.value; inp.maxLength = max + 20; inp.autocomplete = 'off';
  // the field error is synced LIVE with the counter and the bar (advisor 12-03: a disabled «Revisar cambio» always says why)
  const syncErr = () => {
    const old = fld.querySelector('.rn-ferr'); if (old) old.remove();
    const taken = r.taken ? (t.kind === 'branch' ? L.RENAME_COPY.taken_branch(r.brandName, r.taken) : L.RENAME_COPY.taken_brand(r.taken)) : null;
    const v = L.renameError(r.value, t.name, t.kind);
    const text = taken || (v && v !== 'same' && r.value !== t.name ? (v === 'name_long' ? L.RENAME_COPY.name_long(t.kind) : L.RENAME_COPY[v]) : null);
    box2.classList.toggle('rn-bad', !!taken);
    if (text) { const e = el('span', 'rn-ferr'); e.append(ic('info'), document.createTextNode(text)); box2.after(e); }
  };
  inp.addEventListener('input', () => { r.value = inp.value; r.taken = null; if (r.confirm) r.confirm = false; const cnt = lab.querySelector('.rn-cnt'); if (cnt) cnt.textContent = `${r.value.trim().length} / ${max}`; syncErr(); syncBar(); });
  box2.append(inp); fld.append(lab, box2);
  syncErr();
  sec.append(fld, el('span', 'rn-fnote', 'Aparece en la app de Sherpa, en el link de seguimiento, en la app de repartidores y en Central. Los pedidos anteriores conservan el nombre con el que se hicieron.'));
  c1.append(sec);
  const ws = el('div', 'rn-sec'); ws.append(el('h3', null, 'Dónde aparece'));
  const where = el('div', 'rn-where'); for (const [k, a, b] of L.whereRows(t.kind, t.kind === 'brand' ? r.targets.filter((x) => x.kind === 'branch').map((x) => x.name) : [])) { const w = el('div', 'rn-w'); w.append(ic(k === 'store' ? 'store' : k), document.createTextNode(a), el('span', null, b)); where.append(w); }
  ws.append(where, el('p', 'rn-help', `Los pedidos ya hechos siguen mostrando «${t.name}» en su historial, su recibo y su link.`)); c2.append(ws);
  grid.append(c1, c2); rn.append(grid);
  const bar = el('div', 'rbar'); bar.id = 'rn-bar';   // crop K5Huc frame 3: no change ⇒ no bar
  rn.append(bar); syncBar(bar);
  if (r.toast) { const tt = el('div', 'toast rn-toast show'); tt.id = 'rn-toast'; tt.setAttribute('role', 'status'); tt.append(ic('check'), document.createTextNode(r.toast)); rn.append(tt); }
  if (r.confirm) rn.append(renameConfirm(t));
}
// the saved toast lives in the rename state (render() rebuilds the page, so a toast appended to the old tree would vanish at once)
function savedToast(r) {
  r.toast = 'Nombre guardado';
  setTimeout(() => { if (S.rename === r && r.toast) { r.toast = null; const x = S.root && S.root.querySelector('#rn-toast'); if (x) x.remove(); } }, 4000);
}
function errbox(title, body, btnLabel, onBtn) {
  const b = el('div', 'rn-errbox'); b.setAttribute('role', 'alert'); b.append(ic('info'));
  const eb = el('div', 'rn-eb'); eb.append(el('b', null, title), el('p', null, body)); b.append(eb);
  if (btnLabel) b.append(btn('', btnLabel, onBtn || null));
  return b;
}
// the bar is synced on the element it was built with: during render() the page is not yet attached to S.root, so a lookup would miss it
function syncBar(el0 = null) {
  const r = S.rename; if (!r) return; const bar = el0 || (S.root && S.root.querySelector('#rn-bar')); if (!bar) return;
  const t = r.targets[r.at]; const e = L.renameError(r.value, t.name, t.kind);
  const dirty = r.value.trim() !== t.name;
  bar.classList.toggle('show', dirty);
  bar.replaceChildren();
  if (!dirty) return;
  bar.append(el('span', `rb-dot rn-rb-dot ${e || r.taken ? ' rn-warn' : ''}`), el('span', 'rb-t', 'Cambio sin guardar · nombre'));
  const sp = el('div', 'rb-sp'); const go = btn('accent', 'Revisar cambio', () => { if (!L.renameError(r.value, t.name, t.kind) && !r.taken) { r.confirm = true; render(); } });
  go.disabled = !!e || !!r.taken || r.phase === 'sending';
  sp.append(btn('ghost', 'Descartar', () => { r.value = t.name; r.taken = null; render(); }), go); bar.append(sp);
}
function renameConfirm(t) {
  const r = S.rename; const sc = el('div', 'scrim rn-scrim'); const m = el('div', 'modal rn-modal'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true');
  const mh = el('div', 'rn-mhead'); mh.append(el('h2', null, t.kind === 'brand' ? 'Confirmar el nombre del restaurante' : 'Confirmar el nombre de la sucursal'), el('p', null, 'Aplica a los pedidos nuevos desde que guardés. Los pedidos anteriores conservan el nombre con el que se hicieron.'));
  const mb = el('div', 'rn-mbody'); mb.append(el('span', 'rn-lab', 'Lo que cambia'));
  const dr = el('div', 'rn-drows'); const row = el('div', 'rn-drow'); const v = el('span', 'rn-v'); v.append(el('span', 'rn-was', t.name), document.createTextNode(r.value.trim()));
  row.append(el('span', 'rn-k', 'Nombre'), v, el('span', 'rn-dchip rn-chg', 'Cambia')); dr.append(row); mb.append(dr, el('span', 'rn-lab', 'Dónde se ve el nombre nuevo'));
  const where = el('div', 'rn-where'); for (const [k, a, b] of L.whereRows(t.kind, t.kind === 'brand' ? r.targets.filter((x) => x.kind === 'branch').map((x) => x.name) : [])) { const w = el('div', 'rn-w'); w.append(ic(k === 'store' ? 'store' : k), document.createTextNode(a), el('span', null, b)); where.append(w); }
  const co = el('div', 'rn-callout'); co.append(ic('info'), el('div', null, `Se guarda sobre la versión que estás viendo. Si alguien cambió ${t.kind === 'brand' ? 'el restaurante' : 'la sucursal'} mientras revisabas, no se guarda nada y te mostramos el nombre actual.`));
  mb.append(where, co);
  const mf = el('div', 'rn-mfoot'); const go = btn('accent', 'Guardar nombre', doRename); go.disabled = r.phase === 'sending';
  mf.append(btn('ghost', 'Volver', () => { r.confirm = false; render(); }), go);
  m.append(mh, mb, mf); sc.append(m); return sc;
}
async function doRename() {
  const r = S.rename; if (!r || r.phase === 'sending') return;
  const t = r.targets[r.at]; const proposal = r.value.trim();
  const body = L.renameBody({ opId: r.opId, kind: t.kind, id: t.id, name: proposal, expected: t.expected });
  r.phase = 'sending'; r.sent = proposal; render();
  const g = snap();
  for (let attempt = 0; attempt < 3; attempt++) {
    let res; try { res = await call('adminRename', g, { body }); } catch (_) { return; }
    if (!g.alive() || S.rename !== r) return;
    const k = L.classify(res);
    if (k.kind === 'retry' || k.kind === 'unknown') continue;   // op-keyed: the SAME request (a replay answers the committed outcome)
    r.phase = null; r.confirm = false;
    if (k.kind === 'forbidden') { forbid(); return; }
    if (k.kind === 'refused') {
      if (k.code === 'name_taken') { r.taken = proposal; render(); return; }
      if (k.code === 'brand_closing') { r.refusal = 'brand_closing'; render(); return; }   // the brand is being deleted: nothing to re-read
      r.refusal = k.code === 'stale_branch' ? 'stale' : k.code; r.staleNote = r.refusal === 'stale' ? proposal : null;
      r.opId = opId();   // a NEW attempt only after the re-read settles (r3 §7 b)
      await rereadTargets(g, r); return;
    }
    t.name = proposal; r.value = proposal; r.opId = opId();
    r.status = k.kind === 'deferred' ? L.renameStatus('deferred') : null;
    if (k.kind === 'deferred') watchPublication(r, t); else savedToast(r);   // crop frame 3c: «Nombre guardado» survives the re-read's render
    await rereadTargets(g, r); return;
  }
  if (g.alive() && S.rename === r) await recoverRename(g, r, proposal);   // still unknown: the fresh read decides
}
async function rereadTargets(g, r) {
  let res; try { res = await call('adminGetBrand', g, { body: { brand_id: r.brandId } }); } catch (_) { return false; }
  if (!g.alive() || S.rename !== r) return false;
  const k = L.classify(res);
  if (k.kind === 'forbidden') { forbid(); return false; }   // codex #635-1: access revoked between the write and its re-read
  const data = k.kind === 'committed' ? L.parseDetail(k.body) : null;
  if (data) { const cur = r.targets[r.at]; r.targets = targetsOf(data); const i = r.targets.findIndex((x) => x.kind === cur.kind && x.id === cur.id); r.at = i < 0 ? 0 : i; if (!r.taken) r.value = r.targets[r.at].name; r.brandName = data.brand.name; }
  render(); return !!data;
}
// codex #635-2/3: an op-keyed rename whose answer never arrived (three losses, or the page was left mid-write) — the read decides.
// Landed ⇒ saved, and the key ROTATES (the next proposal is a new operation). Not landed ⇒ the editor is usable again with the SAME
// key (a resend can only replay or apply the same proposal).
// codex #637-2: the phase stays «sending» (the page is held) until the read's answer is APPLIED; a page left mid-read restarts it.
async function recoverRename(g, r, proposal) {
  const ok = await rereadTargets(g, r);
  if (!g.alive() || S.rename !== r) return;
  r.phase = null; r.confirm = false; r.refusal = null;
  if (ok && r.targets[r.at].name === proposal) { r.opId = opId(); r.value = proposal; savedToast(r); }
  render();
}
// frame 3c: committed but the projection republish is pending — re-read a few times; mint once the read says published (brand.projection, 5f G6-b FINAL 9b3301034)
function watchPublication(r, t) {
  const g = snap(); let n = 0;
  const tick = async () => {
    if (!g.alive() || S.rename !== r) return;
    n += 1;
    let res; try { res = await call('adminGetBrand', g, { body: { brand_id: r.brandId } }); } catch (_) { return; }
    if (!g.alive() || S.rename !== r) return;
    const k = L.classify(res);
    if (k.kind === 'forbidden') { forbid(); return; }   // codex #635-1: no further poll
    const data = k.kind === 'committed' ? L.parseDetail(k.body) : null;
    const pub = data ? L.publishedAt(data) : null;
    if (pub) { r.status = L.renameStatus('published', pub.at); render(); return; }
    if (n >= 12) { r.status = L.renameStatus('late'); render(); return; }
    setTimeout(tick, 5000);
  };
  setTimeout(tick, 5000);
}

// ── «Configuración de plataforma» (G6-c frames 1, 3, 4 + G6-e E5) — wire = 5f S2 (13a55a2ed): every write is followed by a re-read.
// Rewards is B6 and undecided: no row is drawn for it in the dark build (no value exists to show; rule 8). The live WhatsApp preview
// stays PARKED (advisor 12-04). «Publicar ahora» = adminPublishConfig; its projection_conflict box is crop W4W2U8Jd frame A (owner 12-05).
function openConfig() {
  const d = S.detail; if (!d || !d.data) return;
  bump();
  S.config = { brandId: d.brandId, brandName: d.data.brand.name, branches: cfgBranches(d.data), at: 0, mode: 'overview', draft: null, step: 1, confirm: false, phase: null, refusal: null, fieldErr: {}, toast: null };
  S.page = 'config'; render();
}
const cfgBranches = (data) => data.branches.map((b) => ({ rid: b.rid, name: b.name, config: b.config || null }));
function leaveConfig() {
  const c = S.config; if (c && c.phase === 'sending') return;
  const id = c ? c.brandId : null; S.config = null;
  if (id) openDetail(id); else { S.page = 'list'; render(); }
}
async function rereadConfig(g, c) {
  let res; try { res = await call('adminGetBrand', g, { body: { brand_id: c.brandId } }); } catch (_) { return false; }
  if (!g.alive() || S.config !== c) return false;
  const k = L.classify(res);
  if (k.kind === 'forbidden') { forbid(); return false; }
  const data = k.kind === 'committed' ? L.parseDetail(k.body) : null;
  if (!data) return false;
  const rid = c.branches[c.at] && c.branches[c.at].rid;
  c.branches = cfgBranches(data); c.brandName = data.brand.name;
  const i = c.branches.findIndex((b) => b.rid === rid); c.at = i < 0 ? 0 : i;
  return true;
}
function cfgHead(title, lede, crumbTail) {
  const back = button('rs-back', null, crumbTail ? () => cfgMode('overview') : leaveConfig); back.append(ic('back'), document.createTextNode(crumbTail ? 'Configuración de plataforma' : S.config.brandName));
  const top = el('div', 'rs-top'); const left = el('div'); const h1 = el('h1', null, title); h1.append(pillAdm());
  left.append(h1, lede); top.append(left); return [back, top];
}
function scopeLede(text) { const c = S.config; const b = c.branches[c.at]; const p = el('p', 'rs-lede'); p.append(el('b', null, `${c.brandName} · ${b.name}.`), document.createTextNode(` ${text}`)); return p; }
function cfgMode(mode) {
  const c = S.config; if (!c || c.phase === 'sending') return;
  const b = c.branches[c.at];
  c.mode = mode; c.confirm = false; c.refusal = mode === 'overview' ? c.refusal : null; c.fieldErr = {};
  if (mode === 'wa') c.draft = { ...b.config.whatsapp_copy };
  else if (mode === 'rt') c.draft = { ...b.config.ready_time };
  else if (mode === 'init') { c.draft = CL.newInitDraft(); c.step = 1; c.refusal = null; }
  else c.draft = null;
  render();
}
function renderConfig(rs) {
  const c = S.config;
  if (c.mode === 'wa' || c.mode === 'rt') { renderSection(rs); return; }
  if (c.mode === 'init') { renderInit(rs); return; }
  const lede = el('p', 'rs-lede'); lede.append(document.createTextNode('Lo que Sherpa define para '), el('b', null, c.brandName), document.createTextNode(': sus recompensas, los mensajes de WhatsApp que recibe el cliente y el tiempo base de «listo». Los dueños lo ven en su portal, solo lectura.'));
  rs.append(...cfgHead('Configuración de plataforma', lede));
  if (c.refusal === 'stale_init') rs.append(refuseBox('Alguien más configuró esta sucursal antes', 'Tus valores no se guardaron. La página volvió a leer y muestra lo que quedó guardado. Si querés cambiar algo, editá cada sección.'));
  else if (c.refusal === 'stale') rs.append(refuseBox('Alguien más guardó antes', 'Tus cambios no se guardaron. La página volvió a leer y muestra la versión actual; volvé a editar sobre ella.'));
  else if (c.refusal) { const [t, s] = L.saveRefusalCopy(c.refusal); rs.append(refuseBox(t, s)); }
  const sect = el('div', 'rs-sect'); sect.append(el('h2', null, 'Por sucursal'), el('span', 'rs-cnt', L.countText(c.branches.length))); rs.append(sect);
  const seg = el('div', 'rs-seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Sucursal');
  c.branches.forEach((b, i) => { const x = button(i === c.at ? 'rs-segon' : null, b.name, () => { if (c.phase === 'sending') return; c.at = i; c.refusal = null; c.pubFail = null; render(); }); x.setAttribute('aria-pressed', String(i === c.at)); seg.append(x); });
  const sw = el('div', 'rs-segwrap'); sw.append(el('span', 'rs-lab', 'Sucursal'), seg); rs.append(sw);
  const b = c.branches[c.at]; const st = CL.configStateOf(b && b.config);
  if (st.kind === 'first') {
    const row = el('div', 'rs-crow rs-unset'); const t = el('span', 'rs-t'); t.append(el('b', null, b.name), el('s', null, 'Mensajes de WhatsApp y tiempo listo'));
    const v = el('span', 'rs-crv'); v.append(chip({ cls: 'neu', label: 'Sin configurar' }), el('em', null, ' · No hay valores por defecto: se escriben la primera vez'));
    // gated (advisor 12-03): the schema requires ready_line and no default may be invented, so init waits for the owner's answer
    const go = el('span', 'rs-go'); const first = btn('accent', 'Configurar por primera vez', READY_LINE_SHOWN ? () => cfgMode('init') : null); first.disabled = !READY_LINE_SHOWN; go.append(first);
    row.append(t, v, go); rs.append(row);
    if (!READY_LINE_SHOWN) rs.append(el('p', 'rs-cgate', 'Disponible cuando se defina la frase de «en camino».'));
    const f = el('div', 'rs-cfoot'); f.append(el('span', 'rs-cfn', 'Hasta que la configurés, esta sucursal no se puede activar: el punto «Configuración de plataforma al día» de su lista queda pendiente.')); rs.append(f);
  } else if (st.kind === 'invalid') {
    rs.append(refuseBox('La configuración guardada no es válida', 'Desde acá no se puede editar.'));
  } else if (st.kind === 'unknown') {
    rs.append(refuseBox('No pudimos leer la configuración de esta sucursal', 'Volvé a intentar.', [btn('', COPY.retry, () => { const g = snap(); rereadConfig(g, c).then((ok) => { if (ok) render(); }); }, 'refresh')]));
  } else {
    const line = CL.statusLine(b.config, Date.now());   // G6-c frame 1 + crop, drawn literally (advisor 12-05)
    const s = el('div', `rs-cstatus${line.kind === 'unpublished' ? ' rs-drift' : ''}`);
    const cs = el('span'); const ch = chip({ cls: line.chip[0], label: line.chip[1] }); ch.prepend(el('i', `rs-cdot rs-cdot-${line.chip[0]}`)); cs.append(ch);   // the drawn dot (D1)
    const v = el('span'); v.append(el('b', null, line.version)); if (line.sub) v.append(document.createTextNode(' '), el('span', 'rs-sub', line.sub));
    s.append(cs, v);
    if (line.kind === 'unpublished') { const sending = c.phase === 'sending' && c.sent && c.sent.kind === 'publish'; const p = button('rs-act', null, sending ? null : publishNow); p.append(document.createTextNode('Publicar ahora '), ic('chev')); p.disabled = sending; s.append(p); }
    rs.append(s);
    if (c.pubFail === b.rid && line.kind === 'unpublished') rs.append(refuseBox(`No se pudo publicar la versión${NB}${st.rev}`, 'Los cambios están guardados, pero la app no usa esta versión. Probá de nuevo.', [btn('', 'Volver a intentar', publishNow, 'refresh')], true));
    const wa = CL.waRowParts(b.config.whatsapp_copy);
    const v1 = el('span', 'rs-crv'); v1.append(document.createTextNode('Emoji de los productos '), el('em', null, wa.items)); if (READY_LINE_SHOWN) v1.append(document.createTextNode(' · '), el('q', null, wa.ready)); if (wa.ack) v1.append(document.createTextNode(' · respuesta '), el('em', null, wa.ack));
    rs.append(cfgRow('Mensajes de WhatsApp', 'Lo que lee el cliente', v1, () => cfgMode('wa')), cfgRow('Tiempo listo', `Base del «listo en N${NB}min»`, el('span', 'rs-crv', CL.rtRowText(b.config.ready_time)), () => cfgMode('rt')));
    // G6-c frame 1: the drawn footnote under the rows (missed at G6-a; advisor 12-06, rule 14) — the same quiet foot as the unset branch
    const foot = el('div', 'rs-cfoot'); foot.append(el('span', 'rs-cfn', 'Cada cambio se guarda como una versión nueva y se publica a la app en el mismo paso. Si algo queda sin publicar, acá lo ves y lo publicás.')); rs.append(foot);
  }
  if (c.toast) { const t = el('div', 'toast rs-toast show'); t.setAttribute('role', 'status'); t.append(ic('check'), document.createTextNode(c.toast)); rs.append(t); }
}
function cfgRow(title, sub, value, onClick) {
  const r = button('rs-crow', null, onClick); const t = el('span', 'rs-t'); t.append(el('b', null, title), el('s', null, sub));
  const go = el('span', 'rs-go'); go.append(document.createTextNode('Editar '), ic('chev')); r.append(t, value, go); return r;
}
// one text field of the WhatsApp phrases; long/chars errors show live, a missing value is the disabled button's job (E5 note 4)
function waField(key, label, hint, placeholder, { init }) {
  const c = S.config; const val = c.draft[key] || '';
  const live = CL.waErrors({ ...c.draft, [key]: val }, { init: false })[key];
  const server = c.fieldErr[key];
  const msg = server ? CL.fieldMsg(key, server, { server: true }) : live && live !== 'required' ? CL.fieldMsg(key, live) : null;
  const inp = textInput(`cfg-${key}`, val, (v) => { c.draft[key] = v; delete c.fieldErr[key]; c.confirm = false; syncCfgButtons(); }, { bad: !!msg });
  const i = inp.querySelector('input'); i.placeholder = placeholder; i.maxLength = (CL.LIMITS[key][1]) + 20;
  return field(label, inp, hint, msg, init ? { req: '· obligatorio' } : {});
}
// ready_line is ON HOLD (advisor 12-03): no live message uses it (tplDriverAssigned has no caller); the owner decides. Until then it is
// neither shown nor edited: a section save passes the branch's current value through unchanged (the schema requires the key).
const READY_LINE_SHOWN = false;
function waFields(init) {
  const all = [waField('items_emoji', 'Emoji de los productos', 'Va delante de la lista de productos en «Pedido recibido» y en «Listo para recoger». Un emoji; hasta 8 caracteres.', 'Escribí un emoji', { init }),
    waField('ready_line', 'Frase de «listo»', 'Abre el mensaje cuando el repartidor sale con el pedido. Entre 1 y 120 caracteres, sin «<» ni «>».', 'Escribí la frase que abre el mensaje', { init }),
    waField('ack_emoji', 'Emoji de la respuesta automática', init ? 'Cierra el «¡Con gusto!» que responde el WhatsApp del restaurante. Un emoji; hasta 8 caracteres.' : 'Cierra el «¡Con gusto!» que responde el WhatsApp del restaurante. Opcional; hasta 8 caracteres.', 'Escribí un emoji', { init })];
  return READY_LINE_SHOWN ? all : [all[0], all[2]];
}
function minStepper(rt) {
  const c = S.config; const set = (v) => { c.draft = c.mode === 'init' ? { ...c.draft, ready_time: { ...c.draft.ready_time, cold_start_min: v } } : { ...c.draft, cold_start_min: v }; delete c.fieldErr.cold_start_min; c.confirm = false; render(); };
  // G6-c frame 4 draws the portal's own «Tiempo de preparación» stepper (.step / .stepb / .val): the big number, «min», two separate buttons
  const s = el('div', 'step'); const minus = button('stepb', '−', () => set(CL.stepMin(rt.cold_start_min, -1)), { aria: 'Menos 1 minuto' }); minus.disabled = rt.cold_start_min === null;
  const val = el('div', rt.cold_start_min === null ? 'val rs-none' : 'val', rt.cold_start_min === null ? '—' : String(rt.cold_start_min)); val.append(el('span', null, 'min'));
  s.append(minus, val, button('stepb', '+', () => set(CL.stepMin(rt.cold_start_min, 1)), { aria: 'Más 1 minuto' }));
  return s;
}
function syncCfgButtons() {
  const c = S.config; if (!c || !S.root) return;
  const ok = c.mode === 'init' ? CL.initStepOk(c.draft, c.step) : c.mode === 'wa' ? !Object.keys(CL.waErrors(c.draft)).length && cfgChanged() : !Object.keys(CL.rtErrors(c.draft)).length && cfgChanged();
  const b = S.root.querySelector('#cfg-next'); if (b) b.disabled = !ok;
  for (const k of ['items_emoji', 'ready_line', 'ack_emoji']) {
    const w = S.root.querySelector(`#cfg-${k}-w`); if (!w || c.fieldErr[k]) continue;
    const src = c.mode === 'init' ? c.draft.whatsapp_copy : c.draft; const e = CL.waErrors(src)[k];
    const bad = !!e && e !== 'required'; w.classList.toggle('rs-bad', bad);   // the literal stays outside the classList call (portal-wiring's class scan)
  }
}
function cfgChanged() { const c = S.config; const b = c.branches[c.at]; const cur = c.mode === 'wa' ? b.config.whatsapp_copy : b.config.ready_time; return !CL.sectionLanded({ x: cur }, 'x', c.mode === 'wa' ? { items_emoji: (c.draft.items_emoji || '').trim(), ready_line: (c.draft.ready_line || '').trim(), ack_emoji: (c.draft.ack_emoji || '').trim() } : c.draft); }
function cfoot(help, backLabel, onBack, nextLabel, onNext, ok) {
  const f = el('div', 'rs-ffoot'); f.append(el('span', 'rs-help', help));
  const a = el('div', 'rs-acts'); const n = btn('accent', nextLabel, onNext); n.id = 'cfg-next'; n.disabled = !ok; a.append(btn('ghost', backLabel, onBack), n); f.append(a); return f;
}
// frames 3–4: one section editor, then the diff, then ONE write bound to the source_rev read
function renderSection(rs) {
  const c = S.config; const b = c.branches[c.at]; const isWa = c.mode === 'wa';
  rs.append(...cfgHead(isWa ? 'Mensajes de WhatsApp' : 'Tiempo listo', scopeLede(isWa ? 'Las tres frases propias del restaurante dentro de los mensajes que Sherpa manda al cliente. El resto del mensaje es igual para todos.' : `Cómo Sherpa estima el «listo en N${NB}min» que ve el cliente cuando el modelo todavía no conoce a esta sucursal.`), true));
  const cards = el('div', 'rs-cards');
  if (c.confirm) { cards.append(sectionConfirm(b)); rs.append(cards); return; }
  if (isWa) {
    const ok = !Object.keys(CL.waErrors(c.draft)).length && cfgChanged();
    cards.append(card('Las frases', null, ...waFields(false), cfoot('Nada se manda hasta que guardés.', 'Cancelar', () => cfgMode('overview'), 'Revisar', () => { c.confirm = true; render(); }, ok)));
  } else {
    const two = el('div', 'rs-two');
    two.append(card('Tiempo base', null, el('p', 'rs-help', 'Minutos que se usan cuando no hay historial suficiente: una sucursal nueva, un producto nuevo o una hora del día sin datos. Con historial, el modelo aprende solo y este valor deja de usarse.'), minStepper(c.draft),
      el('span', 'rs-fnote', `Entre 1 y 180${NB}min. No es el «Tiempo de preparación» que el dueño edita en Sucursales: ese lo confirma la cocina pedido por pedido; este alimenta la estimación de la app.`)));
    const sw = el('div', 'rs-sw'); const t = el('div'); t.append(el('span', 'rs-t', 'Aprender por producto y hora del día'), el('span', 'rs-s', 'Encendido: el modelo estima con el historial de cada producto y franja horaria, y cae al tiempo base cuando no alcanza. Apagado: siempre usa el tiempo base.'));
    const tog = button(c.draft.has_items_schema === true ? 'rs-tog rs-togon' : 'rs-tog', null, () => { c.draft = { ...c.draft, has_items_schema: !c.draft.has_items_schema }; render(); }, { aria: 'Predicción por producto' }); tog.setAttribute('aria-pressed', String(c.draft.has_items_schema === true)); tog.append(el('i'));
    sw.append(t, tog);
    const callout = el('div', 'rs-callout'); callout.append(ic('info'), el('div', null, 'Encendelo solo cuando el catálogo de la marca ya pasó la certificación de identidad de productos. Sin ella el modelo no puede reconocer los productos y la estimación quedaría igual que apagado.'));
    const ok = !Object.keys(CL.rtErrors(c.draft)).length && cfgChanged();
    two.append(card('Predicción por producto', null, sw, callout, c.fieldErr.cold_start_min || c.fieldErr.has_items_schema ? el('span', 'rs-ferr', CL.fieldMsg(c.fieldErr.cold_start_min ? 'cold_start_min' : 'has_items_schema', c.fieldErr.cold_start_min || c.fieldErr.has_items_schema, { server: true })) : null,
      cfoot('Aplica a los pedidos nuevos de esta sucursal desde que guardés.', 'Cancelar', () => cfgMode('overview'), 'Revisar', () => { c.confirm = true; render(); }, ok)));
    cards.append(two);
  }
  rs.append(cards);
}
function dchipRow(k, was, now) {
  const r = el('div', 'rs-drow'); r.append(el('span', 'rs-k', k));
  const v = el('span', 'rs-v'); if (was !== now && was !== null) v.append(el('span', 'rs-was', was), document.createTextNode(' ')); v.append(document.createTextNode(now));
  r.append(v, el('span', `rs-dchip ${was === null ? 'rs-new' : was === now ? 'rs-same' : 'rs-chg'}`, was === null ? 'Nuevo' : was === now ? 'Igual' : 'Cambia')); return r;
}
const waLabels = [['items_emoji', 'Emoji de los productos'], ...(READY_LINE_SHOWN ? [['ready_line', 'Frase de «listo»']] : []), ['ack_emoji', 'Emoji de la respuesta automática']];
const rtShown = (rt) => [['Tiempo base', rt.cold_start_min === null ? '—' : `${rt.cold_start_min}${NB}min`], ['Predicción por producto', rt.has_items_schema ? 'Encendida' : 'Apagada']];
function sectionConfirm(b) {
  const c = S.config; const list = el('div', 'rs-drows');
  if (c.mode === 'wa') { const cur = b.config.whatsapp_copy; for (const [k, l] of waLabels) list.append(dchipRow(l, cur[k] || '—', (c.draft[k] || '').trim() || '—')); }
  else { const was = rtShown(b.config.ready_time); rtShown(c.draft).forEach(([l, v], i) => list.append(dchipRow(l, was[i][1], v))); }
  const callout = el('div', 'rs-callout rs-lav'); callout.append(ic('info'), el('div', null, `Se guarda una versión nueva de la configuración de ${b.name} y se publica a la app. Aplica a los pedidos nuevos; los pedidos ya hechos no cambian.`));
  const saving = c.phase === 'sending';
  const go = btn('accent', saving ? 'Guardando…' : 'Guardar', saving ? null : () => saveSection(), 'check'); go.disabled = saving;
  const f = el('div', 'rs-ffoot'); f.append(el('span', 'rs-help', 'Queda registrado en el historial, con la fecha y la hora.')); const a = el('div', 'rs-acts'); a.append(btn('ghost', 'Volver', saving ? null : () => { c.confirm = false; render(); }), go); f.append(a);
  return card('Revisá antes de guardar', `Versión ${b.config.source_rev}`, list, callout, f);
}
async function saveSection() {
  const c = S.config; if (!c || c.phase === 'sending') return;
  const b = c.branches[c.at]; const section = c.mode === 'wa' ? 'whatsapp_copy' : 'ready_time';
  const body = CL.sectionBody(b.rid, section, c.draft, b.config.source_rev);
  c.phase = 'sending'; c.sent = { kind: 'section', section, body }; render();
  const g = snap();
  for (let attempt = 0; attempt < 3; attempt++) {
    let res; try { res = await call('adminSetConfigSection', g, { body }); } catch (_) { return; }
    if (!g.alive() || S.config !== c) return;
    const k = L.classify(res);
    if (k.kind === 'forbidden') { forbid(); return; }
    if (k.kind === 'retry') continue;   // nothing committed: the SAME request (expected_rev protects it)
    if (k.kind === 'unknown') {   // the read decides: ours landed ⇒ saved; the rev unchanged ⇒ nothing happened, resend the same; else stale
      if (!(await rereadConfig(g, c))) continue;
      const now = c.branches.find((x) => x.rid === b.rid);
      if (now && CL.sectionLanded(now.config, section, body.value)) { cfgSaved(c, 'Cambios guardados'); return; }
      if (now && now.config && now.config.source_rev === body.expected_rev) continue;
      cfgStale(c, 'stale'); return;
    }
    if (k.kind === 'refused') {
      const inv = CL.invalidField(k.body || { error: k.code });
      if (inv && inv.section === section) { c.phase = null; c.confirm = false; if (inv.field) c.fieldErr[inv.field] = 'required'; render(); return; }
      if (k.code === 'committed_publication_deferred') { await rereadConfig(g, c); cfgSaved(c, 'Cambios guardados'); return; }   // saved; the read shows «sin publicar»
      if (k.code === 'stale') { await rereadConfig(g, c); cfgStale(c, 'stale'); return; }
      if (k.code === 'init_required') { await rereadConfig(g, c); c.phase = null; cfgMode('overview'); return; }
      c.phase = null; c.confirm = false; await rereadConfig(g, c); cfgStale(c, k.code); return;   // codex #635-6: the code is kept, never relabelled «stale»
    }
    await rereadConfig(g, c); cfgSaved(c, 'Cambios guardados'); return;   // committed or committed_publication_deferred: the read shows which
  }
  if (g.alive() && S.config === c) await settleConfig(g, c, c.sent);
}
// «Publicar ahora» (5f S2 adminPublishConfig { rid, expected_rev } → 200 | 409 stale | projection_conflict | init_required | source_invalid
// | 404 not_found | 503 audit_voided). The source is not changed; the page re-reads after every answer. stale (someone saved after the read,
// or the source moved mid-publish) ⇒ the approved stale box; projection_conflict ⇒ crop W4W2U8Jd frame A, «Volver a intentar» re-sends
// with the re-read rev; a lost answer ⇒ the read decides (settleConfig), never a blind resend.
async function publishNow() {
  const c = S.config; if (!c || c.phase === 'sending') return;
  const b = c.branches[c.at]; if (!b || !b.config) return;
  const body = { rid: b.rid, expected_rev: b.config.source_rev };
  c.phase = 'sending'; c.sent = { kind: 'publish', body }; c.refusal = null; c.pubFail = null; render();
  const g = snap();
  for (let attempt = 0; attempt < 3; attempt++) {
    let res; try { res = await call('adminPublishConfig', g, { body }); } catch (_) { return; }
    if (!g.alive() || S.config !== c) return;
    const k = L.classify(res);
    if (k.kind === 'forbidden') { forbid(); return; }
    if (k.kind === 'retry') continue;   // audit_voided: nothing projected; the SAME request
    if (k.kind === 'unknown') break;    // the read decides
    if (k.kind === 'refused' && k.code === 'not_found') { c.phase = null; leaveConfig(); return; }
    await rereadConfig(g, c);
    if (!g.alive() || S.config !== c) return;
    if (k.kind === 'refused') {   // stale ⇒ the approved stale box (its code); init_required / source_invalid ⇒ the re-read shows the state
      c.phase = null; c.confirm = false;
      if (k.code === 'projection_conflict') c.pubFail = body.rid;
      else if (k.code !== 'init_required' && k.code !== 'source_invalid') c.refusal = k.code;
      render(); return;
    }
    c.phase = null; render(); return;   // committed: the read shows «Publicado»
  }
  if (g.alive() && S.config === c) await settleConfig(g, c, c.sent);
}
function cfgSaved(c, text) { c.phase = null; c.mode = 'overview'; c.confirm = false; c.draft = null; c.refusal = null; c.toast = text; render(); setTimeout(() => { if (S.config === c) { c.toast = null; render(); } }, 4000); }
// codex #635-2 / #637-1/2: a config write whose answer never arrived (lost, or the page was left mid-write). The page stays held until
// the read's answer is applied: ours landed ⇒ saved; the rev moved ⇒ someone else saved — stale, the old draft is dropped and NEVER
// resent over the newer version; the rev unchanged ⇒ nothing happened, the draft stays (a resend carries the same expected_rev).
async function settleConfig(g, c, sent) {
  const read = await rereadConfig(g, c);
  if (!g.alive() || S.config !== c) return;
  const now = read && sent ? c.branches.find((x) => x.rid === sent.body.rid) : null;
  if (now && sent.kind === 'publish') {
    if (!now.config || now.config.source_rev !== sent.body.expected_rev) { cfgStale(c, 'stale'); return; }   // the source moved: never resent
  } else if (now && sent.kind === 'section') {
    if (CL.sectionLanded(now.config, sent.section, sent.body.value)) { cfgSaved(c, 'Cambios guardados'); return; }
    if (!now.config || now.config.source_rev !== sent.body.expected_rev) { cfgStale(c, 'stale'); return; }
  } else if (now) {
    if (CL.initLanded(now.config, sent.body.value)) { cfgSaved(c, 'Configuración guardada'); return; }
    if (CL.configStateOf(now.config).kind !== 'first') { cfgStale(c, 'stale_init'); return; }
  }
  c.phase = null; c.confirm = false; render();
}
const recoverConfig = (g, c) => settleConfig(g, c, c.sent);
function cfgStale(c, kind) { c.phase = null; c.mode = 'overview'; c.confirm = false; c.draft = null; c.refusal = kind; render(); }
// G6-e E5: the first time — WhatsApp → Tiempo listo → Revisá → ONE create-only write
const INIT_STEPS = ['Mensajes de WhatsApp', 'Tiempo listo', 'Revisá'];
function initSteps(on) {
  const d = el('div', 'rs-steps rs-three'); INIT_STEPS.forEach((s, i) => { const k = i + 1; const st = el('div', `rs-step ${k < on ? 'rs-done' : k === on ? 'rs-on' : ''}`.trim()); const num = el('span', k < on ? 'rs-num rs-numdone' : k === on ? 'rs-num rs-numon' : 'rs-num'); if (k < on) num.append(ic('check')); else num.textContent = String(k); st.append(num, el('span', null, s)); d.append(st); });
  return d;
}
function renderInit(rs) {
  const c = S.config; const b = c.branches[c.at];
  rs.append(...cfgHead('Configurar por primera vez', scopeLede('Dos pasos y una revisión. No hay valores por defecto: cada campo lo escribís vos. Nada se guarda hasta «Guardar configuración».'), true), initSteps(c.step));
  const cards = el('div', 'rs-cards');
  if (c.step === 1) {
    const saved = c.draft.whatsapp_copy; const view = { ...c, draft: saved };
    const prev = S.config; S.config = view; const fields = waFields(true); S.config = prev;   // the builder reads S.config.draft; view.draft IS c.draft.whatsapp_copy, so its writes land there
    cards.append(card('Las frases', null, ...fields, cfoot('Las tres frases son obligatorias. «Continuar» se habilita cuando estén las tres.', 'Cancelar', () => cfgMode('overview'), 'Continuar', () => { c.step = 2; render(); }, CL.initStepOk(c.draft, 1))));
  } else if (c.step === 2) {
    const rt = c.draft.ready_time; const two = el('div', 'rs-two');
    const minErr = c.fieldErr.cold_start_min ? el('span', 'rs-ferr', CL.fieldMsg('cold_start_min', c.fieldErr.cold_start_min, { server: true })) : null;
    two.append(card('Tiempo base', null, el('p', 'rs-help', 'Minutos que se usan cuando no hay historial suficiente: una sucursal nueva, un producto nuevo o una hora del día sin datos.'), minStepper(rt), minErr, el('span', 'rs-fnote', `Obligatorio. Entre 1 y 180${NB}min. No es el «Tiempo de preparación» que el dueño edita en Sucursales.`)));
    const choice = el('div', 'rs-choice'); choice.setAttribute('role', 'radiogroup'); choice.setAttribute('aria-label', 'Predicción por producto');
    for (const [val, t, s] of [[false, 'Apagada', 'Siempre usa el tiempo base.'], [true, 'Encendida', 'Estima con el historial de cada producto y franja horaria; cae al tiempo base cuando no alcanza. Solo con el catálogo certificado.']]) {
      const o = button(`rs-opt ${rt.has_items_schema === val ? 'rs-opton' : ''}`, null, () => { c.draft.ready_time = { ...rt, has_items_schema: val }; delete c.fieldErr.has_items_schema; render(); });
      o.setAttribute('role', 'radio'); o.setAttribute('aria-checked', String(rt.has_items_schema === val)); const sp = el('span'); sp.append(document.createTextNode(t), el('small', null, s)); const rd = el('span', 'rs-rd'); if (rt.has_items_schema === val) rd.append(el('i')); o.append(rd, sp);   // the radio dot is a real element (portal-look: no ::after colour) choice.append(o);
    }
    const hisErr = c.fieldErr.has_items_schema ? el('span', 'rs-ferr', CL.fieldMsg('has_items_schema', c.fieldErr.has_items_schema, { server: true })) : null;
    two.append(card('Predicción por producto', null, el('p', 'rs-help', 'Elegí una opción. No hay valor por defecto.'), choice, hisErr, cfoot('«Revisar» se habilita con el tiempo base y una opción elegida.', 'Volver', () => { c.step = 1; render(); }, 'Revisar', () => { c.step = 3; render(); }, CL.initStepOk(c.draft, 2))));
    cards.append(two);
  } else {
    const list = el('div', 'rs-drows'); const wa = c.draft.whatsapp_copy;
    for (const [k, l] of waLabels) list.append(dchipRow(l, null, (wa[k] || '').trim()));
    for (const [l, v] of rtShown(c.draft.ready_time)) list.append(dchipRow(l, null, v));
    const callout = el('div', 'rs-callout rs-lav'); callout.append(ic('info'), el('div', null, `Se crea la configuración de ${b.name} (versión${NB}1) y se publica a la app en el mismo paso. Después, cada sección se edita y se guarda por su cuenta.`));
    const saving = c.phase === 'sending';
    const go = btn('accent', saving ? 'Guardando…' : 'Guardar configuración', saving ? null : () => saveInit(), 'check'); go.disabled = saving;
    const f = el('div', 'rs-ffoot'); f.append(el('span', 'rs-help', 'Queda registrado en el historial, con la fecha y la hora.')); const a = el('div', 'rs-acts'); a.append(btn('ghost', 'Volver', saving ? null : () => { c.step = 2; render(); }), go); f.append(a);
    cards.append(card('Revisá antes de guardar', 'Versión 1 · primera configuración', list, callout, el('span', 'rs-fnote', 'Las recompensas quedan apagadas. Se definen después, en su propia sección, para toda la marca.'), f));
  }
  rs.append(cards);
}
async function saveInit() {
  const c = S.config; if (!c || c.phase === 'sending') return;
  const b = c.branches[c.at]; const body = CL.initBody(b.rid, c.draft.whatsapp_copy, c.draft.ready_time);
  c.phase = 'sending'; c.sent = { kind: 'init', body }; render();
  const g = snap();
  for (let attempt = 0; attempt < 3; attempt++) {
    let res; try { res = await call('adminInitConfig', g, { body }); } catch (_) { return; }
    if (!g.alive() || S.config !== c) return;
    const k = L.classify(res);
    if (k.kind === 'forbidden') { forbid(); return; }
    if (k.kind === 'retry') continue;
    if (k.kind === 'refused') {
      const inv = CL.invalidField(k.body || { error: k.code });
      if (inv) { c.phase = null; c.step = inv.step; if (inv.field) c.fieldErr[inv.field] = 'required'; render(); return; }
      if (k.code === 'committed_publication_deferred') { await rereadConfig(g, c); cfgSaved(c, 'Configuración guardada'); return; }
    }
    if (k.kind === 'committed' || k.kind === 'deferred') { await rereadConfig(g, c); cfgSaved(c, 'Configuración guardada'); return; }
    // unknown or stale: create-only, so a resend can only answer stale — the read decides whether OUR values landed (never a false «alguien más»)
    if (!(await rereadConfig(g, c))) continue;
    const now = c.branches.find((x) => x.rid === b.rid);
    if (now && CL.initLanded(now.config, body.value)) { cfgSaved(c, 'Configuración guardada'); return; }
    if (now && CL.configStateOf(now.config).kind === 'first') continue;   // nothing was created: the same create again
    cfgStale(c, 'stale_init'); return;
  }
  if (g.alive() && S.config === c) { c.phase = null; render(); }
}

// work kept while the view is unmounted: it holds every reload, so it must always be reachable
function keptWork() { return unresolvedCreate() || !!(S.rename && S.rename.phase === 'sending') || !!(S.config && S.config.phase === 'sending') || !!(S.correct && S.correct.phase === 'sending'); }

// ── registration (FIRST in the 'Sherpa' group: boot.js imports this before envio.js) ─────────────────────────────────────────
registerView({
  id: 'restaurantes',
  group: 'Sherpa',
  admin: true,
  label: 'Restaurantes',
  icon: NAV_ICON,
  visible: (sel) => RESTAURANTES_LIVE === true && !!sel && sel.platform_admin === true,
  revoke,
  mount(host, sel) {
    bump();
    if (sel.uid !== S.uid) Object.assign(S, { page: 'list', list: { status: 'idle', rows: null, foot: null }, create: null, detail: null, correct: null, rename: null, config: null, dels: {} });
    S.uid = sel.uid; S.host = host; S.root = el('div'); restoreDels(S.uid);   // a reload / self-update: the kept delete comes back
    host.replaceChildren(S.root);
    const cached = S.uid ? store.get(CACHE(S.uid)) : null;
    if (!S.list.rows && cached && Array.isArray(cached.rows)) { S.list.rows = cached.rows; S.list.status = 'ready'; }   // cached-first (rule 7)
    render();
    if (S.page === 'detail' && S.detail) loadDetail();
    else if (S.page === 'create' && S.create && (S.create.phase === 'sending' || S.create.phase === 'unknown')) submitCreate(true);   // left mid-send: the same request again
    else if (S.page === 'list') loadList();
    else if (S.page === 'rename' && S.rename && S.rename.phase === 'sending') recoverRename(snap(), S.rename, S.rename.sent);   // codex #635-2
    else if (S.page === 'config' && S.config && S.config.phase === 'sending') recoverConfig(snap(), S.config);
    else if (S.page === 'correct' && S.correct && S.correct.phase === 'sending') resumeCorrect();
  },
  unmount() {
    bump();
    if (S.host) S.host.replaceChildren();
    S.host = null; S.root = null;
  },
  canLeave: () => !unresolvedCreate() && !(S.detail && S.detail.phase === 'sending')
    && !(S.rename && S.rename.phase === 'sending') && !(S.config && S.config.phase === 'sending') && !(S.correct && S.correct.phase === 'sending'),
  pending: keptWork,
});

// closing or reloading the tab (the browser's back included): the browser's own prompt, only while a create is unresolved
window.addEventListener('beforeunload', (e) => { if (!unresolvedCreate()) return; e.preventDefault(); e.returnValue = ''; });
// another account signed in: nothing of the previous admin's stays, and its unresolved create never holds the new one's reload
document.addEventListener('portal:auth', (e) => { const uid = e && e.detail ? e.detail.uid : null; forgetDels(uid); if (uid !== S.uid) S.dels = {}; if (uid && S.uid && uid !== S.uid) { revoke(); S.uid = null; } });   // EVERY auth event removes the delete keys the event's uid does not own (null ⇒ all), mounted or not (#937-4, #939, #940-1)
// the SAME admin signed in again (Codex #918 P2): the sign-out hid the nav, and the shell's reload (its listener ran first) waits for the kept
// work — so the work comes back on screen with its nav entries; mount() resumes it as it does when the admin returns from another page
document.addEventListener('portal:signed-in', () => {
  if (!keptWork()) return;
  requestNavRefresh(); goto('restaurantes');
  // the phone's bar: ventas.js took it away at the sign-out. «Ventas» stays off, as in the sidebar, until the reload proves the owner again
  document.getElementById('mnventas').classList.add('hidden'); document.getElementById('mnav').classList.add('show');
});

export const _restaurantesState = S;   // test-only view of the state (never read by the page)
