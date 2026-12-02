'use strict';
// The delivery-PIN setting preflight — pure classification of the LIVE node before a deploy (PLAN-5f-pin-config-validator-rollout r1 §5).
// Classes and counts only, never a value (rule 23). `incompatible` lists what must be fixed (through the callable / the rollout CLI)
// before the new reader ships; the CLI exits non-zero when it is not empty.
const PC = require('../delivery-pin-config');
const { pendingOf } = require('../delivery-pin-config-audit');   // the ONE reader of the waiting payloads (a map or the array the database returns)
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const classNumber = (x, ok, floor, ceil) => {
  if (x === undefined) return 'absent';
  if (!Number.isSafeInteger(x)) return 'malformed';
  if (x < floor) return 'below_min';
  if (x > ceil) return 'above_max';
  return ok(x) ? 'in_domain' : 'malformed';   // inside the range but not on the step
};
// the reader BEFORE this slice (delivery-pin.js @ V-6): any non-negative integer threshold was used as stored
const oldThreshold = (raw) => (isObj(raw) && raw.min_food_cents !== undefined && Number.isSafeInteger(raw.min_food_cents) && raw.min_food_cents >= 0 ? raw.min_food_cents : PC.DEFAULT_MIN_FOOD_CENTS);

function classify(raw) {
  if (raw == null) return { node: 'absent', threshold: 'absent', attempts: 'absent', enforce_all: 'absent', enforce_rids: 'absent', enforce_rids_count: 0, rollout: 'absent', stage: 'dark', canary_count: 0, pending_audit_count: 0, threshold_decision_changes: false, selector_fits_stage: true, incompatible: [] };
  if (!isObj(raw)) return { node: 'malformed', threshold: 'malformed', attempts: 'malformed', enforce_all: 'malformed', enforce_rids: 'malformed', enforce_rids_count: 0, rollout: 'malformed', stage: 'dark', canary_count: 0, pending_audit_count: 0, threshold_decision_changes: false, selector_fits_stage: true, incompatible: ['node'] };
  const threshold = classNumber(raw.min_food_cents, PC.okThreshold, PC.MIN_FOOD_FLOOR, PC.MIN_FOOD_CEIL);
  const attempts = classNumber(raw.max_attempts, PC.okAttempts, PC.ATTEMPTS_FLOOR, PC.ATTEMPTS_CEIL);
  const enforceAll = raw.enforce_all === undefined ? 'absent' : typeof raw.enforce_all === 'boolean' ? String(raw.enforce_all) : 'malformed';
  const enforceRids = raw.enforce_rids === undefined ? 'absent' : PC.okRidMap(raw.enforce_rids) ? 'well_formed' : 'malformed';
  const ro = PC.rolloutOf(raw);
  const rollout = raw.rollout === undefined ? 'absent' : (isObj(raw.rollout) && PC.STAGES.includes(raw.rollout.stage) && (raw.rollout.canary_rids === undefined || PC.okRidMap(raw.rollout.canary_rids)) ? 'valid' : 'malformed');
  const sel = PC.selectorOf(raw);
  const fits = PC.stageAllows(ro.stage, sel, ro.canary_rids);
  const changes = oldThreshold(raw) !== PC.effective(raw).cfg.min_food_cents;
  const incompatible = [];
  if (!['absent', 'in_domain'].includes(threshold)) incompatible.push('threshold');
  if (!['absent', 'in_domain'].includes(attempts)) incompatible.push('attempts');
  if (enforceAll === 'malformed') incompatible.push('enforce_all');
  if (enforceRids === 'malformed') incompatible.push('enforce_rids');
  if (rollout === 'malformed') incompatible.push('rollout');
  if (!fits) incompatible.push('selector_outside_stage');
  return { node: 'present', threshold, attempts, enforce_all: enforceAll, enforce_rids: enforceRids, enforce_rids_count: sel.rids.length, rollout, stage: ro.stage, canary_count: Object.keys(ro.canary_rids).length,
    pending_audit_count: Object.keys(pendingOf(raw.pending_audit)).length, threshold_decision_changes: changes, selector_fits_stage: fits, incompatible };
}

const lines = (c) => [
  `node: ${c.node}`,
  `threshold: ${c.threshold} · attempts: ${c.attempts}`,
  `enforce_all: ${c.enforce_all} · enforce_rids: ${c.enforce_rids} (${c.enforce_rids_count} enforced)`,
  `rollout: ${c.rollout} · stage: ${c.stage} · canary restaurants: ${c.canary_count} · selector fits the stage: ${c.selector_fits_stage ? 'yes' : 'NO'}`,
  `pending audit payloads: ${c.pending_audit_count}`,
  `changes: the effective threshold ${c.threshold_decision_changes ? 'CHANGES between the old and the new reader' : 'is the same under the old and the new reader'}`,
  c.incompatible.length ? `INCOMPATIBLE: ${c.incompatible.join(', ')} — HALT the deploy; set the intended policy through setDeliveryPinConfig / the rollout CLI first` : 'compatible',
];

module.exports = { classify, lines };
