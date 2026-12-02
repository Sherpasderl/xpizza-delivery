'use strict';
// PAYOUTS S8 — THE Sherpa issuer (PLAN-payouts-golive r3 §3.2, r4 R6 §3.2): Sherpa's OWN commission factura and its notas de crédito to
// each payee (rule 19 scope, owner 11-24), numbered under Sherpa's SAR CAI ranges. ONE node, server-only:
//   fiscal/sherpa/issuer = {
//     types: { factura | nc: { versions:    { cv: { cai, prefix, range_start, range_end, fecha_limite, issuer, next, created_at, actor } },
//                              activations: { aNNNNNN: { cv, at, actor } } } },      // append-only; the LAST activation is active
//     bound: { doc_key: { doc_type, cv, number, issued_at, input_digest, renderer_v, original? } } }   // create-only
// A version is create-only except `next`. A number exists ONLY as a bound document: allocation and binding are the SAME transaction
// (no reserving / reserved / anulada state can be stranded). Issue:
//   1. bound[doc_key] exists ⇒ RETRANSMIT it (idempotent, allowed even after expiry) — a different digest or type ⇒ `conflict`.
//   2. else the type's active version; refused (an alert, NOTHING written, no number used) unless range_start ≤ next ≤ range_end and
//      the pass runs before the CUTOFF: 00:00 HN seven days before fecha_limite (EXPIRY_MARGIN_DAYS).
//      An NC needs its original FACTURA bound and copies that binding into `original` atomically.
//   3. bound[doc_key] = { cv, number: next, issued_at: SERVER_TIMESTAMP, … } and versions[cv].next + 1, in the same write.
// Activation (the owner CLI, tools/sherpa-cai-core.js) is a transaction on the SAME node, so issue and activation never interleave.
const REC = require('../ledger/payee-record');

const NODE = 'fiscal/sherpa/issuer';
const DOC_TYPES = Object.freeze(['factura', 'nc']);
const ALERT_BYTES = 2 * 1024 * 1024;   // r3 §3.2 / r4: ≈ 600 KB a year; alert at 2 MB
const HN_OFFSET_MS = 6 * 3600000;
// Codex #533 / #537, OWNER ruling: the Admin SDK cannot check server time AT COMMIT, and a transaction computed while disconnected can wait
// in the SDK's queue and commit after reconnecting without another pass. A CAI therefore stops issuing at 00:00 HN SEVEN DAYS before its
// fecha_limite — far beyond any queue a Cloud Functions instance can hold (NOTE-payouts-s8-build) — and issue() never STARTS a transaction
// while .info/connected is false. The ONE expiry check (planIssue) uses the cutoff.
const EXPIRY_MARGIN_DAYS = 7;
const CONNECT_WAIT_MS = 5000;   // a cold instance connects within this; otherwise `offline` (the caller retries later)
const CV_RE = /^v\d{3}$/;
const ACT_RE = /^a\d{6}$/;
const DOC_KEY_RE = /^[0-9a-f]{64}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const RENDERER_RE = /^v\d{1,3}$/;
// SAR shapes. The CAI is 32 hex digits in 6-6-6-6-6-2 groups; the prefix is establecimiento-punto de emisión-tipo de documento. Only the
// SHAPE is checked: the type codes and ranges are the owner's SAR data (never hard-coded here)
const CAI_RE = /^[0-9A-F]{6}(-[0-9A-F]{6}){4}-[0-9A-F]{2}$/;
const PREFIX_RE = /^\d{3}-\d{3}-\d{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NUMBER = 99999999;           // the 8-digit correlativo

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (s, max = 200) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
const posInt = (x) => Number.isSafeInteger(x) && x > 0;
const realDate = (d) => typeof d === 'string' && DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const hnDate = (t) => new Date(t - HN_OFFSET_MS).toISOString().slice(0, 10);
const cutoffOf = (fechaLimite) => Date.parse(`${fechaLimite}T00:00:00Z`) + HN_OFFSET_MS - EXPIRY_MARGIN_DAYS * 24 * 3600000;   // 00:00 HN, 7 days before
// true once .info/connected reports true within waitMs, else false (the SDK reports false until its first connection)
function connected(db, waitMs = CONNECT_WAIT_MS) {
  return new Promise((resolve) => {
    // the SDK may call back SYNCHRONOUSLY from on() when the value is cached, before `h` exists; off() without a callback would remove
    // EVERY 'value' listener at this path, so off() runs only with our own callback
    const ref = db.ref('.info/connected'); let done = false; let h = null;
    const timer = setTimeout(() => finish(false), waitMs);
    function finish(v) { if (done) return; done = true; clearTimeout(timer); if (h) ref.off('value', h); resolve(v); }
    h = ref.on('value', (snap) => { if (snap.val() === true) finish(true); });
    if (done) ref.off('value', h);
  });
}
const typeOf = (node, docType) => (isObj(node) && isObj(node.types) && isObj(node.types[docType]) ? node.types[docType] : {});
const boundOf = (node) => (isObj(node) && isObj(node.bound) ? node.bound : {});
const formatNumber = (version, number) => `${version.prefix}-${String(number).padStart(8, '0')}`;

// the owner's version input (from a local JSON file) ⇒ null | the first reason (a value-free code)
const VERSION_KEYS = new Set(['cai', 'prefix', 'range_start', 'range_end', 'fecha_limite', 'issuer']);
const ISSUER_KEYS = new Set(['razon_social', 'rtn', 'address']);
function invalidVersion(v) {
  if (!isObj(v)) return 'not_an_object';
  if (Object.keys(v).some((k) => !VERSION_KEYS.has(k))) return 'unknown_field';
  if (typeof v.cai !== 'string' || !CAI_RE.test(v.cai)) return 'cai';
  if (typeof v.prefix !== 'string' || !PREFIX_RE.test(v.prefix)) return 'prefix';
  if (!posInt(v.range_start) || !posInt(v.range_end) || v.range_end > MAX_NUMBER) return 'range';
  if (!(v.range_start <= v.range_end)) return 'range_order';
  if (!realDate(v.fecha_limite)) return 'fecha_limite';
  if (!isObj(v.issuer) || Object.keys(v.issuer).some((k) => !ISSUER_KEYS.has(k))) return 'issuer';
  if (!str(v.issuer.razon_social, 120) || !str(v.issuer.address, 200)) return 'issuer';
  if (typeof v.issuer.rtn !== 'string' || !REC.RTN_RE.test(v.issuer.rtn)) return 'issuer_rtn';
  return null;
}

// the active version of a type: the LAST activation (keys sort by sequence) ⇒ { cv, version } | null
function activeOf(node, docType) {
  const t = typeOf(node, docType);
  const keys = Object.keys(isObj(t.activations) ? t.activations : {}).filter((k) => ACT_RE.test(k)).sort();
  if (!keys.length) return null;
  const cv = t.activations[keys[keys.length - 1]].cv;
  const version = isObj(t.versions) ? t.versions[cv] : null;
  return isObj(version) ? { cv, version } : null;
}
const nextActKey = (t) => {
  const keys = Object.keys(isObj(t.activations) ? t.activations : {}).filter((k) => ACT_RE.test(k)).sort();
  const n = keys.length ? Number(keys[keys.length - 1].slice(1)) + 1 : 1;
  return `a${String(n).padStart(6, '0')}`;
};

// ACTIVATE (owner CLI) ⇒ { refusals: [] , node } — a NEW create-only version (its `next` starts at range_start) + one activation, both
// in the same transaction. A cv is never reused; a range that overlaps another version's range under the SAME prefix is refused (two
// versions would print the same document number).
function planActivation(node, { docType, cv, version, actor, today }) {
  const refusals = [];
  if (!DOC_TYPES.includes(docType)) refusals.push('doc_type');
  if (typeof cv !== 'string' || !CV_RE.test(cv)) refusals.push('cv');
  const why = invalidVersion(version); if (why) refusals.push(`version_${why}`);
  if (refusals.length) return { refusals };
  const t = typeOf(node, docType);
  const versions = isObj(t.versions) ? t.versions : {};
  if (versions[cv] !== undefined) refusals.push('cv_exists');
  if (!realDate(today) || version.fecha_limite < today) refusals.push('already_expired');
  for (const types of DOC_TYPES) {
    for (const o of Object.values(isObj(typeOf(node, types).versions) ? typeOf(node, types).versions : {})) {
      if (isObj(o) && o.prefix === version.prefix && !(version.range_end < o.range_start || o.range_end < version.range_start)) { refusals.push('range_overlap'); break; }
    }
  }
  if (refusals.length) return { refusals: [...new Set(refusals)] };
  const at = { '.sv': 'timestamp' };
  const nt = { ...t, versions: { ...versions, [cv]: { ...version, next: version.range_start, created_at: at, actor } },
    activations: { ...(isObj(t.activations) ? t.activations : {}), [nextActKey(t)]: { cv, at, actor } } };
  const base = isObj(node) ? node : {};
  return { refusals: [], key: nextActKey(t), node: { ...base, types: { ...(isObj(base.types) ? base.types : {}), [docType]: nt } } };
}

// ISSUE — the pure decision ⇒ { outcome: 'retransmit' | 'conflict', binding } | { outcome: 'refused', reason } | { outcome: 'issued',
// binding, node }. req = { doc_key, doc_type, input_digest, renderer_v, original_doc_key? (NC only) }; today = the HN date of the caller's
// server clock.
function invalidRequest(req) {
  if (!isObj(req)) return 'request';
  if (!DOC_TYPES.includes(req.doc_type)) return 'doc_type';
  if (typeof req.doc_key !== 'string' || !DOC_KEY_RE.test(req.doc_key)) return 'doc_key';
  if (typeof req.input_digest !== 'string' || !DIGEST_RE.test(req.input_digest)) return 'input_digest';
  if (typeof req.renderer_v !== 'string' || !RENDERER_RE.test(req.renderer_v)) return 'renderer_v';
  if (req.doc_type === 'nc' ? !(typeof req.original_doc_key === 'string' && DOC_KEY_RE.test(req.original_doc_key)) : req.original_doc_key !== undefined) return 'original_doc_key';
  return null;
}
function planIssue(node, req, now) {
  const bad = invalidRequest(req); if (bad) return { outcome: 'refused', reason: bad };
  const bound = boundOf(node);
  const prior = bound[req.doc_key];
  if (isObj(prior)) {
    const same = prior.doc_type === req.doc_type && prior.input_digest === req.input_digest;
    return { outcome: same ? 'retransmit' : 'conflict', binding: prior };
  }
  let original;
  if (req.doc_type === 'nc') {
    const o = bound[req.original_doc_key];
    if (!isObj(o) || o.doc_type !== 'factura') return { outcome: 'refused', reason: 'original_not_bound' };
    original = { doc_key: req.original_doc_key, cv: o.cv, number: o.number, issued_at: o.issued_at };
  }
  const act = activeOf(node, req.doc_type);
  if (!act) return { outcome: 'refused', reason: 'no_active_version' };
  const { cv, version } = act;
  if (!Number.isFinite(now) || !realDate(version.fecha_limite) || now >= cutoffOf(version.fecha_limite)) return { outcome: 'refused', reason: 'expired' };
  if (!(Number.isSafeInteger(version.next) && version.range_start <= version.next && version.next <= version.range_end)) return { outcome: 'refused', reason: 'range_exhausted' };
  const binding = { doc_type: req.doc_type, cv, number: version.next, issued_at: { '.sv': 'timestamp' }, input_digest: req.input_digest,
    renderer_v: req.renderer_v, ...(original ? { original } : {}) };
  const t = typeOf(node, req.doc_type);
  const nt = { ...t, versions: { ...t.versions, [cv]: { ...version, next: version.next + 1 } } };
  return { outcome: 'issued', binding, node: { ...node, types: { ...node.types, [req.doc_type]: nt }, bound: { ...bound, [req.doc_key]: binding } } };
}

// ONE issuer operation at a time per database client, each through COMPLETION (Codex #524 #1): a transaction callback can see another
// transaction's PENDING local write on the same client (Firebase latency compensation), so two in-flight operations could decide on a
// binding that never commits. Serialized, a callback only ever sees server-confirmed state — and bindings are create-only, never removed.
const QUEUES = new WeakMap();
function serial(db, fn) {
  const run = (QUEUES.get(db) || Promise.resolve()).then(fn, fn);
  QUEUES.set(db, run.then(() => {}, () => {}));
  return run;
}

// ISSUE — the ONE transaction ⇒ { outcome, binding?, reason?, size_alert? }. The HN date is read from the trusted clock on EVERY pass
// (Codex #524 #2: a retry after midnight on fecha_limite must refuse). The outcome is set on every pass (the SDK's null first pass returns
// null, so the server re-runs it on the real node). A returned binding is ALWAYS read back from the committed node, never taken from a
// callback's view. A refusal writes NOTHING here and raises one create-once alert per (type, reason, HN day of the deciding pass).
function issue(db, req, { clock = Date.now } = {}) {
  return serial(db, async () => {
    if (!(await connected(db))) return { outcome: 'refused', reason: 'offline' };   // never START a transaction offline (#537)
    let plan = null; let today = null; let size = 0;
    const res = await db.ref(NODE).transaction((cur) => {
      const now = clock(); today = hnDate(now);
      if (cur === null) { plan = planIssue({}, req, now); return null; }
      plan = planIssue(cur, req, now);
      if (plan.outcome !== 'issued') return undefined;
      size = JSON.stringify(plan.node).length;
      return plan.node;
    });
    if (!plan) return { outcome: 'refused', reason: 'not_run' };
    if (plan.outcome === 'issued' || plan.outcome === 'retransmit' || plan.outcome === 'conflict') {
      if (plan.outcome === 'issued' && !res.committed) return { outcome: 'refused', reason: 'not_committed' };
      const binding = (await require('../lib/rtdb-gate').gatedGet(db.ref(`${NODE}/bound/${req.doc_key}`))).val();   // the COMMITTED binding (a server read), through the shared in-flight-get gate (GATED-GET)
      if (!isObj(binding)) return { outcome: 'refused', reason: 'not_committed' };
      if (plan.outcome === 'conflict') await alert(db, req, 'conflict', today);
      const same = binding.doc_type === req.doc_type && binding.input_digest === req.input_digest;
      const outcome = plan.outcome === 'issued' ? 'issued' : same ? 'retransmit' : 'conflict';
      return { outcome, binding, ...(outcome === 'issued' && size > ALERT_BYTES ? { size_alert: true } : {}) };
    }
    await alert(db, req, plan.reason, today);
    return { outcome: 'refused', reason: plan.reason };
  });
}
async function alert(db, req, reason, today) {
  const type = DOC_TYPES.includes(req && req.doc_type) ? req.doc_type : 'unknown';
  const id = `fiscal_issue_${type}_${reason}_${today}`;
  await db.ref(`dispatcher_alerts/${id}`).transaction((cur) => (cur === null ? { type: 'fiscal_issue_refused', doc_type: type, reason, day: today, created_at: { '.sv': 'timestamp' } } : undefined));
}

module.exports = { NODE, DOC_TYPES, ALERT_BYTES, EXPIRY_MARGIN_DAYS, cutoffOf, CAI_RE, PREFIX_RE, CV_RE, invalidVersion, activeOf, planActivation, invalidRequest, planIssue, issue, serial, formatNumber, hnDate };
