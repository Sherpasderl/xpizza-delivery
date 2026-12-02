'use strict';
// The delivery PIN setting's two AUTHORIZED writers and its admin read (PLAN-5f-pin-config-validator-rollout r0 §2 + r1 + r2; the node,
// the domain and the trust boundary are in delivery-pin-config.js). A Sherpa ADMIN reads / writes through the Envío gate admit()
// (delivery/pricing-admin-core.js); the rollout STAGE is moved only by the owner's CLI (tools/set-delivery-pin-rollout.js → setRolloutCore).
//   getDeliveryPinConfig  GET  → 200 { ok, config, rollout, rev, updated_at, updated_by_name }       (ONE read: one snapshot per answer)
//   setDeliveryPinConfig  POST { expected_rev, min_food_cents?, max_attempts?, enforce_all?, enforce_rids? } →
//        200 { ok, rev, config, rollout, updated_at, updated_by_name }            built from the transaction's COMMITTED snapshot
//        400 bad_threshold | bad_attempts | bad_selector | bad_request            (bad_selector on the MERGED node carries the current node
//                                                                                  + unknown_rids: the rids the registry no longer holds)
//        403 not_authorized · 503 unavailable (the registry could not be read: nothing written)
//        409 stale | rollout_locked  + the node the transaction's last run saw    (the screen re-renders without a second call)
// `rev` is the stored `version` (renamed on the wire only). Every answer is no-store; logs are codes only.
// Both writers: a FRESH registry read (fail closed); the MERGED node is validated (incoming + retained rids + the canary); the selector
// the node would hold must fit the stage it would hold; the audit payload rides the SAME transaction (pending_audit/{rev}).
// deps = { verifyIdToken, getDatabase, readRegistry: async () => ({ ok, ids }), now? }
const PC = require('./delivery-pin-config');
const AUD = require('./delivery-pin-config-audit');
const { admit } = require('./delivery/pricing-admin-core');
const NODE = 'platform_config/delivery_pin';
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

async function freshRegistry(readRegistry) {
  try { const r = await readRegistry(); return r && r.ok === true && Array.isArray(r.ids) ? new Set(r.ids) : null; } catch (_) { return null; }
}
// the payloads still waiting ride along (read through the audit module's ONE reader: the database returns them as a map OR an array)
const withAudit = (cur, rev, payload) => ({ ...AUD.pendingOf(isObj(cur) ? cur.pending_audit : null), [rev]: payload });

function makePinAdmin(deps) {
  const now = () => (deps.now ? deps.now() : Date.now());
  const answer = (res, r) => { res.set('Cache-Control', 'no-store'); return res.status(r.status).json(r.body); };
  async function gate(req) { const db = deps.getDatabase(); const a = await admit({ verifyIdToken: deps.verifyIdToken, db }, req); return a.fail ? { fail: a.fail } : { db, uid: a.uid }; }

  async function getDeliveryPinConfig(req, res) {
    try {
      if (req.method !== 'GET') return answer(res, { status: 405, body: { ok: false } });
      const g = await gate(req); if (g.fail) return answer(res, g.fail);
      const raw = (await g.db.ref(NODE).once('value')).val();   // the ONE read every field of the answer comes from
      return answer(res, { status: 200, body: { ok: true, ...PC.view(raw) } });
    } catch (e) { console.error('getDeliveryPinConfig: failed', e && e.code ? e.code : 'error'); return answer(res, { status: 500, body: { ok: false } }); }
  }

  async function setDeliveryPinConfig(req, res) {
    try {
      if (req.method !== 'POST') return answer(res, { status: 405, body: { ok: false } });
      const g = await gate(req); if (g.fail) return answer(res, g.fail);
      const at = now();
      const fields = isObj(req.body) ? PC.SET_KEYS.filter((k) => req.body[k] !== undefined) : [];
      const p = PC.parseRequest(req.body);
      if (p.error) {
        await AUD.recordRefused(g.db, { actor_uid: g.uid, op: 'pin_config_set', at, code: p.error, fields });
        console.log('setDeliveryPinConfig: 400');
        return answer(res, { status: 400, body: { ok: false, error: p.error } });
      }
      const known = await freshRegistry(deps.readRegistry);
      if (!known) { console.log('setDeliveryPinConfig: 503'); return answer(res, { status: 503, body: { ok: false, error: 'unavailable' } }); }
      let out = null;
      const refuse = (status, error, cur, extra = {}) => ({ status, error, body: { ok: false, error, ...PC.view(cur), ...extra }, prior_rev: PC.revOf(cur) });
      const r = await g.db.ref(NODE).transaction((cur) => {
        // A refusal never ABORTS on a null first run: the Admin SDK's first call sees its local cache (null when uncached), so `null` is
        // returned there — a no-op the server confirms, or re-runs with the real node. Only a refusal judged on a real node aborts.
        const stop = () => (cur === null ? null : undefined);
        const rev = PC.revOf(cur);
        if (rev !== p.expected) { out = refuse(409, 'stale', cur); return stop(); }
        const merged = PC.mergeSettings(cur, p.changes);
        const sel = PC.selectorOf(merged); const ro = PC.rolloutOf(merged);
        // unknown_rids: the selector rids the registry no longer holds (the screen marks those rows); [] when the selector is malformed instead
        const unknown = PC.unknownRids(sel.rids, known);
        if (!PC.selectorWellFormed(merged) || unknown.length) { out = refuse(400, 'bad_selector', cur, { unknown_rids: unknown }); return stop(); }
        if (!PC.stageAllows(ro.stage, sel, ro.canary_rids)) { out = refuse(409, 'rollout_locked', cur); return stop(); }
        const payload = AUD.payloadFor({ actor_uid: g.uid, op: 'pin_config_set', at, prior_rev: rev, new_rev: rev + 1, summary: PC.summaryOf(cur, merged) });
        out = { commit: rev + 1 };
        return { ...merged, version: rev + 1, updated_by: g.uid, updated_at: at, pending_audit: withAudit(cur, rev + 1, payload) };
      });
      if (out && out.commit) {
        const committed = r.snapshot.val();
        if (!r.committed || PC.revOf(committed) !== out.commit) throw Object.assign(new Error('commit_unconfirmed'), { code: 'commit_unconfirmed' });
        await AUD.projectPending(g.db);   // never throws: a failure alerts, and the daily sweep projects the pending payload
        console.log('setDeliveryPinConfig: 200');
        return answer(res, { status: 200, body: { ok: true, ...PC.view(committed) } });
      }
      await AUD.recordRefused(g.db, { actor_uid: g.uid, op: 'pin_config_set', at, code: out.error, prior_rev: out.prior_rev, fields });
      console.log(`setDeliveryPinConfig: ${out.status}`);   // a code only
      return answer(res, { status: out.status, body: out.body });
    } catch (e) { console.error('setDeliveryPinConfig: failed', e && e.code ? e.code : 'error'); return answer(res, { status: 500, body: { ok: false } }); }
  }
  return { getDeliveryPinConfig, setDeliveryPinConfig };
}

// The rollout stage move — the owner's CLI core. ONE transaction sets { stage, canary_rids }, bumps the version (an open portal screen's
// next save is `stale`) and carries its audit payload. Refused when the CURRENT selector would sit outside the NEW stage (lowering the
// stage while enforcement is on): the answer names what to clear first. `apply: false` (the default) reads once and writes nothing.
// An APPLIED move that is refused on its merits leaves a best-effort refused record (the tool's op, no actor, the rev it judged, field
// names only) — as the portal writer does; `unavailable` judged nothing and records nothing.
//   → { ok: true, applied, rev, stage, canary_count, selector }  |  { ok: false, error, ... }
//   errors: bad_stage | bad_canary | unavailable | bad_selector (a stored selector that is malformed or names an unregistered restaurant)
//           | selector_outside_stage { enforce_all, outside: [rids] }
async function setRolloutCore({ db, readRegistry, now = Date.now }, { stage, canary_rids = {}, apply = false } = {}) {
  const refused = async (r, prior_rev = null) => { if (apply) await AUD.recordRefused(db, { actor_uid: null, op: 'pin_rollout_set', at: now(), code: r.error, prior_rev, fields: ['rollout'] }); return r; };
  if (!PC.STAGES.includes(stage)) return refused({ ok: false, error: 'bad_stage' });
  if (!PC.okRidMap(canary_rids)) return refused({ ok: false, error: 'bad_canary' });
  const known = await freshRegistry(readRegistry);
  if (!known) return { ok: false, error: 'unavailable' };
  const canary = { ...canary_rids };
  const unknownCanary = PC.unknownRids(Object.keys(canary), known);
  if (unknownCanary.length) return refused({ ok: false, error: 'bad_canary', unknown: unknownCanary });
  const judge = (cur) => {
    const sel = PC.selectorOf(cur);
    if (!PC.selectorWellFormed(cur) || PC.unknownRids(sel.rids, known).length) return { ok: false, error: 'bad_selector', unknown: PC.unknownRids(sel.rids, known) };
    if (!PC.stageAllows(stage, sel, canary)) return { ok: false, error: 'selector_outside_stage', enforce_all: sel.enforce_all, outside: stage === 'canary_ok' ? sel.rids.filter((rid) => canary[rid] !== true) : sel.rids };
    return { ok: true, sel };
  };
  const shape = (rev, sel, applied) => ({ ok: true, applied, rev, stage, canary_count: Object.keys(canary).length, selector: { enforce_all: sel.enforce_all, enforce_rids_count: sel.rids.length } });
  if (!apply) {
    const cur = (await db.ref(NODE).once('value')).val();
    const j = judge(cur);
    return j.ok ? shape(PC.revOf(cur), j.sel, false) : j;
  }
  const at = now();
  let out = null; let judgedRev = null;
  const r = await db.ref(NODE).transaction((cur) => {
    const j = judge(cur); judgedRev = PC.revOf(cur);
    if (!j.ok) { out = j; return cur === null ? null : undefined; }   // null: a cold local cache must not decide — let the server re-run
    const rev = PC.revOf(cur);
    const next = { ...(isObj(cur) ? cur : {}), rollout: { stage, ...(Object.keys(canary).length ? { canary_rids: canary } : {}) }, version: rev + 1, updated_at: at };
    delete next.updated_by;   // the CLI has no uid: the stage move is attributed to the owner's tool (audit actor_uid null)
    const payload = AUD.payloadFor({ actor_uid: null, op: 'pin_rollout_set', at, prior_rev: rev, new_rev: rev + 1, summary: PC.summaryOf(cur, next) });
    next.pending_audit = withAudit(cur, rev + 1, payload);
    out = { commit: rev + 1, sel: j.sel };
    return next;
  });
  if (!out) return { ok: false, error: 'unavailable' };
  if (!out.commit) return refused(out, judgedRev);
  if (!r.committed || PC.revOf(r.snapshot.val()) !== out.commit) return { ok: false, error: 'commit_unconfirmed' };
  await AUD.projectPending(db);
  return shape(out.commit, out.sel, true);
}

module.exports = { makePinAdmin, setRolloutCore };
