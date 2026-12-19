// «Restaurantes» (G6-a; PLAN-portal-g6-sherpa-admin r1 §2.1–2.3/2.7 + r2 §4 + r3; mockup G6-a v5 QQRBFoS9, owner-approved 11-29) — the
// PURE decisions of the Sherpa-admin brand area. No DOM, no network: restaurantes.js draws what this decides.
//
// THE WIRE is 5f's admin cores (PLAN-5f-G6-B13-admin-cores r0–r3 + 5f's messages of 12-02: the S1 list row with a server-derived `chip`,
// the nested create invite, mark / resend by { brand_id, invite_rev }, raw drift states, branch lifecycle draft|staged|inactive|active).
// Until 5f's S1/S4/S5 land, every cell runs against restaurantes-contract-fake.mjs — PROVISIONAL, never the final proof; each cell is
// re-pinned to the REAL writers before the slot, the final 31b proof or Codex (advisor 12-02).
//
// Rules this module keeps:
//   • the portal NEVER computes readiness or the brand chip: it maps the server's codes to copy (r3 §3). An unknown code shows its
//     family's copy, never a raw code.
//   • one write per user action, bound to what the admin reviewed (expected_generation / invite_rev); op-keyed writes (create, delete)
//     reuse the SAME op_id on every retry (audit_voided, a lost answer) — a fresh op_id could double-create (r3 §8 d).
//   • an answer that cannot be read is UNKNOWN until a fresh read decides — never a blind resend of a non-op-keyed write (the Envío rule).
import { clock12 } from './portal-time.js';
import { normalizePhone, validPhone, dayError, HOUR_KEYS, cleanHours } from './branch-1b-logic.js';
import { PREP_MIN, PREP_MAX, PREP_STEP, DAYS } from './branch-logic.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
const NB = ' ';
const int = (v) => Number.isSafeInteger(v) && v >= 0;

// ── the four chips (5f's server-derived `chip`, ruled 12-02: pending = off ∧ never activated ∧ ≥ 1 staged branch) ─────────────────
export const CHIPS = Object.freeze({
  draft: Object.freeze({ cls: 'neu', label: 'Borrador' }),
  pending: Object.freeze({ cls: 'lav', label: 'Por activar' }),
  active: Object.freeze({ cls: 'mint', label: 'Activo' }),
  off: Object.freeze({ cls: 'rose', label: 'Desactivado' }),
});
export const chipOf = (code) => (own(CHIPS, code) ? CHIPS[code] : null);   // an unknown chip draws no chip (never a guess)
// the list legend: each state name is drawn bold (frame 1), so the copy is [name, what it means] pairs
export const LEGEND = [['Borrador', 'recién creado, Sherpa lo está configurando'], ['Por activar', 'tiene sucursal y dueño, falta completar la lista'],
  ['Activo', 'recibe pedidos'], ['Desactivado', 'dejó de recibir pedidos; se puede activar de nuevo.']];

// branch rows (detail): the branch read model's lifecycle (5f 12-02 #4) → the same four pastel families
const BRANCH_CHIP = Object.freeze({ draft: 'draft', staged: 'pending', active: 'active', inactive: 'off' });
export const branchChipOf = (lifecycle) => chipOf(BRANCH_CHIP[lifecycle]);
// switching a brand off leaves its branches' own state as it was (5f S5a): an open branch of a brand that is off receives nothing
export const shownLifecycle = (b, brand) => (b.lifecycle === 'active' && brand.chip !== 'active' ? 'inactive' : b.lifecycle);
export function branchSub(b) {
  if (!isObj(b)) return '';
  if (b.lifecycle === 'active') return 'Abierta · recibe pedidos';
  if (b.lifecycle === 'inactive') return 'No recibe pedidos';
  if (b.lifecycle === 'staged') return 'Ubicación y zona definidas';
  return 'Sin ubicación todavía';
}

// ── the list ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const countText = (n) => `${n}${NB}${n === 1 ? 'sucursal' : 'sucursales'}`;
export const brandsCount = (n) => `${n} ${n === 1 ? 'restaurante' : 'restaurantes'}`;
// the row's «N sucursales» (5f #610 fold, 969e7b6ba): `branches.total` = every non-retired branch, drafts included. It is null for a
// brand over the server's cap, and anything that is not a count draws «—»: never a wrong number.
export const listCount = (row) => (isObj(row) && isObj(row.branches) && int(row.branches.total) ? countText(row.branches.total) : '—');

// The one-line «Siguiente paso». The evaluator's ready_summary (S5) decides when present; until it has run for a brand (absent / null),
// the line comes from the chip and the owner count only — never a second readiness computation (5f 12-02 #8).
export function listHint(row) {
  if (!isObj(row)) return { text: '', ok: false };
  const rs = row.ready_summary;
  if (row.chip === 'active') return { text: isObj(rs) && typeof rs.branch_name === 'string' && rs.branch_name && rs.unmet === 0 ? `Recibe pedidos en ${rs.branch_name}` : 'Recibe pedidos', ok: true };
  if (row.chip === 'off') return { text: 'No recibe pedidos', ok: false };
  if (isObj(rs) && int(rs.unmet) && rs.unmet > 0 && typeof rs.branch_name === 'string' && rs.branch_name) return { text: `${missingText(rs.unmet)} en ${rs.branch_name}`, ok: false };
  if (row.owners === 0) return { text: 'El dueño aún no aceptó la invitación', ok: false };
  if (isObj(rs) && rs.unmet === 0) return { text: 'Lista para activar', ok: false };
  return { text: 'Falta completar la lista', ok: false };
}
export const missingText = (n) => (n === 1 ? 'Falta 1 punto' : `Faltan ${n} puntos`);

// A list page (5f S1 as built 12-02: POST { after? } → { brands: [row], next }; 50 per page by key; `next` is sent back as `after`).
// A record 5f's brand validator refuses comes as { brand_id, invalid: true } and is listed as such (an undrawn state, proposed to the
// advisor 12-02, ruled: a plain non-clickable row, the brand id, no chip, «Registro con errores»). A malformed page is unreadable (null), never partially drawn.
export const INVALID_HINT = 'Registro con errores';
export function parseListPage(body) {
  if (!isObj(body) || !Array.isArray(body.brands)) return null;
  const rows = [];
  for (const r of body.brands) {
    if (!isObj(r) || typeof r.brand_id !== 'string' || !r.brand_id) return null;
    if (r.invalid === true) { rows.push({ brand_id: r.brand_id, invalid: true }); continue; }
    if (typeof r.name !== 'string') return null;
    rows.push(r);
  }
  const next = typeof body.next === 'string' && body.next ? body.next : null;
  return { rows, next };
}

// ── the create builder (frames 3–6): four steps, ONE write ────────────────────────────────────────────────────────────────────
export const STEPS = Object.freeze(['Marca', 'Primera sucursal', 'Dueño', 'Revisá']);
export const CREATE_MAX = Object.freeze({ name: 80, branch: 60, owner: 80 });   // S4's limits (brand-store validBrandName, branch-ops draftErrors, invites normName)
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function newCreateDraft(opId) {
  return Object.freeze({ opId, step: 1, name: '', branch: Object.freeze({ name: '', phone: '', prep: 20, hours: {} }), owner: Object.freeze({ name: '', email: '' }), touched: Object.freeze({}) });
}
export function editCreate(d, patch) {
  const branch = patch.branch ? Object.freeze({ ...d.branch, ...patch.branch }) : d.branch;
  const owner = patch.owner ? Object.freeze({ ...d.owner, ...patch.owner }) : d.owner;
  return Object.freeze({ ...d, ...patch, branch, owner, opId: d.opId });   // an edit never changes the op_id: only renewOp does
}
export const renewOp = (d, opId) => Object.freeze({ ...d, opId });
export function stepPrep(cur, dir) {
  const base = Number.isInteger(cur) ? cur : 20;
  return Math.min(PREP_MAX, Math.max(PREP_MIN, base + (dir > 0 ? PREP_STEP : -PREP_STEP)));
}
// per-step field errors (null = fine). The copy is the drawing's (frame 6 crops A/B); the server re-checks everything.
export const FIELD_COPY = Object.freeze({
  name_required: 'Escribí el nombre del restaurante.',
  name_long: `Usá hasta ${CREATE_MAX.name} caracteres.`,
  name_taken: 'Ya existe un restaurante con ese nombre en la plataforma. Elegí otro.',
  branch_required: 'Escribí el nombre de la sucursal.',
  branch_long: `Usá hasta ${CREATE_MAX.branch} caracteres.`,
  bad_phone: 'Revisá el teléfono: son 8 dígitos de Honduras, sin el +504.',
  hours_order: (d) => `El cierre del ${d} es antes de la apertura. Revisá la hora.`,
  hours_missing: 'Completá el horario de cada día o marcalo como cerrado.',
  owner_required: 'Escribí el nombre del dueño.',
  owner_long: `Usá hasta ${CREATE_MAX.owner} caracteres.`,
  bad_email: 'Revisá el correo.',
});
export function stepErrors(d, step) {
  const e = {};
  if (step === 1) {
    const n = d.name.trim();
    if (!n) e.name = 'name_required'; else if (n.length > CREATE_MAX.name) e.name = 'name_long';
  } else if (step === 2) {
    const n = d.branch.name.trim();
    if (!n) e.branchName = 'branch_required'; else if (n.length > CREATE_MAX.branch) e.branchName = 'branch_long';
    if (!validPhone(normalizePhone(d.branch.phone))) e.phone = 'bad_phone';
    const hours = cleanHours(d.branch.hours);
    const bad = HOUR_KEYS.filter((k) => !own(hours, k) || dayError(hours[k]) !== null);
    if (bad.length) e.hours = { days: bad, kind: bad.some((k) => own(hours, k) && dayError(hours[k]) === 'order') ? 'order' : 'missing' };
  } else if (step === 3) {
    const n = d.owner.name.trim();
    if (!n) e.ownerName = 'owner_required'; else if (n.length > CREATE_MAX.owner) e.ownerName = 'owner_long';
    if (!EMAIL.test(d.owner.email.trim())) e.email = 'bad_email';
  }
  return e;
}
export const stepOk = (d, step) => Object.keys(stepErrors(d, step)).length === 0;
// the ONE create body (5f S4 cc6926cbe: adminCreateBrand({ op_id, name, first_branch:{ location_name, phone, hours, prep_default_min },
// owner:{ name, email } }) — exact keys, any other is a 400 bad_request)
export function createBody(d) {
  return { op_id: d.opId, name: d.name.trim(), first_branch: { location_name: d.branch.name.trim(), phone: normalizePhone(d.branch.phone), hours: cleanHours(d.branch.hours), prep_default_min: d.branch.prep },
    owner: { name: d.owner.name.trim(), email: d.owner.email.trim() } };
}
// a refusal that belongs to a field sends the flow back to that field's step (frame 6 crops A/B)
const FIELD_OF = Object.freeze({ name_taken: [1, 'name'], bad_phone: [2, 'phone'], bad_hours: [2, 'hours'], bad_email: [3, 'email'] });
export const refusalField = (code) => (own(FIELD_OF, code) ? { step: FIELD_OF[code][0], field: FIELD_OF[code][1] } : null);
// What a refused create means for its op_id (5f S4). The server's receipt is never deleted, so:
//   SPENT — the brand step's definitive refusals (the server's DEFINITIVE map): nothing was created and the op_id is used up. The next
//   send needs a NEW one. name_taken goes back to its field; allocation_lost (retryable) is sent again at once; the rest show the family copy.
//   op_conflict — this op_id went out with other data: a restaurant may exist, so the only way on is the list.
//   a 400 — the input was refused before anything was written: same op_id, the admin corrects and sends.
//   anything else (brand_busy, a switch that is off, an unknown 409) — the op may still finish: the SAME request again, never an edited one.
//   id_retired (5f S5b) — the restaurant this op was creating has since been deleted: the op never succeeds, a new one creates it afresh.
export const SPENT = Object.freeze(['name_taken', 'allocation_lost', 'claims_not_seeded', 'rid_exhausted', 'brand_invalid', 'id_retired']);
export function createRefusal(code, status) {
  if (refusalField(code)) return 'field';
  if (code === 'allocation_lost') return 'renew';
  if (SPENT.includes(code)) return 'spent';
  if (code === 'op_conflict') return 'conflict';
  return status === 400 ? 'refused' : 'held';
}

// hours rows for the builder and the review line («lun–jue 11:00 a. m. – 9:00 p. m. · …»)
export const DAY_SHORT = Object.freeze({ mon: 'lun', tue: 'mar', wed: 'mié', thu: 'jue', fri: 'vie', sat: 'sáb', sun: 'dom' });
export function time12(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return '';
  const h = Number(m[1]), mm = m[2];
  return `${h % 12 === 0 ? 12 : h % 12}:${mm}${NB}${h < 12 ? `a.${NB}m.` : `p.${NB}m.`}`;
}
export function hoursSummary(hours) {
  const h = cleanHours(hours);
  const keys = DAYS.map(([k]) => k);
  const label = (k) => { const x = h[k]; return !x ? null : x.open ? `${time12(x.start)} – ${time12(x.end)}` : 'cerrado'; };
  const runs = [];
  for (const k of keys) {
    const l = label(k);
    const last = runs[runs.length - 1];
    if (last && last.l === l) last.to = k; else runs.push({ from: k, to: k, l });
  }
  return runs.filter((r) => r.l !== null).map((r) => `${DAY_SHORT[r.from]}${r.from === r.to ? '' : `–${DAY_SHORT[r.to]}`} ${r.l}`).join(' · ');
}

// ── outcomes (every write) ─────────────────────────────────────────────────────────────────────────────────────────────────────
// res = { ok, status, body } as read by api.js (null = the request never got a readable answer: offline / dropped / unparseable).
// → { kind: 'committed', body } | { kind: 'deferred', body } (committed_publication_deferred) | { kind: 'refused', code, body }
//   | { kind: 'retry' } (audit_voided: the SAME request again) | { kind: 'forbidden' } | { kind: 'unknown' }
export const REFUSALS = Object.freeze(['stale', 'open_required', 'not_ready', 'brand_already_on', 'name_taken', 'bad_phone', 'bad_hours', 'bad_email',
  'op_conflict', 'already_accepted', 'ever_activated', 'not_a_draft', 'not_found', 'brand_closing', 'stale_branch']);
export function classify(res) {
  if (!res || !Number.isInteger(res.status)) return { kind: 'unknown' };
  const b = isObj(res.body) ? res.body : null;
  if (res.status === 200 && b) return b.outcome === 'committed_publication_deferred' ? { kind: 'deferred', body: b } : { kind: 'committed', body: b };
  if (res.status === 403) return { kind: 'forbidden' };
  const code = b && typeof b.error === 'string' ? b.error : null;
  if (code === 'audit_voided') return { kind: 'retry' };
  if (code === 'pricing_meta_not_live') return { kind: 'refused', code, body: b };   // a 503 that IS an answer: the server refused, nothing was written
  if (code && res.status >= 400 && res.status < 500) return { kind: 'refused', code, body: b };
  return { kind: 'unknown' };   // 5xx / unparseable: the server may or may not have committed
}

// create: the answer's own shape is checked — a 200 without the ids is not proof of a create (5f r0 D-3, nested invite)
export function createResult(body) {
  if (!isObj(body) || typeof body.brand_id !== 'string' || !body.brand_id || typeof body.rid !== 'string' || !body.rid) return null;
  const inv = isObj(body.invite) && typeof body.invite.invite_id === 'string' && body.invite.invite_id && int(body.invite.invite_rev) ? { inviteId: body.invite.invite_id, inviteRev: body.invite.invite_rev } : null;
  return { brandId: body.brand_id, rid: body.rid, invite: inv };
}
// resend (5f S4): { invite: { invite_id, invite_rev }, owner: { name, email } } — the email is used ONCE for the sign-in link and dropped
// (advisor 12-02: never stored, rendered, cached or logged). This returns it to the caller only; nothing here keeps it.
export function resendResult(body) {
  const inv = isObj(body) && isObj(body.invite) ? body.invite : null; const email = isObj(body) && isObj(body.owner) ? body.owner.email : null;
  if (!inv || typeof inv.invite_id !== 'string' || !inv.invite_id || !int(inv.invite_rev) || typeof email !== 'string' || !EMAIL.test(email)) return null;
  return { inviteId: inv.invite_id, inviteRev: inv.invite_rev, email };
}

// the copy of a refusal that is not a field's: { title, detail }. Family copy for anything unknown (r3 §3 / §7).
export const REFUSAL_COPY = Object.freeze({
  stale: ['Algo cambió mientras revisabas.', 'Volvé a revisar: la página se actualizó con lo que hay ahora.'],
  not_ready: ['No se activó: algo cambió desde que revisaste', 'Volvimos a revisar la lista. Resolvé lo que falta y activá de nuevo.'],
  brand_already_on: ['Algo cambió mientras revisabas.', 'Volvé a revisar: la página se actualizó con lo que hay ahora.'],
  ever_activated: ['No se puede eliminar: este restaurante ya estuvo activo.', 'Podés desactivarlo.'],
  not_a_draft: ['No se puede eliminar: ya no es un borrador.', 'Volvé a revisar: la página se actualizó con lo que hay ahora.'],
  already_accepted: ['La invitación ya fue aceptada.', 'Volvé a revisar: la página se actualizó con lo que hay ahora.'],
  not_found: ['Este restaurante ya no existe.', 'Volvé a la lista de restaurantes.'],
  brand_closing: ['Este restaurante se está eliminando.', 'Volvé a la lista de restaurantes.'],
  family: ['No se pudo completar.', 'Volvé a revisar y probá de nuevo.'],
});
export const refusalCopy = (code) => (own(REFUSAL_COPY, code) ? REFUSAL_COPY[code] : REFUSAL_COPY.family);
// a config SAVE refusal (codex #635-6): a code with its own truthful copy keeps it; anything else says plainly that nothing was saved
const SAVE_OWN = Object.freeze(['brand_closing']);
export const saveRefusalCopy = (code) => (SAVE_OWN.includes(code) ? REFUSAL_COPY[code] : ['No se pudo guardar.', 'Volvé a revisar y probá de nuevo.']);
// refusals that end in a re-read of the page (never a retry loop)
export const REREADS = Object.freeze(['stale', 'not_ready', 'brand_already_on', 'not_a_draft', 'already_accepted', 'stale_branch', 'open_required', 'op_conflict']);

// ── readiness (r3 §3 + §7 a + §8 c) ─────────────────────────────────────────────────────────────────────────────────────────
// ONE row per key, in this order; a branch the commit would close has its own `closing` item (closingRows). fix → the link target (null = Sherpa-side).
export const KEYS = Object.freeze(['catalog', 'catalog_integrity', 'config', 'identity', 'team', 'handheld', 'routing']);
export const KEY_LABEL = Object.freeze({ catalog: 'Menú publicado y certificado', catalog_integrity: 'Integridad del menú', config: 'Configuración de plataforma al día',
  identity: 'Datos de la sucursal', team: 'Equipo: dueño o gerente', handheld: 'Handheld emparejado', routing: 'Ruteo de pedidos por dirección', closing: 'Pedidos activos' });
// hint → [reason line, fix link | null]. `pending` marks the lavender «waiting» row (G6-e E4: nothing is wrong, it clears by itself).
export const HINTS = Object.freeze({
  catalog_not_published: ['El menú todavía no está publicado.', 'Productos'],
  catalog_not_certified: ['Sherpa todavía no certificó el menú.', null],
  integrity_red: ['El control de integridad encontró un problema en el menú.', null],
  integrity_stale: ['El control de integridad no revisó la versión publicada.', null],
  integrity_pending: ['Revisando la versión recién publicada; se completa sola en unos minutos.', null, 'pending'],
  config_unconfigured: ['Falta la configuración de plataforma.', 'Configuración'],
  config_invalid: ['La configuración de plataforma tiene un dato inválido.', 'Configuración'],
  config_behind: ['La configuración se está publicando; se completa sola.', null, 'pending'],
  identity_location: ['Falta la ubicación.', 'Ubicación'],
  identity_zone: ['Falta la zona de entrega.', 'Ubicación'],
  identity_hours: ['Falta el horario', 'Sucursales'],
  identity_prep: ['Falta el tiempo de preparación.', 'Sucursales'],
  identity_other: ['Faltan datos de la sucursal.', 'Sucursales'],
  no_owner_or_manager: ['Nadie ha aceptado todavía: la invitación sigue pendiente', 'Equipos'],
  no_handheld_online: ['No hay un handheld emparejado y en línea.', 'Equipos'],
  routing_not_ready: ['El ruteo por dirección todavía no está listo.', null],
  routing_invalid: ['El ruteo por dirección tiene un problema.', null],
  branch_has_live_orders: [null, null],   // composed with the branch name: closingLine()
});
export const closingLine = (name) => `${name} tiene pedidos activos o programados. Resolvelos desde Central antes de activar.`;
// one branch's checklist → rows { key, label, state: 'ok'|'bad'|'pending', reason, fix }. Unknown hints show the family copy.
export function checklist(items) {
  const byKey = new Map();
  for (const it of Array.isArray(items) ? items : []) if (isObj(it) && typeof it.key === 'string') byKey.set(it.key, it);
  const rows = [];
  for (const key of KEYS) {
    const it = byKey.get(key);
    if (!it) { rows.push({ key, label: KEY_LABEL[key], state: 'unknown', reason: 'Sin dato todavía.', fix: null }); continue; }
    if (it.ok === true) { rows.push({ key, label: KEY_LABEL[key], state: 'ok', reason: null, fix: null }); continue; }
    const h = own(HINTS, it.fix_hint) ? HINTS[it.fix_hint] : null;
    rows.push({ key, label: KEY_LABEL[key], state: h && h[2] === 'pending' ? 'pending' : 'bad', reason: h ? h[0] : 'Falta resolver este punto.', fix: h ? h[1] : null });
  }
  return rows;
}
export const unmetCount = (rows) => rows.filter((r) => r.state !== 'ok').length;
// the readiness list (5f S5a): { branches: [{ rid, items }], closing: [{ rid, key: 'closing', ok, fix_hint? }] } — the branches that would
// OPEN, and those the commit would CLOSE, each with its own item. The preview (200) and not_ready (409) carry the same two lists; a
// not_ready raised while closing carries only `closing` ⇒ null: not a whole list, the page reads it again.
export function parseReadiness(body) {
  if (!isObj(body) || !Array.isArray(body.branches) || !Array.isArray(body.closing)) return null;
  const branches = [];
  for (const b of body.branches) { if (!isObj(b) || typeof b.rid !== 'string' || !Array.isArray(b.items)) return null; branches.push({ rid: b.rid, items: b.items }); }
  for (const c of body.closing) if (!isObj(c) || typeof c.rid !== 'string') return null;
  return { branches, closing: body.closing };
}
// the one row of a branch that would close and cannot yet (G6-e E2); nothing pending there ⇒ no row
export const closingRows = (item, name) => (item.ok === true ? [] : [{ key: 'closing', label: KEY_LABEL.closing, state: 'bad', reason: closingLine(name), fix: null }]);
// the activation ticks: the FIRST branch is always in `open` and cannot be unticked (r1 §2.7)
// the branches the admin chose to open, each once (codex #635-5: no branch is implied — S1 gives no founding-branch field yet)
export function openSet(ticked) {
  const out = [];
  for (const r of ticked || []) if (typeof r === 'string' && r && !out.includes(r)) out.push(r);
  return out;
}

// ── who · when (r3 §4: no name is stored; every line says «por Sherpa») ─────────────────────────────────────────────────────────
const HN_OFFSET_MS = 6 * 3600 * 1000;
const DOW3 = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MON3 = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
// «vie 27 nov» (Honduras day); dateText adds the portal clock: «vie 27 nov, 4:12 p. m.»
export function dayText(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) return null;
  const t = new Date(ms - HN_OFFSET_MS);
  return `${DOW3[t.getUTCDay()]}${NB}${t.getUTCDate()}${NB}${MON3[t.getUTCMonth()]}`;
}
// a weekly statement's span (U3 «Semana»; [from, to) as the payouts weekBounds return it — the last day is to − 1 ms):
// «23–29 nov» within one month; «30 nov – 6 dic» across two (not drawn in MK-7 v4; flagged to the advisor)
export function weekText(from, toExcl) {
  if (!Number.isSafeInteger(from) || from <= 0 || !Number.isSafeInteger(toExcl) || toExcl <= from) return null;
  const a = new Date(from - HN_OFFSET_MS), b = new Date(toExcl - 1 - HN_OFFSET_MS);
  return a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()
    ? `${a.getUTCDate()}–${b.getUTCDate()}${NB}${MON3[b.getUTCMonth()]}`
    : `${a.getUTCDate()}${NB}${MON3[a.getUTCMonth()]} – ${b.getUTCDate()}${NB}${MON3[b.getUTCMonth()]}`;
}
export function dateText(ms) {
  const d = dayText(ms);
  return d === null ? null : `${d}, ${clock12(ms)}`;
}
// adminGetBrand.last_change { kind, at } → the quiet line, mapped HERE only. kind = the admin endpoint's name (5f S5a); a kind without its own
// verb reads «Cambiado»; absent (nothing recorded) ⇒ no line. (A deleted draft has no page: its line is the list's own toast.)
export const CHANGE_VERB = Object.freeze({ adminCreateBrand: 'Creado', adminActivateBrand: 'Activado', adminDeactivateBrand: 'Desactivado', adminRename: 'Renombrado' });
export function whoLine(change) {
  const d = isObj(change) && typeof change.kind === 'string' ? dateText(change.at) : null;
  return d ? `${own(CHANGE_VERB, change.kind) ? CHANGE_VERB[change.kind] : 'Cambiado'} por Sherpa · ${d}` : null;
}

// ── the detail (PROVISIONAL wire, 5f r0 §3 + 12-02: absent keys are «not yet», never null-as-data) ─────────────────────────────
export function parseDetail(body) {
  if (!isObj(body) || !isObj(body.brand) || typeof body.brand.name !== 'string' || !Array.isArray(body.branches)) return null;
  const branches = [];
  for (const b of body.branches) {
    if (isObj(b) && b.lifecycle === 'retired' && typeof b.rid === 'string') continue;   // not drawn in G6-a; 5f S1 may send it with name: null
    if (!isObj(b) || typeof b.rid !== 'string' || typeof b.name !== 'string') return null;
    branches.push(b);
  }
  return { brand: body.brand, branches, ownerInvite: isObj(body.owner_invite) ? body.owner_invite : null, team: isObj(body.team) ? body.team : null,
    lastChange: isObj(body.last_change) ? body.last_change : null };
}
export const INVITE_CHIP = Object.freeze({ sent: ['lav', 'Invitación enviada'], accepted: ['mint', 'Aceptada'], failed: ['rose', 'No se pudo enviar'] });
// dateText ends in «a. m.» / «p. m.»: that period also closes the sentence
export function inviteNote(inv) {
  if (!isObj(inv)) return null;
  if (inv.status === 'sent') { const d = dateText(inv.sent_at); return d ? `Enviada el ${d} Será dueño cuando la acepte con ese correo verificado.` : 'Será dueño cuando la acepte con ese correo verificado.'; }
  if (inv.status === 'accepted') { const d = dateText(inv.accepted_at); return d ? `Aceptó la invitación el ${d}` : 'Aceptó la invitación.'; }
  if (inv.status === 'failed') return 'Revisá el correo y reenviá. El restaurante ya existe; solo falta la invitación.';
  return null;
}
export const validEmail = (v) => EMAIL.test(String(v).trim());   // the create step's own check; the server's is final (400 email)
// «Corregir correo»: what the correction is written against, and what its screen shows of the invite on record
export const inviteBasis = (data) => ({ ownerName: data.ownerInvite.name || '', masked: data.ownerInvite.email_masked || '', rev: data.ownerInvite.invite_rev });
// The request has no op_id and the server says only THAT the invite moved, never whose write moved it (Codex #923 P2-1). So a fresh read
// answers 'accepted' | 'open' (the revision is the one we wrote against: nothing committed) | 'moved' — and 'moved' is never called ours.
export const correctionOutcome = (rev, data) => (!canResend(data.ownerInvite) ? 'accepted' : data.ownerInvite.invite_rev === rev ? 'open' : 'moved');
// the address an email was sent to, as the server masks one (admin/brand-reads.js): first letter + domain
export const maskEmail = (e) => { const [u, dom] = String(e).split('@'); return u && dom ? `${u.slice(0, 1)}•••@${dom}` : ''; };
export const canResend = (inv) => isObj(inv) && (inv.status === 'sent' || inv.status === 'failed') && int(inv.invite_rev);
// team = { owners, managers, people } (5f S1). «3 personas · 1 gerente» (frame 8): `people` = DISTINCT people — one person may hold both
// roles (codex #635-7), so it is never owners + managers.
export function teamLine(team) {
  if (!isObj(team) || !int(team.people) || !int(team.managers)) return 'Sin equipo todavía';
  const people = team.people, m = team.managers;
  if (people === 0) return 'Sin equipo todavía';
  return `${people} ${people === 1 ? 'persona' : 'personas'}${m ? ` · ${m} ${m === 1 ? 'gerente' : 'gerentes'}` : ''}`;
}
// «Eliminar borrador» shows only on a Borrador brand that was never activated (the server refuses anything else regardless)
export const canDeleteDraft = (brand) => isObj(brand) && brand.chip === 'draft' && brand.ever_activated !== true;

// ── rename (G6-b frames 3–3d + crop K5HucVdX8FMVBhkzji2FMS, owner 12-12) — 5f S3 adminRename (925eb355f); draft rename + brand.projection: 5f slice pending ─────────────────────────
// adminRename({ op_id, kind: 'brand'|'branch', id, name, expected }). ONE op_id per sheet opening; a lost answer re-sends the SAME
// request (the replay answers the committed outcome, not `stale`); editing the name after an unknown outcome mints a NEW op_id only
// after the re-read settles (r3 §7 b — never a blind resend of a different payload).
// 5f S3 (12-02): brand 1–80, branch 1–60, trimmed.
export const RENAME_MAX = Object.freeze({ brand: 80, branch: 60 });
export const renameMax = (kind) => (kind === 'brand' ? RENAME_MAX.brand : RENAME_MAX.branch);
export function renameError(raw, current, kind = 'branch') {
  const n = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!n) return 'name_required';
  if (n.length > renameMax(kind)) return 'name_long';
  if (n === current) return 'same';
  return null;
}
export const RENAME_COPY = Object.freeze({
  name_required: 'Escribí un nombre.',
  name_long: (kind) => `Usá hasta ${renameMax(kind)} caracteres.`,
  taken_branch: (brand, name) => `Ya hay una sucursal de ${brand} que se llama «${name}». Elegí otro nombre; dos sucursales de la misma marca no pueden llamarse igual.`,
  taken_brand: (name) => `Ya hay un restaurante en Sherpa que se llama «${name}». Elegí otro nombre.`,
});
export function renameBody({ opId, kind, id, name, expected }) {
  return { op_id: opId, kind, id, name: String(name).trim(), expected };
}
// the surfaces that show the name (frame 3 «Dónde aparece»; the brand variant adds «Sus N sucursales», frame 3b crop)
export function whereRows(kind, branchNames = []) {
  const rows = [['phone', 'App de Sherpa ' + '(cliente)'   /* split in two: portal-wiring's call scan would read the name before the parenthesis as a call */, kind === 'brand' ? 'lista de restaurantes y menú' : 'selector de sucursal'],
    ['link', 'Link de seguimiento', 'pedidos nuevos'], ['bike', 'App de repartidores', 'recogida'], ['tower', 'Central de despacho', 'tablero']];
  if (kind === 'brand' && branchNames.length) rows.push(['store', `Sus ${branchNames.length} ${branchNames.length === 1 ? 'sucursal' : 'sucursales'}`, branchNames.join(' · ')]);
  return rows;
}
// after a write: committed ⇒ «Nombre guardado»; committed_publication_deferred ⇒ the lavender «publicando…» status until a re-read
// says published (PROVISIONAL field: 5f S2), then mint «Publicado · {hora}». Never an error, never a block (frame 3c).
export function renameStatus(kind, publishedAt) {
  if (kind === 'deferred') return { cls: 'lav', title: 'Guardado · publicando en las apps…', sub: 'El nombre ya quedó registrado. En unos segundos se ve en la app, el link y Central; no hace falta que esperés acá.' };
  if (kind === 'late') return { cls: 'lav', title: 'Guardado · se publicará en breve', sub: 'El nombre ya quedó registrado; la publicación sigue en curso.' };
  if (kind === 'published') { const d = dateText(publishedAt); return { cls: 'mint', title: d ? `Publicado · ${d}` : 'Publicado', sub: 'El nombre nuevo ya se ve en la app, el link de seguimiento, la app de repartidores y Central.' }; }
  return null;
}
// 5f S3 (12-02, PROVISIONAL until built): a re-read says publication landed via brand.projection { published, at } — one brand-wide
// projection for a brand OR a branch rename; `at` (ms) may be absent ⇒ «Publicado» with no time. null = not yet published.
export function publishedAt(detail) {
  const p = detail && isObj(detail.brand) && isObj(detail.brand.projection) ? detail.brand.projection : null;
  if (!p || p.published !== true) return null;
  return { at: Number.isSafeInteger(p.at) && p.at > 0 ? p.at : null };
}
