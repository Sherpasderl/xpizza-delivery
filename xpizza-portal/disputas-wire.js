// «Disputas» (U3, Sherpa-admin) — the wire decisions: parse the three S10 answers into what the page draws, and classify a decide.
// Wire = 3a S10 FINAL 61f0e8c7b (re-pinned 12-08; the fake is held to the real handlers by disputas-s10-parity.test.mjs).
// A malformed answer is NEVER partly drawn: parse* returns null and the page shows its load error (a dropped row would hide a dispute).
import { orderNo, sentence, CODES } from './disputas-logic.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isMs = (v) => Number.isSafeInteger(v) && v > 0;
const msOrNull = (v) => (v === null || v === undefined ? null : isMs(v) ? v : undefined);
const strOrNull = (v) => (v === null || v === undefined ? null : typeof v === 'string' ? v : undefined);
const ID = /^[0-9a-f]{64}$/;
const STATES = ['pending', 'won', 'lost'];

function row(r) {
  if (!isObj(r) || typeof r.dispute_id !== 'string' || !ID.test(r.dispute_id)) return null;
  if (!Number.isSafeInteger(r.amount_cents) || r.amount_cents < 0 || !STATES.includes(r.state) || !['ok', 'review'].includes(r.eligibility)) return null;
  const decideBy = msOrNull(r.decide_by), reviewSince = msOrNull(r.review_since), decidedAt = msOrNull(r.decided_at);
  const brand = strOrNull(r.brand_name), branch = strOrNull(r.branch_name), code = strOrNull(r.code);
  if ([decideBy, reviewSince, decidedAt, brand, branch, code].includes(undefined) || !isMs(r.opened_at)) return null;
  return { id: r.dispute_id, orderNo: orderNo(r.order_no), brand, branch, amount: r.amount_cents, state: r.state,
    review: r.eligibility === 'review', expired: r.state === 'won' && code === 'sla_expired', code,
    openedAt: r.opened_at, decideBy, reviewSince, decidedAt };
}
export function parseRows(body) {
  if (!isObj(body) || !Array.isArray(body.rows)) return null;
  const rows = body.rows.map(row);
  if (rows.some((r) => r === null)) return null;
  const next = body.next_cursor === null || body.next_cursor === undefined ? null : typeof body.next_cursor === 'string' && body.next_cursor ? body.next_cursor : undefined;
  return next === undefined ? null : { rows, next };
}

export function navDot(body) {
  if (!isObj(body) || typeof body.has_pending !== 'boolean' || typeof body.urgent !== 'boolean') return null;
  return body.urgent ? 'urgent' : body.has_pending ? 'on' : null;
}

const names = (a) => (Array.isArray(a) && a.every((x) => typeof x === 'string') ? a.slice() : null);
export function parseEvidence(body) {
  if (!isObj(body) || !isObj(body.dispute) || !isObj(body.charge) || typeof body.can_decide !== 'boolean') return null;
  const d = body.dispute;
  const base = row({ ...d, decided_at: isObj(d.decision) ? d.decision.at : null, code: isObj(d.decision) ? d.decision.code : null, review_since: null });
  if (!base || typeof d.init_done !== 'boolean') return null;
  const c = body.charge;
  if (typeof c.verified !== 'boolean' || !Number.isSafeInteger(c.amount_cents) || !isMs(c.week_from) || !isMs(c.week_to)) return null;
  const tickets = Array.isArray(body.tickets) ? body.tickets.filter(isObj).map((t) => ({ reason: strOrNull(t.reason) ?? null, text: strOrNull(t.text) ?? null, at: msOrNull(t.created_at) ?? null })) : null;
  const before = names(body.previous_first_names);
  const by = strOrNull(body.driver_first_name);
  if (!tickets || !before || by === undefined) return null;
  const tl = isObj(body.timeline) ? body.timeline : {};
  const dec = isObj(d.decision) ? { bySla: d.decision.by_sla === true, byName: strOrNull(d.decision.by_name) ?? null, at: d.decision.at, code: d.decision.code, note: strOrNull(d.decision.note) ?? null } : null;
  return {
    ...base, orderAt: msOrNull(d.order_at) ?? null, reason: strOrNull(d.reason_code) ?? null, merchantNote: strOrNull(d.note) ?? null,
    initDone: d.init_done, decision: dec,
    charge: { verified: c.verified, amount: c.amount_cents, weekFrom: c.week_from, weekTo: c.week_to, chargedAt: c.verified ? (msOrNull(c.committed_at) ?? null) : null },
    timeline: tl, tickets, truncated: body.truncated === true,
    delivery: { by, before, moreBefore: body.previous_truncated === true },
    photo: isObj(body.photo) && typeof body.photo.url === 'string' && /^https:\/\//.test(body.photo.url) ? { url: body.photo.url, uploadedAt: msOrNull(body.photo.uploaded_at) ?? null } : null,
    photoMissing: body.photo_missing === true, canDecide: body.can_decide,
  };
}

// what the decision card shows: 'decide' (frame 4) · 'driver' (frame 8) · 'preparing' (G9/G10 notice) · 'none' (decided / past the deadline)
export function decideMode(ev, now) {
  if (!ev || ev.state !== 'pending') return 'none';
  if (!ev.review && isMs(ev.decideBy) && now > ev.decideBy) return 'none';
  if (!ev.initDone || !ev.charge.verified) return 'preparing';   // S10 FINAL: held_conflict exists only on a DECIDED win (a credit post conflict)
  return ev.canDecide ? 'decide' : 'driver';
}

// the resolved banner + «Motivo de la decisión» (frames 11–13)
export function outcomeOf(ev) {
  if (!ev || !ev.decision || ev.state === 'pending') return null;
  if (ev.decision.bySla || ev.expired) return { kind: 'expired', by: null, at: ev.decision.at, sentence: null, note: null };
  return { kind: ev.state, by: ev.decision.byName || 'Sherpa', at: ev.decision.at, sentence: sentence(ev.decision.code), note: ev.decision.note };
}

// a decide answer → what the page does next (r3 §7)
export function classifyDecide(raw) {
  if (!raw || raw.transport || raw.malformed) return { kind: 'unknown' };
  const e = isObj(raw.body) ? raw.body.error : null;
  if (raw.status === 200 && isObj(raw.body) && STATES.includes(raw.body.state)) return { kind: 'committed', state: raw.body.state, at: raw.body.decided_at };
  if (raw.status === 403) return { kind: e === 'not_independent' ? 'not_independent' : 'forbidden' };
  if (raw.status === 409) return { kind: e === 'expired' ? 'expired' : e === 'already_decided' ? 'already_decided' : e === 'money_unverified' || e === 'not_initialized' ? 'preparing' : 'unknown' };
  if (raw.status === 404) return { kind: 'not_found' };
  if (raw.status === 400) return { kind: 'refused' };
  return { kind: 'unknown' };
}

export { CODES };
