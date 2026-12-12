// PORTAL-UI 1a (PLAN-portal-ui-slice1-sucursales r5 §5 + §11) — the shell: discovery (getMyBranches), the brand / branch
// switcher, the nav, and the ONE selection per page load.
//
//   • A selection = { brand_id, scope: rid | 'all' }, kept per uid in sessionStorage. Changing it (switcher, a strip chip,
//     «Mi sucursal») writes it and RELOADS the page, guarded by canLeave() — so one page = one selection, and the editor /
//     Ventas listeners each fire at most once per page (no in-page selection race).
//   • canLeave() = the editor's self-update guard (unsaved draft, pending write, publish, review, focused field) AND the ops
//     screens' own dirty / in-flight state. Blocked → nothing changes and D13 shows.
//   • Boot runs on the FIRST portal:signed-in of a page; any later sign-in on the same page is a guarded reload (A1).
//   • Persisted state is cleared ONLY on sign-out or an account change — never on the initial auth restoration (A2).
//   • The editor opens (app.js openEditor) ONLY for a branch holding catalog.read_editor; Ventas rides on it, owner-only (A3).
import { getMyBranches } from './api.js';
import { token } from './auth.js';
import { openEditor, editorCanLeave } from './app.js';
import * as L from './branch-logic.js';
import * as B from './branch-1b-logic.js';
import { $, el, icon, svg, errBox, OFFLINE } from './ops-dom.js';
import { mountBranches } from './branches-view.js';
import { pauseLanding } from './pause-control.js';   // «Pausar pedidos» moved inside Sucursales (PLAN-portal-pausar-in-sucursales §2.3–§2.4)
import { mountAvailability } from './availability.js';
import { mountEquipos } from './equipos.js';

const SEL_KEY = (uid) => `sherpa.portal.sel.${uid}`;
const CACHE_KEY = (uid) => `sherpa.portal.branches.${uid}`;
const EDITOR_KEY = (uid, b) => `sherpa.portal.editor.${uid}.${b}`;
// a one-shot landing (Codex Inicio backfill item 7): «Revisar» on another branch's menu row selects that branch (the guarded reload) and
// asks the reloaded page to open on Productos instead of the home — set ONLY after canLeave agreed; consumed exactly ONCE at the landing
const LAND_KEY = (uid) => `sherpa.portal.land.${uid}`;
const BLOCKED_TEXT = 'Guardá o descartá tus cambios antes de cambiar de sucursal.';   // D13

const S = {
  uid: null, bootedUid: null, gen: 0,
  e1: null, partial: false, sel: null, view: 'menu', editorRid: null, sales: false, decision: null,
  reloadedOnce: false, waitTimer: null,
  busy: new Set(),            // ops requests in flight (pause / save / availability)
  dirty: new Set(),           // ops screens with unsaved edits
  views: {},
};

// ── storage (every access wrapped: private mode / blocked storage must never break the page) ──────────────────────────
const store = {
  get(k) { try { const v = sessionStorage.getItem(k); return v === null ? null : JSON.parse(v); } catch (_) { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* not worth failing over */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch (_) { /* nothing to do */ } },
};
function clearPersisted(uid) {
  if (!uid) return;
  store.del(SEL_KEY(uid));
  store.del(CACHE_KEY(uid));
  store.del(LAND_KEY(uid));
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) { const k = sessionStorage.key(i); if (k && k.startsWith(`sherpa.portal.editor.${uid}.`)) sessionStorage.removeItem(k); }
    sessionStorage.removeItem(`sherpa.portal.envio.${uid}`);   // ENVÍO (Codex r1 F4): the admin pricing cache never outlives its session
    sessionStorage.removeItem(`sherpa.portal.pin.${uid}`);     // G6 «Entrega con PIN»: the admin PIN-setting cache, the same rule
    sessionStorage.removeItem(`sherpa.portal.restaurantes.${uid}`);   // G6-a «Restaurantes»: the admin brand-list cache, the same rule
  } catch (_) { /* nothing to do */ }
}

// ── guards ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export function canLeave() {
  let editorOk = true;
  try { editorOk = editorCanLeave() === true; } catch (_) { editorOk = false; }
  return editorOk && S.busy.size === 0 && S.dirty.size === 0 && registeredCanLeave();
}
// codex 1a r1 P1-2: the self-update coordinator must ask the SAME composite question. app.js registered the editor-only
// adapter at import (above); registering here replaces it with one whose canReload is the editor's guard AND the ops
// screens' dirty / in-flight state — same notice copy as app.js's.
try {
  const SC = window.SherpaClient;
  if (SC && !SC.inert) SC.registerAdapter({ canReload: () => canLeave(), blockedNotice: 'Nueva versión: guardá tus cambios para actualizar' });
} catch (_) {
  /* the module never breaks the portal */
}
function showBlocked(on) {
  const n = $('scopenote');
  if (n) { n.textContent = on ? BLOCKED_TEXT : ''; n.classList.toggle('hidden', !on); }
  if (on) toast(BLOCKED_TEXT);
}
const reload = () => { try { window.location.reload(); } catch (_) { /* test harness */ } };
// A guarded reload: now if allowed, else D13 and a once-per-second re-check (never releases a pending write).
export function requestReload() {
  if (canLeave()) { reload(); return true; }
  showBlocked(true);
  if (!S.waitTimer) S.waitTimer = globalThis.setInterval(() => { if (canLeave()) { globalThis.clearInterval(S.waitTimer); S.waitTimer = null; reload(); } }, 1000);
  return false;
}
// a NEW selection → persisted, then a guarded reload. Blocked → nothing changes.
export function select(next) {
  if (!S.uid || !next) return false;
  if (!canLeave()) { showBlocked(true); return false; }   // refused: nothing is stored — no selection, no landing marker
  store.set(SEL_KEY(S.uid), { brand_id: next.brand_id, scope: next.scope });
  if (next.land === 'menu') store.set(LAND_KEY(S.uid), 'menu');
  reload();
  return true;
}

// ── toast ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
let toastTimer = null;
export function toast(text) {
  const t = $('opstoast');
  if (!t) return;
  t.replaceChildren(icon('check'), document.createTextNode(text));
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ── auth lifecycle (§11 A1 / A2) ──────────────────────────────────────────────────────────────────────────────────────
document.addEventListener('portal:auth', (e) => {
  const uid = e && e.detail ? e.detail.uid : null;
  if (S.bootedUid !== null && (uid === null || uid !== S.bootedUid)) clearPersisted(S.bootedUid);   // sign-out / account change
  S.uid = uid;
  S.gen += 1;                                        // every in-flight ops response of the previous session is dropped
  if (uid === null) hideOpsChrome();
});

document.addEventListener('portal:signed-in', () => {
  if (S.bootedUid === null) { boot(); return; }
  // a later sign-in on this page: the NEW page reselects (A1); a reload held by unsaved work shows its notice IN the portal
  if (!requestReload()) document.dispatchEvent(new CustomEvent('portal:ready'));
});

// PLAN-portal-shell-no-shift R1 (option A): boot.js reveals the portal on this event — fired when the chrome is rendered, or
// when discovery ended in its empty / error state (including an exception anywhere in boot, Codex r1). ready() fires it once
// per page boot (later E1 answers repaint in place); the held-reload path above and boot.js's own deadline fallback may
// dispatch it again — boot.js reveals once per signed-in interval regardless.
let readied = false;
function ready() {
  if (readied) return;
  readied = true;
  document.dispatchEvent(new CustomEvent('portal:ready'));
}
// shell-wait r5 (A1/R2): the «Agotados ahora» strip answers AFTER discovery; revealed first, it then pushed the editor down
// (+82 px). r7: so did the catalog on a phone (the rail fills ABOVE the editor, +152 px). The portal is revealed once the
// strip's AND the catalog's first loads have settled (painted, failed or not needed) — under ONE bound, so a slow read never
// holds the card: after STRIP_WAIT_MS the portal shows as it stands (a later answer then shifts it — the accepted residual).
const STRIP_WAIT_MS = 1200;
function settleThenReady(...loads) {
  const pending = loads.filter(Boolean);
  if (readied || !pending.length) { ready(); return; }
  let done = false;
  const go = () => { if (done) return; done = true; ready(); };
  Promise.allSettled(pending).then(go, go);
  setTimeout(go, STRIP_WAIT_MS);
}
// boot.js's DISCOVERY deadline (Codex r1): discovery never ended → drop it (a late answer is ignored) and show the retry box.
document.addEventListener('portal:deadline', () => {
  if (readied) return;
  abandon();
  showBootError({ kind: 'Unavailable' });
});
// Codex r2 P1: before ANY recovery box, end every in-flight continuation — the shell's own discovery (S.gen) and the editor's
// (app.js's portal:abandon bumps its generation) — so a late success can never repaint over the box.
function abandon() {
  S.gen += 1;
  document.dispatchEvent(new CustomEvent('portal:abandon'));
}

// ── boot ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const decisionOf = (sel) => {
  if (!sel) return 'none';
  const rid = L.editorRidFor(sel, store.get(EDITOR_KEY(S.uid, sel.brand_id)));
  return JSON.stringify({ rid, sales: L.salesFor(sel, rid), b: sel.brand.branches.map((x) => [x.rid, x.caps]) });
};

// Codex r1 P1: an exception ANYWHERE in boot (a cached / fresh apply, renderChrome / renderViews) ends in the retry box and
// the reveal — the card is never the end state. It is logged, not swallowed.
async function boot() {
  try { await bootSteps(); } catch (e) {
    console.error('portal boot', e && e.message);
    abandon();
    showBootError({ kind: 'Unavailable' });
  }
}
async function bootSteps() {
  S.bootedUid = S.uid;
  const gen = S.gen;
  const uid = S.uid;
  const cached = store.get(CACHE_KEY(uid));
  if (cached && Array.isArray(cached.branches)) apply(cached);
  let fresh;
  try {
    fresh = await getMyBranches({ token, assertLive: () => { if (gen !== S.gen) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); } });
  } catch (err) {
    if (gen !== S.gen || (err && err.kind === 'obsolete')) return;
    if (!S.e1) showBootError(err);
    return;
  }
  if (gen !== S.gen) return;
  // codex 1a r1 P2-4: a reply with a DEGRADED row (one branch's read failed) is partial — it never replaces the cached list
  // or the persisted selection, and never reads as «no administra ningún local». (An access outage is E1's 503, above.)
  const partial = Array.isArray(fresh && fresh.branches) && fresh.branches.some((b) => b && b.degraded);
  if (!partial) store.set(CACHE_KEY(uid), fresh);
  if (!S.e1) { apply(fresh, { persist: !partial }); return; }
  if (partial) { dropAdminIfGone(fresh); return; }
  const sel = B.resolveSelection1b(fresh, store.get(SEL_KEY(uid)));
  if (decisionOf(sel) !== S.decision && !S.reloadedOnce) {   // the caps changed
    S.reloadedOnce = true;
    if (requestReload()) return;
    // PORTAL-UI 1b (codex 1b r2 #1): the reload is DEFERRED by unsaved work — with 1b in play (W on before or now) the fresh caps
    // are applied right away, so every 1b gate (open modals, editors, submits) reads the revoked state. W off throughout → 1a.
    if (!B.writesOn(S.e1) && !B.writesOn(fresh)) return;
    applyDeferred(fresh, sel);
    return;
  }
  S.e1 = fresh; S.sel = sel;
  renderChrome();
  renderViews();
}

// ENVÍO (Codex r1 F4): platform_admin is a DISPLAY hint, and its removal lands even on a partial answer (which otherwise never
// replaces the cached list): the cached flag is dropped and the admin nav re-evaluated — never the other way round (a partial
// answer can't grant it).
function dropAdminIfGone(fresh) {
  if (!S.e1 || S.e1.platform_admin !== true || (fresh && fresh.platform_admin === true)) return;
  const { platform_admin: _gone, ...rest } = S.e1;
  S.e1 = rest;
  const cached = store.get(CACHE_KEY(S.uid));
  if (cached && cached.platform_admin === true) { const { platform_admin: _c, ...c } = cached; store.set(CACHE_KEY(S.uid), c); }
  if (S.sel || navRendered) renderRegistered();
}

// codex 1b r2 #1: the eligibility of a fresh E1 lands even while its reload waits for unsaved work — the views repaint over it
// (an open 1b modal closes, revoked editors disable, every submit reads it); a null selection repaints Sucursales only.
function applyDeferred(fresh, sel) {
  S.e1 = fresh; S.sel = sel;
  if (sel) { renderChrome(); renderViews(); return; }
  if (S.views.suc) S.views.suc.render();
}

function apply(e1, { persist = true } = {}) {
  S.e1 = e1;
  S.partial = !persist;
  const sel = B.resolveSelection1b(e1, store.get(SEL_KEY(S.uid)));
  S.sel = sel;
  S.decision = decisionOf(sel);
  if (!sel) { if (persist) showNoBranches(); else showBootError({ kind: 'Unavailable' }); return; }
  // codex 1a r2: a partial answer whose DEGRADED row is the persisted selection (or inside its «Todas») never falls back to
  // another branch — that would show the wrong branch's state; it is the outage box, and the stored scope stays
  if (!persist) {
    const stored = store.get(SEL_KEY(S.uid));
    const hit = stored && e1.branches.some((b) => b && b.degraded && b.brand_id === stored.brand_id && (stored.scope === 'all' || b.rid === stored.scope));
    if (hit) { S.sel = null; showBootError({ kind: 'Unavailable' }); return; }
  }
  if (persist) store.set(SEL_KEY(S.uid), { brand_id: sel.brand_id, scope: sel.scope });
  if (sel.lifecycleOnly) {   // PORTAL-UI 1b §3.4: an owned brand with no operational branch — Sucursales only, no editor
    S.editorRid = null; S.sales = false;
    renderChrome();
    renderViews();
    goto('suc');
    ready();
    return;
  }
  const remembered = store.get(EDITOR_KEY(S.uid, sel.brand_id));
  const rid = L.editorRidFor(sel, remembered);
  S.editorRid = rid;
  S.sales = L.salesFor(sel, rid);
  if (persist && rid && sel.scope !== 'all') store.set(EDITOR_KEY(S.uid, sel.brand_id), rid);
  renderChrome();
  let catalog = null;
  if (rid) {
    const b = sel.brand.branches.find((x) => x.rid === rid);
    catalog = openEditor(rid, { name: b ? b.name : rid, sales: S.sales });   // ONCE per page (apply runs once; a later E1 only repaints)
  }
  const strip = renderViews();
  // INICIO (owner 11-13: the landing page): the first selection of a page opens the home; its figures fill fixed slots, so the reveal
  // waits on nothing Productos-only (the strip and the catalog keep loading behind it)
  if (HOME && S.views.inicio && !S.landed) {
    S.landed = true;
    const land = store.get(LAND_KEY(S.uid)); store.del(LAND_KEY(S.uid));   // consumed exactly once, whatever it held
    if (land !== 'menu') { goto('inicio'); settleThenReady(); return; }
  }
  settleThenReady(strip, catalog);
}

function showBootError(err) {
  try {
    $('shopname').textContent = '—';
    $('shopsub').textContent = '';
    const d = $('detail');
    const isOutage = !err || err.kind === 'Unavailable' || err.status === 0 || err.status >= 500;
    if (d) d.replaceChildren(isOutage ? errBox(OFFLINE[0], OFFLINE[1], reload) : errBox('No tenés acceso a este portal', 'Si esperabas ver tu restaurante, escribinos y lo revisamos.'));
  } finally { ready(); }   // every terminal outcome reveals — the card never waits forever
}
function showNoBranches() {
  try {
    $('shopname').textContent = '—';
    $('shopsub').textContent = '';
    const d = $('detail');
    if (d) {
      const e = el('div', 'empty');
      e.append(el('b', null, 'Tu cuenta no administra ningún local todavía'), el('span', null, 'Si esperabas ver uno, escribinos y lo revisamos.'));
      d.replaceChildren(e);
    }
    hideOpsChrome();
    // Codex r1 F7: no merchant membership, but a platform admin — the admin views are still offered (they need no selection)
    if (platformAdmin()) { renderRegistered(); $('mnav').classList.add('show'); }
  } finally { ready(); }
}

// ── chrome: switcher, scope, nav ──────────────────────────────────────────────────────────────────────────────────────
function hideOpsChrome() {
  for (const id of ['scopewrap', 'navopslabel', 'navsuc', 'navequipos', 'mnsuc', 'mnequipos', 'mtop', 'mscopemenu', 'availstrip', 'menulock', 'navinicio', 'mninicio']) { const n = $(id); if (n) n.classList.add('hidden'); }
  for (const id of ['viewsuc', 'viewequipos', 'viewinicio']) { const n = $(id); if (n) { n.classList.add('hidden'); n.replaceChildren(); } }
  document.dispatchEvent(new CustomEvent('portal:branches', { detail: { branches: [] } }));   // «Tu nivel»: no scope, no branches
  const app = $('app'); if (app) app.classList.remove('opsview');
  hideRegistered();
}

function renderChrome() {
  const sel = S.sel;
  if (!sel) return;
  if (sel.lifecycleOnly) { renderLifecycleChrome(sel); return; }
  const brands = B.brandsOf1b(S.e1);
  const label = L.scopeLabel(sel);
  // the footer's role label (index.html says «Dueño» by default)
  const role = $('whorole');
  if (role) role.textContent = sel.owner ? 'Dueño' : (sel.locked ? `Gerente · ${sel.brand.branches[0].name}` : 'Gerente');
  // the brand switcher (the existing #switcher, re-labelled: brand name + scope)
  $('shopname').textContent = sel.brand.name;
  $('shopsub').textContent = label;
  const sw = $('switcher');
  const multiBrand = brands.length > 1;
  sw.classList.toggle('locked', !multiBrand);
  const chev = sw.querySelector('.chev'); if (chev) chev.classList.toggle('hidden', !multiBrand);
  sw.setAttribute('aria-expanded', 'false');
  const menu = $('switchmenu');
  menu.replaceChildren();
  for (const b of brands) {
    const it = el('button', `switchmenu-item${b.brand_id === sel.brand_id ? ' on' : ''}`);
    it.type = 'button';
    it.append(document.createTextNode(b.name), el('span', null, B.brandCount(brandSize(b))));
    it.addEventListener('click', () => { closeMenus(); if (b.brand_id !== sel.brand_id) select({ brand_id: b.brand_id, scope: null }); });
    menu.append(it);
  }
  // the scope button + menu
  $('scopewrap').classList.remove('hidden');
  const btn = $('scopebtn');
  btn.replaceChildren();
  btn.classList.toggle('locked', sel.locked);
  if (sel.locked) btn.append(spanIcon('lock'));
  else if (sel.scope === 'all') btn.append(spanIcon('grid'));
  else btn.append(dotFor(sel.brand.branches.find((x) => x.rid === sel.scope)));
  btn.append(el('span', 'sl', label));
  const canOpen = !sel.locked;
  if (canOpen) btn.append(el('span', 'scchev', '▾'));
  btn.setAttribute('aria-expanded', 'false');
  fillScopeMenu($('scopemenu'), 'switchmenu-item');
  // mobile top bar
  $('mtop').classList.remove('hidden');
  $('mbrand').textContent = sel.brand.name;
  $('mscope').textContent = label;
  $('mchev').classList.toggle('hidden', !canOpen && !multiBrand);
  fillScopeMenu($('mscopemenu'), 'msi', true);
  // nav
  const nav = L.navModel(sel);
  $('navopslabel').classList.remove('hidden');
  $('navsuc').classList.remove('hidden');
  $('navsuctext').textContent = nav.sucLabel;
  const cnt = $('navsuccount');
  // the count is every card the list shows; G6-f (owner 11-30): a draft is never listed to the restaurant, so it is never counted
  const sucCount = nav.sucCount;
  cnt.classList.toggle('hidden', sucCount === null);
  cnt.textContent = sucCount === null ? '' : String(sucCount);
  $('mnsuc').classList.remove('hidden');
  $('mnsuc').textContent = nav.sucLabel;
  // slice 2: «Equipos» — any in-scope branch holding device.list; the count is E1's linked devices in the selection
  $('navequipos').classList.toggle('hidden', !nav.devices);
  $('mnequipos').classList.toggle('hidden', !nav.devices);
  const ecnt = $('navequiposcount');
  const linked = L.scopeBranches(sel).filter((b) => L.can(b, 'device.list')).reduce((n, b) => n + (Number.isInteger(b.devices) ? b.devices : 0), 0);
  ecnt.classList.toggle('hidden', !nav.devices);
  ecnt.textContent = nav.devices ? String(linked) : '';
  $('mnav').classList.add('show');
  $('mnventas').classList.toggle('hidden', !S.sales);
  for (const id of ['navinicio', 'mninicio']) { const n = $(id); if (n) n.classList.toggle('hidden', !HOME); }   // INICIO: first in the nav (map order)
  // «Tu nivel» (merit.js) picks a branch on its own pill: the scope's branches (rid, name, caps), announced before the views re-judge
  document.dispatchEvent(new CustomEvent('portal:branches', { detail: { branches: L.scopeBranches(sel).map((b) => ({ rid: b.rid, name: b.name, caps: Array.isArray(b.caps) ? b.caps.slice() : [] })) } }));
  renderRegistered();
  for (const id of badges.keys()) paintBadge(id);   // codex follow-up r1: a label rewrite above (mnsuc) drops its badge → re-apply
  for (const id of dots.keys()) paintDot(id);       // … and its «Disputas» dot
}
// PORTAL-UI 1b §3.4 (owner-approved frames s2-empty / s2-onedraft): the lifecycle-only shell — the brand in the switcher, the nav
// = «Sucursales» only (section labels hidden), the ops chrome hidden, the brand line «N sucursal(es)» counting its drafts.
const brandSize = (b) => (b.lifecycleOnly ? 0 : b.branches.length);   // G6-f: drafts are never counted (never listed)
function renderLifecycleChrome(sel) {
  const brands = B.brandsOf1b(S.e1);
  const n = brandSize(sel.brand);
  const role = $('whorole'); if (role) role.textContent = 'Dueño';
  $('shopname').textContent = sel.brand.name;
  $('shopsub').textContent = B.brandCount(n);
  const sw = $('switcher');
  const multiBrand = brands.length > 1;
  sw.classList.toggle('locked', !multiBrand);
  const chev = sw.querySelector('.chev'); if (chev) chev.classList.toggle('hidden', !multiBrand);
  sw.setAttribute('aria-expanded', 'false');
  const menu = $('switchmenu');
  menu.replaceChildren();
  for (const b of brands) {
    const it = el('button', `switchmenu-item${b.brand_id === sel.brand_id ? ' on' : ''}`);
    it.type = 'button';
    it.append(document.createTextNode(b.name), el('span', null, B.brandCount(brandSize(b))));
    it.addEventListener('click', () => { closeMenus(); if (b.brand_id !== sel.brand_id) select({ brand_id: b.brand_id, scope: null }); });
    menu.append(it);
  }
  for (const id of ['scopewrap', 'navmenulabel', 'navprod', 'navopslabel', 'navequipos', 'navbiz', 'navventas', 'mnprod', 'mnequipos', 'mnventas', 'availstrip', 'menulock', 'navinicio', 'mninicio']) { const x = $(id); if (x) x.classList.add('hidden'); }
  $('navsuc').classList.remove('hidden');
  $('navsuctext').textContent = 'Sucursales';
  const cnt = $('navsuccount');
  cnt.classList.toggle('hidden', n === 0);
  cnt.textContent = n === 0 ? '' : String(n);
  $('mtop').classList.remove('hidden');
  $('mbrand').textContent = sel.brand.name;
  $('mscope').textContent = B.brandCount(n);
  $('mchev').classList.toggle('hidden', !multiBrand);
  fillScopeMenu($('mscopemenu'), 'msi', true);
  $('mnsuc').classList.remove('hidden');
  $('mnsuc').textContent = 'Sucursales';
  $('mnav').classList.add('show');
  renderRegistered();
  for (const id of badges.keys()) paintBadge(id);
  for (const id of dots.keys()) paintDot(id);
}
function spanIcon(name) { const s = el('span', 'lk'); s.append(icon(name)); return s; }
function dotFor(b) {
  const d = el('span', 'scdot');
  const st = b ? L.stateModel(b, Date.now()).state : 'unknown';
  d.classList.add(`st-${st}`);
  return d;
}
function fillScopeMenu(menu, itemCls, withBrands) {
  const sel = S.sel;
  menu.replaceChildren();
  const list = sel.brand.branches;
  // codex 1a r1 P2-5: a locked BRANCH (one-branch manager) never hides the other BRANDS on mobile — the lock is within a brand
  if (withBrands) {
    for (const b of B.brandsOf1b(S.e1)) {
      if (b.brand_id === sel.brand_id) continue;
      const it = el('button', `scopeitem ${itemCls}`, b.name);
      it.type = 'button';
      it.addEventListener('click', () => { closeMenus(); select({ brand_id: b.brand_id, scope: null }); });
      menu.append(it);
    }
  }
  if (sel.locked) return;
  if (sel.owner && list.length > 1) {
    const all = el('button', `scopeitem ${itemCls}${sel.scope === 'all' ? (itemCls === 'msi' ? ' msion' : ' on') : ''}`);
    all.type = 'button';
    all.append(document.createTextNode(itemCls === 'msi' ? 'Todas' : 'Todas las sucursales'));
    if (itemCls !== 'msi') all.append(el('span', null, String(list.length)));
    all.addEventListener('click', () => { closeMenus(); if (sel.scope !== 'all') select({ brand_id: sel.brand_id, scope: 'all' }); });
    menu.append(all);
  }
  for (const b of list) {
    const it = el('button', `scopeitem ${itemCls}${sel.scope === b.rid ? (itemCls === 'msi' ? ' msion' : ' on') : ''}`);
    it.type = 'button';
    it.append(document.createTextNode(b.name));
    if (itemCls !== 'msi') it.append(el('span', null, L.stateModel(b, Date.now()).label));
    it.addEventListener('click', () => { closeMenus(); if (sel.scope !== b.rid) select({ brand_id: sel.brand_id, scope: b.rid }); });
    menu.append(it);
  }
}
function closeMenus() {
  for (const [m, b] of [['switchmenu', 'switcher'], ['scopemenu', 'scopebtn'], ['mscopemenu', 'mswitch']]) {
    const menu = $(m); if (menu) menu.classList.add('hidden');
    const btn = $(b); if (btn) btn.setAttribute('aria-expanded', 'false');
  }
}
function toggleMenu(m, b) {
  const menu = $(m), btn = $(b);
  if (!menu || !btn) return;
  const open = menu.classList.contains('hidden') && menu.childNodes.length > 0;
  closeMenus();
  if (open) { menu.classList.remove('hidden'); btn.setAttribute('aria-expanded', 'true'); }
}
$('switcher').addEventListener('click', (e) => { e.stopPropagation(); if (adminView()) return; if (S.sel && B.brandsOf1b(S.e1).length > 1) toggleMenu('switchmenu', 'switcher'); });
$('scopebtn').addEventListener('click', (e) => { e.stopPropagation(); if (S.sel && !S.sel.locked) toggleMenu('scopemenu', 'scopebtn'); });
$('mswitch').addEventListener('click', (e) => { e.stopPropagation(); if (adminView()) return; if (S.sel) toggleMenu('mscopemenu', 'mswitch'); });
document.addEventListener('click', (e) => { if (!e.target.closest || (!e.target.closest('.switchwrap') && !e.target.closest('#mtop') && !e.target.closest('#mscopemenu'))) closeMenus(); });

// ── views ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const NAV = [['navinicio', 'inicio'], ['mninicio', 'inicio'], ['navprod', 'menu'], ['navventas', 'ventas'], ['navsuc', 'suc'], ['navequipos', 'equipos'], ['mnprod', 'menu'], ['mnventas', 'ventas'], ['mnsuc', 'suc'], ['mnpausas', 'pausas'], ['mnequipos', 'equipos']];
// ENVÍO: on a Sherpa-admin view the chrome shows the neutral admin scope («Sherpa · Todas las marcas», a globe) instead of a
// restaurant — same components (index.html .admonly / .admhide); the switcher opens nothing there
const adminView = () => { const a = $('app'); return !!(a && a.classList.contains('admview')); };
function markNav(view) {
  const reg = REG.find((r) => r.id === view);
  const app = $('app'); if (app) app.classList.toggle('admview', !!(reg && reg.admin));
  if (reg && reg.admin) closeMenus();
  const pairs = [...NAV.map(([id, v]) => [$(id), v]), ...REG.flatMap((r) => [[r.nav, r.id], [r.mn, r.id]])];
  for (const [n, v] of pairs) {
    if (!n) continue;
    const on = v === view;
    n.classList.toggle('on', on);
    if (on) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
  }
}
// A registered view whose visibility input changed in the BACKGROUND (Marketing's cached switch, revalidated after load — advisor
// 11-14): re-judged on the NEXT navigation, never under the user (no nav pop-in). Applied at the end of goto() and leaveOps().
let navRefreshDue = false;
export function requestNavRefresh() { navRefreshDue = true; }
function applyNavRefresh() { if (!navRefreshDue || !navRendered) return; navRefreshDue = false; renderRegistered(); }
export function goto(view, opts = {}) {
  // «Pausar pedidos» lives on each branch's page (owner 11-13, map Q4): an old «pausas» entry lands on the branch (one branch in scope, or
  // opts.rid) or on the list («Todas») — PLAN-portal-pausar-in-sucursales §2.4
  if (view === 'pausas') { const t = pauseLanding(S.sel, opts); goto('suc', t.rid ? { rid: t.rid } : { list: true }); return; }
  // Nav B (owner 11-14): «Ventas», «Calificaciones» and «Tu nivel» are three entries; an old «rendimiento» link lands on Ventas, and
  // 'calificaciones' is its own registered view (calificaciones-view.js)
  if (view === 'rendimiento') view = 'ventas';
  if (view === 'menu' || view === 'ventas') { $(view === 'menu' ? 'navprod' : 'navventas').click(); return; }   // ventas.js owns those two
  if (view === 'inicio' && !(HOME && S.views.inicio)) { $('navprod').click(); return; }   // no home on this page → today's landing
  const reg = REG.find((r) => r.id === view);
  if (reg && !canOffer(reg)) { $('navprod').click(); return; }   // not offered on this page → the default view
  if (reg && reg.mounted) return;   // codex follow-up r1: already showing → no second mount
  leaveRegistered(view);
  S.view = view;
  $('viewmenu').classList.add('hidden');
  $('viewventas').classList.add('hidden');
  const isSuc = view === 'suc';
  $('viewsuc').classList.toggle('hidden', !isSuc);
  const isEquipos = view === 'equipos';
  $('viewequipos').classList.toggle('hidden', !isEquipos);
  const vi = $('viewinicio'); if (vi) vi.classList.toggle('hidden', view !== 'inicio');
  if (reg) { reg.main.classList.remove('hidden'); try { reg.mount(reg.main, viewSel(reg)); } catch (e) { console.error('portal view mount', view, e && e.message); } }
  const app = $('app');
  app.classList.remove('vview');
  app.classList.add('opsview');
  markNav(view);
  if (view === 'suc') S.views.suc && S.views.suc.show(opts);
  if (view === 'equipos') S.views.equipos && S.views.equipos.show(opts);
  if (view === 'inicio') S.views.inicio && S.views.inicio.show(opts);
  if (typeof window !== 'undefined' && window.scrollTo) { try { window.scrollTo(0, 0); } catch (_) { /* jsdom-free harness */ } }
  applyNavRefresh();
}
// ventas.js's own nav handlers run first (they were registered at import); these hide the ops views behind them
function leaveOps(v) {
  leaveRegistered(v);
  S.view = v;
  $('viewsuc').classList.add('hidden'); $('viewequipos').classList.add('hidden');
  { const vi = $('viewinicio'); if (vi) vi.classList.add('hidden'); }
  $('app').classList.remove('opsview');
  $('sucbar').classList.remove('show');
  markNav(v);
  applyNavRefresh();
}
{ const navinicio = $('navinicio'); if (navinicio) navinicio.addEventListener('click', () => goto('inicio')); }
{ const mninicio = $('mninicio'); if (mninicio) mninicio.addEventListener('click', () => goto('inicio')); }
$('navsuc').addEventListener('click', () => goto('suc'));
$('mnsuc').addEventListener('click', () => goto('suc'));
$('navequipos').addEventListener('click', () => goto('equipos'));
$('mnequipos').addEventListener('click', () => goto('equipos'));
$('navprod').addEventListener('click', () => leaveOps('menu'));
$('mnprod').addEventListener('click', () => leaveOps('menu'));
$('navventas').addEventListener('click', () => leaveOps('ventas'));
$('mnventas').addEventListener('click', () => leaveOps('ventas'));

// ── INICIO (PLAN-portal-inicio-r0): the home is a BUILT-IN ops view (it needs the branch list, the token and the pause control —
// the ops ctx), registered by its own module so a page that does not load inicio.js keeps today's shell (Productos lands)
let HOME = null;
export function registerHome(def) {
  if (HOME) throw new Error('registerHome: one home');
  if (navRendered) throw new Error('registerHome: register at module top level, before the nav is first drawn');
  if (!def || typeof def.mount !== 'function') throw new Error('registerHome: a mount function is required');
  HOME = def;
}

// ── registered views (PLAN-portal-team-invites §4.1): another lane's view layers on the shell with zero shell edits ──────
// registerView({ id, group, label, icon?, visible(sel), mount(el, sel), unmount(), canLeave() }) — called at module top level, before
// the nav is first drawn — later throws. The shell renders the nav item (desktop + mobile) at the END of its group, owns
// routing, scope and the persisted selection, calls unmount() whenever the view is left, and ANDs the view's canLeave() into
// its own (the selection reload and the self-update; a nav switch is never blocked — ventas.js's handlers run first).
// `sel` is frozen: { brandId, role, caps, membership_writes_enabled, scope } — caps = the union over the brand's
// operational branches; scope = the selected branch rid, or null for «Todas».
// ENVÍO: group 'Sherpa' = the Sherpa-admin area (the «SHERPA · ADMIN» label, after Negocio). Only `admin: true` views may join it,
// and an admin view is shown only for platform_admin (a display hint; the server decides every request).
const GROUPS = Object.freeze({ 'Menú': 'navprod', 'Operación': 'navsuc', 'Negocio': 'navventas', 'Sherpa': 'navadmlabel' });
const MGROUPS = Object.freeze({ 'Menú': 'mnprod', 'Operación': 'mnsuc', 'Negocio': 'mnventas', 'Sherpa': 'mnadmanchor' });
const BUILTIN = Object.freeze({ inicio: ['navinicio', 'mninicio'], menu: ['navprod', 'mnprod'], ventas: ['navventas', 'mnventas'], suc: ['navsuc', 'mnsuc'] });
const REG = [];
const badges = new Map();   // viewId → text | null
const dots = new Map();     // viewId → 'on' | 'urgent' | null — U3 «Disputas» (MK-7 v4): a boolean dot, never a count
let navRendered = false;
const placeAfter = (ref, node) => { if (ref && typeof ref.after === 'function') ref.after(node); };

export function registerView(def) {
  if (navRendered) throw new Error('registerView: register at module top level, before the nav is first drawn');
  const d = def || {};
  const fns = ['visible', 'mount', 'unmount', 'canLeave'];
  // optional pending(): work a view keeps while UNMOUNTED (Envío: an unresolved save attempt) — it holds the reload guard
  // (selection / self-update) but never ordinary navigation (Codex Envío r2 F3)
  if (d.pending !== undefined && typeof d.pending !== 'function') throw new Error('registerView: pending must be a function');
  if (typeof d.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(d.id) || BUILTIN[d.id] || REG.some((r) => r.id === d.id)) throw new Error(`registerView: bad or duplicate id ${d.id}`);
  if (!Object.prototype.hasOwnProperty.call(GROUPS, d.group)) throw new Error(`registerView: unknown group ${d.group}`);
  if (typeof d.label !== 'string' || !d.label.trim()) throw new Error('registerView: label');
  for (const f of fns) if (typeof d[f] !== 'function') throw new Error(`registerView: ${f} must be a function`);
  if ((d.group === 'Sherpa') !== (d.admin === true)) throw new Error('registerView: the Sherpa group is for admin views only');
  if (d.revoke !== undefined && typeof d.revoke !== 'function') throw new Error('registerView: revoke must be a function');
  // optional reselect(sel) (Codex #758): a MOUNTED view hears the selection the shell applies IN PLACE (a deferred discovery under
  // unsaved work repaints the shell without a reload); it gets every repaint and must be a no-op when nothing it reads changed
  if (d.reselect !== undefined && typeof d.reselect !== 'function') throw new Error('registerView: reselect must be a function');
  // optional icon: ONE SVG path `d` (path commands + numbers only), drawn like the built-in nav icons; absent → label only
  if (d.icon !== undefined && (typeof d.icon !== 'string' || d.icon.length > 512 || !/^[MmLlHhVvCcSsQqTtAaZz0-9 ,.\-]+$/.test(d.icon))) throw new Error('registerView: icon must be an SVG path d string');
  const nav = el('button', 'nav hidden');
  if (d.admin) nav.classList.add('adm');
  nav.type = 'button';
  if (d.icon !== undefined) nav.append(svg(d.icon));
  nav.append(el('span', 'nt', d.label));
  const mn = el('button', 'mn hidden', d.label);
  mn.type = 'button';
  if (d.admin) mn.append(document.createTextNode(' '), el('span', 'adm-tag', 'Admin'));
  const main = el('main', 'main ops hidden');
  main.setAttribute('aria-label', d.label);
  const anchor = () => { const same = REG.filter((r) => r.group === d.group); return same.length ? same[same.length - 1] : null; };
  const last = anchor();
  placeAfter(last ? last.nav : $(GROUPS[d.group]), nav);
  placeAfter(last ? last.mn : $(MGROUPS[d.group]), mn);
  placeAfter(REG.length ? REG[REG.length - 1].main : $('viewsuc'), main);
  const r = { id: d.id, group: d.group, label: d.label, visible: d.visible, mount: d.mount, unmount: d.unmount, canLeave: d.canLeave, nav, mn, main, mounted: false,
    admin: d.admin === true, revoke: d.revoke || null, pending: d.pending || null, reselect: d.reselect || null };
  const wrapMount = r.mount;
  r.mount = (elm, sel) => { r.mounted = true; return wrapMount(elm, sel); };
  nav.addEventListener('click', () => goto(r.id));
  mn.addEventListener('click', () => goto(r.id));
  REG.push(r);
  paintBadge(r.id);
  paintDot(r.id);
}

const knownView = (viewId) => Object.prototype.hasOwnProperty.call(BUILTIN, viewId) || REG.some((r) => r.id === viewId);
export function setNavBadge(viewId, text) {
  if (!knownView(viewId)) return;   // codex follow-up r1: an unknown id (incl. constructor / __proto__ / toString) is a no-op
  badges.set(viewId, text === null || text === undefined || text === '' ? null : String(text));
  paintBadge(viewId);
}
function paintBadge(viewId) {
  const reg = REG.find((r) => r.id === viewId);
  const targets = reg ? [reg.nav, reg.mn] : (Object.prototype.hasOwnProperty.call(BUILTIN, viewId) ? BUILTIN[viewId] : []).map((id) => $(id));
  const text = badges.has(viewId) ? badges.get(viewId) : null;
  for (const n of targets) {
    if (!n) continue;
    let b = Array.from(n.children || []).find((c) => c && c.dataset && c.dataset.navbadge === '1');   // children is an HTMLCollection
    if (!b && text === null) continue;
    if (!b) { b = el('span', 'ncount'); b.dataset.navbadge = '1'; n.append(b); }
    b.textContent = text === null ? '' : text;   // textContent only
    b.classList.toggle('hidden', text === null);
  }
}

// U3 (MK-7 v4 frames 1, 2, 14): a quiet lavender dot when something waits, a rose ringed dot when a deadline is < 6 h away, nothing
// otherwise. It carries an accessible label (the dot alone is not read); state is 'on' | 'urgent' | null; anything else clears it.
const DOT_LABEL = Object.freeze({ on: 'Hay disputas pendientes', urgent: 'Hay una disputa por vencer' });
export function setNavDot(viewId, state) {
  if (!knownView(viewId)) return;
  dots.set(viewId, state === 'on' || state === 'urgent' ? state : null);
  paintDot(viewId);
}
function paintDot(viewId) {
  const reg = REG.find((r) => r.id === viewId);
  const targets = reg ? [reg.nav, reg.mn] : (Object.prototype.hasOwnProperty.call(BUILTIN, viewId) ? BUILTIN[viewId] : []).map((id) => $(id));
  const state = dots.has(viewId) ? dots.get(viewId) : null;
  for (const n of targets) {
    if (!n) continue;
    let d = Array.from(n.children || []).find((c) => c && c.dataset && c.dataset.navdot === '1');
    if (!d && state === null) continue;
    if (!d) { d = el('span', 'ndot'); d.dataset.navdot = '1'; d.setAttribute('role', 'img'); n.append(d); }
    d.classList.toggle('hidden', state === null);
    d.classList.toggle('urgent', state === 'urgent');
    if (state === null) d.removeAttribute('aria-label'); else d.setAttribute('aria-label', DOT_LABEL[state]);
  }
}

// Codex r1 F7 + r2 (Envío): an ADMIN view ALWAYS gets the neutral admin context — the uid and the platform_admin hint alone (no
// brand, role, caps or scope), with or without merchant membership; merchant views are unchanged (and need a selection).
const platformAdmin = () => !!(S.e1 && S.e1.platform_admin === true);
const adminOnlySel = () => Object.freeze({ brandId: null, role: null, caps: Object.freeze([]), membership_writes_enabled: false, scope: null,
  platform_admin: true, uid: S.uid });
const canOffer = (r) => (r.admin ? platformAdmin() : !!S.sel) && isVisible(r);
function viewSel(r) {
  if (r && r.admin) return platformAdmin() ? adminOnlySel() : null;
  const sel = S.sel;
  if (!sel) return null;
  const caps = [...new Set(sel.brand.branches.flatMap((b) => (Array.isArray(b.caps) ? b.caps : [])))].sort();
  return Object.freeze({ brandId: sel.brand_id, role: sel.owner ? 'owner' : 'manager', caps: Object.freeze(caps),
    membership_writes_enabled: !!(S.e1 && S.e1.membership_writes_enabled === true), scope: sel.scope === 'all' ? null : sel.scope,
    platform_admin: !!(S.e1 && S.e1.platform_admin === true), uid: S.uid });
}
function isVisible(r) { try { return r.visible(viewSel(r)) === true; } catch (e) { console.error('portal view visible', r.id, e && e.message); return false; } }
function renderRegistered() {
  navRendered = true;
  let biz = false, adm = false;
  for (const r of REG) {
    const on = canOffer(r);
    r.nav.classList.toggle('hidden', !on);
    r.mn.classList.toggle('hidden', !on);
    if (on && r.group === 'Negocio') biz = true;
    if (on && r.admin) adm = true;
    if (!on && S.view === r.id) goto('menu');
    if (!on && r.revoke) { try { r.revoke(); } catch (e) { console.error('portal view revoke', r.id, e && e.message); } }
    if (on && r.mounted && r.reselect) { try { r.reselect(viewSel(r)); } catch (e) { console.error('portal view reselect', r.id, e && e.message); } }
  }
  if (biz) $('navbiz').classList.remove('hidden');
  $('navadmlabel').classList.toggle('hidden', !adm);
}
function hideRegistered() {
  $('navadmlabel').classList.add('hidden');
  const app = $('app'); if (app) app.classList.remove('admview');
  for (const r of REG) {
    if (S.view === r.id) leaveRegistered('menu');
    r.nav.classList.add('hidden'); r.mn.classList.add('hidden'); r.main.classList.add('hidden');
  }
}
function leaveRegistered(next) {
  for (const r of REG) {
    if (r.id === next) continue;
    r.main.classList.add('hidden');
    if (r.mounted) { r.mounted = false; try { r.unmount(); } catch (e) { console.error('portal view unmount', r.id, e && e.message); } }
  }
}
function registeredCanLeave() {
  for (const r of REG) {
    if (!r.mounted) {
      // an unmounted view with kept work (pending) still says NO; a throwing hook fails closed
      if (r.pending) { let held = true; try { held = r.pending() === true; } catch (_) { held = true; } if (held) return false; }
      continue;
    }
    let okv = false;
    try { okv = r.canLeave() === true; } catch (_) { okv = false; }
    if (!okv) return false;
  }
  return true;
}

const ctx = {
  get sel() { return S.sel; },
  get e1() { return S.e1; },
  get uid() { return S.uid; },
  get editorRid() { return S.editorRid; },
  alive: (gen) => gen === S.gen,
  gen: () => S.gen,
  token,
  toast,
  select,
  goto,
  offers: (id) => { const r = REG.find((x) => x.id === id); return !!r && canOffer(r); },   // G6-f (codex #551-3): is a registered view offered now
  canLeave,
  setBusy(key, on) { if (on) S.busy.add(key); else S.busy.delete(key); },
  setDirty(key, on) { if (on) S.dirty.add(key); else S.dirty.delete(key); if (!on && S.dirty.size === 0) showBlocked(false); },
  // patch one branch in memory (and the uid cache) after a successful write, then repaint every view
  patchBranch(rid, patch) {
    if (!S.e1) return;
    const b = S.e1.branches.find((x) => x.rid === rid);
    if (!b) return;
    Object.assign(b, patch);
    if (!S.partial) store.set(CACHE_KEY(S.uid), S.e1);   // a partial (degraded) list is never cached
    S.sel = B.resolveSelection1b(S.e1, store.get(SEL_KEY(S.uid)));
    renderChrome();
    renderViews();
  },
  // PORTAL-UI 1b (PLAN r4 §3.5): E1 is the ONLY authority after a 1b write — re-read it under the generation guard and repaint.
  // → 'applied' | 'reload' (the selection's caps changed: the existing one-time guarded reload, as at boot) | 'failed' (an
  // error or a partial answer: nothing is guessed, the caller keeps its controls locked) | 'obsolete' (an auth change since).
  async refresh() {
    const gen = S.gen;
    const uid = S.uid;
    let fresh;
    try {
      fresh = await getMyBranches({ token, assertLive: () => { if (gen !== S.gen) throw Object.assign(new Error('obsolete'), { kind: 'obsolete' }); } });
    } catch (err) {
      return gen !== S.gen || (err && err.kind === 'obsolete') ? 'obsolete' : 'failed';
    }
    if (gen !== S.gen) return 'obsolete';
    if (!fresh || !Array.isArray(fresh.branches) || fresh.branches.some((b) => b && b.degraded)) return 'failed';
    store.set(CACHE_KEY(uid), fresh);
    const sel = B.resolveSelection1b(fresh, store.get(SEL_KEY(uid)));
    if (!sel || (decisionOf(sel) !== S.decision && !S.reloadedOnce)) {
      S.reloadedOnce = true;
      if (!requestReload()) applyDeferred(fresh, sel);   // codex 1b r2 #1: deferred → the gates still see the fresh caps
      return 'reload';
    }
    S.e1 = fresh; S.sel = sel;
    renderChrome();
    renderViews();
    return 'applied';
  },
};

function renderViews() {
  if (!S.sel) return;
  if (!S.views.suc) S.views.suc = mountBranches($('viewsuc'), ctx);
  if (!S.views.avail) S.views.avail = mountAvailability(ctx);
  if (!S.views.equipos) S.views.equipos = mountEquipos($('viewequipos'), ctx);
  if (HOME && !S.views.inicio && $('viewinicio')) { const mountHome = HOME.mount; S.views.inicio = mountHome($('viewinicio'), ctx); }
  if (S.views.inicio) S.views.inicio.render();
  S.views.suc.render();
  const strip = S.views.avail.render();
  S.views.equipos.render();   // a no-op while hidden; entry (goto) fetches
  return strip;
}

// test-only view of the shell's state (never read by the page)
export const _shellState = S;
// test-only view of the registered views (never read by the page)
export const _registered = REG;
