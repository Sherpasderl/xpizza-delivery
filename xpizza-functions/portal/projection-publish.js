'use strict';
// The best-effort brand-projection publish after a COMMITTED portal mutation of a MEMBER branch (ORCHESTRATION O1b T7; moved here
// unchanged by B7 r1 §1 so the prep endpoint E2 publishes exactly as E7 / E8 do). The mutation's reply is already decided: a refusal,
// an exception or a timeout upserts the ONE projection_stale alert and the caller reports `deferred`.
const B = require('../brands/brand-store');

const PUBLISH_TIMEOUT_MS = 3000;

// best-effort fenced publish after a committed mutation of a MEMBER branch → 'published' | 'superseded' | 'deferred'
async function publishAfterCommit(deps, brandId, rid) {
  const { db, now = () => Date.now(), publishTimeoutMs = PUBLISH_TIMEOUT_MS, log = console } = deps;
  let outcome; let reason = null;
  try {
    let timer;
    const expiry = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), publishTimeoutMs); });
    const r = await Promise.race([B.publishBrandProjection(db, brandId, { now: now() }), expiry]).finally(() => clearTimeout(timer));
    if (r && r.timedOut) { outcome = 'deferred'; reason = 'timeout'; } else if (r && r.ok === true) outcome = r.superseded ? 'superseded' : 'published';
    else { outcome = 'deferred'; reason = (r && r.error) || 'refused'; }
  } catch (e) {
    outcome = 'deferred'; reason = 'exception';
  }
  if (outcome === 'deferred') {
    // the alert is best-effort and BOUNDED too (Codex build r1 #3): a stalled alert transaction never holds the reply
    try {
      let t2;
      const capped = new Promise((resolve) => { t2 = setTimeout(() => resolve('alert_timeout'), publishTimeoutMs); });
      const a = await Promise.race([B.raiseProjectionStale(db, brandId, { rid, reason, at: now() }), capped]).finally(() => clearTimeout(t2));
      if (a === 'alert_timeout') log.warn('projection_stale_alert_failed', JSON.stringify({ brandId, rid, reason, why: 'timeout' }));
    } catch (e) { log.warn('projection_stale_alert_failed', JSON.stringify({ brandId, rid, reason })); }
    log.warn('projection_deferred', JSON.stringify({ brandId, rid, reason }));
  }
  return outcome;
}

module.exports = { publishAfterCommit, PUBLISH_TIMEOUT_MS };
