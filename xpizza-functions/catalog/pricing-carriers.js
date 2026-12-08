'use strict';
// B5 (PLAN-5f-B5-pricing-keying r3 §3; advisor 2026-12-08) — THE ONE VERDICT «this menu is published WITH its pricing pair».
// A published menu has three carriers of its pricing metadata: the active version RECORD (what healthy pricing reads), the
// active SNAPSHOT document and the realtime MIRROR (what pricing reads when the catalog cannot be read). The menu counts as
// published with its pair only when ALL THREE carry a valid pair and a well-formed weekend policy, all three agree (the
// same pair, the same policy KEYS), and the snapshot and the mirror describe the ACTIVE version.
// Two callers, one function, no copy: the read-only preflight's flip gate (tools/pricing-pair-preflight.js) and the
// activation-readiness reader's `menuPublished` (G7a A4). Pure; handed no restaurant; names none.
const PM = require('./pricing-meta');
const WP = require('./weekend-policy');
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// one carrier: does it hold a valid pair and a well-formed policy?
function carrierOf(doc) {
  if (!isObj(doc)) return { present: false, pair: false, policy: false };
  const policy = WP.readPublished(doc.weekend_policy);
  return { present: true, pair: PM.validPair(doc.key_mode, doc.extras_model), policy: !!policy,
    key_mode: PM.MODES.includes(doc.key_mode) ? doc.key_mode : null, extras_model: PM.MODELS.includes(doc.extras_model) ? doc.extras_model : null,
    policy_keys: policy ? policy.keys.size : null,
    // the policy's key SET, as a digest of the normalized (sorted, de-duplicated) keys: carriers are compared by it, and it is never printed
    policy_digest: policy ? require('crypto').createHash('sha256').update(JSON.stringify([...policy.keys].map(String).sort())).digest('hex') : null };
}

// ⇒ { ok, version, snapshot, mirror, agree, sameVersion, resolves }
function publishedWithPair({ record, snapshot, mirror, activeVersionId }) {
  const version = carrierOf(record); const snap = carrierOf(snapshot); const mir = carrierOf(mirror);
  const carriers = [version, snap, mir];
  const agree = carriers.every((c) => c.pair && c.policy) && new Set(carriers.map((c) => `${c.key_mode}/${c.extras_model}/${c.policy_digest}`)).size === 1;   // the SAME keys, not merely as many
  const sameVersion = activeVersionId != null && isObj(snapshot) && isObj(mirror) && snapshot.version === activeVersionId && mirror.version === activeVersionId;
  const res = PM.resolvePricingMeta({ record: isObj(record) ? record : {} });   // the version record only — never a profile
  return { ok: agree && sameVersion && res.source === 'version', version, snapshot: snap, mirror: mir, agree, sameVersion, resolves: res.missing ? `missing:${res.why}` : res.source };
}

module.exports = { carrierOf, publishedWithPair };
