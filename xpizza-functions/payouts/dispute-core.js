'use strict';
// PAYOUTS S10 (PLAN-payouts-s10-FINAL + Appendix B) — the disputes SERVER («Disputar cargo»): each endpoint `(deps, req) ⇒ { status, body }`
// in the portal core pattern; thin HTTPS wrappers + the scheduled worker in payouts/dispute-functions.js.
//   MERCHANT  openDispute (POST), disputePhotoStart (POST), getDisputeMine (GET) — S11's COMPLETE verified-week path FIRST (pagos-core
//             weekBundle: admission, the verified bundle, the attributed rids); no dispute or order read happens before it passes.
//   ADMIN     decideDispute (POST), getDisputes (GET), getDisputeEvidence (GET) — the ONE Sherpa-admin gate (access/platform-admin.js) +
//             the ONE independence predicate (independentOf: NO driver_accounts/{uid} and NO drivers/{uid}; a failed read is never a pass),
//             shared by decideDispute and getDisputeEvidence's can_decide (Appendix B 1).
//   WORKER    runDisputeWorker: repair → SLA → poster → photo sweep, each phase ONE bounded indexed query (startAt(1): an absent index field
//             sorts first and never fills a page; finished rows LEAVE their index, so every phase progresses without a cursor).
// Storage: disputes/{dispute_id} (server-only, §2.2). Every transition sets or REMOVES the indexed fields in the SAME transaction as the
// state change. The acceptance instant is the RTDB server clock (payout-payee-core serverClock: the measured offset once per run + monotonic
// elapsed time), evaluated INSIDE every transaction attempt — never a value captured before it.
// PRIVACY: logs are codes only (never driver_uid, a uid, a signed URL or a note); merchant answers never carry the admin note, the ticket
// text, the evidence or driver_uid; the admin evidence is a WHITELIST.
const PG = require('./pagos-core');
const DM = require('./dispute-model');
const PH = require('./dispute-photo');
const GATE = require('../access/platform-admin');   // asm18 (PLAN-asm18 §2a): the ONE Sherpa-admin gate (G6 S1); S10's lib/platform-admin-gate.js copy is retired
const { displayName } = require('../admin/endpoint');   // G3: the ONE admin display-name rule («guardada por …»), never a copy (rule 4)
const OPS = require('../ledger/ops');
const BV = require('../ledger/bundle-verify');
const SC = require('../ledger/seal-core');
const { idOf } = require('../ledger/projector');
const { readFirstName } = require('../driver-first-name');
const DL = require('../driver-ledger/ledger-core');
const BO = require('../marketing/brand-of');

const H = 3600 * 1000; const MIN = 60 * 1000; const DAY = DM.DAY;
const SLA_MS = 48 * H;                   // §2.4: decide_by = opened_at + 48 h (eligibility ok); a REPAIRED open restarts it: repaired_at + 48 h (advisor 12-07)
const MARGIN_MS = 5 * MIN;               // §2.4: the SLA acts at decide_by + 5 min (mutually exclusive with the admin by the pending check)
const URGENT_MS = 6 * H;                 // §2.7: the nav's urgent flag
const RESOLVED_MS = 30 * DAY;            // §2.7: the resolved view
const UNPOSTED_ALERT_MS = H;             // §2.6: unposted > 1 h ⇒ one alert
const CAP = Object.freeze({ repair: 25, sla: 50, post: 50, sweep: 25, page: 50, tickets: 5, previous: 20 });
const NOTE_MAX = 500;
const RESUME_CLI = 'node tools/dispute-resume-held --project <project> [--apply]';   // advisor ruling 12-05 (Q3): the held alert NAMES the owner CLI
const REASONS = new Set(['delivered_complete', 'received_as_ordered', 'other']);
const CODES = Object.freeze({ won: ['evidence_supports_restaurant', 'customer_unresponsive', 'other_won'], lost: ['missing_item_confirmed', 'quality_issue_confirmed', 'other_lost'] });
const TIMELINE = ['new', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'completed', 'cancelled'];
const RATE = Object.freeze({ windowMs: H, max: 30 });   // §2.3 step 8: per payee (index.js checkRateLimit; an EXPLICIT policy)
const NO_DELIVERY_PHOTO = 'Sin foto de entrega (aún no disponible)';
const DRIVER_FALLBACK = 'Repartidor';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const reply = (status, body) => ({ status, body });
const val = async (db, p) => (await db.ref(p).once('value')).val();
const pathOf = (id) => `${DM.ROOT}/${id}`;
const CTRL = /[\u0000-\u001f\u007f]/;
const noteOf = (x, required) => {
  if (x === undefined || x === null) return required ? undefined : null;
  if (typeof x !== 'string') return undefined;
  const s = x.trim();
  if (CTRL.test(s) || s.length > NOTE_MAX) return undefined;
  if (!s) return required ? undefined : null;
  return s;
};
// G5 (5f parity): a POST body is a JSON OBJECT carrying only its endpoint's keys — a non-object or ANY unknown key ⇒ 400 bad_request
const bodyOf = (req, keys) => {
  const b = req ? req.body : undefined;
  if (!isObj(b) || Object.keys(b).some((k) => !keys.has(k))) throw PG.err(400, 'bad_request');
  return b;
};
const KEYS = Object.freeze({
  open: new Set(['payee_id', 'week_id', 'charge_id', 'reason_code', 'note', 'photo_upload_id']),
  photo: new Set(['payee_id', 'week_id', 'charge_id', 'op_id', 'contentType', 'bytes']),
  decide: new Set(['dispute_id', 'outcome', 'code', 'note']),
});
const queryOf = (req) => (req && isObj(req.query) ? req.query : {});
const idParam = (x) => { if (typeof x !== 'string' || !DM.DISPUTE_RE.test(x)) throw PG.err(400, 'bad_request'); return x; };

async function alertOnce(db, id, body, now) {
  await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? { type: 'payout_dispute', ...body, created_at: now } : undefined));
}

// ── the guarded entry points ──────────────────────────────────────────────────────────────────────────────────────────────────────
const logCode = (deps, name, e) => { if (deps.log && deps.log.error) deps.log.error(name, (e && e.code) || 'error'); };
const merchant = (name, method, fn, keys) => async (deps, req) => {
  try {
    if (!req || req.method !== method) return reply(405, { error: 'method_not_allowed' });
    const ctx = await PG.verifiedContext(deps, req);
    const input = method === 'GET' ? queryOf(req) : bodyOf(req, keys);   // G5: checked after the token (the gate first)
    return await fn(deps, ctx, input, deps.now());
  } catch (e) {
    if (e && e.reply) return e.reply;
    logCode(deps, name, e);
    return reply(503, { error: 'unavailable' });
  }
};
const admin = (name, method, fn, keys) => async (deps, req) => {
  try {
    if (!req || req.method !== method) return reply(405, { error: 'method_not_allowed' });
    let claims = null;   // the verified token, kept only for the admin's display name (G3, as admin/endpoint.js)
    const a = await GATE.admit({ verifyIdToken: async (t) => { claims = await deps.verifyIdToken(t); return claims; }, db: deps.db }, req);
    if (a.fail) return a.fail;
    return await fn(deps, a.uid, method === 'GET' ? queryOf(req) : bodyOf(req, keys), deps.now(), displayName(claims));
  } catch (e) {
    if (e && e.reply) return e.reply;
    logCode(deps, name, e);
    return reply(503, { error: 'unavailable' });
  }
};

// ── THE independence predicate (§2.5; Appendix B 1): an admin with NO driver record. Either record present, or either read failing ⇒ false
async function independentOf(db, uid) {
  try {
    const [acc, drv] = await Promise.all([db.ref(`driver_accounts/${uid}`).once('value'), db.ref(`drivers/${uid}`).once('value')]);
    return acc.val() === null && drv.val() === null;
  } catch (_) { return false; }
}

// ── open (§2.3) ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function inputsOf(b) {
  if (!REASONS.has(b.reason_code)) return null;
  const note = noteOf(b.note, b.reason_code === 'other');
  if (note === undefined) return null;
  const up = b.photo_upload_id;
  if (up !== undefined && up !== null && (typeof up !== 'string' || !PH.UPLOAD_RE.test(up))) return null;
  return { reason_code: b.reason_code, note, photo_upload_id: typeof up === 'string' ? up : null };
}
// the ONE per-payee bucket shared by openDispute and disputePhotoStart (index.js checkRateLimit: it fails OPEN on its own errors)
const limited = async (deps, payee) => { const rl = await deps.checkRateLimit(deps.db, 'dispute_open', payee, RATE); return !rl || rl.allowed !== true; };
// the merchant's S11 path + the money conditions ⇒ { payee, week, bundle, entry, rids, role, ch, until }
async function admittedCharge(deps, ctx, b, now) {
  const payee = PG.payeeOf(b.payee_id); const week = PG.weekOf(b.week_id);
  if (typeof b.charge_id !== 'string' || !DM.CHARGE_RE.test(b.charge_id)) throw PG.err(400, 'bad_request');
  const { b: bundle, entry, rids, role } = await PG.weekBundle(deps.db, ctx, payee, week, now);   // 1. admission + the verified bundle FIRST
  return { payee, week, bundle, entry, rids, role };
}

const openDisputeCore = merchant('openDispute', 'POST', async (deps, ctx, b, now) => {
  const { db } = deps;
  const inp = inputsOf(b);
  if (!inp) throw PG.err(400, 'bad_request');
  const A = await admittedCharge(deps, ctx, b, now);
  if (await limited(deps, A.payee)) return reply(429, { error: 'rate_limited' });
  const ch = DM.chargeOf(A.bundle, b.charge_id, A.rids);   // 2. the money conditions
  if (!ch) throw PG.err(404, 'not_disputable');
  const until = DM.disputableUntil(A.entry);
  if (until === null) throw PG.err(503, 'unavailable');
  const ev = await DM.readDeliveryEvidence(db, ch.order_id);   // 3. the ONE evidence source (two leaves)
  const eligibility = DM.eligibilityOf(ev);
  const id = DM.disputeIdOf(A.payee, ch.charge_id);
  const clock = await deps.serverClock(db);
  let out = { code: 'unavailable' };
  await db.ref(pathOf(id)).transaction((cur) => {
    const t = clock();   // the acceptance instant, INSIDE the attempt (re-evaluated on every retry)
    if (t > until) { out = { code: 'window_closed' }; return undefined; }
    if (cur !== null) { out = { code: 'already_disputed', state: isObj(cur) ? cur.state : null }; return undefined; }
    out = { created: true };
    return { payee: A.payee, charge_id: ch.charge_id, charge_week: A.week, order_id: ch.order_id, rid: ch.rid, amount_cents: ch.amount_cents,
      state: 'pending', eligibility, ...(typeof ev.stamp === 'string' && ev.stamp ? { driver_uid: ev.stamp } : {}),
      opened_at: t, opened_by: ctx.uid, opened_role: A.role, reason_code: inp.reason_code, ...(inp.note ? { note: inp.note } : {}),
      ...(inp.photo_upload_id ? { photo_upload_id: inp.photo_upload_id } : {}), init_pending_since: t,
      review_since: t };   // Codex #710 P2: an INCOMPLETE dispute is in the admin review queue (init_done false) until completed
  });
  if (!out.created) return reply(409, { error: out.code === 'window_closed' ? 'window_closed' : 'already_disputed', ...(out.code === 'already_disputed' ? { state: out.state } : {}) });
  try { await finishOpen({ ...deps, clock }, id, false); } catch (e) { logCode(deps, 'dispute_complete_failed', e); try { await noteInitFailure(db, id, clock); } catch (e2) { logCode(deps, 'dispute_note_failed', e2); } }   // the worker repairs it; the dispute EXISTS, so the open still answers 200
  return reply(200, { dispute_id: id, state: 'pending', eligibility_review: eligibility === 'review' });
}, KEYS.open);

// steps 6–7: BIND the reserved photo (the upload node only), then the guarded COMPLETION. Accepts init_pending_since OR init_held_since while
// pending. A definite photo failure never blocks; a thrown storage / db error throws (the open or the repair counts it).
// repair: true for every completion OUTSIDE the open itself (the worker, the owner resume CLI) ⇒ decide_by restarts at the repair instant
async function finishOpen(deps, id, repair = true) {
  const { db, clock } = deps;
  const rec = await val(db, pathOf(id));
  if (!isObj(rec) || rec.state !== 'pending' || !(Number.isSafeInteger(rec.init_pending_since) || Number.isSafeInteger(rec.init_held_since))) return 'not_needed';
  let photo = null;
  if (rec.photo_upload_id && !isObj(rec.photo) && rec.photo_missing !== true) {
    const want = { uploadId: rec.photo_upload_id, disputeId: id, payee: rec.payee, chargeId: rec.charge_id, uid: rec.opened_by };
    const bnd = await PH.bindUpload(deps, want);
    photo = bnd.ok ? bnd.meta : await PH.boundFor(db, rec.photo_upload_id, want);   // the reconcile: never photo_missing over a committed bind
  }
  return completeTx(db, id, photo, deps.resumedBy ? { by: deps.resumedBy, at: clock() } : null, repair ? clock : null);
}
// resumed: { by, at } only from the owner CLI (tools/dispute-resume-held.js) — recorded ONLY when a HELD init is completed
// repairClock: set for a REPAIR (advisor 12-07 OPEN-CRASH ruling): decide_by = the repair instant (read INSIDE the attempt) + 48 h, so the SLA
// never awards in the repair run, nor a row no admin could have seen complete for 48 h. null only for the completion inside the open.
async function completeTx(db, id, photo, resumed = null, repairClock = null) {
  let outcome = 'not_needed';
  await db.ref(pathOf(id)).transaction((cur) => {
    if (cur === null) { outcome = 'not_found'; return null; }
    if (cur.state !== 'pending' || !(Number.isSafeInteger(cur.init_pending_since) || Number.isSafeInteger(cur.init_held_since))) { outcome = 'not_needed'; return undefined; }
    const n = { ...cur };
    if (cur.eligibility === 'ok') { n.decide_by = (repairClock ? repairClock() : cur.opened_at) + SLA_MS; n.pending_by = n.decide_by; delete n.review_since; } else n.review_since = cur.opened_at;
    n.init_done = true;
    if (cur.photo_upload_id && !isObj(cur.photo) && cur.photo_missing !== true) { if (photo) n.photo = photo; else n.photo_missing = true; }   // create-once
    if (resumed && Number.isSafeInteger(cur.init_held_since)) n.init_resumed = resumed;   // the owner who resumed it (the gate's verified actor)
    delete n.init_pending_since; delete n.init_held_since; delete n.init_attempts;
    outcome = 'completed';
    return n;
  });
  return outcome;
}
// a failed completion: the second failure moves the row OUT of init_pending_since into init_held_since (+ one alert).
// rule 17 (Codex #710 P2): the create-once alert is written FIRST and only then does the row leave the retry index, so a crash or a failed
// alert write leaves it in init_pending_since: the next failure re-alerts (idempotent) before the move. Never held without its alert.
async function noteInitFailure(db, id, clock) {
  let due = false;
  await db.ref(pathOf(id)).transaction((cur) => {
    if (cur === null) return null;
    if (cur.state !== 'pending' || !Number.isSafeInteger(cur.init_pending_since)) { due = false; return undefined; }
    const n = { ...cur, init_attempts: (Number.isSafeInteger(cur.init_attempts) ? cur.init_attempts : 0) + 1 };
    due = n.init_attempts >= 2;
    return n;
  });
  if (!due) return;
  await alertOnce(db, `dispute_init_held_${id}`, { code: 'init_held', dispute_id: id, resume_with: RESUME_CLI }, clock());
  await db.ref(pathOf(id)).transaction((cur) => {
    if (cur === null) return null;
    if (cur.state !== 'pending' || !Number.isSafeInteger(cur.init_pending_since) || !(cur.init_attempts >= 2)) return undefined;
    const n = { ...cur, init_held_since: clock() }; delete n.init_pending_since;
    return n;
  });
}

// ── disputePhotoStart (§2.8) — the SAME admission as the open (step 1), then ONE single-use signed create-only PUT ──
const disputePhotoStartCore = merchant('disputePhotoStart', 'POST', async (deps, ctx, b, now) => {
  if (typeof b.op_id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(b.op_id)) throw PG.err(400, 'bad_request');
  const A = await admittedCharge(deps, ctx, b, now);
  if (await limited(deps, A.payee)) return reply(429, { error: 'rate_limited' });   // the SAME bucket as the open (advisor ruling 12-05, Q7)
  const clock = await deps.serverClock(deps.db);
  return PH.issueUpload({ ...deps, clock }, { disputeId: DM.disputeIdOf(A.payee, b.charge_id), payee: A.payee, chargeId: b.charge_id, uid: ctx.uid,
    opId: b.op_id, contentType: b.contentType, bytes: b.bytes });
}, KEYS.photo);

// ── getDisputeMine — the merchant's OWN dispute (MK-6 «Lo que enviaste»): its reason, its own note, its own photo thumb; never the admin note
const getDisputeMineCore = merchant('getDisputeMine', 'GET', async (deps, ctx, q, now) => {
  const A = await admittedCharge(deps, ctx, q, now);
  if (!DM.chargeOf(A.bundle, q.charge_id, A.rids)) throw PG.err(404, 'not_found');
  const d = await val(deps.db, pathOf(DM.disputeIdOf(A.payee, q.charge_id)));
  if (!isObj(d)) throw PG.err(404, 'not_found');
  const photo = isObj(d.photo) ? await PH.signedGet({ ...deps, clock: deps.now }, d.photo) : null;
  return reply(200, { state: d.state, eligibility_review: d.eligibility === 'review', reason_code: d.reason_code, note: typeof d.note === 'string' ? d.note : null,
    opened_at: d.opened_at, decide_by: Number.isSafeInteger(d.decide_by) ? d.decide_by : null, decided_at: Number.isSafeInteger(d.decided_at) ? d.decided_at : null,
    code: isObj(d.decision) && typeof d.decision.code === 'string' ? d.decision.code : null, photo,
    // U2 (MK-6): field 3 = who opened it (the record, no read); field 1 = the customer's reason (THE same first-ticket rule as getPagosOrder)
    opened_role: d.opened_role === 'owner' || d.opened_role === 'manager' ? d.opened_role : null,
    customer_reason: typeof d.order_id === 'string' && d.order_id ? await PG.customerReasonOf(PG.leafOf(deps.db), d.order_id) : null });
});

// ── G9 (rule 17): the charge RE-VERIFIED through the ONE verified-bundle read (ledger/bundle-verify readVerified — S11's and the evidence's)
// ⇒ { verified: true, entry, app } | { verified: false } — a VERIFICATION failure (no chain entry, the bundle does not verify, or its
// reversal is not this dispute's charge). A thrown READ is NOT a verification failure: it REJECTS, and every caller treats it as an
// outage (503 / the row left for the next run), never as «unverified».
async function moneyOf(db, d) {
  const entry = await PG.entryOf(db, d.payee, d.charge_week);
  if (!entry) return { verified: false };
  const v = await BV.readVerified(db, d.payee, d.charge_week, entry);
  const app = v.ok && isObj(v.bundle.applications) ? v.bundle.applications[d.charge_id] : null;
  const same = isObj(app) && app.family === 'reversal' && isObj(app.delta) && Number.isSafeInteger(app.delta.food)
    && -app.delta.food === d.amount_cents && app.order_id === d.order_id && app.rid === d.rid;
  return same ? { verified: true, entry, app } : { verified: false };
}

// ── decide (§2.4) — ONE transaction ───────────────────────────────────────────────────────────────────────────────────────────────
const instructionOf = (id, cur, recognizedAt) => ({ family: 'dispute_credit', payee_id: cur.payee, rid: cur.rid, order_id: cur.order_id, recognized_at: recognizedAt,
  lines: [{ account: 'dispute_expense_sherpa', dr: cur.amount_cents }, { account: 'restaurant_payable', cr: cur.amount_cents }],
  source_ref: id, links: { dispute_id: id, charge_id: cur.charge_id } });
// mode 'admin' (by = the admin uid; byName = its display name or null) | 'sla' (by = 'sla_expired', no name) ⇒ { status, error? , won? }
async function decideTx(db, id, { by, byName, outcome, code, note }, clock, mode) {
  let res = { status: 503, error: 'unavailable' };
  await db.ref(pathOf(id)).transaction((cur) => {
    if (cur === null) { res = { status: 404, error: 'not_found' }; return null; }
    const t = clock();   // the decision instant, INSIDE the attempt
    if (cur.state !== 'pending') { res = { status: 409, error: 'already_decided' }; return undefined; }
    if (cur.init_done !== true) { res = { status: 409, error: 'not_initialized' }; return undefined; }
    if (mode === 'admin') {
      if (cur.eligibility === 'ok' && !(Number.isSafeInteger(cur.decide_by) && t <= cur.decide_by)) { res = { status: 409, error: 'expired' }; return undefined; }
    } else if (!(cur.eligibility === 'ok' && Number.isSafeInteger(cur.decide_by) && t >= cur.decide_by + MARGIN_MS)) { res = { status: 409, error: 'not_due' }; return undefined; }
    const n = { ...cur, state: outcome, decision: { by, ...(typeof byName === 'string' ? { by_name: byName } : {}), at: t, code, ...(note ? { note } : {}) }, decided_at: t };
    delete n.pending_by; delete n.review_since;
    if (outcome === 'won') {
      const recognizedAt = mode === 'sla' ? cur.decide_by : t;
      n.credit = { op_id: idOf('dispute_credit', id), instruction: instructionOf(id, cur, recognizedAt) };
      n.unposted_since = t;
    }
    res = { status: 200, won: outcome === 'won', at: t };
    return n;
  });
  return res;
}

const decideDisputeCore = admin('decideDispute', 'POST', async (deps, uid, b, _now, byName) => {
  const { db } = deps;
  const id = idParam(b.dispute_id);
  if (b.outcome !== 'won' && b.outcome !== 'lost') throw PG.err(400, 'bad_request');
  if (!CODES[b.outcome].includes(b.code)) throw PG.err(400, 'bad_request');
  const note = noteOf(b.note, false);
  if (note === undefined) throw PG.err(400, 'bad_request');
  if (!(await independentOf(db, uid))) return reply(403, { error: 'not_independent' });
  const d = await val(db, pathOf(id));   // G9: a PENDING dispute's money re-verified BEFORE the decide transaction (a thrown read ⇒ 503)
  if (isObj(d) && d.state === 'pending') {
    const money = await moneyOf(db, d);
    if (!money.verified) return reply(409, { error: 'money_unverified' });
  }
  const clock = await deps.serverClock(db);
  const r = await decideTx(db, id, { by: uid, byName, outcome: b.outcome, code: b.code, note }, clock, 'admin');
  if (r.status !== 200) return reply(r.status, { error: r.error });
  if (r.won) { try { await postOne({ db, clock }, id); } catch (e) { logCode(deps, 'dispute_post_deferred', e); } }   // best effort; the sweep is the guarantee
  return reply(200, { dispute_id: id, state: b.outcome, decided_at: r.at });
}, KEYS.decide);

// ── the poster (§2.6 phase 3) ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function markPosted(db, id, opOutcome, clock) {
  let conflict = false;
  await db.ref(pathOf(id)).transaction((cur) => {
    if (cur === null) return null;
    if (!Number.isSafeInteger(cur.unposted_since)) return undefined;   // already marked
    const n = { ...cur }; delete n.unposted_since;
    conflict = opOutcome === 'conflict';
    if (conflict) n.held_conflict_since = clock(); else n.posted_at = clock();
    return n;
  });
}
async function postOne({ db, clock }, id) {
  const rec = await val(db, pathOf(id));
  if (!isObj(rec) || rec.state !== 'won' || !isObj(rec.credit) || !isObj(rec.credit.instruction) || !Number.isSafeInteger(rec.unposted_since)) return 'skip';
  if (clock() - rec.unposted_since > UNPOSTED_ALERT_MS) await alertOnce(db, `dispute_credit_unposted_${id}`, { code: 'credit_unposted', dispute_id: id }, clock());
  const { family: _f, ...body } = rec.credit.instruction;   // replayed from the FROZEN instruction, never re-derived
  const r = await OPS.createOp(db, 'dispute_credit', id, body);
  // rule 17 (Codex #710 P2): a conflict's create-once alert FIRST; only then does markPosted clear unposted_since (a lost alert ⇒ retried next run)
  if (r.outcome === 'conflict') await alertOnce(db, `dispute_credit_conflict_${id}`, { code: 'credit_conflict', dispute_id: id }, clock());
  await markPosted(db, id, r.outcome, clock);
  return r.outcome;
}

// G9 SLA ruling (advisor 12-05): an SLA candidate whose money does not verify is MOVED to review in ONE transaction (pending + ok only):
// eligibility 'review', review_since = now, pending_by + decide_by REMOVED — it leaves the SLA index (the next page progresses) and an
// admin decides it once the bundle verifies again (can_decide + decideDispute re-verify; no other change). Never an award on uncertain money.
async function toReviewTx(db, id, clock) {
  let moved = false;
  await db.ref(pathOf(id)).transaction((cur) => {
    if (cur === null) { moved = false; return null; }
    if (cur.state !== 'pending' || cur.eligibility !== 'ok') { moved = false; return undefined; }
    const n = { ...cur, eligibility: 'review', review_since: clock() };
    delete n.pending_by; delete n.decide_by;
    moved = true;
    return n;
  });
  return moved;
}

// ── the worker (§2.6) ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const keysOf = (v, child) => Object.keys(isObj(v) ? v : {}).sort((a, b) => ((v[a][child] - v[b][child]) || (a < b ? -1 : a > b ? 1 : 0)));
async function runDisputeWorker(deps) {
  const { db, clock } = deps;
  const out = { repaired: 0, init_failed: 0, sla_won: 0, sla_unverified: 0, sla_deferred: 0, posted: 0, post_failed: 0, sweep: null };
  // 1. REPAIR
  const rep = (await db.ref(DM.ROOT).orderByChild('init_pending_since').startAt(1).limitToFirst(CAP.repair).once('value')).val();
  for (const id of keysOf(rep, 'init_pending_since')) {
    try { if ((await finishOpen(deps, id)) === 'completed') out.repaired += 1; } catch (_) { out.init_failed += 1; try { await noteInitFailure(db, id, clock); } catch (__) { /* counted next run */ } }
  }
  // 2. SLA (endBefore(x + 1) ≡ endAt(x) over integer ms)
  const sla = (await db.ref(DM.ROOT).orderByChild('pending_by').startAt(1).endBefore(clock() - MARGIN_MS + 1).limitToFirst(CAP.sla).once('value')).val();
  for (const id of keysOf(sla, 'pending_by')) {
    let money;
    try { money = await moneyOf(db, sla[id]); } catch (_) { out.sla_deferred += 1; continue; }   // an OUTAGE (a thrown read): left in place for the next run, NEVER moved
    if (!money.verified) {                                                                     // a VERIFICATION failure: moved to review, never awarded
      await alertOnce(db, `dispute_money_unverified_${id}`, { code: 'money_unverified', dispute_id: id }, clock());   // create-once, BEFORE the move (a lost alert cannot follow a moved row)
      if (await toReviewTx(db, id, clock)) out.sla_unverified += 1;
      continue;
    }
    const r = await decideTx(db, id, { by: 'sla_expired', outcome: 'won', code: 'sla_expired' }, clock, 'sla');
    if (r.status === 200) out.sla_won += 1;
  }
  // 3. POSTER
  const pst = (await db.ref(DM.ROOT).orderByChild('unposted_since').startAt(1).limitToFirst(CAP.post).once('value')).val();
  for (const id of keysOf(pst, 'unposted_since')) {
    try { const o = await postOne(deps, id); if (o === 'created' || o === 'exists') out.posted += 1; } catch (_) { out.post_failed += 1; }
  }
  // 4. PHOTO SWEEP
  out.sweep = await PH.sweepPhase(deps, CAP.sweep);
  return out;
}

// ── admin reads (§2.7) ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const VIEWS = { pending: 'pending_by', review: 'review_since', resolved: 'decided_at' };
const CURSOR_RE = /^(\d{1,16})_([0-9a-f]{64})$/;
// G1: the names through the EXISTING readers — orderNo + branchNameOf (2 leaf reads per row) and, Q15 RULED, the brand: marketing/brand-of
// brandOf (THE rid→brand resolution, rule 4) + pagos-core brandNameOf. The brand is resolved ONCE per rid per call (`brands`: a per-call
// memo), so a page reads each rid's brand once. A failure ⇒ brand_name null (a display field: fail-soft, never a refusal).
const brandMemo = (db, nowMs) => {
  const m = new Map();
  return (rid) => {
    if (!m.has(rid)) {
      m.set(rid, (async () => {
        try { const b = await BO.brandOf(db, rid, { nowMs }); return b ? await PG.brandNameOf(db, b) : null; } catch (_) { return null; }
      })());
    }
    return m.get(rid);
  };
};
const namesOf = async (db, d, brandName) => ({ order_ref: d.order_id, order_no: await PG.orderNo(db, d.order_id), brand_name: await brandName(d.rid),
  branch_name: await PG.branchNameOf(db, d.rid) });
const rowOf = async (db, id, d, brandName) => ({ dispute_id: id, payee: d.payee, order_id: d.order_id, ...(await namesOf(db, d, brandName)), rid: d.rid, amount_cents: d.amount_cents, state: d.state, eligibility: d.eligibility,
  review_since: Number.isSafeInteger(d.review_since) ? d.review_since : null,   // the review queue's own key (opened_at, or the SLA move time); decided ⇒ removed ⇒ null
  init_done: d.init_done === true,   // false ⇒ an incomplete / held open in the review queue: not decidable until completed (Codex #710 P2)
  opened_at: d.opened_at, decide_by: Number.isSafeInteger(d.decide_by) ? d.decide_by : null, decided_at: Number.isSafeInteger(d.decided_at) ? d.decided_at : null,
  code: isObj(d.decision) && typeof d.decision.code === 'string' ? d.decision.code : null });
const anyRow = async (q) => { const v = (await q.limitToFirst(1).once('value')).val(); return isObj(v) && Object.keys(v).length > 0; };
const getDisputesCore = admin('getDisputes', 'GET', async (deps, _uid, q) => {
  const { db } = deps;
  const t = deps.now();
  if (q.view === 'nav') {   // Appendix B 2: has_pending = any pending ok OR review; urgent = any pending ok due within 6 h. Booleans, never a count
    const ok = await anyRow(db.ref(DM.ROOT).orderByChild('pending_by').startAt(1));
    const review = await anyRow(db.ref(DM.ROOT).orderByChild('review_since').startAt(1));
    const urgent = await anyRow(db.ref(DM.ROOT).orderByChild('pending_by').startAt(1).endBefore(t + URGENT_MS));
    return reply(200, { has_pending: ok || review, urgent });
  }
  const child = VIEWS[q.view];
  if (!child) throw PG.err(400, 'bad_request');
  let cur = null;
  if (q.cursor !== undefined) { const m = typeof q.cursor === 'string' && CURSOR_RE.exec(q.cursor); if (!m) throw PG.err(400, 'bad_request'); cur = { v: Number(m[1]), k: m[2] }; }
  let rows;
  if (child === 'decided_at') {   // newest first within 30 days, cursor (decided_at, id) — strictly older than the cursor
    let qq = db.ref(DM.ROOT).orderByChild(child).startAt(t - RESOLVED_MS);
    if (cur) qq = qq.endBefore(cur.v, cur.k);
    const v = (await qq.limitToLast(CAP.page + 1).once('value')).val();
    rows = keysOf(v, child).reverse().map((k) => [k, v[k]]);
  } else {                         // oldest first, cursor (value, id) — strictly after the cursor
    const qq = cur ? db.ref(DM.ROOT).orderByChild(child).startAt(cur.v, cur.k) : db.ref(DM.ROOT).orderByChild(child).startAt(1);
    const v = (await qq.limitToFirst(CAP.page + 2).once('value')).val();
    rows = keysOf(v, child).filter((k) => !(cur && k === cur.k && v[k][child] === cur.v)).map((k) => [k, v[k]]);
  }
  const page = rows.slice(0, CAP.page);
  const last = page[page.length - 1];
  const bn = brandMemo(db, t);   // ONE memo per page
  return reply(200, { view: q.view, rows: await Promise.all(page.map(([k, d]) => rowOf(db, k, d, bn))), next_cursor: rows.length > CAP.page && last ? `${last[1][child]}_${last[0]}` : null });
});

// G6: the OTHER drivers' first names (Appendix B 3: names only; the uids never leave the server). Sources (§2.7): delivered_by_driver_uid,
// the task's assigned_driver_id while the task exists, the unassign_* from_driver values — every one except the stamp's own uid (that is
// driver_first_name). Plan correction: endAt('unassign_') matches only the bare key, so the range ends at 'unassign_\uf8ff'. Deduped,
// ≤ 20 names (CAP.previous), an unresolved name ⇒ «Repartidor», truncated when more uids (or more events) than the cap.
async function previousNamesOf(db, d) {
  const oid = d.order_id;
  const [dd, task, ev] = await Promise.all([val(db, `orders/${oid}/delivered_by_driver_uid`), val(db, `tasks/${oid}_delivery/assigned_driver_id`),
    db.ref(`order_events/${oid}`).orderByKey().startAt('unassign_').endAt('unassign_\uf8ff').limitToFirst(CAP.previous + 1).once('value').then((x) => x.val())]);
  const evKeys = Object.keys(isObj(ev) ? ev : {}).sort();
  const uids = [];
  for (const u of [dd, task, ...evKeys.slice(0, CAP.previous).map((k) => isObj(ev[k]) ? ev[k].from_driver : null)]) {
    if (typeof u === 'string' && u && u !== d.driver_uid && !uids.includes(u)) uids.push(u);
  }
  const names = await Promise.all(uids.slice(0, CAP.previous).map(async (u) => (await readFirstName(db, u)) || DRIVER_FALLBACK));
  return { names, truncated: uids.length > CAP.previous || evKeys.length > CAP.previous };
}

// the admin EVIDENCE (§2.7 + Appendix B 1, 3): fixed paths only, a whitelist answer
const getDisputeEvidenceCore = admin('getDisputeEvidence', 'GET', async (deps, uid, q) => {
  const { db } = deps;
  const id = idParam(q.dispute_id);
  const d = await val(db, pathOf(id));
  if (!isObj(d)) return reply(404, { error: 'not_found' });
  // the money evidence: the charge itself, from the VERIFIED bundle's reversal
  const money = await moneyOf(db, d);   // G9: the SAME re-verification decideDispute enforces
  const { start: week_from, end: week_to } = DL.weekBounds(d.charge_week);   // G8: getPagos's range_from / range_to for that week (the same helper)
  const charge = money.verified ? { verified: true, amount_cents: -money.app.delta.food, statement_cents: SC.rpOf(money.app.delta), week_id: d.charge_week, week_from, week_to,
    committed_at: Number.isSafeInteger(money.entry.committed_at) ? money.entry.committed_at : null } : { verified: false, amount_cents: d.amount_cents, week_id: d.charge_week, week_from, week_to };
  // 7 fixed timeline leaves, never the whole node
  const tl = await Promise.all(TIMELINE.map((s) => val(db, `order_timelines/${d.order_id}/${s}_at`)));
  const timeline = {}; TIMELINE.forEach((s, i) => { if (Number.isSafeInteger(tl[i])) timeline[`${s}_at`] = tl[i]; });
  // the customer's tickets: the per-order committed list (capped by its updater), ≤ 5 ticket reads
  const committed = await val(db, `support_ticket_counts/${d.order_id}/committed`);
  const ids = Object.keys(isObj(committed) ? committed : {}).sort();
  const tickets = (await Promise.all(ids.slice(0, CAP.tickets).map(async (tid) => {
    const tk = await val(db, `support_tickets/${tid}`);
    return isObj(tk) ? { ticket_id: tid, reason: typeof tk.reason === 'string' ? tk.reason : null, text: typeof tk.text === 'string' ? tk.text : null,
      created_at: Number.isSafeInteger(tk.created_at) ? tk.created_at : null } : null;
  }))).filter(Boolean);
  // the driver's FIRST NAME only (Appendix B 3): resolved for the frozen stamp by the ONE rule; the uid never leaves the server
  // G7: null ⇒ NO delivery stamp (the review case); with a stamp, the name or «Repartidor» — «no stamp» is never folded into «Repartidor»
  const stamped = typeof d.driver_uid === 'string' && !!d.driver_uid;
  const driver_first_name = stamped ? ((await readFirstName(db, d.driver_uid)) || DRIVER_FALLBACK) : null;
  const prev = await previousNamesOf(db, d);
  const signed = isObj(d.photo) ? await PH.signedGet({ ...deps, clock: deps.now }, d.photo) : null;
  const photo = signed ? { ...signed, uploaded_at: Number.isSafeInteger(d.photo.bound_at) ? d.photo.bound_at : null } : null;   // G4: the UPLOAD time («Subida el …»), never a capture time
  const can_decide = money.verified && await independentOf(db, uid);   // the SAME predicates decideDispute enforces (G9: money first)
  return reply(200, {
    dispute: { dispute_id: id, payee: d.payee, order_id: d.order_id, ...(await namesOf(db, d, brandMemo(db, deps.now()))), order_at: Number.isSafeInteger(timeline.new_at) ? timeline.new_at : null,   // G1 + G2 (no new read)
      rid: d.rid, amount_cents: d.amount_cents, state: d.state, eligibility: d.eligibility,
      reason_code: d.reason_code, note: typeof d.note === 'string' ? d.note : null, opened_at: d.opened_at, opened_role: d.opened_role,
      decide_by: Number.isSafeInteger(d.decide_by) ? d.decide_by : null, init_done: d.init_done === true,
      // G3: by_name = the name STORED with an admin decision (decideTx, from the token by admin/endpoint displayName); an SLA award, a
      // legacy decision or an admin token with no usable name ⇒ null ⇒ the client draws «Sherpa» («Vencida» for the SLA). Never the uid.
      decision: isObj(d.decision) ? { by_sla: d.decision.by === 'sla_expired', by_name: typeof d.decision.by_name === 'string' ? d.decision.by_name : null, at: d.decision.at, code: d.decision.code, note: typeof d.decision.note === 'string' ? d.decision.note : null } : null,
      posted_at: Number.isSafeInteger(d.posted_at) ? d.posted_at : null, held_conflict: Number.isSafeInteger(d.held_conflict_since) },
    charge, timeline, tickets, driver_first_name, previous_first_names: prev.names, previous_truncated: prev.truncated, photo, photo_missing: d.photo_missing === true,
    delivery_photo: null, delivery_photo_note: NO_DELIVERY_PHOTO, can_decide, truncated: ids.length > CAP.tickets,
  });
});

module.exports = { openDisputeCore, disputePhotoStartCore, getDisputeMineCore, decideDisputeCore, getDisputesCore, getDisputeEvidenceCore,
  runDisputeWorker, finishOpen, completeTx, noteInitFailure, decideTx, postOne, independentOf, instructionOf, inputsOf, moneyOf, toReviewTx, previousNamesOf, KEYS,
  RESUME_CLI, SLA_MS, MARGIN_MS, URGENT_MS, RESOLVED_MS, CAP, CODES, REASONS, RATE, TIMELINE };
