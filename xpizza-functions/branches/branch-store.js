'use strict';
// ORCHESTRATION O1a (PLAN-multi-location-orchestration r3.1 §2.2, §2.3, §4, §5) — the branch-lifecycle WRITERS (RTDB, Admin SDK).
// ONE LIFECYCLE LOCK PER BRAND (Codex r2, advisor ruling): every lifecycle op — create_draft (createDraft / createBrandWithDraft),
// delete_draft, materialize, activate (setBranchActive → active), activate_brand, and resume — holds brand_ops/{brand} for its whole
// duration: a durable record {kind, op_id, inputs, step, plan, lease}. A second op on the same brand gets brand_busy; different
// brands run fully in parallel. Under the lock every step RE-READS and plans; nothing is decided from a pre-lock read (the only
// pre-lock read is the rid → brand routing, re-verified under the lock). The plan a resume needs is persisted on the record before
// the first write. FENCED (r1): renew / checkpoint, failure and cleanup act only while the record is THIS op and THIS caller holds
// the lease (fresh clock); a refusal RELEASES the lock (terminal), only a crash leaves it (→ brand_busy until `resume`).
// COMMIT-TIME CONDITIONS (r2/r3): records an op creates carry inc = the CALL holding the lease (draft, rid reservation,
// op-id mapping), re-stamped by a takeover as it re-enters — so an expired holder's rollback (inc === its own call) no-ops;
// every destructive write is a transaction that removes only the exact value observed under the lock, so an expired worker's
// late write lands only on the incarnation it saw. Materialize writes the identity and removes the draft in ONE transaction on
// restaurants/{rid}. Single-node writes (set-location, deactivate, enrich-legacy, version bump) stay a version CAS, unlocked.
// No Firestore write in any lifecycle op. A branch becomes `member` only at activation, after its identity exists and validates.
const crypto = require('crypto');
const { validateBrand, brandIdOf } = require('../brands/brand-model');
const { ridCandidates, nameKey, keyedMap } = require('./rid-alloc');
const CLAIMS = require('./id-claims');   // G7a A0: the ONE atomic exclusion shared by brand ids and location rids
const { boundDraft } = require('./drafts');   // O1b T1b
const P = require('./branch-ops');
const READY = require('./readiness');   // G6 S5a: the ONE readiness evaluator (pure; its reads are handed in — ioOf)
const PRICING_ADMIT = require('./pricing-admit');   // B5: the activation gate's one node (admit = flag check + floor stamp, one transaction)
const { HEAL_TERMINAL_STATUSES } = require('../sweep-pending');   // every terminal status incl. cancelled — anything else is live

const MARGIN_MS = 5 * 60 * 1000;   // the deadline check's margin (owner 2026-12-07) — see inTime
const LEASE_MS = 10 * 60 * 1000;   // generous (Codex r3 #1 ruling): a holder must stall > 10 min mid-op to lose the brand
const DRAFT_KEYS = ['brand_id', 'location_name', 'phone', 'hours', 'prep_default_min'];
const lockPath = (brandId) => `brand_ops/${brandId}`;


const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
  : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v));
const hashOf = (v) => crypto.createHash('sha256').update(stable(v)).digest('hex');
const val = async (db, path) => (await db.ref(path).once('value')).val();

// a transaction whose update fn may stop with a reason: returns {committed, value, stop}. NULL-FIRST SAFE: the Admin SDK first
// runs fn on the CACHED value (null for an uncached node), and an undefined there aborts without consulting the server — so a
// stop / no-change on null answers null instead (null over null writes nothing; a non-null server value re-runs fn on it).
async function txn(db, path, fn) {
  let stop = null;
  const r = await db.ref(path).transaction((cur) => {
    stop = null;
    const out = fn(cur, (why) => { stop = why; });
    if (stop || out === undefined) return cur === null ? null : undefined;
    return out;
  });
  return { committed: r.committed, value: r.snapshot.val(), stop };
}

async function liveOrders(db, rid) {
  const all = (await db.ref('orders').orderByChild('restaurant_id').equalTo(rid).once('value')).val() || {};
  return Object.values(all).filter((o) => isObj(o) && !HEAL_TERMINAL_STATUSES.has(o.status));
}
// ANY order of a rid, whatever its status (B13 S5b: a brand with an order is never deleted)
async function anyOrders(db, rid) {
  const all = (await db.ref('orders').orderByChild('restaurant_id').equalTo(rid).once('value')).val();
  return isObj(all) && Object.keys(all).length > 0;
}
const onlyStaged = (brand, rid) => isObj(brand) && isObj(brand.locations) && Object.keys(brand.locations).length === 1 && brand.locations[rid] === 'staged';
const same = (a, b) => stable(a === undefined ? null : a) === stable(b === undefined ? null : b);
const newCallId = (p) => `${p}_${crypto.randomUUID()}`;
// a writer's optional AUDIT participant (G6 S2): { state(node) → 'void' | 'proved' | 'none', stamp(next, node, { prior_rev, new_rev }) → next
// carrying the proof }, built by admin/audit.js for ONE attempt. This module only gives it a place in the writer's own transaction.
const proofOf = (ctx) => (isObj(ctx) && isObj(ctx.proof) && typeof ctx.proof.state === 'function' && typeof ctx.proof.stamp === 'function' ? ctx.proof : null);
// THE BINDING (Codex #636 P1): an op a Sherpa-admin attempt runs carries that attempt's audit key in its durable record
// (brand_ops/{brand}/audit_key — beside the inputs, never in them: a joining attempt replaces it with its own). Whoever finishes
// the op later WITHOUT a participant of its own — the CLI's resume, a CLI retry — acts as that attempt: a void there refuses
// `audit_voided` with nothing written, otherwise the attempt's proof is written with the change. A record with no binding (an op
// the CLI started, or one from before S2) runs unaudited, as before.
// THE DURABLE SETTLEMENT (Codex #643 P1): a void is pruned a day after its record, the record never. So a caller with no
// participant of its own first reads the bound attempt's RECORD (boundOf, in the step): `refused` ⇒ that attempt may never produce
// the op's first write, however old it is (the writer refuses audit_voided exactly as on a void); `committed` ⇒ its proof was
// written and recorded — the op is finished with no further stamp; not settled yet ⇒ the proof / void in the target decides.
const AUDIT_KEY_RE = /^[a-z0-9]{20}$/;
const AUDIT_MONTH_RE = /^\d{6}$/;
const auditOf = (ctx) => { const p = proofOf(ctx); return p && typeof p.key === 'string' && AUDIT_KEY_RE.test(p.key) && typeof p.month === 'string' && AUDIT_MONTH_RE.test(p.month) ? { key: p.key, month: p.month } : null; };
const AUDIT_PROOF = require('../admin/audit-proof');   // a leaf
const boundOf = async (db, ctx, op) => (!proofOf(ctx) && typeof op.audit_key === 'string' ? AUDIT_PROOF.settlementOf(db, op.audit_key, op.audit_month) : null);
const boundProof = (ctx, op, bound) => proofOf(ctx) || (typeof op.audit_key === 'string' && bound == null ? AUDIT_PROOF.proofFor(op.audit_key, op.audit_month) : null);

// ── the brand lock (durable op record) ──────────────────────────────────────────────────────────────────────────────────────────

// a fresh clock (Codex r1 P2-1): an injected `clock`, else the call's `now` advanced by the real time elapsed since the call began
const clockOf = (now, clock) => { if (typeof clock === 'function') return clock; const t0 = Date.now(); return () => now + (Date.now() - t0); };

// take brand_ops/{brand}: create it (a new op, with inputs), take over THIS op after its holder's lease expired (same kind + inputs,
// or a resume), else brand_busy (another op — live, or interrupted and waiting for `resume`)
async function acquire(db, brandId, { kind, inputs, at }, callId, clk, audit = null) {
  const binding = audit ? { audit_key: audit.key, audit_month: audit.month } : {};
  const hash = hashOf(inputs);
  const now = clk();
  const lease = { call_id: callId, until: now + LEASE_MS };
  let holder = null; let takeover = false;
  const r = await txn(db, lockPath(brandId), (cur, stop) => {
    holder = null; takeover = false;
    if (cur == null) return inputs ? { kind, op_id: callId, brand_id: brandId, inputs, payload_hash: hash, at, lease, step: 'start', started_at: now, updated_at: now, ...binding } : stop('no_op');
    // a record no op wrote (e.g. a manual console edit) fails CLOSED: never run, never overwritten — the brand stays busy for a human
    if (!validRecord(cur, brandId)) {
      if (!inputs) return stop('bad_op_record');
      holder = { kind: null, interrupted: true }; return stop('brand_busy');
    }
    const live = isObj(cur.lease) && cur.lease.call_id !== callId && Number.isFinite(cur.lease.until) && cur.lease.until > now;
    if (live || (inputs && (cur.kind !== kind || cur.payload_hash !== hash))) { holder = { kind: cur.kind, interrupted: !live }; return stop('brand_busy'); }
    takeover = true;   // re-entering an interrupted op: an earlier holder of it may still be alive
    return { ...cur, lease, updated_at: now, ...binding };   // a joining admin attempt binds the op to ITS key
  });
  if (r.stop === 'brand_busy') return { error: { ok: false, error: 'brand_busy', brand: brandId, holder: holder ? holder.kind : null, interrupted: !!(holder && holder.interrupted) } };
  if (r.stop === 'bad_op_record') return { error: { ok: false, error: 'bad_op_record', brand: brandId } };
  return r.stop ? { error: { ok: false, error: r.stop } } : { op: r.value, takeover };
}
// a COMPLETE durable record (Codex r3 #4), validated before any takeover: never run, never re-leased otherwise. RTDB prunes an
// empty list / map, so activate_brand / deactivate_brand legitimately have no inputs.
const isStr = (v) => typeof v === 'string' && v.length > 0;
// the SAME rules the public writers apply to a fresh call (Codex r4 #1): a record whose payload a fresh call would refuse never resumes
const OP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const validBrandName = (n) => typeof n === 'string' && n.length >= 1 && n.length <= 80 && n.trim() === n;
const INPUTS_OK = {
  create_draft: (i) => isObj(i) && isObj(i.draft) && P.draftErrors(i.draft).length === 0 && typeof i.op_id === 'string' && OP_ID_RE.test(i.op_id)
    && (i.brand_name == null || validBrandName(i.brand_name)),
  delete_draft: (i) => isObj(i) && isStr(i.rid),
  edit_draft: (i) => isObj(i) && isStr(i.rid) && isObj(i.patch) && isStr(i.token),   // O1b T3c
  // token: every call since G6 S2 carries one (materializeBranch refuses a call with none). A stored record WITHOUT one is an op the
  // pre-S2 writer left interrupted: it stays resumable exactly as before (rule 27) — it is never a fresh call's shape.
  materialize: (i) => isObj(i) && isStr(i.rid) && isObj(i.location) && (i.token == null || isStr(i.token)),
  activate: (i) => isObj(i) && isStr(i.rid) && Number.isFinite(i.expected_version),
  activate_brand: (i) => i == null || (isObj(i) && (i.open == null || (Array.isArray(i.open) && i.open.every(isStr))) && (i.expected_gen == null || (Number.isSafeInteger(i.expected_gen) && i.expected_gen >= 0))),
  deactivate_brand: (i) => i == null || (isObj(i) && (i.expected_gen == null || (Number.isSafeInteger(i.expected_gen) && i.expected_gen >= 0))),
  delete_brand: (i) => i == null || (isObj(i) && (i.expected_gen == null || (Number.isSafeInteger(i.expected_gen) && i.expected_gen >= 0)) && (i.op_id == null || (typeof i.op_id === 'string' && OP_ID_RE.test(i.op_id)))),   // B13 S5b
  rename_brand: (i) => isObj(i) && validBrandName(i.name) && Number.isSafeInteger(i.expected_gen) && i.expected_gen >= 0 && typeof i.op_id === 'string' && OP_ID_RE.test(i.op_id),
  enrich_legacy: (i) => isObj(i) && isObj(i.input) && Number.isSafeInteger(i.expected_version),
  rename_draft: (i) => isObj(i) && isStr(i.rid) && P.isBranchName(i.name) && isStr(i.token) && typeof i.op_id === 'string' && OP_ID_RE.test(i.op_id),   // G6-b
  rename_branch: (i) => isObj(i) && isStr(i.rid) && P.isBranchName(i.name) && Number.isSafeInteger(i.expected_version) && i.expected_version >= 1 && typeof i.op_id === 'string' && OP_ID_RE.test(i.op_id),
};
function validRecord(cur, brandId) {
  if (!isObj(cur) || !isStr(cur.op_id) || cur.brand_id !== brandId || !isStr(cur.payload_hash) || !isStr(cur.step)) return false;
  if (!Object.prototype.hasOwnProperty.call(STEPS, cur.kind) || !Object.prototype.hasOwnProperty.call(INPUTS_OK, cur.kind)) return false;
  if (cur.kind === 'create_draft' && cur.inputs && cur.inputs.draft && cur.inputs.draft.brand_id !== brandId) return false;
  if ((cur.audit_key !== undefined || cur.audit_month !== undefined) && !(typeof cur.audit_key === 'string' && AUDIT_KEY_RE.test(cur.audit_key) && typeof cur.audit_month === 'string' && AUDIT_MONTH_RE.test(cur.audit_month))) return false;   // a binding no writer wrote: fail closed
  return INPUTS_OK[cur.kind](cur.inputs);
}
// the fence: the record is still THIS op (op_id) and THIS caller still holds its lease
const owns = (cur, op, callId) => isObj(cur) && cur.op_id === op.op_id && isObj(cur.lease) && cur.lease.call_id === callId;
const LOST = Object.freeze({ ok: false, error: 'lease_lost' });
// renew on a fresh clock, optionally checkpointing `step` and persisting `plan` — false when the fence is lost (nothing written)
async function renew(db, op, callId, clk, step, plan) {
  const r = await txn(db, lockPath(op.brand_id), (cur, stop) => {
    if (!owns(cur, op, callId)) return stop('lease_lost');
    const t = clk();
    return { ...cur, ...(step ? { step } : {}), ...(plan ? { plan } : {}), updated_at: t, lease: { call_id: callId, until: t + LEASE_MS } };
  });
  if (!r.stop) { op.lease = r.value.lease; if (step) op.step = step; if (plan) op.plan = plan; }
  return !r.stop;
}
// THE DEADLINE CHECK (owner 2026-12-07; Codex #709 P1-2, #712) — ONE mechanism for every late write, whatever it compares: a
// holder writes only in the first half of its lease. `fresh` renews the lease (verifying this caller still holds the op) and
// then reads the holder's own clock: past `until − MARGIN_MS` it refuses (lease_lost, nothing written; the op stays for a
// resume). EVERY write of EVERY op step is made on the line right after `fresh` (branch-store-fresh.guard.test.js pins that —
// no step can write around it). A takeover needs the lease expired, so a write can land after its op ended only if the holder
// freezes for more than MARGIN_MS between this check and the commit — accepted by the owner; branch-check reports what such a
// write can leave behind.
const inTime = (op, clk) => clk() <= op.lease.until - MARGIN_MS;
const fresh = async (db, op, callId, clk, step, plan) => (await renew(db, op, callId, clk, step, plan)) && inTime(op, clk);
// a refusal is terminal: release the lock (fenced) and report
async function fail(db, op, callId, error, extra = {}) {
  const r = await txn(db, lockPath(op.brand_id), (cur, stop) => (owns(cur, op, callId) ? null : stop('lease_lost')));
  return r.stop ? LOST : { ok: false, error, ...extra };
}
/* B5 (PLAN r5 §2, r6 §1) — ADMISSION, ONCE PER ACTIVATION OP, right before its first effect write. The plan is saved with
   admit:'pending'; the admit transaction (branches/pricing-admit.js) runs; its success is checkpointed on the op as
   admit:'done' BEFORE any effect. So:
   · an effect write is only ever reached through a committed admit of the same op;
   · a pass that finds 'done' never admits again and runs to completion whatever the flag says now — the floor stamp is
     already durable, and releasing the op here would abandon effects an earlier pass committed;
   · only a never-admitted op can be refused, and it has no effect by construction, so fail() is the same clean release;
   · a plan with NO admit field was saved by a revision that had no gate: its effects are unknown — refused, NEVER released
     (the record stays for a human), one code-only alert.
   ⇒ null = admitted, go on | a result to return. */
// THE FIRST EFFECT of an admitted op (activate, activate_brand) = its first BUSINESS write: on a branch identity or on the brand
// record. The saved plan and the admission checkpoint (plan.admit 'done', written BEFORE that write — admitOnce) are the op's own
// bookkeeping, never an effect (Codex #914).
// «BEFORE THE FIRST EFFECT» IS PROVED BY ABSENCE, NEVER BY PRESENCE (Codex #920): the first target is UNTOUCHED — its counter still
// reads what the plan saw (identity.version; the brand's projection_gen; the membership still `staged`). Our own first write always
// moves that counter and no writer ever moves one back (every identity write keeps or increments version, no path deletes or
// rebuilds an identity; projection_gen and the memberships are written only by ops under this lock), so «equal» ⇒ our write is
// certainly not in, whatever a lock-free writer did (a profile edit bumps the version: that reads as ALTERED, not as «our write»).
// Each step reads its own target (`untouched`), inside the step, at the moment it decides.
//   untouched ⇒ the facts the plan was built on may have changed (a handheld revoked, a manager removed, a publication, an
//               integrity observation): a pass that RESUMES such a plan builds it again from the facts as they are now, and may
//               end not_ready with nothing written (Codex #912). The admission it already holds is kept (never admitted twice).
//   altered   ⇒ never the re-ask: the op follows its saved plan, whose own transactions recognise this op's write or answer
//               stale_branch / stale_brand — exactly the path it had before this rule.
// ONE definition, read by both steps. A plan with no admit field is not judged here: admitOnce refuses it.
const beforeFirstEffect = (plan, untouchedNow) => isObj(plan) && (plan.admit === 'pending' || (plan.admit === 'done' && untouchedNow === true));
const admitOf = (plan) => (isObj(plan) && plan.admit === 'done' ? 'done' : 'pending');
async function admitOnce(db, op, callId, clk) {
  const plan = op.plan;
  if (plan.admit === 'done') return null;
  if (plan.admit !== 'pending') {
    console.error('activation_plan_without_admit', JSON.stringify({ kind: op.kind, step: op.step }));
    return { ok: false, error: 'activation_plan_unadmitted' };
  }
  if (!(await fresh(db, op, callId, clk))) return LOST;
  if (!(await PRICING_ADMIT.admit(db, clk()))) { console.warn('pricing_meta_not_live', JSON.stringify({ kind: op.kind })); return fail(db, op, callId, 'pricing_meta_not_live', { retryable: true }); }
  if (!(await fresh(db, op, callId, clk, null, { ...plan, admit: 'done' }))) return LOST;
  return null;
}
async function finish(db, op, callId) {
  const r = await txn(db, lockPath(op.brand_id), (cur, stop) => (owns(cur, op, callId) ? null : stop('lease_lost')));
  return !r.stop;
}
// remove a node only while it still holds EXACTLY the value observed under the lock (absent → nothing to do)
const removeIfSame = (db, path, observed) => txn(db, path, (cur) => (cur != null && same(cur, observed) ? null : undefined));
// remove a node only while it still belongs to this op (the predicate is checked at commit)
// G6 S3 r-simplify (owner 2026-12-06) — A NAME IS TAKEN WHEN AN ACTUAL BRANCH / BRAND HAS IT. Nothing else records it.
// Branch names: the brand's branches are the rids its record lists plus the rids its op-id mappings allocated (every draft has
// one); each one's identity name, else its draft name, compared by nameKey. Called under the brand lock by the steps that set a
// branch name (create_draft, rename_branch, enrich_legacy) — the lock serializes them, so no other writer of this brand can add
// a name between the check and the write.
async function branchNameTaken(db, brandId, key, exceptRid) {
  const [brand, maps] = [await val(db, `brands/${brandId}`), await val(db, `branch_op_ids/${brandId}`)];
  const rids = new Set(isObj(brand) && isObj(brand.locations) ? Object.keys(brand.locations) : []);
  for (const m of Object.values(keyedMap(maps))) if (isObj(m) && typeof m.rid === 'string') rids.add(m.rid);
  for (const r of rids) {
    if (r === exceptRid) continue;
    const n = (await val(db, `restaurants/${r}/identity/location_name`)) || (await val(db, `restaurants/${r}/draft/location_name`));
    if (typeof n === 'string' && nameKey(n) === key) return true;
  }
  return false;
}
// Brand names: the check is INSIDE the one transaction on `brands` that writes the name — atomic, no lease, nothing to release.
const brandNameTaken = (all, brandId, name) => Object.entries(all).some(([id, v]) => id !== brandId && isObj(v) && typeof v.name === 'string' && nameKey(v.name) === nameKey(name));
const removeOwned = (db, path, mine) => txn(db, path, (cur) => (cur != null && mine(cur) ? null : undefined));

async function runOp(db, brandId, spec, callId, now, clock, ctx = {}) {
  if (typeof brandId !== 'string' || !brandId) return { ok: false, error: 'not_a_branch' };
  const clk = clockOf(now, clock);
  if (proofOf(ctx) && !auditOf(ctx)) throw new Error('branch-store: an audit participant needs its key and month');   // never an unbound audited op
  const a = await acquire(db, brandId, spec, callId, clk, auditOf(ctx));
  if (a.error) return a.error;
  return STEPS[a.op.kind](db, a.op, callId, clk, { ...ctx, takeover: a.takeover });
}

// what a brand delete leaves of a branch: { draft_seq, handhelds: { _closed: true } } and nothing else
const retiredBranch = (n) => isObj(n) && Object.keys(n).sort().join() === 'draft_seq,handhelds' && isObj(n.handhelds) && Object.keys(n.handhelds).join() === '_closed' && n.handhelds._closed === true;

// rid → its brand (routing only; every step re-verifies under the lock)
async function brandOfRid(db, rid) {
  const d = await val(db, `restaurants/${rid}/draft`);
  if (isObj(d) && typeof d.brand_id === 'string') return d.brand_id;
  const b = await val(db, `restaurants/${rid}/identity/brand_id`);
  return typeof b === 'string' ? b : null;
}

const STEPS = {
  // ── draft creation (§2.2 ordering, §2.3 allocation), under the brand lock ──
  // payload-bound op-id mapping branch_op_ids/{brand}/{op_id}; the name is reserved FIRST (a taken name never strands a rid
  // reservation), then the rid candidate is PERSISTED on the mapping BEFORE it is reserved, advanced only forward from the
  // persisted value; a NEW brand's record is created OFF listing this first branch; the draft is written create-only.
  async create_draft(db, op, callId, clk, ctx) {
    // inc = THIS call (the lease holder). A TAKEOVER of an interrupted op re-stamps every record the op owns with it, so the expired
    // earlier holder's rollback — which removes only inc === its own call — no-ops on what a later holder completed (Codex r3 #1).
    // A fresh re-run of a completed op re-stamps nothing (no earlier holder of it can still be running).
    const brandId = op.brand_id; const inc = callId;
    const { draft, op_id: opId, brand_name: brandName, caller_uid: callerUid } = op.inputs || {};
    const newBrand = brandName != null;
    const hash = hashOf(newBrand ? { ...draft, brand_name: brandName } : draft);
    const mapPath = `branch_op_ids/${brandId}/${opId}`;
    const guard = () => fresh(db, op, callId, clk);   // renew-and-verify + the deadline check, IMMEDIATELY before every write (lease_lost → no write)
    const restamp = (cur) => (!ctx.takeover || cur.inc === inc ? undefined : { ...cur, inc });
    if (!(await guard())) return LOST;
    const [brand0, m0] = [await val(db, `brands/${brandId}`), await val(db, mapPath)];
    // B13 S5b (plan r2 §1): the ids of a DELETED brand are retired — its op-id mappings read { retired: true } and its claim is
    // retired. A replay of one of its creates, or any create aimed at its id, is refused here, before anything is written.
    if ((isObj(m0) && m0.retired === true) || CLAIMS.isRetired(await val(db, CLAIMS.claimPath(brandId)))) return fail(db, op, callId, 'id_retired');
    if (isObj(m0) && m0.payload_hash !== hash) return fail(db, op, callId, 'op_conflict');
    if (!newBrand && !isObj(brand0)) return fail(db, op, callId, 'brand_not_found');
    if (newBrand && brand0 != null && !(isObj(m0) && m0.rid && onlyStaged(brand0, m0.rid))) return fail(db, op, callId, 'brand_exists');
    // G7a A0: before the owner's seed no id can be claimed, so the create is refused HERE — before the mapping, the name or any
    // reservation exists (the marker is written once and never removed, so the claims below never meet an unseeded store).
    if (!(await CLAIMS.seeded(db))) return fail(db, op, callId, 'claims_not_seeded');
    // A NEW brand claims its id FIRST, in the namespace it shares with every location rid. A replay / resume of THIS op re-claims as
    // a no-op; any other holder ⇒ id_taken, nothing written.
    const brandClaim = { kind: 'brand', brand_id: brandId, op_id: opId };
    const ridClaim = { kind: 'location', brand_id: brandId, op_id: opId };
    // every claim carries THIS call's incarnation (a takeover re-stamps the ones the op already owns); the marker was read above, once
    const claimAs = { inc, seeded: true, restamp: ctx.takeover === true };
    // a TAKEOVER's claim call (Codex #633 P2): read the claim's incarnation, THEN renew the lease, then claim fenced on that
    // incarnation. A holder superseded since its renewal finds another incarnation there and gets lease_lost — nothing written,
    // the op record untouched (its current holder, or the next takeover, carries on).
    const claim = async (id, owner) => {
      const prev = ctx.takeover ? await CLAIMS.incOf(db, id) : null;
      if (!(await guard())) return { ok: false, error: 'lease_lost' };
      return CLAIMS.claimId(db, id, owner, { ...claimAs, prev });
    };
    const refused = (c) => (c.error === 'lease_lost' ? LOST : fail(db, op, callId, c.error));
    // (owner 2026-12-05, Codex #658) A claim belongs to the INCARNATION that wrote it: a new call of the same op never adopts
    // another incarnation's claim (id_taken, fail closed) — only a TAKEOVER re-stamps, fenced on the incarnation it read. A replay
    // of the op whose brand record already exists claims nothing: it only verifies the op still owns the id.
    if (newBrand) {
      if (brand0 != null && !ctx.takeover) { if (!(await CLAIMS.ownsClaim(db, brandId, brandClaim))) return fail(db, op, callId, 'id_taken'); }
      else { const bc = await claim(brandId, brandClaim); if (!bc.ok) return refused(bc); }
    }
    // A DEFINITIVE refusal of an op that has produced nothing durable (name_taken, rid_exhausted, brand_invalid) leaves NO residue
    // (Codex #620 P2-5): everything THIS call stamped is removed — the rid reservation and its claim, the mapping, and a
    // new brand's claim while its record does not exist — each right after a renewal, each only as this incarnation's. A retry
    // then starts clean. (The CONTRADICTION refusals — rid_conflict, id_taken on a replay, draft_conflict, op_lost — are the
    // opposite case: a record of another writer sits where this op's ownership says none can. They remove nothing: releasing a
    // claim there would un-protect an id that IS occupied; `check` reports them and a person resolves.)
    const undoCreate = async ({ rid: heldRid = null } = {}) => {
      for (const [path, mine] of [[heldRid && `rid_reservations/${heldRid}`, (v) => v.op_id === opId && v.brand_id === brandId && v.inc === inc],
        [mapPath, (v) => v.payload_hash === hash && v.inc === inc]]) {
        if (!path) continue;
        if (!(await guard())) return false;
        await removeOwned(db, path, mine);
      }
      for (const [id, held] of [[heldRid, { ...ridClaim, inc }], [newBrand && brand0 == null ? brandId : null, { ...brandClaim, inc }]]) {
        if (!id) continue;
        if (!(await guard())) return false;
        await CLAIMS.releaseClaim(db, id, held);
      }
      return true;
    };

    // (1) the op-id mapping, create-only and payload-bound
    if (!(await guard())) return LOST;
    const m = await txn(db, mapPath, (cur, stop) => (cur == null ? { payload_hash: hash, inc } : (cur.payload_hash === hash ? restamp(cur) : stop('op_conflict'))));
    if (m.stop) return fail(db, op, callId, m.stop);
    let mapping = m.value || {};

    // (1b) O1b T3a (Codex r1 #4): a COMPLETE op is recognised HERE, before anything is re-reserved from the ORIGINAL payload — the
    // mapping's rid holds this brand's identity (materialized) or this op's draft (possibly renamed since). A takeover re-stamps only
    // what the op owns NOW: the rid reservation and the draft.
    if (mapping.rid) {
      const doneRid = mapping.rid;
      const idDone = await val(db, `restaurants/${doneRid}/identity`);
      if (idDone != null) {
        if (!(isObj(idDone) && idDone.brand_id === brandId)) return fail(db, op, callId, 'rid_conflict');
        if (!(await CLAIMS.ownsClaim(db, doneRid, ridClaim))) return fail(db, op, callId, 'id_taken');   // G7a A0: a replay succeeds only on its OWN claim
        return (await finish(db, op, callId)) ? { ok: true, rid: doneRid } : LOST;
      }
      const dDone = await val(db, `restaurants/${doneRid}/draft`);
      if (isObj(dDone) && dDone.op_id === opId && dDone.brand_id === brandId) {
        if (!(await CLAIMS.ownsClaim(db, doneRid, ridClaim))) return fail(db, op, callId, 'id_taken');   // G7a A0
        if (ctx.takeover) {
          for (const [path, mine] of [[`rid_reservations/${doneRid}`, (c) => c.op_id === opId && c.brand_id === brandId],
            [`restaurants/${doneRid}/draft`, (c) => c.op_id === opId && c.brand_id === brandId]]) {
            if (!(await guard())) return LOST;
            await txn(db, path, (cur) => (cur != null && mine(cur) ? restamp(cur) : undefined));
          }
          const dc = await claim(doneRid, ridClaim);   // the rid's claim takes this holder's incarnation too
          if (!dc.ok && dc.error === 'lease_lost') return LOST;
        }
        return (await finish(db, op, callId)) ? { ok: true, rid: doneRid } : LOST;
      }
    }

    // (2) the name: free among the brand's ACTUAL branches (r-simplify) — checked under the lock, before any rid is reserved
    if (await branchNameTaken(db, brandId, nameKey(draft.location_name), mapping.rid || null)) {
      // a candidate-less mapping is released with a new brand's claim (a retry may reuse the op id) — only while still this call's
      if (!mapping.candidate) { if (!(await undoCreate())) return LOST; return fail(db, op, callId, 'name_taken'); }
      return fail(db, op, callId, 'name_taken');
    }

    // (3) persist the candidate, then reserve exactly it; advance only forward from the persisted value. A reservation is owned by
    // (brand_id, op_id) — op ids are per brand (Codex r1 P2-3).
    const seq = ridCandidates(brandId, draft.location_name);
    let rid = mapping.rid || null;
    if (rid && ctx.takeover) {   // taking over a completed allocation: re-stamp the reservation this op owns
      if (!(await guard())) return LOST;
      await txn(db, `rid_reservations/${rid}`, (cur) => (cur != null && cur.op_id === opId && cur.brand_id === brandId ? restamp(cur) : undefined));
      const tc = await claim(rid, ridClaim);   // …and its claim, so a later refusal of THIS call releases exactly it
      if (!tc.ok) return refused(tc);
    }
    for (let tries = 0; !rid; tries += 1) {
      if (tries > seq.length) { if (!(await undoCreate())) return LOST; return fail(db, op, callId, 'rid_exhausted'); }   // fail closed: the walk only ever moves forward
      if (!(await guard())) return LOST;
      const pc = await txn(db, mapPath, (cur, stop) => (cur == null || cur.payload_hash !== hash ? stop('op_lost') : (cur.candidate ? undefined : { ...cur, candidate: seq[0] })));
      if (pc.stop) return fail(db, op, callId, pc.stop);
      mapping = pc.value; const cand = mapping.candidate;
      let owned = false;
      const held = await val(db, `rid_reservations/${cand}`);
      if (held && held.op_id === opId && held.brand_id === brandId) {
        const cc = await claim(cand, ridClaim);   // G7a A0: the reservation this op holds is its only with the claim
        if (cc.error === 'lease_lost') return LOST;
        if (cc.ok) {
          if (!(await guard())) return LOST;
          await txn(db, `rid_reservations/${cand}`, (cur) => (cur != null && cur.op_id === opId && cur.brand_id === brandId ? restamp(cur) : undefined));
          owned = true;
        }
      } else if (!held && (await val(db, `restaurants/${cand}/identity`)) == null && (await val(db, `brands/${cand}`)) == null) {
        if (!(await guard())) return LOST;
        // G7a A0: the CLAIM first — the transaction on id_claims/{cand} is the exclusion against a brand taking the same id in
        // the same instant (the two absence reads above cannot see a write that has not landed). Taken ⇒ the next candidate.
        const cc = await claim(cand, ridClaim);
        if (cc.error === 'lease_lost') return LOST;
        if (cc.ok) {
          if (!(await guard())) return LOST;
          const rv = await txn(db, `rid_reservations/${cand}`, (cur, stop) => (cur == null ? { op_id: opId, brand_id: brandId, inc } : (cur.op_id === opId && cur.brand_id === brandId ? restamp(cur) : stop('taken'))));
          // Claimed, yet another writer's reservation is there: after the seed (which claims every reservation, and runs only with
          // the write switch OFF) no such reservation can exist. If one does, the id IS occupied — the claim is KEPT, so no brand
          // is ever given it (Codex #620 P1-2), and the walk moves on.
          owned = !rv.stop;
        }
      }
      if (owned) { rid = cand; break; }
      const i = seq.indexOf(cand);
      if (i < 0 || i + 1 >= seq.length) { if (!(await undoCreate())) return LOST; return fail(db, op, callId, 'rid_exhausted'); }
      if (!(await guard())) return LOST;
      const adv = await txn(db, mapPath, (cur, stop) => (cur && cur.payload_hash === hash ? (cur.candidate === cand ? { ...cur, candidate: seq[i + 1] } : undefined) : stop('op_lost')));
      if (adv.stop) return fail(db, op, callId, adv.stop);
    }

    // (4) the mapping's rid (set if absent, keep if equal)
    if (!(await guard())) return LOST;
    const sr = await txn(db, mapPath, (cur, stop) => (cur && cur.payload_hash === hash ? (cur.rid == null ? { ...cur, rid } : (cur.rid === rid ? undefined : stop('op_lost'))) : stop('op_lost')));
    if (sr.stop) return fail(db, op, callId, sr.stop);
    if (!(await fresh(db, op, callId, clk, 'reserved'))) return LOST;

    // (4b) a NEW brand: its record, create-only, born OFF and listing this first branch (already matching → done)
    if (newBrand) {
      // G6 S3 (D-2, r-simplify): a brand NAME is unique across the platform — checked against the ACTUAL brands inside the ONE
      // transaction on `brands` that creates the record. Another brand's name ⇒ brand_name_taken, and exactly what THIS call holds
      // is released (as for a taken brand id, below).
      const rec = { name: brandName, active: true, locations: { [rid]: 'staged' }, activation: { state: 'off', since: op.at }, projection_gen: 1, founding_rid: rid };   // founding_rid: brand-model.js
      if (!validateBrand(brandId, rec).ok) { if (!(await undoCreate({ rid }))) return LOST; return fail(db, op, callId, 'brand_invalid'); }
      if (!(await guard())) return LOST;
      const b = await txn(db, 'brands', (all, stop) => {
        const B = isObj(all) ? all : {}; const cur = B[brandId];
        if (cur != null) return onlyStaged(cur, rid) ? undefined : stop('brand_exists');
        return brandNameTaken(B, brandId, brandName) ? stop('brand_name_taken') : { ...B, [brandId]: rec };
      });
      if (b.stop === 'brand_name_taken') { if (!(await undoCreate({ rid }))) return LOST; return fail(db, op, callId, b.stop); }
      if (b.stop) {   // the brand id is taken: release exactly what THIS call holds (inc), each delete right after a renewal, then refuse
        for (const [path, mine] of [[`rid_reservations/${rid}`, (v) => v.op_id === opId && v.brand_id === brandId && v.inc === inc],
          [mapPath, (v) => v.payload_hash === hash && v.inc === inc]]) {
          if (!(await guard())) return LOST;
          await removeOwned(db, path, mine);
        }
        if (!(await guard())) return LOST;
        await CLAIMS.releaseClaim(db, rid, { ...ridClaim, inc });   // G7a A0: the rid's claim goes with its reservation (this incarnation's only)
        return fail(db, op, callId, b.stop);
      }
    }

    // (5) the draft, create-only; an already-materialized branch of this op is done — ownership verified (this brand's identity / this
    // (brand, op)'s draft) before ok
    const idNow = await val(db, `restaurants/${rid}/identity`);
    if (idNow != null) {
      if (!(isObj(idNow) && idNow.brand_id === brandId)) return fail(db, op, callId, 'rid_conflict');
      if (!(await CLAIMS.ownsClaim(db, rid, ridClaim))) return fail(db, op, callId, 'id_taken');   // G7a A0
      return (await finish(db, op, callId)) ? { ok: true, rid } : LOST;
    }
    // THE FENCE (r-simplify, Codex #706-2): restaurants/{rid}/draft_seq counts the drafts DELETED at this rid (delete_draft bumps it
    // in the transaction that removes the draft). It is read FIRST, then the lease is verified: this op was alive after the read, so
    // no delete of its draft can be in that value. The draft is then written by ONE transaction on restaurants/{rid} that requires
    // the same count — a creator that stalled past its lease, whose op was finished and whose draft was deleted since, is refused
    // (lease_lost, nothing written). The node is a reserved rid's — never a restaurant's (an identity there ⇒ rid_conflict).
    const seq0 = (await val(db, `restaurants/${rid}/draft_seq`)) || 0;
    if (!(await guard())) return LOST;   // RIGHT before the create
    const dw = await txn(db, `restaurants/${rid}`, (cur, stop) => {
      const node = isObj(cur) ? cur : {};
      if ((node.draft_seq || 0) !== seq0) return stop('lease_lost');
      if (node.identity != null) return stop('rid_conflict');   // never a restaurant's node: a reserved rid holds no live data, so this transaction stays small
      if (node.draft == null) return { ...node, draft: { ...draft, created_at: op.at, created_by: callerUid, op_id: opId, inc } };
      if (!(node.draft.op_id === opId && node.draft.brand_id === brandId)) return stop('draft_conflict');
      const again = restamp(node.draft);
      return again === undefined ? undefined : { ...node, draft: again };
    });
    if (dw.stop === 'lease_lost') return LOST;
    if (dw.stop) return fail(db, op, callId, dw.stop);
    return (await finish(db, op, callId)) ? { ok: true, rid } : LOST;
  },

  // ── O1b T3c: a portal edit of a DRAFT's profile, under the brand lock — re-bound (the op-id mapping points back to this rid),
  // CAS on the WHOLE draft token, ONE write (version + 1). A resume never re-plans (interrupted: the UI refetches).
  async edit_draft(db, op, callId, clk, ctx) {
    const brandId = op.brand_id; const { rid, patch, token } = op.inputs || {};
    if (!(await fresh(db, op, callId, clk))) return LOST;
    if (!ctx.live) return fail(db, op, callId, 'interrupted');
    const d = await val(db, `restaurants/${rid}/draft`);
    if ((await val(db, `restaurants/${rid}/identity`)) != null) return fail(db, op, callId, 'stale_branch');   // materialized since
    const mapping = isObj(d) && typeof d.op_id === 'string' && OP_ID_RE.test(d.op_id) ? await val(db, `branch_op_ids/${brandId}/${d.op_id}`) : null;
    if (!boundDraft(brandId, rid, d, null, mapping)) return fail(db, op, callId, 'not_a_draft');
    if (P.draftToken(d) !== token) return fail(db, op, callId, 'stale_branch');
    const v = P.draftVersion(d);
    const plan = P.planProfilePatch({ current: { ...d, version: v }, patch, expectedVersion: v });
    if (!plan.ok) return fail(db, op, callId, plan.errors[0]);
    if (!(await fresh(db, op, callId, clk))) return LOST;   // renew-and-verify right before the write
    const w = await txn(db, `restaurants/${rid}/draft`, (cur, stop) => (same(cur, d) ? { ...cur, ...plan.patch } : stop('stale_branch')));
    if (w.stop) return fail(db, op, callId, w.stop);
    return (await finish(db, op, callId)) ? { ok: true, lifecycle: 'draft', version: P.draftToken({ ...d, ...plan.patch }) } : LOST;
  },

  // ── abandoned-draft cleanup, under the brand lock ──
  // the draft + its rid reservation + the op-id mapping, each removed only as observed. A NEW brand's first, listed draft
  // also removes the never-opened brand — only when no other draft / materialized branch exists (decided under the lock: a sibling
  // op counts when its rid has a draft or an identity); with one it is refused (brand_has_drafts — a brand may not list nothing).
  // Order: the brand first (record == observed; a changed brand stops BEFORE anything is deleted — a usable state), then the draft
  // (== observed, no identity; a recreated draft stops the op), then the reservations and the mapping. A draft its brand still LISTS
  // otherwise is refused (brand_lists_draft).
  async delete_draft(db, op, callId, clk) {
    const brandId = op.brand_id; const { rid } = op.inputs || {};
    if (!(await fresh(db, op, callId, clk))) return LOST;
    let plan = op.plan;
    if (!plan) {
      const d = await val(db, `restaurants/${rid}/draft`);
      if (!isObj(d) || d.brand_id !== brandId) return fail(db, op, callId, 'not_a_draft');
      if ((await val(db, `restaurants/${rid}/identity`)) != null) return fail(db, op, callId, 'not_a_draft');
      const res = await val(db, `rid_reservations/${rid}`);
      const maps = keyedMap(await val(db, `branch_op_ids/${brandId}`));
      // O1b T1b: a PORTAL delete (inputs.bind) re-binds under the lock — the brand's op-id mapping for this draft's op must point
      // back to this rid. The Sherpa CLI (no bind) keeps O1a's behaviour so it can still remove an orphan draft `check` reports.
      if (op.inputs.bind === true && !boundDraft(brandId, rid, d, null, typeof d.op_id === 'string' ? maps[d.op_id] : null)) return fail(db, op, callId, 'not_a_draft');
      // O1b T3c: a portal delete carries the screen's draft token, compared under the lock (an edit since → stale_branch)
      if (op.inputs.bind === true && typeof op.inputs.token === 'string' && P.draftToken(d) !== op.inputs.token) return fail(db, op, callId, 'stale_branch');
      const brand = await val(db, `brands/${brandId}`);
      // B13 S5b (plan r1 §3, delta §3.1): a draft delete NEVER closes a brand. `lone` is the case that used to close it (the
      // never-opened OFF brand's one listed draft): every refusal that stood before it stands unchanged, in its order, and where the
      // close used to start the answer is brand_last_draft, for every caller (the portal's E10, the CLI) — the brand itself goes
      // through delete_brand alone. (`plan.closing` further down stays only so a plan an earlier revision saved mid-way still
      // resumes — rule 27; no new plan carries it.)
      const lone = onlyStaged(brand, rid) && isObj(brand.activation) && brand.activation.state === 'off';
      const closing = false;
      // a draft its brand LISTS goes only together with that listing (Codex r3 #3): the never-opened single-staged OFF brand is
      // removed whole; any other listing (an ON brand, or other locations) would be left dangling → refused
      if (!lone && isObj(brand) && isObj(brand.locations) && rid in brand.locations) return fail(db, op, callId, 'brand_lists_draft');
      if (lone) {
        for (const [k, mp] of Object.entries(maps)) {
          if (k === d.op_id || !isObj(mp) || typeof mp.rid !== 'string') continue;
          if ((await val(db, `restaurants/${mp.rid}/draft`)) != null || (await val(db, `restaurants/${mp.rid}/identity`)) != null) return fail(db, op, callId, 'brand_has_drafts');
        }
        return fail(db, op, callId, 'brand_last_draft');
      }
      // G7a A0 (Codex #620 P1-1 / P2-3 / P2-4): the claims this delete will release, OBSERVED here under the lock — whoever wrote
      // them (a create op, or the seed). The rid's: this brand's location claim, unless another writer's reservation still holds
      // the rid. The brand's, when the brand itself goes: this brand's brand claim.
      const resMine = !!(res && res.op_id === d.op_id && res.brand_id === brandId);
      const ridClaim0 = await val(db, CLAIMS.claimPath(rid));
      const brandClaim0 = closing ? await val(db, CLAIMS.claimPath(brandId)) : null;
      plan = { draft: d, closing, brand: closing ? brand : null,
        rid_claim: (resMine || res == null) && isObj(ridClaim0) && ridClaim0.kind === 'location' && ridClaim0.brand_id === brandId ? ridClaim0 : null,
        brand_claim: isObj(brandClaim0) && brandClaim0.kind === 'brand' && brandClaim0.brand_id === brandId ? brandClaim0 : null,
        res: resMine ? res : null,
        mapping: typeof d.op_id === 'string' && isObj(maps[d.op_id]) ? { op_id: d.op_id, value: maps[d.op_id] } : null };
      if (!(await fresh(db, op, callId, clk, 'planned', plan))) return LOST;
    }
    if (plan.closing) {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const b = await txn(db, `brands/${brandId}`, (cur, stop) => (cur == null ? undefined : (same(cur, plan.brand) ? null : stop('brand_changed'))));
      if (b.stop) return fail(db, op, callId, b.stop);
      if (!(await fresh(db, op, callId, clk, 'brand_removed'))) return LOST;
    }
    if (!(await fresh(db, op, callId, clk))) return LOST;
    const dr = await txn(db, `restaurants/${rid}`, (cur, stop) => {
      if (!isObj(cur) || cur.draft == null) return undefined;   // already removed (a resumed delete)
      if (!same(cur.draft, plan.draft) || cur.identity != null) return stop('draft_changed');
      const next = { ...cur, draft_seq: (cur.draft_seq || 0) + 1 }; delete next.draft;   // the count a stalled creator of this draft is refused by (create_draft step 5)
      return next;
    });
    if (dr.stop) return fail(db, op, callId, dr.stop);
    if (!(await fresh(db, op, callId, clk, 'draft_removed'))) return LOST;
    for (const [path, observed] of [[`rid_reservations/${rid}`, plan.res],
      [plan.mapping && `branch_op_ids/${brandId}/${plan.mapping.op_id}`, plan.mapping && plan.mapping.value]]) {
      if (!observed) continue;
      if (!(await fresh(db, op, callId, clk))) return LOST;   // renew-and-verify right before each destructive write
      await removeIfSame(db, path, observed);
    }
    // G7a A0: the claims go with what was actually deleted — the rid's with the draft, a never-opened brand's with its record.
    // Each is released only as the EXACT value planned (its incarnation included): a resumed delete is a no-op, and a stale
    // delete never touches the claims of a draft created again since.
    // The BRAND's id is never freed (B13 S4, Codex #903 P1): it is RETIRED on its claim, so no later brand can land on an id whose
    // catalog, roster and invite outlive this delete (id-claims.js retireClaim). The rid's claim is released, as before.
    for (const [id, held, retire] of [[rid, plan.rid_claim, false], [brandId, plan.closing ? plan.brand_claim : null, true]]) {
      if (!held) continue;
      if (!(await fresh(db, op, callId, clk))) return LOST;
      if (retire) await CLAIMS.retireClaim(db, id, held, op.at); else await CLAIMS.releaseClaim(db, id, held);
    }
    return (await finish(db, op, callId)) ? { ok: true } : LOST;
  },

  // ── Sherpa admin: materialize a draft with its location (§4), under the brand lock ──
  // re-validates the draft and its allocation under the lock (Codex r2 #1), plans the identity there, then ONE transaction on
  // restaurants/{rid} writes the identity and removes the draft (draft == observed), then the brand lists it `staged`
  // G6 S2 D-5: the caller's draft `token` binds the op to the draft the caller read: it is checked against the draft the plan is
  // built from, and the restaurants/{rid} transaction writes only over that exact draft (draft_changed otherwise). ctx.proof (a Sherpa-admin call only, see proofOf): THIS attempt's audit proof is written in
  // that same first transaction — also when it joins an op whose identity is already written. A void there — or, for a caller
  // acting as the op's bound attempt, that attempt's recorded refusal (boundOf) — refuses `audit_voided` and nothing is written;
  // so every later step runs only for an attempt whose proof is on the first target (or, for the CLI's resume of an op whose
  // identity an earlier attempt already wrote, as the completion of that committed change).
  async materialize(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const { rid, location, token } = op.inputs || {};
    // no participant of its own (the CLI's resume / retry) on an op an admin attempt is bound to: that attempt's durable settlement
    const bound = await boundOf(db, ctx, op);
    const proof = boundProof(ctx, op, bound);
    if (!(await fresh(db, op, callId, clk))) return LOST;
    let plan = op.plan;
    if (!plan) {
      const [draft, identity, brand] = [await val(db, `restaurants/${rid}/draft`), await val(db, `restaurants/${rid}/identity`), await val(db, `brands/${brandId}`)];
      if (!isObj(draft)) {
        const st = isObj(identity) && identity.brand_id === brandId && isObj(brand) && isObj(brand.locations) ? brand.locations[rid] : undefined;
        if (st === 'staged' || st === 'member') return (await finish(db, op, callId)) ? { ok: true, rid, state: st } : LOST;
        return fail(db, op, callId, 'not_a_draft');
      }
      if (draft.brand_id !== brandId) return fail(db, op, callId, 'not_a_draft');
      if (token != null && P.draftToken(draft) !== token) return fail(db, op, callId, 'stale_branch');   // (no token: a pre-S2 interrupted op — INPUTS_OK)
      if (!isObj(brand)) return fail(db, op, callId, 'brand_not_found');
      const p = P.planMaterialize({ draft, location, brandName: brand.name, bounds: await val(db, 'platform_config/service_bounds'), now: op.at });
      if (!p.ok) return fail(db, op, callId, 'bad_location', { errors: p.errors });
      const res = await val(db, `rid_reservations/${rid}`);
      if (!(isObj(res) && res.op_id === draft.op_id && res.brand_id === brandId)) return fail(db, op, callId, 'allocation_lost');
      plan = { draft, identity: p.identity };
      if (!(await fresh(db, op, callId, clk, 'planned', plan))) return LOST;
    }
    let joined = false;   // refused over an identity that is ALREADY written (an earlier attempt's)
    if (!(await fresh(db, op, callId, clk))) return LOST;
    const w = await txn(db, `restaurants/${rid}`, (cur, stop) => {
      const c = isObj(cur) ? cur : {}; joined = false;
      const voidHere = !!proof && proof.state(c) === 'void';
      if (c.identity == null && (bound === 'refused' || voidHere)) return stop('audit_voided');   // nothing written yet: this attempt never writes it
      if (voidHere) { joined = true; return stop('audit_voided'); }   // a voided attempt that JOINED: no later step by it
      const stamp = (n) => (proof && proof.state(c) !== 'proved' ? proof.stamp(n, c, { prior_rev: null, new_rev: plan.identity.version }) : n);
      if (c.identity != null) {
        // the BUSINESS identity: audit_keys (another attempt's proof or void on the identity, admin/audit.js) is bookkeeping, never
        // part of the plan — and it is left exactly as it is, since nothing below rewrites the identity (Codex #636 P2-3)
        const biz = isObj(c.identity) ? (() => { const i = { ...c.identity }; delete i.audit_keys; return i; })() : c.identity;
        if (!same(biz, plan.identity)) return stop('identity_conflict');
        if (c.draft == null) return proof && proof.state(c) !== 'proved' ? stamp({ ...c }) : undefined;
        return same(c.draft, plan.draft) ? (() => { const n = { ...c }; delete n.draft; return stamp(n); })() : stop('draft_changed');
      }
      if (!same(c.draft, plan.draft)) return stop('draft_changed');
      const n = { ...c, identity: plan.identity }; delete n.draft;
      return stamp(n);
    });
    if (w.stop === 'identity_conflict') {
      if (!(await fresh(db, op, callId, clk))) return LOST;   // a worker that lost its lease raises no alert
      await db.ref(`dispatcher_alerts/branch_identity_conflict_${rid}`).transaction((cur) => (cur == null ? { type: 'branch_identity_conflict', rid, created_at: clk() } : undefined));
      return fail(db, op, callId, 'identity_conflict');
    }
    // …and the op is NOT failed (Codex #643 round, advisor 12-05): the identity stands, so releasing the lock here would leave a
    // branch with an identity the brand does not list. The op stays for a resume — a new admin attempt, or the CLI (which
    // completes it as the committed change it is, with no stamp for the refused attempt).
    if (w.stop === 'audit_voided' && joined) return { ok: false, error: 'audit_voided' };
    if (w.stop) return fail(db, op, callId, w.stop);
    if (!(await fresh(db, op, callId, clk, 'identity'))) return LOST;
    const b = await txn(db, `brands/${brandId}`, (cur, stop) => {
      if (!isObj(cur)) return stop('brand_not_found');
      const st = isObj(cur.locations) ? cur.locations[rid] : undefined;
      if (st === 'staged' || st === 'member') return undefined;
      if (st !== undefined) return stop('membership_conflict');
      const next = { ...cur, locations: { ...cur.locations, [rid]: 'staged' }, projection_gen: (cur.projection_gen || 0) + 1 };
      return validateBrand(brandId, next, cur).ok ? next : stop('brand_invalid');
    });
    if (b.stop) return fail(db, op, callId, b.stop);
    if (!(await fresh(db, op, callId, clk, 'staged'))) return LOST;
    return (await finish(db, op, callId)) ? { ok: true, rid, state: 'staged' } : LOST;
  },

  // ── G6 S3 D-9: rename ONE materialized branch, under the brand lock — a lifecycle op, never a field edit ──
  // inputs { rid, name, expected_version, op_id }. Order (each step resumable through `step`):
  //   start     the identity is this brand's, at expected_version, under another name → `planned`
  //   planned   the name is free among the brand's ACTUAL branches (branchNameTaken, r-simplify: no reservation exists), then ONE
  //             transaction on the identity — the op's audit target: a void there ⇒ audit_voided; otherwise location_name +
  //             version + 1, with this attempt's proof. Only this op renames (the lock), so «the identity already carries the new
  //             name» is this op's own earlier write: a resume (or a joining attempt) stamps its proof and writes nothing else.
  //   identity  the receipt: admin_ops/{op_id} gains the outcome (renameBranch reads it: a retry after a lost reply gets the same answer)
  // THE FENCE for a late holder is the identity write itself: a CAS on expected_version. If the op was finished by a takeover the
  // name is already in (no-op); if it was ended by a refusal the version has moved (refused). It never lands after the op ended.
  // A refusal BEFORE the identity write releases the lock — a TAKEOVER's refusal first moves the identity's version (the fence of a
  // refusal, below). After the identity write nothing is ever undone and the lock is never released
  // half-way: an attempt that cannot go on (lease lost, voided joiner) leaves the op for a resume.
  // An op an EARLIER format left (steps `reserved` / `released`, a plan with reservation fields) resumes here unchanged: `reserved`
  // runs as `planned`, `released` as `identity`; whatever reservation it wrote is inert.
  // No order document is read or written: past orders keep the name they were placed under.
  async rename_branch(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const { rid, name, expected_version: expected, op_id: opId } = op.inputs || {};
    const bound = await boundOf(db, ctx, op);   // a caller with no participant: the bound attempt's durable settlement (S2)
    const proof = boundProof(ctx, op, bound);
    if (!(await fresh(db, op, callId, clk))) return LOST;
    if (op.step === 'start') {
      const id = await val(db, `restaurants/${rid}/identity`);
      if (!(isObj(id) && id.brand_id === brandId)) return fail(db, op, callId, 'not_a_branch');
      if (id.version !== expected) return fail(db, op, callId, 'stale_branch');
      if (id.location_name === name) return fail(db, op, callId, 'noop');
      if (!(await fresh(db, op, callId, clk, 'planned'))) return LOST;
    }
    const renamed = async () => (await val(db, `restaurants/${rid}/identity/location_name`)) === name;
    // a refusal before the identity write releases the lock
    const refuse = async (error) => {
      if (!(await fresh(db, op, callId, clk))) return LOST;   // an attempt that no longer holds the op refuses nothing
      // THE FENCE OF A REFUSAL (Codex #708 P1-2): a TAKEOVER that ends the op may leave an EARLIER holder standing at its identity
      // transaction — past its last lease check. That transaction compares the identity's version, so the refusal moves exactly
      // that, on the identity, BEFORE the lock is released: the earlier write can then never land. If the earlier write got in
      // first, the rename is IN (the op stays for a resume). A first holder has no earlier holder: nothing is touched.
      if (ctx.takeover) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `restaurants/${rid}/identity`, (cur) => (isObj(cur) && cur.location_name !== name && Number.isSafeInteger(cur.version) ? { ...cur, version: cur.version + 1 } : undefined));
      }
      // the rename is IN (this op's write, or an earlier holder's that got in before the fence): never undone, never unlocked
      // half-way — a resume finishes it. Checked ONCE, after the fence.
      if (await renamed()) return { ok: false, error };
      return fail(db, op, callId, error);
    };
    if (op.step === 'planned' || op.step === 'reserved') {
      if (!(await renamed()) && (await branchNameTaken(db, brandId, nameKey(name), rid))) return refuse('name_taken');
      if (!(await fresh(db, op, callId, clk))) return LOST;   // renew-and-verify right before the write
      const w = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
        if (proof && proof.state(cur) === 'void') return stop('audit_voided');
        if (bound === 'refused' && !(isObj(cur) && cur.location_name === name)) return stop('audit_voided');   // the bound attempt was recorded refused and its write is not in: it never is (S2 durable settlement)
        if (!isObj(cur)) return stop('stale_branch');
        const stamp = (n) => (proof && proof.state(cur) !== 'proved' ? proof.stamp(n, cur, { prior_rev: expected, new_rev: expected + 1 }) : n);
        if (cur.location_name === name) return proof && proof.state(cur) !== 'proved' ? stamp({ ...cur }) : undefined;   // this op's own earlier write
        if (cur.version !== expected) return stop('stale_branch');
        return stamp({ ...cur, location_name: name, version: expected + 1 });
      });
      if (w.stop) return refuse(w.stop);
      if (!(await fresh(db, op, callId, clk, 'identity'))) return LOST;
    } else if (proof) {
      // a joining admin attempt, the identity already renamed: its proof goes on the SAME target, or it is refused there
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const w = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
        if (proof.state(cur) === 'void') return stop('audit_voided');
        return isObj(cur) && proof.state(cur) !== 'proved' ? proof.stamp({ ...cur }, cur, { prior_rev: expected, new_rev: expected + 1 }) : undefined;
      });
      if (w.stop) return { ok: false, error: w.stop };   // the op stays for a resume
    }
    const result = { ok: true, rid, version: expected + 1 };
    if (!(await fresh(db, op, callId, clk))) return LOST;
    await txn(db, `admin_ops/${opId}`, (cur) => (isObj(cur) && cur.payload_hash === op.payload_hash && cur.result === undefined ? { ...cur, result } : undefined));
    return (await finish(db, op, callId)) ? result : LOST;
  },

  // ── G6-b: rename a DRAFT, under its brand's lock ──
  // inputs { rid, name, token, op_id }. The shape of rename_branch, on a draft: start (a draft of this brand bound to its op-id
  // mapping, at the WHOLE draft token the screen read, under another name) → planned (the name is free among the brand's ACTUAL
  // branches, then ONE transaction on restaurants/{rid} — the op's audit target, as materialize: a void there ⇒ audit_voided;
  // otherwise the draft's location_name + version + 1, with this attempt's proof) → draft (the receipt). Only this op renames
  // (the lock; every draft writer holds it), so «the draft already carries the new name» is this op's own earlier write.
  // THE FENCE for a late holder is the draft token the write compares; a takeover's refusal first moves the draft's version.
  // A draft is not in the public projection: nothing is published.
  async rename_draft(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const { rid, name, token, op_id: opId } = op.inputs || {};
    const bound = await boundOf(db, ctx, op);
    const proof = boundProof(ctx, op, bound);
    if (!(await fresh(db, op, callId, clk))) return LOST;
    if (op.step === 'start') {
      const d = await val(db, `restaurants/${rid}/draft`);
      if ((await val(db, `restaurants/${rid}/identity`)) != null) return fail(db, op, callId, 'stale_branch');   // materialized since
      const mapping = isObj(d) && typeof d.op_id === 'string' && OP_ID_RE.test(d.op_id) ? await val(db, `branch_op_ids/${brandId}/${d.op_id}`) : null;
      if (!boundDraft(brandId, rid, d, null, mapping)) return fail(db, op, callId, 'not_a_draft');
      if (P.draftToken(d) !== token) return fail(db, op, callId, 'stale_branch');
      if (d.location_name === name) return fail(db, op, callId, 'noop');
      if (!(await fresh(db, op, callId, clk, 'planned', { version: P.draftVersion(d) }))) return LOST;
    }
    const v = op.plan.version;
    const mine = (c) => isObj(c) && isObj(c.draft) && c.identity == null && c.draft.location_name === name;
    const renamed = async () => mine(await val(db, `restaurants/${rid}`));
    const refuse = async (error) => {
      if (!(await fresh(db, op, callId, clk))) return LOST;   // an attempt that no longer holds the op refuses nothing
      if (ctx.takeover) {   // the fence of a refusal (as rename_branch): an earlier holder's late write compares the token — move it
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `restaurants/${rid}`, (cur) => (isObj(cur) && isObj(cur.draft) && cur.identity == null && cur.draft.location_name !== name ? { ...cur, draft: { ...cur.draft, version: P.draftVersion(cur.draft) + 1 } } : undefined));
      }
      if (await renamed()) return { ok: false, error };   // the rename is IN: never undone, never unlocked half-way — a resume finishes it
      return fail(db, op, callId, error);
    };
    if (op.step === 'planned') {
      if (!(await renamed()) && (await branchNameTaken(db, brandId, nameKey(name), rid))) return refuse('name_taken');
      if (!(await fresh(db, op, callId, clk))) return LOST;   // renew-and-verify right before the write
      const w = await txn(db, `restaurants/${rid}`, (cur, stop) => {
        const c = isObj(cur) ? cur : {};
        if (proof && proof.state(c) === 'void') return stop('audit_voided');
        if (bound === 'refused' && !mine(c)) return stop('audit_voided');   // the bound attempt was recorded refused and its write is not in: it never is
        if (!isObj(c.draft) || c.identity != null) return stop('stale_branch');
        const stamp = (n) => (proof && proof.state(c) !== 'proved' ? proof.stamp(n, c, { prior_rev: v, new_rev: v + 1 }) : n);
        if (c.draft.location_name === name) return proof && proof.state(c) !== 'proved' ? stamp({ ...c }) : undefined;   // this op's own earlier write
        if (c.draft.brand_id !== brandId || P.draftToken(c.draft) !== token) return stop('stale_branch');
        return stamp({ ...c, draft: { ...c.draft, location_name: name, version: v + 1 } });
      });
      if (w.stop) return refuse(w.stop);
      if (!(await fresh(db, op, callId, clk, 'draft'))) return LOST;
    } else if (proof) {
      // a joining admin attempt, the draft already renamed: its proof goes on the SAME target, or it is refused there
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const w = await txn(db, `restaurants/${rid}`, (cur, stop) => {
        const c = isObj(cur) ? cur : {};
        if (proof.state(c) === 'void') return stop('audit_voided');
        return isObj(cur) && proof.state(c) !== 'proved' ? proof.stamp({ ...c }, c, { prior_rev: v, new_rev: v + 1 }) : undefined;
      });
      if (w.stop) return { ok: false, error: w.stop };   // the op stays for a resume
    }
    const after = await val(db, `restaurants/${rid}/draft`);
    if (!(isObj(after) && after.location_name === name)) return { ok: false, error: 'stale_branch' };   // unreachable under the lock: never a receipt for a rename that is not there
    const result = { ok: true, rid, draft_token: P.draftToken(after) };
    if (!(await fresh(db, op, callId, clk))) return LOST;
    await txn(db, `admin_ops/${opId}`, (cur) => (isObj(cur) && cur.payload_hash === op.payload_hash && cur.result === undefined ? { ...cur, result } : undefined));
    return (await finish(db, op, callId)) ? result : LOST;
  },

  // ── G6 S3 D-9: rename a BRAND, under its lock ──
  // inputs { name, expected_gen, op_id }. start (the brand at expected_gen under another name; its branch identities, through the
  // resolver) → planned (ONE transaction on `brands` — the name is checked against the ACTUAL brands and written in the same
  // transaction: another brand's ⇒ name_taken; a void on the brand record ⇒ audit_voided; otherwise name + projection_gen + 1 with
  // this attempt's proof; CAS on expected_gen) → brand (every branch identity of the brand: `name` + version + 1, each its own
  // transaction, fenced by brand_name_gen) → identities (the receipt).
  // The same rules as rename_branch: a refusal before the brand write releases the lock; after it nothing is undone and the lock is
  // never released half-way; an earlier format's `reserved` / `released` steps resume as `planned` / `identities`. No order is
  // touched; drafts carry no brand name (materialize reads it then).
  async rename_brand(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const { name, expected_gen: expected, op_id: opId } = op.inputs || {};
    const bound = await boundOf(db, ctx, op);   // a caller with no participant: the bound attempt's durable settlement (S2)
    const proof = boundProof(ctx, op, bound);
    if (!(await fresh(db, op, callId, clk))) return LOST;
    if (op.step === 'start') {
      const b = await val(db, `brands/${brandId}`);
      if (!isObj(b) || !validateBrand(brandId, b).ok) return fail(db, op, callId, 'brand_not_found');
      if ((b.projection_gen || 0) !== expected) return fail(db, op, callId, 'stale');
      if (b.name === name) return fail(db, op, callId, 'noop');
      // (C, Codex #702) every branch identity of the brand, through the ESTABLISHED resolver (brand-model brandIdOf: an explicit
      // brand_id, or a legacy singleton's own rid) — never by brand_id presence. A listed rid with no identity is a draft (it carries
      // no brand name). An identity that does not resolve to this brand, or cannot take a version, refuses BEFORE anything is written.
      const rids = [];
      for (const r of Object.keys(b.locations).sort()) {
        const idn = await val(db, `restaurants/${r}/identity`);
        if (idn == null) continue;
        if (!(isObj(idn) && brandIdOf(r, idn, { [brandId]: b }) === brandId && Number.isSafeInteger(idn.version))) return fail(db, op, callId, 'membership_conflict');
        rids.push(r);
      }
      if (!(await fresh(db, op, callId, clk, 'planned', { rids }))) return LOST;
    }
    const renamed = async () => (await val(db, `brands/${brandId}/name`)) === name;
    const refuse = async (error) => {
      if (!(await fresh(db, op, callId, clk))) return LOST;   // (as rename_branch)
      // the fence of a refusal (as rename_branch, Codex #709 P1-1): an earlier holder may stand at the `brands` transaction, which
      // compares the brand's generation — so a TAKEOVER's refusal moves exactly that, on the brand record, before the lock goes.
      // (The public projection carries the generation it was built from and is only ever replaced by a newer one: nothing to redo.)
      if (ctx.takeover) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `brands/${brandId}`, (cur) => (isObj(cur) && cur.name !== name ? { ...cur, projection_gen: (cur.projection_gen || 0) + 1 } : undefined));
      }
      // the rename is IN (this op's write, or an earlier holder's that got in before the fence): never undone, never unlocked
      // half-way — a resume finishes it. Checked ONCE, after the fence.
      if (await renamed()) return { ok: false, error };
      return fail(db, op, callId, error);
    };
    if (op.step === 'planned' || op.step === 'reserved') {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const w = await txn(db, 'brands', (all, stop) => {
        const B = isObj(all) ? all : {}; const cur = B[brandId];
        if (proof && proof.state(cur) === 'void') return stop('audit_voided');
        if (bound === 'refused' && !(isObj(cur) && cur.name === name)) return stop('audit_voided');   // (as rename_branch)
        if (!isObj(cur)) return stop('brand_not_found');
        const stamp = (n) => ({ ...B, [brandId]: proof && proof.state(cur) !== 'proved' ? proof.stamp(n, cur, { prior_rev: expected, new_rev: expected + 1 }) : n });
        if (cur.name === name) return proof && proof.state(cur) !== 'proved' ? stamp({ ...cur }) : undefined;   // this op's own earlier write
        if ((cur.projection_gen || 0) !== expected) return stop('stale');
        if (brandNameTaken(B, brandId, name)) return stop('name_taken');   // the check and the write: ONE transaction
        const next = { ...cur, name, projection_gen: expected + 1 };
        return validateBrand(brandId, next, cur).ok ? stamp(next) : stop('brand_invalid');
      });
      if (w.stop) return refuse(w.stop);
      if (!(await fresh(db, op, callId, clk, 'brand'))) return LOST;
    } else if (proof) {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const w = await txn(db, `brands/${brandId}`, (cur, stop) => {
        if (proof.state(cur) === 'void') return stop('audit_voided');
        return isObj(cur) && proof.state(cur) !== 'proved' ? proof.stamp({ ...cur }, cur, { prior_rev: expected, new_rev: expected + 1 }) : undefined;
      });
      if (w.stop) return { ok: false, error: w.stop };   // the op stays for a resume
    }
    if (op.step === 'brand') {
      // THE FENCE on each identity (Codex #702 P1-2): brand_name_gen = the brand generation its name came from. A write lands only
      // on an identity still BELOW this rename's generation — so an expired worker of an OLDER rename, released after a newer one
      // finished, writes nothing (and a resume never bumps a version twice).
      const gen = expected + 1; const bNow = await val(db, `brands/${brandId}`);
      for (const rid of (op.plan && op.plan.rids) || []) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `restaurants/${rid}/identity`, (cur) => (isObj(cur) && brandIdOf(rid, cur, { [brandId]: bNow }) === brandId && Number.isSafeInteger(cur.version) && !(Number.isSafeInteger(cur.brand_name_gen) && cur.brand_name_gen >= gen)
          ? { ...cur, name, brand_name_gen: gen, version: cur.version + 1 } : undefined));
      }
      if (!(await fresh(db, op, callId, clk, 'identities'))) return LOST;
    }
    const result = { ok: true, brand_id: brandId, generation: expected + 1 };
    if (!(await fresh(db, op, callId, clk))) return LOST;
    await txn(db, `admin_ops/${opId}`, (cur) => (isObj(cur) && cur.payload_hash === op.payload_hash && cur.result === undefined ? { ...cur, result } : undefined));
    return (await finish(db, op, callId)) ? result : LOST;
  },

  // ── enrich a LEGACY founder's identity (Sherpa admin, before a legacy cutover), under its brand's lock (the brand is the rid) ──
  // start (the additive patch, planned under the lock) → planned (the name it gives is free among the brand's ACTUAL branches,
  // then ONE CAS on the expected version). «The identity already carries a brand_id» at `planned` is this op's own earlier write —
  // only this op enriches under the lock — whatever edits moved its version since (Codex #706-1): a resume finishes.
  async enrich_legacy(db, op, callId, clk) {
    const rid = op.brand_id; const { input, expected_version: expected } = op.inputs || {};
    if (!(await fresh(db, op, callId, clk))) return LOST;
    if (op.step === 'start') {
      const p = P.planEnrichLegacy({ rid, identity: await val(db, `restaurants/${rid}/identity`), brand: await val(db, `brands/${rid}`), input, expectedVersion: expected });
      if (!p.ok) { const rf = refusal(p.errors); return fail(db, op, callId, rf.error, rf.errors ? { errors: rf.errors } : {}); }
      if (!(await fresh(db, op, callId, clk, 'planned', { patch: p.patch }))) return LOST;
    }
    const patch = op.plan.patch;
    if (await branchNameTaken(db, rid, nameKey(patch.location_name), rid)) return fail(db, op, callId, 'name_taken');
    if (!(await fresh(db, op, callId, clk))) return LOST;
    const w = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
      if (!isObj(cur)) return stop('stale_branch');
      if (cur.brand_id === rid) return undefined;   // this op's own earlier write — the ONE place it is recognised
      return cur.version === expected ? { ...cur, ...patch } : stop('stale_branch');
    });
    if (w.stop) return fail(db, op, callId, w.stop);
    return (await finish(db, op, callId)) ? { ok: true, version: patch.version } : LOST;
  },

  // ── one branch's activation (readiness §5, staged → member), under the brand lock ──
  async activate(db, op, callId, clk, ctx) {
    const brandId = op.brand_id; const { rid, expected_version: ev } = op.inputs || {};
    if (!(await fresh(db, op, callId, clk))) return LOST;
    let plan = op.plan;
    // the first target as the plan saw it: the membership still `staged` when the plan moves it, else the identity at the caller's version
    const untouched = async () => {
      if (op.step === 'member') return false;
      if (plan.membership_to === 'member') return (await val(db, `brands/${brandId}/locations/${rid}`)) === 'staged';
      const cur = await val(db, `restaurants/${rid}/identity`);
      return isObj(cur) && cur.version === ev;
    };
    const untouchedNow = isObj(plan) && plan.admit === 'done' ? await untouched() : false;
    if (!plan || beforeFirstEffect(plan, untouchedNow)) {
      if (!ctx.live) return fail(db, op, callId, 'interrupted');   // a resume before any write: nothing to finish — run it again
      const identity = await val(db, `restaurants/${rid}/identity`);
      if (!isObj(identity) || identity.brand_id !== brandId) return fail(db, op, callId, 'not_a_branch');
      const [brand, handhelds] = [await val(db, `brands/${brandId}`), await val(db, `restaurants/${rid}/handhelds`)];
      // G6 S5a: the facts come through the ONE evaluator, and this path asks only for today's four (READY.BRANCH_FACTS)
      const facts = legacyFacts(await READY.branchFacts(ioOf(db, ctx.readers || {}), { rid, brandId, brand, identity, keys: READY.BRANCH_FACTS, devices: unrevoked(handhelds) }));
      const p = P.planSetActive({ identity, active: true, facts, now: op.at, expectedVersion: ev });
      if (!p.ok) return fail(db, op, callId, p.error, p.unmet ? { unmet: p.unmet, ...(p.identity_gaps ? { identity_gaps: p.identity_gaps } : {}) } : {});   // O1b T6: + identity_gaps
      const { onboarded_at, ...patch } = p.patch;   // eslint-disable-line no-unused-vars -- the go-live day is chosen at COMMIT (Codex #809 #2), never stored in the plan
      plan = { patch, membership_to: p.membershipTo || 'none', admit: admitOf(plan) };
      if (!(await fresh(db, op, callId, clk, 'planned', plan))) return LOST;
    }
    { const refused = await admitOnce(db, op, callId, clk); if (refused) return refused; plan = op.plan; }   // B5: before the first effect write
    if (plan.membership_to === 'member') {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const b = await txn(db, `brands/${brandId}`, (cur, stop) => {
        const st = isObj(cur) && isObj(cur.locations) ? cur.locations[rid] : undefined;
        if (st === 'member') return undefined;
        if (st !== 'staged') return stop('membership_conflict');
        const next = { ...cur, locations: { ...cur.locations, [rid]: 'member' }, projection_gen: (cur.projection_gen || 0) + 1 };
        return validateBrand(brandId, next, cur).ok ? next : stop('brand_invalid');
      });
      if (b.stop) return fail(db, op, callId, b.stop);
      if (!(await fresh(db, op, callId, clk, 'member'))) return LOST;
    }
    if (!(await fresh(db, op, callId, clk))) return LOST;
    const id = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
      if (!isObj(cur)) return stop('identity_missing');
      if (cur.version === plan.patch.version && cur.active === true && typeof cur.onboarded_at === 'string') return undefined;   // its own write: every go-live carries the stamp (GL-5)
      return cur.version === ev ? { ...cur, ...P.goLivePatch(cur, plan.patch.active_changed_at, clk()) } : stop('stale_branch');   // the stamp = THIS attempt's clock (GL-6)
    });
    if (id.stop) return fail(db, op, callId, id.stop);
    return (await finish(db, op, callId)) ? { ok: true, rid, state: 'active' } : LOST;
  },

  // ── Sherpa admin: brand activation (off → on; the LEGACY cutover is O3), under the brand lock ──
  // G6 S5a (plan r0 D-6 D-7, r1 §4, r2 §3, r3 §1). inputs { open, expected_gen? }: `open` = the COMPLETE set of branches open after
  // the commit. Only from OFF (an on brand ⇒ brand_already_on). The plan is the evaluator's answer, re-run HERE under the lock
  // (branches/readiness.js): any unmet item ⇒ not_ready with the re-checked items, nothing written. Then, each step verified
  // before the next, every write recognised as this op's own on a resume:
  //   1  close every branch the brand has open that is NOT in `open` (active:false, CAS on the version the evaluator read; the
  //      branch holds no outstanding order — re-read right before its write). A stale version or a new order ABORTS here: the
  //      brand is still off, nothing was opened, branches already closed stay closed (the answer lists them).
  //   2  re-read: no branch outside `open` is active.
  //   3  the brand ON (+ ever_activated, the opened staged → member, founding_rid dropped, projection_gen + 1; CAS on the generation).
  //   4  each `open` branch active:true (CAS on the version read).
  // At no point is the brand on while a branch nobody evaluated is active.
  // THE AUDIT TARGET (r3 §1) = the node of the op's FIRST durable write — the first closed branch's identity, or the brand record
  // when nothing is closed (plan.first). That write's own transaction refuses on a void (audit_voided, nothing written) and
  // otherwise carries the attempt's proof; every later step runs only after it. An attempt whose audit row names another node than
  // the plan's first write is refused `stale` before anything is written. A JOINING attempt (a retry that takes the op over) puts
  // its proof on the same node, or is refused there and leaves the op for a resume.
  async activate_brand(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const now = op.at;
    const open = Array.isArray(op.inputs && op.inputs.open) ? op.inputs.open : [];   // RTDB stores an empty list as nothing
    const expectedGen = op.inputs && Number.isSafeInteger(op.inputs.expected_gen) ? op.inputs.expected_gen : null;
    const bound = await boundOf(db, ctx, op);   // a caller with no participant: the bound attempt's durable settlement (S2)
    const proof = boundProof(ctx, op, bound);
    if (!(await fresh(db, op, callId, clk))) return LOST;
    let plan = op.plan;
    // the first target (plan.first) as the plan saw it: the first closed branch's identity at its seen version, or the brand at plan.gen
    const untouched = async () => {
      if (op.step === 'brand_on') return false;
      const target = typeof plan.first === 'string' ? plan.first : `brands/${brandId}`;
      const cur = await val(db, target);
      if (target === `brands/${brandId}`) return isObj(cur) && (cur.projection_gen || 0) === plan.gen;
      return isObj(cur) && cur.version === (plan.seen || {})[target.split('/')[1]];
    };
    const resumedBeforeEffect = beforeFirstEffect(plan, isObj(plan) && plan.admit === 'done' ? await untouched() : false);   // evaluated again, at the RESUME's time (see beforeFirstEffect)
    if (!plan || resumedBeforeEffect) {
      if (!ctx.live) return fail(db, op, callId, 'interrupted');
      const io = ioOf(db, ctx.readers || {});
      const e = resumedBeforeEffect ? await READY.evaluateReadiness(io, { brandId, open, now: clk() }) : await READY.evaluateReadiness(io, { brandId, open, now });
      if (!e.ok) return fail(db, op, callId, e.error, e.extra || {});
      if (expectedGen !== null && e.generation !== expectedGen) return fail(db, op, callId, 'stale');
      if (!e.ready) return fail(db, op, callId, 'not_ready', { branches: e.branches, closing: e.closing });
      if (typeof ctx.proofTarget === 'string' && ctx.proofTarget !== e.first) return fail(db, op, callId, 'stale');   // the attempt's audit row names another node
      plan = { seen: e.seen, gen: e.generation, close: e.closes, first: e.first, admit: admitOf(plan) };   // gen + first keep the plan non-empty — RTDB drops an empty list / map
      if (!(await fresh(db, op, callId, clk, 'ready', plan))) return LOST;
    }
    const first = typeof plan.first === 'string' ? plan.first : `brands/${brandId}`;   // (a plan an earlier format saved: the brand write was its first)
    if (typeof ctx.proofTarget === 'string' && ctx.proofTarget !== first) return { ok: false, error: 'stale' };   // a joining attempt aimed elsewhere: the op stays for a resume
    const toClose = Array.isArray(plan.close) ? plan.close : [];
    { const refused = await admitOnce(db, op, callId, clk); if (refused) return refused; plan = op.plan; }   // B5: before the first effect write
    // inside the FIRST target's transaction: a reason to refuse this attempt, or null. `ownIn` = the op's write is already there.
    const refusedAt = (node, ownIn) => ((proof && proof.state(node) === 'void') || (bound === 'refused' && !ownIn) ? 'audit_voided' : null);
    const stamped = (next, node, revs) => (proof && proof.state(node) !== 'proved' ? proof.stamp(next, node, revs) : next);
    let joined = false;   // refused over a first write that is ALREADY in (an earlier attempt's): the op is never released half-way
    const closed = [];
    if (op.step !== 'brand_on') {
      for (const rid of toClose) {
        const isFirst = first === `restaurants/${rid}/identity`; const seen = (plan.seen || {})[rid];
        const ownClose = (cur) => isObj(cur) && cur.active === false && cur.version === seen + 1 && cur.active_changed_at === now;
        if (!ownClose(await val(db, `restaurants/${rid}/identity`)) && (await liveOrders(db, rid)).length) {
          return fail(db, op, callId, 'not_ready', { closing: [{ rid, key: 'closing', ok: false, fix_hint: 'branch_has_live_orders' }], ...(closed.length ? { closed } : {}) });
        }
        if (!(await fresh(db, op, callId, clk))) return LOST;
        const w = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
          joined = false;
          const own = ownClose(cur);
          if (isFirst) { const why = refusedAt(cur, own); if (why) { joined = own; return stop(why); } }
          if (!isObj(cur) || !Number.isFinite(cur.version)) return stop('identity_invalid');
          const revs = { prior_rev: seen, new_rev: seen + 1 };
          if (own) return isFirst && proof && proof.state(cur) !== 'proved' ? stamped({ ...cur }, cur, revs) : undefined;   // this op's own write (resumed)
          if (cur.version !== seen) return stop('stale_branch');
          const next = { ...cur, active: false, active_changed_at: now, version: cur.version + 1 };
          return isFirst ? stamped(next, cur, revs) : next;
        });
        if (w.stop === 'audit_voided' && joined) return { ok: false, error: 'audit_voided' };
        if (w.stop) return fail(db, op, callId, w.stop, w.stop === 'audit_voided' ? {} : { rid, ...(closed.length ? { closed } : {}) });
        closed.push(rid);
      }
      // (No re-check that «nothing outside `open` is active»: the brand lock already closes it — every writer that makes a branch
      // active is an op under this same lock, and each branch that was active when the plan was made is closed above on its version.)
      // 3: committed only on the projection_gen observed under the lock — or recognised as this op's own completed write — so a
      // stale activation can never undo a later deactivation (stale_brand)
      const brandFirst = first === `brands/${brandId}`;
      if (!(await fresh(db, op, callId, clk))) return LOST;   // renew-and-verify right before the write
      const b = await txn(db, `brands/${brandId}`, (cur, stop) => {
        joined = false;
        if (!isObj(cur)) return stop('brand_not_found');
        const g = cur.projection_gen || 0; const on = isObj(cur.activation) && cur.activation.state === 'on';
        const done = g === plan.gen + 1 && on && open.every((rid) => isObj(cur.locations) && cur.locations[rid] === 'member');
        if (brandFirst) { const why = refusedAt(cur, done); if (why) { joined = done; return stop(why); } }
        if (isObj(cur.activation) && cur.activation.state === 'legacy') return stop('legacy_cutover_is_o3');
        const revs = { prior_rev: plan.gen, new_rev: plan.gen + 1 };
        if (done) return brandFirst && proof && proof.state(cur) !== 'proved' ? stamped({ ...cur }, cur, revs) : undefined;
        if (g !== plan.gen) return stop('stale_brand');
        if (on) return stop('brand_already_on');
        const next = { ...cur, locations: { ...cur.locations }, activation: { state: 'on', since: now }, ever_activated: true, projection_gen: g + 1 };
        delete next.founding_rid;   // the first activation ends «primera sucursal»
        for (const rid of open) {
          if (next.locations[rid] === 'staged') next.locations[rid] = 'member'; else if (next.locations[rid] !== 'member') return stop('not_staged');
        }
        if (!validateBrand(brandId, next, cur).ok) return stop('brand_invalid');
        return brandFirst ? stamped(next, cur, revs) : next;
      });
      if (b.stop === 'audit_voided' && joined) return { ok: false, error: 'audit_voided' };
      if (b.stop) return fail(db, op, callId, b.stop, b.stop !== 'audit_voided' && closed.length ? { closed } : {});
      if (!(await fresh(db, op, callId, clk, 'brand_on'))) return LOST;
    } else if (proof) {
      // a joining attempt, the brand already on: its proof goes on the SAME first target, or it is refused there
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const w = await txn(db, first, (cur, stop) => {
        if (proof.state(cur) === 'void') return stop('audit_voided');
        const at = first === `brands/${brandId}` ? plan.gen : (plan.seen || {})[first.split('/')[1]];
        return isObj(cur) && proof.state(cur) !== 'proved' ? proof.stamp({ ...cur }, cur, { prior_rev: at, new_rev: at + 1 }) : undefined;
      });
      if (w.stop) return { ok: false, error: w.stop };   // the op stays for a resume
    }
    // 4: open the chosen branches
    for (const rid of open) {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const id = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
        if (!isObj(cur) || !Number.isFinite(cur.version)) return stop('identity_invalid');
        const seen = (plan.seen || {})[rid];
        if (cur.active === true && cur.version === seen + 1 && cur.active_changed_at === now) return undefined;   // this op's own write (resumed)
        if (cur.version !== seen) return stop('stale_branch');
        if (cur.active === true) return undefined;
        return { ...cur, ...P.goLivePatch(cur, now, clk()) };   // merit delta 12-07: THE go-live builder (onboarded_at create-once, with active; stamped by THIS attempt's clock, GL-6)
      });
      if (id.stop) return fail(db, op, callId, id.stop, { rid });
    }
    if (!(await finish(db, op, callId))) return LOST;
    return toClose.length ? { ok: true, opened: open, closed: toClose } : { ok: true, opened: open };
  },

  // ── Sherpa admin: brand deactivation (on → off), under the brand lock like every lifecycle op (Codex r3 #2) ──
  // G6 S5a: inputs { expected_gen? } (the generation the admin's screen read ⇒ `stale`). ONE write, on the brand record — the op's
  // audit target (r3 §1): a void there ⇒ audit_voided, nothing written; otherwise the state + this attempt's proof. Its branches
  // keep their own `active`: a later activation closes the ones it does not open.
  async deactivate_brand(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const now = op.at;
    const expectedGen = op.inputs && Number.isSafeInteger(op.inputs.expected_gen) ? op.inputs.expected_gen : null;
    const bound = await boundOf(db, ctx, op);
    const proof = boundProof(ctx, op, bound);
    if (!(await fresh(db, op, callId, clk))) return LOST;
    let plan = op.plan;
    if (!plan) {
      const brand = await val(db, `brands/${brandId}`);
      if (!isObj(brand)) return fail(db, op, callId, 'brand_not_found');
      if (expectedGen !== null && (brand.projection_gen || 0) !== expectedGen) return fail(db, op, callId, 'stale');
      if (!(isObj(brand.activation) && brand.activation.state === 'on')) return fail(db, op, callId, 'not_on');
      plan = { gen: brand.projection_gen || 0 };
      if (!(await fresh(db, op, callId, clk, 'planned', plan))) return LOST;
    }
    let joined = false;
    if (!(await fresh(db, op, callId, clk))) return LOST;
    const b = await txn(db, `brands/${brandId}`, (cur, stop) => {
      joined = false;
      if (!isObj(cur)) return stop('brand_not_found');
      const g = cur.projection_gen || 0;
      // only this op's own completed write is accepted; anything else changed the brand meanwhile
      const own = g === plan.gen + 1 && isObj(cur.activation) && cur.activation.state === 'off' && cur.activation.since === now;
      if ((proof && proof.state(cur) === 'void') || (bound === 'refused' && !own)) { joined = own; return stop('audit_voided'); }
      const revs = { prior_rev: plan.gen, new_rev: plan.gen + 1 };
      if (own) return proof && proof.state(cur) !== 'proved' ? proof.stamp({ ...cur }, cur, revs) : undefined;
      if (g !== plan.gen) return stop('stale_brand');
      if (!(isObj(cur.activation) && cur.activation.state === 'on')) return stop('not_on');
      const next = { ...cur, activation: { state: 'off', since: now }, projection_gen: g + 1 };
      if (!validateBrand(brandId, next, cur).ok) return stop('brand_invalid');
      return proof ? proof.stamp(next, cur, revs) : next;
    });
    if (b.stop === 'audit_voided' && joined) return { ok: false, error: 'audit_voided' };   // the op stays for a resume
    if (b.stop) return fail(db, op, callId, b.stop);
    return (await finish(db, op, callId)) ? { ok: true } : LOST;
  },

  // ── Sherpa admin: DELETE A BRAND THAT NEVER OPENED (B13 S5b; plan r1 §3, r2 §1 §2 §6, r3 §2; delta + advisor 12-17), under the brand lock ──
  // The ONE way a brand goes (delete_draft no longer closes one). inputs { expected_gen?, op_id? }. What lives outside this module —
  // the catalog (Firestore), the roster, the devices' Auth users, the public listing, the config source — is reached through
  // ctx.fx (branches/brand-delete-effects.js): each effect is idempotent and, like every write here, runs right after fresh().
  //   start      EVERY refusal the lock freezes, decided before anything is written: no brand, a stale generation, ever activated
  //              (or on), a legacy brand, a member location, an open branch, ANY order of one of its rids, a rid that is not this
  //              brand's — and a first, advisory look at the catalog (a published menu ⇒ not_a_draft).
  //   planned    brands/{b}.closing = { op_id, at } (CAS on the generation): the shared admin path and pairing refuse a closing brand.
  //   closing    THE DECISION — ONE catalog transaction: a menu was published ⇒ `closing` is undone, not_a_draft, nothing else was
  //              touched; otherwise the catalog is closed for good. From here nothing can refuse: the op only moves forward.
  //   catalog    the roster's permanent tombstone (one transaction), then its cleanup (the members' index, the invites).
  //   roster     the devices of every rid revoked; the public listing's tombstone, verified.
  //   projection per rid: the config source, then restaurants/{rid} reduced to its draft count (+ 1: a stalled creator of a draft
  //              there is refused by it), the reservation; the integrity node; every op-id mapping rewritten { retired: true } and
  //              the create receipt marked superseded (a replay of the create answers id_retired).
  //   cleaned    the brand record, only while it still carries THIS op's `closing` — the name is free from this write.
  //   brand_removed  the rids' claims and the brand's claim RETIRED (never released: no later brand or branch lands on them), then
  //              the delete's own receipt result.
  // A resume with no effects (a caller that cannot reach the other stores) writes nothing and leaves the op where it is.
  async delete_brand(db, op, callId, clk, ctx = {}) {
    const brandId = op.brand_id; const at = op.at; const fx = ctx.fx;
    const expectedGen = op.inputs && Number.isSafeInteger(op.inputs.expected_gen) ? op.inputs.expected_gen : null;
    const opId = op.inputs && typeof op.inputs.op_id === 'string' ? op.inputs.op_id : null;
    if (!isObj(fx)) return { ok: false, error: 'interrupted' };
    if (!(await fresh(db, op, callId, clk))) return LOST;
    let plan = op.plan;
    if (!plan) {
      const brand = await val(db, `brands/${brandId}`);
      if (!isObj(brand)) return fail(db, op, callId, 'brand_not_found');
      if (expectedGen !== null && expectedGen !== (brand.projection_gen || 0)) return fail(db, op, callId, 'stale');
      const state = isObj(brand.activation) ? brand.activation.state : null;
      if (brand.ever_activated === true || state === 'on') return fail(db, op, callId, 'ever_activated');
      const locs = isObj(brand.locations) ? brand.locations : {};
      if (state !== 'off' || Object.values(locs).some((s) => s !== 'staged')) return fail(db, op, callId, 'not_a_draft');
      const maps = keyedMap(await val(db, `branch_op_ids/${brandId}`));
      const all = new Set(Object.keys(locs));
      for (const m of Object.values(maps)) if (isObj(m) && typeof m.rid === 'string') all.add(m.rid);
      const rids = {};
      for (const rid of [...all].sort()) {
        const node = await val(db, `restaurants/${rid}`);
        const [d, idn] = [isObj(node) ? node.draft : null, isObj(node) ? node.identity : null];
        if ((d != null && !(isObj(d) && d.brand_id === brandId)) || (idn != null && !(isObj(idn) && idn.brand_id === brandId))) return fail(db, op, callId, 'membership_conflict');
        if ((isObj(idn) && idn.active === true) || (await anyOrders(db, rid))) return fail(db, op, callId, 'not_a_draft');
        const [claim, res] = [await val(db, CLAIMS.claimPath(rid)), await val(db, `rid_reservations/${rid}`)];
        rids[rid] = { seen: true,
          ...(isObj(claim) && claim.kind === 'location' && claim.brand_id === brandId && !CLAIMS.isRetired(claim) ? { claim } : {}),
          ...(isObj(res) && res.brand_id === brandId ? { res } : {}) };
      }
      if (await fx.catalogPublished(brandId)) return fail(db, op, callId, 'not_a_draft');
      const bc = await val(db, CLAIMS.claimPath(brandId));
      plan = { gen: brand.projection_gen || 0, brand_hash: hashOf(brand), rids, maps: Object.keys(maps).sort(),
        ...(isObj(bc) && bc.kind === 'brand' && bc.brand_id === brandId && !CLAIMS.isRetired(bc) ? { brand_claim: bc } : {}) };
      if (!(await fresh(db, op, callId, clk, 'planned', plan))) return LOST;
    }
    const mine = (cur) => isObj(cur) && isObj(cur.closing) && cur.closing.op_id === op.op_id;
    const ridList = Object.keys(isObj(plan.rids) ? plan.rids : {}).sort();
    // the branches' device registries are SHUT before the brand is flagged closing, and reopened (after the flag is gone) on every
    // refusal from here on: «closing set ⇒ every registry shut» holds at every instant, across a crash too (owner 2026-12-17,
    // Codex #926). A pairing commits against the registry in its own transaction (merchant/merchant-devices.js).
    const reopen = async () => {
      for (const rid of ridList) {
        if (!(await fresh(db, op, callId, clk))) return false;
        await fx.openDevices(rid);
      }
      return true;
    };
    if (op.step === 'planned') {
      for (const rid of ridList) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await fx.closeDevices(rid);
      }
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const b = await txn(db, `brands/${brandId}`, (cur, stop) => {
        if (!isObj(cur)) return stop('brand_not_found');
        if (mine(cur)) return undefined;   // this op's own earlier write
        if (hashOf(cur) !== plan.brand_hash) return stop('brand_changed');   // changed by ANY writer since it was observed (its generation included): kept, nothing deleted
        const next = { ...cur, closing: { op_id: op.op_id, at }, projection_gen: plan.gen + 1 };
        return validateBrand(brandId, next, cur).ok ? next : stop('brand_invalid');
      });
      if (b.stop) return (await reopen()) ? fail(db, op, callId, b.stop) : LOST;
      if (!(await fresh(db, op, callId, clk, 'closing'))) return LOST;
    }
    if (op.step === 'closing') {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const decided = await fx.closeCatalog(brandId, at);
      if (decided !== 'closed') {
        // a menu was published before the catalog could be closed: all this op wrote is its `closing` flag and the shut registries —
        // undone here, the flag first
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `brands/${brandId}`, (cur) => { if (!mine(cur)) return undefined; const next = { ...cur, projection_gen: (cur.projection_gen || 0) + 1 }; delete next.closing; return next; });
        return (await reopen()) ? fail(db, op, callId, 'not_a_draft') : LOST;
      }
      if (!(await fresh(db, op, callId, clk, 'catalog'))) return LOST;
    }
    if (op.step === 'catalog') {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      await fx.closeRoster(brandId, at);
      if (!(await fresh(db, op, callId, clk))) return LOST;
      await fx.settleRoster(brandId);
      if (!(await fresh(db, op, callId, clk, 'roster'))) return LOST;
    }
    if (op.step === 'roster') {
      for (const rid of ridList) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await fx.revokeDevices(rid, at);
      }
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const stands = await fx.tombstoneProjection(brandId, plan.gen + 2);
      if (stands !== true) return { ok: false, error: 'projection_unverified' };   // the op stays for a resume: the brand is not removed before its listing is
      if (!(await fresh(db, op, callId, clk, 'projection'))) return LOST;
    }
    if (op.step === 'projection') {
      for (const rid of ridList) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await fx.removeConfig(rid);
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `restaurants/${rid}`, (cur) => (isObj(cur) && !retiredBranch(cur) ? { draft_seq: (cur.draft_seq || 0) + 1, handhelds: { _closed: true } } : undefined));   // what is left of a deleted branch: its draft counter and its shut device registry
        if (!plan.rids[rid].res) continue;
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await removeIfSame(db, `rid_reservations/${rid}`, plan.rids[rid].res);
      }
      if (!(await fresh(db, op, callId, clk))) return LOST;
      await removeOwned(db, `catalog_integrity/${brandId}`, () => true);
      for (const k of Array.isArray(plan.maps) ? plan.maps : []) {
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `branch_op_ids/${brandId}/${k}`, (cur) => (cur == null || (isObj(cur) && cur.retired === true && Object.keys(cur).length === 1) ? undefined : { retired: true }));
        if (!(await fresh(db, op, callId, clk))) return LOST;
        await txn(db, `admin_ops/${k}`, (cur) => (isObj(cur) && cur.kind === 'create_brand' && cur.brand_id === brandId && cur.superseded_by_delete !== true ? { ...cur, superseded_by_delete: true } : undefined));
      }
      if (!(await fresh(db, op, callId, clk, 'cleaned'))) return LOST;
    }
    if (op.step === 'cleaned') {
      if (!(await fresh(db, op, callId, clk))) return LOST;
      const b = await txn(db, `brands/${brandId}`, (cur, stop) => (cur == null ? undefined : (mine(cur) ? null : stop('brand_changed'))));
      if (b.stop) return { ok: false, error: b.stop };   // never expected (the record is this op's since `closing`): the op stays for a person
      if (!(await fresh(db, op, callId, clk, 'brand_removed'))) return LOST;
    }
    for (const [id, held] of [...ridList.map((rid) => [rid, plan.rids[rid].claim]), [brandId, plan.brand_claim]]) {
      if (!held) continue;
      if (!(await fresh(db, op, callId, clk))) return LOST;
      await CLAIMS.retireClaim(db, id, held, at);
    }
    const result = { ok: true, brand_id: brandId };
    if (opId) {
      // the result, and WITH it the audit proof of the attempt that writes it (ctx.resultProof, a Sherpa-admin call only): a delete
      // reads «committed» in the audit only once it has really finished. An attempt the sweep already voided writes neither
      // (the op stays for a resume, which finishes with its own proof).
      const rp = ctx && ctx.resultProof ? ctx.resultProof : null; let voided = false;
      if (!(await fresh(db, op, callId, clk))) return LOST;
      await txn(db, `admin_ops/${opId}`, (cur) => {
        if (!(isObj(cur) && cur.kind === 'delete_brand' && cur.brand_id === brandId && cur.result === undefined)) return undefined;
        if (rp && rp.state(cur) === 'void') { voided = true; return undefined; }
        return rp ? rp.stamp({ ...cur, result, proof_key: rp.key }, cur, { prior_rev: plan.gen, new_rev: null }) : { ...cur, result };   // proof_key: the permanent mark of who owns the completion (the proof itself is pruned later)
      });
      if (voided) return { ok: false, error: 'audit_voided' };
    }
    return (await finish(db, op, callId)) ? result : LOST;
  },
};

// ── public writers (each one lifecycle op under its brand's lock) ─────────────────────────────────────────────────────────────

function draftInputs(input, opId) {
  const errors = P.draftErrors(input);
  if (errors.length) return { error: { ok: false, error: 'bad_draft', errors } };
  if (typeof opId !== 'string' || !OP_ID_RE.test(opId)) return { error: { ok: false, error: 'bad_op_id' } };
  const draft = {}; for (const k of DRAFT_KEYS) draft[k] = input[k];
  return { draft };
}
async function createDraft(db, { input, opId, callerUid, now, callId = newCallId('create'), clock }) {
  const v = draftInputs(input, opId);
  if (v.error) return v.error;
  return runOp(db, v.draft.brand_id, { kind: 'create_draft', inputs: { draft: v.draft, op_id: opId, brand_name: null, caller_uid: callerUid }, at: now }, callId, now, clock, { live: true });
}
// Sherpa admin (advisor ruling): a NEW brand is seeded TOGETHER with its first draft branch — ONE payload-bound op (the same
// mapping / name-check / persisted-candidate / reservation steps), then ONE create-only brand transaction {name, active, locations:
// {rid:'staged'}, activation off, projection_gen 1}, then the draft. The brand is never empty; a re-run resumes.
async function createBrandWithDraft(db, { brandId, brandName, input, opId, callerUid, now, callId = newCallId('create'), clock }) {
  if (!validBrandName(brandName)) return { ok: false, error: 'bad_brand_name' };
  const v = draftInputs({ ...(isObj(input) ? input : {}), brand_id: brandId }, opId);
  if (v.error) return v.error;
  return runOp(db, brandId, { kind: 'create_draft', inputs: { draft: v.draft, op_id: opId, brand_name: brandName, caller_uid: callerUid }, at: now }, callId, now, clock, { live: true });
}

// abandoned-draft cleanup (resumable)
async function deleteBranchDraft(db, { rid, brandId, now = Date.now(), callId = newCallId('delete'), clock, bind = false, token }) {
  const inputs = bind === true ? { rid, bind: true, ...(typeof token === 'string' ? { token } : {}) } : { rid };
  return runOp(db, brandId, { kind: 'delete_draft', inputs, at: now }, callId, now, clock, { live: true });
}

// Sherpa admin: materialize a draft with its location (§4)
// `token` (G6 S2 D-5) = the draft token the caller read (P.draftToken): REQUIRED — a call with none is refused, the CLI passes the
// one its `status` printed. `proof` = a Sherpa-admin call's audit participant (admin/audit.js proofFor); the CLI passes none.
async function materializeBranch(db, { rid, location, token, now, callId = newCallId('materialize'), clock, proof }) {   // O1b: default like its siblings (emulator: an undefined op_id)
  if (typeof token !== 'string' || !token) return { ok: false, error: 'token_required' };
  const brandId = await brandOfRid(db, rid);
  if (!brandId) return { ok: false, error: 'not_a_draft' };
  return runOp(db, brandId, { kind: 'materialize', inputs: { rid, location, ...(typeof token === 'string' ? { token } : {}) }, at: now }, callId, now, clock, { live: true, proof });
}

// finish an interrupted op from its durable record (any later call, or the admin `resume <brand|rid>`)
// G6 S3 D-9 — the rename receipt. `opId` is the CLIENT's op id: admin_ops/{opId} is payload-bound (the same id with another
// request ⇒ op_conflict) and RETAINED with the outcome, so a retry after a lost reply returns that outcome — never `stale`.
// A refused op leaves no receipt (a retry is evaluated afresh); one left for a resume keeps it.
async function receiptedOp(db, brandId, kind, inputs, { opId, now, callId, clock, proof }) {
  const hash = hashOf(inputs);
  const rc = await txn(db, `admin_ops/${opId}`, (cur, stop) => (cur == null ? { kind, brand_id: brandId, payload_hash: hash, at: now } : (isObj(cur) && cur.payload_hash === hash && cur.kind === kind && cur.brand_id === brandId ? undefined : stop('op_conflict'))));   // bound to the request AND to its kind + target (Codex #702 P2-4)
  if (rc.stop) return { ok: false, error: rc.stop };
  if (isObj(rc.value) && isObj(rc.value.result)) return { ...rc.value.result, replayed: true };
  const r = await runOp(db, brandId, { kind, inputs, at: now }, callId, now, clock, { live: true, proof });
  if (r.ok !== true && !['lease_lost', 'brand_busy', 'audit_voided'].includes(r.error)) await removeOwned(db, `admin_ops/${opId}`, (v) => isObj(v) && v.payload_hash === hash && v.result === undefined);
  return r;
}
// Codex #823 P2 — a COMPLETED receipt answers first, before any live-node or routing check: the same request (its kind, its
// payload — which names the rid — and, for a brand, the brand) gets the stored outcome even when its target has since been
// deleted. Read-only. Anything else (no receipt, another request, an op still in flight) ⇒ null: the normal path decides.
async function completedReceipt(db, opId, kind, inputs, brandId) {
  const cur = await val(db, `admin_ops/${opId}`);
  if (!isObj(cur) || cur.kind !== kind || cur.payload_hash !== hashOf(inputs) || !isObj(cur.result) || cur.result.ok !== true) return null;
  if (brandId !== undefined && cur.brand_id !== brandId) return null;
  return { ...cur.result, replayed: true };
}
const RENAME_INPUTS = {
  rename_branch: ({ rid, name, expectedVersion, opId }) => ({ rid, name, expected_version: expectedVersion, op_id: opId }),
  rename_draft: ({ rid, name, token, opId }) => ({ rid, name, token, op_id: opId }),
  rename_brand: ({ name, expectedGen, opId }) => ({ name, expected_gen: expectedGen, op_id: opId }),
};
// did this exact rename request already complete? (the endpoint asks before its «does the target exist» check)
async function completedRename(db, kind, args) {
  if (!(typeof args.opId === 'string' && OP_ID_RE.test(args.opId))) return null;
  // one explicit call per kind (no computed call: the RTDB gate resolves every edge on this path)
  if (kind === 'rename_branch') return completedReceipt(db, args.opId, kind, RENAME_INPUTS.rename_branch(args), undefined);
  if (kind === 'rename_draft') return completedReceipt(db, args.opId, kind, RENAME_INPUTS.rename_draft(args), undefined);
  if (kind === 'rename_brand') return completedReceipt(db, args.opId, kind, RENAME_INPUTS.rename_brand(args), args.brandId);
  return null;
}
// rename a materialized branch (its identity's location_name)
async function renameBranch(db, { rid, name, expectedVersion, opId, now, callId = newCallId('rename'), clock, proof }) {
  if (!(typeof opId === 'string' && OP_ID_RE.test(opId))) return { ok: false, error: 'bad_op_id' };
  if (!P.isBranchName(name)) return { ok: false, error: 'bad_name' };
  if (!(Number.isSafeInteger(expectedVersion) && expectedVersion >= 1)) return { ok: false, error: 'stale_branch' };
  const done = await completedRename(db, 'rename_branch', { rid, name, expectedVersion, opId }); if (done) return done;
  const brandId = await val(db, `restaurants/${rid}/identity/brand_id`);
  if (typeof brandId !== 'string' || !brandId) return { ok: false, error: 'not_a_branch' };
  return receiptedOp(db, brandId, 'rename_branch', RENAME_INPUTS.rename_branch({ rid, name, expectedVersion, opId }), { opId, now, callId, clock, proof });
}
// G6-b: rename a DRAFT (its draft's location_name), bound to the draft token the caller read. Routed by the rid's brand whatever
// the rid is NOW, so a retry of a completed rename still finds its receipt after the draft materialized.
async function renameDraft(db, { rid, name, token, opId, now, callId = newCallId('rename'), clock, proof }) {
  if (!(typeof opId === 'string' && OP_ID_RE.test(opId))) return { ok: false, error: 'bad_op_id' };
  if (!P.isBranchName(name)) return { ok: false, error: 'bad_name' };
  if (typeof token !== 'string' || !token) return { ok: false, error: 'stale_branch' };
  const done = await completedRename(db, 'rename_draft', { rid, name, token, opId }); if (done) return done;
  const brandId = await brandOfRid(db, rid);
  if (!brandId) return { ok: false, error: 'not_a_draft' };
  return receiptedOp(db, brandId, 'rename_draft', RENAME_INPUTS.rename_draft({ rid, name, token, opId }), { opId, now, callId, clock, proof });
}
// rename a brand (the name is checked against the actual brands inside the step's one transaction on `brands`)
async function renameBrand(db, { brandId, name, expectedGen, opId, now, callId = newCallId('rename'), clock, proof }) {
  if (!(typeof opId === 'string' && OP_ID_RE.test(opId))) return { ok: false, error: 'bad_op_id' };
  if (!validBrandName(name)) return { ok: false, error: 'bad_name' };
  if (!(Number.isSafeInteger(expectedGen) && expectedGen >= 0)) return { ok: false, error: 'stale' };
  const done = await completedRename(db, 'rename_brand', { brandId, name, expectedGen, opId }); if (done) return done;
  if (!isObj(await val(db, `brands/${brandId}`))) return { ok: false, error: 'brand_not_found' };
  return receiptedOp(db, brandId, 'rename_brand', RENAME_INPUTS.rename_brand({ name, expectedGen, opId }), { opId, now, callId, clock, proof });
}

async function resumeBranchOp(db, { brandId, rid, now, callId, clock, fx }) {
  const b = brandId || (rid ? await brandOfRid(db, rid) : null);
  if (!b) return { ok: false, error: 'no_op' };
  return runOp(db, b, { kind: null, inputs: null }, callId, now, clock, { live: false, ...(isObj(fx) ? { fx } : {}) });   // fx (B13 S5b): what a delete_brand resume needs
}
// the brand whose lock record an admin `resume <id>` means: the id itself (a brand) or a rid's brand
async function opBrandOf(db, id) {
  if ((await val(db, lockPath(id))) != null) return id;
  const b = await brandOfRid(db, id);
  return b && (await val(db, lockPath(b))) != null ? b : null;
}

// ── single-node identity CAS writes ──────────────────────────────────────────────────────────────────────────────────────────

const refusal = (errors) => (errors.length === 1 && errors[0] === 'stale_branch' ? { ok: false, error: 'stale_branch' } : { ok: false, error: 'refused', errors });

async function casIdentity(db, rid, expectedVersion, patch, proof = null) {
  const r = await txn(db, `restaurants/${rid}/identity`, (cur, stop) => {
    if (proof && proof.state(cur) === 'void') return stop('audit_voided');
    if (!isObj(cur) || cur.version !== expectedVersion) return stop('stale_branch');
    const next = { ...cur };
    for (const [k, v] of Object.entries(patch)) { if (v === null) delete next[k]; else next[k] = v; }
    return proof ? proof.stamp(next, cur, { prior_rev: expectedVersion, new_rev: patch.version }) : next;
  });
  return r.stop ? { ok: false, error: r.stop } : { ok: true, version: patch.version };
}

// O1b T3 / T3c — the portal PROFILE writer (E7). A name change is refused (rename_cli_only, plan r3). An INTEGER token edits the
// identity (staged / member) by one unlocked version CAS; a STRING token edits a draft under the brand lock (edit_draft). The token's
// lifecycle must match the rid's: a draft token against an identity (materialized since) or an integer against a draft → stale.
async function updateBranchProfile(db, { rid, patch, expected, now, callId = newCallId('edit'), clock }) {
  if (isObj(patch) && Object.prototype.hasOwnProperty.call(patch, 'location_name')) return { ok: false, error: 'rename_cli_only' };
  if (typeof expected === 'string') {
    const brandId = await brandOfRid(db, rid);   // a draft materialized since → its identity's brand; edit_draft answers stale_branch under the lock
    if (!brandId) return { ok: false, error: 'not_a_draft' };
    return runOp(db, brandId, { kind: 'edit_draft', inputs: { rid, patch: isObj(patch) ? patch : {}, token: expected }, at: now }, callId, now, clock, { live: true });
  }
  if (!Number.isSafeInteger(expected) || expected < 0) return { ok: false, error: 'bad_version' };
  const w = await writeIdentityProfile(db, { rid, patch, expectedVersion: expected });
  if (w.why === 'write') return { ok: true, lifecycle: 'identity', version: w.current.version };
  if (w.why === 'missing' || w.why === 'malformed') return { ok: false, error: (await val(db, `restaurants/${rid}/draft`)) != null ? 'stale_branch' : 'not_a_branch' };
  return { ok: false, error: w.error };
}

// B7 r1 §1 — the ONE writer of a merchant PROFILE edit on an identity (phone / hours / prep_default_min), behind the portal's E2
// (prep) and E7. Validation, the version comparison AND the no-op decision all happen INSIDE the identity transaction, on the value
// the transaction itself read; the reply carries that transaction's own snapshot — so a concurrent edit is always answered stale
// with the winner's record, never «noop» from an earlier read. Every other child is carried through from `cur` exactly as read.
//   precheck(cur) → a reason string to refuse before the version is compared (E2: its routing / version-range guards), or null
//   → { why: 'write' | 'noop' | 'stale' | 'missing' | 'malformed' | 'refused' | <precheck reason>, error, current, prior }
//     `current` = the identity after the transaction (null when absent); `prior` = the record a committed write replaced
async function writeIdentityProfile(db, { rid, patch, expectedVersion, precheck }) {
  let why = null; let error = null; let prior = null;
  const tx = await db.ref(`restaurants/${rid}/identity`).transaction((cur) => {
    why = null; error = null; prior = null;
    if (cur === null) { why = 'missing'; return null; }   // null-first safe: an existing node makes the server re-run us
    if (!isObj(cur)) { why = 'malformed'; return undefined; }
    const pre = typeof precheck === 'function' ? precheck(cur) : null;
    if (pre) { why = pre; error = pre; return undefined; }
    const plan = P.planProfilePatch({ current: cur, patch, expectedVersion });
    if (!plan.ok) {
      error = plan.errors[0];
      why = error === 'stale_branch' ? 'stale' : (error === 'noop' ? 'noop' : 'refused');
      return undefined;
    }
    why = 'write'; prior = cur;
    return { ...cur, ...plan.patch };
  }, undefined, false);
  const snap = tx && tx.snapshot;
  const current = snap && snap.exists() ? snap.val() : null;
  if (current === null && why !== 'missing') why = 'missing';   // incl. an absent → absent committed transaction
  if (why === 'write' && !(tx.committed && isObj(current) && current.version === expectedVersion + 1)) { why = 'unverified'; error = 'unverified'; }
  return { why, error, current, prior: why === 'write' ? prior : null };
}

// Sherpa admin: move pin / address (OFF ≥ 10 min, zero live orders) or change the radius
async function setBranchLocation(db, { rid, input, expectedVersion, now, proof }) {
  const identity = await val(db, `restaurants/${rid}/identity`);
  if (!isObj(identity)) return { ok: false, error: 'not_a_branch' };
  const [bounds, live] = [await val(db, 'platform_config/service_bounds'), await liveOrders(db, rid)];
  const plan = P.planSetLocation({ identity, input, bounds, liveOrders: live.length, now, expectedVersion });
  if (!plan.ok) return refusal(plan.errors);
  return casIdentity(db, rid, expectedVersion, plan.patch, proofOf({ proof }));
}

// Sherpa admin, before a legacy brand's cutover: additive branch fields on the legacy branch's own identity
// Under the brand lock like every other writer of a branch name (Codex #705 P1-2; a legacy brand is its own rid) — STEPS.enrich_legacy.
async function enrichLegacyIdentity(db, { rid, input, expectedVersion, now = Date.now(), callId = newCallId('enrich'), clock }) {
  const [identity, brand] = [await val(db, `restaurants/${rid}/identity`), await val(db, `brands/${rid}`)];
  if (!isObj(identity)) return { ok: false, error: 'not_a_branch' };
  const pre = P.planEnrichLegacy({ rid, identity, brand, input, expectedVersion });   // a request that cannot run takes no lock
  if (!pre.ok) return refusal(pre.errors);
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  return runOp(db, rid, { kind: 'enrich_legacy', inputs: { input: given, expected_version: expectedVersion }, at: now }, callId, now, clock);
}

// ── activate (readiness §5, staged → member) / deactivate (consequence counts) ──────────────────────────────────────────────
// readers: { teamCount(rid) → number, menuPublished(brandId) → boolean } — the team store arrives with O1b (membership); an
// absent teamCount reader fails closed (no_owner_or_manager). menuPublished defaults to the brand menu node menus/{brand_id}.

// G6 S5a: gathered by the ONE evaluator (branches/readiness.js branchFacts); this is its legacy shape, for planSetActive
const ioOf = (db, readers) => ({ val: (p) => val(db, p), liveOrders: (rid) => liveOrders(db, rid), unrevoked, readers });
const legacyFacts = (f) => ({ membership: f.membership, brandState: f.brandState, handheldSeen: f.handheldSeen, teamCount: f.teamCount, menuPublished: f.catalog.published });
async function readinessFacts(db, rid, brandId, brand, devices, readers) {
  return legacyFacts(await READY.branchFacts(ioOf(db, readers), { rid, brandId, brand, keys: ['team', 'handheld', 'catalog'], devices }));
}
const unrevoked = (handhelds) => Object.values(isObj(handhelds) ? handhelds : {}).filter((h) => isObj(h) && h.revoked !== true);
async function setBranchActive(db, { rid, active, expectedVersion, now, callId = newCallId('activate'), clock, readers = {} }) {   // O1b: the portal E8 passes none (emulator: an undefined op_id)
  const identity = await val(db, `restaurants/${rid}/identity`);
  if (!isObj(identity)) return { ok: false, error: 'not_a_branch' };
  if (active === true) {
    if (typeof identity.brand_id !== 'string') return { ok: false, error: 'not_a_branch' };
    return runOp(db, identity.brand_id, { kind: 'activate', inputs: { rid, expected_version: expectedVersion }, at: now }, callId, now, clock, { live: true, readers });
  }
  // deactivation: a single-node version CAS (no lifecycle lock) + consequence counts
  const plan = P.planSetActive({ identity, active, facts: {}, now, expectedVersion });
  if (!plan.ok) return { ok: false, error: plan.error };
  const w = await casIdentity(db, rid, expectedVersion, plan.patch);
  if (!w.ok) return w;
  // O1b (Codex build r1 #1): the CAS above COMMITTED — a failed consequence read never turns that into an error; the counts are
  // then unknown (null) and the caller still publishes
  try {
    const devices = unrevoked(await val(db, `restaurants/${rid}/handhelds`));
    const live = await liveOrders(db, rid);
    return { ok: true, state: 'inactive', consequences: { live_orders: live.length, scheduled_bound: live.filter((o) => o.status === 'scheduled').length, devices: devices.length } };
  } catch (_) {
    return { ok: true, state: 'inactive', consequences: null };
  }
}

// ── Sherpa admin: brand activation / deactivation ────────────────────────────────────────────────────────────────────────────
// G6 S5a. readinessPreview = the evaluator's answer, nothing written, no lock (adminGetReadiness; the CLI's dry run).
// activationTarget = the node an activation attempt's audit row must name: the plan's first write of an op already in flight (a
// retry joins it), else what the evaluator would choose now — the first open branch outside `open`, or the brand record.
const readinessPreview = (db, { brandId, open, now, readers = {} }) => READY.evaluateReadiness(ioOf(db, readers), { brandId, open, now });
async function activationTarget(db, brandId, open) {
  const op = await val(db, lockPath(brandId));
  if (isObj(op) && op.kind === 'activate_brand' && isObj(op.plan) && typeof op.plan.first === 'string') return op.plan.first;
  const brand = await val(db, `brands/${brandId}`);
  const locs = isObj(brand) && isObj(brand.locations) ? brand.locations : {};
  for (const rid of Object.keys(locs).filter((x) => (locs[x] === 'staged' || locs[x] === 'member') && !(Array.isArray(open) && open.includes(x))).sort()) {
    if ((await val(db, `restaurants/${rid}/identity/active`)) === true) return `restaurants/${rid}/identity`;
  }
  return `brands/${brandId}`;
}

// `proof` + `proofTarget` = a Sherpa-admin call's audit participant and the node its row names (admin/activation-writes.js); the CLI passes none
async function activateBrand(db, { brandId, open = [], expectedGen, now, readers = {}, checkOnly = false, callId = newCallId('activate'), clock, proof, proofTarget }) {
  if (checkOnly) {   // the CLI's dry run: every check, no write, no lock
    const r = await readinessPreview(db, { brandId, open, now, readers });
    if (!r.ok) return { ok: false, error: r.error, ...(r.extra || {}) };
    return r.ready ? { ok: true, ready: open, closes: r.closes } : { ok: false, error: 'not_ready', branches: r.branches, closing: r.closing };
  }
  const inputs = { open, ...(Number.isSafeInteger(expectedGen) ? { expected_gen: expectedGen } : {}) };
  return runOp(db, brandId, { kind: 'activate_brand', inputs, at: now }, callId, now, clock, { live: true, readers, proof, proofTarget });
}

// B13 S5b — delete a brand that never opened. `fx` = the effects outside this store (branches/brand-delete-effects.js effectsOf);
// `opId` = the admin endpoint's receipt (admin/delete-writes.js), absent for the owner CLI.
async function deleteBrand(db, { brandId, expectedGen, opId, now, callId = newCallId('delete'), clock, fx, resultProof }) {
  if (!isObj(fx)) throw new Error('branch-store: deleteBrand needs its effects');
  const inputs = { ...(Number.isSafeInteger(expectedGen) ? { expected_gen: expectedGen } : {}), ...(typeof opId === 'string' ? { op_id: opId } : {}) };
  return runOp(db, brandId, { kind: 'delete_brand', inputs, at: now }, callId, now, clock, { live: true, fx, ...(resultProof ? { resultProof } : {}) });
}

async function deactivateBrand(db, { brandId, expectedGen, now, callId = newCallId('deactivate'), clock, proof }) {
  return runOp(db, brandId, { kind: 'deactivate_brand', inputs: Number.isSafeInteger(expectedGen) ? { expected_gen: expectedGen } : {}, at: now }, callId, now, clock, { live: true, proof });
}

// projection resync (advisor ruling): a version-only identity bump, so the fenced publish carries an unversioned earlier write
const bumpIdentityVersion = (db, { rid, expectedVersion }) => casIdentity(db, rid, expectedVersion, { version: expectedVersion + 1 });

module.exports = { deleteBrand, brandOfRid, brandNameTaken, renameBranch, renameBrand, validBrandName, readinessFacts, readinessPreview, activationTarget, unrevoked, updateBranchProfile, writeIdentityProfile, createBrandWithDraft, liveOrders, activateBrand, deactivateBrand, bumpIdentityVersion, createDraft, deleteBranchDraft, materializeBranch, resumeBranchOp, setBranchLocation, setBranchActive, enrichLegacyIdentity, LEASE_MS, MARGIN_MS, opBrandOf, brandOfRid, renameDraft, completedRename };
