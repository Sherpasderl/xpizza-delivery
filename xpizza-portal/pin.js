// «Entrega con PIN» (PLAN-portal-g6-sherpa-admin r1 §2.8 + r2 §1; mockup G6-d YPfhFBPx) — the Sherpa-admin delivery-PIN screen. Registered
// on the shell's admin-only 'Sherpa' group beside «Envío»; only a platform admin sees it — a DISPLAY hint (E1 platform_admin): the server
// decides every request (5f's getDeliveryPinConfig / setDeliveryPinConfig behind the Envío admit()).
//
//   • First paint from the session cache (sherpa.portal.pin.{uid}); one GET revalidates silently (rule 7). A failed first read shows no
//     figures (frame 9), never the defaults.
//   • Every decision is pin-logic.js's (fields, stage caps, body, diff, effect, outcomes). This file is the DOM. The look is Envío's
//     (.envio cards / save bar / confirm), so the two admin screens are one family (16c, 6c).
//   • THE DRAFT (codex #526) is pin-logic's ONE frozen { base, raw inputs } object, made at the first edit and replaced only by a user
//     action. A background read never touches it: a NEWER version under a dirty draft is the stale state, never a silent rebase. A draft
//     a newer version overtook is never merged or sent: it is listed read-only («Tus cambios sin guardar», owner 11-30, G6-d 7b–7d).
//   • SAVE (the Envío rule): an immutable attempt; SAVED on a parsed 200 with rev + 1 (its committed snapshot adopted); a definitive
//     refusal is shown with its own node; anything else is UNKNOWN until a FRESH GET decides — never a blind resend.
//   • The enforcement stage is the owner's (rollout); absent ⇒ dark ⇒ the «Dónde se exige» card is read-only and nothing enforce_* is sent.
//   • The picker's names come from Envío's admin directory (getDeliveryPricing's G2 rows, EL.pickerEntries) — never a second list.
import { registerView } from './shell.js';
import { token } from './auth.js';
import { getDeliveryPinConfigRaw, setDeliveryPinConfigRaw, getDeliveryPricingRaw } from './api.js';
import { el, svg, button } from './ops-dom.js';
import * as P from './pin-logic.js';
import { pickerEntries } from './envio-logic.js';

const CACHE = (uid) => `sherpa.portal.pin.${uid}`;
const NAV_ICON = 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v3';
const I = Object.freeze({
  lock: [{ tag: 'rect', x: 5, y: 11, width: 14, height: 10, rx: 2 }, 'M8 11V7a4 4 0 0 1 8 0v4'],
  info: [{ tag: 'circle', cx: 12, cy: 12, r: 9 }, 'M12 8v5M12 16h.01'],
  check: ['M5 12l5 5 9-10'], plus: ['M12 5v14M5 12h14'], minus: ['M5 12h14'], x: ['M6 6l12 12M18 6L6 18'],
  pencil: ['M4 20h4l10-10-4-4L4 16v4zM13 7l4 4'], alert: ['M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z', 'M12 9v4M12 17h.01'], reload: ['M21 12a9 9 0 1 1-3-6.7', 'M21 3v6h-6'],
});
const ic = (k) => svg(...I[k]);
const COPY = Object.freeze({
  h1: 'Entrega con PIN', pill: 'Área de Sherpa', edit: 'Editar',
  lede: 'Los pedidos de la app con comida desde un monto piden un código al entregar: el cliente lo ve en su pedido y el repartidor lo escribe para completar la entrega. Igual para todos los restaurantes.',
  ruleH: 'Regla', ruleHint: 'Igual para todos los restaurantes', thL: 'Umbral de comida', attL: 'Intentos',
  thMean: 'Comida del pedido: el total sin envío ni propina. Desde este monto, el pedido pide PIN.',
  attMean: 'Errores permitidos al escribir el código. Al llegar al límite, el PIN se bloquea y Central decide.',
  thHelp: `Lempiras enteros, de ${P.money(10000)} a ${P.money(2000000)}. Se compara con la comida del pedido: el total sin envío ni propina.`,
  attHelp: 'De 3 a 10. Al llegar al límite, el PIN se bloquea y Central decide.',
  whereH: 'Dónde se exige', whereLocked: 'Todavía no se puede cambiar',
  off: 'En ninguna sucursal', offS: 'Los PIN se emiten, pero no se piden: la entrega sigue como siempre.',
  some: 'Solo en algunas sucursales', someS: 'Elegí cuáles. Sirve para probar antes de activarlo en todas.', someSC: 'Elegí entre las sucursales aprobadas para la prueba.',
  all: 'En todas las sucursales', allS: 'También en los restaurantes que se sumen después.',
  pOff: 'Los PIN se emiten, pero ningún repartidor tiene que escribirlos todavía: la entrega sigue como siempre.',
  pSome: 'El PIN se exige solo en estas sucursales. En las demás se emite, pero no se pide.',
  pAll: 'El PIN se exige en todos los restaurantes, también en los que se sumen después.',
  add: 'Agregar sucursal', search: 'Buscar restaurante o sucursal', done: 'Listo', remove: 'Quitar',
  whoH: 'Qué ve cada quien', cli: 'Cliente', rep: 'Repartidor',
  cliT: 'El código en su pedido desde que lo hace: «Dale este código a tu repartidor al recibir tu pedido».',
  repT: 'Al tocar «Entregar», escribe el código. Si el cliente no lo tiene, lo llama; si no contesta, reporta el problema y Central decide.',
  dirty: 'Cambios sin guardar', bad: 'Revisá los campos marcados', discard: 'Descartar', save: 'Guardar',
  cTitle: 'Confirmar entrega con PIN', cLede: 'Así queda la regla para todos los restaurantes. Aplica solo a los pedidos nuevos: la decisión de PIN se toma al crear cada pedido, y los pedidos ya creados no cambian.',
  cRule: 'Regla', cWhere: 'Dónde se exige', cBack: 'Volver',
  lostH: 'Tus cambios sin guardar', lostHint: 'Escribilos de nuevo si los querés',
  savedH: 'Guardado', savedTail: ' Los pedidos ya creados no cambian.', ok: 'Entendido', reload: 'Recargar', retry: 'Reintentar',
  unavailP: 'No mostramos cifras para no enseñarte algo viejo. Reintentá en un momento; si sigue igual, escribinos.',
  forbidden: 'No tenés acceso a esta sección.',
});

const S = {
  gen: 0, uid: null, host: null, root: null, inerted: [],
  status: 'idle',      // idle | loading | ready | unavailable | forbidden
  loaded: null,        // pin-logic loadedState (kind 'config')
  draft: null,         // pin-logic newDraft / editDraft: { base, text, mode, rids } — null when not editing; replaced only by the user
  lost: null,          // «Tus cambios sin guardar» (owner 11-30, G6-d 7b/7c/7d): the rows of every draft a NEWER version overtook
                       // (stale / unproven), merged by field, never sent; module state, so it survives leaving the view (codex #535-1);
                       // cleared ONLY by «Entendido», «Descartar» or a save
  picker: null, entries: null,
  gone: [],            // frame 8: the rids a bad_selector named («Ya no existe»), cleared on the next save
  confirm: null,       // the frozen attempt while the confirm is open
  attempt: null, phase: null,   // sending | recovering | unknown
  banner: null,        // { kind: 'saved', effect } | { kind: 'refused', code }
};
function bump() { S.gen += 1; }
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
function revoke() {   // the admin hint went away (or sign-out): the session's state ends here
  bump();
  releaseInert();
  if (S.uid) store.del(CACHE(S.uid));
  Object.assign(S, { status: 'idle', loaded: null, draft: null, lost: null, picker: null, entries: null, gone: [], confirm: null, attempt: null, phase: null, banner: null });
  if (S.host) S.host.replaceChildren();
}

// ── reads ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
// the shown version (and the session cache); never the draft. Monotonic (codex #528-3): a read OLDER than the shown rev — e.g. a GET
// in flight while a save committed — is dropped (every write bumps the rev, so an equal rev is the same node)
function setLoaded(L, body, { fromCache = false } = {}) {
  if (S.loaded && L.rev < S.loaded.rev) return false;
  S.loaded = L; S.status = 'ready';
  if (!fromCache && S.uid) store.set(CACHE(S.uid), { status: 200, body: { ...body, ok: true } });
  return true;
}
// a background read: a NEWER version under a DIRTY draft is the stale state (codex #526-1); a clean draft is left exactly as it is
function adopt(res, { fromCache = false } = {}) {
  const L = P.loadedState(res);
  if (L.kind === 'forbidden') { forbid(); return; }
  if (L.kind !== 'config') { if (!S.loaded) S.status = 'unavailable'; return; }   // a failed revalidation keeps what was shown
  if (!setLoaded(L, res.body, { fromCache })) return;
  if (S.draft && !S.attempt && L.rev !== S.draft.base.rev && P.rawDirty(S.draft)) staleState();
}
// a 403 (the admin hint is gone server-side): nothing here can ever be saved — the ONE terminal reset (codex #542 / #546). The draft,
// the list, any unresolved attempt and the session cache end HERE, the reload guard is released, and the generation moves on so a late
// callback (the recovery GET, the POST, a revalidation) is ignored. Never a «No tenés acceso» page that still holds the portal.
function forbid() {
  bump();
  releaseInert();
  if (S.uid) store.del(CACHE(S.uid));
  Object.assign(S, { status: 'forbidden', loaded: null, draft: null, lost: null, picker: null, confirm: null, attempt: null, phase: null, gone: [], banner: null });
}
function staleState(code = 'stale') {   // the CURRENT version shown read-only; what was typed is listed, never merged or sent
  releaseInert();
  if (unsaved(S.draft)) S.lost = P.mergeUnsaved(S.lost, P.unsavedRows(S.draft, partsMap()));
  S.draft = null; S.picker = null; S.confirm = null; S.gone = [];
  S.banner = { kind: 'refused', code };
}
async function load() {
  const g = snap();
  let res;
  try { res = await getDeliveryPinConfigRaw({ token, assertLive: g.assertLive }); } catch (_) { res = { transport: true }; }
  if (!g.alive()) return;
  adopt(res);
  render();
}
async function loadEntries() {   // the picker's names: Envío's admin directory (G2 rows) — read once per visit, only when a picker can open
  if (S.entries) return;
  const g = snap();
  const cached = S.uid ? store.get(`sherpa.portal.envio.${S.uid}`) : null;
  let rows = cached && Array.isArray(cached.branches) ? cached.branches : null;
  if (!rows) {
    let res; try { res = await getDeliveryPricingRaw({ token, assertLive: g.assertLive }); } catch (_) { res = null; }
    if (!g.alive()) return;
    rows = res && res.status === 200 && res.body && Array.isArray(res.body.branches) ? res.body.branches : [];
  }
  S.entries = pickerEntries(rows);
  // G6-d names a BRANCH on every row, a one-branch brand's too (the canary is per branch); Envío's entries drop a lone branch's name,
  // so the branch comes from the same directory rows (one list, one read)
  S.branchOf = Object.fromEntries(rows.filter((r) => r && typeof r.rid === 'string').map((r) => [r.rid, typeof r.location_name === 'string' ? r.location_name.trim() : '']));
  render();
}
// { brand, branch, initial } of a rid from Envío's directory (the brand's initial, as G6-d draws the chip)
const partsOf = (rid) => { const e = (S.entries || []).find((x) => x.rid === rid); return e ? { brand: e.name, branch: (S.branchOf && S.branchOf[rid]) || e.loc || '', initial: e.initial } : null; };
const nameOf = (rid) => { const p = partsOf(rid); return p ? (p.branch ? `${p.branch} · ${p.brand}` : p.brand) : rid; };
const partsMap = () => Object.fromEntries((S.entries || []).map((e) => [e.rid, partsOf(e.rid)]));
// the effect sentence's segments as text + <b> (G6-d: the amount, the names and the count bold)
const segs = (list) => { const f = document.createDocumentFragment(); for (const s of list) f.append(s.b ? el('b', null, s.t) : document.createTextNode(s.t)); return f; };

// ── the draft ───────────────────────────────────────────────────────────────────────────────────────────────────────────
const fields = () => P.draftFields(S.draft);
const unsaved = (d) => !!d && P.rawDirty(d);
const edit = (patch) => { S.draft = P.editDraft(S.draft, patch); };   // the ONLY way a draft changes after the first edit: a user action
function startEdit() { S.draft = P.newDraft(S.loaded); S.banner = null; S.gone = []; render(); if (S.loaded.stage !== 'dark') loadEntries(); }
function discard() { S.draft = null; S.lost = null; S.picker = null; S.gone = []; render(); }
function openPinConfirm() {
  if (!S.draft || !P.canSave(S.draft)) return;
  const { values } = fields(), base = S.draft.base;
  S.confirm = { attempt: P.startAttempt(base, values), draft: values, diff: P.confirmDiff(base, values, partsMap()) };
  render();
}

// ── saving ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function startSave() {
  if (!S.confirm || S.attempt) return;
  const g = snap();
  const { attempt, draft } = S.confirm;
  S.attempt = attempt; S.phase = 'sending'; S.gone = []; render();
  let res;
  try { res = await setDeliveryPinConfigRaw({ token, assertLive: g.assertLive, body: attempt.body }); } catch (e) { if (e && e.kind === 'obsolete') return; res = { transport: true }; }
  if (!g.alive()) return;
  const out = P.classifyPost(attempt, res);
  if (out.kind === 'saved') return finish('saved', draft, out.loaded, res.body);   // the COMMITTED snapshot (codex #526-4)
  if (out.kind === 'refused') {   // definitive: nothing was written — the attempt ENDS here (codex #532-4), shown with its own node
    S.gone = P.goneRids(res);     // frame 8: the rows the writer says no longer exist ([] unless a merged-selector bad_selector names them)
    finish(out.code, draft, out.loaded, res.body);
    if (!out.loaded && out.code === 'stale') load();   // a stale without its node: the current version comes from a background read
    return;
  }
  return recover(draft);
}
async function recover(draft) {
  const g = snap();
  S.phase = 'recovering'; render();
  let res; try { res = await getDeliveryPinConfigRaw({ token, assertLive: g.assertLive }); } catch (_) { res = { transport: true }; }
  if (!g.alive()) return;
  const out = P.classifyRecovery(S.attempt, res);
  if (out === 'unknown') { S.phase = 'unknown'; render(); return; }   // still unknown: the confirm stays, «Reintentar» re-reads first
  const L = P.loadedState(res);
  return finish(out, draft, L.kind === 'config' ? L : null, res.body);
}
// L: the version this outcome proves (the POST's commit, a refusal's node, or the fresh GET); body: its answer, for the session cache
function finish(outcome, draft, L, body) {
  releaseInert();
  S.attempt = null; S.phase = null; S.confirm = null; S.picker = null;
  if (outcome === 'forbidden') { forbid(); render(); return; }
  if (outcome === 'saved') {
    S.draft = null; S.lost = null;
    S.banner = { kind: 'saved', effect: P.effectSegments(L.cfg, partsMap(), 'saved') };   // the COMMITTED node speaks, never the draft (codex #532-2)
  } else if (outcome === 'not_landed') {
    S.banner = null;   // nothing landed: the draft is kept, the admin may confirm again
  } else if (outcome === 'stale' || outcome === 'unproven') {
    staleState(outcome);   // G6-d frame 7 / 7b / 7c: «Esta es la versión actual», read-only, with «Tus cambios sin guardar»
  } else {
    S.banner = { kind: 'refused', code: outcome };   // every other refusal keeps the draft (bad_selector: remove the gone branch; rollout_locked: «Recargar»)
  }
  if (L && (outcome === 'saved' || outcome === 'stale' || outcome === 'unproven')) setLoaded(L, body);   // the draft is set aside first: nothing is merged
  render();
}

// ── render ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
function top() {
  const t = el('div', 'top');
  const left = el('div');
  const h = el('h1'); h.tabIndex = -1;
  const pl = el('span', 'epill'); pl.append(ic('lock'), document.createTextNode(COPY.pill));
  h.append(document.createTextNode(COPY.h1), pl);
  left.append(h, el('p', 'lede', COPY.lede));
  t.append(left);
  if (!S.draft) {
    const b = button('btn accent', COPY.edit, startEdit); b.prepend(ic('pencil'));
    b.disabled = S.status !== 'ready';
    const a = el('div', 'tact'); a.append(b); t.append(a);
  }
  return t;
}
function card(title, hint) {
  const c = el('section', 'esec');
  const h = el('h3', null, title);
  if (hint) h.append(el('span', 'phint', hint));
  c.append(h);
  return c;
}
function fig(label, value, mean) { const f = el('div', 'pfig'); f.append(el('span', 'pfl', label), el('b', null, value), el('span', 'pfm', mean)); return f; }
// a field's refusal line (G6-d frame 8): the alert icon + its sentence, soft rose
function ferr(text) { const e = el('div', 'pferr'); e.append(ic('alert'), el('span', null, text)); return e; }
function locknote(text) { const n = el('div', 'plock'); n.append(ic('lock'), el('span', null, text)); return n; }
function brow(rid, removable) {
  const gone = removable && (S.gone || []).includes(rid);   // muted + «Ya no existe», keeping its × (removing it is the whole fix)
  const r = el('div', gone ? 'pbrow pgone' : 'pbrow');
  const p = partsOf(rid);   // G6-d: the brand's initial · «brand · branch» (the branch muted)
  const t = el('span', 'pbt', p ? p.brand : rid); if (p && p.branch) t.append(el('span', 'pbs', ` · ${p.branch}`));
  r.append(el('span', 'pini', p ? p.initial : '·'), t);
  if (gone) r.append(el('span', 'pgonetag', P.COPY.gone));
  if (removable) { const x = button('prm', null, () => { edit({ rids: S.draft.rids.filter((y) => y !== rid) }); render(); }, { aria: COPY.remove }); x.append(ic('x')); r.append(x); }
  return r;
}
// G6-d's mode chip (its .chip.big): mint «Todas», lavender «Prueba en N», neutral «Desactivado» — PIN-only classes (the global .pchip is
// the pause control's 44 px tap target, and .echip's colours are Envío's diff tags)
function modeChip(mode, n) {
  if (mode === 'all') return el('span', 'pmode pmode-mint', 'Todas las sucursales');
  if (mode === 'some') return el('span', 'pmode pmode-lav', `Prueba en ${n} ${n === 1 ? 'sucursal' : 'sucursales'}`);
  return el('span', 'pmode pmode-neu', 'Desactivado');
}
function whereRead(cfg, stage) {
  const c = card(COPY.whereH, S.draft && stage === 'dark' ? COPY.whereLocked : null);
  const w = el('div', 'pwhere');
  w.append(modeChip(cfg.mode, cfg.rids.length), el('p', null, cfg.mode === 'all' ? COPY.pAll : cfg.mode === 'some' ? COPY.pSome : COPY.pOff));
  if (cfg.mode === 'some') { if (!S.entries) loadEntries(); const l = el('div', 'pbrows'); cfg.rids.forEach((r) => l.append(brow(r, false))); w.append(l); }   // the names, never raw rids
  if (stage === 'dark') w.append(locknote(P.COPY.lockAll));
  c.append(w);
  return c;
}
function opt(mode, title, sub, lockedNote) {
  const on = S.draft.mode === mode;
  const optEl = el('button', `popt${on && !lockedNote ? ' popt-on' : ''}${lockedNote ? ' popt-lock' : ''}`); optEl.type = 'button';   // PIN-only state classes (portal-look: no .on / .lock crossings)
  optEl.setAttribute('role', 'radio'); optEl.setAttribute('aria-checked', on && !lockedNote ? 'true' : 'false');
  const rd = el('span', lockedNote ? 'prd prd-lock' : 'prd'); if (lockedNote) rd.append(ic('lock')); else if (on) rd.append(el('span', 'prd-dot'));
  const t = el('span'); t.append(document.createTextNode(title), el('small', null, lockedNote || sub));
  optEl.append(rd, t);
  if (lockedNote) optEl.setAttribute('aria-disabled', 'true');
  else optEl.addEventListener('click', () => { edit({ mode }); render(); });
  return optEl;
}
function picker() {
  const wrap = el('div', 'psub');
  const list = el('div', 'pbrows'); S.draft.rids.forEach((r) => list.append(brow(r, true))); wrap.append(list);
  const add = button(`padd${S.picker ? ' padd-open' : ''}`, COPY.add, () => { S.picker = S.picker ? null : { q: '' }; render(); });
  add.prepend(ic('plus')); add.setAttribute('aria-expanded', S.picker ? 'true' : 'false');
  wrap.append(add);
  if (!S.picker) return wrap;
  const base = S.draft.base, canary = base.stage === 'canary_ok';
  const menu = el('div', 'pickmenu'); menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-multiselectable', 'true');
  if (canary) { const n = el('div', 'pnote'); n.append(ic('lock'), el('span', null, P.COPY.approvedOnly)); menu.append(n); }
  else {
    const inp = el('input'); inp.placeholder = COPY.search; inp.setAttribute('aria-label', COPY.search); inp.value = S.picker.q;
    inp.addEventListener('input', () => { S.picker.q = inp.value; paintList(); });
    const ps = el('div', 'psearch'); ps.append(inp); menu.append(ps);
  }
  const pl = el('div', 'plist'); menu.append(pl);
  const foot = el('div', 'pfoot'); const count = el('span'); foot.append(count, button('btn', COPY.done, () => { S.picker = null; render(); }));
  menu.append(foot);
  const pool = P.pickable(base, (S.entries || []).map((e) => e.rid));
  function paintList() {
    const q = (S.picker.q || '').trim().toLowerCase();
    pl.replaceChildren();
    for (const rid of pool) {
      const nm = nameOf(rid);
      if (q && !nm.toLowerCase().includes(q)) continue;
      const on = S.draft.rids.includes(rid);
      const it = el('button', `pitem${on ? ' pitem-on' : ''}`); it.type = 'button'; it.setAttribute('role', 'option'); it.setAttribute('aria-selected', on ? 'true' : 'false');
      const p = partsOf(rid);   // G6-d's approved-set picker: «branch · brand» (the brand muted), the brand's initial
      const pt = el('span', 'pt', p && p.branch ? p.branch : (p ? p.brand : rid)); if (p && p.branch) pt.append(el('span', null, ` · ${p.brand}`));
      it.append(el('span', on ? 'pcb pcb-on' : 'pcb'), el('span', 'pini', p ? p.initial : '·'), pt);
      it.addEventListener('click', () => { edit({ rids: on ? S.draft.rids.filter((y) => y !== rid) : [...S.draft.rids, rid] }); render(); });
      pl.append(it);
    }
    count.textContent = canary ? `${S.draft.rids.filter((r) => pool.includes(r)).length} de ${pool.length} seleccionadas` : `${S.draft.rids.length} seleccionadas`;
  }
  paintList();
  wrap.append(menu);
  return wrap;
}
function whereEdit() {
  const base = S.draft.base;
  if (base.stage === 'dark') return whereRead(base.cfg, base.stage);
  const m = P.modesFor(base), canary = base.stage === 'canary_ok';
  const c = card(COPY.whereH);
  const ch = el('div', 'pchoice'); ch.setAttribute('role', 'radiogroup');
  ch.append(opt('off', COPY.off, COPY.offS));
  ch.append(opt('some', COPY.some, canary ? COPY.someSC : COPY.someS));
  if (S.draft.mode === 'some') { ch.append(picker()); const be = fields().branchErr; if (be) ch.append(ferr(be)); }   // ≥ 1 branch (codex #526-5)
  ch.append(opt('all', COPY.all, COPY.allS, m.all ? null : P.COPY.lockTodas));
  c.append(ch);
  return c;
}
function ruleEdit() {
  const f = fields();
  const c = card(COPY.ruleH, COPY.ruleHint);
  const th = el('div', 'pfld'); th.append(el('label', null, COPY.thL));
  const tl = el('label', `inp${f.l.ok ? '' : ' pinp-bad'}`); tl.append(el('span', f.l.ok ? null : 'pinp-in', 'L'));   // G6-d: a refused field is soft ROSE (PIN-only classes)
  const ti = el('input', f.l.ok ? null : 'pinp-in'); ti.setAttribute('inputmode', 'numeric'); ti.autocomplete = 'off'; ti.value = S.draft.text.lempiras; ti.setAttribute('aria-label', COPY.thL);
  if (!f.l.ok) ti.setAttribute('aria-invalid', 'true');
  ti.addEventListener('input', () => { edit({ text: { lempiras: ti.value } }); renderKeep(ti); });
  tl.append(ti); th.append(tl, f.l.ok ? el('div', 'efnote', COPY.thHelp) : ferr(f.l.err));
  const at = el('div', 'pfld'); at.append(el('label', null, COPY.attL));
  const st = el('div', `pstep${f.a.ok ? '' : ' pstep-bad'}`);
  const n = f.a.ok ? f.a.value : Number(S.draft.text.attempts);
  const dec = button('sb', null, () => { edit({ text: { attempts: String(Math.max(P.BOUNDS.minAttempts, (Number.isFinite(n) ? n : 5) - 1)) } }); render(); }, { aria: 'Menos' }); dec.append(ic('minus'));
  const inc = button('sb', null, () => { edit({ text: { attempts: String(Math.min(P.BOUNDS.maxAttempts, (Number.isFinite(n) ? n : 5) + 1)) } }); render(); }, { aria: 'Más' }); inc.append(ic('plus'));
  dec.disabled = f.a.ok && f.a.value <= P.BOUNDS.minAttempts; inc.disabled = !(Number.isFinite(n) && n < P.BOUNDS.maxAttempts);
  const ai = el('input', f.a.ok ? null : 'pinp-in'); ai.setAttribute('inputmode', 'numeric'); ai.value = S.draft.text.attempts; ai.setAttribute('aria-label', COPY.attL);
  if (!f.a.ok) ai.setAttribute('aria-invalid', 'true');
  ai.addEventListener('input', () => { edit({ text: { attempts: ai.value } }); renderKeep(ai); });
  st.append(dec, ai, inc); at.append(st, f.a.ok ? el('div', 'efnote', COPY.attHelp) : ferr(f.a.err));
  c.append(th, at);
  return c;
}
function whoCard() {
  const c = card(COPY.whoH);
  const w = el('div', 'pwho');
  w.append(el('span', 'pwk', COPY.cli), el('span', null, COPY.cliT), el('span', 'pwk', COPY.rep), el('span', null, COPY.repT));
  c.append(w);
  return c;
}
const withIcon = (b, k) => { b.prepend(ic(k)); return b; };
function errbox(title, detail, action) {
  const box = el('div', 'eerr'); box.setAttribute('role', 'alert'); box.append(ic('alert'));   // G6-d: the refusal's alert triangle
  const t = el('div'); t.append(el('b', null, title)); if (detail) t.append(el('p', null, detail));
  box.append(t); if (action) box.append(action);
  return box;
}
function bar() {
  const f = fields();
  const b = el('div', 'rbar show');   // .rbar is parked off-screen (translateY) until .show — the bar only exists while editing
  b.append(el('span', `ebdot${f.ok ? '' : ' ered'}`), el('span', 'rb-t', f.ok ? COPY.dirty : COPY.bad));
  const sp = el('div', 'rb-sp');
  const save = button('btn accent', COPY.save, openPinConfirm); save.disabled = !P.canSave(S.draft);
  sp.append(button('btn ghost', COPY.discard, discard), save);
  b.append(sp);
  return b;
}
// the confirm diff's rows (G6-d frame 5), also the «Tus cambios sin guardar» list (7b–7d: no «Cambia» chip there, branch rows keep theirs)
function diffRows(list, chgChip) {
  const l = el('div', 'edrows');
  for (const r of list) {
    const dr = el('div', 'edrow');
    const v = el('span', 'v');
    if (r.tag === 'chg') v.append(el('span', 'dwas', r.was), document.createTextNode(r.now)); else if (r.now) v.textContent = r.now;
    const word = { chg: 'Cambia', same: 'Igual', new: 'Nueva', del: 'Quitada' }[r.tag], cls = { chg: 'echg', same: 'esame', new: 'enew', del: 'edel' }[r.tag];
    const k = el('span', 'k');
    const p = r.rid ? partsOf(r.rid) : null;   // a branch row (G6-d): the brand's initial · «brand · branch», the branch muted
    if (p) { const nm = el('span'); nm.append(el('b', null, p.brand)); if (p.branch) nm.append(el('span', 'pbs', ` · ${p.branch}`)); k.append(el('span', 'pini', p.initial), nm); } else k.textContent = r.k;   // the chip, then ONE text run (the flex gap only after the chip)
    dr.append(k, v);
    if (chgChip || r.tag !== 'chg') dr.append(el('span', `echip ${cls}`, word));
    l.append(dr);
  }
  return l;
}
function unsavedCard() {
  const c = card(COPY.lostH, S.draft ? COPY.lostHint : null); c.classList.add('punsaved');
  c.append(diffRows(S.lost, false));
  return c;
}
function releaseInert() { for (const n of S.inerted) n.removeAttribute('inert'); S.inerted = []; }
function confirmLayer() {
  const busy = S.phase === 'sending' || S.phase === 'recovering';
  const scrim = el('div', 'scrim show');
  const m = el('div', 'modal'); m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'pinctitle');
  const head = el('div', 'mhead'); const h2 = el('h2', null, COPY.cTitle); h2.id = 'pinctitle'; head.append(h2, el('p', null, COPY.cLede));
  const body = el('div', 'mbody');
  const rows = (title, list) => {
    if (!list.length) return;
    const blk = el('div'); blk.append(el('div', 'elab', title), diffRows(list, true)); body.append(blk);
  };
  rows(COPY.cRule, S.confirm.diff.rule);
  rows(COPY.cWhere, S.confirm.diff.where);
  const ed = el('div'); ed.append(segs(P.effectSegments(S.confirm.attempt.expect, partsMap(), 'confirm')));
  const eff = el('div', 'ecallout'); eff.append(ic('info'), ed); body.append(eff);
  if (S.phase === 'unknown') body.append(errbox(P.refusalCopy('unknown'), null, button('btn', COPY.retry, () => recover(S.confirm.draft))));
  const foot = el('div', 'mfoot');
  const back = button('btn ghost', COPY.cBack, () => { if (S.attempt) return; S.confirm = null; releaseInert(); render(); });
  const save = button('btn accent', COPY.save, startSave); save.prepend(ic('check'));
  back.disabled = busy || !!S.attempt; save.disabled = busy || !!S.attempt; save.setAttribute('aria-busy', busy ? 'true' : 'false');
  foot.append(back, save);
  m.append(head, body, foot);
  scrim.append(m);
  scrim.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !S.attempt) { back.click(); return; }
    if (e.key === 'Tab') {
      const f = Array.from(m.querySelectorAll('button')).filter((n) => !n.disabled);
      if (!f.length) { e.preventDefault(); return; }
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    }
  });
  return { scrim, focus: save.disabled ? back : save };
}
function renderKeep(input) {   // typing re-renders the page; the caret stays in the field being typed
  const pos = input.selectionStart, label = input.getAttribute('aria-label');
  render();
  const n = S.root && S.root.querySelector(`input[aria-label="${label}"]`);
  if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (_) { /* a numeric input without selection */ } }
}
function render() {
  if (!S.root) return;
  const page = el('div', 'envio pin');
  page.append(top());
  if (S.status === 'loading') { page.append(el('div', 'pskel')); S.root.replaceChildren(page); return; }
  if (S.status === 'forbidden') { page.append(errbox(COPY.forbidden)); S.root.replaceChildren(page); return; }
  if (S.status === 'unavailable') {
    const e = el('div', 'pempty'); e.append(el('b', null, P.COPY.unavailable), el('p', null, COPY.unavailP));
    const r = button('btn', COPY.retry, () => { S.status = 'loading'; render(); load(); }); r.prepend(ic('reload')); e.append(r);
    page.append(e); S.root.replaceChildren(page); return;
  }
  if (S.banner && S.banner.kind === 'saved') {
    const b = el('div', 'presult'); b.setAttribute('role', 'status'); b.append(ic('check'));
    const sp = el('span', 'presb'); sp.append(segs(S.banner.effect), document.createTextNode(COPY.savedTail));   // classes, so the sentence's bold runs stay INLINE
    const t = el('div'); t.append(el('b', 'presh', COPY.savedH), sp); b.append(t);
    page.append(b);
  }
  if (S.banner && S.banner.kind === 'refused') {
    const code = S.banner.code;
    // G6-d: «Recargar» re-reads (the draft stays, codex #526-3); bad_selector draws NO button (removing the row is the fix); else «Entendido»
    const act = code === 'rollout_locked' ? withIcon(button('btn', COPY.reload, () => { S.banner = null; render(); load(); }), 'reload')
      : code === 'bad_selector' ? null : button('btn', COPY.ok, () => { S.banner = null; S.lost = null; render(); });   // «Entendido» closes the box AND the list
    page.append(errbox(P.refusalTitle(code), P.refusalCopy(code), act));
  }
  const cards = el('div', 'pcards'), two = el('div', 'ptwo');
  if (S.lost) cards.append(unsavedCard());   // G6-d 7b/7c (read) and 7d (option A: above the edit form while re-typing)
  if (S.draft) { two.append(ruleEdit(), whereEdit()); cards.append(two); }
  else {
    const L = S.loaded.cfg;
    const rule = card(COPY.ruleH, COPY.ruleHint);
    const figs = el('div', 'pfigs'); figs.append(fig(COPY.thL, P.money(L.lempiras * 100), COPY.thMean), fig(COPY.attL, String(L.attempts), COPY.attMean));
    rule.append(figs);
    two.append(rule, whereRead(L, S.loaded.stage));
    cards.append(two, whoCard());
  }
  page.append(cards);
  const aud = !S.draft && P.auditLine(S.loaded.updatedAt);   // «Cambiado por Sherpa · {fecha}» (no name is stored); none before any change
  if (aud) page.append(el('p', 'pupdated', aud));
  if (S.draft) page.append(bar());
  S.root.replaceChildren(page);
  if (S.confirm) {
    const { scrim, focus } = confirmLayer();
    page.append(scrim);   // INSIDE the .envio page: the dialog's inner rules are scoped .envio (.mhead / .mbody / .edrows / .ecallout), as Envío's own layer
    releaseInert();
    for (let n = scrim; n && n.parentElement && n !== document.body; n = n.parentElement) {
      for (const sib of n.parentElement.children) if (sib !== n && !sib.hasAttribute('inert')) { sib.setAttribute('inert', ''); S.inerted.push(sib); }
    }
    focus.focus();
  }
}

// ── registration ────────────────────────────────────────────────────────────────────────────────────────────────────────
registerView({
  id: 'pin',
  group: 'Sherpa',
  admin: true,
  label: 'Entrega con PIN',
  icon: NAV_ICON,
  visible: (sel) => !!sel && sel.platform_admin === true,
  revoke,
  mount(host, sel) {
    bump();
    if (sel.uid !== S.uid) { S.loaded = null; S.attempt = null; S.phase = null; S.confirm = null; S.draft = null; S.lost = null; S.gone = []; S.banner = null; S.entries = null; }
    S.uid = sel.uid; S.host = host; S.root = el('div');
    host.replaceChildren(S.root);
    const cached = S.uid ? store.get(CACHE(S.uid)) : null;
    if (S.loaded) S.status = 'ready';
    else if (cached) adopt(cached, { fromCache: true });
    else S.status = 'loading';
    render();
    if (S.attempt) recover(S.confirm ? S.confirm.draft : P.draftFields(S.draft).values);   // an attempt kept from before leaving is reconciled FIRST
    else load();
  },
  unmount() {
    bump();
    releaseInert();
    S.picker = null;
    if (!S.attempt) { S.confirm = null; S.banner = null; if (!unsaved(S.draft) && !S.lost) S.draft = null; }   // a clean draft ends with the visit — unless the list is up: then the visit resumes at 7d (form + list, «Descartar»)
    if (S.host) S.host.replaceChildren();
    S.host = null; S.root = null; S.status = 'idle';
  },
  canLeave: () => !S.attempt && !unsaved(S.draft) && !S.lost,   // raw inputs: invalid text is unsaved too (codex #526-6)
  pending: () => !!S.attempt || !!S.lost,   // an unresolved save OR the «Tus cambios sin guardar» list holds the shell's reload guard while unmounted (codex #539)
});

export const _pinState = S;   // test-only view of the state (never read by the page)
