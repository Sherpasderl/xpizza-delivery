'use strict';
// PAYOUTS S2 (PLAN-payouts-golive r2 §1.2, r3 §2.5 R2 + R4; BUILD-ORDER S2; advisor 11-28: greatest-from semantics APPROVED) — the
// restaurant → PAYEE map, PURE. The payee is the legal entity paid per week (one RTN, razón social, billing email, bank account); a
// restaurant id (rid, a location) maps to at most one payee at any instant. The map is an APPEND-ONLY LOG
// `ledger_settings/payees/log/{key}` = { rid, payee, from, recorded_at, actor } | { rid, retired: true, from, recorded_at, actor },
// written ONLY by the owner CLI (tools/payout-payee.js) — never identity/brand_id (dispatcher-writable).
//   · KEYS are `e` + 6 digits (e000001, …), NEVER bare integers: RTDB serves an object with integer keys as an ARRAY (Codex #452 #1).
//   · the rid's payee at instant t = the entry with the GREATEST `from` ≤ t (ties: the greater key) — two payees can never overlap by
//     construction; a RETIREMENT (`retired: true`, no payee — RTDB stores no null, Codex #452 #2) ends the mapping (a retired branch).
//   · NEVER RETRO (r3 R2): an entry takes effect at least MIN_LEAD_MS after the SERVER time it is written (Codex #452 #4) — so `from` is
//     always after its own recorded_at and a later read can never select a different payee for a time a seal already saw. A seal reads the
//     log with `recorded_at < sealed_at` (`before`).
//   · the payee is FROZEN PER ORDER (r3 R4): resolved once at the order's created_at by the seal run's first application, never re-read.
// Refusals are value-free CODES (no rid / payee / time echoed — Codex #452 #8).
const { RID_RE } = require('../platform-manifest');

const NODE = 'ledger_settings/payees/log';
const KEY_RE = /^e\d{6}$/;
const PAYEE_RE = /^p_[a-z0-9_-]{2,40}$/;
const MIN_FROM = Date.UTC(2026, 0, 1);
const MIN_LEAD_MS = 3600000;          // ≥ 1 h after the write (the commission rate's rule: no race with an order being placed)
const MAX_AHEAD_MS = 366 * 86400000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const time = (x) => Number.isSafeInteger(x) && x >= MIN_FROM;
const keyOf = (i) => `e${String(i).padStart(6, '0')}`;

// a stored entry ⇒ { rid, payee (null when retired), from, recorded_at, actor } | null — ignored by EVERY reader when malformed, or when it
// does not take effect strictly AFTER the server recorded it (from ≤ recorded_at: a late commit — the ONE place «never retro» is
// enforced for payouts, Codex #457 #4; the CLI's refusal is the second check, never the guard)
function readEntry(e) {
  if (!isObj(e) || typeof e.rid !== 'string' || !RID_RE.test(e.rid) || !time(e.from) || !Number.isSafeInteger(e.recorded_at) || typeof e.actor !== 'string' || !e.actor) return null;
  if (!(e.from > e.recorded_at)) return null;
  if (e.retired === true && !('payee' in e)) return { rid: e.rid, payee: null, from: e.from, recorded_at: e.recorded_at, actor: e.actor };
  if (typeof e.payee === 'string' && PAYEE_RE.test(e.payee) && !('retired' in e)) return { rid: e.rid, payee: e.payee, from: e.from, recorded_at: e.recorded_at, actor: e.actor };
  return null;
}
const entriesOf = (log) => Object.entries(isObj(log) ? log : {}).filter(([k]) => KEY_RE.test(k)).map(([k, e]) => { const r = readEntry(e); return r && { key: k, ...r }; }).filter(Boolean);
const nextKey = (log) => keyOf(Object.keys(isObj(log) ? log : {}).filter((k) => KEY_RE.test(k)).reduce((m, k) => Math.max(m, Number(k.slice(1))), 0) + 1);

// the rid's payee at `at` ⇒ { payee, key } | null (no entry in effect, or retired). `before` = a seal's cut.
function payeeAt(log, rid, at, { before = Infinity } = {}) {
  let best = null;
  for (const e of entriesOf(log)) {
    if (e.rid !== rid || e.from > at || !(e.recorded_at < before)) continue;
    if (!best || e.from > best.from || (e.from === best.from && e.key > best.key)) best = e;
  }
  return best && best.payee !== null ? { payee: best.payee, key: best.key } : null;
}

// plan ONE new entry (payee null = a retirement) ⇒ { stored, refusals: [code] }; `now` is the SERVER time
function planEntry(log, { rid, payee, from }, now) {
  const refusals = [];
  if (typeof rid !== 'string' || !RID_RE.test(rid)) refusals.push('bad_rid');
  if (!(payee === null || (typeof payee === 'string' && PAYEE_RE.test(payee)))) refusals.push('bad_payee');
  if (!time(from)) refusals.push('bad_from');
  else if (!Number.isSafeInteger(now) || from < now + MIN_LEAD_MS) refusals.push('retro');
  else if (from > now + MAX_AHEAD_MS) refusals.push('too_far_ahead');
  if (!refusals.length) {
    const cur = payeeAt(log, rid, from);
    if ((cur ? cur.payee : null) === payee) refusals.push('no_change');
    if (entriesOf(log).some((e) => e.rid === rid && e.from === from)) refusals.push('same_instant');
    // owner 12-08 «A branch cannot be represented by another company»: a rid that EVER named a payee (any entry, scheduled ones included)
    // never names another — a retirement and a reopen to the SAME payee stay allowed; a branch that moves company onboards as a NEW restaurant
    if (payee !== null && entriesOf(log).some((e) => e.rid === rid && e.payee !== null && e.payee !== payee)) refusals.push('onboard_as_new_restaurant');
  }
  const stored = payee === null ? { rid, retired: true, from } : { rid, payee, from };
  return { stored, refusals };
}

module.exports = { NODE, KEY_RE, PAYEE_RE, MIN_FROM, MIN_LEAD_MS, MAX_AHEAD_MS, keyOf, nextKey, readEntry, entriesOf, payeeAt, planEntry };
