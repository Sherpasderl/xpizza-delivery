'use strict';
// THE SHERPA-ADMIN AUDIT (G6 S2; PLAN-5f-G6-B13-admin-cores r0 §2, r1 §6, r2 §4, r3 §1) — every admin WRITE attempt ends in exactly
// one record, whichever process finishes it, and a committed change is never unaudited.
//
//   admin_audit_outbox/{key}       the INTENT, written by the wrapper BEFORE the core runs (server-only; indexed on `at`)
//       { actor_uid, op, target: { brand_id?, rid? }, at, month, summary, state: 'intent', store: 'rtdb' | 'firestore', target_path, fence_absent?, mark_settled? }
//   <target>/audit_keys/{key}      the PROOF = { prior_rev, new_rev }, written by the core in the SAME transaction as its change —
//                                  or the VOID = 'void', written by the sweep on that same node only while no proof is there.
//                                  Same node, two transactions: exactly one of them wins.
//                                  (Firestore writers: the document admin_audit_proofs/{key} = { state: 'proof', … } | { state: 'void' },
//                                  written in the writer's own Firestore transaction / created by the sweep's.)
//   admin_audit/{yyyymm}/{key}     the RECORD, create-once: { actor_uid, op, target, at, outcome, prior_rev, new_rev, summary }
//                                  NEVER pruned: the durable settlement a resumed multi-step op consults (audit-proof.js settlementOf)
//                                  outcome = 'committed' | 'refused:<code>'
//   admin_audit_last/{target}      { key, at, op } of the newest COMMITTED record for a brand / a branch («who changed it last»)
//                                  + change: { at, kind } — the newest committed record that CHANGED the restaurant (admin/change-kinds.js:
//                                  a sent mark or a plain resend is a record, not a change). Its own field: key / at / op mean what they did.
//   admin_audit_done/{key}         { at, done_at, store, target_path } — what the sweep prunes 24 h after done_at, the time the
//                                  RECORD was written (never the intent's: a record finished late keeps its proof a full day)
//
// The wrapper (admin/endpoint.js): openIntent → core → closeIntent. A core that ANSWERED decided its own outcome (it is the process
// that would have committed). A core that THREW, or a process that died, leaves the row to the sweep:
//   sweep (rows older than SWEEP_AFTER_MS): one transaction on the target — a proof there ⇒ `committed`, with the original actor,
//   time, month and summary; none ⇒ it writes the void (so that attempt can never commit: the writer's transaction refuses
//   `audit_voided` on a void) and only THEN records `refused:not_committed`.
//   A target that does not exist cannot take a void. Three cases, all closed (Codex #636 P2-4, #643 P2):
//   · the PROJECTION node (adminPublishConfig — whose proof the generator stamps inside its own projection transaction): the row
//     says `fence_absent`, so on an absent node the sweep writes the void as the node's only content. Every reader of the
//     projection treats audit bookkeeping alone as «no projection» (platform-config/projection.js hasProjection); the prune removes
//     a node that held nothing else.
//   · an IDENTITY target (adminSetLocation): the op's spec declares `present` — the wrapper refuses 404 BEFORE the intent unless
//     the identity exists. No writer deletes an identity, so every attempt that has an intent has a node its void can land on.
//   · a restaurants/{rid} target (adminMaterialize): the writer requires the draft with the caller's token, and a draft's token
//     carries a random incarnation — a node that went away cannot come back in the state the paused attempt expects.
// `summary` is built by a per-op allowlist function from the PARSED arguments: field NAMES and numbers only — never the body.
// No name, email, phone or invite id is ever stored in an outbox row, a proof, a record or a log line.
const crypto = require('crypto');

const SWEEP_AFTER_MS = 2 * 60 * 1000;
const PRUNE_AFTER_MS = 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 50;
const KEY_RE = /^[a-z0-9]{20}$/;
const OP_RE = /^[a-z][A-Za-z]{2,40}$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;
const CODE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const rev = (v) => (Number.isSafeInteger(v) ? v : null);

const outboxPath = (key) => `admin_audit_outbox/${key}`;
const donePath = (key) => `admin_audit_done/${key}`;
const lastPath = (kind, id) => `admin_audit_last/${kind}_${id}`;
const proofDoc = (fs, key) => fs.collection('admin_audit_proofs').doc(key);

const newKey = () => { let s = ''; while (s.length < 20) s += crypto.randomBytes(16).toString('base64').toLowerCase().replace(/[^a-z0-9]/g, ''); return s.slice(0, 20); };
const monthOf = (at) => { const d = new Date(at); return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };

// the target: { brand_id?, rid? } — ids only; or { platform: true } alone: an op on a PLATFORM-wide setting, about no brand and
// no branch (adminSetPushPolicy) — it moves no brand's or branch's «last change»
function cleanTarget(t) {
  if (isObj(t) && t.platform === true && Object.keys(t).length === 1) return { platform: true };
  const out = {};
  if (isObj(t) && typeof t.brand_id === 'string' && ID_RE.test(t.brand_id)) out.brand_id = t.brand_id;
  if (isObj(t) && typeof t.rid === 'string' && ID_RE.test(t.rid)) out.rid = t.rid;
  if (!Object.keys(out).length) throw new Error('admin-audit: a target is required');
  return out;
}
// the summary: a flat map of allowlisted NAMES → a number, a boolean, or a list of field names (never a free string value)
const NAME_RE = /^[a-z][a-z0-9_.]{0,39}$/;
function cleanSummary(s) {
  const out = {};
  for (const [k, v] of Object.entries(isObj(s) ? s : {})) {
    if (!NAME_RE.test(k)) throw new Error('admin-audit: a summary key must be a field name');
    if (typeof v === 'boolean' || Number.isSafeInteger(v)) out[k] = v;
    else if (Array.isArray(v) && v.length <= 40 && v.every((x) => typeof x === 'string' && NAME_RE.test(x))) out[k] = [...v].sort();
    else throw new Error('admin-audit: a summary value must be a number, a boolean or a list of field names');
  }
  return out;
}

// ── the PROOF, inside a writer's RTDB transaction: admin/audit-proof.js (a leaf, so a writer can take it alone) ──────────────
const { voided, proved, withProof, proofFor, recordPath } = require('./audit-proof');
const { changeKindOf, CHANGE_KINDS } = require('./change-kinds');

// ── the wrapper's two calls ─────────────────────────────────────────────────────────────────────────────────────────────────
// write the intent → the row (what closeIntent and the sweep need). `store` / `target_path` = where this op's first durable
// write lands (the op's spec says: admin/endpoint.js).
async function openIntent(db, { key, actorUid, op, target, summary, store, targetPath, at, fenceAbsent, markSettled }) {
  if (!KEY_RE.test(key) || !OP_RE.test(op) || typeof actorUid !== 'string' || !actorUid) throw new Error('admin-audit: a key, an op and an actor are required');
  if (!(store === 'rtdb' || store === 'firestore') || typeof targetPath !== 'string' || !targetPath) throw new Error('admin-audit: the proof target is required');
  const row = { actor_uid: actorUid, op, target: cleanTarget(target), at, month: monthOf(at), summary: cleanSummary(summary), state: 'intent', store, target_path: targetPath };
  // an op whose target node may not exist yet AND can be created by the attempt itself (adminPublishConfig: the first projection)
  // says so: the sweep's void then lands on the absent node too, so the paused attempt finds it inside its own transaction
  // (Codex #643 P2). Only for a node whose readers treat audit bookkeeping alone as «nothing there».
  if (fenceAbsent === true) { if (store !== 'rtdb') throw new Error('admin-audit: an absent-node fence is an RTDB fence'); row.fence_absent = true; }
  // an op whose own writer may VOID its proof (adminCreateBrand: a definitive refusal after the receipt) says so: the sweep, finding
  // the proof, marks it `settled` in that same transaction — so the writer's void, a transaction on that same node, can never
  // undo a proof the sweep has already read as committed (Codex #908 P2-1). Every other op's node is left exactly as it was.
  if (markSettled === true) { if (store !== 'rtdb') throw new Error('admin-audit: a settled mark is an RTDB mark'); row.mark_settled = true; }
  const r = await db.ref(outboxPath(key)).transaction((cur) => (cur === null ? row : undefined));
  if (!(r.committed && isObj(r.snapshot.val()))) throw new Error('admin-audit: the intent was not written');
  return row;
}

// the record, create-once; then «last», the prune marker, and the row goes. → the record as stored
async function writeRecord(db, key, row, outcome, revs, doneAt) {
  if (!Number.isFinite(doneAt)) throw new Error('admin-audit: the completion time is required');
  const record = { actor_uid: row.actor_uid, op: row.op, target: row.target, at: row.at, outcome, prior_rev: rev(revs && revs.prior_rev), new_rev: rev(revs && revs.new_rev), summary: row.summary || {} };
  const r = await db.ref(recordPath(row.month, key)).transaction((cur) => (cur === null ? record : undefined));
  const stored = r.snapshot.val();
  if (!isObj(stored)) throw new Error('admin-audit: the record was not written');
  if (stored.outcome === 'committed') {
    for (const [kind, id] of [['brand', row.target.brand_id], ['branch', row.target.rid]]) {
      if (!id) continue;
      const changed = changeKindOf(row.op, row.summary);
      await db.ref(lastPath(kind, id)).transaction((cur) => {
        const head = isObj(cur) && Number.isFinite(cur.at) && cur.at > row.at ? cur : { key, at: row.at, op: row.op };
        const kept = isObj(cur) && isObj(cur.change) ? cur.change : null;
        const change = changed && !(kept && Number.isFinite(kept.at) && kept.at > row.at) ? { at: row.at, kind: changed } : kept;
        return change ? { ...head, change } : head;
      });
    }
  }
  await db.ref(donePath(key)).transaction((cur) => (cur === null ? { at: row.at, done_at: doneAt, store: row.store, target_path: row.target_path } : cur));
  await db.ref(outboxPath(key)).remove();
  return stored;
}

// the wrapper, after a core that ANSWERED: committed (with its revs) or refused:<code>
async function closeIntent(db, key, row, { committed, code, priorRev, newRev }, doneAt) {
  if (committed !== true && !(typeof code === 'string' && CODE_RE.test(code))) throw new Error('admin-audit: a refusal needs its code');
  return writeRecord(db, key, row, committed === true ? 'committed' : `refused:${code}`, committed === true ? { prior_rev: priorRev, new_rev: newRev } : null, doneAt);
}

// ── the sweep ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
// did the attempt commit? ONE transaction on its target: a proof ⇒ { committed: true, revs }; otherwise the void is written
// there (when the node exists — or, for a fence_absent row, as the node's only content) and ⇒ { committed: false }.
// EXACT by construction (Codex #643 P2): the proof is written by the attempt's own transaction with its change, so nothing is
// inferred from what the target looks like now — a refused attempt stays refused whatever others wrote since, and a committed one
// stays committed.
async function settleRtdb(db, key, targetPath, fenceAbsent = false, markSettled = false) {
  let seen = null;
  await db.ref(targetPath).transaction((cur) => {
    if (cur === null) { seen = 'absent'; return fenceAbsent ? { audit_keys: { [key]: 'void' } } : null; }   // null-first safe: an existing node makes the server re-run us
    // a target that holds a plain value, or an object whose bookkeeping is not a map (tampered data: no store writes either), is
    // fenced WITHOUT destroying anything — the WHOLE old node is kept beside the void, so a reader still sees what was there
    // (5f push limits, Codex #935 P2-1, #936 P2-1). The prune removes only the void. Object data with a valid map is untouched here.
    if (typeof cur !== 'object' || (cur.audit_keys !== undefined && !isObj(cur.audit_keys))) { seen = 'void'; return { audit_keys: { [key]: 'void' }, prior_value: cur }; }
    const p = proved(cur, key);
    if (p) { seen = p; return markSettled && p.settled !== true ? { ...cur, audit_keys: { ...cur.audit_keys, [key]: { ...p, settled: true } } } : cur; }
    seen = 'void';
    return voided(cur, key) ? cur : { ...cur, audit_keys: { ...(isObj(cur.audit_keys) ? cur.audit_keys : {}), [key]: 'void' } };
  });
  return isObj(seen) ? { committed: true, revs: seen } : { committed: false };
}
async function settleFirestore(fs, key) {
  return fs.runTransaction(async (tx) => {
    const ref = proofDoc(fs, key); const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : null;
    if (isObj(d) && d.state === 'proof') return { committed: true, revs: { prior_rev: d.prior_rev, new_rev: d.new_rev } };
    if (!d) tx.set(ref, { state: 'void' });
    return { committed: false };
  });
}
async function settle({ db, fs }, key, row) { return row.store === 'firestore' ? settleFirestore(fs, key) : settleRtdb(db, key, row.target_path, row.fence_absent === true, row.mark_settled === true); }

// → { finished, pruned }. Bounded: SWEEP_BATCH rows per pass, oldest first.
async function sweepAudit({ db, fs, now = () => Date.now() }) {
  const out = { finished: 0, pruned: 0 };
  const due = await db.ref('admin_audit_outbox').orderByChild('at').endAt(now() - SWEEP_AFTER_MS).limitToFirst(SWEEP_BATCH).once('value');
  const rows = []; due.forEach((c) => { rows.push([c.key, c.val()]); });
  for (const [key, row] of rows) {
    if (!KEY_RE.test(key) || !isObj(row) || row.state !== 'intent' || !isObj(row.target) || typeof row.target_path !== 'string') continue;   // not a row of ours: left for a person
    const s = await settle({ db, fs }, key, row);
    await writeRecord(db, key, row, s.committed ? 'committed' : 'refused:not_committed', s.committed ? s.revs : null, now());
    out.finished += 1;
  }
  const old = await db.ref('admin_audit_done').orderByChild('done_at').endAt(now() - PRUNE_AFTER_MS).limitToFirst(SWEEP_BATCH).once('value');
  const done = []; old.forEach((c) => { done.push([c.key, c.val()]); });
  for (const [key, d] of done) {
    if (!KEY_RE.test(key) || !isObj(d)) continue;
    if (d.store === 'firestore') await proofDoc(fs, key).delete();
    else if (typeof d.target_path === 'string') {
      await db.ref(d.target_path).transaction((cur) => {
        if (cur === null) return null;
        if (!isObj(cur) || !isObj(cur.audit_keys) || !(key in cur.audit_keys)) return cur;
        const keys = { ...cur.audit_keys }; delete keys[key];
        const next = { ...cur }; if (Object.keys(keys).length) next.audit_keys = keys; else delete next.audit_keys;
        return Object.keys(next).length ? next : null;   // a node that held only this void (fence_absent) goes with it
      });
    }
    await db.ref(donePath(key)).remove();
    out.pruned += 1;
  }
  return out;
}

// «who changed it last» for a brand / a branch → { at, op } | null (never a name: the portal prints «Sherpa»)
async function lastChange(db, kind, id) {
  const v = (await db.ref(lastPath(kind, id)).once('value')).val();
  return isObj(v) && Number.isFinite(v.at) && typeof v.op === 'string' ? { at: v.at, op: v.op } : null;
}

// the newest committed record that CHANGED the restaurant → { at, kind } | null (kind ∈ admin/change-kinds.js CHANGE_KINDS)
async function lastRestaurantChange(db, kind, id) {
  const v = (await db.ref(`${lastPath(kind, id)}/change`).once('value')).val();
  return isObj(v) && Number.isFinite(v.at) && CHANGE_KINDS.includes(v.kind) ? { at: v.at, kind: v.kind } : null;
}

module.exports = { newKey, monthOf, openIntent, closeIntent, sweepAudit, lastChange, lastRestaurantChange, voided, proved, withProof, proofFor, proofDoc,
  outboxPath, recordPath, donePath, lastPath, SWEEP_AFTER_MS, PRUNE_AFTER_MS, SWEEP_BATCH, KEY_RE };
