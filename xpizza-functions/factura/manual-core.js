'use strict';

/**
 * Manual factura — an owner-issued factura for an off-app sale (PLAN-manual-factura r3 §1–§5 + §8). The core every caller uses
 * (the owner CLI now, the portal endpoints later).
 *
 * ISSUE = ONE RTDB transaction on restaurants/{rid}/factura_config. That node is the PARENT of the config fields (CAI, range, expiry)
 * AND seq, so a renewal can't slip between validation and the increment, and it serializes against the app allocator's child-seq
 * transaction (RTDB retries one of two overlapping transactions). Inside it:
 *   idempotent by opId (the same payload ⇒ the existing número; a changed payload ⇒ op_reused) → validate the config (fail-closed:
 *   not is_temp, an ISO fecha_limite present and not past in Honduras-local time, range_start ≤ next ≤ range_end) → validate the amounts
 *   (safe-integer cents, total > 0, components ≥ 0, the canonical 15% split) → seq.last_reserved += 1 and manual/{opId} = the COMPLETE
 *   rendered record snapshot + { numero, payload, issued_by, issued_at, state:'issued' }.
 * One commit = número + record. seq.pending is never touched (the app's key space); /orders is never written.
 *
 * repairCopy derives the print copy facturas/{rid}/manual~{opId} ONLY from that snapshot (never the current config): create it when
 * missing; when the authority is voided, set the copy's void false→true; never un-void, never overwrite a copy's fields.
 * VOID = a monotonic transaction issued → voided on the authority, then repairCopy.
 * The restaurant must be a platform-factura restaurant (eligibility.usesPlatformFactura — the single fiscal authority).
 */

const crypto = require('crypto');
const { priceBreakdown } = require('./money');
const { buildFacturaRecord, hnDateISO } = require('./build-record');
const { usesPlatformFactura } = require('./eligibility');
const { printedAckFailed } = require('./print-recovery');   // the print agent's own marker test (byte-synced, factura/sync.test.js)
const { unsupportedChars } = require('./printable');   // the frozen encoder's faithful-character rule (escpos.js:51, pinned) — no printed free text may misencode (Codex #623 P2)

const OP_ID_RE = /^mf_[0-9a-f]{16}$/;   // ONE strict format, disjoint from a short ref (M- + UPPERCASE hex) — Codex #252-3
const RID_RE = /^[a-z0-9_]{1,40}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_CONCEPT = 'Elaboración de Pizzas';
const CONCEPT_MAX = 28;   // the renderer truncates a qty-1 line past this (xpizza-factura/src/renderer.js)
const MAX_LINES = 20;     // owner brief 12-03: a small, stated cap on manual line items
// The renderer's CANT.+DESCRIPCION cell is WIDTH(48) − ITEM_RIGHT(18) = 30 columns and holds "{qty} {description}"
// (xpizza-factura/src/renderer.js, FROZEN — never edited by this slice). So the per-line description budget =
// 30 − (digits(qty) + 1); CONCEPT_MAX (28) is exactly this for qty 1. The renderer-measure test cell PROVES this
// constant against the real layout, so the limit is measured, never asserted.
const ITEM_LEFT = 30;
const lineDescMax = (qty) => ITEM_LEFT - (String(qty).length + 1);
// round-half-up(baseCents × 15 / 100) as an EXACT integer (no float): base×15 is integer, +50 then floor-div 100.
const roundHalfUpPct15 = (baseCents) => Math.floor((baseCents * 15 + 50) / 100);
const NAME_MAX = 80;
const REASON_MAX = 120;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
// A safe monetary ceiling — L 10,000,000.00 (Codex #623 P3). With total bounded here, the itemized base (≤ total) keeps
// base × 15 far inside Number.MAX_SAFE_INTEGER, so the exact round-half-up stays exact without BigInt.
const MAX_TOTAL_CENTS = 1000000000;
// The first character of `str` the printer cannot reproduce, with its code point — or null if every character prints.
const firstBadChar = (str) => { const bad = unsupportedChars(str); return bad.length ? { char: bad[0], cp: bad[0].codePointAt(0) } : null; };

const configPath = (rid) => `restaurants/${rid}/factura_config`;
const manualPath = (rid, opId) => `${configPath(rid)}/manual/${opId}`;
const COPY_PREFIX = 'manual~';   // '~' is outside every server order-id charset (/^[A-Za-z0-9_-]{1,64}$/), so no app order's factura key can be a manual copy
// (the only other writers of a ~-keyed order are trusted staff accounts (Central dispatcher + kitchen), via whole-order or child /status writes; colliding
// with a REAL copy needs the never-shown 64-bit opId (facturas + factura_config are client-unreadable): it cannot occur). PLAN-manual-factura §6.
const copyPath = (rid, opId) => `facturas/${rid}/${COPY_PREFIX}${opId}`;
const isSafeCents = (v) => Number.isSafeInteger(v);
const text = (v) => (v == null ? '' : typeof v === 'string' ? v.trim() : null);

// The repeatable --line items, validated. Each line: { qty: positive int, description, unit_cents: positive int }.
// Returns { lines: [{ qty, description, unit_cents, base_cents }], base_cents: Σ } — or { code, detail? }. A malformed
// element (a CLI parse that returned null) is a bad_line. The owner (vos) CLI turns the code + detail into one Spanish line.
function normalizeLines(lines) {
  if (!Array.isArray(lines) || lines.length === 0) return { code: 'bad_line' };
  if (lines.length > MAX_LINES) return { code: 'too_many_lines', detail: { count: lines.length, max: MAX_LINES } };
  const out = [];
  let base = 0;
  for (const raw of lines) {
    if (!raw || typeof raw !== 'object') return { code: 'bad_line' };
    const qty = raw.qty; const unit = raw.unit_cents; const description = text(raw.description);
    if (!Number.isSafeInteger(qty) || qty <= 0) return { code: 'bad_line_qty' };
    if (!isSafeCents(unit) || unit <= 0) return { code: 'bad_line_price' };
    if (description === null || description === '' || CTRL_RE.test(description)) return { code: 'bad_line_desc' };
    if (description.length > lineDescMax(qty)) return { code: 'line_desc_too_long', detail: { description, qty, max: lineDescMax(qty) } };
    const bc = firstBadChar(description);
    if (bc) return { code: 'bad_line_char', detail: { description, char: bc.char, cp: bc.cp } };   // would misprint — refuse BEFORE any número is reserved
    const lineBase = qty * unit;
    if (!isSafeCents(lineBase) || !isSafeCents(base + lineBase)) return { code: 'bad_line_price' };
    base += lineBase;
    out.push({ qty, description, unit_cents: unit, base_cents: lineBase });
  }
  return { lines: out, base_cents: base };
}

// The payload as stored (immutable) — or { code } when it can't be a manual factura.
// Two shapes: SINGLE-LINE (no `lines` key) is byte-identical to before — a --concept line at the canonical 15% split.
// MULTI-LINE (`lines` present) defines the document from the owner's per-line bases: base = Σ (qty × unit_sin_isv),
// ISV = round-half-up(base × 15/100); both the sum (base + ISV == total) AND the canonical priceBreakdown(total) must
// agree (OD-MF3 «true 15%», kept). With lines, --concept is refused (ambiguous).
function normalizePayload(p) {
  if (!p || typeof p !== 'object') return { code: 'bad_request' };
  const concept = text(p.concept); const name = text(p.customer_name); const rtn = text(p.rtn);
  const multi = p.lines !== undefined;
  if (multi) {
    if (concept === null) return { code: 'bad_concept' };
    if (concept !== '') return { code: 'concept_with_lines' };   // --line defines the document; --concept would be ambiguous
  } else if (concept === null || concept.length > CONCEPT_MAX || CTRL_RE.test(concept)) return { code: 'bad_concept' };
  if (name === null || name.length > NAME_MAX || CTRL_RE.test(name)) return { code: 'bad_name' };
  { const bn = firstBadChar(name); if (bn) return { code: 'bad_name_char', detail: { field: 'customer_name', char: bn.char, cp: bn.cp } }; }   // CLIENTE prints in both paths
  if (rtn === null || (rtn !== '' && !/^\d{14}$/.test(rtn))) return { code: 'bad_rtn' };
  if (rtn !== '' && name === '') return { code: 'name_required_with_rtn' };
  const total = p.total_cents;
  if (!isSafeCents(total) || total <= 0) return { code: 'bad_amount' };
  if (total > MAX_TOTAL_CENTS) return { code: 'total_too_large', detail: { total, max: MAX_TOTAL_CENTS } };

  if (multi) {
    const nl = normalizeLines(p.lines);
    if (nl.code) return nl;   // carries `detail` for the owner's numbered message
    const base = nl.base_cents;             // the lines are the authority for the base (never p.base_cents)
    if (!isSafeCents(base) || base <= 0) return { code: 'bad_amount' };
    const canon = priceBreakdown(total);    // the platform's canonical tax-inclusive split of the total (what the app computes)
    // OD-MF3 «true 15%»: the itemized lines AND the canonical split must agree, as two independently-reachable conditions —
    //   (1) the lines foot to the total's canonical base (a wrong base fails here); and
    //   (2) that base's true 15% (round-half-up) is the total's ISV — a total whose canonical split is not round-half-up-15%-
    //       clean fails here (e.g. 0.04 ⇒ canonical base 0.03 / ISV 0.01, but round-half-up(15% of 0.03) = 0.00).
    // Checking them in THIS order keeps each live (a sum-consistent base always satisfies the canonical split, so the reverse
    // order would make #2 unreachable). base == canon.subtotal ⇒ base + canon.isv == total, so the sum foots by construction.
    if (base !== canon.subtotal_cents) return { code: 'lines_total_mismatch', detail: { line_sum: base, canon_base: canon.subtotal_cents, canon_isv: canon.isv_cents, total } };
    if (roundHalfUpPct15(base) !== canon.isv_cents) return { code: 'lines_canonical_mismatch', detail: { base, isv_true: roundHalfUpPct15(base), canon_isv: canon.isv_cents, total } };
    return { payload: { concept: '', customer_name: name, rtn, base_cents: base, isv_cents: canon.isv_cents, total_cents: total, lines: nl.lines } };
  }

  { const bc = firstBadChar(concept); if (bc) return { code: 'bad_concept_char', detail: { field: 'concept', char: bc.char, cp: bc.cp } }; }   // the concept prints only on the single-line path
  const base = p.base_cents; const isv = p.isv_cents;
  if (!isSafeCents(base) || !isSafeCents(isv)) return { code: 'bad_amount' };
  const canon = priceBreakdown(total);   // cents, tax-inclusive 15%
  if (isv !== canon.isv_cents || base !== total - isv) return { code: 'bad_amount' };   // implies isv ≥ 0 and base ≥ 0 (no separate sign check)
  return { payload: { concept: concept || DEFAULT_CONCEPT, customer_name: name, rtn, base_cents: base, isv_cents: isv, total_cents: total } };
}

// The short reference printed on the PEDIDO line (owner Q4 11-21): «M-» + hex of sha256(opId), 8 chars unless an existing manual record
// already holds it — then extended (decided inside the issuing transaction, so two issues can't take the same one).
const shortRefOf = (opId, len) => `M-${crypto.createHash('sha256').update(String(opId)).digest('hex').slice(0, len).toUpperCase()}`;
const SHORT_REF_RE = /^M-[0-9A-F]{8,64}$/;
function freeShortRef(manual, opId) {
  const used = new Set(Object.values(manual || {}).map((m) => m && m.short_ref).filter(Boolean));
  for (let k = 8; k <= 64; k += 2) { const ref = shortRefOf(opId, k); if (!used.has(ref)) return ref; }
  return null;
}

const hashOf = (payload) => crypto.createHash('sha256').update(JSON.stringify(Object.keys(payload).sort().map((k) => [k, payload[k]]))).digest('hex');

// why the config can't issue `next` (null = it can) — fail-closed
const filled = (v) => typeof v === 'string' && v.trim() !== '';
const realDate = (iso) => { const d = new Date(`${iso}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso; };
function configRefusal(cfg, next, today) {   // today = the Honduras-local ISO date (hnDateISO)
  if (!filled(cfg.cai_code) || !filled(cfg.prefix) || !filled(cfg.rtn) || !filled(cfg.legal_name)   // the printed fiscal identity (Codex #252-6)
    || !cfg.seq || !Number.isSafeInteger(cfg.seq.last_reserved) || !Number.isSafeInteger(cfg.range_start) || !Number.isSafeInteger(cfg.range_end)) return 'config_invalid';
  if (cfg.is_temp === true) return 'config_temp';
  if (typeof cfg.fecha_limite !== 'string' || !ISO_DATE_RE.test(cfg.fecha_limite) || !realDate(cfg.fecha_limite)) return 'config_no_expiry';
  if (today > cfg.fecha_limite) return 'config_expired';
  if (next > cfg.range_end) return 'range_exhausted';
  if (next < cfg.range_start) return 'range_invalid';
  return null;
}

// The rendered record for a manual sale — the SAME builder the app uses, fed a one-line cash order. Pure (the CLI preview uses it too).
function buildManualRecord(cfg, payload, numero, { now, opId, shortRef = shortRefOf(opId, 8) }) {
  const multi = Array.isArray(payload.lines) && payload.lines.length > 0;
  const order = {
    orderId: shortRef,   // ⇒ the PEDIDO line; the record's order_id stays the manual key below
    items: multi
      ? payload.lines.map((l) => ({ qty: l.qty, description: l.description, line_gross_cents: l.base_cents }))
      : [{ qty: 1, description: payload.concept, line_gross_cents: payload.total_cents }],
    subtotal_cents: payload.base_cents, tax_cents: payload.isv_cents, total_cents: payload.total_cents,
    customer_name: payload.customer_name || 'Consumidor Final', razon_social: payload.customer_name, rtn_cliente: payload.rtn,
    payment_method: 'cash',
  };
  const record = { ...buildFacturaRecord({ order, config: cfg, reserved: numero, now }), order_id: `${COPY_PREFIX}${opId}` };
  if (multi) {
    // build-record's reconcileLineBases derives per-line bases from gross and absorbs the rounding residual into the LAST
    // line. The owner's per-line base is EXACT (qty × unit_sin_isv) and the sum equals the subtotal (validated above), so
    // the printed PRECIO column must show those exact bases. Override here (in the manual core) — build-record is untouched.
    record.items = payload.lines.map((l) => ({ qty: l.qty, description: l.description, desc_pct: 0, base_cents: l.base_cents }));
  }
  return record;
}

function refuse(code) { return { ok: false, code }; }

async function issueManual(db, { rid, opId, payload, issuedBy, now }) {
  if (typeof rid !== 'string' || !RID_RE.test(rid)) return refuse('bad_request');
  if (!usesPlatformFactura(rid)) return refuse('not_platform_factura');
  if (typeof opId !== 'string' || !OP_ID_RE.test(opId)) return refuse('bad_op_id');
  if (typeof issuedBy !== 'string' || !issuedBy) return refuse('bad_request');
  const norm = normalizePayload(payload);
  if (norm.code) return { ok: false, code: norm.code, detail: norm.detail };   // detail (the compared numbers) reaches the owner message
  const hash = hashOf(norm.payload);
  let out;
  await db.ref(configPath(rid)).transaction((cfg) => {
    out = null;
    if (cfg === null) { out = { code: 'config_missing' }; return null; }   // null-first: a real config re-runs this with its value
    const existing = cfg.manual && cfg.manual[opId];
    if (existing) { out = existing.payload_hash === hash ? { existing } : { code: 'op_reused' }; return cfg; }   // never abort on a value seen locally: returned unchanged, the server confirms it (or re-runs this with its own)
    const next = (cfg.seq && cfg.seq.last_reserved) + 1;
    const why = configRefusal(cfg, next, hnDateISO(now));
    if (why) { out = { code: why }; return cfg; }   // e.g. a partial local cache after a same-process update() must not refuse a valid config
    const shortRef = freeShortRef(cfg.manual, opId);
    if (!shortRef) { out = { code: 'short_ref_exhausted' }; return cfg; }
    const record = buildManualRecord(cfg, norm.payload, next, { now, opId, shortRef });
    const entry = { op_id: opId, short_ref: shortRef, source: 'manual', payload: norm.payload, payload_hash: hash, numero: next, factura_number: record.factura_number,
      record, issued_by: issuedBy, issued_at: now, state: 'issued' };
    out = { entry };
    return { ...cfg, seq: { ...cfg.seq, last_reserved: next }, manual: { ...(cfg.manual || {}), [opId]: entry } };
  }, undefined, false);   // applyLocally=false: a parent-node null-first pass applied locally would blind same-process readers of factura_config (the app allocator reads it)
  if (!out || out.code) return refuse((out && out.code) || 'config_missing');
  const e = out.entry || out.existing;
  await repairCopy(db, { rid, opId });   // idempotent; a crash before it is healed by the next call / a re-run
  return { ok: true, idempotent: !!out.existing, numero: e.numero, factura_number: e.factura_number, short_ref: e.short_ref, state: e.state, op_id: opId };
}

async function repairCopy(db, { rid, opId }) {
  const auth = (await db.ref(manualPath(rid, opId)).once('value')).val();
  if (!auth || !auth.record) return { ok: false, code: 'not_found' };
  const voided = auth.state === 'voided';
  let created = false; let voidSet = false;
  await db.ref(copyPath(rid, opId)).transaction((cur) => {
    created = false; voidSet = false;
    if (cur === null) {   // create from the SNAPSHOT (a real copy makes RTDB re-run this with its value)
      created = true;
      return { ...auth.record, void: voided, ...(voided ? { void_reason: auth.void_reason || '', voided_at: auth.voided_at } : {}) };
    }
    if (voided && cur.void !== true) { voidSet = true; return { ...cur, void: true, void_reason: auth.void_reason || '', voided_at: auth.voided_at }; }   // false → true only
    return cur;   // never un-void, never overwrite (unchanged: the server confirms the copy we judged)
  }, undefined, false);   // applyLocally=false: no speculative local value for same-process readers
  return { ok: true, created, void_set: voidSet };
}

async function voidManual(db, { rid, opId, reason, voidedBy, now }) {
  if (typeof rid !== 'string' || !RID_RE.test(rid) || typeof opId !== 'string' || !OP_ID_RE.test(opId)) return refuse('bad_request');
  if (!usesPlatformFactura(rid)) return refuse('not_platform_factura');
  const why = text(reason);
  if (why === null || why.length > REASON_MAX || CTRL_RE.test(why) || typeof voidedBy !== 'string' || !voidedBy) return refuse('bad_request');
  let out;
  await db.ref(manualPath(rid, opId)).transaction((cur) => {
    out = null;
    if (cur === null) { out = { code: 'not_found' }; return null; }
    if (cur.state === 'voided') { out = { idempotent: true }; return cur; }
    if (cur.state !== 'issued') { out = { code: 'bad_state' }; return cur; }
    out = { voided: true };
    return { ...cur, state: 'voided', void_reason: why, voided_by: voidedBy, voided_at: now };
  }, undefined, false);   // applyLocally=false: no speculative local value for same-process readers
  if (!out || out.code) return refuse((out && out.code) || 'not_found');
  await repairCopy(db, { rid, opId });
  const copy = (await db.ref(copyPath(rid, opId)).once('value')).val();
  if (!copy || copy.void !== true) return refuse('copy_not_voided');   // success only once the printable copy shows voided (a re-run repairs it)
  return { ok: true, idempotent: !!out.idempotent };
}

// The ONE op a key names: an opId as is, or the short ref printed on the paper (one read of the low-volume manual node). null = none.
async function resolveOp(db, { rid, key }) {
  if (typeof key !== 'string' || typeof rid !== 'string' || !RID_RE.test(rid)) return null;
  if (OP_ID_RE.test(key)) return (await db.ref(manualPath(rid, key)).once('value')).val() ? key : null;
  if (!SHORT_REF_RE.test(key)) return null;
  const all = (await db.ref(`${configPath(rid)}/manual`).once('value')).val() || {};
  return Object.keys(all).find((k) => OP_ID_RE.test(k) && all[k] && all[k].short_ref === key) || null;
}

// The copy's print state, allowlisted (never the raw print_error text).
const printClass = (copy) => (copy && copy.printed === true ? 'printed' : printedAckFailed(copy) ? 'printed_ack_failed' : 'not_printed');

// Status for one manual factura (by opId or short ref). Runs the idempotent repairCopy first (no periodic caller until the portal
// release), then reports the authority + the copy, issuance and printing separately.
async function statusManual(db, { rid, key }) {
  const opId = await resolveOp(db, { rid, key });
  if (!opId) return { found: false };
  await repairCopy(db, { rid, opId });
  const auth = (await db.ref(manualPath(rid, opId)).once('value')).val();
  const copy = (await db.ref(copyPath(rid, opId)).once('value')).val();
  return { found: true, op_id: opId, short_ref: auth.short_ref, state: auth.state, numero: auth.numero, factura_number: auth.factura_number, total_cents: auth.payload && auth.payload.total_cents,
    issued_at: auth.issued_at, voided_at: auth.voided_at || null, copy: !!copy, print: printClass(copy), copy_void: !!(copy && copy.void) };
}

module.exports = { COPY_PREFIX, issueManual, repairCopy, voidManual, statusManual, resolveOp, normalizePayload, normalizeLines, buildManualRecord, configRefusal, shortRefOf, roundHalfUpPct15, lineDescMax, OP_ID_RE, SHORT_REF_RE, DEFAULT_CONCEPT, CONCEPT_MAX, MAX_LINES, ITEM_LEFT, MAX_TOTAL_CENTS };
