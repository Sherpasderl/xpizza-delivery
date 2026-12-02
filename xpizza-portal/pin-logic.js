// «Entrega con PIN» (PLAN-portal-g6-sherpa-admin r1 §2.8 + r2 §1; mockup G6-d YPfhFBPx) — the Sherpa-admin delivery-PIN screen's
// DECISIONS, free of DOM and SDK imports (the envio-logic.js split). pin.js does only the DOM plumbing.
//
// One platform-wide node, platform_config/delivery_pin, read / written by 5f's validator + rollout slice (delivery-pin-admin.js
// makePinAdmin; PLAN-5f-pin-config-validator-rollout r0 §2.3, kept by r1 / r2) behind the Envío admit() gate:
//   GET → { ok, config: { min_food_cents, max_attempts, enforce_all, enforce_rids }, rollout: { stage, canary_rids }, rev, updated_at, updated_by_name }
//   POST { expected_rev, …only what changed } → 200 (the same shape) | 400 bad_threshold | bad_attempts | bad_selector (+ the node and
//   unknown_rids when the MERGED selector names a rid the registry no longer holds) | bad_request | 403 | 409 stale | rollout_locked | 503.
// The screen's bounds are r1 §2.8's (L 100 – L 20,000 whole lempiras, 3–10 attempts): never wider than the writer's.
//
// The rollout STAGE (r2 §1) is the owner's (the CLI moves it; this screen never writes it). An unknown stage is 'dark': every enforcement
// option is locked and no body ever carries enforce_* (fail-closed). At canary_ok only «Solo en algunas sucursales» over the approved rids;
// «todas» only at all_ok. No admin name is stored (updated_by_name is always null): the audit line reads «Cambiado por Sherpa · {fecha}».
//
// THE DRAFT (codex #526) is ONE frozen object — { base: the loaded state at the first edit, text: the RAW inputs, mode, rids } — made only
// by newDraft / editDraft (a user action). A background read never touches it; unsaved = raw ≠ base (so invalid text counts).
// When a newer version overtakes it (stale / unproven), it is NEVER merged or sent (owner 11-30): unsavedRows lists what the admin had
// typed, read-only («Tus cambios sin guardar», G6-d 7b/7c/7d), and «Editar» starts clean from the current version.
//
// Saving is a compare-and-set on `rev`. classifyPost: SAVED only on a parsed 200 with expected + 1 (its committed snapshot adopted); a
// DEFINITIVE refusal (409 stale / rollout_locked, 400, 403) is shown with its own node; anything else is UNKNOWN until a FRESH GET
// decides it (classifyRecovery: nothing landed, or UNPROVEN — never «saved») — never a blind resend (the Envío rule).
import { lempiras } from './ventas-logic.js';
import { clock12 } from './portal-time.js';

export const DEFAULTS = Object.freeze({ lempiras: 1500, attempts: 5 });
export const BOUNDS = Object.freeze({ minL: 100, maxL: 20000, minAttempts: 3, maxAttempts: 10 });
const REV_LIMIT = 1e15;
const STAGES = new Set(['dark', 'canary_ok', 'all_ok']);
const RID_RE = /^[a-z0-9_]{1,64}$/;
// THE portal money format (ventas-logic lempiras, whole lempiras — the threshold is whole lempiras), «L» glued to its figure (16b)
export const money = (cents) => lempiras(cents).replace(' ', '\u00a0');

export const COPY = Object.freeze({
  err: Object.freeze({
    lempiras: `Usá lempiras enteros, de ${money(BOUNDS.minL * 100)} a ${money(BOUNDS.maxL * 100)}.`,
    attempts: 'Elegí entre 3 y 10 intentos.',
    branches: 'Elegí al menos una sucursal.',
  }),
  refusal: Object.freeze({
    stale: 'Tus cambios no se guardaron. Esta es la versión actual, guardada hace un momento: revisala y, si hace falta, editá sobre ella.',
    rollout_locked: 'Esa opción todavía no está habilitada para la prueba. Recargá para ver las sucursales aprobadas.',
    bad_selector: 'Una sucursal de la lista ya no existe en Sherpa. Quitala y volvé a guardar.',
    refused: 'No se guardó. Revisá los campos marcados.',
    forbidden: 'No tenés acceso a esta sección.',
    unknown: 'No pudimos confirmar si se guardó. Revisamos de nuevo antes de hacer nada.',
    unproven: 'Esta es la versión actual: revisala y, si hace falta, editá sobre ella.',   // owner-approved 11-30 (codex #528-2)
  }),
  lockAll: 'La verificación con PIN se habilita cuando la app del repartidor y Central estén listas.',
  lockTodas: 'Disponible cuando termine la prueba.',
  approvedOnly: 'Solo las sucursales aprobadas para la prueba',
  unavailable: 'No pudimos cargar la configuración',
  staleTitle: 'Alguien de Sherpa guardó antes que vos',
  unprovenTitle: 'No pudimos confirmar si se guardó',
  gone: 'Ya no existe',
});

const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const okRev = (v) => Number.isSafeInteger(v) && v >= 0 && v < REV_LIMIT;
const ridsOf = (m) => (plain(m) ? Object.keys(m).filter((k) => RID_RE.test(k) && m[k] === true).sort() : []);
const modeOf = (all, rids) => (all ? 'all' : rids.length ? 'some' : 'off');
const sameSet = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ── the read ────────────────────────────────────────────────────────────────────────────────────────────────────────────
// → { kind:'config', rev, updatedAt, cfg:{ lempiras, attempts, mode, rids }, stage, canary } | { kind:'forbidden' } | { kind:'unavailable' }
export function loadedState(res) {
  if (res && !res.transport && res.status === 403) return { kind: 'forbidden' };
  const b = res && !res.transport && res.status === 200 ? res.body : null;
  const c = plain(b) ? b.config : null;
  if (!plain(b) || b.ok !== true || !okRev(b.rev) || !plain(c)) return { kind: 'unavailable' };
  if (!Number.isSafeInteger(c.min_food_cents) || c.min_food_cents < 0 || c.min_food_cents % 100 !== 0) return { kind: 'unavailable' };
  if (!Number.isSafeInteger(c.max_attempts) || c.max_attempts < 1) return { kind: 'unavailable' };
  const rids = ridsOf(c.enforce_rids);
  const r = plain(b.rollout) ? b.rollout : null;
  const stage = r && STAGES.has(r.stage) ? r.stage : 'dark';
  return { kind: 'config', rev: b.rev, updatedAt: Number.isSafeInteger(b.updated_at) && b.updated_at > 0 ? b.updated_at : null, stage, canary: stage === 'canary_ok' ? ridsOf(r.canary_rids) : [],
    cfg: { lempiras: c.min_food_cents / 100, attempts: c.max_attempts, mode: modeOf(c.enforce_all === true, rids), rids } };
}

// which enforcement options the stage allows (frames 2 / 3 / 4)
export function modesFor(loaded) {
  const st = loaded && STAGES.has(loaded.stage) ? loaded.stage : 'dark';
  return { off: true, some: st !== 'dark', all: st === 'all_ok' };
}
// the rids the picker may offer: the approved canary set at canary_ok; every branch (the G2 rows) at all_ok; none while dark
export function pickable(loaded, allRids) {
  if (!loaded || loaded.stage === 'dark') return [];
  return loaded.stage === 'canary_ok' ? loaded.canary.slice() : (allRids || []).filter((r) => RID_RE.test(r));
}

// ── the fields ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export function parseLempiras(raw) {
  const t = typeof raw === 'string' ? raw.trim() : '';
  if (!/^[0-9]{1,6}$/.test(t)) return { ok: false, err: COPY.err.lempiras };
  const n = Number(t);
  return n >= BOUNDS.minL && n <= BOUNDS.maxL ? { ok: true, value: n } : { ok: false, err: COPY.err.lempiras };
}
export function parseAttempts(raw) {
  const t = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (!/^[0-9]{1,2}$/.test(t)) return { ok: false, err: COPY.err.attempts };
  const n = Number(t);
  return n >= BOUNDS.minAttempts && n <= BOUNDS.maxAttempts ? { ok: true, value: n } : { ok: false, err: COPY.err.attempts };
}

// the draft as the stage lets it be SENT: dark keeps the stored enforcement; canary_ok drops «todas» and any rid outside the approved set
function allowed(loaded, draft) {
  const m = modesFor(loaded);
  if (!m.some) return { mode: loaded.cfg.mode, rids: loaded.cfg.rids };   // dark: the stored enforcement, unchanged ⇒ toBody sends no enforce_* (fail-closed, ONE place)
  const ok = new Set(pickable(loaded, draft.rids));
  if (draft.mode === 'all' && !m.all) return { mode: 'some', rids: draft.rids.filter((r) => ok.has(r)).sort() };
  if (draft.mode === 'some') return { mode: 'some', rids: draft.rids.filter((r) => ok.has(r)).sort() };
  return { mode: draft.mode, rids: draft.mode === 'all' ? loaded.cfg.rids : [] };
}

// ── the draft (codex #526) ─────────────────────────────────────────────────────────────────────────────────────────────────
const deepFreeze = (o) => { Object.values(o).forEach((v) => { if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v); }); return Object.freeze(o); };
export function newDraft(loaded) {
  if (!loaded || loaded.kind !== 'config') throw new Error('pin: no config to edit');
  const c = loaded.cfg;
  return deepFreeze({ base: loaded, text: { lempiras: String(c.lempiras), attempts: String(c.attempts) }, mode: c.mode, rids: c.rids.slice() });
}
// a USER edit: { text?: { lempiras?, attempts? }, mode?, rids? } — the base is never replaced
export function editDraft(d, patch) {
  return deepFreeze({ base: d.base, text: { ...d.text, ...(patch.text || {}) }, mode: patch.mode !== undefined ? patch.mode : d.mode, rids: (patch.rids || d.rids).slice().sort() });
}
// the parsed fields; `values` (what a body is built from) falls back to the base where a field is invalid — `ok` gates every save
export function draftFields(d) {
  const b = d.base, l = parseLempiras(d.text.lempiras), a = parseAttempts(d.text.attempts);
  const values = { lempiras: l.ok ? l.value : b.cfg.lempiras, attempts: a.ok ? a.value : b.cfg.attempts, mode: d.mode, rids: d.rids.slice() };
  // «Solo en algunas sucursales» needs ≥ 1 sendable branch: the writer reads an empty list as «off» (codex #526-5)
  const branchErr = b.stage !== 'dark' && d.mode === 'some' && allowed(b, values).rids.length === 0 ? COPY.err.branches : null;
  return { l, a, branchErr, ok: l.ok && a.ok && !branchErr, values };
}
// unsaved = the RAW inputs differ from the base (invalid text included: the leave guard holds it)
export function rawDirty(d) {
  const c = d.base.cfg;
  return d.text.lempiras !== String(c.lempiras) || d.text.attempts !== String(c.attempts) || d.mode !== c.mode || !sameSet(d.rids.slice().sort(), c.rids);
}
export function canSave(d) {
  const f = draftFields(d);
  return f.ok && Object.keys(toBody(d.base, f.values)).length > 1;
}

// ONLY what changed, under the loaded rev (the writer keeps the stored rest)
export function toBody(loaded, draft) {
  const c = loaded.cfg, out = { expected_rev: loaded.rev };
  if (draft.lempiras !== c.lempiras) out.min_food_cents = draft.lempiras * 100;
  if (draft.attempts !== c.attempts) out.max_attempts = draft.attempts;
  const a = allowed(loaded, draft);
  if (a.mode !== c.mode || (a.mode === 'some' && !sameSet(a.rids, c.rids))) {
    if (a.mode === 'all') out.enforce_all = true;
    else {
      if (c.mode === 'all') out.enforce_all = false;
      out.enforce_rids = Object.fromEntries((a.mode === 'some' ? a.rids : []).map((r) => [r, true]));
    }
  }
  return out;
}

// ── the confirm diff (frame 5) ───────────────────────────────────────────────────────────────────────────────────────────
const MODE_WORD = (mode, n) => (mode === 'all' ? 'Todas las sucursales' : mode === 'some' ? `Prueba en ${n} ${n === 1 ? 'sucursal' : 'sucursales'}` : 'Desactivado');
// parts: { [rid]: { brand, branch } } from Envío's directory (pin.js partsOf); a rid without parts shows as itself
const label = (parts, r) => { const p = parts[r]; return p ? (p.branch ? `${p.brand} · ${p.branch}` : p.brand) : r; };
export function confirmDiff(loaded, draft, parts = {}) {
  const c = loaded.cfg, a = loaded.stage === 'dark' ? { mode: c.mode, rids: c.rids } : allowed(loaded, draft);
  const row = (k, was, now) => (was === now ? { k, was: null, now, tag: 'same' } : { k, was, now, tag: 'chg' });
  const rule = [row('Umbral de comida', money(c.lempiras * 100), money(draft.lempiras * 100)), row('Intentos', String(c.attempts), String(draft.attempts))];
  const where = [];
  if (loaded.stage !== 'dark') {
    where.push(row('Modo', MODE_WORD(c.mode, c.rids.length), MODE_WORD(a.mode, a.rids.length)));
    if (a.mode === 'some' || c.mode === 'some') {
      const before = new Set(c.mode === 'some' ? c.rids : []), after = new Set(a.mode === 'some' ? a.rids : []);
      for (const r of [...after].filter((x) => !before.has(x))) where.push({ k: label(parts, r), rid: r, was: null, now: null, tag: 'new' });
      for (const r of [...before].filter((x) => !after.has(x))) where.push({ k: label(parts, r), rid: r, was: null, now: null, tag: 'del' });
    }
  }
  return { rule, where };
}
// «Tus cambios sin guardar» (owner 11-30): ONLY what the admin changed, before (the version the edit started from) → theirs; invalid
// text as typed (it is still their input); the where-rows are the confirm diff's
export function unsavedRows(d, parts = {}) {
  const f = draftFields(d), o = d.base.cfg, diff = confirmDiff(d.base, f.values, parts);
  const typed = (row, ok, text, was) => (ok || text === String(was) ? row : { k: row.k, was: row.k === 'Intentos' ? String(was) : money(was * 100), now: text, tag: 'chg' });
  const rule = [typed(diff.rule[0], f.l.ok, d.text.lempiras, o.lempiras), typed(diff.rule[1], f.a.ok, d.text.attempts, o.attempts)];
  return [...rule, ...diff.where].filter((r) => r.tag !== 'same');
}
// a LATER stale MERGES into the list by field (codex #535-2): an earlier row stays; a field typed again shows its newest value
const rowKey = (r) => (r.rid ? `rid:${r.rid}` : r.k);
export function mergeUnsaved(prev, rows) {
  const out = new Map((prev || []).map((r) => [rowKey(r), r]));
  for (const r of rows) out.set(rowKey(r), r);
  return deepFreeze([...out.values()]);
}
// the ONE effect sentence, as segments [{ t, b? }] (G6-d: the amount, the branch names and the count bold) —
//   where 'confirm' (frame 5's callout): the branches by brand, «Centro y Col. Trejo (Pizzería Del Valle)»
//   where 'saved'   (frame 6's banner):  «los pedidos nuevos …», the branch COUNT
export function effectSegments(d, parts = {}, where = 'confirm') {
  const out = []; const t = (x) => out.push({ t: x }); const b = (x) => out.push({ t: x, b: true });
  const sep = (i, n) => (i === 0 ? '' : i === n - 1 ? ' y ' : ', ');
  t(where === 'saved' ? 'Desde ahora, los pedidos nuevos con comida desde ' : 'Desde ahora, los pedidos con comida desde '); b(money(d.lempiras * 100));
  if (d.mode === 'all') { t(' piden PIN en todas las sucursales, también en las que se sumen después.'); return out; }
  if (d.mode !== 'some') { t(' reciben PIN, pero ningún repartidor tiene que escribirlo.'); return out; }
  const n = d.rids.length;
  if (where === 'saved') { t(' piden PIN en '); b(`${n} ${n === 1 ? 'sucursal' : 'sucursales'}`); t('.'); return out; }
  const groups = []; const byBrand = new Map();
  for (const r of d.rids) {
    const p = parts[r];
    if (!p || !p.branch) { groups.push({ solo: p ? p.brand : r }); continue; }
    if (!byBrand.has(p.brand)) { const g = { brand: p.brand, branches: [] }; byBrand.set(p.brand, g); groups.push(g); }
    byBrand.get(p.brand).branches.push(p.branch);
  }
  t(' piden PIN en ');
  groups.forEach((g, gi) => {
    if (gi) t(sep(gi, groups.length));
    if (g.solo) { b(g.solo); return; }
    g.branches.forEach((br, bi) => { if (bi) t(sep(bi, g.branches.length)); b(br); });
    t(` (${g.brand})`);
  });
  t('. En las demás sucursales el PIN se emite, pero no se exige.');
  return out;
}
export const effect = (d, parts = {}, where = 'confirm') => effectSegments(d, parts, where).map((s) => s.t).join('');

// ── saving ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
// the immutable attempt: the body sent and the values it must land as
export function startAttempt(loaded, draft) {
  if (!loaded || loaded.kind !== 'config' || !okRev(loaded.rev)) throw new Error('pin: bad rev');
  const body = toBody(loaded, draft);
  const a = loaded.stage === 'dark' ? { mode: loaded.cfg.mode, rids: loaded.cfg.rids } : allowed(loaded, draft);
  return deepFreeze({ expectedRev: loaded.rev, body, expect: { lempiras: draft.lempiras, attempts: draft.attempts, mode: a.mode, rids: a.mode === 'some' ? a.rids.slice() : null } });
}
// → { kind: 'saved', loaded } (the COMMITTED snapshot) | { kind: 'refused', code, loaded|null } (definitive: nothing was written) |
//   { kind: 'unknown' } (settled by a fresh GET)
export function classifyPost(attempt, res) {
  if (res && !res.transport && res.status === 200) {
    const b = res.body;
    const L = plain(b) && b.ok === true && b.rev === attempt.expectedRev + 1 ? loadedState(res) : null;
    return L && L.kind === 'config' ? { kind: 'saved', loaded: L } : { kind: 'unknown' };
  }
  const code = postClaim(res);
  if (!code) return { kind: 'unknown' };
  return { kind: 'refused', code, loaded: refusalSnapshot(res) };   // a known refusal ENDS its attempt, with its node or not (codex #532-4)
}
// the node a refusal carries (the writer answers { ok:false, error, …the read's shape }) — null when absent or unreadable
export function refusalSnapshot(res) {
  if (!res || res.transport || (res.status !== 409 && res.status !== 400) || !plain(res.body) || !plain(res.body.config)) return null;
  const L = loadedState({ status: 200, body: { ...res.body, ok: true } });
  return L.kind === 'config' ? L : null;
}
// what a non-success POST CLAIMED
export function postClaim(res) {
  if (!res || res.transport) return null;
  const b = plain(res.body) ? res.body : {};
  if (res.status === 409 && b.error === 'stale') return 'stale';
  if (res.status === 409 && b.error === 'rollout_locked') return 'rollout_locked';
  if (res.status === 400 && b.error === 'bad_selector') return 'bad_selector';   // a rid the registry no longer holds (goneRids names them)
  if (res.status === 400) return 'refused';
  if (res.status === 403) return 'forbidden';
  return null;
}
// a FRESH GET after an UNKNOWN → not_landed | stale | unproven | forbidden | unknown — NEVER «saved» (codex #528-2): the writer keeps
// no per-attempt claim id, so a moved rev (even with these exact values) may be anyone's. Only a 200 for this attempt proves a save.
// The rev unmoved ⇒ nothing landed (the draft may be confirmed again).
export function classifyRecovery(attempt, res) {
  const L = loadedState(res);
  if (L.kind === 'forbidden') return 'forbidden';
  if (L.kind !== 'config') return 'unknown';
  return L.rev === attempt.expectedRev ? 'not_landed' : 'unproven';
}
export const refusalCopy = (code) => COPY.refusal[code] || COPY.refusal.unknown;
export const refusalTitle = (code) => (code === 'stale' ? COPY.staleTitle : code === 'unproven' ? COPY.unprovenTitle : 'No se guardó el cambio');
// the «Ya no existe» rows (frame 8): the rids a merged-selector bad_selector names. Optional on the wire (a malformed request's own
// selector is refused earlier with no node), so anything else is [] — the refusal copy still says what to do.
export function goneRids(res) {
  const b = res && !res.transport && res.status === 400 && plain(res.body) && res.body.error === 'bad_selector' ? res.body : null;
  return b && Array.isArray(b.unknown_rids) ? [...new Set(b.unknown_rids.filter((r) => typeof r === 'string' && RID_RE.test(r)))].sort() : [];
}

// ── the audit line (no admin name is stored): «Cambiado por Sherpa · mar 1 dic, 4:05 p. m.», Honduras time ────────────────────
const HN_OFFSET_MS = 6 * 3600 * 1000;
const DOW3 = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MON3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export function auditLine(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return null;
  const t = new Date(ms - HN_OFFSET_MS);
  return `Cambiado por Sherpa · ${DOW3[t.getUTCDay()]}\u00a0${t.getUTCDate()}\u00a0${MON3[t.getUTCMonth()]}, ${clock12(ms)}`;   // the date one unit (16b)
}
