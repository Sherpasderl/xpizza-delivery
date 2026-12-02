'use strict';
// PLAN-5f-bulk-descartar r0 (owner-approved backlog; advisor APPROVED 11-19): a reviewed BULK «Descartar» for abandoned checkouts — D2 parks
// (an issued checkout that expired with no callback, #10's sweep_park { reason: 'stale_no_callback' }) older than N days, discarded by a person
// in one confirmed action. A LOOP over the UNCHANGED single-Descartar core — resolveManualReconciliationCore(action 'abandon'), which claims
// from manual_reconciliation only, refuses any payment trace, CAS-writes cancelled/abandoned, releases the reward hold and audits — never a
// query-and-close. Each id the person listed is re-checked on a FRESH read first; an id that is no longer a D2 park older than N is skipped
// with nothing written. One failure never stops the batch. A late paid callback is still caught by the webhook's cancel branch.
const { resolveManualReconciliationCore } = require('../resolve-manual');
const { isSdkOrder } = require('./sdk/flow');

const MAX_IDS = 50;
const MIN_AGE_DAYS = 7;
const NOTE_MAX = 200;
const DAY_MS = 86400000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

// why an order is NOT an eligible D2 park right now (null = eligible) — the fresh-read premise, before the core runs
function ineligible(o, { minAgeDays, now }) {
  if (o.payment_status !== 'manual_reconciliation') return 'skipped:not_in_reconciliation';
  if (isSdkOrder(o)) return 'skipped:sdk_order';
  const p = o.sweep_park;
  if (!p || typeof p !== 'object' || p.reason !== 'stale_no_callback') return 'skipped:not_stale_checkout';
  if (!Number.isSafeInteger(p.at) || p.at > now - minAgeDays * DAY_MS) return 'skipped:too_recent';
  return null;
}

// the core's answer → a per-order outcome
function outcomeOf(r) {
  if (r && r.status === 200 && r.body && r.body.outcome === 'abandoned') return 'abandoned';
  if (r && r.status === 404) return 'not_found';
  if (r && r.status === 409 && r.body && r.body.payment_uuid_present) return 'payment_found';
  if (r && r.status === 409) return 'already_resolved';
  return 'failed';
}

async function bulkDiscard(deps, { orderIds, minAgeDays, note, actor, now, batchId, newClaimId }) {
  if (!Array.isArray(orderIds) || orderIds.length < 1 || orderIds.length > MAX_IDS || !orderIds.every((id) => typeof id === 'string' && ID_RE.test(id))) {
    return { status: 400, body: { ok: false, error: `order_ids: 1–${MAX_IDS} order ids` } };
  }
  if (!Number.isSafeInteger(minAgeDays) || minAgeDays < MIN_AGE_DAYS) return { status: 400, body: { ok: false, error: `min_age_days: a whole number ≥ ${MIN_AGE_DAYS}` } };
  if (note != null && (typeof note !== 'string' || note.length > NOTE_MAX)) return { status: 400, body: { ok: false, error: `note: at most ${NOTE_MAX} characters` } };
  const { db } = deps;
  const results = [];
  for (const orderId of [...new Set(orderIds)]) {
    let outcome;
    try {
      const o = (await db.ref(`orders/${orderId}`).once('value')).val();
      outcome = !o ? 'not_found' : ineligible(o, { minAgeDays, now });
      if (!outcome) {
        const r = await resolveManualReconciliationCore(deps, { orderId, action: 'abandon', actor, note: `bulk:${batchId} ${note || ''}`.trim(), now, claimId: newClaimId() });
        outcome = outcomeOf(r);
      }
    } catch (_) { outcome = 'failed'; }
    results.push({ order_id: orderId, outcome });
  }
  const counts = {};
  for (const { outcome } of results) counts[outcome] = (counts[outcome] || 0) + 1;
  // the batch summary (a deterministic key) is a convenience; the source of truth is the core's own per-order audit row (note bulk:<batchId>).
  // Codex #220: its failure must never hide the per-order outcomes that already happened — report it instead.
  let summaryWritten = true;
  try { await db.ref(`payment_audit/bulk_${batchId}`).set({ action: 'bulk_abandon', actor, min_age_days: minAgeDays, count_requested: results.length, counts, at: now }); }
  catch (_) { summaryWritten = false; }
  return { status: 200, body: { ok: true, batch_id: batchId, results, counts, summary_written: summaryWritten } };
}

// The HTTP endpoint, wired by index.js with onRequest + authorizeDispatcherActionWithUid + resolveDeps (the single «Descartar»'s own deps).
// Authorizes FIRST and requires a DISPATCHER identity (a human action, never the service secret); the actor is that verified identity.
function endpoint({ onRequest, authorize, getDatabase, resolveDeps, sanitizeText }) {
  return onRequest({ region: 'us-central1', cors: true, timeoutSeconds: 120, memory: '256MiB', maxInstances: 2 }, async (req, res) => {
    if (req.method !== 'POST') { res.set('Allow', 'POST'); return res.status(405).json({ error: 'Method Not Allowed' }); }
    const auth = await authorize(req);
    if (!auth.ok) return res.status(auth.code).json({ error: 'Unauthorized', detail: auth.msg });
    if (auth.byKind !== 'dispatcher') return res.status(403).json({ error: 'Forbidden', detail: 'a dispatcher identity is required' });
    const body = req.body || {};
    if (body.note != null && (typeof body.note !== 'string' || body.note.length > NOTE_MAX)) return res.status(400).json({ ok: false, error: `note: at most ${NOTE_MAX} characters` });
    const crypto = require('crypto');
    const r = await bulkDiscard(resolveDeps(getDatabase()), {
      orderIds: body.order_ids, minAgeDays: body.min_age_days, note: body.note == null ? '' : sanitizeText(body.note, NOTE_MAX),
      actor: auth.actor, now: Date.now(), batchId: crypto.randomUUID(), newClaimId: () => crypto.randomUUID(),
    });
    return res.status(r.status).json(r.body);
  });
}

module.exports = { bulkDiscard, endpoint, ineligible, outcomeOf, MAX_IDS, MIN_AGE_DAYS };
